-- Menu Kandidat MCN Solo (docs/SPEC-kandidat-mcn.md)
-- Semua tabel RLS aktif tanpa policy: akses hanya lewat fungsi di bawah.

create table if not exists public.mcn_kandidat (
  id uuid primary key default gen_random_uuid(),
  nama text not null check (char_length(nama) between 2 and 80),
  umur int check (umur between 15 and 60),
  tiktok text check (char_length(tiktok) <= 60),
  jalur text not null check (jalur in ('gathering','audisi','affiliator')),
  angkatan int not null default 1 check (angkatan between 1 and 999),
  tanggal_audisi date not null,
  status text not null default 'audisi'
    check (status in ('audisi','rekap','bootcamp','rapor','percobaan','rapor_akhir','kontrak','komunitas')),
  lanjut boolean not null default false,
  foto_drive_id text,
  host_id uuid references public.lab_host(id),
  mulai_percobaan date,
  dibuat_oleh uuid references public.internal_staff(id),
  drive_folder_id text,
  dibuat_at timestamptz not null default now()
);
create index if not exists mcn_kandidat_tanggal on public.mcn_kandidat (tanggal_audisi desc);

create table if not exists public.mcn_nilai (
  id uuid primary key default gen_random_uuid(),
  kandidat_id uuid not null references public.mcn_kandidat(id),
  fase text not null check (fase in ('obrolan','kamera')),
  penilai uuid not null references public.internal_staff(id),
  poin jsonb not null,
  firasat text check (firasat in ('bakal_jadi','ragu','belum')),
  alasan text check (char_length(alasan) <= 300),
  masukan text check (char_length(masukan) <= 300),
  dibuat_at timestamptz not null default now(),
  unique (kandidat_id, fase, penilai)
);

create table if not exists public.mcn_berkas (
  id uuid primary key default gen_random_uuid(),
  kandidat_id uuid not null references public.mcn_kandidat(id),
  jenis text not null check (jenis in ('foto','tes_kamera','ulang')),
  drive_file_id text not null unique,
  ukuran bigint,
  hp text,
  diunggah_oleh uuid references public.internal_staff(id),
  diunggah_at timestamptz not null default now()
);
create index if not exists mcn_berkas_kandidat on public.mcn_berkas (kandidat_id);

create table if not exists public.mcn_keputusan (
  id uuid primary key default gen_random_uuid(),
  kandidat_id uuid not null references public.mcn_kandidat(id),
  tahap text not null check (tahap in ('rekap','rapor','akhir')),
  saran text not null check (saran in ('lanjut','berhenti')),
  bukti text check (char_length(bukti) <= 1000),
  dikirim_oleh uuid references public.internal_staff(id),
  dikirim_at timestamptz not null default now(),
  keputusan text check (keputusan in ('lanjut','berhenti')),
  catatan_leader text check (char_length(catatan_leader) <= 500),
  diputuskan_at timestamptz,
  unique (kandidat_id, tahap)
);

create table if not exists public.mcn_hadir (
  kandidat_id uuid not null references public.mcn_kandidat(id),
  hari int not null check (hari between 1 and 7),
  hadir boolean not null,
  dicatat_oleh uuid references public.internal_staff(id),
  primary key (kandidat_id, hari)
);

create table if not exists public.mcn_mingguan (
  kandidat_id uuid not null references public.mcn_kandidat(id),
  minggu_mulai date not null,
  ringkasan jsonb not null,
  perbaikan text check (char_length(perbaikan) <= 300),
  primary key (kandidat_id, minggu_mulai)
);

-- Sambungan Google Drive (hanya edge function / service role)
create table if not exists public.mcn_google (
  id int primary key default 1 check (id = 1),
  refresh_token text,
  email text,
  folder_id text,
  oauth_state text,
  oauth_state_at timestamptz,
  diperbarui_at timestamptz not null default now()
);

alter table public.mcn_kandidat enable row level security;
alter table public.mcn_nilai enable row level security;
alter table public.mcn_berkas enable row level security;
alter table public.mcn_keputusan enable row level security;
alter table public.mcn_hadir enable row level security;
alter table public.mcn_mingguan enable row level security;
alter table public.mcn_google enable row level security;
revoke all on public.mcn_kandidat, public.mcn_nilai, public.mcn_berkas, public.mcn_keputusan,
  public.mcn_hadir, public.mcn_mingguan, public.mcn_google from anon, authenticated;

