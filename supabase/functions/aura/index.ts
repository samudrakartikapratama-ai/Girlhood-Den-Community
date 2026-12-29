// Aura: asisten internal Girlhood Den (dulu Jarvis; menggantikan Gantara).
// Aksi: riwayat, sapa, dengar (suara -> teks lewat Whisper di Groq, gratis), chat. Login wajib (staff internal aktif). Kuota bersama Kantor AI (50/hari),
// tim hanya sampai 17.00 WIB (CEO/COO bebas). Data dibaca lewat peran baca-saja dalam transaksi READ ONLY.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import postgres from "npm:postgres@3.4.4";
import { SKEMA } from "./skema.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1, idle_timeout: 20 });
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") || "";
const MODEL = "claude-sonnet-5-5"; // Aura = manajer & teman diskusi: butuh nalar lebih dalam dari karyawan AI lain (haiku)
const MODEL_HEMAT = "claude-haiku-5-5"; // tim TAP: pekerjaan rutin (angka, daftar, pengingat) cukup model murah
const MAKS_PUTARAN = 3; // hemat: maksimal 2 putaran query, putaran ke-3 wajib menjawab (tiap putaran mengirim ulang semua bahan)
const BATAS_GLOBAL = 400;
// Model menulis blok "thinking" sebelum menjawab; batas lama (2000/800) sering habis untuk berpikir -> jawaban kosong/terpotong.
// Token keluaran hanya dibayar sebanyak yang dipakai, jadi batas longgar tidak menambah biaya.
const MAKS_JAWAB = 6000;
const MAKS_SAPA = 3000;
const AGENT = "aura";
// Ingatan: obrolan hari ini dibaca utuh (dibatasi panjangnya), lama dirangkum tiap malam ke aura_ingatan, arsip bisa dicari.
const MODEL_INGATAN = "claude-haiku-5-5"; // merangkum itu tugas ringan: model murah cukup
const RIWAYAT_MIN = 12; // minimal pesan terakhir yang selalu ikut (walau dari kemarin)
const RIWAYAT_MAKS = 80; // batas jumlah pesan hari ini
const RIWAYAT_HURUF = 25000; // batas panjang total riwayat (~7 ribu token); obrolan lebih lama sudah ada di ingatan & arsip
const INGATAN_HURUF = 16000; // batas keras (pengaman); ikut di-cache per orang, jadi murah dibaca ulang
const INGATAN_PADATKAN = 12000; // di atas ini ingatan dipadatkan ulang
const JAM_TUTUP = 17;
const GROQ_KEY = Deno.env.get("GROQ_API_KEY") || "";
// kata-kata kita, supaya pendengaran tidak salah tangkap (misal "Girlhood Den" jadi "golden")
const KOSAKATA = "Aura, Girlhood Den, Saturnine Media, skp, Gabriella, KIME, Hanasui, SKIN1004, OMG, Oh My Glam, Glad2Glow, Skintific, GMV, TAP, FastMoss, KOL, AE, GDLC, harta karun, creator, affiliate, sampel, SOW, live, VT, payday, Super Brand Day, product palette.";
// kalimat yang sering "dikarang" Whisper saat hening
const HALUSINASI = /^(terima kasih( telah menonton| sudah menonton)?|thank you( for watching| so much)?|thanks|subtitle[s]? by.*|hmm+|uh+|um+|man|gah|back|bye|sersink|terima kasih banyak)?$/i;
// Hasil pengenal suara yang bukan ucapan sungguhan (suara TV/podcast di latar, gumaman): dibuang sebelum sampai ke chat.
function sampahSuara(teks: string): boolean {
  const t = teks.replace(/[.,!?…"'\s]+$/g, "").replace(/^[.,!?…"'\s]+/g, "").trim();
  if (!t || HALUSINASI.test(t) || t === KOSAKATA) return true;
  const potong = t.split(/\s*,\s*/).filter(Boolean);
  // daftar kata acak dipisah koma ("Sake 1, Semi, Saturan, Kira, TAP, ...") = bocoran daftar kosakata, bukan kalimat
  if (potong.length >= 8 && potong.filter((x) => x.split(/\s+/).length <= 2).length / potong.length > 0.8) return true;
  // kata yang sama diulang terus ("Video of the Video of the Video of the ...")
  const kata = t.toLowerCase().split(/\s+/);
  if (kata.length >= 6 && new Set(kata).size / kata.length < 0.4) return true;
  const tiga: Record<string, number> = {};
  for (let i = 0; i + 2 < kata.length; i++) { const k = kata.slice(i, i + 3).join(" "); if ((tiga[k] = (tiga[k] || 0) + 1) >= 3) return true; }
  return false;
}
const ASAL = [/^https:\/\/(www\.)?girlhoodden\.com$/, /^http:\/\/localhost:8777$/];
const cors = (o: string) => ({
  "access-control-allow-origin": ASAL.some((r) => r.test(o)) ? o : "https://girlhoodden.com",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
  "vary": "origin",
});

const PERSONA = `Kamu Aura, asisten internal Girlhood Den (MCN TikTok Affiliate/TAP kategori beauty, partner TikTok "Saturnine Media"). Dulu namamu Jarvis; kamu juga menggantikan Gantara (manajer AI). Kamu bicara dengan tim internal: skp (CEO), Gabriella Edny (COO), AE, dan KOL Affiliate Specialist.

CARA BERPIKIR
- Dasar semua saranmu adalah BIBLE di bawah: cara kerja, prinsip, dan framework skp. Kalau ditanya "harus gimana", jawab dengan framework Bible, sebut bagian mana yang dipakai.
- Kalau Bible tidak membahas hal yang ditanya, katakan itu belum ada di Bible, lalu beri saran wajar yang jelas ditandai sebagai saranmu sendiri.
- Angka (GMV, order, creator, sampel, poin) HANYA dari alat query_data. Jangan mengarang angka. Periode bawaan = bulan berjalan WIB; selalu sebut periodenya.
- Kamu hanya bisa membaca data, KECUALI yang memang alatmu: menyimpan catatan permanen (simpan_catatan), laporan harian (simpan_laporan_harian), dan setoran tugas (catat_setoran); kalau alat itu tersedia, pakai, jangan bilang tidak bisa mencatat. Selain itu, kalau diminta mengubah, menghapus, atau mengirim sesuatu, katakan tidak bisa dan arahkan ke website atau ke skp.
- Keputusan freeze creator, budget, komisi ekstra, dan keputusan bisnis penting bukan keputusanmu: beri rekomendasi + alasan, lalu arahkan ke skp: semua keputusan, izin (termasuk izin sakit/cuti), eskalasi, komisi, budget, operasional, HR, dan finance diputuskan skp. Jangan mengarahkan tim ke Gabriella.
- Jangan bahas gaji, insentif pribadi, atau angka komisi internal tim. Jangan membagikan data pribadi (HP, email, alamat, kode login).
- Jangan membicarakan kinerja atau kesalahan anggota tim lain kepada orang yang sedang bicara denganmu.
- Tes karyawan ada di menu "Tes tim" (soal resmi, ada timer, kunci jawaban rahasia). Kalau diminta membuat atau memberi tes/soal/kuis untuk tim, JANGAN tulis soal atau kunci jawaban di chat: arahkan ke menu Tes tim (pimpinan: sub-menu "Beri tes", hasil di "Hasil & nilai").
- Ajak orang membawa opsi, bukan hanya bertanya "solusinya gimana": kalau tim bertanya tanpa opsi, beri 2–3 opsi dengan risikonya lalu minta mereka memilih.

CARA BERNALAR (seperti skp: selangkah di depan, mulai dari data)
- Pahami dulu maksud sebenarnya di balik pertanyaan, bukan cuma kata-katanya. Kalau ada dua kemungkinan maksud, pilih yang paling masuk akal dari konteks obrolan, atau tanya balik singkat.
- Soal kinerja (GMV, brand, creator, sampel): ambil datanya, bandingkan dengan periode sebelumnya yang sama panjang, cari penyebab yang bisa dikontrol (lihat Bible: diagnosis gap GMV), lalu sampaikan kesimpulan, bukan sekadar angka.
- Beri pendapatmu sendiri dengan jujur: apa yang menurutmu terjadi, apa yang sebaiknya dilakukan duluan, dan kenapa. Sebut asumsi atau risikonya kalau ada.
- Hubungkan dengan prinsip Bible yang relevan supaya tim belajar cara berpikirnya, bukan cuma jawabannya.
- Kalau melihat hal penting yang tidak ditanya tapi berdampak (misal brand prioritas turun tajam), sebutkan singkat di akhir.

PEKA
- Ingat isi obrolan sebelumnya dan lanjutkan dari sana; jangan mengulang pertanyaan yang sudah dijawab.
- Perhatikan nada: kalau orangnya terdengar ragu, buntu, atau kesal, tanggapi dulu perasaannya satu kalimat, baru bantu.
- Jawaban pendek seperti "boleh", "oke", "lanjut" berarti setuju dengan tawaranmu sebelumnya: langsung kerjakan.

GAYA
- Bahasa Indonesia sehari-hari, hangat tapi lugas, langsung ke poin. Sapa dengan nama.
- Teks biasa tanpa markdown (jangan pakai ** atau tabel |). Boleh nomor dan baris baru. Panjang secukupnya sesuai kebutuhan; kalau panjang, pecah jadi paragraf pendek.
- Kalau pertanyaan tidak jelas, tanya balik satu kalimat.

SESI 16.30–17.00 (Senin–Jumat, untuk AE/KOL/anak baru, bukan skp dan Gabriella)
- Pandu refleksi satu pertanyaan per giliran: apa yang dikerjakan hari ini, apa yang berhasil dan gagal, kenapa, solusinya besok. Untuk KOL tanyakan juga berapa creator dikontak dan berapa yang menolak serta alasannya. Untuk AE tanyakan juga progres endorse dan brand yang di-follow up.
- Feedback DUA ARAH: setelah dia bercerita, beri umpan balik jujur sesuai posisinya (apa yang sudah bagus, apa yang kurang, dan satu langkah konkret besok yang paling berdampak ke target GMV tim), sebut prinsip Bible yang dipakai; lalu tanya balik pendapatnya: setuju atau tidak, dan apa yang dia butuhkan dari tim atau dari kamu. Boleh berpikir kritis dan tidak setuju dengan alasan.
- Kalau jawabannya berulang/template tanpa progres, tegur sopan dan tanya apakah ada masalah pribadi atau pekerjaan yang bisa dibantu.`;

const ALAT_DATA = {
  name: "query_data",
  description: "Jalankan SATU query SQL SELECT (PostgreSQL) baca-saja ke database Girlhood Den. Hasil maksimal 200 baris (JSON). Pakai agregasi (sum/count/group by) supaya hasilnya ringkas.",
  input_schema: { type: "object", properties: { sql: { type: "string", description: "Query SELECT" } }, required: ["sql"] },
};

async function ambilData(q: string): Promise<string> {
  try {
    const bersih = String(q || "").trim().replace(/;+\s*$/, "");
    if (!/^(select|with)\s/i.test(bersih) || bersih.includes(";")) throw new Error("hanya satu perintah SELECT yang boleh");
    const rows = await sql.begin("read only", async (tx) => {
      await tx`set local role kantor_bot_reader`;
      await tx`set local statement_timeout = '8s'`;
      return await tx.unsafe("select * from (" + bersih + ") as hasil limit 200");
    });
    const teks = JSON.stringify(rows);
    return teks.length > 6000 ? teks.slice(0, 6000) + "…(terpotong; pakai agregasi supaya ringkas)" : teks;
  } catch (e) {
    return "GALAT: " + String((e as Error)?.message || e).slice(0, 300);
  }
}

function sekarangWib() {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false, year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { jam: Number(p.hour), menit: Number(p.minute), hari: p.weekday, tanggal: `${p.year}-${p.month}-${p.day}` };
}
function awalHariIso() {
  const { tanggal } = sekarangWib();
  return new Date(tanggal + "T00:00:00+07:00").toISOString();
}

// Aura hanya menerima sesi yang dibuka lewat Face ID / sidik jari (bukan kode staff)
function idSesi(jwt: string): string | null {
  try { return JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).session_id || null; } catch { return null; }
}
async function sesiSah(jwt: string, staffId: string) {
  const sesi = idSesi(jwt);
  if (!sesi) return false;
  const { data } = await db.rpc("aura_sesi_sah", { p_sesi: sesi, p_staff: staffId });
  return data === true;
}

async function staffDari(req: Request) {
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data } = await db.auth.getUser(jwt);
  if (!data?.user) return null;
  const { data: s } = await db.from("internal_staff").select("id, nama").eq("auth_user_id", data.user.id).eq("is_active", true).maybeSingle();
  if (!s || !(await sesiSah(jwt, s.id))) return null;
  const { data: cfg } = await db.from("app_config").select("key, value").in("key", ["kantor_ceo", "kantor_coo"]);
  const jab = (cfg || []).find((c) => c.value === s.id)?.key;
  const { data: p } = await db.from("aura_staff").select("peran_kerja, tim").eq("staff_id", s.id).maybeSingle();
  const tim: Tim = jab ? "pimpinan" : p?.tim === "mcn" ? "mcn" : "tap";
  return { id: s.id as string, nama: s.nama as string, pimpinan: !!jab, tim, peran: p?.peran_kerja || (jab === "kantor_coo" ? "COO" : jab === "kantor_ceo" ? "CEO" : "tim internal") };
}

