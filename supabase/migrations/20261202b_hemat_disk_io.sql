-- 2 Des 2026: Supabase memperingatkan Disk IO budget hampir habis. Pembenahan (disetujui skp):
-- (1) Index LIVE Playfield versi ramping (tanpa product_name, 33 MB -> kecil); nama produk diambil dari tap_produk.
create index concurrently if not exists tap_orders_live_ramping_idx on public.tap_orders (dibuat_at)
  include (creator_username, product_id, order_id, settle_status) where content_type = 'LIVE';
create or replace function public.playfield_live_7hari()
 returns table(username text, member_id text, nama text, tier text, product_id text, product_name text, pesanan bigint, terakhir timestamptz)
 language sql stable security definer set search_path to 'public'
as $function$
  with m as (
    select id::text id, nama, tier, lower(substring(tiktok_profile_link from '@([A-Za-z0-9._]+)')) un
    from members where status = 'verified' and tiktok_profile_link like '%@%'
  ), o as (
    select lower(creator_username) un, product_id, count(distinct order_id) n, max(dibuat_at) t
    from tap_orders
    where content_type = 'LIVE' and dibuat_at > now() - interval '7 days' and settle_status in ('PENDING','SETTLED')
    group by 1, 2
  )
  select o.un, m.id, m.nama, m.tier, o.product_id, p.product_name, o.n, o.t
  from o join m on m.un = o.un left join tap_produk p on p.product_id = o.product_id;
$function$;
-- (2) Hitungan creator_gmv_90h (hanya dipakai status FastMoss "terindikasi") tiap 6 jam, bukan tiap jam.
select cron.alter_job(12, schedule := '7 */6 * * *');
-- (3) BELUM dijalankan (perlu konfirmasi skp di laptop): hapus index dobel / tidak terpakai.
-- drop index concurrently if exists public.tap_orders_live_cover_idx;   -- diganti tap_orders_live_ramping_idx
-- drop index concurrently if exists public.tap_orders_order_idx;        -- 0 kali dipakai sejak Juli
-- drop index concurrently if exists public.tap_orders_dibuat_idx;       -- sama persis dengan tap_orders_dibuat_at_idx
-- drop index concurrently if exists public.tap_orders_dibuat_cover_idx; -- tercakup tap_orders_aura_cover_idx
