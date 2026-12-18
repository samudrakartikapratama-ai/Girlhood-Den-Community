-- Tugas harian & target tim TAP + MCN (spec: docs/SPEC-tap-harian.md)
-- Data pasar dari Kalodata (ditarik edge function kalo-tarik), daftar hunting creator, catatan BD, target per peran.

-- ---------- pagar akses umum Aura (internal + sesi passkey) ----------
create or replace function public.aura_wajib(p_pimpinan boolean default false)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare sid uuid := public.kantor_staff_id();
begin
  if sid is null then raise exception 'BUKAN_INTERNAL' using errcode = '42501'; end if;
  if p_pimpinan and coalesce(public.kantor_peran(), '') not in ('ceo','coo') then raise exception 'KHUSUS_PIMPINAN' using errcode = '42501'; end if;
  if not public.aura_sesi_sah(nullif(auth.jwt() ->> 'session_id', '')::uuid, sid) then
    raise exception 'PERLU_PASSKEY' using errcode = '42501'; end if;
  return sid;
end $$;

-- ---------- data pasar Kalodata ----------
create table if not exists public.kalo_produk (
  product_id text primary key,
  nama text, seller_id text, seller_name text,
  kategori_id text, kategori text, sub_kategori text,
  revenue numeric, growth numeric, komisi numeric, harga numeric,
  launch_date date, rilis_baru boolean default false, peringkat int,
  diambil_at timestamptz not null default now()
);
create table if not exists public.kalo_toko (
  shop_id text primary key,
  nama text, kategori text,
  revenue numeric, affiliate_revenue numeric, growth numeric, peringkat int,
  diambil_at timestamptz not null default now()
);
create table if not exists public.kalo_tarik_log (
  id bigserial primary key, jenis text not null, panggilan int not null default 0,
  kredit numeric not null default 0, ok boolean not null default true, pesan text,
  saldo_sisa numeric, dibuat_at timestamptz not null default now()
);

-- ---------- daftar hunting creator untuk Komunitas (1–100 jt) & Top Creator (100 jt–10 M) ----------
create table if not exists public.hunting (
  id bigserial primary key,
  username text not null unique,
  creator_id text, nickname text,
  jalur text not null check (jalur in ('komunitas','top_creator')),
  gmv30 numeric, followers bigint,
  alasan text,
  dibuat date not null default (now() at time zone 'Asia/Jakarta')::date,
  status text not null default 'baru' check (status in ('baru','dihubungi','tolak')),
  dihubungi_oleh uuid references public.internal_staff(id),
  dihubungi_at timestamptz,
  catatan text
);
create index if not exists hunting_jalur_status on public.hunting (jalur, status, dibuat desc);

-- ---------- catatan BD: brand yang dihubungi / join ----------
create table if not exists public.bd_kontak (
  id bigserial primary key,
  staff_id uuid not null references public.internal_staff(id),
  tanggal date not null default (now() at time zone 'Asia/Jakarta')::date,
  nama_brand text not null,
  kontak text,
  status text not null default 'dihubungi' check (status in ('dihubungi','tertarik','join','tolak')),
  catatan text,
  dibuat_at timestamptz not null default now(),
  diubah_at timestamptz not null default now()
);
create index if not exists bd_kontak_tgl on public.bd_kontak (tanggal desc);

-- ---------- target per peran per bulan ----------
create table if not exists public.aura_target (
  bulan date not null,
  jalur text not null,
  metrik text not null,
  nilai numeric not null,
  primary key (bulan, jalur, metrik)
);
insert into public.aura_target (bulan, jalur, metrik, nilai) values
  ('2027-01-01','tim','gmv',3500000000),
  ('2027-01-01','top_creator','gmv',2700000000),
  ('2027-01-01','komunitas','gmv',800000000),
  ('2027-01-01','ae','brand_dihubungi_hari',30),
  ('2027-01-01','ae','brand_join',22),
  ('2027-01-01','ae','endorse',50000000),
  ('2027-01-01','komunitas','creator_baru',100),
  ('2027-01-01','top_creator','creator_top_baru',30),
  ('2027-01-01','mcn','kandidat_minggu',10)
on conflict do nothing;

alter table public.kalo_produk enable row level security;
alter table public.kalo_toko enable row level security;
alter table public.kalo_tarik_log enable row level security;
alter table public.hunting enable row level security;
alter table public.bd_kontak enable row level security;
alter table public.aura_target enable row level security;

