-- Satu sumber aturan poin VT (spec: docs/SPEC-aturan-poin-vt.md, disetujui skp 29 Des 2026)
--   poin_vt_hak(vt)            -> hak poin satu VT (report_vt, event_post, tanggal_kembar). Satu-satunya tempat aturan ini.
--   poin_tertahan_berikan(ids) -> satu-satunya tempat poin VT dibayar (batas 60 per BULAN VT DIKIRIM).
--   sow_tuntas_susulan()       -> bonus tuntas (+25), dihitung dari tanggal VT ke-3 DIKIRIM, jalan tiap jam.
-- Keputusan skp: payday & tanggal kembar dari TANGGAL VIDEO DIPOSTING; tuntas dari tanggal setor;
-- batas 60/bulan dari bulan VT dikirim; aturan lama "tuntas 3 SOW berturut-turut" dihapus.

alter table public.points_ledger add column if not exists vt_report_id text;
create index if not exists points_ledger_vt_report_id_idx on public.points_ledger (vt_report_id) where vt_report_id is not null;

-- ---------- 1. Hak poin satu VT ----------
create or replace function public.poin_vt_hak(p_vt text)
returns table (kategori text, poin int, deskripsi text, berbatas boolean, label text)
language plpgsql stable security definer set search_path = public as $$
declare
  v record;
  t date;
  wajib int;
  urutan int;
  rp int; ep int; tk int;
  m int; y int; b int; th int;
  kembar boolean := false;
begin
  select x.id, x.submitted_at, x.video_posted_at, sr.id as sr_id, sr.sumber, sr.tipe_sow_dipilih,
         coalesce(br.nama_brand, '-') as brand
    into v
  from vt_reports x
  join sample_requests sr on sr.id = x.sample_request_id
  left join brand_products bp on bp.id = sr.brand_product_id
  left join brands br on br.id = bp.brand_id
  where x.id = p_vt;
  if not found then return; end if;

  select pr.poin into rp from point_rules pr where pr.kategori = 'report_vt' and pr.is_active;
  select pr.poin into ep from point_rules pr where pr.kategori = 'event_post' and pr.is_active;
  select pr.poin into tk from point_rules pr where pr.kategori = 'tanggal_kembar' and pr.is_active;

  -- Tanggal yang dinilai: tanggal video diposting (WIB). Kalau tidak terbaca, tanggal VT dikirim.
  t := (coalesce(v.video_posted_at, v.submitted_at) at time zone 'Asia/Jakarta')::date;

  -- report_vt: produk sendiri tiap video; sampel mulai video setelah jumlah wajib SOW.
  if coalesce(rp, 0) > 0 then
    if v.sumber = 'self_report' then
      kategori := 'report_vt'; poin := rp; deskripsi := 'Video produk milik sendiri — ' || v.brand; berbatas := true; label := 'video';
      return next;
    else
      wajib := case v.tipe_sow_dipilih when 'VT' then 3 when 'VT_LIVE' then 3 else 0 end;
      select count(*) into urutan from vt_reports x
       where x.sample_request_id = v.sr_id and x.status <> 'rejected'
         and (x.submitted_at < v.submitted_at or (x.submitted_at = v.submitted_at and x.id <= v.id));
      if urutan > wajib then
        kategori := 'report_vt'; poin := rp; deskripsi := 'Video tambahan — ' || v.brand; berbatas := true; label := 'video tambahan';
        return next;
      end if;
    end if;
  end if;

  -- Payday: video diposting tanggal 25–28.
  if coalesce(ep, 0) > 0 and extract(day from t) between 25 and 28 then
    kategori := 'event_post'; poin := ep; deskripsi := 'Posting saat payday — ' || v.brand; berbatas := true; label := 'payday';
    return next;
  end if;

  -- Tanggal kembar (1/1 ... 12/12) ±2 hari dari tanggal video diposting.
  if coalesce(tk, 0) > 0 then
    y := extract(year from t);
    for b in -1..1 loop
      th := y; m := extract(month from t)::int + b;
      if m < 1 then m := 12; th := y - 1; end if;
      if m > 12 then m := 1; th := y + 1; end if;
      if abs(t - make_date(th, m, m)) <= 2 then kembar := true; end if;
    end loop;
    if kembar then
      kategori := 'tanggal_kembar'; poin := tk; deskripsi := 'Posting di tanggal kembar — ' || v.brand; berbatas := true; label := 'tanggal kembar';
      return next;
    end if;
  end if;
end $$;

-- ---------- 2. Sisa batas 60/bulan (per bulan VT dikirim) ----------
create or replace function public.poin_sisa_kuota(p_member text, p_bulan date)
returns int language sql stable security definer set search_path = public as $$
  select greatest(0, 60 - coalesce(sum(pl.poin), 0))::int
  from points_ledger pl
  left join vt_reports x on x.id = pl.vt_report_id
  where pl.member_id = p_member
    and pl.kategori in ('report_vt', 'event_post', 'tanggal_kembar')
    and date_trunc('month', (coalesce(x.submitted_at, pl.created_at) at time zone 'Asia/Jakarta'))::date = date_trunc('month', p_bulan)::date
$$;

