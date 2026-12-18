# Capability Map: Tugas harian & target tim TAP (Januari 2027)

Sumber keputusan: obrolan skp 18 Des 2026. Standar: GMV tim minimal Rp3,5 M/bulan sepanjang 2027, ritme kerja tinggi.

| Module id | Isi | Bergantung pada |
|---|---|---|
| peran-target | AE diganti nama jadi BD. Target per peran (BD, Komunitas 1–100 jt, Top Creator 100 jt–10 M) tersimpan di database, tampil di Aura sebagai progres harian/bulanan. | — |
| catat-kegiatan | Cara tim mencatat kegiatan yang tidak terlihat sistem: brand dihubungi, creator dihubungi, brand join, paket endorsement terjual. | peran-target |
| tugas-harian-tap | Tugas pagi per peran dibuat otomatis dari data (creator top turun 30%+/berhenti jualan, sampel H+3, brand belum jawab, produk top 10 + rilis baru belum masuk TAP, margin < +3% Open Plan, usulan freeze kalau ada). | peran-target, catat-kegiatan |
| notif-sampel-h3 | Sampel sudah sampai lewat H+3 belum posting: muncul real-time di website (internal) dan di laporan harian Aura. | — |
| kalender-event | Kalender payday & tanggal kembar otomatis, Super Brand Day diketik BD; draf program H-14, cek sampel H-7 (tugas BD), cek creator H-3 (tugas KOL), rekap H+1. | tugas-harian-tap |
| pengingat-aura | Tugas pagi dan pengingat 16.30 pindah dari Lark ke dalam Aura. Lark hanya untuk laporan sore ke skp & Gabriella. | tugas-harian-tap |

Urutan bangun: peran-target → catat-kegiatan → tugas-harian-tap → notif-sampel-h3 → kalender-event → pengingat-aura.

Di luar map ini: tugas harian tim MCN (dibedah terpisah), product matchmaking dari akun TikTok terhubung (tahap berikutnya).
