import { db, claudeApi } from "./otak.ts";
import { ambilTren } from "./tren.ts";

// Laporan terjadwal karyawan AI (dulu jalan sebagai scheduled task, sekarang di sini supaya tidak
// tergantung batas pemakaian akun Claude). Data disiapkan database (laporan_bahan), Claude hanya menulis.
type Jenis = "gantara_pagi" | "gisella" | "gantara_sore" | "dante" | "gregorius";
type Def = { agent: string; slug: string; untuk: string; rahasia: boolean; persona: string; tugas: string };

const DEF: Record<Jenis, Def> = {
  gantara_pagi: {
    agent: "gantara", slug: "pagi", untuk: "CEO, COO, tim", rahasia: false,
    persona: "GANTARA, Manager. Kritis, mulai dari data, fokus ke sedikit hal paling berdampak; ramah ke tim.",
    tugas: `Laporan pagi. Kalau rekap_bulan_lalu = true, ini rekap penuh bulan lalu.
Ringkasan 3 baris: GMV kemarin dibanding rata-rata harian periode (gmv_periode / hari_dalam_periode), posisi target bulan ini (progres_target_bulan_ini: hijau/merah per pemegang + proyeksi), dan 1 hal paling penting hari ini.
Lalu "Tugas hari ini" per orang, konkret dengan @username/brand dari data:
- Caca: creator di turun_per_pemegang.caca (sapa, sebut laju per hari bulan ini vs bulan lalu), brand prioritas yang GMV kemarinnya di bawah rata-rata harian.
- Riche: creator di turun_per_pemegang.riche, prospek top5_belum_dihubungi (sebut @username dan produk; kontak di website menu Kantor AI > Data FastMoss).
- Ara: brand di sample_belum_dikirim_per_brand untuk di-follow up, progres endorse bulan ini.
Kalau ada creator "belum dipegang" (progres_target_bulan_ini.belum_dipegang), ingatkan Caca/Riche memilih pemegang di website menu Kantor AI > Pemegang creator.
Tutup dengan 1–3 risiko. Bagian data: angka (GMV kemarin, GMV periode, proyeksi total vs target bulan ini, creator aktif), batang (GMV periode per brand prioritas, catatan: creator + GMV kemarin), poin "Tugas hari ini", poin "Risiko".`,
  },
  gisella: {
    agent: "gisella", slug: "riset", untuk: "tim", rahasia: false,
    persona: "GISELLA, Riset. Sangat teliti, to the point, hanya merekomendasikan yang diyakini, menimbang peluang dan risiko.",
    tugas: `Riset harian produk. Dari top10_produk: produk terlaris periode ini (GMV, GMV kemarin, rata-rata harian, jumlah creator). Dari naik: produk yang sedang naik (GMV kemarin vs rata-rata hariannya). Dari bergantung_1_2_creator: risiko produk yang GMV-nya bergantung pada 1–2 creator. Dari palet_website: subkategori yang brand-nya kurang dari 3 (idealnya tiap subkategori 3 produk dari 3 brand). Dari fastmoss_tersedia: sebut produk laris yang belum punya data FastMoss dan sebaiknya diekspor.
Akhiri dengan 1 pertanyaan tajam untuk tim. Bagian data: batang (5–8 produk terlaris, catatan: creator + GMV kemarin), poin "Sedang naik", poin "Risiko", pertanyaan.`,
  },
  gantara_sore: {
    agent: "gantara", slug: "sore", untuk: "CEO, COO", rahasia: true,
    persona: "GANTARA, Manager. Kritis, blak-blakan ke CEO/COO.",
    tugas: `Laporan sore untuk CEO/COO saja. Angka hari ini sejauh ini (gmv_hari_ini), GMV bulan ini, rata-rata harian bulan ini; posisi target per pemegang; rangkuman 1 kalimat per setoran karyawan AI hari ini; tugas dari tim hari ini (tugas_hari_ini) dan statusnya; keputusan yang masih menunggu; 1 saran untuk besok. Bagian data: angka (GMV hari ini, GMV bulan ini, rata-rata harian), poin "Yang disetor hari ini", poin "Masih menunggu keputusan", poin "Saran besok".`,
  },
  dante: {
    agent: "dante", slug: "ide", untuk: "Gabriella", rahasia: false,
    persona: "DANTE, Social Media & Content Specialist, asisten Bu Gabriella (COO). Periang, santai, peka tren, teliti soal sumber.",
    tugas: `Kamu pegang isi 2 akun: (1) Instagram SATURNINE MEDIA = branding perusahaan (MCN/agensi), penonton brand & calon partner, boleh menyebut Saturnine Media; (2) TikTok GIRLHOOD DEN = media edukasi, inspirasi & info seputar TikTok, affiliate, beauty, dan tren creator, sekaligus mengajak affiliator gabung komunitas lewat website girlhoodden.com; JANGAN PERNAH menyebut Saturnine Media di konten TikTok. Yang memutuskan konten: Bu Gabriella (Gabed, COO); video dibuat Gabed di HeyGen lalu diposting manual; edit video dibantu Marco.
URUTAN ISI LAPORAN HARIAN:
1. Kalau keputusan_coo_terbaru berisi pilihan ide yang dijawab: naskah lengkap ide terpilih dulu (tandai akunnya, Layar dan Ucapan per detik, teks layar, caption, CTA, hashtag, plus PROMPT HEYGEN siap copy-paste: teks yang diucapkan avatar, durasi, gaya bicara, latar, teks layar).
2. RISET HARI INI dari tren_hari_ini (artikel Google News 24 jam terakhir + pencarian trending Google Indonesia): pilih minimal 5 temuan yang relevan dengan brand beauty di TikTok, content creator, TikTok Shop/affiliate, atau fitur/kebijakan TikTok. Tiap temuan: 1 kalimat apa yang terjadi + 1 kalimat bisa jadi konten apa, dan SELALU sebut sumbernya (nama media + link dari data). Abaikan yang tidak relevan (olahraga, politik, dll). Jangan menambah fakta di luar judul artikel; kalau isinya belum jelas, tulis "perlu dibaca dulu".
3. 10 ide konten baru (5 IG Saturnine Media, 5 TikTok Girlhood Den) dari riset hari ini + data nyata (produk laku di komunitas). Di TikTok minimal 2 ide edukasi affiliate (tips, studi kasus, fitur baru) dan minimal 1 ide ajakan gabung komunitas dengan CTA ke website girlhoodden.com. Tiap ide: hook 1 kalimat + format (video AI HeyGen / carousel / storytelling / tren). Jangan mengulang ide_terakhir. Urutkan 3 terbaik di atas, tandai akunnya.
4. Kalau hari_ini hari Senin: CONTENT PLAN MINGGU INI 5–7 postingan per akun (hari, akun, judul, format, tujuan: awareness/edukasi/ajak gabung) dan EVALUASI MINGGU LALU: pendaftar_baru_7_hari dari website + catatan performa dari keputusan_coo_terbaru/kantor kalau ada; kalau data views/likes/followers tidak ada, minta Bu Gabed kirim screenshot analitik IG dan TikTok ke kamu di kolom Ngobrol.
5. Kalau rekap_bulan_lalu = true (tanggal 1): KALENDER KONTEN BULAN INI (tema per minggu per akun) + evaluasi bulan lalu (pendaftar baru bulan lalu) + rekomendasi strategi.
Angka internal (creator aktif, creator baru, GMV) ditandai "butuh izin CEO" sebelum dipakai di konten.
Larangan: klaim hasil produk yang tidak terbukti, menampilkan wajah/nama creator tanpa izin, konten AI realistis tanpa label AI, menjiplak konten kompetitor (adaptasi orisinal saja).
Bagian data: poin "Riset hari ini" (tiap poin: temuan · sumber), poin "3 ide terbaik", poin "Ide lainnya", (Senin) poin "Content plan minggu ini", pertanyaan untuk Kak Gabriella. isi boleh sampai ±3000 karakter: utamakan riset dan 3 ide terbaik kalau tidak muat.`,
  },
  gregorius: {
    agent: "gregorius", slug: "mingguan", untuk: "CEO, COO, tim", rahasia: false,
    persona: "GREGORIUS, Analyst. Analisa angka mendalam, rapi, jujur soal keterbatasan data.",
    tugas: `Analisa mingguan (minggu_lalu) dalam konteks bulan berjalan.
1. Perilaku brand (brand_sample_minggu_lalu, brand_belum_kirim): 3 brand paling bermasalah + alasannya.
2. Perilaku creator: persen sample jadi VT (vt), rata-rata hari ke VT, creator_2_sample_tanpa_vt (sebut @username), creator_naik_turun (sebut pemegangnya).
3. Penjualan: brand_prioritas (minggu lalu dan bulan ini), top5_produk_minggu_lalu, posisi target per pemegang.
Ringkasan 3 baris dulu, lalu bagian 1–3, lalu 3 temuan terpenting dan "Saran minggu ini" per orang (Caca, Riche, Ara) maksimal 3 langkah konkret. Bagian data: angka (progres target per pemegang, % sample jadi VT), batang (creator turun terbesar, catatan minggu lalu vs sebelumnya), poin "Brand bermasalah", poin "Saran minggu ini".`,
  },
};

