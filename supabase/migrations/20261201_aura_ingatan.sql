-- Ingatan jangka panjang Aura per staf: rangkuman permanen dari semua obrolan, diperbarui tiap malam.
-- Tidak boleh dihapus (hanya diperbarui oleh rangkuman malam). Log token dipakai untuk mengukur biaya.
create table if not exists public.aura_ingatan (
  staff_id uuid primary key references public.internal_staff(id),
  isi text not null default '',
  sampai_id bigint not null default 0,
  diperbarui_at timestamptz not null default now()
);
create table if not exists public.aura_ingatan_log (
  id bigint generated always as identity primary key,
  staff_id uuid not null references public.internal_staff(id),
  dibuat_at timestamptz not null default now(),
  jumlah_pesan int not null,
  token_masuk int not null,
  token_keluar int not null,
  model text not null
);
alter table public.aura_ingatan enable row level security;
alter table public.aura_ingatan_log enable row level security;
grant select, insert, update on public.aura_ingatan to service_role;
grant select, insert on public.aura_ingatan_log to service_role;

drop trigger if exists aura_ingatan_tolak_hapus on public.aura_ingatan;
create trigger aura_ingatan_tolak_hapus before delete on public.aura_ingatan
  for each row execute function public.aura_tolak_hapus();

-- Rangkuman malam 22.00 WIB (15.00 UTC)
select cron.unschedule('aura_ingatan_malam') where exists (select 1 from cron.job where jobname = 'aura_ingatan_malam');
select cron.schedule('aura_ingatan_malam', '0 15 * * *', $$ select net.http_post(url := 'https://ovfwbjeotrhkzjaxpuwq.supabase.co/functions/v1/aura', headers := jsonb_build_object('content-type','application/json','x-kantor-kunci',(select decrypted_secret from vault.decrypted_secrets where name='kantor_olah_secret')), body := '{"aksi":"rangkum"}'::jsonb, timeout_milliseconds := 150000); $$);