-- AE berganti nama jadi BD (kunci jalur tetap 'ae' supaya data lama tidak putus)
update public.aura_staff set peran_kerja = 'BD (Business Development)' where jalur = 'ae';

-- ---------- status produk pasar terhadap TAP kita ----------
create or replace function public.palette_pasar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select jsonb_agg(x order by x.peringkat) from (
    select k.product_id, k.nama, k.seller_name, k.kategori, k.sub_kategori, k.revenue, k.growth, k.komisi, k.harga,
           k.rilis_baru, k.peringkat,
           case when coalesce(g.gmv30, 0) > 0 then 'laku'
                when bp.id is not null or g.ada then 'gabung'
                else 'belum' end status,
           coalesce(g.gmv30, 0) gmv_kita30,
           b.nama_brand brand_kita
    from kalo_produk k
    left join lateral (select bp.id, bp.brand_id from brand_products bp where bp.tiktok_product_id = k.product_id limit 1) bp on true
    left join brands b on b.id = bp.brand_id
    left join lateral (select bool_or(true) ada, sum(o.gmv) filter (where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes') gmv30
                       from tap_orders o where o.product_id = k.product_id) g on true
  ) x), '[]'::jsonb);
end $$;

-- ---------- pasar vs kita per brand (toko) ----------
create or replace function public.pasar_vs_kita(p_batas int default 15)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select jsonb_agg(x order by x.celah desc) from (
    select t.shop_id, t.nama, t.revenue gmv_pasar, coalesce(k.gmv, 0) gmv_kita,
           case when t.revenue > 0 then round(100 * coalesce(k.gmv, 0) / t.revenue, 1) else 0 end porsi,
           t.revenue - coalesce(k.gmv, 0) celah
    from kalo_toko t
    left join lateral (
      select sum(o.gmv) gmv from tap_orders o
      where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes'
        and o.product_id in (select p.product_id from kalo_produk p where p.seller_id = t.shop_id
                             union select bp.tiktok_product_id from brand_products bp
                               join brands b on b.id = bp.brand_id
                               where bp.tiktok_product_id is not null and lower(b.nama_brand) = lower(trim(regexp_replace(t.nama, '\s*(official|store|shop|indonesia)\s*', ' ', 'gi'))))
    ) k on true
    order by t.revenue - coalesce(k.gmv, 0) desc
    limit greatest(1, least(p_batas, 50))
  ) x), '[]'::jsonb);
end $$;