-- 'pimpinan' | 'mcn' | null
create or replace function public.mcn_akses() returns text
language sql stable security definer set search_path = public as $$
  select case
    when public.kantor_peran() in ('ceo','coo') then 'pimpinan'
    when exists (select 1 from aura_staff where staff_id = public.kantor_staff_id() and tim = 'mcn') then 'mcn'
    else null end;
$$;

create or replace function public.mcn_wajib(p_pimpinan boolean default false) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare a text := public.mcn_akses(); sid uuid := public.kantor_staff_id();
begin
  if a is null or (p_pimpinan and a <> 'pimpinan') then raise exception 'BUKAN_AKSES' using errcode = '42501'; end if;
  -- sama seperti fungsi Aura lain: sesi harus sudah lolos passkey
  if not public.aura_sesi_sah(nullif(auth.jwt() ->> 'session_id', '')::uuid, sid) then
    raise exception 'PERLU_PASSKEY' using errcode = '42501'; end if;
  return sid;
end $$;

create or replace function public._mcn_rata(p_kandidat uuid, p_fase text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'n', count(*),
    'rata', round(avg((select avg(v::numeric) from jsonb_each_text(poin) x(k, v))), 1),
    'bakal_jadi', count(*) filter (where firasat = 'bakal_jadi'),
    'ragu', count(*) filter (where firasat = 'ragu'),
    'belum', count(*) filter (where firasat = 'belum'))
  from mcn_nilai where kandidat_id = p_kandidat and fase = p_fase;
$$;

create or replace function public.mcn_ringkas() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare saya uuid := public.mcn_wajib(); hasil jsonb;
begin
  select coalesce(jsonb_agg(x order by x->>'tanggal_audisi' desc, x->>'nama'), '[]') into hasil from (
    select jsonb_build_object(
      'id', k.id, 'nama', k.nama, 'umur', k.umur, 'tiktok', k.tiktok, 'jalur', k.jalur, 'angkatan', k.angkatan,
      'tanggal_audisi', k.tanggal_audisi, 'status', k.status, 'lanjut', k.lanjut, 'ada_foto', k.foto_drive_id is not null,
      'obrolan', public._mcn_rata(k.id, 'obrolan'), 'kamera', public._mcn_rata(k.id, 'kamera'),
      'video', (select count(*) from mcn_berkas b where b.kandidat_id = k.id and b.jenis <> 'foto'),
      'saya_obrolan', exists (select 1 from mcn_nilai n where n.kandidat_id = k.id and n.fase = 'obrolan' and n.penilai = saya),
      'saya_kamera', exists (select 1 from mcn_nilai n where n.kandidat_id = k.id and n.fase = 'kamera' and n.penilai = saya),
      'menunggu', (select jsonb_build_object('tahap', d.tahap, 'saran', d.saran, 'bukti', d.bukti, 'dikirim_at', d.dikirim_at)
                   from mcn_keputusan d where d.kandidat_id = k.id and d.keputusan is null order by d.dikirim_at desc limit 1),
      'terakhir', (select jsonb_build_object('tahap', d.tahap, 'keputusan', d.keputusan, 'catatan', d.catatan_leader, 'diputuskan_at', d.diputuskan_at)
                   from mcn_keputusan d where d.kandidat_id = k.id and d.keputusan is not null order by d.diputuskan_at desc limit 1)
    ) x from mcn_kandidat k order by k.tanggal_audisi desc limit 300) s;
  return jsonb_build_object('akses', public.mcn_akses(), 'saya', saya, 'kandidat', hasil,
    'drive', exists (select 1 from mcn_google where refresh_token is not null));
end $$;

