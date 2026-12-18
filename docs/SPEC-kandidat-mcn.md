# Rancangan: Menu Kandidat MCN Solo (Aura)

Status: disetujui skp · 18 Des 2026
Acuan alur: video "Simulasi kerja PIC MCN Solo" dan form dummy di storyboard "Tangga bibit IP MCN Solo".
Mulai dipakai: 6 Januari 2027.

## Tujuan
PIC MCN Solo (Irvan, Firna) menjalankan seluruh saringan kandidat host dari HP kantor tanpa kertas dan tanpa grup WA:
audisi → obrolan kelompok → tes kamera → bootcamp 7 hari → rapor → percobaan 3 bulan → kontrak bareng KIME.
Leader (skp) cukup membuka Aura untuk melihat rekap dan menekan Setujui/Tolak.

## Siapa melihat apa
| Peran | Bisa |
|---|---|
| Tim MCN (aura_staff.tim = mcn) | Tambah kandidat, isi nilai, rekam/unggah video, isi rapor & catatan mingguan, lihat kandidat angkatannya |
| Pimpinan (ceo/coo) | Semua di atas + Setujui/Tolak rekap dan rapor |
| Tim TAP, brand, creator | Tidak melihat menu ini |

Akun Irvan dan Firna dibuat belakangan; sampai itu hanya pimpinan yang bisa membuka menu.

## Bagian menu "Kandidat" (tab baru `data-tim="mcn"` di aura.html → assets/aura/kandidat.html)
1. **Jadwal** – daftar kandidat per hari audisi + checklist persiapan (HP dicas, login Aura, ring light).
2. **Tambah kandidat** – foto wajah kandidat (bukan KTP), nama, umur, akun TikTok, jalur (gathering / audisi / affiliator), angkatan.
3. **Nilai obrolan (Fase 0)** – tiap penilai sendiri-sendiri: Luwes ngobrol, Paham TikTok, Semangat (1–5) + firasat (Bakal jadi / Ragu / Belum) + alasan satu kalimat. Penilai tidak melihat nilai rekannya sebelum ia menyimpan.
4. **Tes kamera (Fase 1)** – rekam 2 menit dari kamera HP (atau pilih dari galeri), 1 masukan, rekam ulang 30 detik, nilai tes kamera.
5. **Hasil hari ini** – urutan kandidat dari rata-rata nilai, saklar "lanjut bootcamp", tombol Kirim rekap ke Leader.
6. **Keputusan Leader** – Setujui/Tolak per kandidat; setelah diputuskan PIC mendapat teks WA siap salin (lolos / tidak lolos + ajakan komunitas).
7. **Bootcamp (Fase 2)** – kehadiran live harian; tiap live disambungkan ke laporan Lab Live yang sudah ada (pilih kandidat saat unggah Export). Grafik rata-rata lama penonton menonton per live.
8. **Rapor** – saran tim (lanjut / ulang / berhenti) + bukti (nomor live, menit video) + nilai dua penilai → kirim ke Leader → Setujui/Tolak.
9. **Laporan mingguan (Fase 3, tiap Senin)** – dibuat otomatis Senin 07.00: jumlah live terjadwal vs jalan, GMV minggu ini dari Lab Live, naik/turun; PIC menambah satu perbaikan untuk minggu depan.

Status kandidat: `baru → fase0 → fase1 → menunggu_leader → bootcamp → rapor → percobaan → kontrak | komunitas`.

## Penyimpanan video dan foto wajah: Google Drive perusahaan (samudrakartikapratama@gmail.com)
- Semua file masuk folder Drive samudrakartikapratama@gmail.com: `Aura MCN Solo/<angkatan>/<nama kandidat>/`.
- Tim **hanya bisa mengunggah**: HP mengirim file langsung ke Google lewat link unggah sekali pakai yang dibuat Aura. Tim tidak mendapat akses ke folder Drive, tidak bisa membuka atau menghapus file.
- Aura menyimpan id file Drive saja. Leader membuka video dari Aura (link Drive, hanya akun skp yang bisa membuka).
- Butuh sekali saja: skp menyambungkan akun Google ke Aura (klik "Izinkan" di layar Google). Kunci sambungan disimpan sebagai secret di Supabase, tidak pernah dikirim ke HP.