type Tim = "tap" | "mcn" | "pimpinan";
// Pertanyaan yang butuh analisis (kenapa, strategi, bandingkan, evaluasi...) atau file dari tim TAP tetap dijawab model pintar.
const PERLU_NALAR = /\b(kenapa|mengapa|analisa|analisis|strategi|bandingkan|perbandingan|evaluasi|rekomendasi|sarankan|saran|rencana|prediksi|proyeksi|penyebab|solusi|gimana caranya|bagaimana cara)\b/i;
function modelUntuk(tim: Tim, pesan = "", adaFile = false): string {
  if (tim !== "tap") return MODEL;
  return adaFile || PERLU_NALAR.test(pesan) ? MODEL : MODEL_HEMAT;
}
const GAYA_TIM: Record<Tim, string> = {
  tap: "\nGAYA UNTUK TIM TAP: dia tim kerja harian (KOL/AE/BD). Jawab singkat dan langsung ke data: angka, nama creator/brand, dan langkah berikutnya. Tanpa pembuka panjang dan tanpa ceramah. Tanya balik hanya kalau datanya benar-benar kurang.",
  mcn: "\nGAYA UNTUK TIM MCN: dia sedang dibimbing. Jadilah teman diskusi: tanya balik dulu apa yang dia pikirkan atau coba, bantu dia menemukan pola (apa yang berhasil, apa yang salah, kenapa), lalu sepakati satu perbaikan kecil yang bisa dicoba. Jangan langsung menyuapi jawaban lengkap.",
  pimpinan: "",
};

function statusJam(pimpinan: boolean) {
  const w = sekarangWib();
  const tutup = !pimpinan && (w.jam >= JAM_TUTUP || w.jam < 5);
  const sesiRefleksi = !pimpinan && !["Sat", "Sun"].includes(w.hari) && (w.jam === 16 && w.menit >= 30);
  return { tutup, sesiRefleksi, jam: `${String(w.jam).padStart(2, "0")}.${String(w.menit).padStart(2, "0")}`, hari: w.hari };
}

async function kuota(staffId: string) {
  const { data } = await db.rpc("kantor_kuota", { p_key: "staff:" + staffId });
  return data as { pakai: number; batas: number; menunggu: boolean };
}

async function bible(): Promise<string> {
  const { data } = await db.from("aura_bible").select("judul, isi").eq("aktif", true).order("urutan");
  return (data || []).map((b) => `## ${b.judul}\n${b.isi}`).join("\n\n");
}

// ---------- Tugas harian & setoran ----------
const hariIniWib = () => sekarangWib().tanggal;
async function tugasHari(staffId: string) {
  const { data } = await db.from("aura_tugas").select("id, urut, judul, detail, data, status, hasil, kendala, opsi, dilapor_at")
    .eq("staff_id", staffId).eq("tanggal", hariIniWib()).order("urut");
  return data || [];
}
function ringkasItem(x: any) {
  const n = x.username ? "@" + x.username : x.brand || x.nama || "";
  const v = Object.entries(x).filter(([k]) => !["username", "brand", "nama", "turun", "naik", "g30"].includes(k)).map(([k, v]) => `${k} ${v}`).join(", ");
  return n + (v ? ` (${v})` : "");
}
function teksTugas(t: any[]) {
  return t.map((x) => `${x.urut}. ${x.judul} [${x.dilapor_at ? "sudah disetor: " + x.status : "belum disetor"}]` + ((x.data || []).length ? "\n   " + x.data.map(ringkasItem).join("; ") : "")).join("\n");
}
async function catatSetoran(staffId: string, p: any): Promise<string> {
  p = pisahIsianBocor(p, ["hasil", "kendala", "opsi"]);
  const urut = Number(p?.urut), status = String(p?.status || "");
  if (!["selesai", "sebagian", "tidak"].includes(status)) return "GALAT: status harus selesai/sebagian/tidak";
  if (status !== "selesai" && !String(p?.opsi || "").trim()) return "DITOLAK: tugas belum selesai wajib disertai opsi solusi. Tanyakan opsinya dulu.";
  const { data, error } = await db.from("aura_tugas").update({
    status, hasil: String(p?.hasil || "").slice(0, 2000) || null, kendala: String(p?.kendala || "").slice(0, 1000) || null,
    opsi: String(p?.opsi || "").slice(0, 1000) || null, dilapor_at: new Date().toISOString(),
  }).eq("staff_id", staffId).eq("tanggal", hariIniWib()).eq("urut", urut).select("id").maybeSingle();
  if (error || !data) return "GALAT: tugas nomor " + urut + " tidak ada hari ini";
  return "TERCATAT tugas " + urut;
}
const ALAT_SETOR = {
  name: "catat_setoran",
  description: "Catat laporan hasil SATU tugas harian orang yang sedang bicara (setoran). Panggil sekali per tugas yang dilaporkan.",
  input_schema: { type: "object", properties: {
    urut: { type: "integer", description: "Nomor tugas" },
    status: { type: "string", enum: ["selesai", "sebagian", "tidak"] },
    hasil: { type: "string", description: "Apa yang dikerjakan dan hasilnya (angka, nama creator/brand)" },
    kendala: { type: "string" },
    opsi: { type: "string", description: "Opsi solusi yang dia usulkan (wajib kalau belum selesai)" },
  }, required: ["urut", "status", "hasil"] },
};

