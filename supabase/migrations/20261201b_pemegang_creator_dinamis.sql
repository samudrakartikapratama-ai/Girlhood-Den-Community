-- Pemegang creator: pilihan diambil dari tim aktif (aura_staff.pemegang_kunci), bukan lagi tetap Caca/Riche.
-- Daftar berisi semua creator terdaftar + yang jualan lewat link Saturnine. Ada handover massal dan riwayat perpindahan.

create table if not exists public.kantor_pemegang_riwayat (
  id bigint generated always as identity primary key,
  username text not null,
  dari text,
  ke text,
  oleh text,
  dibuat_at timestamptz not null default now()
);
alter table public.kantor_pemegang_riwayat enable row level security;
grant select, insert on public.kantor_pemegang_riwayat to service_role;

-- Pilihan pemegang = staf aktif yang punya kunci pemegang
create or replace function public.kantor_pemegang_opsi()
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select case when public.kantor_peran() is null then null else coalesce(jsonb_agg(jsonb_build_object(
    'kunci', a.pemegang_kunci, 'nama', s.nama, 'jalur', a.jalur, 'aktif', s.is_active) order by s.is_active desc, a.jalur desc, s.nama), '[]') end
  from aura_staff a join internal_staff s on s.id = a.staff_id
  where a.pemegang_kunci is not null
    and (s.is_active or exists (select 1 from kantor_pemegang k where k.pemegang = a.pemegang_kunci));
$$;

