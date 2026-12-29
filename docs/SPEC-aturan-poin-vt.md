# Spec: Satu sumber aturan poin VT

Status: DISETUJUI skp 29 Des 2026 — payday dari tanggal posting, tuntas dari tanggal setor, batas 60 per bulan VT dikirim, aturan streak lama dihapus. Sudah dipasang.

## Tujuan
Poin VT creator selalu benar, lewat jalur mana pun VT disetujui. Aturan poin ditulis di satu tempat saja, dan ada tes otomatis yang gagal kalau aturannya rusak.

Masalah sekarang: aturan poin VT tersebar di 3 tempat yang masing-masing menghitung sendiri:
1. `creator-submit-vt-report` — saat creator kirim VT.
2. `creator-self-report-product` aksi `decide_vt` — saat tim setujui VT di Verifikasi VT. Kodenya tidak ada di repo, hanya di Supabase.
3. `proses-poin-tertahan` — cek otomatis per jam (link Saturnine).
Ditambah `sow_tuntas_susulan()` (tambalan 29 Des) yang menghitung ulang bonus tuntas.

Contoh akibatnya: bonus tuntas hilang di 48 sampel (36 creator, 1.200 poin) karena jalur 2 tidak ikut diubah waktu aturan baru dibuat.

## Aturan poin (yang berlaku sekarang, jadi acuan tunggal)
Nilai poin tetap dibaca dari tabel `point_rules` (bisa diubah tim tanpa ubah kode).

| Kategori | Poin | Kapan dapat | Masuk batas 60/bulan |
|---|---|---|---|
| `report_vt` | 3 | Sampel: video ke-4 dst. Produk sendiri: tiap video | Ya |
| `event_post` | 5 | VT dikirim tgl 25–28 (WIB) | Ya |
| `tanggal_kembar` | 5 (sedang mati) | VT dikirim ±2 hari dari tgl kembar | Ya |
| `sow_tuntas` | 25 | Sampel VT/VT_LIVE: video ke-3 dikirim ≤ 3 hari sejak paket dikonfirmasi diterima. Sekali per sampel | Tidak |

Syarat umum:
- Poin hanya untuk VT berstatus disetujui (`approved`).
- Poin keluar setelah link Saturnine terbukti, atau setelah tim menyetujui manual.
- Sampel yang di-waive dan sampel HK campaign tidak dapat `sow_tuntas`.
- Satu hak poin hanya dibayar sekali (tidak dobel walau diproses berkali-kali).

## Desain
1. **Satu fungsi aturan di database:** `poin_vt_hak(vt_id)` mengembalikan daftar poin yang menjadi hak sebuah VT, dihitung dari data (urutan video, tanggal kirim, tanggal paket diterima, jenis sampel). Tidak ada aturan poin lain di edge function.
2. **Satu fungsi penyalur:** `poin_vt_salurkan()` membayar hak yang belum dibayar (menghormati batas 60/bulan), mencatat ke `points_ledger` + notifikasi. Kunci anti-dobel: `(vt_id, kategori)`.
3. **Tiga jalur hanya mengubah status VT**, lalu memanggil penyalur. Cek per jam juga memanggil penyalur sebagai jaring pengaman.
4. `sow_tuntas_susulan()` dihapus setelah penyalur jalan (tugasnya sudah tercakup).
5. Kode `creator-self-report-product` dimasukkan ke repo supaya ikut ter-review.

## Tes otomatis
File `supabase/tests/poin_vt.sql`. Jalan di dalam transaksi lalu `ROLLBACK`, jadi tidak mengubah data asli. Perintah: `bash scripts/tes-poin.sh`.

Skenario wajib (tiap skenario = data contoh + hasil yang diharapkan):
1. 3 VT lolos otomatis dalam 3 hari → +25 tuntas, video 1–3 tanpa `report_vt`.
2. 3 VT dicek manual lalu disetujui → +25 tuntas (kasus Atikah).
3. VT ke-3 dikirim hari ke-4 → tanpa tuntas.
4. Video ke-4 → +3 `report_vt`.
5. VT tgl 26 → +5 `event_post`.
6. Batas 60/bulan penuh → `report_vt`/`event_post` tidak masuk, `sow_tuntas` tetap masuk.
7. Penyalur dijalankan 2x → poin tidak dobel.
8. VT ditolak → tidak dapat apa-apa.
9. Sampel di-waive → tanpa tuntas.
10. Produk sendiri → +3 per video, tanpa tuntas.

## Batasan
- Selalu: jalankan tes sebelum deploy perubahan aturan poin; ubah nilai poin hanya lewat `point_rules`.
- Tanya skp dulu: perubahan aturan (syarat dapat poin), pembayaran susulan massal.
- Jangan: menulis aturan poin di edge function; menghapus data poin/riwayat.

## Kriteria selesai
- 10 skenario tes lulus.
- Tidak ada lagi perhitungan poin VT di 3 edge function (dicek lewat grep).
- Simulasi ulang 30 hari terakhir: hasil penyalur = poin yang sudah dibayar (selisih 0, atau selisihnya dijelaskan).

## Pertanyaan untuk skp
1. Event payday dihitung dari **tanggal VT dikirim** (sekarang) atau **tanggal video diposting**?
2. Tuntas 3 hari dihitung sampai **video ke-3 dikirim** (usulan) atau sampai **disetujui tim**? Usulan: dikirim, supaya creator tidak rugi karena tim telat cek.
3. Batas 60/bulan dihitung dari **bulan VT dikirim** (usulan) atau **bulan poin cair**? Sekarang: bulan cair. Akibatnya VT akhir bulan yang dicek manual awal bulan berikutnya memakan kuota bulan baru.
4. Aturan lama "tuntas 3 SOW berturut-turut" masih ada di kode cek manual (tidak aktif). Boleh dihapus?