create or replace function public.mcn_kandidat_tambah(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare saya uuid := public.mcn_wajib(); id_baru uuid;
begin
  insert into mcn_kandidat (nama, umur, tiktok, jalur, angkatan, tanggal_audisi, dibuat_oleh)
  values (btrim(p->>'nama'), nullif(p->>'umur','')::int, nullif(btrim(p->>'tiktok'),''), p->>'jalur',
          coalesce(nullif(p->>'angkatan','')::int, 1), coalesce(nullif(p->>'tanggal_audisi','')::date, (now() at time zone 'Asia/Jakarta')::date), saya)
  returning id into id_baru;
  return id_baru;
end $$;

create or replace function public.mcn_nilai_simpan(p_kandidat uuid, p_fase text, p_poin jsonb, p_firasat text, p_alasan text, p_masukan text)
returns void language plpgsql security definer set search_path = public as $$
declare saya uuid := public.mcn_wajib(); k text; v text;
begin
  if (select status from mcn_kandidat where id = p_kandidat) is distinct from 'audisi' then
    raise exception 'TAHAP_SUDAH_LEWAT' using errcode = '22023'; end if;
  if jsonb_typeof(p_poin) <> 'object' or (select count(*) from jsonb_object_keys(p_poin)) not between 1 and 6 then
    raise exception 'POIN_TIDAK_VALID' using errcode = '22023'; end if;
  for k, v in select * from jsonb_each_text(p_poin) loop
    if char_length(k) > 40 or v !~ '^[1-5]$' then raise exception 'POIN_TIDAK_VALID' using errcode = '22023'; end if;
  end loop;
  insert into mcn_nilai (kandidat_id, fase, penilai, poin, firasat, alasan, masukan)
  values (p_kandidat, p_fase, saya, p_poin, p_firasat, nullif(btrim(p_alasan),''), nullif(btrim(p_masukan),''))
  on conflict (kandidat_id, fase, penilai) do update
    set poin = excluded.poin, firasat = excluded.firasat, alasan = excluded.alasan, masukan = excluded.masukan, dibuat_at = now();
end $$;

create or replace function public.mcn_detail(p_kandidat uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare saya uuid := public.mcn_wajib(); pimp boolean := public.mcn_akses() = 'pimpinan'; k mcn_kandidat;
begin
  select * into k from mcn_kandidat where id = p_kandidat;
  if k.id is null then raise exception 'TIDAK_ADA' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'kandidat', to_jsonb(k) - 'foto_drive_id' - 'dibuat_oleh' || jsonb_build_object('ada_foto', k.foto_drive_id is not null),
    -- nilai rekan baru terlihat setelah penilai menyimpan nilainya sendiri untuk fase itu
    'nilai', coalesce((select jsonb_agg(jsonb_build_object('fase', n.fase, 'penilai', s.nama, 'saya', n.penilai = saya, 'poin', n.poin,
        'firasat', n.firasat, 'alasan', n.alasan, 'masukan', n.masukan, 'rata',
        round((select avg(v::numeric) from jsonb_each_text(n.poin) x(kk, v)), 1)) order by n.fase, n.dibuat_at)
      from mcn_nilai n join internal_staff s on s.id = n.penilai
      where n.kandidat_id = k.id and (pimp or n.penilai = saya or exists (select 1 from mcn_nilai m where m.kandidat_id = k.id and m.fase = n.fase and m.penilai = saya))), '[]'),
    'berkas', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'jenis', b.jenis, 'hp', b.hp, 'oleh', s.nama, 'at', b.diunggah_at) order by b.diunggah_at)
      from mcn_berkas b left join internal_staff s on s.id = b.diunggah_oleh where b.kandidat_id = k.id), '[]'),
    'keputusan', coalesce((select jsonb_agg(jsonb_build_object('tahap', d.tahap, 'saran', d.saran, 'bukti', d.bukti, 'dikirim_at', d.dikirim_at,
        'keputusan', d.keputusan, 'catatan', d.catatan_leader, 'diputuskan_at', d.diputuskan_at) order by d.dikirim_at)
      from mcn_keputusan d where d.kandidat_id = k.id), '[]'),
    'hadir', coalesce((select jsonb_object_agg(h.hari, h.hadir) from mcn_hadir h where h.kandidat_id = k.id), '{}'),
    'live', coalesce((select jsonb_agg(jsonb_build_object('tanggal', l.tanggal, 'status', l.status,
        'gmv', l.angka->'total'->'gmv', 'penonton', l.angka->'total'->'penonton', 'klik', l.angka->'rasio'->'klik_produk',
        'bayar', l.angka->'rasio'->'bayar') order by l.tanggal, l.dibuat_at)
      from lab_live l where k.host_id is not null and l.host_id = k.host_id), '[]'),
    'mingguan', coalesce((select jsonb_agg(jsonb_build_object('minggu_mulai', w.minggu_mulai, 'ringkasan', w.ringkasan, 'perbaikan', w.perbaikan) order by w.minggu_mulai desc)
      from mcn_mingguan w where w.kandidat_id = k.id), '[]'),
    'pimpinan', pimp);