-- Daftar: semua creator terdaftar (members) + yang jualan 2 bulan terakhir + yang sudah dipegang
create or replace function public.kantor_pemegang_list()
returns jsonb language sql stable security definer set search_path to 'public' as $$
  with w as (select (date_trunc('month', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta') ini,
                    ((date_trunc('month', now() at time zone 'Asia/Jakarta') - interval '1 month') at time zone 'Asia/Jakarta') lalu),
  g as (select lower(creator_username) u,
               coalesce(sum(gmv) filter (where dibuat_at >= w.ini), 0) gmv_ini,
               coalesce(sum(gmv) filter (where dibuat_at < w.ini), 0) gmv_lalu
        from tap_orders, w where fully_return is distinct from 'Yes' and creator_username is not null and dibuat_at >= w.lalu group by 1),
  m as (select distinct on (public.handle_tiktok(tiktok_profile_link)) public.handle_tiktok(tiktok_profile_link) u, nama, verified_at
        from members where status = 'verified' and public.handle_tiktok(tiktok_profile_link) is not null
        order by public.handle_tiktok(tiktok_profile_link), verified_at desc nulls last),
  semua as (select u from g union select u from m union select username from kantor_pemegang)
  select case when public.kantor_peran() is null then null else coalesce(jsonb_agg(jsonb_build_object(
    'u', semua.u, 'nama', m.nama, 'daftar', m.u is not null,
    'baru', coalesce(m.verified_at >= now() - interval '14 days', false),
    'ini', round(coalesce(g.gmv_ini, 0)), 'lalu', round(coalesce(g.gmv_lalu, 0)), 'p', k.pemegang, 'oleh', k.diubah_oleh)
    order by greatest(coalesce(g.gmv_ini, 0), coalesce(g.gmv_lalu, 0)) desc, m.verified_at desc nulls last, semua.u), '[]') end
  from semua left join g on g.u = semua.u left join m on m.u = semua.u left join kantor_pemegang k on k.username = semua.u;
$$;

create or replace function public.kantor_pemegang_set(p_username text, p_pemegang text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_nama text; v_lama text; v_u text := lower(trim(both '@' from trim(p_username)));
begin
  if public.kantor_peran() is null then raise exception 'KANTOR_BUKAN_INTERNAL'; end if;
  select nama into v_nama from internal_staff where id = public.kantor_staff_id();
  select pemegang into v_lama from kantor_pemegang where username = v_u;
  if coalesce(p_pemegang, '') = '' then
    delete from kantor_pemegang where username = v_u;
  elsif exists (select 1 from aura_staff a join internal_staff s on s.id = a.staff_id where a.pemegang_kunci = p_pemegang and s.is_active) then
    insert into kantor_pemegang (username, pemegang, diubah_oleh, diubah_at) values (v_u, p_pemegang, v_nama, now())
    on conflict (username) do update set pemegang = excluded.pemegang, diubah_oleh = excluded.diubah_oleh, diubah_at = now();
  else raise exception 'PEMEGANG_TIDAK_DIKENAL'; end if;
  if v_lama is distinct from nullif(p_pemegang, '') then
    insert into kantor_pemegang_riwayat (username, dari, ke, oleh) values (v_u, v_lama, nullif(p_pemegang, ''), v_nama);
  end if;
end $$;

-- Handover: pindahkan SEMUA creator dari satu pemegang ke pemegang lain (khusus CEO/COO)
create or replace function public.kantor_pemegang_pindah(p_dari text, p_ke text)
returns int language plpgsql security definer set search_path to 'public' as $$
declare v_nama text; n int;
begin
  if public.kantor_peran() not in ('ceo', 'coo') then raise exception 'KHUSUS_PIMPINAN'; end if;
  if p_dari = p_ke then return 0; end if;
  if not exists (select 1 from aura_staff a join internal_staff s on s.id = a.staff_id where a.pemegang_kunci = p_ke and s.is_active) then
    raise exception 'PEMEGANG_TIDAK_DIKENAL'; end if;
  select nama into v_nama from internal_staff where id = public.kantor_staff_id();
  insert into kantor_pemegang_riwayat (username, dari, ke, oleh) select username, p_dari, p_ke, v_nama || ' (handover)' from kantor_pemegang where pemegang = p_dari;
  update kantor_pemegang set pemegang = p_ke, diubah_oleh = v_nama || ' (handover)', diubah_at = now() where pemegang = p_dari;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.kantor_pemegang_opsi() from public, anon;
revoke all on function public.kantor_pemegang_pindah(text, text) from public, anon;
grant execute on function public.kantor_pemegang_opsi() to authenticated;
grant execute on function public.kantor_pemegang_pindah(text, text) to authenticated;

-- Progres target: dijumlah per JALUR pemegang (top creator / komunitas), bukan per nama orang, supaya handover tidak memutus target
create or replace function public.kantor_progres(p_bulan date default (date_trunc('month', now() at time zone 'Asia/Jakarta'))::date)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  with w as (select (p_bulan::timestamp at time zone 'Asia/Jakarta') a, ((p_bulan + interval '1 month')::timestamp at time zone 'Asia/Jakarta') b,
                    ((p_bulan - interval '1 month')::timestamp at time zone 'Asia/Jakarta') l,
                    extract(day from (p_bulan + interval '1 month' - interval '1 day'))::numeric hari_bulan,
                    extract(day from (p_bulan - interval '1 day'))::numeric hari_lalu),
  o as (select lower(t.creator_username) u, sum(t.gmv) filter (where t.dibuat_at >= w.a) g, sum(t.gmv) filter (where t.dibuat_at < w.a) gl,
               count(distinct t.product_id) filter (where t.dibuat_at >= w.a) produk, max(t.dibuat_at) filter (where t.dibuat_at >= w.a) terakhir
        from tap_orders t, w where t.fully_return is distinct from 'Yes' and t.creator_username is not null and t.dibuat_at >= w.l and t.dibuat_at < w.b group by 1),
  orang as (select a.pemegang_kunci kunci, a.jalur, s.nama from aura_staff a join internal_staff s on s.id = a.staff_id where a.pemegang_kunci is not null),
  c as (select o.*, coalesce(o.g, 0) gi, coalesce(o.gl, 0) gll, coalesce(k.pemegang, 'belum') pemegang, coalesce(r.jalur, 'belum') jalur
        from o left join kantor_pemegang k on k.username = o.u left join orang r on r.kunci = k.pemegang),
  d as (select greatest(least(extract(epoch from (coalesce((select max(terakhir) from o), (select a from w)) - (select a from w))) / 86400, (select hari_bulan from w)), 0.5) hari_jalan,
               (select hari_bulan from w) hari_bulan, (select hari_lalu from w) hari_lalu),
  s as (select coalesce(sum(gi) filter (where jalur = 'top_creator'), 0) top, coalesce(sum(gi) filter (where jalur = 'komunitas'), 0) komunitas, coalesce(sum(gi), 0) total from c),
  tb as (select max(bulan) bulan from kantor_target where bulan <= p_bulan),
  baris as (
    select k.kunci, k.nama, k.pemegang, k.target,
      case k.kunci when 'total_gmv' then s.total when 'caca_gmv' then s.top when 'komunitas_gmv' then s.komunitas
        when 'ara_endorse' then (select coalesce(sum(e.nilai), 0) from kantor_endorse e where e.tanggal >= p_bulan and e.tanggal < p_bulan + interval '1 month') end aktual
    from kantor_target k, s, tb where k.bulan = tb.bulan)
  select jsonb_build_object(
    'bulan', to_char(p_bulan, 'YYYY-MM'),
    'data_sampai', to_char((select max(terakhir) from o) at time zone 'Asia/Jakarta', 'DD Mon HH24.MI'),
    'hari_jalan', round((select hari_jalan from d), 1), 'hari_bulan', (select hari_bulan from d),
    'target', coalesce((select jsonb_agg(jsonb_build_object(
        'kunci', kunci, 'nama', nama, 'pemegang', pemegang, 'target', target, 'aktual', aktual,
        'proyeksi', round(aktual / (select hari_jalan from d) * (select hari_bulan from d)),
        'persen', round(100 * aktual / nullif(target, 0), 1),
        'perlu_per_hari', round(greatest(target - aktual, 0) / greatest((select hari_bulan - hari_jalan from d), 0.5)),
        'status', case when aktual / (select hari_jalan from d) * (select hari_bulan from d) >= target then 'hijau' else 'merah' end)
      order by kunci) from baris), '[]'),
    'per_orang', coalesce((select jsonb_agg(jsonb_build_object(
        'nama', r.nama, 'jalur', r.jalur,
        'creator_dipegang', (select count(*) from kantor_pemegang k where k.pemegang = r.kunci),
        'jualan_bulan_ini', (select count(*) from c where c.pemegang = r.kunci and gi > 0),
        'gmv_bulan_ini', (select round(coalesce(sum(gi), 0)) from c where c.pemegang = r.kunci),
        'gmv_bulan_lalu', (select round(coalesce(sum(gll), 0)) from c where c.pemegang = r.kunci),
        'rata_produk_per_creator', (select round(avg(produk), 1) from c where c.pemegang = r.kunci and gi > 0),
        'turun_separuh', (select count(*) from c, d where c.pemegang = r.kunci and gll >= 1000000 and gi / d.hari_jalan < 0.5 * gll / d.hari_lalu)))
      from orang r where exists (select 1 from kantor_pemegang k where k.pemegang = r.kunci)), '[]'),
    'belum_dipegang', jsonb_build_object('creator', (select count(*) from c where pemegang = 'belum' and gi > 0), 'gmv', (select round(coalesce(sum(gi), 0)) from c where pemegang = 'belum')),
    'creator_aktif_total', (select count(*) from c where gi > 0)
  );
$$;

-- Label target top creator: bukan nama orang lagi
update public.kantor_target set nama = 'GMV top creator Rp50 jt+', pemegang = 'Tim top creator' where kunci = 'caca_gmv';
update public.kantor_target set pemegang = 'Tim komunitas & AE' where kunci = 'komunitas_gmv';

-- Check lama (hanya caca/riche) membuat simpan ke Fitri gagal; validasi sekarang di fungsi set/pindah
alter table public.kantor_pemegang drop constraint if exists kantor_pemegang_pemegang_check;