-- ---------- daftar hunting + bukti otomatis ----------
create or replace function public.hunting_daftar(p_jalur text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare sid uuid := public.aura_wajib(); j text;
begin
  select jalur into j from aura_staff where staff_id = sid;
  if public.kantor_peran() in ('ceo','coo') then j := coalesce(p_jalur, j); end if;
  if j is null or j not in ('komunitas','top_creator') then j := coalesce(p_jalur, 'komunitas'); end if;
  if j not in ('komunitas','top_creator') then j := 'komunitas'; end if;
  return jsonb_build_object('jalur', j, 'data', coalesce((select jsonb_agg(x order by x.urut, x.gmv30 desc nulls last) from (
    select h.id, h.username, h.nickname, h.gmv30, h.followers, h.alasan, h.dibuat, h.status, h.dihubungi_at, h.catatan,
           s.nama dihubungi_oleh,
           m.id is not null daftar_website, m.verified_at daftar_at,
           coalesce(o.gmv, 0) gmv_saturnine,
           coalesce(sr.n, 0) sampel,
           case h.status when 'baru' then 0 when 'dihubungi' then 1 else 2 end urut
    from hunting h
    left join internal_staff s on s.id = h.dihubungi_oleh
    left join lateral (select m.id, m.verified_at from members m
                       where lower(substring(m.tiktok_profile_link from '@([A-Za-z0-9_.]+)')) = h.username limit 1) m on true
    left join lateral (select sum(o.gmv) gmv from tap_orders o where lower(o.creator_username) = h.username
                       and o.dibuat_at >= coalesce(h.dihubungi_at, h.dibuat::timestamptz) and o.fully_return is distinct from 'Yes') o on true
    left join lateral (select count(*) n from sample_requests r where r.member_id = m.id
                       and r.requested_at >= coalesce(h.dihubungi_at, h.dibuat::timestamptz)) sr on true
    where h.jalur = j and (h.status <> 'tolak' or h.dihubungi_at > now() - interval '7 days')
      and h.dibuat >= (now() at time zone 'Asia/Jakarta')::date - 30
    limit 300
  ) x), '[]'::jsonb));
end $$;

create or replace function public.hunting_tandai(p_id bigint, p_status text, p_catatan text default null)
returns void language plpgsql security definer set search_path = public as $$
declare sid uuid := public.aura_wajib();
begin
  if p_status not in ('baru','dihubungi','tolak') then raise exception 'STATUS_SALAH'; end if;
  update hunting set status = p_status,
    dihubungi_oleh = case when p_status = 'baru' then null else sid end,
    dihubungi_at = case when p_status = 'baru' then null when dihubungi_at is null then now() else dihubungi_at end,
    catatan = coalesce(left(p_catatan, 500), catatan)
  where id = p_id;
end $$;

-- ---------- catatan BD ----------
create or replace function public.bd_catat(p_nama text, p_kontak text default null, p_status text default 'dihubungi', p_catatan text default null, p_id bigint default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare sid uuid := public.aura_wajib(); n bigint;
begin
  if coalesce(trim(p_nama), '') = '' and p_id is null then raise exception 'NAMA_KOSONG'; end if;
  if p_status not in ('dihubungi','tertarik','join','tolak') then raise exception 'STATUS_SALAH'; end if;
  if p_id is null then
    insert into bd_kontak (staff_id, nama_brand, kontak, status, catatan)
    values (sid, left(trim(p_nama), 120), left(p_kontak, 200), p_status, left(p_catatan, 500)) returning id into n;
  else
    update bd_kontak set status = p_status, kontak = coalesce(left(p_kontak, 200), kontak), catatan = coalesce(left(p_catatan, 500), catatan), diubah_at = now()
    where id = p_id returning id into n;
  end if;
  return n;
end $$;

create or replace function public.bd_daftar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select jsonb_agg(x order by x.tanggal desc, x.id desc) from (
    select k.id, k.tanggal, k.nama_brand, k.kontak, k.status, k.catatan, s.nama oleh,
           exists (select 1 from brands b where lower(b.nama_brand) = lower(k.nama_brand)) terdaftar_website
    from bd_kontak k join internal_staff s on s.id = k.staff_id
    where k.tanggal >= (now() at time zone 'Asia/Jakarta')::date - 31
  ) x), '[]'::jsonb);
end $$;

-- ---------- affiliator domisili Solo/Jogja/Semarang untuk MCN ----------
create or replace function public.mcn_affiliator_domisili()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.mcn_wajib();
  return coalesce((select jsonb_agg(x order by x.gmv90 desc) from (
    select m.nama, m.u username, m.no_hp,
           case when a ~ '(surakarta|\msolo\M|sukoharjo|karanganyar|boyolali|klaten|sragen|wonogiri|kartasura|colomadu)' then 'Solo Raya'
                when a ~ '(yogyakarta|jogja|\mdiy\M|sleman|bantul|kulon ?progo|gunung ?kidul)' then 'Jogja'
                else 'Semarang Raya' end wilayah,
           coalesce((select sum(o.gmv) from tap_orders o where lower(o.creator_username) = m.u
                     and o.dibuat_at >= now() - interval '90 days' and o.fully_return is distinct from 'Yes'), 0) gmv90,
           exists (select 1 from mcn_kandidat k where lower(replace(coalesce(k.tiktok, ''), '@', '')) = m.u) sudah_kandidat
    from (select *, lower(coalesce(alamat, '')) a, lower(substring(tiktok_profile_link from '@([A-Za-z0-9_.]+)')) u
          from members where status = 'verified' and not coalesce(is_frozen, false)) m
    where a ~ '(surakarta|\msolo\M|sukoharjo|karanganyar|boyolali|klaten|sragen|wonogiri|kartasura|colomadu|yogyakarta|jogja|\mdiy\M|sleman|bantul|kulon ?progo|gunung ?kidul|semarang|ungaran|kendal|demak|salatiga|grobogan|purwodadi)'
  ) x), '[]'::jsonb);
end $$;