end $$;

create or replace function public.mcn_lanjut_set(p_kandidat uuid, p_lanjut boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.mcn_wajib();
  update mcn_kandidat set lanjut = p_lanjut where id = p_kandidat and status = 'audisi';
  if not found then raise exception 'TAHAP_SUDAH_LEWAT' using errcode = '22023'; end if;
end $$;

create or replace function public.mcn_rekap_kirim(p_tanggal date) returns int
language plpgsql security definer set search_path = public as $$
declare saya uuid := public.mcn_wajib(); n int;
begin
  with c as (
    update mcn_kandidat k set status = 'rekap' where k.tanggal_audisi = p_tanggal and k.status = 'audisi' returning k.*)
  insert into mcn_keputusan (kandidat_id, tahap, saran, bukti, dikirim_oleh)
  select c.id, 'rekap', case when c.lanjut then 'lanjut' else 'berhenti' end,
         'Obrolan ' || replace(coalesce((public._mcn_rata(c.id,'obrolan')->>'rata'), '-'), '.', ',') || ' · tes kamera ' || replace(coalesce((public._mcn_rata(c.id,'kamera')->>'rata'), '-'), '.', ','),
         saya from c
  on conflict (kandidat_id, tahap) do update set saran = excluded.saran, bukti = excluded.bukti, dikirim_at = now(),
     dikirim_oleh = excluded.dikirim_oleh, keputusan = null, diputuskan_at = null;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.mcn_rapor_kirim(p_kandidat uuid, p_saran text, p_bukti text) returns void
language plpgsql security definer set search_path = public as $$
declare saya uuid := public.mcn_wajib(); st text; v_tahap text;
begin
  if char_length(btrim(coalesce(p_bukti,''))) < 5 then raise exception 'BUKTI_KOSONG' using errcode = '22023'; end if;
  select status into st from mcn_kandidat where id = p_kandidat for update;
  v_tahap := case st when 'bootcamp' then 'rapor' when 'percobaan' then 'akhir' else null end;
  if v_tahap is null then raise exception 'TAHAP_SUDAH_LEWAT' using errcode = '22023'; end if;
  insert into mcn_keputusan (kandidat_id, tahap, saran, bukti, dikirim_oleh) values (p_kandidat, v_tahap, p_saran, btrim(p_bukti), saya)
  on conflict (kandidat_id, tahap) do update set saran = excluded.saran, bukti = excluded.bukti, dikirim_at = now(),
     dikirim_oleh = excluded.dikirim_oleh, keputusan = null, diputuskan_at = null;
  update mcn_kandidat set status = case v_tahap when 'rapor' then 'rapor' else 'rapor_akhir' end where id = p_kandidat;
end $$;

create or replace function public.mcn_putus(p_kandidat uuid, p_keputusan text, p_catatan text) returns text
language plpgsql security definer set search_path = public as $$
declare k mcn_kandidat; v_tahap text; baru text; host uuid;
begin
  perform public.mcn_wajib(true);
  if p_keputusan not in ('lanjut','berhenti') then raise exception 'KEPUTUSAN_TIDAK_VALID' using errcode = '22023'; end if;
  select * into k from mcn_kandidat where id = p_kandidat for update;
  v_tahap := case k.status when 'rekap' then 'rekap' when 'rapor' then 'rapor' when 'rapor_akhir' then 'akhir' else null end;
  if v_tahap is null then raise exception 'TIDAK_MENUNGGU' using errcode = '22023'; end if;
  baru := case when p_keputusan = 'berhenti' then 'komunitas'
               when v_tahap = 'rekap' then 'bootcamp' when v_tahap = 'rapor' then 'percobaan' else 'kontrak' end;
  update mcn_keputusan set keputusan = p_keputusan, catatan_leader = nullif(btrim(p_catatan),''), diputuskan_at = now()
   where kandidat_id = k.id and mcn_keputusan.tahap = v_tahap;
  if baru = 'bootcamp' and k.host_id is null then
    insert into lab_host (nama) values (k.nama || ' (kandidat MCN)') returning id into host;
    update mcn_kandidat set host_id = host where id = k.id;
  end if;
  update mcn_kandidat set status = baru,
    mulai_percobaan = case when baru = 'percobaan' then (now() at time zone 'Asia/Jakarta')::date else mulai_percobaan end
   where id = k.id;
  return baru;
end $$;

create or replace function public.mcn_hadir_set(p_kandidat uuid, p_hari int, p_hadir boolean) returns void
language plpgsql security definer set search_path = public as $$
declare saya uuid := public.mcn_wajib();
begin
  if (select status from mcn_kandidat where id = p_kandidat) <> 'bootcamp' then raise exception 'TAHAP_SUDAH_LEWAT' using errcode = '22023'; end if;
  insert into mcn_hadir (kandidat_id, hari, hadir, dicatat_oleh) values (p_kandidat, p_hari, p_hadir, saya)
  on conflict (kandidat_id, hari) do update set hadir = excluded.hadir, dicatat_oleh = excluded.dicatat_oleh;
end $$;

create or replace function public.mcn_perbaikan_simpan(p_kandidat uuid, p_minggu date, p_teks text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.mcn_wajib();
  update mcn_mingguan set perbaikan = nullif(btrim(p_teks),'') where kandidat_id = p_kandidat and minggu_mulai = p_minggu;
  if not found then raise exception 'TIDAK_ADA' using errcode = 'P0002'; end if;
end $$;

-- Dijalankan cron Senin pagi: ringkasan minggu lalu (Senin–Minggu) untuk kandidat percobaan
create or replace function public.mcn_mingguan_buat() returns int
language plpgsql security definer set search_path = public as $$
declare mulai date := (date_trunc('week', (now() at time zone 'Asia/Jakarta')) - interval '7 days')::date; n int;
begin
  insert into mcn_mingguan (kandidat_id, minggu_mulai, ringkasan)
  select k.id, mulai, jsonb_build_object(
    'live', (select count(*) from lab_live l where l.host_id = k.host_id and l.tanggal between mulai and mulai + 6),
    'gmv', (select coalesce(sum((l.angka->'total'->>'gmv')::numeric), 0) from lab_live l where l.host_id = k.host_id and l.tanggal between mulai and mulai + 6),
    'gmv_sebelumnya', (select coalesce(sum((l.angka->'total'->>'gmv')::numeric), 0) from lab_live l where l.host_id = k.host_id and l.tanggal between mulai - 7 and mulai - 1),
    'klik', (select round(avg((l.angka->'rasio'->>'klik_produk')::numeric), 1) from lab_live l where l.host_id = k.host_id and l.tanggal between mulai and mulai + 6))
  from mcn_kandidat k where k.status = 'percobaan' and k.host_id is not null
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.mcn_akses(), public.mcn_wajib(boolean), public._mcn_rata(uuid, text), public.mcn_ringkas(),
  public.mcn_kandidat_tambah(jsonb), public.mcn_nilai_simpan(uuid, text, jsonb, text, text, text), public.mcn_detail(uuid),
  public.mcn_lanjut_set(uuid, boolean), public.mcn_rekap_kirim(date), public.mcn_rapor_kirim(uuid, text, text),
  public.mcn_putus(uuid, text, text), public.mcn_hadir_set(uuid, int, boolean), public.mcn_perbaikan_simpan(uuid, date, text),
  public.mcn_mingguan_buat() from public, anon, authenticated;
grant execute on function public.mcn_akses(), public.mcn_ringkas(), public.mcn_kandidat_tambah(jsonb),
  public.mcn_nilai_simpan(uuid, text, jsonb, text, text, text), public.mcn_detail(uuid), public.mcn_lanjut_set(uuid, boolean),
  public.mcn_rekap_kirim(date), public.mcn_rapor_kirim(uuid, text, text), public.mcn_putus(uuid, text, text),
  public.mcn_hadir_set(uuid, int, boolean), public.mcn_perbaikan_simpan(uuid, date, text) to authenticated;

select cron.schedule('mcn-mingguan', '0 0 * * 1', $$select public.mcn_mingguan_buat()$$);
