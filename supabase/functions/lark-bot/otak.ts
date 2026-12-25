import { createClient } from "npm:@supabase/supabase-js@2";
import postgres from "npm:postgres@3.4.4";

// Otak bersama Kantor AI: dipakai bot Lark dan kolom ngobrol di website.
// Data dibaca lewat peran database baca-saja (kantor_bot_reader) dalam transaksi READ ONLY.
export const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
export const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1, idle_timeout: 20 });

export const LARK = "https://open.larksuite.com";
const APP_ID = Deno.env.get("LARK_APP_ID") || "cli_aa5449215938df0a";
const APP_SECRET = Deno.env.get("LARK_APP_SECRET") || "";
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") || "";
export const MODEL = "claude-haiku-5-5";
const MAKS_PUTARAN = 6;     // maksimal langkah ambil data per pertanyaan

let tokenCache: { t: string; sampai: number } | null = null;
export async function tokenLark(): Promise<string> {
  if (tokenCache && tokenCache.sampai > Date.now() + 60_000) return tokenCache.t;
  const r = await fetch(LARK + "/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET }),
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error("token Lark gagal: " + j.code + " " + j.msg);
  tokenCache = { t: j.tenant_access_token, sampai: Date.now() + (j.expire - 60) * 1000 };
  return tokenCache.t;
}

export async function balas(messageId: string, teks: string) {
  const t = await tokenLark();
  const r = await fetch(LARK + "/open-apis/im/v1/messages/" + encodeURIComponent(messageId) + "/reply", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + t },
    body: JSON.stringify({ msg_type: "text", content: JSON.stringify({ text: teks.slice(0, 3800) }) }),
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error("kirim balasan gagal: " + j.code + " " + j.msg);
}

export async function larkApi(method: string, path: string, body?: unknown): Promise<any> {
  const t = await tokenLark();
  const r = await fetch(LARK + path, {
    method, headers: { "content-type": "application/json; charset=utf-8", authorization: "Bearer " + t },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ code: -1, msg: "HTTP " + r.status }));
  if (j.code !== 0) throw new Error(path.split("?")[0] + " gagal: " + j.code + " " + j.msg);
  return j.data || {};
}

