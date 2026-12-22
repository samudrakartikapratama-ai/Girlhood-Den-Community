-- GMV total creator dari Kalodata (fungsi kalo-celah) dan daftar prioritas KOL (Wajib / Cadangan / Substitusi)
create table if not exists public.kalo_creator_total (
  username text not null, periode text not null, creator_id text, nickname text, gmv numeric, followers numeric,
  peringkat int, diambil_at timestamptz default now(), ketemu boolean default true, gmv_video numeric, gmv_live numeric, kategori text,
  primary key (username, periode));
alter table public.kalo_creator_total enable row level security;
create table if not exists public.creator_prioritas (
  username text primary key, pemegang text not null,
  kategori text check (kategori in ('wajib','cadangan','substitusi')),
  saran_sistem text check (saran_sistem in ('wajib','cadangan','substitusi')),
  urut int, gmv_total numeric, gmv_saturnine numeric, celah numeric, kategori_produk text, ketemu_kalodata boolean, periode text,
  alasan_ganti text, diubah_oleh text, diubah_at timestamptz, dihitung_at timestamptz default now());
alter table public.creator_prioritas enable row level security;
