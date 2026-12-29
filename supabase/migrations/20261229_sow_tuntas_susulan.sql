-- Bonus "tuntas tepat waktu" (+25) dihitung ulang dari data, apa pun jalur VT-nya
-- (lolos otomatis, menunggu data TikTok, atau dicek manual internal).
-- Syarat: sample SOW (VT / VT_LIVE, bukan produk sendiri, tidak di-waive), 3 VT disetujui,
-- VT ke-3 dikirim paling lambat 3 hari sejak paket dikonfirmasi diterima,
-- dan bonus belum pernah tercatat untuk sample itu.
create or replace function public.sow_tuntas_susulan(p_jalankan boolean default false)
returns table (member_id uuid, sample_request_id uuid, vt_ke3 uuid, brand text, terima timestamptz, ke3_at timestamptz, diberikan boolean)
language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_poin int;
  v_aktif boolean;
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
        and sr.sow_waived_at is null and sr.tipe_sow_dipilih in ('VT', 'VT_LIVE')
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
      insert into points_ledger (member_id, kategori, poin, deskripsi)
        values (r.member_id, 'sow_tuntas', v_poin, 'Tuntas tepat waktu (3 video dalam 3 hari) — ' || r.nama_brand);
      insert into poin_tertahan (member_id, vt_report_id, kategori, poin, deskripsi, berbatas, status, alasan, dicek_at, selesai_at)
        values (r.member_id, r.vt3, 'sow_tuntas', v_poin, 'Tuntas tepat waktu (3 video dalam 3 hari) — ' || r.nama_brand, false,
                'diberikan', 'bonus tuntas dihitung ulang sistem', now(), now());
      insert into notifications (kategori, member_id, sample_request_id, detail_text)
        values ('poin', r.member_id, r.id, '+' || v_poin || ' poin — Tuntas tepat waktu (3 video dalam 3 hari) — ' || r.nama_brand || ' 💕');
      diberikan := true;
    end if;
    return next;
  end loop;
end $$;

revoke all on function public.sow_tuntas_susulan(boolean) from public, anon, authenticated;

-- Jalan otomatis tiap jam, supaya bonus tidak pernah hilang lagi
select cron.schedule('sow-tuntas-susulan', '17 * * * *', $c$select public.sow_tuntas_susulan(true)$c$);