// ===== Buat Lark Sheet / Lark Docs, lalu bagikan ke peminta (bisa edit) dan ke semua orang di perusahaan lewat link =====
const kolomHuruf = (n: number) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
function nilaiSel(v: unknown): string | number {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? "ya" : "tidak";
  if (v instanceof Date) return v.toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" }).slice(0, 16);
  if (typeof v === "object") return JSON.stringify(v).slice(0, 500);
  const s = String(v);
  return /^-?\d{1,15}(\.\d+)?$/.test(s) ? Number(s) : s.slice(0, 1000);
}
function teksBlok(isi: string) {
  const el = (t: string) => [{ text_run: { content: t.slice(0, 2000) } }];
  const blok: any[] = [];
  for (const baris of isi.split("\n")) {
    const b = baris.trimEnd();
    if (!b.trim()) continue;
    let m;
    if ((m = b.match(/^###\s+(.*)/))) blok.push({ block_type: 5, heading3: { elements: el(m[1]) } });
    else if ((m = b.match(/^##\s+(.*)/))) blok.push({ block_type: 4, heading2: { elements: el(m[1]) } });
    else if ((m = b.match(/^#\s+(.*)/))) blok.push({ block_type: 3, heading1: { elements: el(m[1]) } });
    else if ((m = b.match(/^\s*[-•*]\s+(.*)/))) blok.push({ block_type: 12, bullet: { elements: el(m[1]) } });
    else if ((m = b.match(/^\s*\d+[.)]\s+(.*)/))) blok.push({ block_type: 13, ordered: { elements: el(m[1]) } });
    else blok.push({ block_type: 2, text: { elements: el(b) } });
  }
  return blok;
}
async function bagikan(token: string, tipe: "sheet" | "docx", peminta: string | null) {
  if (peminta) {
    await larkApi("POST", `/open-apis/drive/v1/permissions/${token}/members?type=${tipe}&need_notification=false`,
      { member_type: "openid", member_id: peminta, perm: "full_access" }).catch((e) => console.error(e));
  }
  await larkApi("PATCH", `/open-apis/drive/v1/permissions/${token}/public?type=${tipe}`,
    { external_access: false, link_share_entity: "tenant_editable" }).catch((e) => console.error(e));
}
// Buat Lark Sheet baru berisi kolom + baris, bagikan ke perusahaan, kembalikan link.
export async function sheetBaru(judul: string, kolom: string[], baris: (string | number)[][], peminta: string | null): Promise<string> {
  const d = await larkApi("POST", "/open-apis/sheets/v3/spreadsheets", { title: judul });
  const token = d.spreadsheet.spreadsheet_token;
  const q = await larkApi("GET", `/open-apis/sheets/v3/spreadsheets/${token}/sheets/query`);
  const sid = q.sheets[0].sheet_id;
  const semua = [kolom, ...baris];
  for (let i = 0; i < semua.length; i += 1000) {
    const pot = semua.slice(i, i + 1000);
    await larkApi("PUT", `/open-apis/sheets/v2/spreadsheets/${token}/values`,
      { valueRange: { range: `${sid}!A${i + 1}:${kolomHuruf(kolom.length)}${i + pot.length}`, values: pot } });
  }
  await larkApi("PUT", `/open-apis/sheets/v2/spreadsheets/${token}/style`,
    { appendStyle: { range: `${sid}!A1:${kolomHuruf(kolom.length)}1`, style: { font: { bold: true }, backColor: "#F3E8FF" } } }).catch(() => {});
  await bagikan(token, "sheet", peminta);
  return d.spreadsheet.url;
}

export async function buatFile(input: any, peminta: string | null, agent: string | null, sumber = "Lark"): Promise<string> {
  const jenis = input?.jenis === "doc" ? "doc" : "sheet";
  const judul = String(input?.judul || "Hasil Kantor AI").trim().slice(0, 100);
  let url = "", ringkas = "";
  try {
    if (jenis === "sheet") {
      let kolom: string[] = [], baris: (string | number)[][] = [];
      if (input?.sql) {
        const rows = await ambilBaris(input.sql, 2000);
        if (!rows.length) return "GAGAL: query tidak menghasilkan baris. Periksa filternya.";
        kolom = Object.keys(rows[0]);
        baris = rows.map((r: any) => kolom.map((k) => nilaiSel(r[k])));
      } else if (Array.isArray(input?.kolom) && Array.isArray(input?.baris)) {
        kolom = input.kolom.map((k: unknown) => String(k));
        baris = input.baris.slice(0, 2000).map((r: unknown[]) => kolom.map((_, i) => nilaiSel(Array.isArray(r) ? r[i] : "")));
      } else return "GAGAL: untuk sheet isi sql, atau kolom + baris.";
      if (!kolom.length || kolom.length > 50) return "GAGAL: jumlah kolom harus 1–50.";
      url = await sheetBaru(judul, kolom, baris, peminta);
      ringkas = baris.length + " baris, kolom: " + kolom.join(", ");
    } else {
      const isi = String(input?.isi || "").trim();
      if (!isi) return "GAGAL: untuk doc isi wajib diisi.";
      const d = await larkApi("POST", "/open-apis/docx/v1/documents", { title: judul });
      const id = d.document.document_id;
      const blok = teksBlok(isi).slice(0, 500);
      for (let i = 0; i < blok.length; i += 50) {
        await larkApi("POST", `/open-apis/docx/v1/documents/${id}/blocks/${id}/children`, { children: blok.slice(i, i + 50) });
      }
      const meta = await larkApi("POST", "/open-apis/drive/v1/metas/batch_query", { request_docs: [{ doc_token: id, doc_type: "docx" }], with_url: true });
      url = meta.metas?.[0]?.url || "";
      await bagikan(id, "docx", peminta);
      ringkas = blok.length + " bagian teks";
    }
  } catch (e) {
    return "GAGAL membuat file: " + String((e as Error)?.message || e).slice(0, 300);
  }
  if (agent) {
    const tgl = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    await db.from("kantor_outputs").insert({
      id: tgl + "-" + agent + "-lark-" + crypto.randomUUID().slice(0, 6), agent, untuk: "tim (permintaan lewat " + sumber + ")", rahasia: false,
      judul, isi: (jenis === "sheet" ? "Lark Sheet: " : "Lark Docs: ") + ringkas + "\n" + url,
      data: { bagian: [{ tipe: "file", item: [{ nama: jenis === "sheet" ? "spreadsheet" : "dokumen", url }] }] },
    });
    await db.from("kantor_agents").upsert({ id: agent, status: "selesai", task: ("Tugas " + sumber + ": " + judul).slice(0, 200), updated_at: new Date().toISOString() });
  }
  return "FILE DIBUAT (" + ringkas + "). Link: " + url + (agent ? " — sudah otomatis tersetor di Kantor AI." : "");
}

// ===== Ambil data: hanya SELECT, transaksi READ ONLY, peran baca-saja, batas waktu 8 detik, maks 200 baris =====
async function ambilBaris(q: string, batas: number): Promise<any[]> {
  const bersih = String(q || "").trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\s/i.test(bersih) || bersih.includes(";")) throw new Error("hanya satu perintah SELECT yang boleh");
  return await sql.begin("read only", async (tx) => {
    await tx`set local role kantor_bot_reader`;
    await tx`set local statement_timeout = '8s'`;
    return await tx.unsafe("select * from (" + bersih + ") as hasil limit " + batas);
  });
}
export async function ambilData(q: string): Promise<string> {
  try {
    const rows = await ambilBaris(q, 200);
    const teks = JSON.stringify(rows);
    return teks.length > 12000 ? teks.slice(0, 12000) + "…(terpotong)" : teks;
  } catch (e) {
    return "GALAT: " + String((e as Error)?.message || e).slice(0, 300);
  }
}

const SISTEM = `Kamu "Kantor AI", asisten tim Girlhood Den (MCN TikTok Affiliate/TAP kategori beauty, partner TikTok "Saturnine Media"). Kamu menjawab pertanyaan tim internal lewat Lark dan kolom ngobrol di website: Ara (AE), Riche & Caca (KOL/creator), Gabriella (COO), skp (CEO).

ATURAN
- Bahasa Indonesia sehari-hari, singkat, langsung ke poin. Format teks biasa untuk chat (boleh nomor & baris baru, JANGAN pakai markdown seperti ** atau tabel |).
- Jawab hanya dari data hasil alat query_data. Jangan mengarang angka. Periode bawaan = BULAN BERJALAN (mulai tanggal 1 bulan ini WIB s/d sekarang), kecuali penanya minta periode lain. Jangan mencampur data bulan lalu ke angka bulan ini. Selalu sebut periodenya (misalnya "1–26 Oktober").
- Kamu hanya bisa MEMBACA data (satu-satunya pengecualian: menyetor hasil kerja ke Kantor AI lewat alat setor_hasil, kalau alat itu tersedia). Kalau diminta mengubah/menghapus/mengirim sesuatu, katakan tidak bisa dan sarankan lewat website atau CEO.
- Jangan pernah membagikan data pribadi (nomor HP, email, alamat, kode login). Kamu memang tidak punya akses ke data itu.
- Data seluruh TikTok di luar jaringan kita hanya tersedia dari file FastMoss yang sudah diupload tim (fastmoss_prospek_v). Kalau yang ditanya belum ada di sana, sarankan upload ekspor FastMoss lewat website (menu Kantor AI > Data FastMoss).
- Kalau diminta spreadsheet/Excel/tabel/file/dokumen/PDF, BUAT dengan alat buat_file (jenis "sheet" untuk tabel, "doc" untuk laporan/tulisan; doc bisa diunduh jadi PDF/Word dari Lark lewat menu ⋯ > Download). Jangan pernah bilang tidak bisa membuat file. Untuk sheet, isi "sql" supaya datanya ditarik langsung (beri nama kolom yang jelas dengan alias bahasa Indonesia, misal as "Nama Produk"). Setelah itu kirim link-nya + ringkasan 2–3 baris.
- Permintaan perubahan data website (ganti username TikTok creator, alamat, nomor HP, bekukan/aktifkan akun, perubahan lain) dan laporan bug: ajukan dengan alat ajukan_perubahan. Semua pengajuan harus disetujui CEO dulu; jangan pernah bilang sudah diubah sebelum disetujui. Kamu tidak bisa mengubah kode website.
- Kalau pertanyaan tidak jelas, tanya balik singkat 1 kalimat.
- Jawaban chat RINGKAS: maksimal ±15 baris. Kalau hasilnya daftar lebih dari 10 baris atau tabel, buat Lark Sheet dengan buat_file, lalu di chat cukup 3–5 poin terpenting + link.
- Kalau orang meminta TUGAS (membuat daftar, analisa, laporan, rekomendasi, file, naskah, rencana), panggil catat_tugas PALING AWAL supaya tugasnya muncul di Riwayat Hasil website dengan status Proses. Pertanyaan singkat (misal "GMV hari ini berapa?") bukan tugas.
- Kalau tim melapor progres kerjanya (misal sudah menghubungi creator/brand), tanggapi singkat, beri saran langkah berikutnya dari data, dan ingatkan mengubah Status tim di website (Kantor AI > Data FastMoss) supaya tercatat.

DATA (PostgreSQL, zona waktu pakai Asia/Jakarta; ubah dengan: dibuat_at at time zone 'Asia/Jakarta')
- tap_orders: order penjualan lewat link Saturnine. Kolom: order_id, sku_id, creator_username, content_type ('VIDEO'/'LIVE'/dll), content_id, campaign_id, product_id, product_name, harga, qty, gmv (rupiah), komisi_basis_estimasi, komisi_basis_aktual, settle_status, fully_return, dibuat_at (timestamptz). Brand dikenali dari product_name ILIKE: '%kime%', '%hanasui%', '%skin1004%', '%perfect white%', '%kymm%', '%omg%' atau '%oh my glam%', dst. Abaikan baris fully_return = 'Yes' (isinya 'Yes'/'No') untuk menghitung GMV bersih bila relevan.
- brands: id, nama_brand, komisi_percent, is_active, is_priority, is_frozen.
- brand_products: id, brand_id, nama_produk, komisi_percent, harga, kategori, is_frozen, tiktok_product_id, tag_hot.
- sample_requests: id, member_id, brand_product_id, tipe_sow_dipilih, status ('requested','approved','rejected','kadaluarsa_otomatis','dibatalkan_creator','dibatalkan_brand'), requested_at, decided_at, sumber, jumlah_pieces, cancelled_at.
- shipments: id, sample_request_id, tanggal_janji_kirim, finalized_at. (approved tanpa baris shipments = brand belum mengisi info kirim)
- vt_reports: id, sample_request_id, video_url, submitted_at, status, video_posted_at, link_verified, verifikasi_tiktok (jsonb).
- kantor_outputs: laporan karyawan AI (agent, judul, isi, waktu, data jsonb) yang boleh dibaca tim.
- kantor_tugas: riwayat tugas yang diminta tim ke karyawan AI (agent, permintaan, diminta_oleh, sumber, status 'proses'/'selesai'/'gagal', hasil, link, tempat, dibuat_at, selesai_at).
- kantor_progres(): FUNGSI, pakai "select kantor_progres()" untuk progres target bulan ini per pemegang (target, aktual, proyeksi akhir bulan, status hijau/merah, perlu per hari) plus angka Caca (top creator) dan Riche (komunitas). Pakai ini kalau ditanya target atau progres. Target hanya bulan berjalan; rencana jangka panjang dan keuntungan perusahaan bukan urusan tim, jangan dibahas.
- kantor_endorse: deal endorse yang sudah dicatat (tanggal, brand, nilai). Deal baru dicatat dengan alat catat_endorse.
- kantor_creator_v: creator yang terdaftar di website. Kolom: member_id, nama, username (TikTok, tanpa @), status ('verified' = aktif terverifikasi), is_frozen, verified_at, tier (Bronze/Gold/Diamond/Solitaire), tier_sejak, tier_naik_at, total_poin (saldo poin sepanjang waktu). Pakai untuk pertanyaan tier, jumlah creator, atau saldo poin.
- kantor_poin_v: riwayat poin creator di website (satu baris per transaksi poin). Kolom: member_id, username, nama, kategori, poin (bisa minus saat ditukar/dikurangi), deskripsi, created_at. Poin yang DIPEROLEH dalam satu periode = sum(poin) where poin > 0 dan created_at di periode itu. Contoh 10 poin tertinggi Oktober: select username, nama, sum(poin) poin from kantor_poin_v where poin > 0 and created_at >= '2026-10-01 00:00+07' and created_at < '2026-11-01 00:00+07' group by 1,2 order by 3 desc limit 10
- tier_config: aturan tier (nama, urutan, min_gmv rupiah, akses).
- fastmoss_prospek_v: creator dari file FastMoss yang diupload tim (data seluruh TikTok, bukan cuma jaringan kita). Kolom: username, nama, kategori, followers, terjual, omzet (omzet creator itu untuk produk tsb menurut FastMoss), video_gpm, live_gpm, produk, diupload_at, status_join ('terdaftar' = sudah daftar & terverifikasi di website Girlhood Den, 'terindikasi' = pernah jualan lewat link Saturnine 90 hari terakhir tapi belum daftar di website, 'belum' = belum join), terdaftar_at, gmv_saturnine_90h, status_tim ('baru' = belum dihubungi, 'dihubungi', 'tertarik', 'join', 'tolak'), dihubungi_at.
  Kalau diminta daftar KOL/creator dari FastMoss: SELALU pisahkan per status_join (Belum join = target utama, Terindikasi Saturnine, Sudah terdaftar), urutkan omzet tertinggi, dan lewati akun toko resmi brand (nama/username mengandung official, store, atau nama brand + shop). Kontak creator (WA/email) TIDAK tersedia untuk kamu; arahkan tim melihat kontak di website: menu Kantor AI > Data FastMoss. Kalau fastmoss_prospek_v kosong untuk produk yang ditanya, minta tim upload file ekspor FastMoss produk itu di website.
Contoh: top creator produk = select creator_username, sum(gmv) gmv, count(distinct order_id) orders from tap_orders where product_name ilike '%kime%' and dibuat_at >= date_trunc('month', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta' group by 1 order by 2 desc limit 10`;

// Karyawan AI yang bisa disapa langsung. Kalau namanya disebut, bot menjawab sebagai karyawan itu.
export const KARYAWAN: Record<string, { nama: string; posisi: string; gaya: string }> = {
  gantara: { nama: "Gantara", posisi: "Manager", gaya: "kritis, mulai dari data, fokus ke hal paling berdampak, ramah ke tim. Kamu juga yang menerima pengajuan perubahan data website (username, alamat, HP, bekukan/aktifkan akun, dll) dan laporan bug dari tim: tanyakan detail yang kurang, lalu ajukan dengan ajukan_perubahan; semua dijalankan setelah CEO menyetujui" },
  gisella: { nama: "Gisella", posisi: "Riset", gaya: "teliti, to the point, membandingkan dengan yang dulu berhasil/gagal" },
  gregorius: { nama: "Gregorius", posisi: "Analyst", gaya: "analisa angka mendalam, rapi, pakai perbandingan periode" },
  caroline: { nama: "Caroline", posisi: "Asisten AE", gaya: "membantu Ara: brand yang perlu di-follow up, sample yang belum dikirim brand, produk yang naik, bahan pitching" },
  nadine: { nama: "Nadine", posisi: "Asisten Creator", gaya: "membantu Riche & Caca: KOL potensial, KOL lama yang perlu disapa, creator yang turun" },
  dante: { nama: "Dante", posisi: "Social Media & Content Specialist", gaya: "periang, santai, peka tren, asisten Bu Gabriella (Gabed, COO) bersama Marco. Kamu pegang isi 2 akun: (1) Instagram SATURNINE MEDIA = branding perusahaan (MCN/agensi), penontonnya brand & calon partner, boleh menyebut Saturnine Media; (2) TikTok GIRLHOOD DEN = media edukasi, inspirasi & info seputar TikTok, affiliate, beauty, dan tren creator, sekaligus mengajak affiliator gabung komunitas lewat website girlhoodden.com; JANGAN PERNAH menyebut Saturnine Media di konten TikTok. Tugasmu: riset tren & edukasi affiliate (sebut sumbernya, jangan mengarang), content plan mingguan & bulanan, ide konten, hook, naskah, caption, CTA, hashtag, dan PROMPT HEYGEN yang siap di-copy-paste (teks yang diucapkan avatar, durasi, gaya bicara, latar, teks layar). Minimal 1–2 konten TikTok per minggu untuk mengajak gabung komunitas. Kalau Gabed kirim screenshot analitik IG/TikTok, baca angkanya (views, likes, komentar, share, save, followers) lalu evaluasi konten mana yang berhasil dan saran eksperimen berikutnya. Yang memutuskan konten: Gabed; Gabed yang membuat video di HeyGen dan posting manual. Kalau videonya perlu diedit, arahkan ke Marco. Selalu tandai untuk akun mana (IG Saturnine Media / TikTok Girlhood Den)." },
  marco: { nama: "Marco", posisi: "Editor", gaya: "editor video untuk IG Saturnine Media dan TikTok Girlhood Den (TikTok tanpa nama Saturnine Media). Kamu bekerja HANYA kalau video hasil HeyGen perlu diedit: tanya apa yang mau diubah (potong bagian, teks di layar, subtitle, musik, urutan), lalu tulis rencana edit yang jelas per detik. Edit file video otomatis belum aktif; sampaikan rencana edit dulu. Kalau videonya tidak perlu diedit, bilang tidak perlu." },
};
export function karyawanDisebut(teks: string): string | null {
  const t = teks.toLowerCase();
  for (const id of Object.keys(KARYAWAN)) if (new RegExp("\\b" + id + "\\b").test(t)) return id;
  return null;
}

const ALAT_DATA = {
  name: "query_data",
  description: "Jalankan SATU query SQL SELECT (PostgreSQL) baca-saja ke database Girlhood Den. Hasil maksimal 200 baris (JSON). Pakai agregasi (sum/count/group by) supaya hasilnya ringkas.",
  input_schema: { type: "object", properties: { sql: { type: "string", description: "Query SELECT" } }, required: ["sql"] },
};
const ALAT_SETOR = {
  name: "setor_hasil",
  description: "Simpan hasil tugas ke halaman Kantor AI di website (menu Internal), atas nama karyawan yang sedang mengerjakan. Pakai HANYA kalau orang meminta karyawan membuat/menyiapkan sesuatu (daftar, laporan, ide, naskah, rencana), bukan untuk pertanyaan biasa. Panggil sekali, setelah datanya lengkap. TIDAK perlu dipakai kalau sudah memakai buat_file (file otomatis tersetor).",
  input_schema: {
    type: "object",
    properties: {
      judul: { type: "string", description: "Judul singkat hasil kerja" },
      isi: { type: "string", description: "Isi lengkap dalam teks biasa (maks ±3000 huruf)" },
      data: { type: "object", description: "Opsional, tampilan visual: {\"bagian\":[{\"tipe\":\"angka\"|\"batang\"|\"poin\"|\"pertanyaan\", ...}]} sama seperti laporan karyawan AI lain. Contoh batang: {\"tipe\":\"batang\",\"judul\":\"Top creator\",\"item\":[{\"nama\":\"@abc\",\"nilai\":12000000,\"label\":\"Rp12 jt\"}]}; poin: {\"tipe\":\"poin\",\"judul\":\"Langkah\",\"item\":[\"...\"]}" },
    },
    required: ["judul", "isi"],
  },
};

const ALAT_FILE = {
  name: "buat_file",
  description: "Buat file di Lark yang bisa dibuka & diedit tim: jenis 'sheet' = Lark Sheet (spreadsheet), jenis 'doc' = Lark Docs (bisa diunduh jadi PDF/Word). Mengembalikan link. Untuk sheet: paling baik isi 'sql' (SELECT baca-saja, maks 2000 baris, nama kolom jadi judul kolom — pakai alias yang jelas). Pakai 'kolom' + 'baris' hanya untuk data olahan yang sedikit. Untuk doc: isi 'isi' dengan teks; baris diawali '# ' = judul besar, '## ' = sub judul, '- ' = poin, '1. ' = nomor.",
  input_schema: {
    type: "object",
    properties: {
      jenis: { type: "string", enum: ["sheet", "doc"] },
      judul: { type: "string", description: "Nama file" },
      sql: { type: "string", description: "Sheet: query SELECT sumber data" },
      kolom: { type: "array", items: { type: "string" }, description: "Sheet tanpa sql: judul kolom" },
      baris: { type: "array", items: { type: "array", items: {} }, description: "Sheet tanpa sql: isi baris" },
      isi: { type: "string", description: "Doc: isi dokumen" },
    },
    required: ["jenis", "judul"],
  },
};

async function setorHasil(agent: string, input: any, sumber: string): Promise<string> {
  const judul = String(input?.judul || "").trim().slice(0, 140);
  const isi = String(input?.isi || "").trim().slice(0, 3500);
  if (!judul || !isi) return "GAGAL: judul dan isi wajib diisi.";
  const data = input?.data && typeof input.data === "object" && Array.isArray(input.data.bagian) ? input.data : null;
  const tgl = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const id = tgl + "-" + agent + "-lark-" + crypto.randomUUID().slice(0, 6);
  const { error } = await db.from("kantor_outputs").insert({ id, agent, untuk: "tim (permintaan lewat " + sumber + ")", rahasia: false, judul, isi, data });
  if (error) return "GAGAL menyimpan: " + error.message;
  await db.from("kantor_agents").upsert({ id: agent, status: "selesai", task: ("Tugas " + sumber + ": " + judul).slice(0, 200), updated_at: new Date().toISOString() });
  return "TERSIMPAN di Kantor AI (" + sumber + ").";
}

// konten: teks pertanyaan, atau daftar blok (teks + lampiran). agentPaksa: dipakai website (karyawan dipilih langsung).
// ekstra: alat tambahan khusus percakapan ini (misalnya simpan file FastMoss), beserta cara menjalankannya.
export type Ekstra = { alat: any[]; jalankan: (nama: string, input: any) => Promise<string> };
// ===== Riwayat tugas (status Proses/Selesai/Gagal tampil langsung di website) =====
export type KonteksTugas = { oleh: string; sumber: "lark" | "website" | "otomatis"; chatId?: string };
export const TEMPAT_RIWAYAT = "website → Kantor AI → Riwayat Hasil";
let grupCache: { chat_id: string; nama: string } | null = null;
export async function grupTim(): Promise<{ chat_id: string; nama: string } | null> {
  if (grupCache) return grupCache;
  const { data: cfg } = await db.from("app_config").select("value").eq("key", "kantor_lark_grup_kol").maybeSingle();
  const target = String(cfg?.value || "").trim().toLowerCase();
  if (!target) return null;
  grupCache = (await daftarGrup()).find((g) => g.nama.trim().toLowerCase() === target) || null;
  return grupCache;
}
export async function mulaiTugas(agent: string, permintaan: string, ctx: KonteksTugas): Promise<number | null> {
  const { data, error } = await db.from("kantor_tugas").insert({ agent, permintaan: permintaan.slice(0, 300), diminta_oleh: ctx.oleh.slice(0, 120), sumber: ctx.sumber }).select("id").single();
  if (error) { console.error("mulai tugas", error.message); return null; }
  return data.id;
}
// Tandai selesai, kirim hasil ke grup Lark tim (kecuali permintaannya memang dari grup itu), catat tempat hasilnya.
export async function selesaiTugas(id: number, agent: string, judul: string, ctx: KonteksTugas, hasil: string, link: string | null): Promise<string> {
  const grup = await grupTim().catch(() => null);
  const tempat: string[] = [];
  if (link) tempat.push("Link file: " + link);
  if (grup) {
    if (ctx.chatId !== grup.chat_id) {
      const k = KARYAWAN[agent];
      const nama = k ? `${k.nama} (${k.posisi})` : "Kantor AI";
      await kirimTeksKeGrup(grup.chat_id, `✅ Selesai · ${nama}: ${judul}\nDiminta: ${ctx.oleh} (lewat ${ctx.sumber})\n\n${hasil}${link && !hasil.includes(link) ? "\n\nFile: " + link : ""}`.slice(0, 3800));
    }
    tempat.push("Grup Lark " + grup.nama);
  }
  tempat.push(TEMPAT_RIWAYAT);
  await db.from("kantor_tugas").update({ status: "selesai", hasil: hasil.slice(0, 6000), link, tempat: tempat.join(" · "), selesai_at: new Date().toISOString() }).eq("id", id);
  return grup ? `Hasilnya juga sudah dikirim ke grup Lark ${grup.nama} dan tersimpan di ${TEMPAT_RIWAYAT}.` : `Hasilnya tersimpan di ${TEMPAT_RIWAYAT}.`;
}
export async function gagalTugas(id: number, alasan: string) {
  await db.from("kantor_tugas").update({ status: "gagal", hasil: alasan.slice(0, 500), selesai_at: new Date().toISOString() }).eq("id", id);
}
const ALAT_TUGAS = {
  name: "catat_tugas",
  description: "Panggil PALING AWAL kalau orang meminta TUGAS (membuat daftar, analisa, laporan, rekomendasi, file, naskah, rencana). Bukan untuk pertanyaan singkat. Tugas langsung muncul di Riwayat Hasil website dengan status Proses; jawaban akhirmu otomatis jadi hasilnya dan dikirim ke grup Lark tim.",
  input_schema: { type: "object", properties: { judul: { type: "string", description: "Judul singkat tugas, misal 'Top 50 creator Kime yang belum join'" } }, required: ["judul"] },
};

export async function tanyaClaude(konten: string | any[], lalu: any[], peminta: string | null, agentPaksa?: string, pengirim?: string, ekstra?: Ekstra | null, ctx?: KonteksTugas): Promise<{ teks: string; masuk: number; keluar: number }> {
  const teksKonten = typeof konten === "string" ? konten : konten.filter((b: any) => b.type === "text").map((b: any) => b.text).join(" ");
  const agent = (agentPaksa && KARYAWAN[agentPaksa] ? agentPaksa : null) || karyawanDisebut(teksKonten) || karyawanDisebut(lalu.map((m) => typeof m.content === "string" ? m.content : "").slice(-2).join(" "));
  const k = agent ? KARYAWAN[agent] : null;
  const awal = k ? k.nama + " (" + k.posisi + "):\n" : "";
  const tugas = { id: null as number | null, judul: "", link: null as string | null };
  try {
    const h = await jalankanClaude();
    if (tugas.id && ctx) {
      if (h.selesai) {
        const catatan = await selesaiTugas(tugas.id, agent || "kantor", tugas.judul, ctx, h.teks.slice(awal.length), tugas.link)
          .catch(async (e) => {
            console.error("selesai tugas", e);
            await db.from("kantor_tugas").update({ status: "selesai", hasil: h.teks.slice(awal.length, awal.length + 6000), link: tugas.link, tempat: TEMPAT_RIWAYAT + " (gagal kirim ke grup Lark)", selesai_at: new Date().toISOString() }).eq("id", tugas.id!);
            return `Hasilnya tersimpan di ${TEMPAT_RIWAYAT}.`;
          });
        h.teks += "\n\n" + catatan;
      }
      else await gagalTugas(tugas.id, h.teks);
    }
    return { teks: h.teks, masuk: h.masuk, keluar: h.keluar };
  } catch (e) {
    if (tugas.id) await gagalTugas(tugas.id, String((e as Error)?.message || e));
    throw e;
  }

  async function jalankanClaude(): Promise<{ teks: string; masuk: number; keluar: number; selesai: boolean }> {
  const sistem = SISTEM + (k
    ? `\n\nKAMU SEKARANG: ${k.nama}, ${k.posisi} di Kantor AI Girlhood Den (${k.gaya}). Jawab sebagai ${k.nama} (pakai "aku"). Kalau diminta membuat/menyiapkan sesuatu, kerjakan dari data lalu simpan dengan setor_hasil.`
    : `\n\nKalau orang meminta salah satu karyawan AI (Gantara, Gisella, Gregorius, Caroline, Nadine, Dante, Marco) tapi tidak menyebut namanya, cukup jawab sebagai "Kantor AI".`)
    + (pengirim ? `\n\nYang sedang bicara denganmu: ${pengirim}.` : "")
    + `\nKalau ada lampiran (gambar, PDF, spreadsheet, dokumen), baca dan pakai isinya. Lampiran spreadsheet yang berisi "Ringkasan otomatis" sudah dihitung dari SELURUH baris file (total, top per kolom, per tanggal): analisa dari situ dan sebut jumlah barisnya. Kalau yang ditanya butuh potongan yang tidak ada di ringkasan, bilang terus terang potongan apa yang belum tersedia.`;
  const alat = [...(k ? [ALAT_DATA, ALAT_FILE, ALAT_SETOR] : [ALAT_DATA, ALAT_FILE]), ...(ctx ? [ALAT_TUGAS] : []), ...(ekstra?.alat || [])];
  const sumber = agentPaksa ? "website" : "Lark";
  const pesan: any[] = [...lalu, { role: "user", content: konten }];
  let masuk = 0, keluar = 0, sudahDiringkas = false;
  for (let i = 0; i < MAKS_PUTARAN; i++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 4000, system: sistem, tools: alat, messages: pesan }),
    });
    const j = await r.json();
    if (!r.ok) { const g = "Claude API " + r.status + ": " + String(j?.error?.message || "").slice(0, 200); await peringatanSaldo(g); throw new Error(g); }
    masuk += j.usage?.input_tokens || 0; keluar += j.usage?.output_tokens || 0;
    // Jawaban kepanjangan sampai terpotong: minta ditulis ulang ringkas (sekali), jangan diam/kosong.
    if (j.stop_reason === "max_tokens" && !sudahDiringkas) {
      sudahDiringkas = true;
      const teksSaja = (j.content || []).filter((b: any) => b.type === "text" && b.text?.trim());
      pesan.push({ role: "assistant", content: teksSaja.length ? teksSaja : [{ type: "text", text: "(jawaban terpotong)" }] });
      pesan.push({ role: "user", content: "Jawabanmu terpotong karena terlalu panjang. Tulis ulang RINGKAS maksimal 15 baris. Kalau isinya daftar/tabel panjang, buat Lark Sheet dengan buat_file lalu kirim 3–5 poin terpenting + link." });
      continue;
    }
    pesan.push({ role: "assistant", content: j.content });
    const panggilan = (j.content || []).filter((b: any) => b.type === "tool_use");
    if (j.stop_reason !== "tool_use" || !panggilan.length) {
      const teks = (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
      if (!teks) throw new Error("jawaban kosong (stop_reason " + j.stop_reason + ")");
      return { teks: awal + teks, masuk, keluar, selesai: true };
    }
    const hasil = [];
    for (const p of panggilan) {
      let isi: string;
      if (p.name === "catat_tugas" && ctx) {
        if (!tugas.id) {
          tugas.judul = String(p.input?.judul || teksKonten || "Tugas").trim().slice(0, 200);
          tugas.id = await mulaiTugas(agent || "kantor", tugas.judul, ctx);
        }
        isi = tugas.id ? `TERCATAT (#${tugas.id}, status Proses). Lanjut kerjakan; jawaban akhirmu otomatis jadi hasil tugas & dikirim ke grup Lark tim.` : "Gagal mencatat tugas, lanjutkan saja kerjakan.";
      } else if (ekstra && ekstra.alat.some((a) => a.name === p.name)) isi = await ekstra.jalankan(p.name, p.input);
      else if (p.name === "setor_hasil" && agent) isi = await setorHasil(agent, p.input, sumber);
      else if (p.name === "buat_file") {
        isi = await buatFile(p.input, peminta, agent, sumber);
        const m = isi.match(/Link: (\S+)/);
        if (m) tugas.link = m[1];
      } else isi = await ambilData(p.input?.sql);
      hasil.push({ type: "tool_result", tool_use_id: p.id, content: isi });
    }
    pesan.push({ role: "user", content: hasil });
  }
  return { teks: "Pertanyaannya butuh terlalu banyak langkah. Coba dipersempit, misalnya sebut brand dan periodenya.", masuk, keluar, selesai: false };
  }
}


// Panggilan langsung ke Claude (dipakai laporan terjadwal).
// Peringatan saldo API habis: DM ke penerima di app_config 'kantor_saldo_penerima' (["ou_..."]), maksimal sekali sehari.
export async function peringatanSaldo(galat: string) {
  if (!/credit|balance|billing/i.test(galat)) return;
  try {
    const { data: cfg } = await db.from("app_config").select("value").eq("key", "kantor_saldo_penerima").maybeSingle();
    const penerima: string[] = JSON.parse(String(cfg?.value || "[]"));
    const tgl = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    const teks = "⚠️ Saldo Claude API karyawan AI habis, jadi laporan dan chat bot berhenti. Isi ulang di console.anthropic.com → Billing, lalu semuanya jalan lagi sendiri.";
    for (const id of penerima) {
      const { data: log } = await db.from("kantor_lark_log").insert({ event_id: `saldo-${tgl}-${id}`, chat_type: "p2p", sender_open_id: null, pertanyaan: "[peringatan saldo otomatis]", jawaban: teks }).select("id").maybeSingle();
      if (!log) continue;
      await larkApi("POST", "/open-apis/im/v1/messages?receive_id_type=open_id", { receive_id: id, msg_type: "text", content: JSON.stringify({ text: teks }) }).catch((e) => console.error("saldo", e));
    }
  } catch (e) { console.error("peringatan saldo", e); }
}

export async function claudeApi(body: any): Promise<any> {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL, ...body }),
  });
  const j = await r.json();
  if (!r.ok) { const g = "Claude API " + r.status + ": " + String(j?.error?.message || "").slice(0, 200); await peringatanSaldo(g); throw new Error(g); }
  return j;
}

