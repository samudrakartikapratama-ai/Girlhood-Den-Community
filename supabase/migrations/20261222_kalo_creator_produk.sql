-- Top 10 produk per creator per periode (Kalodata). Hanya dibaca lewat RPC prioritas_saya.
create table if not exists public.kalo_creator_produk (
  username text not null, periode text not null, urut int not null,
  product_id text, nama text, toko text, gmv numeric, terjual numeric, kategori text,
  diambil_at timestamptz default now(),
  primary key (username, periode, urut));
alter table public.kalo_creator_produk enable row level security;