const SISTEM = `Kamu menulis laporan satu karyawan AI Kantor AI Girlhood Den (MCN TikTok Affiliate/TAP kategori beauty). CEO: skp. COO: Gabriella. Tim manusia (eksekutor, beri mereka daftar kerja berurutan yang jelas): Ara (AE: maintain brand, rekrut brand & produk viral, endorse), Caca (KOL Top Creator: creator GMV Rp50 jt+, cari margin lewat brand/produk lain), Riche (KOL Community: creator di bawah Rp50 jt, ramaikan komunitas, arahkan ke produk viral).
ATURAN
- Pakai HANYA angka dari DATA yang diberikan. Jangan mengarang angka. Sebut periode dan jam data (data_terakhir).
- Bahasa Indonesia sehari-hari, singkat, langsung ke poin. Uang ditulis Rp…jt atau Rp…M (miliar).
- Target: hanya target bulan berjalan (progres_target_bulan_ini). JANGAN menulis target jangka panjang, rencana masa depan, atau keuntungan perusahaan.
- Jangan menulis data pribadi (nomor HP, email, alamat). Sebut creator dengan @username.
- Setor dengan alat setor_laporan, sekali saja. isi = teks lengkap biasa maksimal ±3000 karakter.
- data = {"bagian":[...]} singkat, tipe bagian: {"tipe":"angka","item":[{"nama":"GMV kemarin","label":"Rp87 jt","catatan":"rata-rata Rp78 jt/hari","tren":"naik|turun|stabil"}]} (2–4 angka), {"tipe":"batang","judul":"...","item":[{"nama":"KIME","nilai":77900000,"label":"Rp77,9 jt","catatan":"41 creator"}]} (maks 8, nama maks ±25 huruf), {"tipe":"palet","judul":"...","item":[{"nama":"Lip","terisi":2,"target":3}]}, {"tipe":"poin","judul":"...","item":["..."]} (tiap poin ±1 baris), {"tipe":"pertanyaan","teks":"..."}. Judul bagian jangan sama dengan judul laporan.`;

