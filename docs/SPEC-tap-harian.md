# Spec: Tugas harian & target tim TAP (mulai Januari 2027)

Peta modul: `docs/MAP-tap-harian.md`. Keputusan skp 18 Des 2026.

## Objective
Tim TAP bekerja cepat dan terukur menuju GMV minimal Rp3,5 M/bulan sepanjang 2027. Aura yang mencarikan bahan kerja (brand, produk, creator), tim yang mengeksekusi, Aura yang membuktikan hasilnya.

Peran: BD (dulu AE), KOL Komunitas (Riani, creator GMV 1–100 jt/bulan), KOL Top Creator (Fitri, creator GMV 100 jt–10 M/bulan).

### Target Januari
| Peran | Harian | Bulanan |
|---|---|---|
| BD | 30 brand dihubungi, 1 brand join | 22 brand join, endorsement ≥ Rp50 jt |
| Riani | hunting dari daftar Aura | 100 creator baru: daftar website + ambil sampel + posting lewat website |
| Fitri | hunting dari daftar Aura | 30 creator top baru: daftar website + pakai link Saturnine; paket creator live besar ke BD |
| Tim | ±117 jt GMV | 3,5 M GMV → bonus tim |

### Modul
1. **peran-target** — AE berganti nama BD di Aura. Target di atas disimpan di database dan tampil sebagai progres (harian & bulanan) per orang dan tim.
2. **kalodata-tarik** — tarikan otomatis (pagi): produk top 100 skincare/makeup/parfum tiap 3 hari; brand terbesar dan creator per produk incaran harian. Pakai fungsi `riset` yang sudah ada (cache + log kredit). Peringatan ke skp di Aura bila sisa kredit < 7 hari pemakaian.
3. **product-palette** — produk Kalodata masuk palette otomatis dengan status: belum gabung (tidak ada di website/TAP kita) / gabung belum laku / gabung dan laku (ada GMV lewat Saturnine), dicocokkan lewat ID produk TikTok.
4. **pasar-vs-kita** — per brand: GMV pasar (Kalodata) vs GMV di kita (tap_orders), porsi %, celah. Masuk laporan harian Aura.
5. **daftar-hunting** — dari brand celah terbesar + produk yang naik di TAP kita, Aura membuat daftar creator untuk Riani (1–100 jt) dan Fitri (100 jt–10 M), tanpa creator yang sudah ada di website. Tim menandai "sudah dihubungi"; Aura menandai otomatis "daftar website", "ada GMV lewat Saturnine", "ambil sampel".
6. **catat-brand** — BD mencatat brand yang dihubungi dan yang join (join otomatis terbukti bila brand terdaftar di website).
7. **tugas-harian-tap** — tugas pagi per peran dari data: BD (brand belum jawab sampel, sampel approve belum dikirim, produk top belum gabung), Riani/Fitri (daftar hunting, creator turun 30%+ / berhenti jualan → Fitri, tagih posting H+3), usulan freeze hanya bila ada. Tanpa tugas margin (skp cek manual).
8. **notif-sampel-h3** — sampel sudah diterima creator >3 hari tanpa posting: muncul langsung di website (menu internal) dan di laporan harian Aura.
9. **kalender-event** — payday & tanggal kembar otomatis, Super Brand Day diketik BD. H-14 draf program (produk, creator, target GMV), H-7 cek sampel → tugas BD, H-3 cek creator → tugas Riani/Fitri, H+1 rekap hasil vs target.
10. **pengingat-aura** — tugas pagi & pengingat 16.30 tampil di dalam Aura, tidak lewat Lark. Lark tetap hanya untuk laporan sore ke skp & Gabriella.

## Tech Stack
Supabase (Postgres + RPC SECURITY DEFINER, cron), edge functions Deno (stub ke raw GitHub sha penuh), halaman `assets/aura/*.html`, Kalodata Open API (`KALODATA_API_KEY`).

