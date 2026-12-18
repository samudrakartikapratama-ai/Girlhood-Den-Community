# Rencana: Menu Kandidat MCN Solo
Acuan: docs/SPEC-kandidat-mcn.md (disetujui 18 Des 2026). Daftar tugas: tasks/todo.md.

## Keputusan arsitektur
- Semua tabel `mcn_*` RLS aktif tanpa policy; akses hanya lewat RPC SECURITY DEFINER yang memeriksa `mcn_akses()` (pimpinan / mcn). Tim tidak bisa hapus apa pun.
- File (foto wajah, video) langsung dari HP ke Google Drive samudrakartikapratama@gmail.com lewat link unggah sekali pakai dari edge function `kandidat-drive`. Izin `drive.file`. Kunci Google hanya di server.
- Tim hanya mengunggah; membuka file hanya pimpinan (edge function memeriksa peran).
- Bootcamp memakai Lab Live yang sudah ada: kandidat yang lolos rekap otomatis didaftarkan sebagai host Lab Live (`lab_host`), angka per live diambil dari `lab_live.angka` (GMV, penonton, klik produk %, klik → bayar %). Lab Live tidak punya "lama menonton", jadi grafik bootcamp memakai klik produk % dan GMV.
- Rekam video memakai kamera bawaan HP (input file capture) supaya stabil di semua HP; galeri sebagai cadangan.
- Laporan mingguan dibuat cron Senin 07.00 WIB (00.00 UTC).

## Risiko
| Risiko | Dampak | Penanganan |
|---|---|---|
| Sambungan Google belum dibuat | Unggah gagal | Halaman menampilkan "Drive belum tersambung"; data form tetap tersimpan |
| CORS unggah langsung ke Google | Unggah gagal | Sesi unggah dibuat server dengan header Origin Aura |
| Statement timeout 8s | RPC lambat | Query kecil per kandidat, indeks per kolom kunci |