-- ---------- progres target bulan berjalan ----------
create or replace function public.aura_target_progres()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare sid uuid := public.aura_wajib();
  awal date := date_trunc('month', now() at time zone 'Asia/Jakarta')::date;
  t0 timestamptz := (date_trunc('month', now() at time zone 'Asia/Jakarta')) at time zone 'Asia/Jakarta';
  hari numeric := extract(day from now() at time zone 'Asia/Jakarta');
  hari_bulan numeric := extract(day from (date_trunc('month', now() at time zone 'Asia/Jakarta') + interval '1 month - 1 day'));
  bln date; res jsonb;
begin
  -- pakai target bulan ini; kalau belum diisi, pakai target terakhir yang ada
  select max(bulan) into bln from aura_target where bulan <= awal;
  if bln is null then select min(bulan) into bln from aura_target; end if;
  with tgt as (select jalur, metrik, nilai from aura_target where bulan = bln),
  akt as (
    select 'tim' jalur, 'gmv' metrik, coalesce(sum(gmv), 0) nilai from tap_orders where dibuat_at >= t0 and fully_return is distinct from 'Yes'
    union all
    select case when p.pemegang in (select pemegang_kunci from aura_staff where jalur = 'komunitas' and pemegang_kunci is not null) then 'komunitas' else 'top_creator' end, 'gmv', coalesce(sum(o.gmv), 0)
      from tap_orders o join kantor_pemegang p on p.username = lower(o.creator_username)
      where o.dibuat_at >= t0 and o.fully_return is distinct from 'Yes' group by 1
    union all
    select 'ae', 'brand_join', count(*) from brands where created_at >= t0
    union all
    select 'ae', 'brand_dihubungi_hari', count(*) from bd_kontak where tanggal = (now() at time zone 'Asia/Jakarta')::date
    union all
    select 'ae', 'endorse', coalesce(sum(nilai), 0) from kantor_endorse where tanggal >= awal
    union all
    -- creator baru Komunitas: daftar bulan ini, sudah ambil sampel, dan sudah posting lewat website
    select 'komunitas', 'creator_baru', count(distinct m.id) from members m
      join sample_requests r on r.member_id = m.id join vt_reports v on v.sample_request_id = r.id
      where m.verified_at >= t0
        and not exists (select 1 from kantor_pemegang p join aura_staff a on a.pemegang_kunci = p.pemegang and a.jalur = 'top_creator'
                        where p.username = lower(substring(m.tiktok_profile_link from '@([A-Za-z0-9_.]+)')))
    union all
    -- creator top baru: daftar bulan ini, dipegang Top Creator, dan ada GMV lewat link Saturnine
    select 'top_creator', 'creator_top_baru', count(distinct m.id) from members m
      join kantor_pemegang p on p.username = lower(substring(m.tiktok_profile_link from '@([A-Za-z0-9_.]+)'))
      join aura_staff a on a.pemegang_kunci = p.pemegang and a.jalur = 'top_creator'
      where m.verified_at >= t0 and exists (select 1 from tap_orders o where lower(o.creator_username) = p.username and o.dibuat_at >= t0)
    union all
    select 'mcn', 'kandidat_minggu', count(*) from mcn_kandidat where dibuat_at >= date_trunc('week', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta'
  )
  select jsonb_build_object('bulan', bln, 'hari', hari, 'hari_bulan', hari_bulan,
    'jalur_saya', (select jalur from aura_staff where staff_id = sid),
    'data', coalesce(jsonb_agg(jsonb_build_object('jalur', t.jalur, 'metrik', t.metrik, 'target', t.nilai, 'aktual', coalesce(a.nilai, 0),
      'persen', case when t.nilai > 0 then round(100 * coalesce(a.nilai, 0) / t.nilai, 1) else 0 end) order by t.jalur, t.metrik), '[]'::jsonb))
  into res from tgt t left join akt a on a.jalur = t.jalur and a.metrik = t.metrik;
  return res;
end $$;

revoke all on function public.palette_pasar(), public.pasar_vs_kita(int), public.hunting_daftar(text), public.hunting_tandai(bigint, text, text),
  public.bd_catat(text, text, text, text, bigint), public.bd_daftar(), public.mcn_affiliator_domisili(), public.aura_target_progres(), public.aura_wajib(boolean) from public, anon;
grant execute on function public.palette_pasar(), public.pasar_vs_kita(int), public.hunting_daftar(text), public.hunting_tandai(bigint, text, text),
  public.bd_catat(text, text, text, text, bigint), public.bd_daftar(), public.mcn_affiliator_domisili(), public.aura_target_progres(), public.aura_wajib(boolean) to authenticated;

-- Sasaran tarikan creator harian: brand dengan celah terbesar (pasar vs kita) + produk yang sedang naik di TAP kita. Hanya untuk service role.
create or replace function public.kalo_target_hunting(p_toko int default 6, p_produk int default 4)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'toko', coalesce((select jsonb_agg(x) from (
      select t.shop_id, t.nama, t.revenue, t.revenue - coalesce((
        select sum(o.gmv) from tap_orders o where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes'
          and o.product_id in (select p.product_id from kalo_produk p where p.seller_id = t.shop_id)), 0) celah
      from kalo_toko t order by 4 desc limit p_toko) x), '[]'::jsonb),
    'produk', coalesce((select jsonb_agg(x) from (
      select o.product_id, max(o.product_name) nama,
             sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days') g7,
             sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days') gp7
      from tap_orders o where o.dibuat_at >= now() - interval '14 days' and o.fully_return is distinct from 'Yes'
      group by o.product_id
      having sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days') >= 5000000
         and sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days') > 1.3 * coalesce(sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days'), 0)
      order by sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days') - coalesce(sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days'), 0) desc
      limit p_produk) x), '[]'::jsonb),
    'sudah', coalesce((select jsonb_agg(u) from (
      select lower(substring(tiktok_profile_link from '@([A-Za-z0-9_.]+)')) u from members where tiktok_profile_link is not null
      union select username from hunting) s where u is not null), '[]'::jsonb));
