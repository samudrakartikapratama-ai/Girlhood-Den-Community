-- 1 Des 2026: perbaikan dari evaluasi harian Aura (disetujui skp).

-- (1) Query brand di Aura timeout: product_name ILIKE pada tap_orders sebulan butuh ±9 detik (batas 8 detik).
-- Daftar produk kecil (±600 baris) disimpan terpisah, jadi filter brand cukup lewat product_id (index, ±1 detik).
create table if not exists public.tap_produk (
  product_id text primary key,
  product_name text,
  terakhir_at timestamptz
);
insert into public.tap_produk (product_id, product_name, terakhir_at)
select distinct on (product_id) product_id, product_name, dibuat_at
from public.tap_orders where product_id is not null
order by product_id, dibuat_at desc
on conflict (product_id) do nothing;

create or replace function public.tap_produk_catat() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.product_id is not null then
    insert into tap_produk (product_id, product_name, terakhir_at) values (new.product_id, new.product_name, new.dibuat_at)
    on conflict (product_id) do update set product_name = excluded.product_name, terakhir_at = excluded.terakhir_at
      where tap_produk.terakhir_at is null or excluded.terakhir_at > tap_produk.terakhir_at;
  end if;
  return null;
end $$;
create trigger tap_produk_catat after insert or update of product_id, product_name on public.tap_orders
  for each row execute function public.tap_produk_catat();

alter table public.tap_produk enable row level security;
create policy bot_baca on public.tap_produk for select to kantor_bot_reader using (true);
grant select on public.tap_produk to kantor_bot_reader;

-- (2) Cron Creator Playfield kadang 500 (statement timeout) di playfield_live_7hari saat bersamaan dengan sync order.
-- Index khusus pesanan LIVE supaya query-nya cukup baca index.
create index if not exists tap_orders_live_cover_idx on public.tap_orders (dibuat_at)
  include (creator_username, product_id, order_id, settle_status, product_name)
  where content_type = 'LIVE';

-- (3) skp mengizinkan Fitri melihat nomor WA/email creator lewat Aura (alat kontak_creator).
-- Daftar staff_id yang boleh; tambah orang lain cukup ubah nilai ini.
insert into public.app_config (key, value)
select 'aura_akses_kontak', json_build_array(id)::text from public.internal_staff where nama = 'Fitri' and is_active
on conflict (key) do nothing;

-- (4) Index penutup untuk query Aura rentang panjang (termasuk order_id & content_type), dibuat CONCURRENTLY di luar transaksi:
-- create index concurrently if not exists tap_orders_aura_cover_idx on public.tap_orders (dibuat_at)
--   include (creator_username, product_id, gmv, fully_return, order_id, content_type);
-- Catatan: tap_orders_dibuat_cover_idx sekarang tercakup index ini (belum dihapus).
