-- Tugas pagi v3: + langkah kalender event untuk BD (H-14/H-7/H-3, persetujuan, pemenang) dan ajakan ikut event untuk KOL.
create or replace function public.aura_buat_tugas(p_tanggal date default ((now() at time zone 'Asia/Jakarta'))::date)
returns integer language plpgsql security definer set search_path = public as $function$
declare
  st record; n int := 0; d jsonb; tema text;
  hari int := extract(isodow from p_tanggal);
begin
  if hari > 5 then return 0; end if;
  for st in select a.staff_id, a.jalur, a.pemegang_kunci k, s.nama from aura_staff a join internal_staff s on s.id = a.staff_id
            where a.aktif_tugas and s.is_active and a.jalur in ('top_creator','komunitas','gdlc','ae','mcn') loop
    if exists (select 1 from aura_tugas where staff_id = st.staff_id and tanggal = p_tanggal) then continue; end if;

    if st.jalur in ('top_creator','komunitas') then
      -- 0) hunting: creator dari brand yang celahnya besar / produk yang naik (ditarik Kalodata)
      select coalesce(jsonb_agg(x), '[]') into d from (
        select h.username, round(h.gmv30/1e6, 1) gmv30_jt, h.alasan
        from hunting h where h.jalur = st.jalur and h.status = 'baru'
        order by h.dibuat desc, h.gmv30 desc nulls last limit case when st.jalur = 'komunitas' then 25 else 15 end) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 0,
          case when st.jalur = 'komunitas' then 'Hubungi creator baru dari daftar Hunting (GMV 1–100 jt)' else 'Hubungi creator top dari daftar Hunting (GMV 100 jt–10 M)' end,
          'Ajak daftar website dan pakai link Saturnine. Tandai "sudah dihubungi" di Aura, Kerja TAP, Hunting. Aura mengecek sendiri siapa yang daftar, ambil sampel, dan jualan.', d);
      end if;
    end if;

    if st.jalur in ('top_creator','komunitas','gdlc') then
      -- 1) creator yang turun >= 30% minggu ini
      select coalesce(jsonb_agg(x order by turun desc), '[]') into d from (
        select r.u username, round(r.g7/1e6,1) gmv7_jt, round(r.gp7/1e6,1) gmv_sebelum_jt, r.gp7 - r.g7 turun
        from aura_creator_ringkas() r join kantor_pemegang p on p.username = r.u
        where p.pemegang = st.k and r.gp7 >= case when st.jalur = 'komunitas' then 1e6 else 5e6 end and r.g7 < 0.7 * r.gp7
        order by r.gp7 - r.g7 desc limit 5) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 1,
          'Hubungi creator yang GMV-nya turun 30%+ minggu ini',
          'Tanya penyebabnya: sampel, produk, traffic, atau pindah agensi. Catat jawabannya dan opsi solusimu.', d);
      end if;
      -- 2) creator yang berhenti jualan 3–21 hari
      select coalesce(jsonb_agg(x order by g30 desc), '[]') into d from (
        select r.u username, (p_tanggal - (r.terakhir at time zone 'Asia/Jakarta')::date) hari_tidak_jualan, round(r.g30/1e6,1) gmv30_jt, r.g30
        from aura_creator_ringkas() r join kantor_pemegang p on p.username = r.u
        where p.pemegang = st.k and r.terakhir < now() - interval '3 days' and r.terakhir >= now() - interval '21 days'
        order by r.g30 desc limit 5) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 2,
          'Sapa creator yang berhenti jualan',
          'Say hi dulu, tanya kabar dan alasannya. Kalau masalahnya sampel/produk, tawarkan pengganti dari product palette.', d);
      end if;
      -- 3) creator yang sedang naik: dorong lebih jauh
      select coalesce(jsonb_agg(x order by naik desc), '[]') into d from (
        select r.u username, round(r.g7/1e6,1) gmv7_jt, round(r.gp7/1e6,1) gmv_sebelum_jt, r.g7 - r.gp7 naik
        from aura_creator_ringkas() r join kantor_pemegang p on p.username = r.u
        where p.pemegang = st.k and r.g7 >= case when st.jalur = 'komunitas' then 1e6 else 5e6 end and r.g7 > 1.3 * r.gp7
        order by r.g7 - r.gp7 desc limit 3) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 3,
          'Dorong creator yang sedang naik',
          'Beri apresiasi, tawarkan produk sejenis dengan sisa komisi lebih tinggi, harta karun, atau slot campaign.', d);
      end if;
      -- 5) sampel sudah diterima > 3 hari tapi belum posting (creator yang kamu pegang)
      select coalesce(jsonb_agg(x), '[]') into d from (
        select m.nama, b.nama_brand brand, (p_tanggal - (l.confirmed_at at time zone 'Asia/Jakarta')::date) hari_sejak_terima
        from logistics l join sample_requests sr on sr.id = l.sample_request_id join members m on m.id = sr.member_id
        join brand_products bp on bp.id = sr.brand_product_id join brands b on b.id = bp.brand_id
        left join kantor_pemegang p on p.username = lower(substring(m.tiktok_profile_link from '@([A-Za-z0-9_.]+)'))
        where l.confirmed_at < now() - interval '3 days' and l.confirmed_at >= now() - interval '30 days' and sr.sow_waived_at is null
          and not exists (select 1 from vt_reports v where v.sample_request_id = sr.id)
          and (p.pemegang = st.k or (st.jalur = 'komunitas' and p.pemegang is null))
        order by l.confirmed_at limit 8) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 5,
          'Tagih posting: sampel sudah sampai lewat H+3',
          'Ingatkan dengan sopan, tanya kendalanya. Alasan masuk akal dicatat; yang ngeles dilaporkan untuk studi kasus.', d);
      end if;
    end if;

    if st.jalur = 'komunitas' then
      -- 4) member diam 30 hari (bergilir tiap hari)
      select coalesce(jsonb_agg(x), '[]') into d from (
        select m.nama, lower(substring(m.tiktok_profile_link from '@([A-Za-z0-9_.]+)')) username,
          (m.tutorial_completed_at is not null) sudah_tutorial
        from members m
        where m.status = 'verified' and not coalesce(m.is_frozen, false)
          and not exists (select 1 from sample_requests r where r.member_id = m.id and r.requested_at >= now() - interval '30 days')
          and not exists (select 1 from aura_creator_ringkas() r where r.u = lower(substring(m.tiktok_profile_link from '@([A-Za-z0-9_.]+)')) and r.g30 > 0)
        order by md5(m.id || p_tanggal::text) limit 10) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 4,
          'Bangunkan 10 member yang diam 30 hari',
          'Chat pribadi: tanya kendalanya, ajak selesaikan tutorial kalau belum, kasih produk terlaris minggu ini untuk dicoba.', d);
      end if;
      -- 6) tema grup harian
      tema := case hari when 1 then 'Bagikan bukti GMV dan creator terbaik minggu lalu'
                        when 2 then 'Umumkan produk terlaris minggu ini + contoh video yang laku'
                        when 3 then 'Bedah live: rekam satu live creator, kasih 3 masukan'
                        when 4 then 'Dorong harta karun: hadiah aktif dan syarat GMV-nya'
                        else 'Umumkan pemenang reward / poin minggu ini' end;
      n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail) values (st.staff_id, p_tanggal, 6,
        'Ramaikan grup: ' || tema, 'Kirim di grup WA komunitas, lalu catat berapa creator yang merespons.');
    end if;
    if st.jalur in ('top_creator','komunitas') then
      -- 7) event yang mulai 1–7 hari lagi: ajak creator pegangan ikut dan minta sampel sekarang
      select coalesce(jsonb_agg(x), '[]') into d from (
        select c.nama || ' · ' || b.nama_brand nama, 'mulai ' || to_char(c.periode_mulai, 'DD Mon') || ' · ' ||
               (select count(*) from hk_peserta p where p.campaign_id = c.id) || ' peserta' langkah
        from hk_campaign c join brands b on b.id = c.brand_id
        where c.status = 'tayang' and c.periode_mulai between p_tanggal + 1 and p_tanggal + 7 order by c.periode_mulai limit 5) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 7,
          'Ajak creator ikut event minggu depan',
          'Kirim link event ke creator peganganmu. Minta mereka klik Ikut dan minta sampel sekarang supaya bisa posting sebelum event mulai.', d);
      end if;
    end if;

    if st.jalur = 'ae' then
      -- 0) target harian BD
      n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail) values (st.staff_id, p_tanggal, 0,
        'Hubungi 30 brand, minimal 1 brand join hari ini',
        'Catat setiap brand yang kamu hubungi di Aura, Kerja TAP, Catat brand (nama, kontak, status). Brand join = sudah terdaftar di website.');
      -- 1) brand yang tidak merespons request sampel (> 3 hari)
      select coalesce(jsonb_agg(x order by menunggu desc), '[]') into d from (
        select b.nama_brand brand, count(*) menunggu, max(p_tanggal - (sr.requested_at at time zone 'Asia/Jakarta')::date) paling_lama_hari, b.pic_nama
        from sample_requests sr join brand_products bp on bp.id = sr.brand_product_id join brands b on b.id = bp.brand_id
        where sr.status = 'requested' and sr.requested_at < now() - interval '3 days'
        group by b.nama_brand, b.pic_nama order by count(*) desc limit 5) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 1,
          'Follow up brand yang belum menjawab request sampel',
          'Telepon/WA PIC brand, minta approve atau tolak dengan alasan, tawarkan aturan approve otomatis.', d);
      end if;
      -- 2) sampel sudah di-approve tapi info kirim belum diisi brand (> 3 hari)
      select coalesce(jsonb_agg(x order by jumlah desc), '[]') into d from (
        select b.nama_brand brand, count(*) jumlah
        from sample_requests sr join brand_products bp on bp.id = sr.brand_product_id join brands b on b.id = bp.brand_id
        left join shipments sh on sh.sample_request_id = sr.id
        where sr.status = 'approved' and sr.decided_at < now() - interval '3 days' and sr.decided_at >= now() - interval '30 days'
          and sh.finalized_at is null
          and not exists (select 1 from logistics l where l.sample_request_id = sr.id and l.confirmed_at is not null)
        group by b.nama_brand order by count(*) desc limit 5) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 2,
          'Tagih brand: sampel sudah approve tapi belum ada info kirim',
          'Minta tanggal kirim pasti (janji kirim) dan pastikan brand mengisinya di website.', d);
      end if;
      -- 3) brand yang GMV-nya turun 30%+ minggu ini
      select coalesce(jsonb_agg(x order by turun desc), '[]') into d from (
        select b.nama_brand brand, round(sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days')/1e6,1) gmv7_jt,
          round(sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days')/1e6,1) gmv_sebelum_jt,
          coalesce(sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days'),0) - coalesce(sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days'),0) turun
        from tap_orders o join brand_products bp on bp.tiktok_product_id = o.product_id join brands b on b.id = bp.brand_id
        where o.dibuat_at >= now() - interval '14 days' and o.fully_return is distinct from 'Yes'
        group by b.nama_brand
        having coalesce(sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days'),0) >= 10e6
           and coalesce(sum(o.gmv) filter (where o.dibuat_at >= now() - interval '7 days'),0) < 0.7 * sum(o.gmv) filter (where o.dibuat_at < now() - interval '7 days')
        order by 4 desc limit 5) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 3,
          'Cek brand yang GMV-nya turun 30%+ minggu ini',
          'Cek: stok, harga vs kompetitor, ikut campaign atau tidak, skor toko. Bawa diagnosis + opsi.', d);
      end if;
      -- 4) produk top 10 terlaris & rilis baru di pasar yang belum gabung TAP kita (Kalodata)
      select coalesce(jsonb_agg(x), '[]') into d from (
        select k.nama produk, k.seller_name toko, round(k.revenue/1e6) gmv30_pasar_jt, k.komisi komisi_open_persen,
               case when k.rilis_baru then 'rilis baru' else 'top ' || coalesce(k.kategori, '') end jenis
        from kalo_produk k
        where (k.peringkat <= 10 or k.rilis_baru)
          and not exists (select 1 from brand_products bp where bp.tiktok_product_id = k.product_id)
          and not exists (select 1 from tap_orders o where o.product_id = k.product_id)
        order by k.rilis_baru, k.revenue desc nulls last limit 10) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 4,
          'Masukkan produk top & rilis baru yang belum gabung TAP kita',
          'Hubungi brand-nya, daftarkan produk dan komisinya ke TAP Saturnine. Cek status di Product Palette.', d);
      end if;
    end if;
    if st.jalur = 'ae' then
      -- 5) kalender event: H-14 / H-7 / H-3, menunggu persetujuan, dan event selesai yang pemenangnya belum ditetapkan
      select coalesce(jsonb_agg(x), '[]') into d from (
        select c.nama || ' · ' || b.nama_brand nama,
          case when c.status = 'menunggu' then 'menunggu persetujuan, cek lalu setujui'
               when c.periode_selesai < p_tanggal then 'selesai, upload GMV TAP lalu tetapkan pemenang'
               when c.periode_mulai - p_tanggal <= 3 then 'H-' || (c.periode_mulai - p_tanggal) || ', pastikan sampel terkirim'
               when c.periode_mulai - p_tanggal <= 7 then 'H-' || (c.periode_mulai - p_tanggal) || ', minta KOL dorong creator ikut'
               else 'H-' || (c.periode_mulai - p_tanggal) || ', umumkan ke creator' end langkah
        from hk_campaign c join brands b on b.id = c.brand_id
        where (c.status = 'menunggu' and c.periode_selesai >= p_tanggal)
           or (c.status = 'tayang' and c.periode_selesai < p_tanggal and c.periode_selesai >= p_tanggal - 60)
           or (c.status = 'tayang' and c.periode_mulai - p_tanggal in (14, 7, 3, 2, 1))
        order by c.periode_mulai limit 8) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 5,
          'Pantau kalender event',
          'Buka Event di website untuk menyetujui, mengecek sampel, atau menetapkan pemenang. Lihat semuanya di Aura, Kerja TAP, Kalender event.', d);
      end if;
    end if;

    if st.jalur = 'mcn' then
      -- 1) audisi besok: siapkan
      select coalesce(jsonb_agg(x), '[]') into d from (
        select k.nama, k.jalur from mcn_kandidat k where k.tanggal_audisi = p_tanggal + 1 and k.status = 'audisi' order by k.nama) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 1,
          'Besok audisi: centang persiapan',
          'Buka menu Kandidat, centang HP dicas, sudah masuk Aura, ring light siap. Konfirmasi kehadiran tiap kandidat.', d);
      end if;
      -- 2) kandidat audisi yang belum kamu nilai
      select coalesce(jsonb_agg(x), '[]') into d from (
        select k.nama, k.tanggal_audisi from mcn_kandidat k
        where k.status = 'audisi' and k.tanggal_audisi <= p_tanggal
          and (select count(distinct v.fase) from mcn_nilai v where v.kandidat_id = k.id and v.penilai = st.staff_id) < 2
        order by k.tanggal_audisi, k.nama limit 15) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 2,
          'Isi nilai kandidat yang belum kamu nilai',
          'Nilai obrolan dan tes kamera sendiri-sendiri, lalu kirim rekap ke Leader dari Hasil hari ini.', d);
      end if;
      -- 3) bootcamp berjalan: kehadiran & Export live
      select coalesce(jsonb_agg(x), '[]') into d from (
        select k.nama, (select count(*) from mcn_hadir h where h.kandidat_id = k.id and h.hadir) hari_hadir
        from mcn_kandidat k where k.status = 'bootcamp' order by k.nama) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 3,
          'Bootcamp: ketuk kehadiran dan unggah Export live hari ini',
          'Setiap live selesai, unggah file Export di Lab Live. Yang sudah 7 hari hadir: kirim rapor ke Leader dengan bukti.', d);
      end if;
      -- 4) masa percobaan ≥ 3 bulan: rapor akhir
      select coalesce(jsonb_agg(x), '[]') into d from (
        select k.nama, k.mulai_percobaan from mcn_kandidat k
        where k.status = 'percobaan' and k.mulai_percobaan <= p_tanggal - interval '3 months' order by k.mulai_percobaan) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 4,
          'Kirim rapor akhir host yang sudah 3 bulan percobaan',
          'Pilih saranmu (kontrak bareng KIME atau komunitas) dan tulis buktinya: angka live, nomor live, menit video.', d);
      end if;
      -- 5) affiliator domisili Solo/Jogja/Semarang yang belum jadi kandidat (bergilir)
      select coalesce(jsonb_agg(x), '[]') into d from (
        select m.nama, m.u username, m.no_hp from (
          select nama, no_hp, lower(substring(tiktok_profile_link from '@([A-Za-z0-9_.]+)')) u, lower(coalesce(alamat, '')) a, id
          from members where status = 'verified' and not coalesce(is_frozen, false)) m
        where m.a ~ '(surakarta|\msolo\M|sukoharjo|karanganyar|boyolali|klaten|sragen|wonogiri|kartasura|colomadu|yogyakarta|jogja|\mdiy\M|sleman|bantul|kulon ?progo|gunung ?kidul|semarang|ungaran|kendal|demak|salatiga|grobogan|purwodadi)'
          and not exists (select 1 from mcn_kandidat k where lower(replace(coalesce(k.tiktok, ''), '@', '')) = m.u)
        order by md5(m.id || p_tanggal::text) limit 3) x;
      if jsonb_array_length(d) > 0 then
        n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail, data) values (st.staff_id, p_tanggal, 5,
          'Ajak affiliator Solo/Jogja/Semarang ikut audisi',
          'Mereka sudah member website kita. Ajak ke audisi minggu ini, lalu masukkan ke menu Kandidat kalau mau.', d);
      end if;
      -- 6) scouting harian jalur 1
      n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail) values (st.staff_id, p_tanggal, 6,
        'Scout 10 calon host hari ini',
        'BA toko kosmetik & mall, kampus, komunitas, host freelance, referensi. Target minggu ini minimal 10 kandidat masuk audisi.');
    end if;

    -- tugas tetap: satu opsi untuk mengejar KPI
    n := n + 1; insert into aura_tugas (staff_id, tanggal, urut, judul, detail) values (st.staff_id, p_tanggal, 9,
      'Satu langkah untuk mengejar KPI hari ini',
      'Tulis satu hal yang kamu lakukan hari ini di luar daftar di atas untuk menaikkan GMV, beserta hasilnya.');
  end loop;
  return n;
end $function$;