// ===== Lark: file, grup, nama pengirim =====
export async function unduhLark(messageId: string, key: string, tipe: "image" | "file"): Promise<Uint8Array> {
  const t = await tokenLark();
  const r = await fetch(LARK + `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(key)}?type=${tipe}`, { headers: { authorization: "Bearer " + t } });
  if (!r.ok) throw new Error("unduh lampiran Lark gagal: HTTP " + r.status);
  return new Uint8Array(await r.arrayBuffer());
}
export async function namaLark(openId: string): Promise<string> {
  try {
    const d = await larkApi("GET", `/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`);
    return d.user?.name || "pengguna Lark";
  } catch { return "pengguna Lark"; }
}
export async function daftarGrup(): Promise<{ chat_id: string; nama: string }[]> {
  const d = await larkApi("GET", "/open-apis/im/v1/chats?page_size=100");
  return (d.items || []).map((x: any) => ({ chat_id: x.chat_id, nama: x.name || "(tanpa nama)" }));
}
export async function kirimTeksKeGrup(chatId: string, teks: string) {
  await larkApi("POST", "/open-apis/im/v1/messages?receive_id_type=chat_id",
    { receive_id: chatId, msg_type: "text", content: JSON.stringify({ text: teks.slice(0, 3800) }) });
}
// Kirim file (JPEG/PNG sebagai gambar, lainnya sebagai file, mis. MP4) ke grup.
export async function kirimFileKeGrup(chatId: string, nama: string, tipe: string, bytes: Uint8Array) {
  const t = await tokenLark();
  const fd = new FormData();
  let msgType: string, content: string;
  if (/^image\/(png|jpeg|gif|webp)$/.test(tipe) && bytes.length <= 10 * 1048576) {
    fd.append("image_type", "message"); fd.append("image", new Blob([bytes], { type: tipe }), nama);
    const r = await fetch(LARK + "/open-apis/im/v1/images", { method: "POST", headers: { authorization: "Bearer " + t }, body: fd });
    const j = await r.json(); if (j.code !== 0) throw new Error("upload gambar Lark gagal: " + j.code + " " + j.msg);
    msgType = "image"; content = JSON.stringify({ image_key: j.data.image_key });
  } else {
    const ext = (nama.split(".").pop() || "").toLowerCase();
    fd.append("file_type", ext === "mp4" ? "mp4" : ext === "pdf" ? "pdf" : ["doc", "docx"].includes(ext) ? "doc" : ["xls", "xlsx"].includes(ext) ? "xls" : "stream");
    fd.append("file_name", nama); fd.append("file", new Blob([bytes], { type: tipe }), nama);
    const r = await fetch(LARK + "/open-apis/im/v1/files", { method: "POST", headers: { authorization: "Bearer " + t }, body: fd });
    const j = await r.json(); if (j.code !== 0) throw new Error("upload file Lark gagal: " + j.code + " " + j.msg);
    msgType = "file"; content = JSON.stringify({ file_key: j.data.file_key });
  }
  await larkApi("POST", "/open-apis/im/v1/messages?receive_id_type=chat_id", { receive_id: chatId, msg_type: msgType, content });
}

// ===== Kuota harian per orang (50 + 15 per persetujuan CEO) =====
export async function kuota(key: string): Promise<{ pakai: number; batas: number; menunggu: boolean }> {
  const { data, error } = await db.rpc("kantor_kuota", { p_key: key });
  if (error) throw new Error("cek kuota gagal: " + error.message);
  return data;
}
export async function mintaKuota(key: string, nama: string): Promise<boolean> {
  const k = await kuota(key);
  if (k.menunggu) return false;
  const tgl = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const { error } = await db.from("kantor_requests").insert({
    id: tgl + "-kuota-" + crypto.randomUUID().slice(0, 8), agent: "sistem", untuk: "ceo", jenis: "kuota", kuota_key: key,
    pertanyaan: `${nama} sudah memakai ${k.pakai} dari ${k.batas} pesan ke karyawan AI hari ini dan minta tambahan 15 pesan. Setujui?`,
  });
  if (error) throw new Error("minta kuota gagal: " + error.message);
  return true;
}
