-- Pasar vs Kita dan Palette pasar dihitung dari tap_orders (ratusan ribu baris) dan terlalu lambat untuk dibuka langsung
-- dari Aura (batas 8 detik). Hasilnya disimpan di pasar_cache dan diperbarui tiap jam lewat cron.
create table if not exists public.pasar_cache (
  jenis text primary key,
  data jsonb not null default '[]'::jsonb,
  dibuat_at timestamptz not null default now()
);
alter table public.pasar_cache enable row level security;
grant select, insert, update, delete on public.pasar_cache to service_role;

create or replace function public.pasar_refresh()
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into pasar_cache(jenis, data, dibuat_at) values ('palette', coalesce((select jsonb_agg(x order by x.peringkat) from (
    with g as materialized (select o.product_id, sum(o.gmv) gmv from tap_orders o
             where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes'
               and o.product_id in (select product_id from kalo_produk) group by 1),
    pernah as materialized (select distinct o.product_id from tap_orders o where o.product_id in (select product_id from kalo_produk))
    select k.product_id, k.nama, k.seller_name, k.kategori, k.sub_kategori, k.revenue, k.growth, k.komisi, k.harga,
           k.rilis_baru, k.peringkat,
           case when coalesce(b.is_frozen, false) or coalesce(bp.is_frozen, false) then 'putus'
                when coalesce(g.gmv, 0) > 0 then 'laku'
                when bp.id is not null or pr.product_id is not null then 'gabung'
                else 'belum' end status,
           coalesce(g.gmv, 0) gmv_kita30,
           b.nama_brand brand_kita
    from kalo_produk k
    left join g on g.product_id = k.product_id
    left join pernah pr on pr.product_id = k.product_id
    left join lateral (select bp.id, bp.brand_id, bp.is_frozen from brand_products bp where bp.tiktok_product_id = k.product_id
                       order by bp.is_frozen nulls first limit 1) bp on true
    left join brands b on b.id = bp.brand_id
  ) x), '[]'::jsonb), now())
  on conflict (jenis) do update set data = excluded.data, dibuat_at = excluded.dibuat_at;

  insert into pasar_cache(jenis, data, dibuat_at) values ('pasar_vs_kita', coalesce((select jsonb_agg(x order by x.celah desc) from (
    with pt as materialized (select * from public._gmv_kita_per_toko())
    select t.shop_id, t.nama, t.revenue gmv_pasar, coalesce(pt.gmv, 0) gmv_kita,
           case when t.revenue > 0 then round(100 * coalesce(pt.gmv, 0) / t.revenue, 1) else 0 end porsi,
           t.revenue - coalesce(pt.gmv, 0) celah
    from kalo_toko t left join pt on pt.seller_id = t.shop_id
    order by t.revenue - coalesce(pt.gmv, 0) desc
    limit 50
  ) x), '[]'::jsonb), now())
  on conflict (jenis) do update set data = excluded.data, dibuat_at = excluded.dibuat_at;
end $$;
revoke all on function public.pasar_refresh() from public, anon, authenticated;

create or replace function public.palette_pasar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select data from pasar_cache where jenis = 'palette'), '[]'::jsonb);
end $$;

create or replace function public.pasar_vs_kita(p_batas int default 15)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select jsonb_agg(e) from (
    select e from pasar_cache c, jsonb_array_elements(c.data) with ordinality a(e, i)
    where c.jenis = 'pasar_vs_kita' order by i limit greatest(1, least(p_batas, 50))) z), '[]'::jsonb);
end $$;

select cron.schedule('pasar-cache-tiap-jam', '25 * * * *', $c$ set statement_timeout = '120s'; select public.pasar_refresh(); $c$);
select public.pasar_refresh();
