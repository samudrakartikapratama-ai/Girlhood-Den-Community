-- Keputusan skp 21 Des 2026: brand yang dibekukan di website tidak dihitung sebagai "celah"
-- (tidak jadi sumber daftar hunting dan tidak muncul di Pasar vs Kita).
create or replace function public._toko_dibekukan(p_nama text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from brands b
    where coalesce(b.is_frozen, false)
      and length(regexp_replace(b.nama_brand, '[^a-zA-Z0-9]', '', 'g')) >= 4
      and lower(regexp_replace(coalesce(p_nama, ''), '[^a-zA-Z0-9]', '', 'g'))
          like '%' || lower(regexp_replace(b.nama_brand, '[^a-zA-Z0-9]', '', 'g')) || '%');
$$;
revoke all on function public._toko_dibekukan(text) from public, anon, authenticated;

create or replace function public.kalo_target_hunting(p_toko integer default 6, p_produk integer default 4)
returns jsonb language sql stable security definer set search_path = public as $function$
  with per_toko as materialized (select * from public._gmv_kita_per_toko()),
  naik as materialized (
    select o.product_id,
           sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days') g7,
           coalesce(sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days'), 0) gp7
    from tap_orders o where o.dibuat_at >= now() - interval '14 days' and o.fully_return is distinct from 'Yes'
    group by o.product_id),
  sudah as materialized (
    select lower(substring(tiktok_profile_link from '@([A-Za-z0-9_.]+)')) u from members where tiktok_profile_link is not null
    union select username from hunting)
  select jsonb_build_object(
    'toko', coalesce((select jsonb_agg(x) from (
      select t.shop_id, t.nama, t.revenue, t.revenue - coalesce(pt.gmv, 0) celah
      from kalo_toko t left join per_toko pt on pt.seller_id = t.shop_id
      where not public._toko_dibekukan(t.nama)
      order by 4 desc limit p_toko) x), '[]'::jsonb),
    'produk', coalesce((select jsonb_agg(x) from (
      select n.product_id, coalesce((select bp.nama_produk from brand_products bp where bp.tiktok_product_id = n.product_id limit 1),
                                    (select k.nama from kalo_produk k where k.product_id = n.product_id), 'produk ' || n.product_id) nama, n.g7, n.gp7
      from naik n where n.g7 >= 5000000 and n.g7 > 1.3 * n.gp7 order by n.g7 - n.gp7 desc limit p_produk) x), '[]'::jsonb),
    'sudah', coalesce((select jsonb_agg(u) from sudah where u is not null), '[]'::jsonb));
$function$;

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
    where not public._toko_dibekukan(t.nama)
    order by t.revenue - coalesce(pt.gmv, 0) desc
    limit 50
  ) x), '[]'::jsonb), now())
  on conflict (jenis) do update set data = excluded.data, dibuat_at = excluded.dibuat_at;
end $$;
