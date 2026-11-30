-- Catatan staf permanen (aura_catatan), kunci hapus untuk catatan & laporan harian, target bulanan tetap (bulan tanpa baris memakai target terakhir).
-- Isi lengkap sama dengan migrasi "aura_catatan_dan_target_tetap" yang dijalankan di Supabase 30 Nov 2026.
create table if not exists public.aura_catatan (
  id bigint generated always as identity primary key,
  staff_id uuid not null references public.internal_staff(id),
  jenis text not null default 'lainnya' check (jenis in ('harian','meeting','ide_gmv','data','lainnya')),
  isi text not null check (length(isi) between 3 and 8000),
  dibuat_at timestamptz not null default now()
);
create index if not exists aura_catatan_staff_waktu on public.aura_catatan (staff_id, dibuat_at desc);
alter table public.aura_catatan enable row level security;
revoke all on public.aura_catatan from anon, authenticated;
grant select, insert on public.aura_catatan to service_role;
create or replace function public.aura_tolak_hapus() returns trigger language plpgsql set search_path = public as $$
begin raise exception 'Data % tidak boleh dihapus/diubah tanpa perintah skp', tg_table_name; end $$;
create trigger aura_catatan_jangan_hapus before delete or update on public.aura_catatan for each row execute function public.aura_tolak_hapus();
create trigger aura_laporan_jangan_hapus before delete on public.aura_laporan for each row execute function public.aura_tolak_hapus();
update public.kantor_target set nama = 'GMV total tim KOL + AE', pemegang = 'Tim KOL & AE', target = 2500000000 where kunci = 'total_gmv' and bulan = '2026-11-01';
update public.kantor_target set nama = 'Endorse AE', pemegang = 'Tim AE', target = 50000000 where kunci = 'ara_endorse' and bulan = '2026-11-01';
-- kantor_progres(): CTE tb = (select max(bulan) from kantor_target where bulan <= p_bulan), baris memakai k.bulan = tb.bulan.
