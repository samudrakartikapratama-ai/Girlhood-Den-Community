-- Prioritas Creator (Layer 1/2/3) di Aura > Tugas. Data: GMV total November (Kalodata) vs GMV lewat Saturnine November.
alter table public.creator_prioritas
  add column if not exists status_kontak text not null default 'belum',
  add column if not exists status_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'creator_prioritas_status_cek') then
    alter table public.creator_prioritas add constraint creator_prioritas_status_cek check (status_kontak in ('belum','dihubungi','responsif','tidak_respon'));
  end if;
end $$;

-- Hitung ulang angka & saran layer dari data November. Pilihan layer yang sudah diubah tim tidak ditimpa.
create or replace function public.prioritas_hitung()
returns void language plpgsql security definer set search_path = public as $$
begin
  with s as (
    select lower(creator_username) u, sum(gmv) g from tap_orders
    where dibuat_at >= '2026-11-01' and dibuat_at < '2026-12-01' group by 1),
  x as (
    select c.username, k.gmv tot, coalesce(s.g, 0) sat
    from creator_prioritas c
    left join kalo_creator_total k on k.username = lower(c.username) and k.periode = '2026-11'
    left join s on s.u = lower(c.username)),
  r as (
    select x.*, c.pemegang,
      case when x.tot is null then null else greatest(x.tot - x.sat, 0) end celah,
      row_number() over (partition by c.pemegang order by (x.tot is null), greatest(coalesce(x.tot,0) - x.sat, 0) desc) rn
    from x join creator_prioritas c using (username))
  update creator_prioritas c set
    gmv_total = r.tot, gmv_saturnine = r.sat, celah = r.celah, urut = r.rn,
    periode = 'November 2026', dihitung_at = now(),
    saran_sistem = case when r.tot is null or r.tot < 1e6 then null
      when r.rn <= 15 then 'wajib' when r.rn <= 25 then 'cadangan' when r.rn <= 40 then 'substitusi' end,
    kategori = case when c.diubah_at is not null then c.kategori
      when r.tot is null or r.tot < 1e6 then null
      when r.rn <= 15 then 'wajib' when r.rn <= 25 then 'cadangan' when r.rn <= 40 then 'substitusi' end
  from r where r.username = c.username;
end $$;
revoke all on function public.prioritas_hitung() from public, anon, authenticated;

-- Pemegang yang boleh dilihat: KOL hanya miliknya; pimpinan boleh memilih.
create or replace function public._prioritas_pemegang(p_pemegang text)
returns text language plpgsql stable security definer set search_path = public as $$
declare sid uuid := public.aura_wajib(); kunci text;
begin
  select pemegang_kunci into kunci from aura_staff where staff_id = sid;
  if coalesce(public.kantor_peran(), '') in ('ceo','coo') then return coalesce(nullif(p_pemegang, ''), kunci, 'riani'); end if;
  if kunci is null then raise exception 'BUKAN_KOL' using errcode = '42501'; end if;
  return kunci;
end $$;
revoke all on function public._prioritas_pemegang(text) from public, anon, authenticated;

create or replace function public.prioritas_saya(p_pemegang text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare peg text := public._prioritas_pemegang(p_pemegang);
begin
  return jsonb_build_object(
    'pemegang', peg,
    'pimpinan', coalesce(public.kantor_peran(), '') in ('ceo','coo'),
    'periode', 'November 2026',
    'kuota', jsonb_build_object('wajib', 15, 'cadangan', 10, 'substitusi', 15),
    'ringkas', (select jsonb_build_object('creator', count(*), 'ditarik', count(gmv_total), 'luar', coalesce(sum(celah),0), 'saturnine', coalesce(sum(gmv_saturnine),0))
                from creator_prioritas where pemegang = peg),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'u', c.username, 'layer', c.kategori, 'saran', c.saran_sistem, 'status', c.status_kontak,
        'tot', c.gmv_total, 'sat', c.gmv_saturnine, 'celah', c.celah, 'diubah', c.diubah_at is not null,
        'produk', (select coalesce(jsonb_agg(jsonb_build_object('n', p.nama, 'g', p.gmv, 'k', split_part(p.kategori, ' > ', 2)) order by p.urut), '[]')
                   from kalo_creator_produk p where p.username = lower(c.username) and p.periode = '2026-11'))
        order by (c.kategori is null), c.urut)
      from creator_prioritas c
      where c.pemegang = peg and (c.kategori is not null or c.urut <= 80)), '[]'));
end $$;

create or replace function public.prioritas_ubah(p_username text, p_layer text, p_alasan text)
returns void language plpgsql security definer set search_path = public as $$
declare peg text := public._prioritas_pemegang(null); sid uuid := public.kantor_staff_id(); jml int; batas int;
begin
  if p_layer is not null and p_layer not in ('wajib','cadangan','substitusi') then raise exception 'LAYER_SALAH'; end if;
  if not exists (select 1 from creator_prioritas where username = p_username and (pemegang = peg or coalesce(public.kantor_peran(),'') in ('ceo','coo'))) then
    raise exception 'BUKAN_PEGANGAN' using errcode = '42501'; end if;
  if p_layer is not null then
    batas := case p_layer when 'wajib' then 15 when 'cadangan' then 10 else 15 end;
    select count(*) into jml from creator_prioritas c
      where c.pemegang = (select pemegang from creator_prioritas where username = p_username) and c.kategori = p_layer and c.username <> p_username;
    if jml >= batas then raise exception 'LAYER_PENUH'; end if;
  end if;
  update creator_prioritas set kategori = p_layer, alasan_ganti = left(coalesce(p_alasan, ''), 200),
    diubah_oleh = (select nama from internal_staff where id = sid), diubah_at = now()
  where username = p_username;
end $$;

create or replace function public.prioritas_status(p_username text, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare peg text := public._prioritas_pemegang(null);
begin
  if p_status not in ('belum','dihubungi','responsif','tidak_respon') then raise exception 'STATUS_SALAH'; end if;
  update creator_prioritas set status_kontak = p_status, status_at = now()
  where username = p_username and (pemegang = peg or coalesce(public.kantor_peran(),'') in ('ceo','coo'));
  if not found then raise exception 'BUKAN_PEGANGAN' using errcode = '42501'; end if;
end $$;

revoke all on function public.prioritas_saya(text) from public, anon;
revoke all on function public.prioritas_ubah(text, text, text) from public, anon;
revoke all on function public.prioritas_status(text, text) from public, anon;
grant execute on function public.prioritas_saya(text) to authenticated;
grant execute on function public.prioritas_ubah(text, text, text) to authenticated;
grant execute on function public.prioritas_status(text, text) to authenticated;

select public.prioritas_hitung();