## Data (Supabase, project ovfwbjeotrhkzjaxpuwq)
- `mcn_kandidat` (id, nama, umur, tiktok, jalur, angkatan, tanggal_audisi, status, foto_drive_id, dibuat_oleh, dibuat_at)
- `mcn_nilai` (kandidat_id, fase 'obrolan'|'kamera', penilai staff_id, poin jsonb, firasat, alasan, masukan) – unik per kandidat+fase+penilai
- `mcn_berkas` (kandidat_id, jenis 'tes_kamera'|'ulang'|'foto', drive_file_id, durasi_detik, hp, diunggah_oleh, diunggah_at)
- `mcn_keputusan` (kandidat_id, tahap 'rekap'|'rapor', saran_tim, bukti, keputusan 'setuju'|'tolak'|null, diputuskan_at)
- `mcn_bootcamp` (kandidat_id, hari 1–7, hadir, lab_live_id)
- `mcn_mingguan` (kandidat_id, minggu_mulai, ringkasan jsonb, perbaikan)
- RLS: baca/tulis hanya lewat fungsi yang memeriksa kantor_staff_id() + tim mcn atau pimpinan; keputusan hanya pimpinan. Tidak ada hapus dari sisi tim.
- Edge function `kandidat-drive`: membuat link unggah Drive (resumable) dan link lihat untuk pimpinan.
- Cron Senin 07.00 WIB: isi `mcn_mingguan`.

## Biaya
- Tanpa AI untuk form, urutan nilai, rekap, dan laporan mingguan (hitungan biasa).
- AI (Haiku) hanya opsional untuk merangkum catatan rapor. Perkiraan < Rp500 per rapor.
- Drive: memakai kuota Drive skp (±60 GB/bulan untuk 2 kandidat per bulan).

## Batas
- Kalau internet HP putus saat unggah, video tetap di HP dan bisa diunggah ulang dari galeri.
- KTP tidak dipakai. Data pribadi (foto wajah, video) hanya di Drive skp; Aura tidak menyimpan file, hanya id.
- Tidak ada pengenalan wajah.

## Ukuran berhasil
- PIC bisa menambah 1 kandidat (dengan foto wajah) + isi nilai obrolan dalam < 3 menit di HP.
- Video tes kamera 2 menit terunggah ke Drive skp dan bisa dibuka Leader dari Aura.
- Akun tim MCN tidak bisa membuka file Drive maupun menekan Setujui/Tolak (diuji dengan akun uji).
- Rekap hari audisi sampai ke Leader dalam 1 tombol; teks WA muncul setelah Leader memutuskan.
- Laporan mingguan muncul otomatis Senin pagi untuk kandidat berstatus percobaan.
- Tim TAP tidak melihat menu Kandidat.

## Langkah verifikasi teknis
- `node --check` / esbuild untuk JS halaman, deploy edge function, uji RPC sebagai role authenticated (statement_timeout 8s).
- Uji RLS dengan akun uji tim MCN (dibuat sementara, dinonaktifkan setelah uji).
- Cek tampilan di ukuran HP (390×844) mode gelap sebelum push ke main.

## Batasan kerja
- Selalu: ikuti CLAUDE.md repo, pakai gaya Aura (gelap, ember #ff5a1f, Geist), bahasa sehari-hari.
- Tanya dulu: biaya baru, perubahan tabel lama (kantor_*, aura_* yang sudah dipakai).
- Jangan: menghapus aura_catatan / aura_laporan / aura_ingatan, menyimpan kunci Google di halaman, memberi tim akses folder Drive.

## Keputusan skp (18 Des)
1. Sambungan Google dibuat lewat Chrome; skp klik Izinkan sekali. Izin Drive dibatasi `drive.file` (Aura hanya bisa melihat file yang ia buat sendiri, bukan seluruh Drive).
2. Akun Drive: samudrakartikapratama@gmail.com.
3. Foto KTP tidak disimpan; diganti foto wajah kandidat.