$$;
revoke all on function public.kalo_target_hunting(int, int) from public, anon, authenticated;
grant execute on function public.kalo_target_hunting(int, int) to service_role;

-- ===== percepatan (diterapkan 18 Des): hitung GMV kita per toko sekali, tanpa fungsi definer bersarang =====
create index if not exists tap_orders_produk_tgl on public.tap_orders (product_id, dibuat_at);
create index if not exists tap_orders_creator_tgl on public.tap_orders (lower(creator_username), dibuat_at);
create index if not exists kalo_produk_seller on public.kalo_produk (seller_id);

create or replace function public._gmv_kita_per_toko()
returns table (seller_id text, gmv numeric) language sql stable security definer set search_path = public as $$
  with g as (select o.product_id, sum(o.gmv) gmv from tap_orders o
             where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes' group by 1),
  brand_toko as (select distinct bp.brand_id, k.seller_id from brand_products bp join kalo_produk k on k.product_id = bp.tiktok_product_id where k.seller_id is not null),
  produk_toko as (
    select seller_id, product_id from kalo_produk where seller_id is not null
    union
    select bt.seller_id, bp.tiktok_product_id from brand_toko bt join brand_products bp on bp.brand_id = bt.brand_id where bp.tiktok_product_id is not null)
  select pt.seller_id, sum(g.gmv) from produk_toko pt join g on g.product_id = pt.product_id group by 1;
$$;
revoke all on function public._gmv_kita_per_toko() from public, anon, authenticated;

create or replace function public.kalo_target_hunting(p_toko int default 6, p_produk int default 4)
returns jsonb language sql stable security definer set search_path = public as $$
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
      order by 4 desc limit p_toko) x), '[]'::jsonb),
    'produk', coalesce((select jsonb_agg(x) from (
      select n.product_id, coalesce((select bp.nama_produk from brand_products bp where bp.tiktok_product_id = n.product_id limit 1),
                                    (select k.nama from kalo_produk k where k.product_id = n.product_id), 'produk ' || n.product_id) nama, n.g7, n.gp7
      from naik n where n.g7 >= 5000000 and n.g7 > 1.3 * n.gp7 order by n.g7 - n.gp7 desc limit p_produk) x), '[]'::jsonb),
    'sudah', coalesce((select jsonb_agg(u) from sudah where u is not null), '[]'::jsonb));
$$;
revoke all on function public.kalo_target_hunting(int, int) from public, anon, authenticated;
grant execute on function public.kalo_target_hunting(int, int) to service_role;