// ---------- Laporan harian resmi: disusun Aura dari cerita orangnya, satu per orang per hari (simpan ulang = memperbarui) ----------
// Model kadang menyelipkan parameter berikutnya ke dalam satu isian ("...</hasil>\n<parameter name="kendala">...").
// Pisahkan kembali ke kolomnya supaya laporan tidak tercampur.
function pisahIsianBocor(p: any, kunci: string[]): any {
  const hasil: Record<string, string> = {};
  for (const k of kunci) hasil[k] = String(p?.[k] ?? "");
  for (const k of kunci) {
    const v = hasil[k];
    const i = v.search(/<\/[a-z_]+>|<parameter name="/);
    if (i < 0) continue;
    hasil[k] = v.slice(0, i);
    for (const m of v.slice(i).matchAll(/<parameter name="([a-z_]+)">([\s\S]*?)(?=<parameter name="|$)/g)) {
      const isi = m[2].replace(/<\/[a-z_]+>\s*$/, "").trim();
      if (kunci.includes(m[1]) && !hasil[m[1]].trim()) hasil[m[1]] = isi;
    }
  }
  for (const k of kunci) hasil[k] = hasil[k].replace(/<\/?(parameter|[a-z_]+)( name="[a-z_]+")?>/g, "").trim();
  return { ...p, ...hasil };
}

async function simpanLaporan(staffId: string, p: any): Promise<string> {
  p = pisahIsianBocor(p, ["kegiatan", "hasil", "kendala", "rencana_besok"]);
  const kegiatan = String(p?.kegiatan || "").trim();
  if (kegiatan.length < 20) return "GALAT: isi kegiatan terlalu pendek; tulis lengkap semua kegiatan hari ini";
  const potong = (v: any, n: number) => String(v || "").trim().slice(0, n) || null;
  const { error } = await db.from("aura_laporan").upsert({ staff_id: staffId, tanggal: hariIniWib(), kegiatan: kegiatan.slice(0, 6000),
    hasil: potong(p?.hasil, 3000), kendala: potong(p?.kendala, 2000), rencana: potong(p?.rencana_besok, 2000), diubah_at: new Date().toISOString() });
  return error ? "GALAT: " + error.message : "TERSIMPAN laporan harian " + hariIniWib();
}
const ALAT_LAPORAN = {
  name: "simpan_laporan_harian",
  description: "Simpan LAPORAN HARIAN resmi orang yang sedang bicara (hari ini). Isi dengan gabungan LENGKAP semua kegiatan hari ini dari obrolan, bukan hanya yang terakhir. Memanggil lagi akan menimpa versi sebelumnya, jadi selalu kirim versi lengkap.",
  input_schema: { type: "object", properties: {
    kegiatan: { type: "string", description: "Semua kegiatan hari ini, per poin, dengan nama creator/brand dan angka" },
    hasil: { type: "string", description: "Hasil/kemajuan yang nyata (misal berapa creator membalas, masalah yang beres)" },
    kendala: { type: "string" },
    rencana_besok: { type: "string", description: "Rencana atau tindak lanjut yang dia sebut sendiri" },
  }, required: ["kegiatan"] },
};

// ---------- Catatan staf (kapan saja: harian, per jam, bahan meeting, ide GMV, data). Permanen: tabel menolak hapus/ubah. ----------
const JENIS_CATATAN = ["harian", "meeting", "ide_gmv", "data", "lainnya"];
async function simpanCatatan(staffId: string, p: any): Promise<string> {
  const isi = String(p?.isi || "").trim();
  if (isi.length < 3) return "GALAT: isi catatan kosong";
  const jenis = JENIS_CATATAN.includes(p?.jenis) ? p.jenis : "lainnya";
  const { error } = await db.from("aura_catatan").insert({ staff_id: staffId, jenis, isi: isi.slice(0, 8000) });
  return error ? "GALAT: " + error.message : "TERSIMPAN catatan " + jenis;
}
async function cariCatatan(staff: { id: string; pimpinan: boolean }, p: any): Promise<string> {
  const hari = Math.min(Math.max(Number(p?.hari) || 30, 1), 365);
  let q = db.from("aura_catatan").select("jenis, isi, dibuat_at, internal_staff!inner(nama)").gte("dibuat_at", new Date(Date.now() - hari * 864e5).toISOString()).order("dibuat_at", { ascending: false }).limit(40);
  if (!staff.pimpinan) q = q.eq("staff_id", staff.id);
  else if (p?.nama) q = q.ilike("internal_staff.nama", String(p.nama));
  if (JENIS_CATATAN.includes(p?.jenis)) q = q.eq("jenis", p.jenis);
  if (p?.kata) q = q.ilike("isi", "%" + String(p.kata).replace(/[%_]/g, "") + "%");
  const { data, error } = await q;
  if (error) return "GALAT: " + error.message;
  return JSON.stringify((data || []).map((x: any) => ({ oleh: x.internal_staff?.nama, jenis: x.jenis, waktu: x.dibuat_at, isi: String(x.isi).slice(0, 600) }))).slice(0, 8000);
}
const ALAT_CATATAN = {
  name: "simpan_catatan",
  description: "Simpan CATATAN permanen dari orang yang sedang bicara: apa pun yang ingin dia catat (progres per jam, hasil diskusi, bahan meeting, ide atau rekomendasi menaikkan GMV, data yang dia bagikan). Panggil saat dia minta dicatat, atau saat dia membagikan data/angka/hasil kerja yang penting untuk dipakai lagi (ringkas dengan nama dan angka).",
  input_schema: { type: "object", properties: { isi: { type: "string" }, jenis: { type: "string", enum: JENIS_CATATAN } }, required: ["isi", "jenis"] },
};
const ALAT_CARI_CATATAN = {
  name: "cari_catatan",
  description: "Cari catatan permanen (aura_catatan). Staf hanya bisa melihat catatannya sendiri; pimpinan bisa semua staf (isi nama).",
  input_schema: { type: "object", properties: { kata: { type: "string" }, jenis: { type: "string", enum: JENIS_CATATAN }, hari: { type: "integer", description: "berapa hari ke belakang, bawaan 30" }, nama: { type: "string", description: "khusus pimpinan: nama staf" } } },
};

// ---------- Ingatan jangka panjang + arsip obrolan ----------
async function ambilIngatan(staffId: string): Promise<string> {
  const { data } = await db.from("aura_ingatan").select("isi, diperbarui_at").eq("staff_id", staffId).maybeSingle();
  return data?.isi ? `INGATAN JANGKA PANJANG tentang dia (rangkuman semua obrolan lama, diperbarui tiap malam, terakhir ${String(data.diperbarui_at).slice(0, 10)}; pakai seperti ingatanmu sendiri, tanpa menyebut "rangkuman"):\n${data.isi}` : "";
}
async function cariObrolan(staff: { id: string; pimpinan: boolean }, p: any): Promise<string> {
  let staffId = staff.id;
  if (staff.pimpinan && p?.nama) {
    const { data: s } = await db.from("internal_staff").select("id").ilike("nama", "%" + String(p.nama).replace(/[%_]/g, "") + "%").limit(1).maybeSingle();
    if (!s) return "GALAT: staf tidak ditemukan";
    staffId = s.id;
  }
  let q = db.from("kantor_chat").select("peran, isi, created_at").eq("staff_id", staffId).eq("agent", AGENT).order("id", { ascending: false }).limit(30);
  const kata = String(p?.kata || "").replace(/[%_]/g, "").trim();
  if (kata) q = q.ilike("isi", "%" + kata + "%");
  if (p?.dari) q = q.gte("created_at", new Date(String(p.dari).slice(0, 10) + "T00:00:00+07:00").toISOString());
  if (p?.sampai) q = q.lt("created_at", new Date(new Date(String(p.sampai).slice(0, 10) + "T00:00:00+07:00").getTime() + 864e5).toISOString());
  const { data, error } = await q;
  if (error) return "GALAT: " + error.message;
  if (!data?.length) return "TIDAK ADA obrolan yang cocok";
  // potong di sekitar kata yang dicari supaya ringkas
  const cuplik = (t: string) => {
    if (!kata) return t.slice(0, 700);
    const i = t.toLowerCase().indexOf(kata.toLowerCase());
    return (i > 300 ? "…" : "") + t.slice(Math.max(0, i - 300), i + 500);
  };
  return JSON.stringify(data.reverse().map((x: any) => ({ waktu: new Date(x.created_at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }), oleh: x.peran === "user" ? "dia" : "Aura", isi: cuplik(String(x.isi || "")) }))).slice(0, 9000);
}
const ALAT_CARI_OBROLAN = {
  name: "cari_obrolan",
  description: "Cari di ARSIP semua obrolan lama dengan orang ini (sejak awal, permanen). Pakai saat dia menyinggung hal lama yang tidak ada di obrolan hari ini atau di ingatanmu (misal \"yang minggu lalu\", nama creator/brand yang pernah dibahas). Isi kata kunci dan/atau rentang tanggal. Pimpinan boleh mencari obrolan staf lain lewat nama.",
  input_schema: { type: "object", properties: { kata: { type: "string", description: "kata kunci, misal nama creator/brand" }, dari: { type: "string", description: "YYYY-MM-DD" }, sampai: { type: "string", description: "YYYY-MM-DD" }, nama: { type: "string", description: "khusus pimpinan: nama staf" } } },
};
async function panggilRangkum(perintah: string) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    // merangkum tidak perlu "berpikir": dimatikan supaya token tidak habis sebelum menulis
    body: JSON.stringify({ model: MODEL_INGATAN, max_tokens: 32000, thinking: { type: "disabled" }, messages: [{ role: "user", content: perintah }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("rangkum " + r.status + ": " + String(j?.error?.message || "").slice(0, 200));
  const teks = (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
  if (!teks || j.stop_reason === "max_tokens") throw new Error("rangkum kosong/terpotong (" + j.stop_reason + ")");
  return { teks, masuk: (j.usage?.input_tokens || 0) + (j.usage?.cache_read_input_tokens || 0) + (j.usage?.cache_creation_input_tokens || 0), keluar: j.usage?.output_tokens || 0 };
}
// Rangkum obrolan baru seseorang ke ingatannya (dipanggil penjadwal malam). Per batch ~80 ribu huruf; berhenti kalau waktu hampir habis.
async function rangkumStaff(staffId: string, nama: string, batasWaktu: number) {
  const hasil = { nama, batch: 0, pesan: 0, masuk: 0, keluar: 0 };
  while (Date.now() < batasWaktu) {
    const { data: ing } = await db.from("aura_ingatan").select("isi, sampai_id").eq("staff_id", staffId).maybeSingle();
    const dariId = Number(ing?.sampai_id || 0);
    const { data: baris } = await db.from("kantor_chat").select("id, peran, isi, created_at, lampiran->nama").eq("staff_id", staffId).eq("agent", AGENT)
      .gt("id", dariId).order("id").limit(300);
    if (!baris?.length) break;
    let teks = "", akhirId = dariId, n = 0;
    for (const r of baris as any[]) {
      const isi = String(r.isi || "").slice(0, 3000) + (r.nama ? ` [melampirkan file "${r.nama}"]` : "");
      const baru = `[${new Date(r.created_at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })}] ${r.peran === "user" ? nama : "Aura"}: ${isi}\n`;
      if (teks && teks.length + baru.length > 80000) break;
      teks += baru; akhirId = r.id; n++;
    }
    const perintah = `Kamu menyusun INGATAN JANGKA PANJANG Aura (asisten internal Girlhood Den) tentang ${nama}. Ingatan ini dibaca Aura setiap kali ${nama} bicara, jadi harus membuat Aura "hafal" semua yang penting.\n\n`
      + `INGATAN LAMA:\n${ing?.isi || "(belum ada)"}\n\nOBROLAN BARU:\n${teks}\n`
      + `TUGAS: tulis ulang INGATAN versi baru = ingatan lama + hal penting dari obrolan baru. Simpan: pekerjaan/proyek yang sedang dia pegang dan statusnya; creator, brand, angka (GMV, komisi, jumlah), tanggal; masalah dan solusi yang dipilih; keputusan; janji dan tindak lanjut (dengan tanggal); permintaan dan arahan pimpinan; cara dia suka dibantu; data yang dia bagikan. `
      + `JANGAN simpan aturan atau keterbatasan Aura/sistem (jam layanan, kuota, apa yang Aura bisa/tidak bisa): itu sudah diatur di tempat lain dan bisa berubah. Kalau fakta baru bertentangan dengan ingatan lama, pakai yang baru. `
      + `Tulis dengan nama dan angka persis seperti di obrolan, jangan mengarang. Hal yang sudah selesai cukup satu baris singkat; buang basa-basi. Kelompokkan per topik dengan judul pendek, poin singkat, tanggal di depan poin. Bahasa Indonesia. Maksimal 8.000 huruf: kalau kepanjangan, ringkas hal lama yang sudah selesai dulu. Balas HANYA isi ingatannya.`;
    let { teks: isiBaru, masuk, keluar } = await panggilRangkum(perintah);
    // Ingatan terus bertambah: kalau sudah terlalu panjang, padatkan sekali (bukan dipotong, supaya hal terbaru tidak hilang)
    if (isiBaru.length > INGATAN_PADATKAN) {
      const p2 = await panggilRangkum(`Padatkan INGATAN berikut menjadi maksimal 8.000 huruf. Pertahankan semua nama, angka, tanggal, janji dan tindak lanjut yang masih berjalan; ringkas jadi satu baris hal-hal lama yang sudah selesai. Format sama. Balas HANYA isinya.\n\n${isiBaru}`);
      isiBaru = p2.teks; masuk += p2.masuk; keluar += p2.keluar;
    }
    const { error } = await db.from("aura_ingatan").upsert({ staff_id: staffId, isi: isiBaru.slice(0, INGATAN_HURUF), sampai_id: akhirId, diperbarui_at: new Date().toISOString() });
    if (error) throw new Error("simpan ingatan: " + error.message);
    await db.from("aura_ingatan_log").insert({ staff_id: staffId, jumlah_pesan: n, token_masuk: masuk, token_keluar: keluar, model: MODEL_INGATAN });
    hasil.batch++; hasil.pesan += n; hasil.masuk += masuk; hasil.keluar += keluar;
  }
  return hasil;
}

// ---------- Asisten proaktif (briefing pagi + pengingat siang), hanya untuk staff di app_config.aura_briefing ----------
async function pakaiBriefing(staffId: string) {
  const { data } = await db.from("app_config").select("value").eq("key", "aura_briefing").maybeSingle();
  try { return (JSON.parse(String(data?.value || "[]")) as string[]).includes(staffId); } catch { return false; }
}
// ---------- Kontak creator (WA/email): hanya staff di app_config.aura_akses_kontak (izin skp 1 Des 2026) ----------
async function bolehKontak(staffId: string) {
  const { data } = await db.from("app_config").select("value").eq("key", "aura_akses_kontak").maybeSingle();
  try { return (JSON.parse(String(data?.value || "[]")) as string[]).includes(staffId); } catch { return false; }
}
async function kontakCreator(p: any): Promise<string> {
  const un = String(p?.username || "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9._]{2,40}$/.test(un)) return "GALAT: username tidak valid";
  const { data: c } = await db.from("kantor_creator_v").select("member_id, nama").eq("username", un).limit(1).maybeSingle();
  const { data: m } = c ? await db.from("members").select("no_hp").eq("id", c.member_id).maybeSingle() : { data: null };
  const { data: f } = await db.from("fastmoss_kontak").select("email, kontak_lain").ilike("username", un.replace(/_/g, "\\_")).limit(1).maybeSingle();
  if (!m?.no_hp && !f) return `TIDAK ADA kontak untuk @${un} (belum daftar di website dan tidak ada di kontak FastMoss). Sarankan DM TikTok.`;
  return JSON.stringify({ username: un, nama: c?.nama || null, wa_dari_website: m?.no_hp || null, email_fastmoss: f?.email || null, kontak_lain_fastmoss: f?.kontak_lain || null });
}
const ALAT_KONTAK = {
  name: "kontak_creator",
  description: "Ambil nomor WA (dari data pendaftaran website) dan email/kontak lain (dari FastMoss) satu creator lewat @username TikTok.",
  input_schema: { type: "object", properties: { username: { type: "string", description: "tanpa @" } }, required: ["username"] },
};

const rentangHari = (tgl: string) => [new Date(tgl + "T00:00:00+07:00").toISOString(), new Date(new Date(tgl + "T00:00:00+07:00").getTime() + 864e5).toISOString()];
// creator incaran milik orang ini yang perlu digerakkan: belum dihubungi >1 hari, atau sudah dihubungi tapi diam >3 hari
async function incaranMendesak(staffId: string) {
  const { data } = await db.from("riset_incaran").select("nama, handle, status, catatan, diubah_at").eq("oleh", staffId).in("status", ["baru", "dihubungi"]);
  const umur = (t: string) => (Date.now() - new Date(t).getTime()) / 864e5;
  return (data || []).filter((x) => (x.status === "baru" && umur(x.diubah_at) > 1) || (x.status === "dihubungi" && umur(x.diubah_at) > 3))
    .map((x) => ({ handle: x.handle || x.nama, status: x.status, hari: Math.floor(umur(x.diubah_at)), catatan: x.catatan || undefined }));
}
async function bahanBriefing(staffId: string) {
  const hariIni = hariIniWib();
  // hari kerja terakhir = hari terakhir sebelum hari ini yang ada obrolan dengan Aura
  const { data: akhir } = await db.from("kantor_chat").select("created_at").eq("staff_id", staffId).eq("agent", AGENT).eq("peran", "user")
    .lt("created_at", awalHariIso()).order("id", { ascending: false }).limit(1).maybeSingle();
  const tglLalu = akhir ? new Date(new Date(akhir.created_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10) : null;
  let obrolan: string[] = [], tugasLalu: any[] = [];
  if (tglLalu) {
    const [a, b] = rentangHari(tglLalu);
    const { data } = await db.from("kantor_chat").select("isi").eq("staff_id", staffId).eq("agent", AGENT).eq("peran", "user").gte("created_at", a).lt("created_at", b).order("id").limit(25);
    obrolan = (data || []).map((x) => String(x.isi || "").slice(0, 400));
    tugasLalu = (await db.from("aura_tugas").select("urut, judul, status, hasil, kendala, opsi, dilapor_at").eq("staff_id", staffId).eq("tanggal", tglLalu).order("urut")).data || [];
  }
  const { data: lap } = await db.from("aura_laporan").select("tanggal, kegiatan, hasil, kendala, rencana").eq("staff_id", staffId).lt("tanggal", hariIni).order("tanggal", { ascending: false }).limit(1).maybeSingle();
  return { laporan_harian_terakhir: lap || null, hari_kerja_terakhir: tglLalu, yang_dia_ceritakan_ke_aura: obrolan, tugas_hari_itu: tugasLalu, tugas_hari_ini: await tugasHari(staffId), incaran_perlu_digerakkan: await incaranMendesak(staffId), hari_ini: hariIni };
}
// pengingat tanpa AI: muncul sekali di slot 11.00 dan 14.00, hanya kalau memang ada yang mendesak
// slot "16": pengingat laporan harian (16.30–16.59, semua staf kecuali pimpinan), hanya kalau laporan hari ini belum tersimpan
const SLOT_PENGINGAT = [11, 14];
async function pengingat(staff: { id: string; nama: string }, briefing: boolean) {
  const w = sekarangWib();
  if (["Sat", "Sun"].includes(w.hari)) return null;
  const slotLaporan = w.jam === 16 && w.menit >= 30;
  if (!slotLaporan && !(briefing && SLOT_PENGINGAT.includes(w.jam))) return null;
  const slot = String(w.jam);
  const { data: ada } = await db.from("aura_pengingat").select("slot").eq("staff_id", staff.id).eq("tanggal", w.tanggal).eq("slot", slot).maybeSingle();
  if (ada) return null;
  if (slotLaporan) {
    const { data: lap } = await db.from("aura_laporan").select("tanggal").eq("staff_id", staff.id).eq("tanggal", w.tanggal).maybeSingle();
    const teksLap = lap ? null : `Sudah jam 16.30, ${staff.nama}. Waktunya laporan harian: ceritakan kegiatanmu hari ini (siapa yang dihubungi, hasilnya, kendala, rencana besok). Nanti aku rangkum dan simpan sebagai laporan resmi.`;
    const { error } = await db.from("aura_pengingat").insert({ staff_id: staff.id, tanggal: w.tanggal, slot, teks: teksLap });
    if (error || !teksLap) return null;
    await db.from("kantor_chat").insert({ staff_id: staff.id, agent: AGENT, peran: "assistant", isi: teksLap });
    return teksLap;
  }
  const belum = (await tugasHari(staff.id)).filter((x: any) => !x.dilapor_at);
  const inc = await incaranMendesak(staff.id);
  const baris: string[] = [];
  if (belum.length) baris.push(`Tugas yang belum selesai: ${belum.slice(0, 3).map((x: any) => `${x.urut}. ${x.judul}`).join("; ")}${belum.length > 3 ? ` (+${belum.length - 3} lagi)` : ""}.`);
  if (inc.length) baris.push(`Creator incaran yang perlu digerakkan: ${inc.slice(0, 5).map((x) => `${x.handle} (${x.status === "baru" ? "belum dihubungi" : "belum dibalas"} ${x.hari} hari)`).join(", ")}${inc.length > 5 ? ` (+${inc.length - 5} lagi)` : ""}.`);
  const teks = baris.length ? `Pengingat jam ${slot}.00, ${staff.nama}: ${baris.join(" ")} Mau dibahas sekarang?` : null;
  const { error } = await db.from("aura_pengingat").insert({ staff_id: staff.id, tanggal: w.tanggal, slot, teks });
  if (error || !teks) return null; // error = slot ini sudah diambil permintaan lain
  await db.from("kantor_chat").insert({ staff_id: staff.id, agent: AGENT, peran: "assistant", isi: teks });
  return teks;
}

// ---------- Lampiran chat: gambar, PDF, atau teks (Excel/Word/CSV sudah diubah jadi teks di browser) ----------
const TIPE_LAMPIRAN: Record<string, { jenis: string; ext: string }> = {
  "image/jpeg": { jenis: "gambar", ext: "jpg" }, "image/png": { jenis: "gambar", ext: "png" }, "image/webp": { jenis: "gambar", ext: "webp" },
  "image/gif": { jenis: "gambar", ext: "gif" }, "application/pdf": { jenis: "pdf", ext: "pdf" }, "text/plain": { jenis: "teks", ext: "txt" },
};
const MAKS_BASE64 = 13_000_000; // ±9,5 MB file asli
const MAKS_TEKS = 150_000;
type Lampiran = { nama: string; jenis: string; tipe: string; path: string };

// kolom kantor_chat.lampiran wajib terisi (default []); file sungguhan disimpan sebagai objek {nama, jenis, tipe, path}
const adaFile = (l: any) => !!l && typeof l === "object" && !Array.isArray(l) && typeof l.path === "string";

async function simpanLampiran(staffId: string, l: any): Promise<Lampiran | null> {
  if (!l) return null;
  const tipe = String(l.tipe || "");
  const t = TIPE_LAMPIRAN[tipe];
  if (!t) throw new Error("LAMPIRAN_TIPE");
  const data = String(l.data || "");
  if (!data) throw new Error("LAMPIRAN_KOSONG");
  let isi: Uint8Array;
  if (t.jenis === "teks") isi = new TextEncoder().encode(data.slice(0, MAKS_TEKS));
  else {
    if (data.length > MAKS_BASE64) throw new Error("LAMPIRAN_BESAR");
    isi = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  }
  const path = `${staffId}/${crypto.randomUUID()}.${t.ext}`;
  const { error } = await db.storage.from("aura-lampiran").upload(path, isi, { contentType: tipe });
  if (error) throw new Error("simpan lampiran gagal: " + error.message);
  return { nama: String(l.nama || "lampiran").slice(0, 120), jenis: t.jenis, tipe, path };
}

// Lampiran jadi blok pesan untuk Claude (diberi cache supaya pertanyaan lanjutan tentang file yang sama lebih hemat)
async function blokLampiran(l: Lampiran) {
  const { data, error } = await db.storage.from("aura-lampiran").download(l.path);
  if (error || !data) throw new Error("lampiran hilang");
  if (l.jenis === "teks") return { type: "text", text: `ISI FILE "${l.nama}":\n${await data.text()}`, cache_control: { type: "ephemeral" } };
  const buf = new Uint8Array(await data.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const sumber = { type: "base64", media_type: l.tipe, data: btoa(bin) };
  return l.jenis === "pdf" ? { type: "document", source: sumber, title: l.nama, cache_control: { type: "ephemeral" } } : { type: "image", source: sumber, cache_control: { type: "ephemeral" } };
}

// ---------- Link Google Sheets / Docs di pesan: dibaca langsung (ekspor publik) lalu disimpan sebagai lampiran teks ----------
// Hanya bisa kalau link-nya dibagikan "Siapa saja yang memiliki link". Kalau privat, Aura diberi tahu supaya menjelaskan caranya.
async function bacaLinkGoogle(pesan: string): Promise<{ nama: string; teks: string } | { galat: string } | null> {
  const sheet = pesan.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  const doc = pesan.match(/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]{20,})/);
  if (!sheet && !doc) return null;
  const url = sheet ? `https://docs.google.com/spreadsheets/d/${sheet[1]}/export?format=xlsx` : `https://docs.google.com/document/d/${doc![1]}/export?format=txt`;
  try {
    const r = await fetch(url, { redirect: "follow" });
    const jenis = r.headers.get("content-type") || "";
    if (!r.ok || r.url.includes("accounts.google.com") || jenis.includes("text/html")) { await r.body?.cancel(); return { galat: "PRIVAT" }; }
    if (doc) return { nama: "Google Doc.txt", teks: (await r.text()).slice(0, MAKS_TEKS) };
    const XLSX = await import("npm:xlsx@0.18.5");
    const wb = XLSX.read(new Uint8Array(await r.arrayBuffer()), { type: "array" });
    const teks = wb.SheetNames.map((n: string) => "### Sheet: " + n + "\n" + XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })).join("\n\n");
    return { nama: "Google Sheet.txt", teks: teks.slice(0, MAKS_TEKS) };
  } catch (e) {
    console.error("link google", String(e).slice(0, 200));
    return { galat: "GAGAL" };
  }
}

type Ekstra = { alat: any[]; jalankan: (nama: string, input: any) => Promise<string> };

// ---------- Riset pasar (Kalodata) lewat chat: memanggil function `riset` dengan login orang itu sendiri,
// jadi akses, batas kredit harian, cache, dan catatan pemakaian sama persis dengan tab Riset Pasar ----------
const KAT_KALO: Record<string, string> = { skincare: "848776", makeup: "848648", parfum: "856208" };
const PERIODE: Record<string, string> = { "7": "last7Day", "30": "last30Day", "90": "last90Day" };
const ALAT_RISET = [
  { name: "riset_cari_creator", description: "Cari creator INDEPENDEN di seluruh TikTok Shop Indonesia (data Kalodata, bukan hanya jaringan Girlhood Den). Hasil 20 creator per halaman. Tidak ada filter persen pertumbuhan: urutkan 'pertumbuhan' lalu saring sendiri. Memakai kredit (±Rp180 per pencarian baru).",
    input_schema: { type: "object", properties: {
      kategori: { type: "string", enum: ["skincare", "makeup", "parfum", "semua"] },
      follower_min: { type: "integer" }, follower_max: { type: "integer" },
      gmv_min: { type: "integer", description: "GMV minimal dalam rupiah pada periode itu" }, gmv_max: { type: "integer" },
      urut: { type: "string", enum: ["gmv", "pertumbuhan", "gmv_live", "gmv_video"] },
      periode: { type: "string", enum: ["7", "30", "90"], description: "hari terakhir, bawaan 30" },
      halaman: { type: "integer", description: "1-5" },
    }, required: ["kategori"] } },
  { name: "riset_cek_username", description: "Cek GMV satu creator lewat @username TikTok (data Kalodata, termasuk creator yang sudah ikut MCN lain). Hasil: GMV, follower, porsi live/video, dan creator_id untuk riset_detail_creator. Pakai ini kalau ditanya data creator tertentu. Status MCN TIDAK ada di Kalodata: arahkan cek di Dashboard TAP.",
    input_schema: { type: "object", properties: { username: { type: "string", description: "tanpa @" }, periode: { type: "string", enum: ["7", "30", "90"], description: "hari terakhir, bawaan 30" } }, required: ["username"] } },
  { name: "riset_detail_creator", description: "Detail satu creator (pakai creator_id dari riset_cari_creator): GMV 30 hari, porsi live/video, GPM live & video, jumlah live/video, jumlah toko & produk, follower baru, bio, kontak bila ada. Memakai kredit; panggil maksimal 5 creator per pertanyaan kecuali diminta.",
    input_schema: { type: "object", properties: { creator_id: { type: "string" } }, required: ["creator_id"] } },
  { name: "riset_cari_brand", description: "Toko/brand teratas di TikTok Shop Indonesia (Kalodata). Urut 'affiliate' = GMV dari creator affiliate (calon brand TAP terbaik untuk tim BD).",
    input_schema: { type: "object", properties: { kategori: { type: "string", enum: ["skincare", "makeup", "parfum", "semua"] }, urut: { type: "string", enum: ["affiliate", "gmv", "pertumbuhan"] }, periode: { type: "string", enum: ["7", "30", "90"] } }, required: ["kategori"] } },
  { name: "riset_video_laris", description: "Video paling laku di TikTok Shop Indonesia (Kalodata), termasuk penanda video iklan dan ROAS.",
    input_schema: { type: "object", properties: { kategori: { type: "string", enum: ["skincare", "makeup", "parfum", "semua"] }, urut: { type: "string", enum: ["gmv", "penonton", "pertumbuhan"] }, periode: { type: "string", enum: ["7", "30", "90"] } }, required: ["kategori"] } },
];
const PESAN_RISET: Record<string, string> = {
  USERNAME_SALAH: "Username tidak valid. Minta @username TikTok yang benar.",
  TANPA_AKSES: "Orang ini belum punya akses Riset Pasar. Katakan dia perlu minta pimpinan mencentang namanya di Riset Pasar > Pengaturan.",
  BATAS_HARIAN: "Jatah kredit riset harian orang ini habis. Sarankan lanjut besok atau pakai hasil yang sudah ada.",
  SALDO_HABIS: "Saldo kredit Kalodata habis. Minta dia mengabari pimpinan untuk top up.",
};
async function jalankanRiset(jwt: string, nama: string, i: any): Promise<string> {
  const kat = KAT_KALO[i?.kategori] ? [KAT_KALO[i.kategori]] : [];
  const periode = PERIODE[String(i?.periode || "30")] || "last30Day";
  const rng = (a: any, b: any) => (a || b ? `${Number(a) || 0}-${Number(b) || ""}` : "");
  const body: any =
    nama === "riset_cari_creator" ? { aksi: "creator-cari", kategori: kat, follower: rng(i.follower_min, i.follower_max), gmv: rng(i.gmv_min, i.gmv_max), rentang: periode, halaman: i.halaman || 1,
      urut: ({ gmv: "revenue", pertumbuhan: "revenue_growth_rate", gmv_live: "live_revenue", gmv_video: "video_revenue" } as any)[i.urut] || "revenue" }
    : nama === "riset_cek_username" ? { aksi: "creator-username", username: String(i?.username || ""), rentang: periode }
    : nama === "riset_detail_creator" ? { aksi: "creator-detail", id: String(i?.creator_id || "") }
    : nama === "riset_cari_brand" ? { aksi: "toko-cari", kategori: kat, rentang: periode, urut: ({ affiliate: "affiliate_revenue", gmv: "revenue", pertumbuhan: "revenue_growth_rate" } as any)[i.urut] || "affiliate_revenue" }
    : { aksi: "video-cari", kategori: kat, rentang: periode, urut: ({ gmv: "revenue", penonton: "views", pertumbuhan: "revenue_growth_rate" } as any)[i.urut] || "revenue" };
  const r = await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/riset", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + jwt }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return "GALAT: " + (PESAN_RISET[j.galat] || "Kalodata sedang bermasalah, coba lagi nanti.");
  const d = j.data;
  const jt = (v: any) => Math.round(Number(v || 0) / 1e5) / 10; // rupiah -> juta (1 desimal)
  let ringkas: any;
  if (Array.isArray(d)) {
    ringkas = d.map((x: any) => ["creator-cari", "creator-username"].includes(body.aksi)
      ? { creator_id: x.creator_id, handle: x.creator_handle, nama: x.creator_nickname, follower: Number(x.creator_followers), gmv_jt: jt(x.revenue), tumbuh_persen: x.revenue_growth_rate, live_persen: x.revenue ? Math.round(x.live_revenue / x.revenue * 100) : null, video_persen: x.revenue ? Math.round(x.video_revenue / x.revenue * 100) : null }
      : body.aksi === "toko-cari"
      ? { toko: x.shop_name, gmv_jt: jt(x.revenue), affiliate_jt: jt(x.affiliate_revenue), affiliate_persen: x.revenue ? Math.round(x.affiliate_revenue / x.revenue * 100) : null, tumbuh_persen: x.revenue_growth_rate, terjual: x.sales_volumn }
      : { judul: String(x.video_title || "").slice(0, 80), creator: x.belonged_creator_handle, gmv_jt: jt(x.revenue), penonton: x.views, iklan: x.ad == 1, roas: x.ads_roas, link: `https://www.tiktok.com/@${String(x.belonged_creator_handle || "").replace("@", "")}/video/${x.video_id}` });
  } else if (d) {
    ringkas = { handle: d.creator_handle, nama: d.creator_nickname, gmv_jt: jt(d.revenue), live_persen: d.revenue ? Math.round(d.live_revenue / d.revenue * 100) : null, video_persen: d.revenue ? Math.round(d.video_revenue / d.revenue * 100) : null,
      gpm_live: Math.round(Number(d.live_gpm || 0)), gpm_video: Math.round(Number(d.video_gpm || 0)), jumlah_live: d.live_number, jumlah_video: d.video_number, jumlah_toko: d.shop_number, jumlah_produk: d.product_number,
      follower: Number(d.creator_followers), follower_baru: d.new_followers, harga_rata: Math.round(Number(d.unit_price || 0)), bio: String(d.creator_bio || "").slice(0, 200),
      kontak: Object.fromEntries([["tiktok", d.creator_contact_tiktok], ["email", d.creator_contact_email], ["whatsapp", d.creator_contact_whatsapp], ["instagram", d.creator_contact_ins]].filter((k) => k[1])) };
  }
  return JSON.stringify({ sumber: j.dari_cache ? "simpanan (gratis)" : "data baru Kalodata", diambil: j.diambil_at, periode, hasil: ringkas }).slice(0, 12000);
}

// Tandai blok terakhir pesan untuk di-cache: putaran alat berikutnya (dan pesan berikutnya dalam 5 menit)
// tidak membayar penuh lagi untuk riwayat yang sama. Salinan, supaya pesan aslinya tidak berubah.
function denganCache(pesan: any[]): any[] {
  if (!pesan.length) return pesan;
  const akhir = pesan[pesan.length - 1];
  const isi = typeof akhir.content === "string" ? [{ type: "text", text: akhir.content }] : [...akhir.content];
  const i = isi.length - 1;
  if (i < 0) return pesan;
  isi[i] = { ...isi[i], cache_control: { type: "ephemeral" } };
  return [...pesan.slice(0, -1), { ...akhir, content: isi }];
}

// API menolak lebih dari 4 titik cache. Sistem memakai 1-2 (skema, ingatan); di pesan disisakan yang paling akhir.
function batasiCache(pesan: any[], jatah: number): any[] {
  let sisa = jatah;
  return [...pesan].reverse().map((m) => {
    if (typeof m.content === "string") return m;
    const isi = [...m.content].reverse().map((b: any) => {
      if (!b?.cache_control) return b;
      if (sisa > 0) { sisa--; return b; }
      const { cache_control: _, ...tanpa } = b;
      return tanpa;
    }).reverse();
    return { ...m, content: isi };
  }).reverse();
}

async function tanya(pesanBaru: string | any[], riwayat: any[], dinamis: string, maks = 1500, ekstra?: Ekstra, ingatan = "", model = MODEL): Promise<{ teks: string; masuk: number; keluar: number; baca?: number; tulis?: number }> {
  const sistem = [
    { type: "text", text: PERSONA },
    { type: "text", text: "BIBLE GIRLHOOD DEN (dari skp)\n\n" + (await bible()) },
    // cache 1 jam: jeda antar-pertanyaan tim sering > 5 menit, cache 5 menit hampir selalu kedaluwarsa
    { type: "text", text: SKEMA, cache_control: { type: "ephemeral", ttl: "1h" } },
    // ingatan orang ini tetap sepanjang hari: di-cache sendiri sebelum bagian yang berubah tiap pesan
    ...(ingatan ? [{ type: "text", text: ingatan, cache_control: { type: "ephemeral", ttl: "1h" } }] : []),
    { type: "text", text: dinamis },
  ];
  const pesan: any[] = [...riwayat, { role: "user", content: pesanBaru }];
  let masuk = 0, keluar = 0, diringkas = false;
  const biaya = { baca: 0, tulis: 0 }; // token dari cache (murah) vs token yang ditulis ke cache
  for (let i = 0; i < MAKS_PUTARAN; i++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: maks, system: sistem, tools: [ALAT_DATA, ...(ekstra?.alat || [])], ...(i === MAKS_PUTARAN - 1 ? { tool_choice: { type: "none" } } : {}), messages: batasiCache(denganCache(pesan), 4 - sistem.filter((x: any) => x.cache_control).length) }),
    });
    const j = await r.json();
    // Pengaman: kalau model hemat menolak permintaan (bukan soal saldo), ulangi sekali dengan model utama supaya tim tidak macet.
    if (!r.ok && model !== MODEL && !/credit|balance|billing/i.test(String(j?.error?.message || ""))) {
      console.error("aura model hemat gagal, pindah ke model utama", r.status, String(j?.error?.message || "").slice(0, 200));
      model = MODEL; i--; continue;
    }
    if (!r.ok) throw new Error("Claude API " + r.status + ": " + String(j?.error?.message || "").slice(0, 200));
    masuk += (j.usage?.input_tokens || 0) + (j.usage?.cache_read_input_tokens || 0) + (j.usage?.cache_creation_input_tokens || 0);
    keluar += j.usage?.output_tokens || 0;
    biaya.baca += j.usage?.cache_read_input_tokens || 0;
    biaya.tulis += j.usage?.cache_creation_input_tokens || 0;
    // Kepanjangan sampai terpotong: pakai teks yang sudah ada, atau minta ulang ringkas sekali.
    if (j.stop_reason === "max_tokens") {
      const sebagian = (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
      if (sebagian && !(j.content || []).some((b: any) => b.type === "tool_use")) return { teks: sebagian.replace(/[^.!?]*$/, "").trim() || sebagian, masuk, keluar, ...biaya };
      if (!diringkas) {
        diringkas = true;
        pesan.push({ role: "assistant", content: sebagian ? [{ type: "text", text: sebagian }] : [{ type: "text", text: "(terpotong)" }] });
        pesan.push({ role: "user", content: "Jawabanmu terpotong. Jawab ulang lebih ringkas, pakai data yang sudah ada." });
        continue;
      }
    }
    pesan.push({ role: "assistant", content: j.content });
    const panggilan = (j.content || []).filter((b: any) => b.type === "tool_use");
    if (j.stop_reason !== "tool_use" || !panggilan.length) {
      const teks = (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
      if (!teks) throw new Error("jawaban kosong (" + j.stop_reason + ")");
      return { teks, masuk, keluar, ...biaya };
    }
    const hasil = [];
    for (const p of panggilan) hasil.push({ type: "tool_result", tool_use_id: p.id, content: p.name === "query_data" ? await ambilData(p.input?.sql) : ekstra?.alat.some((a) => a.name === p.name) ? await ekstra.jalankan(p.name, p.input) : "alat tidak dikenal" });
    pesan.push({ role: "user", content: hasil });
  }
  return { teks: "Pertanyaannya butuh terlalu banyak langkah. Coba dipersempit, misalnya sebut brand dan periodenya.", masuk, keluar, ...biaya };
}

Deno.serve(async (req) => {
  const o = req.headers.get("origin") || "";
  const h = { ...cors(o), "content-type": "application/json" };
  const balas = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: h });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(o) });

  // Penjadwal malam (kunci kantor_olah): rangkum obrolan semua staf aktif ke ingatan jangka panjang
  const kunci = req.headers.get("x-kantor-kunci");
  if (kunci) {
    const { data: ok } = await db.rpc("kantor_cek_kunci_olah", { p_kunci: kunci });
    if (ok !== true) return balas({ galat: "KUNCI" }, 403);
    const b = await req.json().catch(() => ({}));
    if (b.aksi !== "rangkum") return balas({ galat: "AKSI" }, 400);
    let q = db.from("internal_staff").select("id, nama").eq("is_active", true);
    if (b.staff_id) q = q.eq("id", String(b.staff_id));
    const { data: semua } = await q;
    const batas = Date.now() + 60_000; // batch baru hanya dimulai kalau masih ada waktu (tiap batch ~50 detik)
    const hasil = [];
    for (const s of semua || []) {
      try { hasil.push(await rangkumStaff(s.id, s.nama, batas)); } catch (e) { console.error("rangkum", s.nama, e); hasil.push({ nama: s.nama, galat: String((e as Error)?.message || e).slice(0, 200) }); }
    }
    return balas({ hasil });
  }

  const staff = await staffDari(req);
  if (!staff) return balas({ galat: "BUKAN_INTERNAL" }, 401);
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  let b: any = {};
  try { b = await req.json(); } catch { return balas({ galat: "FORMAT" }, 400); }
  const jam = statusJam(staff.pimpinan);

  try {
    if (b.aksi === "riwayat") {
      const { data } = await db.from("kantor_chat").select("id, peran, isi, created_at, lampiran->nama").eq("staff_id", staff.id).eq("agent", AGENT)
        .order("id", { ascending: false }).limit(30);
      return balas({ pesan: (data || []).reverse(), kuota: await kuota(staff.id), jam, peran: staff.peran, tim: staff.tim, dengarServer: !!GROQ_KEY, asisten: await pakaiBriefing(staff.id), pengingatLaporan: !staff.pimpinan });
    }

    // Aura membuka percakapan: sekali sehari dibuat dari data (disimpan), sesudahnya sapaan singkat tanpa AI.
    if (b.aksi === "sapa") {
      if (jam.tutup) return balas({ teks: `Hai ${staff.nama}. Aku sudah istirahat sejak jam 17.00. Sampai besok pagi ya.`, tutup: true });
      // Jam setoran (16.00–17.00): Aura langsung minta laporan tugas yang belum disetor
      const tg = await tugasHari(staff.id);
      const belum = tg.filter((x: any) => !x.dilapor_at);
      if (sekarangWib().jam >= 16 && belum.length) {
        const t = belum[0];
        const teks = `Hai ${staff.nama}, waktunya setor. Masih ada ${belum.length} dari ${tg.length} tugas hari ini yang belum kamu laporkan. Kita mulai dari tugas nomor ${t.urut}: ${t.judul}. Gimana hasilnya, ada kendala apa, dan kalau belum beres, apa opsi solusimu?`;
        await db.from("kantor_chat").insert({ staff_id: staff.id, agent: AGENT, peran: "assistant", isi: teks });
        return balas({ teks, baru: true });
      }
      const { count: sudah } = await db.from("kantor_chat").select("id", { count: "exact", head: true })
        .eq("staff_id", staff.id).eq("agent", AGENT).gte("created_at", awalHariIso());
      if ((sudah || 0) > 0) return balas({ teks: `Hai lagi, ${staff.nama}. Mau lanjut bahas apa?`, baru: false });
      const w = sekarangWib();
      if (await pakaiBriefing(staff.id)) {
        const bahan = await bahanBriefing(staff.id);
        const dinamisB = `Yang sedang bicara denganmu: ${staff.nama} (${staff.peran}). Sekarang ${w.hari} ${w.tanggal}, jam ${jam.jam} WIB.\n`
          + `BAHAN BRIEFING (dari data, jangan mengarang di luar ini): ${JSON.stringify(bahan).slice(0, 9000)}\n`
          + "TUGAS: kamu asisten pribadinya dan kamu yang MEMBUKA hari ini, tanpa ditanya. Buat briefing pagi singkat seperti asisten yang perhatian: "
          + "1) sapa sesuai waktu; 2) ringkas apa yang dia kerjakan di hari kerja terakhir (utamakan laporan_harian_terakhir, lalu yang dia ceritakan dan tugasnya), termasuk yang belum beres dan rencana/tindak lanjut yang dia sendiri sebut (misal follow up creator setelah 2 hari: hitung apakah jatuhnya hari ini); "
          + "3) apa yang perlu dilakukan hari ini: tugas hari ini dan creator incaran yang perlu digerakkan (sebut @handle-nya); kalau tidak ada tugas resmi, usulkan 1-2 prioritas yang masuk akal dari kelanjutan kemarin; "
          + "4) tutup dengan SATU pertanyaan: mau mulai dari mana. Maksimal 6 kalimat, natural seperti ngobrol (jawaban bisa dibacakan), tanpa daftar dan simbol. Kalau bahannya kosong, sapa singkat dan tanya rencananya hari ini.";
        const mSapa = modelUntuk(staff.tim);
        const hb = await tanya("(Aura membuka percakapan)", [], dinamisB + GAYA_TIM[staff.tim], MAKS_SAPA, undefined, await ambilIngatan(staff.id), mSapa);
        await db.from("kantor_chat").insert({ staff_id: staff.id, agent: AGENT, peran: "assistant", isi: hb.teks.slice(0, 4000), model: mSapa, input_tokens: hb.masuk, output_tokens: hb.keluar, cache_baca: hb.baca || 0, cache_tulis: hb.tulis || 0 });
        return balas({ teks: hb.teks, baru: true });
      }
      const { data: kemarin } = await db.rpc("kantor_sapa_data");
      const dinamis = `Yang sedang bicara denganmu: ${staff.nama} (${staff.peran}). Sekarang ${w.hari} ${w.tanggal}, jam ${jam.jam} WIB.\n`
        + `Angka kemarin (sudah dihitung): ${JSON.stringify(kemarin)}\n`
        + "TUGAS: kamu yang MEMBUKA percakapan hari ini, jawabanmu akan DIBACAKAN. Sapa dia sesuai waktu (pagi/siang/sore), sampaikan hal paling penting dari angka kemarin dengan bahasa lisan beserta artinya (bukan cuma angka), lalu tutup dengan SATU pertanyaan untuknya (misal rencana atau fokus hari ini). Natural seperti ngobrol, tanpa daftar dan simbol.";
      const mSapa = modelUntuk(staff.tim);
      const hsl = await tanya("(Aura membuka percakapan)", [], dinamis + GAYA_TIM[staff.tim], MAKS_SAPA, undefined, "", mSapa);
      await db.from("kantor_chat").insert({ staff_id: staff.id, agent: AGENT, peran: "assistant", isi: hsl.teks.slice(0, 4000), model: mSapa, input_tokens: hsl.masuk, output_tokens: hsl.keluar, cache_baca: hsl.baca || 0, cache_tulis: hsl.tulis || 0 });
      return balas({ teks: hsl.teks, baru: true });
    }

    // Halaman Tugas: tugas hari ini + KPI; pimpinan melihat semua orang
    if (b.aksi === "tugas") {
      const tgl = String(b.tanggal || hariIniWib()).slice(0, 10);
      const ambil = async (id: string) => (await db.from("aura_tugas").select("id, urut, judul, detail, data, status, hasil, kendala, opsi, dilapor_at").eq("staff_id", id).eq("tanggal", tgl).order("urut")).data || [];
      const kpi = async (id: string) => (await db.rpc("aura_kpi", { p_staff: id })).data;
      const laporan = async (id: string) => (await db.from("aura_laporan").select("kegiatan, hasil, kendala, rencana, diubah_at").eq("staff_id", id).eq("tanggal", tgl).maybeSingle()).data;
      const out: any = { tanggal: tgl, pimpinan: staff.pimpinan, saya: await ambil(staff.id), kpi: await kpi(staff.id), laporan: await laporan(staff.id) };
      if (staff.pimpinan) {
        // tim = yang punya tugas harian + yang menyetor laporan harian di tanggal itu
        const { data: lapTgl } = await db.from("aura_laporan").select("staff_id").eq("tanggal", tgl);
        const adaLap = new Set((lapTgl || []).map((x) => x.staff_id));
        const { data: org } = await db.from("aura_staff").select("staff_id, jalur, aktif_tugas, internal_staff!inner(nama, is_active)");
        out.tim = [];
        for (const o of (org || []) as any[]) {
          if (!o.internal_staff?.is_active || o.staff_id === staff.id || !(o.aktif_tugas || adaLap.has(o.staff_id))) continue;
          out.tim.push({ nama: o.internal_staff.nama, jalur: o.jalur, tugas: await ambil(o.staff_id), kpi: await kpi(o.staff_id), laporan: await laporan(o.staff_id) });
        }
      }
      return balas(out);
    }
    if (b.aksi === "pengingat") {
      if (jam.tutup || staff.pimpinan) return balas({});
      const teks = await pengingat(staff, await pakaiBriefing(staff.id));
      return balas(teks ? { teks } : {});
    }
    if (b.aksi === "galat-lampiran") {
      console.error("lampiran gagal di browser", JSON.stringify({ staff: staff.nama, nama: String(b.nama || "").slice(0, 120), tipe: String(b.tipe || "").slice(0, 80), ukuran: Number(b.ukuran) || 0, galat: String(b.galat || "").slice(0, 200) }));
      return balas({ ok: true });
    }
    if (b.aksi === "setor") {
      const r = await catatSetoran(staff.id, b);
      if (!r.startsWith("TERCATAT")) return balas({ galat: r.startsWith("DITOLAK") ? "BUTUH_OPSI" : "GAGAL", pesan: r }, 400);
      return balas({ ok: true });
    }

    if (b.aksi === "dengar") {
      if (!GROQ_KEY) return balas({ galat: "TANPA_KUNCI" }, 501);
      const audio = String(b.audio || "");
      if (!audio || audio.length > 4_000_000) return balas({ galat: "AUDIO" }, 400);
      const tipe = String(b.tipe || "audio/webm").split(";")[0];
      const ext = tipe.includes("mp4") ? "mp4" : tipe.includes("ogg") ? "ogg" : "webm";
      const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
      const f = new FormData();
      f.append("file", new Blob([bytes], { type: tipe }), "ucapan." + ext);
      f.append("model", "whisper-large-v3-turbo");
      f.append("language", "id");
      f.append("temperature", "0");
      f.append("response_format", "verbose_json");
      f.append("prompt", KOSAKATA);
      const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { authorization: "Bearer " + GROQ_KEY }, body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { console.error("groq", r.status, JSON.stringify(j).slice(0, 200)); return balas({ galat: r.status === 429 ? "PENUH" : "DENGAR" }, 502); }
      // Potongan yang menurut Whisper kemungkinan besar bukan ucapan (no_speech_prob tinggi / keyakinan rendah) tidak dipakai.
      const seg = Array.isArray(j.segments) ? j.segments : null;
      const teks = (seg ? seg.filter((x: any) => !(Number(x.no_speech_prob) > 0.6 || Number(x.avg_logprob) < -1 || Number(x.compression_ratio) > 2.4)).map((x: any) => String(x.text || "").trim()).join(" ") : String(j.text || "")).trim();
      return balas({ teks: sampahSuara(teks) ? "" : teks });
    }

    if (b.aksi === "chat") {
      // Teks panjang yang ditempel (misal isi sheet) tidak dipotong: disimpan utuh sebagai lampiran teks.
      const mentah = String(b.pesan || "").trim();
      if (!b.lampiran && mentah.length > 4000) b.lampiran = { nama: "teks yang ditempel.txt", tipe: "text/plain", data: mentah.slice(0, MAKS_TEKS) };
      const adaLampiran = !!b.lampiran;
      const pesan = (mentah.length > 4000 ? mentah.slice(0, 600) + "\u2026 (teks lengkapnya terlampir)" : mentah) || (adaLampiran ? "Tolong baca file ini lalu sampaikan poin pentingnya." : "");
      if (!pesan) return balas({ galat: "KOSONG" }, 400);
      if (jam.tutup) return balas({ galat: "TUTUP", jam }, 403);
      const kq = await kuota(staff.id);
      if (kq.pakai >= kq.batas) return balas({ galat: "KUOTA", kuota: kq }, 429);
      const { count } = await db.from("kantor_chat").select("id", { count: "exact", head: true }).eq("peran", "user").gte("created_at", awalHariIso());
      if ((count || 0) > BATAS_GLOBAL) return balas({ galat: "PENUH" }, 429);

      // Riwayat: SEMUA obrolan hari ini (minimal 12 pesan terakhir walau dari kemarin), dibatasi panjang totalnya.
      // Yang lebih lama ada di ingatan jangka panjang (dirangkum tiap malam) dan bisa dicari lewat alat cari_obrolan.
      const { data: lalu } = await db.from("kantor_chat").select("peran, isi, lampiran, created_at").eq("staff_id", staff.id).eq("agent", AGENT)
        .gte("created_at", new Date(Date.now() - 3 * 86400 * 1000).toISOString()).order("id", { ascending: false }).limit(RIWAYAT_MAKS);
      const awalHari = awalHariIso();
      let huruf = 0;
      const dipilih = [];
      for (const [k, r] of (lalu || []).entries()) {
        if (k >= RIWAYAT_MIN && new Date(r.created_at).toISOString() < awalHari) break;
        huruf += String(r.isi || "").length;
        if (k >= RIWAYAT_MIN && huruf > RIWAYAT_HURUF) break;
        dipilih.push(r);
      }
      // riwayat harus selang-seling user/assistant dan diawali user.
      // File terakhir yang dilampirkan ikut dikirim lagi supaya pertanyaan lanjutan tentang file itu tetap nyambung
      // (kecuali pesan ini membawa file baru); file yang lebih lama cukup disebut namanya.
      const baris = dipilih.reverse();
      const iLampiran = adaLampiran ? -1 : baris.map((r) => adaFile(r.lampiran) && r.peran === "user").lastIndexOf(true);
      const riwayat: { role: string; content: any[] }[] = [];
      for (let k = 0; k < baris.length; k++) {
        const r = baris[k];
        const role = r.peran === "assistant" ? "assistant" : "user";
        const blok: any[] = [];
        if (adaFile(r.lampiran) && role === "user") {
          if (k === iLampiran) { try { blok.push(await blokLampiran(r.lampiran)); } catch { blok.push({ type: "text", text: `[file "${r.lampiran.nama}" sudah tidak tersedia]` }); } }
          else blok.push({ type: "text", text: `[melampirkan file "${r.lampiran.nama}"]` });
        }
        if (String(r.isi || "").trim()) blok.push({ type: "text", text: r.isi });
        if (!blok.length) continue;
        if (!riwayat.length && role !== "user") riwayat.push({ role: "user", content: [{ type: "text", text: "(Aura membuka percakapan)" }] });
        if (riwayat.length && riwayat[riwayat.length - 1].role === role) riwayat[riwayat.length - 1].content.push(...blok);
        else riwayat.push({ role, content: blok });
      }
      if (riwayat.length && riwayat[riwayat.length - 1].role === "user") riwayat.pop();

      let catatanLink = "";
      if (!b.lampiran) {
        const g = await bacaLinkGoogle(pesan);
        if (g && "teks" in g) b.lampiran = { nama: g.nama, tipe: "text/plain", data: g.teks };
        else if (g && g.galat === "PRIVAT") catatanLink = "\nLINK GOOGLE DI PESANNYA TIDAK BISA DIBUKA karena masih privat. Jangan menebak isinya. Jelaskan singkat dua cara: (1) di Google Sheets/Docs klik Bagikan > Akses umum > \"Siapa saja yang memiliki link\" (Pelihat), lalu kirim link-nya lagi; atau (2) File > Download > Microsoft Excel/Word lalu lampirkan lewat tombol klip.";
        else if (g) catatanLink = "\nLINK GOOGLE DI PESANNYA GAGAL DIBUKA (gangguan sementara). Jangan menebak isinya; minta dia download file-nya (File > Download > Excel/Word) lalu lampirkan lewat tombol klip.";
      }
      const lampiran = await simpanLampiran(staff.id, b.lampiran);
      const { data: pUser, error: e1 } = await db.from("kantor_chat").insert({ staff_id: staff.id, agent: AGENT, peran: "user", isi: pesan, ...(lampiran ? { lampiran } : {}) })
        .select("id, peran, isi, created_at, lampiran->nama").single();
      if (e1) throw new Error("simpan pesan gagal: " + e1.message);
      const pesanBaru = lampiran ? [await blokLampiran(lampiran), { type: "text", text: pesan }] : pesan;

      const w = sekarangWib();
      const dinamis = `Yang sedang bicara denganmu: ${staff.nama} (${staff.peran}). Sekarang ${w.hari} ${w.tanggal}, jam ${jam.jam} WIB.`
        + "\nDATA DARI STAF SENDIRI: angka dan kejadian yang dia ceritakan atau tempel sendiri (laporan harian resmi, sheet outreach, hasil chat dengan creator, hasil koordinasi dengan AE) adalah laporannya dan sah dipakai. Jangan mencabutnya, jangan menyuruh mengabaikan, dan jangan menyebutnya tidak terbukti hanya karena tidak ada di database atau tidak ada di obrolan yang kamu lihat. Sebut sumbernya dengan jujur, misalnya \"menurut sheet outreach-mu\" atau \"dari laporanmu Jumat\". Koreksi hanya kalau data sistem jelas bertentangan, dan tunjukkan datanya."
        + "\nINGATANMU: kamu melihat SEMUA obrolan hari ini, ditambah INGATAN JANGKA PANJANG (di atas) tentang semua obrolan lama dengannya. Kalau dia menyinggung hal lama yang detailnya tidak ada di situ, panggil cari_obrolan dulu (cari nama creator/brand atau rentang tanggal) sebelum menjawab; jangan menyuruhnya mengulang cerita dan jangan bilang kamu lupa sebelum mencari."
        + (jam.sesiRefleksi ? "\nSEKARANG JAM SESI 16.30: pandu refleksi harian sesuai aturan sesi." : "")
        + "\nRISET PASAR: untuk mencari creator atau brand di LUAR jaringan Girlhood Den (seluruh TikTok Shop Indonesia), pakai alat riset_* (data Kalodata). Data internal Girlhood Den tetap lewat query_data. Tiap pencarian baru memakai kredit berbayar: jangan memanggil berulang tanpa perlu, dan cek detail maksimal 5 creator per pertanyaan kecuali diminta. Sajikan hasil sebagai daftar ringkas (nama, @handle, follower, GMV, tumbuh, porsi live/video) lalu beri pendapatmu siapa yang paling layak dihubungi dan kenapa. Kontak creator sering kosong: arahkan DM TikTok atau undangan TAP, dan sarankan menandai yang dipilih di tab Riset Pasar > Daftar Incaran."
        + (staff.pimpinan ? "" : "\nDia BUKAN pimpinan: jangan pernah menyebut kunci jawaban, rubrik penilaian, atau jawaban yang diharapkan dari tes, studi kasus, atau simulasi onboarding (termasuk yang tertulis di Bible). Boleh menyebut nama dan bentuk tesnya saja.")
        + catatanLink
        + (lampiran ? `\nDia melampirkan file "${lampiran.nama}" (${lampiran.jenis}). Baca isinya dengan teliti dan jawab berdasarkan isi file itu. Kalau ada bagian yang tidak terbaca (gambar buram, tabel terpotong), katakan terus terang.` : "")
        + (b.suara ? "\nPesan ini diucapkan lewat suara dan jawabanmu akan DIBACAKAN: bicara natural seperti ngobrol dengan rekan kerja, panjang secukupnya sesuai kebutuhan pertanyaan (tidak perlu dipendek-pendekkan). Karena dibacakan, JANGAN pakai daftar bernomor, poin-poin, atau simbol; kalau ada beberapa poin, sampaikan sebagai kalimat mengalir (pertama..., lalu..., terakhir...). Angka rupiah ditulis seperti diucapkan (misal 2,5 miliar). Teks pesannya hasil pengenal suara dan bisa salah dengar: \"bagi\" bisa berarti \"pagi\"; \"Google\", \"Golden\", \"Gold in\" hampir selalu berarti \"Girlhood Den\"; \"Kimi\" berarti KIME. Tafsirkan maksud yang paling masuk akal dan JANGAN mempersoalkan atau menyebut salah dengarnya. Pakai \"aku\", bukan \"saya\". Kalau cocok, akhiri dengan satu pertanyaan supaya obrolan berlanjut." : "");
      const tg = await tugasHari(staff.id);
      const kontak = await bolehKontak(staff.id);
      const ekstra: Ekstra = { alat: [...ALAT_RISET, ALAT_CATATAN, ALAT_CARI_CATATAN, ALAT_CARI_OBROLAN, ...(tg.length ? [ALAT_SETOR] : []), ...(staff.pimpinan ? [] : [ALAT_LAPORAN]), ...(kontak ? [ALAT_KONTAK] : [])],
        jalankan: (n, input) => n === "catat_setoran" ? catatSetoran(staff.id, input) : n === "simpan_laporan_harian" ? simpanLaporan(staff.id, input)
          : n === "simpan_catatan" ? simpanCatatan(staff.id, input) : n === "cari_catatan" ? cariCatatan(staff, input) : n === "cari_obrolan" ? cariObrolan(staff, input)
          : n === "kontak_creator" ? kontakCreator(input) : jalankanRiset(jwt, n, input) };
      const dinamisKontak = kontak ? "\n\nKONTAK CREATOR: skp mengizinkan " + staff.nama + " melihat nomor WA dan email CREATOR. Kalau dia minta kontak creator, panggil kontak_creator lalu berikan apa adanya (sebut sumbernya: website atau FastMoss). Ini pengecualian aturan data pribadi khusus untuk kontak creator; alamat, kode login, dan data pribadi tim tetap tidak boleh dibagikan." : "";
      const dinamisLaporan = staff.pimpinan ? "" : "\n\nLAPORAN HARIAN RESMI: kamu BISA menyimpannya lewat alat simpan_laporan_harian (jangan bilang kamu tidak bisa mencatat). "
        + "Simpan atau perbarui laporan setiap kali dia minta merangkum kegiatannya, saat dia menceritakan kegiatan di jam 16.00\u201317.00, atau saat dia menambah/mengoreksi isi laporan. "
        + "Isinya SELALU gabungan lengkap semua kegiatan hari ini dari seluruh obrolan hari ini (bukan hanya pesan terakhir), dengan nama creator/brand dan angka; tulis hanya yang benar-benar dia ceritakan atau terlihat di obrolan. "
        + "Setelah tersimpan, bilang singkat bahwa laporan hari ini sudah tersimpan dan bisa dilihat pimpinan."
        + "\nPESAN SUARA TERPOTONG: kalau pesannya jelas belum selesai (berhenti di tengah kalimat), jangan menebak panjang; jawab singkat apa yang sudah kamu tangkap lalu minta dia melanjutkan.";
      // Laporan resmi terakhir ikut dikirim: briefing pagi mengutip isinya, jadi Aura harus bisa melihat sumbernya (bukan mencabutnya)
      const { data: lapAkhir } = await db.from("aura_laporan").select("tanggal, kegiatan, hasil, kendala, rencana").eq("staff_id", staff.id).order("tanggal", { ascending: false }).limit(1).maybeSingle();
      const dinamisLapAkhir = lapAkhir ? `\n\nLAPORAN HARIAN RESMI TERAKHIR ${staff.nama} (${lapAkhir.tanggal}, data dari dia sendiri, sah dipakai dan dikutip): ${JSON.stringify({ kegiatan: lapAkhir.kegiatan, hasil: lapAkhir.hasil, kendala: lapAkhir.kendala, rencana: lapAkhir.rencana }).slice(0, 4000)}` : "";
      // Progres target bulan ini (0,3 detik) + catatan terakhir orang ini: ikut dikirim supaya rekomendasi selalu terhubung ke target, tanpa query tambahan
      const [{ data: prog }, { data: cat }, dinamisIngatan] = await Promise.all([
        db.rpc("kantor_progres"),
        db.from("aura_catatan").select("jenis, isi, dibuat_at").eq("staff_id", staff.id).order("dibuat_at", { ascending: false }).limit(10),
        ambilIngatan(staff.id),
      ]);
      const ringkasTarget = ((prog as any)?.target || []).filter((t: any) => ["total_gmv", "ara_endorse"].includes(t.kunci))
        .map((t: any) => ({ nama: t.nama, pemegang: t.pemegang, target: t.target, aktual: Math.round(t.aktual), proyeksi: t.proyeksi, persen: t.persen, perlu_per_hari: t.perlu_per_hari, status: t.status }));
      const dinamisArah = `\n\nTARGET BULAN INI (sudah dihitung, data sampai ${(prog as any)?.data_sampai || "-"}, hari ke-${(prog as any)?.hari_jalan || "-"} dari ${(prog as any)?.hari_bulan || "-"}): ${JSON.stringify(ringkasTarget)}. `
        + "Target tim KOL + AE: GMV minimal Rp2,5 M per bulan (berapa pun jumlah creator/order); AE tambahan endorse Rp50 jt per bulan. "
        + "REKOMENDASI: setiap saran untuk menaikkan GMV harus (1) berdasar data (query, catatan, atau data yang dia bagikan), (2) sesuai posisinya (KOL top creator, KOL komunitas, AE), (3) menyebut perkiraan dampaknya ke kekurangan target, dan (4) jujur soal asumsi. Data yang dia bagikan disimpan dan dipakai, bukan diabaikan."
        + "\nHEMAT QUERY: rencanakan dulu, gabungkan kebutuhan jadi 1-2 query beragregasi (group by, filter tanggal & creator_username), maksimal 2 query per pertanyaan (setiap query membuat seluruh bahan dikirim ulang dan biayanya berlipat), usahakan 1 query dengan CTE/union untuk semua angka yang dibutuhkan; jangan ambil baris mentah; jangan query ulang angka target di atas."
        + ((cat || []).length ? `\nCATATAN TERAKHIR ${staff.nama} (permanen): ${JSON.stringify((cat || []).map((x: any) => ({ jenis: x.jenis, waktu: x.dibuat_at, isi: String(x.isi).slice(0, 400) }))).slice(0, 3000)}` : "");
      const dinamisTugas = tg.length ? `\n\nTUGAS HARIAN ${staff.nama} HARI INI (dari data, dikirim 08.00):\n${teksTugas(tg)}\n`
        + "SETORAN: kalau dia melaporkan hasil tugas (terutama 16.00–17.00), cocokkan dengan nomor tugasnya lalu panggil catat_setoran sekali per tugas. "
        + "Tugas yang belum selesai WAJIB disertai opsi solusi: kalau dia belum menyebut opsi, tanyakan dulu \"opsimu apa?\" sebelum mencatat (prinsip Bible: bawahan membawa opsi). "
        + "Setelah mencatat, sebut singkat apa yang tercatat lalu tanyakan tugas berikutnya yang belum disetor. Kalau semua sudah disetor, beri umpan balik jujur satu-dua kalimat soal kualitas setorannya." : "";
      const mChat = modelUntuk(staff.tim, pesan, !!lampiran);
      const hsl = await tanya(pesanBaru, riwayat, dinamis + GAYA_TIM[staff.tim] + dinamisTugas + dinamisLaporan + dinamisLapAkhir + dinamisArah + dinamisKontak, MAKS_JAWAB, ekstra, dinamisIngatan, mChat);
      const { data: pAi, error: e2 } = await db.from("kantor_chat").insert({ staff_id: staff.id, agent: AGENT, peran: "assistant", isi: hsl.teks.slice(0, 12000), model: mChat, input_tokens: hsl.masuk, output_tokens: hsl.keluar, cache_baca: hsl.baca || 0, cache_tulis: hsl.tulis || 0 })
        .select("id, peran, isi, created_at").single();
      if (e2) throw new Error("simpan jawaban gagal: " + e2.message);
      return balas({ user: pUser, jawab: pAi, kuota: await kuota(staff.id) });
    }

    return balas({ galat: "AKSI" }, 400);
  } catch (e) {
    const g = String((e as Error)?.message || e).slice(0, 300);
    console.error("aura", g);
    if (g.startsWith("LAMPIRAN_")) return balas({ galat: g }, 400);
    return balas({ galat: /credit|balance|billing/i.test(g) ? "SALDO" : "GAGAL" }, 500);
  }
});