## Commands
- Deploy fungsi: commit → push main → `deploy_edge_function` stub dengan sha 40 karakter.
- Migrasi: `apply_migration` + salinan di `supabase/migrations/`.
- Cek sintaks halaman: ekstrak `<script>` → `node --check`.

## Project Structure
- `supabase/migrations/2026122x_tap_harian.sql` — tabel & RPC baru.
- `supabase/functions/riset/` — tambah aksi tarik otomatis.
- `supabase/functions/aura-tugas/` — pagi/ingat tanpa Lark.
- `assets/aura/` — tampilan Target, Hunting, Kalender, Palette.

## Code Style
Ikuti pola yang ada: RPC `aura_*` dengan guard `kantor_staff_id()`/`kantor_peran()`, nama Bahasa Indonesia, tanpa `transition: all`.

## Testing Strategy
SQL uji per RPC (akses per peran, hasil benar dari data nyata), uji tarik Kalodata sekali dengan cache, cek halaman di HP lewat Chrome, advisor keamanan Supabase setelah migrasi.

## Boundaries
- Always: data statistik creator hanya untuk tim & creator, tidak untuk brand; tidak menghapus aura_catatan/aura_laporan/aura_ingatan.
- Ask first: perubahan biaya Kalodata di atas perkiraan; mengubah aturan freeze.
- Never: freeze/keluarkan creator otomatis; kirim pesan ke creator/brand atas nama tim; tugas margin Open Plan.

## Success Criteria
- Senin pagi pertama Januari, tiap orang TAP melihat tugas & target di Aura tanpa pesan Lark.
- Daftar hunting Riani/Fitri berisi creator di kelas GMV yang benar dan belum ada di website.
- Creator yang ditandai dihubungi lalu daftar website otomatis berstatus "daftar"; GMV & sampel ikut terlihat.
- Palette menampilkan 3 status dengan benar untuk produk uji yang diketahui statusnya.
- Laporan memuat Pasar vs Kita per brand.
- Kredit Kalodata ±4/hari, ada peringatan saldo.

## Open Questions
- Sisa kredit Kalodata saat ini (untuk peringatan saldo).
- Akun Aura Riani (mulai 21 Des) dan BD Sharen kapan dibuat.

## Tambahan 18 Des 2026 (dibangun)
- **Kerja TAP di Aura** (`assets/aura/tap.html`): Hunting satu creator per layar (opsi B), Target, Catat brand (BD), Pasar (Pasar vs Kita + produk top), Kalender event. Tab muncul sesuai peran.
- **Event = Harta Karun yang diperluas**: harga normal/harga event per produk, ketentuan, BD bisa membuat event atas nama brand, poin dobel (diatur internal) dibagikan sekali saat pemenang ditetapkan (`hk_bonus_poin` mencegah dobel). Tampilan creator opsi B: hitung mundur + satu produk utama.
- **Tugas pagi v3**: BD dapat langkah kalender event; KOL dapat "ajak creator ikut event minggu depan". Tiap tugas punya tombol Buka ke menu Aura/website.
- **Pengingat di Aura**: banner setor tugas mulai 16.30 dan peringatan saldo Kalodata (< 4 kredit) untuk pimpinan.
- **Website**: 5 menu internal yang dobel dengan Aura disembunyikan (`data-pindah-aura`): Dashboard, Belum Posting, Hampir Naik Tier, Leaderboard Poin, Hunting Produk (AE). Catch Up Meeting (sudah tidak bisa dibuka) dihapus dari kode. Kelola Banner tetap karena 8 banner aktif masih tampil di beranda.
- **19 Des 2026:** menu Event di website ditutup dulu (app_config.event_buka = off) sampai semua tim masuk. Harta Karun tetap berjalan seperti sebelumnya.
- **21 Des 2026:** tugas pagi dinyalakan untuk Fitri dan Riani (uji coba). Brand yang dibekukan tidak dihitung celah (`_toko_dibekukan`). Event tetap ditutup sampai BD baru masuk.