create or replace function public.pasar_vs_kita(p_batas int default 15)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select jsonb_agg(x order by x.celah desc) from (
    with pt as materialized (select * from public._gmv_kita_per_toko())
    select t.shop_id, t.nama, t.revenue gmv_pasar, coalesce(pt.gmv, 0) gmv_kita,
           case when t.revenue > 0 then round(100 * coalesce(pt.gmv, 0) / t.revenue, 1) else 0 end porsi,
           t.revenue - coalesce(pt.gmv, 0) celah
    from kalo_toko t left join pt on pt.seller_id = t.shop_id
    order by t.revenue - coalesce(pt.gmv, 0) desc
    limit greatest(1, least(p_batas, 50))
  ) x), '[]'::jsonb);
end $$;

create or replace function public.palette_pasar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select jsonb_agg(x order by x.peringkat) from (
    with g as materialized (select o.product_id, sum(o.gmv) gmv from tap_orders o
             where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes'
               and o.product_id in (select product_id from kalo_produk) group by 1),
    pernah as materialized (select distinct o.product_id from tap_orders o where o.product_id in (select product_id from kalo_produk))
    select k.product_id, k.nama, k.seller_name, k.kategori, k.sub_kategori, k.revenue, k.growth, k.komisi, k.harga,
           k.rilis_baru, k.peringkat,
           case when coalesce(g.gmv, 0) > 0 then 'laku'
                when bp.id is not null or pr.product_id is not null then 'gabung'
                else 'belum' end status,
           coalesce(g.gmv, 0) gmv_kita30,
           b.nama_brand brand_kita
    from kalo_produk k
    left join g on g.product_id = k.product_id
    left join pernah pr on pr.product_id = k.product_id
    left join lateral (select bp.id, bp.brand_id from brand_products bp where bp.tiktok_product_id = k.product_id limit 1) bp on true
    left join brands b on b.id = bp.brand_id
  ) x), '[]'::jsonb);
end $$;

-- GMV kita per toko: cocok lewat ID produk ATAU nama brand di nama produk (versi final, menggantikan di atas)
create or replace function public._gmv_kita_per_toko()
returns table (seller_id text, gmv numeric) language sql stable security definer set search_path = public as $$
  with g as materialized (
    select o.product_id, lower(regexp_replace(max(o.product_name), '[^a-zA-Z0-9]', '', 'g')) nama, sum(o.gmv) gmv
    from tap_orders o where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes' group by 1),
  toko0 as (
    select t.shop_id,
      lower(regexp_replace(regexp_replace(t.nama, '(?i)(official|store|shop|indonesia|\.indo|indo$|\.id$|id$|beauty)', '', 'g'), '[^a-zA-Z0-9]', '', 'g')) k1,
      lower(regexp_replace(regexp_replace(split_part(trim(t.nama), ' ', 1), '(?i)(official|store|shop|indonesia|\.indo|indo$|\.id$|id$|beauty)', '', 'g'), '[^a-zA-Z0-9]', '', 'g')) k2
    from kalo_toko t),
  toko as (
    -- nama toko yang terlalu umum (glow, skincare, makeup...) tidak dipakai mencocokkan nama produk
    select shop_id,
      case when length(k1) >= 4 and k1 !~ '^(glow|skin|skincare|makeup|make|parfum|perfume|body|care|natural|korea|beauty|the|my|official)$' then k1 end k1,
      case when length(k2) >= 6 and k2 !~ '^(glow|skin|skincare|makeup|make|parfum|perfume|body|care|natural|korea|beauty|official)' then k2 end k2
    from toko0),
  brand_toko as (select distinct bp.brand_id, k.seller_id from brand_products bp join kalo_produk k on k.product_id = bp.tiktok_product_id where k.seller_id is not null),
  produk_toko as (
    select seller_id, product_id from kalo_produk where seller_id is not null
    union
    select bt.seller_id, bp.tiktok_product_id from brand_toko bt join brand_products bp on bp.brand_id = bt.brand_id where bp.tiktok_product_id is not null
    union
    -- nama toko panjang boleh ada di mana saja di nama produk; nama pendek / kata pertama harus di awal nama produk
    select t.shop_id, g.product_id from toko t join g on
      (t.k1 is not null and ((length(t.k1) >= 6 and g.nama like '%' || t.k1 || '%') or g.nama like t.k1 || '%'))
      or (t.k2 is not null and g.nama like t.k2 || '%'))
  select pt.seller_id, sum(g.gmv) from (select distinct seller_id, product_id from produk_toko) pt join g on g.product_id = pt.product_id group by 1;
$$;
revoke all on function public._gmv_kita_per_toko() from public, anon, authenticated;