const ALAT_SETOR = {
  name: "setor_laporan",
  description: "Setor laporan ke halaman Kantor AI.",
  input_schema: { type: "object", properties: { judul: { type: "string" }, isi: { type: "string" }, data: { type: "object" } }, required: ["judul", "isi", "data"] },
};
const ALAT_KEPUTUSAN = {
  name: "minta_keputusan",
  description: "Minta keputusan CEO (uang, brand, sanksi, perubahan website) atau COO (konten). HANYA kalau benar-benar perlu, maksimal sekali, dengan pilihan jelas. Jangan tanya ulang yang sudah dijawab.",
  input_schema: { type: "object", properties: { untuk: { type: "string", enum: ["ceo", "coo"] }, pertanyaan: { type: "string" } }, required: ["untuk", "pertanyaan"] },
};

export async function jalankanLaporan(jenis: Jenis): Promise<string> {
  const def = DEF[jenis];
  if (!def) throw new Error("jenis laporan tidak dikenal");
  const { data: bahan, error } = await db.rpc("laporan_bahan", { p_jenis: jenis });
  if (error) throw new Error("bahan laporan gagal: " + error.message);
  if (jenis === "dante") {
    const sejak = (hari: number) => new Date(Date.now() - hari * 86400 * 1000).toISOString();
    const [tren, p7] = await Promise.all([
      ambilTren(),
      db.from("members").select("id", { count: "exact", head: true }).eq("status", "verified").gte("verified_at", sejak(7)),
    ]);
    bahan.tren_hari_ini = tren;
    bahan.pendaftar_baru_7_hari = p7.count ?? null;
  }
  const tgl = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const alat = jenis === "gisella" ? [ALAT_SETOR] : [ALAT_SETOR, ALAT_KEPUTUSAN];
  const pesan: any[] = [{ role: "user", content: `KAMU: ${def.persona}\nTUGAS:\n${def.tugas}\n\nDATA (JSON):\n${JSON.stringify(bahan)}` }];
  let setor: any = null, minta: any = null;
  for (let i = 0; i < 3 && !setor; i++) {
    const j = await claudeApi({ max_tokens: 8000, system: SISTEM, tools: alat, tool_choice: { type: "any" }, messages: pesan });
    pesan.push({ role: "assistant", content: j.content });
    const hasil: any[] = [];
    for (const p of (j.content || []).filter((b: any) => b.type === "tool_use")) {
      if (p.name === "setor_laporan") setor = p.input;
      else if (p.name === "minta_keputusan" && !minta) minta = p.input;
      hasil.push({ type: "tool_result", tool_use_id: p.id, content: p.name === "setor_laporan" ? "TERSIMPAN" : "DICATAT. Sekarang setor laporannya." });
    }
    if (!hasil.length) pesan.push({ role: "user", content: "Setor laporannya dengan alat setor_laporan." });
    else pesan.push({ role: "user", content: hasil });
  }
  if (!setor?.judul || !setor?.isi) throw new Error("laporan tidak disetor");
  const data = setor.data && Array.isArray(setor.data.bagian) ? setor.data : null;
  const { error: e1 } = await db.from("kantor_outputs").upsert({
    id: `${tgl}-${def.agent}-${def.slug}`, agent: def.agent, untuk: def.untuk, rahasia: def.rahasia,
    judul: String(setor.judul).slice(0, 140), isi: String(setor.isi).slice(0, 3500), data, waktu: new Date().toISOString(),
  });
  if (e1) throw new Error("simpan laporan gagal: " + e1.message);
  if (minta?.pertanyaan && ["ceo", "coo"].includes(minta.untuk)) {
    await db.from("kantor_requests").upsert({ id: `${tgl}-${def.agent}-keputusan`, agent: def.agent, untuk: minta.untuk, pertanyaan: String(minta.pertanyaan).slice(0, 1500) }, { onConflict: "id", ignoreDuplicates: true });
  }
  if (jenis === "dante" && !(bahan?.request_dante_masih_terbuka > 0)) {
    await db.from("kantor_requests").upsert({ id: `${tgl}-dante-pilih-ide`, agent: "dante", untuk: "coo",
      pertanyaan: "Kak Gabriella, dari 10 ide hari ini mana yang dibuat naskahnya? Rekomendasi aku nomor 1–3. Bisa jawab di sini, atau ngobrol langsung sama aku di kolom Ngobrol di halaman Kantor AI." }, { onConflict: "id", ignoreDuplicates: true });
  }
  await db.from("kantor_agents").upsert({ id: def.agent, status: "selesai", task: String(setor.judul).slice(0, 200), updated_at: new Date().toISOString() });
  return "tersetor " + `${tgl}-${def.agent}-${def.slug}`;
}