-- ---------- 3. Satu-satunya tempat poin VT dibayar ----------
create or replace function public.poin_tertahan_berikan(p_ids uuid[], p_alasan text default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  r record;
  bulan date;
  masuk int;
  total int := 0;
begin
  for r in
    select p.*, x.submitted_at as vt_dikirim
    from poin_tertahan p left join vt_reports x on x.id = p.vt_report_id
    where p.id = any(p_ids) and p.status in ('menunggu', 'perlu_cek')
    order by p.dibuat_at, p.id
    for update of p
  loop
    perform pg_advisory_xact_lock(hashtext('poin:' || r.member_id));
    masuk := coalesce(r.poin, 0);
    if masuk > 0 and r.berbatas then
      bulan := (coalesce(r.vt_dikirim, r.dibuat_at) at time zone 'Asia/Jakarta')::date;
      masuk := least(masuk, public.poin_sisa_kuota(r.member_id, bulan));
    end if;
    if masuk > 0 then
      insert into points_ledger (member_id, kategori, poin, deskripsi, vt_report_id)
        values (r.member_id, r.kategori, masuk, r.deskripsi || case when masuk < r.poin then ' (sisa batas bulanan)' else '' end, r.vt_report_id);
      insert into notifications (kategori, member_id, detail_text)
        values ('poin', r.member_id, '+' || masuk || ' poin — ' || r.deskripsi);
      total := total + masuk;
    end if;
    update poin_tertahan set status = 'diberikan', alasan = coalesce(p_alasan, alasan), dicek_at = now(), selesai_at = now()
      where id = r.id;
  end loop;
  return total;
end $$;

-- ---------- 4. Bonus tuntas lewat jalur bayar yang sama ----------
create or replace function public.sow_tuntas_susulan(p_jalankan boolean default false)
returns table (member_id uuid, sample_request_id uuid, vt_ke3 uuid, brand text, terima timestamptz, ke3_at timestamptz, diberikan boolean)
language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_poin int;
  v_aktif boolean;
  v_id uuid;
begin
  select pr.poin, pr.is_active into v_poin, v_aktif from point_rules pr where pr.kategori = 'sow_tuntas';
  if not coalesce(v_aktif, false) or coalesce(v_poin, 0) <= 0 then return; end if;

  for r in
    with s as (
      select sr.id, sr.member_id, bp.brand_id, b.nama_brand, sr.requested_at, l.confirmed_at as kirim,
             case sr.tipe_sow_dipilih when 'VT' then 3 when 'VT_LIVE' then 3 else 0 end as wajib
      from sample_requests sr
      join brand_products bp on bp.id = sr.brand_product_id
      join brands b on b.id = bp.brand_id
      left join logistics l on l.sample_request_id = sr.id
      where sr.status = 'approved' and coalesce(sr.sumber, 'sow') = 'sow'
        and sr.sow_waived_at is null and sr.hk_campaign_id is null and sr.tipe_sow_dipilih in ('VT', 'VT_LIVE')
        and sr.requested_at > '2026-10-01'
    ), v as (
      select s.*, k.id as vt3, k.submitted_at as ke3_at
      from s
      cross join lateral (
        select x.id, x.submitted_at from vt_reports x
        where x.sample_request_id = s.id and x.status = 'approved'
        order by x.submitted_at offset (s.wajib - 1) limit 1
      ) k
    ), t as (
      select v.*, (
        select min(d.confirmed_at) from delivery_confirmations d
        where d.member_id = v.member_id and d.brand_id = v.brand_id
          and d.confirmed_at >= coalesce(v.kirim, v.requested_at) - interval '1 minute'
      ) as tgl_terima
      from v
    )
    select t.* from t
    where t.tgl_terima is not null
      and t.ke3_at >= t.tgl_terima
      and t.ke3_at <= t.tgl_terima + interval '3 days'
      and not exists (
        select 1 from poin_tertahan p join vt_reports x on x.id = p.vt_report_id
        where x.sample_request_id = t.id and p.kategori = 'sow_tuntas' and p.status <> 'ditolak'
      )
      and not exists (
        select 1 from points_ledger pl
        where pl.member_id = t.member_id and pl.kategori = 'sow_tuntas'
          and pl.created_at >= t.tgl_terima and pl.deskripsi ilike '%' || t.nama_brand || '%'
      )
  loop
    member_id := r.member_id; sample_request_id := r.id; vt_ke3 := r.vt3; brand := r.nama_brand;
    terima := r.tgl_terima; ke3_at := r.ke3_at; diberikan := false;
    if p_jalankan then
      insert into poin_tertahan (member_id, vt_report_id, kategori, poin, deskripsi, berbatas, status, alasan)
        values (r.member_id, r.vt3, 'sow_tuntas', v_poin, 'Tuntas tepat waktu (3 video dalam 3 hari) — ' || r.nama_brand, false, 'menunggu', 'bonus tuntas')
        returning id into v_id;
      perform public.poin_tertahan_berikan(array[v_id], 'bonus tuntas dihitung sistem');
      diberikan := true;
    end if;
    return next;
  end loop;
end $$;

revoke all on function public.poin_vt_hak(text) from public, anon, authenticated;
revoke all on function public.poin_sisa_kuota(text, date) from public, anon, authenticated;
revoke all on function public.poin_tertahan_berikan(uuid[], text) from public, anon, authenticated;
revoke all on function public.sow_tuntas_susulan(boolean) from public, anon, authenticated;
