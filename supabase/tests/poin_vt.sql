-- Tes aturan poin VT (spec: docs/SPEC-aturan-poin-vt.md)
-- Membuat data contoh, menjalankan aturan, mengecek hasil, lalu SELALU dibatalkan (tidak ada data asli yang berubah).
-- Hasil keluar sebagai pesan error: "HASIL TES POIN: x/y LULUS ...". Jalankan: bash scripts/tes-poin.sh
do $tes$
declare
  lulus int := 0; total int := 0; gagal text := '';
  b text; p text; m text; sr text; v1 text; v2 text; v3 text; v4 text; n int; ids uuid[];
  t0 timestamptz := '2026-11-10 10:00+07';

begin
  -- brand & produk contoh
  insert into brands (nama_brand, kode_login) values ('ZZ Tes Brand', 'zz-tes-' || gen_random_uuid()) returning id into b;
  insert into brand_products (brand_id, nama_produk, tipe_sow) values (b, 'ZZ Produk Tes', 'VT') returning id into p;

  -- ===== 1. 3 VT lolos otomatis dalam 3 hari -> +25 tuntas, video 1-3 tanpa report_vt
  total := total + 1;
  insert into members (nama, no_hp, status) values ('ZZ Tes 1', '0800000001', 'verified') returning id into m;
  insert into sample_requests (member_id, brand_product_id, tipe_sow_dipilih, status, requested_at, sumber) values (m, p, 'VT', 'approved', t0, 'sow') returning id into sr;
  insert into logistics (sample_request_id, confirmed_at) values (sr, t0 + interval '1 day');
  insert into delivery_confirmations (member_id, brand_id, confirmed_at) values (m, b, t0 + interval '3 days');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/1', 'approved', t0 + interval '4 days', t0 + interval '4 days') returning id into v1;
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/2', 'approved', t0 + interval '4 days 1 hour', t0 + interval '4 days'),
    (sr, 'https://www.tiktok.com/@zz/video/3', 'approved', t0 + interval '5 days', t0 + interval '5 days');
  perform public.sow_tuntas_susulan(true);
  select coalesce(sum(poin), 0) into n from points_ledger where member_id = m and kategori = 'sow_tuntas';
  if n = 25 and not exists (select 1 from vt_reports x, public.poin_vt_hak(x.id) h where x.sample_request_id = sr and h.kategori = 'report_vt')
    then lulus := lulus + 1; else gagal := gagal || ' [1 tuntas otomatis: ' || n || ']'; end if;

  -- ===== 2. 3 VT dicek manual, disetujui tim hari ke-6 (telat), disetor tepat waktu -> tetap +25
  total := total + 1;
  insert into members (nama, no_hp, status) values ('ZZ Tes 2', '0800000002', 'verified') returning id into m;
  insert into sample_requests (member_id, brand_product_id, tipe_sow_dipilih, status, requested_at, sumber) values (m, p, 'VT', 'approved', t0, 'sow') returning id into sr;
  insert into delivery_confirmations (member_id, brand_id, confirmed_at) values (m, b, t0 + interval '3 days');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at, reviewed_at) values
    (sr, 'https://www.tiktok.com/@zz/video/21', 'approved', t0 + interval '4 days', t0 + interval '4 days', t0 + interval '9 days'),
    (sr, 'https://www.tiktok.com/@zz/video/22', 'approved', t0 + interval '4 days 2 hours', t0 + interval '4 days', t0 + interval '9 days'),
    (sr, 'https://www.tiktok.com/@zz/video/23', 'approved', t0 + interval '4 days 3 hours', t0 + interval '4 days', t0 + interval '9 days');
  perform public.sow_tuntas_susulan(true);
  select coalesce(sum(poin), 0) into n from points_ledger where member_id = m and kategori = 'sow_tuntas';
  if n = 25 then lulus := lulus + 1; else gagal := gagal || ' [2 tuntas cek manual: ' || n || ']'; end if;

  -- ===== 3. VT ke-3 disetor hari ke-4 -> tanpa tuntas
  total := total + 1;
  insert into members (nama, no_hp, status) values ('ZZ Tes 3', '0800000003', 'verified') returning id into m;
  insert into sample_requests (member_id, brand_product_id, tipe_sow_dipilih, status, requested_at, sumber) values (m, p, 'VT', 'approved', t0, 'sow') returning id into sr;
  insert into delivery_confirmations (member_id, brand_id, confirmed_at) values (m, b, t0 + interval '3 days');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/31', 'approved', t0 + interval '4 days', t0 + interval '4 days'),
    (sr, 'https://www.tiktok.com/@zz/video/32', 'approved', t0 + interval '5 days', t0 + interval '5 days'),
    (sr, 'https://www.tiktok.com/@zz/video/33', 'approved', t0 + interval '7 days 1 hour', t0 + interval '7 days');
  perform public.sow_tuntas_susulan(true);
  select coalesce(sum(poin), 0) into n from points_ledger where member_id = m and kategori = 'sow_tuntas';
  if n = 0 then lulus := lulus + 1; else gagal := gagal || ' [3 telat hari ke-4: ' || n || ']'; end if;

  -- ===== 4. Video ke-4 -> +3 report_vt
  total := total + 1;
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/34', 'approved', t0 + interval '8 days', t0 + interval '8 days') returning id into v4;
  select coalesce(sum(h.poin), 0) into n from public.poin_vt_hak(v4) h where h.kategori = 'report_vt';
  if n = 3 then lulus := lulus + 1; else gagal := gagal || ' [4 video ke-4: ' || n || ']'; end if;

  -- ===== 5. Payday dari tanggal POSTING: posting tgl 26 -> +5; posting tgl 20 tapi lapor tgl 26 -> 0
  total := total + 1;
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/35', 'approved', '2026-11-26 12:00+07', '2026-11-26 09:00+07') returning id into v1;
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/36', 'approved', '2026-11-26 12:00+07', '2026-11-20 09:00+07') returning id into v2;
  if (select count(*) from public.poin_vt_hak(v1) h where h.kategori = 'event_post') = 1
     and (select count(*) from public.poin_vt_hak(v2) h where h.kategori = 'event_post') = 0
    then lulus := lulus + 1; else gagal := gagal || ' [5 payday tanggal posting]'; end if;

  -- ===== 6. Batas 60 per BULAN VT DIKIRIM: Nov penuh -> VT Nov dapat 0, VT Des dapat poin; tuntas tidak kena batas
  total := total + 1;
  insert into members (nama, no_hp, status) values ('ZZ Tes 6', '0800000006', 'verified') returning id into m;
  insert into sample_requests (member_id, brand_product_id, tipe_sow_dipilih, status, requested_at, sumber) values (m, p, 'VT', 'approved', t0, 'self_report') returning id into sr;
  insert into points_ledger (member_id, kategori, poin, deskripsi, created_at) values (m, 'report_vt', 60, 'isi penuh Nov', '2026-11-15 10:00+07');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/61', 'approved', '2026-11-30 22:00+07', '2026-11-30 21:00+07') returning id into v1;
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/62', 'approved', '2026-12-02 10:00+07', '2026-12-02 09:00+07') returning id into v2;
  with ins as (
    insert into poin_tertahan (member_id, vt_report_id, kategori, poin, deskripsi, berbatas, status)
    values (m, v1, 'report_vt', 3, 'VT Nov', true, 'perlu_cek'), (m, v2, 'report_vt', 3, 'VT Des', true, 'perlu_cek'),
           (m, v1, 'sow_tuntas', 25, 'tuntas', false, 'perlu_cek')
    returning id)
  select array_agg(id) into ids from ins;
  perform public.poin_tertahan_berikan(ids, 'tes');
  if coalesce((select sum(poin) from points_ledger where member_id = m and vt_report_id = v1 and kategori = 'report_vt'), 0) = 0
     and coalesce((select sum(poin) from points_ledger where member_id = m and vt_report_id = v2), 0) = 3
     and coalesce((select sum(poin) from points_ledger where member_id = m and kategori = 'sow_tuntas'), 0) = 25
    then lulus := lulus + 1; else gagal := gagal || ' [6 batas 60 per bulan VT]'; end if;

  -- ===== 7. Dibayar dua kali -> tidak dobel
  total := total + 1;
  perform public.poin_tertahan_berikan(ids, 'tes ulang');
  perform public.sow_tuntas_susulan(true);
  select count(*) into n from points_ledger where member_id = m;
  if n = 3 then lulus := lulus + 1; else gagal := gagal || ' [7 tidak dobel: ' || n || ' baris]'; end if;

  -- ===== 8. VT ditolak tidak dihitung urutan & tidak bikin tuntas
  total := total + 1;
  insert into members (nama, no_hp, status) values ('ZZ Tes 8', '0800000008', 'verified') returning id into m;
  insert into sample_requests (member_id, brand_product_id, tipe_sow_dipilih, status, requested_at, sumber) values (m, p, 'VT', 'approved', t0, 'sow') returning id into sr;
  insert into delivery_confirmations (member_id, brand_id, confirmed_at) values (m, b, t0 + interval '3 days');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/81', 'rejected', t0 + interval '4 days', t0 + interval '4 days'),
    (sr, 'https://www.tiktok.com/@zz/video/82', 'approved', t0 + interval '4 days 1 hour', t0 + interval '4 days'),
    (sr, 'https://www.tiktok.com/@zz/video/83', 'approved', t0 + interval '4 days 2 hours', t0 + interval '4 days');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/84', 'approved', t0 + interval '4 days 3 hours', t0 + interval '4 days') returning id into v3;
  perform public.sow_tuntas_susulan(true);
  -- video 84 = video sah ke-3 (bukan ke-4) -> tanpa report_vt; tuntas sah karena 3 video disetujui tepat waktu
  if (select count(*) from public.poin_vt_hak(v3) h where h.kategori = 'report_vt') = 0
     and coalesce((select sum(poin) from points_ledger where member_id = m and kategori = 'sow_tuntas'), 0) = 25
    then lulus := lulus + 1; else gagal := gagal || ' [8 VT ditolak tidak dihitung]'; end if;

  -- ===== 9. Sampel di-waive -> tanpa tuntas
  total := total + 1;
  insert into members (nama, no_hp, status) values ('ZZ Tes 9', '0800000009', 'verified') returning id into m;
  insert into sample_requests (member_id, brand_product_id, tipe_sow_dipilih, status, requested_at, sumber, sow_waived_at) values (m, p, 'VT', 'approved', t0, 'sow', t0) returning id into sr;
  insert into delivery_confirmations (member_id, brand_id, confirmed_at) values (m, b, t0 + interval '3 days');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/91', 'approved', t0 + interval '4 days', t0 + interval '4 days'),
    (sr, 'https://www.tiktok.com/@zz/video/92', 'approved', t0 + interval '4 days 1 hour', t0 + interval '4 days'),
    (sr, 'https://www.tiktok.com/@zz/video/93', 'approved', t0 + interval '4 days 2 hours', t0 + interval '4 days');
  perform public.sow_tuntas_susulan(true);
  if coalesce((select sum(poin) from points_ledger where member_id = m and kategori = 'sow_tuntas'), 0) = 0
    then lulus := lulus + 1; else gagal := gagal || ' [9 waive tanpa tuntas]'; end if;

  -- ===== 10. Produk sendiri -> +3 tiap video, tanpa tuntas
  total := total + 1;
  insert into members (nama, no_hp, status) values ('ZZ Tes 10', '0800000010', 'verified') returning id into m;
  insert into sample_requests (member_id, brand_product_id, tipe_sow_dipilih, status, requested_at, sumber) values (m, p, 'VT', 'approved', t0, 'self_report') returning id into sr;
  insert into delivery_confirmations (member_id, brand_id, confirmed_at) values (m, b, t0 + interval '3 days');
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/101', 'approved', t0 + interval '4 days', t0 + interval '4 days') returning id into v1;
  insert into vt_reports (sample_request_id, video_url, status, submitted_at, video_posted_at) values
    (sr, 'https://www.tiktok.com/@zz/video/102', 'approved', t0 + interval '4 days 1 hour', t0 + interval '4 days'),
    (sr, 'https://www.tiktok.com/@zz/video/103', 'approved', t0 + interval '4 days 2 hours', t0 + interval '4 days');
  perform public.sow_tuntas_susulan(true);
  if (select count(*) from public.poin_vt_hak(v1) h where h.kategori = 'report_vt') = 1
     and coalesce((select sum(poin) from points_ledger where member_id = m and kategori = 'sow_tuntas'), 0) = 0
    then lulus := lulus + 1; else gagal := gagal || ' [10 produk sendiri]'; end if;

  raise exception 'HASIL TES POIN: %/% LULUS%', lulus, total, case when gagal = '' then '' else ' | GAGAL:' || gagal end;
end $tes$;
