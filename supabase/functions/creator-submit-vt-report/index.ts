import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { verifikasiTiktok, catatanSingkat, type Verifikasi } from "./verifikasi.ts";

const supabaseAdmin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "POST, OPTIONS" };

const VT_REQUIRED: Record<string, number> = { VT: 3, VT_LIVE: 3, LIVE: 0 };
const SELF_REPORT_DAILY_CAP = 10;          // aturan lama: per produk per hari
const SELF_REPORT_DAILY_CAP_BARU = 5;      // aturan 30 Sep: per ORANG per hari, produk apa pun
const DUPE_MESSAGE = "Video ini sudah pernah dilaporkan, kak. Satu video cukup dilaporkan sekali ya 💕 Yuk kirim video yang lain.";
const BELUM_SATURNINE_MESSAGE = "Video ini belum tercatat pakai link Saturnine, kak 🙏 Coba cek etalase: kalau ada produk yang sama dua, hapus yang komisinya lebih kecil, lalu pasang ulang dari link Girlhood Den.";
const TIGA_HARI_MS = 3 * 86400000;

const THUMB_SYNC_URL = (Deno.env.get("SUPABASE_URL") || "") + "/functions/v1/sync-vt-thumbnails";
const THUMB_SYNC_TOKEN = "ghd-thumb-sync-2026";

const UA_HP = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

async function getMember(req: Request): Promise<{ id: string; nama: string; status: string; is_frozen: boolean; tiktok_profile_link: string | null } | null> {
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace("Bearer ", "").trim();
  if (!token) return null;
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: member } = await supabaseAdmin.from("members").select("id, nama, status, is_frozen, tiktok_profile_link").eq("user_id", data.user.id).maybeSingle();
  return (member as any) || null;
}

async function getActiveRulePoin(kategori: string, fallback: number): Promise<number | null> {
  const { data } = await supabaseAdmin.from("point_rules").select("poin, is_active").eq("kategori", kategori).maybeSingle();
  if (!data || !data.is_active) return null;
  return data.poin ?? fallback;
}

async function awardPoin(memberId: string, kategori: string, poin: number, deskripsi: string) {
  await supabaseAdmin.from("points_ledger").insert({ member_id: memberId, kategori, poin, deskripsi });
  await supabaseAdmin.from("notifications").insert({ kategori: "poin", member_id: memberId, detail_text: (poin > 0 ? "+" : "") + poin + " poin — " + deskripsi });
}

// aturan lama (dipakai selama saklar mati)
function isEventDateLama(d: Date): boolean {
  const day = d.getDate();
  const month = d.getMonth() + 1;
  if (day >= 25 && day <= 30) return true;
  if (month >= 1 && month <= 12) {
    const kembar = new Date(d.getFullYear(), month - 1, month);
    const diffDays = Math.round((d.getTime() - kembar.getTime()) / 86400000);
    if (Math.abs(diffDays) <= 3) return true;
  }
  return false;
}

function todayJakartaRange(): { start: string, end: string } {
  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const start = new Date(todayStr + "T00:00:00+07:00").toISOString();
  const end = new Date(todayStr + "T23:59:59+07:00").toISOString();
  return { start, end };
}
// ===== Aturan 30 Sep (aktif hanya kalau app_config.aturan_30sep = 'on') =====
async function aturanBaru(): Promise<boolean> {
  const { data } = await supabaseAdmin.from("app_config").select("value").eq("key", "aturan_30sep").maybeSingle();
  return data?.value === "on";
}
function jakartaYMD(d = new Date()): { y: number; m: number; d: number } {
  const s = d.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const [y, m, dd] = s.split("-").map(Number);
  return { y, m, d: dd };
}
function awalBulanJakartaISO(): string {
  const { y, m } = jakartaYMD();
  return new Date(y + "-" + String(m).padStart(2, "0") + "-01T00:00:00+07:00").toISOString();
}
// Payday: tanggal 25-28 (WIB)
function isPayday(now = new Date()): boolean {
  const { d } = jakartaYMD(now);
  return d >= 25 && d <= 28;
}
// Tanggal kembar (1/1, 2/2, ... 12/12) +- 2 hari (WIB)
function isTanggalKembar(now = new Date()): boolean {
  const { y, m, d } = jakartaYMD(now);
  const hariIni = Date.UTC(y, m - 1, d);
  for (const off of [-1, 0, 1]) {
    let bulan = m + off, tahun = y;
    if (bulan < 1) { bulan = 12; tahun -= 1; }
    if (bulan > 12) { bulan = 1; tahun += 1; }
    const kembar = Date.UTC(tahun, bulan - 1, bulan);
    if (Math.abs(Math.round((hariIni - kembar) / 86400000)) <= 2) return true;
  }
  return false;
}
const KATEGORI_NON_GMV = ["report_vt", "event_post", "tanggal_kembar"];
const BATAS_NON_GMV_BULANAN = 60;
async function sisaKuotaNonGmv(memberId: string): Promise<number> {
  const { data } = await supabaseAdmin.from("points_ledger").select("poin")
    .eq("member_id", memberId).in("kategori", KATEGORI_NON_GMV).gte("created_at", awalBulanJakartaISO());
  const terpakai = (data || []).reduce((s: number, r: any) => s + (r.poin || 0), 0);
  return Math.max(0, BATAS_NON_GMV_BULANAN - terpakai);
}
// Beri poin non-GMV dengan batas 60/bulan. Mengembalikan poin yang benar-benar masuk.
async function awardPoinBerbatas(memberId: string, kategori: string, poin: number, deskripsi: string): Promise<number> {
  const sisa = await sisaKuotaNonGmv(memberId);
  const masuk = Math.min(poin, sisa);
  if (masuk <= 0) return 0;
  await awardPoin(memberId, kategori, masuk, deskripsi + (masuk < poin ? " (sisa batas bulanan)" : ""));
  return masuk;
}

// Tanggal paket ini diterima creator: konfirmasi terima PERTAMA setelah paket ini dikirim
// (atau setelah request dibuat bila tanggal kirim tidak tercatat). Konfirmasi paket lama dari brand yang sama tidak dipakai.
async function tanggalTerimaPaket(memberId: string, brandId: string, requestId: string, requestedAt: string | null): Promise<string | null> {
  const { data: lg } = await supabaseAdmin.from("logistics").select("confirmed_at").eq("sample_request_id", requestId).maybeSingle();
  const sejak = lg?.confirmed_at || requestedAt;
  let q = supabaseAdmin.from("delivery_confirmations").select("confirmed_at").eq("member_id", memberId).eq("brand_id", brandId);
  if (sejak) q = q.gte("confirmed_at", new Date(new Date(sejak).getTime() - 60000).toISOString());
  const { data } = await q.order("confirmed_at", { ascending: true }).limit(1).maybeSingle();
  return data?.confirmed_at || null;
}

// ===== Tanggal posting video: dibaca dari ID video TikTok (32 bit teratas = detik Unix). Tanpa API. =====
const OEMBED_UA = "Mozilla/5.0 (compatible; GirlhoodDenBot/1.0)";
type InfoVideo = { status: "ok" | "invalid" | "unknown"; id: string | null; postedAt: Date | null; note: string };
function idDariUrl(u: string): string | null {
  const m = String(u).match(/\/(?:video|photo)\/(\d{15,20})/);
  return m ? m[1] : null;
}
function tanggalDariId(id: string): Date | null {
  try {
    const detik = Number(BigInt(id) >> 32n);
    if (!Number.isFinite(detik) || detik < 1451606400 || detik > Date.now() / 1000 + 86400) return null;
    return new Date(detik * 1000);
  } catch { return null; }
}
async function bacaVideo(videoUrl: string): Promise<InfoVideo> {
  const u = String(videoUrl).trim();
  if (!/^https?:\/\/([a-z0-9-]+\.)*tiktok\.com\//i.test(u)) {
    return { status: "invalid", id: null, postedAt: null, note: "bukan link tiktok" };
  }
  let id = idDariUrl(u);
  if (!id) {
    try {
      const res = await fetch("https://www.tiktok.com/oembed?url=" + encodeURIComponent(u), { headers: { "User-Agent": OEMBED_UA } });
      if (res.status === 400 || res.status === 404) return { status: "invalid", id: null, postedAt: null, note: "oembed http " + res.status };
      if (!res.ok) return { status: "unknown", id: null, postedAt: null, note: "oembed http " + res.status };
      const raw = await res.text();
      const m = raw.match(/"embed_product_id"\s*:\s*"?(\d{15,20})/);
      if (!m) return { status: "unknown", id: null, postedAt: null, note: "id video tidak ada di oembed" };
      id = m[1];
    } catch (e) {
      return { status: "unknown", id: null, postedAt: null, note: "oembed error: " + String(e) };
    }
  }
  const postedAt = tanggalDariId(id);
  if (!postedAt) return { status: "unknown", id, postedAt: null, note: "id video tidak bisa dibaca tanggalnya" };
  return { status: "ok", id, postedAt, note: "" };
}
// Username pemilik video dari alamat lengkap (membuka link pendek vt.tiktok.com bila perlu).
async function pemilikVideo(videoUrl: string): Promise<string | null> {
  let url = String(videoUrl).trim();
  for (let i = 0; i < 4; i++) {
    const m = url.match(/tiktok\.com\/@([^/?#]+)\/(?:video|photo)\//i);
    if (m) return decodeURIComponent(m[1]).toLowerCase();
    try {
      const r = await fetch(url, { redirect: "manual", headers: { "User-Agent": UA_HP } });
      const lok = r.headers.get("location");
      await r.body?.cancel();
      if (!lok) return null;
      url = new URL(lok, url).toString();
    } catch { return null; }
  }
  return null;
}
function usernameDariProfil(link: string | null | undefined): string | null {
  const m = String(link || "").match(/@([A-Za-z0-9._]+)/);
  return m ? m[1].toLowerCase() : null;
}
function ymdJakarta(d: Date): string { return d.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }); }
function tglIndo(ymd: string): string {
  const b = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const [y, m, d] = ymd.split("-").map(Number);
  return d + " " + b[m - 1] + " " + y;
}

async function runThumbSyncInBackground(vtReportId: string) {
  try {
    await fetch(THUMB_SYNC_URL, { method: "POST", headers: { "Content-Type": "application/json", "x-sync-token": THUMB_SYNC_TOKEN }, body: JSON.stringify({ reportId: vtReportId }) });
  } catch (_e) { /* thumbnail bukan hal kritis */ }
}

// Request SOW ini barangnya sudah dikirim brand? (satu-satunya pekerjaan yang boleh diselesaikan akun beku)
async function barangSudahDikirim(requestId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from("logistics").select("id").eq("sample_request_id", requestId).eq("sudah_dikirim", true).limit(1);
  return !!(data && data.length);
}

// Untuk akun beku: masih ada utang video untuk barang yang sudah dikirim?
async function masihAdaUtang(memberId: string): Promise<boolean> {
  const { data: rows } = await supabaseAdmin.from("sample_requests").select("id, tipe_sow_dipilih").eq("member_id", memberId).eq("status", "approved").eq("sumber", "sow");
  for (const r of rows || []) {
    const wajib = VT_REQUIRED[r.tipe_sow_dipilih] ?? 0;
    if (wajib === 0) continue;
    if (!(await barangSudahDikirim(r.id))) continue;
    const { count } = await supabaseAdmin.from("vt_reports").select("id", { count: "exact", head: true }).eq("sample_request_id", r.id).eq("status", "approved");
    if ((count || 0) < wajib) return true;
  }
  return false;
}

async function kabariInternalUtangSelesai(member: { id: string; nama: string }) {
  const { data: sudah } = await supabaseAdmin.from("notifications").select("id").eq("member_id", member.id).eq("kategori", "utang_selesai").limit(1);
  if (sudah && sudah.length) return;
  await supabaseAdmin.from("notifications").insert({
    kategori: "utang_selesai", member_id: member.id, audience: ["internal"],
    detail_text: "Creator beku " + member.nama + " sudah menyelesaikan semua video untuk barang yang dikirim brand. Akun siap ditutup."
  });
}

// ===== Aturan link Saturnine (4 Okt 2026): poin hanya untuk laporan yang terbukti memakai keranjang link Saturnine =====
type Hak = { kategori: string; poin: number; deskripsi: string; berbatas: boolean; label: string };
// Beri poin bila link Saturnine sudah terbukti, tahan bila belum, serahkan ke internal bila mencurigakan.
async function beriAtauTahan(vtId: string, memberId: string, hak: Hak[], curiga: string | null): Promise<{ pesan: string[]; lolos: boolean }> {
  const pesan: string[] = [];
  let status = "belum", info = "";
  if (!curiga) {
    const { data } = await supabaseAdmin.rpc("cek_saturnine_laporan", { p_vt: vtId });
    status = (data && data[0]?.status) || "belum"; info = (data && data[0]?.info) || "";
  }
  if (!curiga && status === "ya") {
    for (const h of hak) {
      const m = h.berbatas ? await awardPoinBerbatas(memberId, h.kategori, h.poin, h.deskripsi) : (await awardPoin(memberId, h.kategori, h.poin, h.deskripsi), h.poin);
      if (m) pesan.push("+" + m + " poin (" + h.label + ")");
    }
    await supabaseAdmin.from("poin_tertahan").insert({ member_id: memberId, vt_report_id: vtId, kategori: "cek_saturnine", poin: 0, deskripsi: "Penanda cek link Saturnine", berbatas: false, status: "diberikan", alasan: info, dicek_at: new Date().toISOString(), selesai_at: new Date().toISOString() });
    return { pesan, lolos: true };
  }
  const st = curiga ? "perlu_cek" : "menunggu";
  const baris = hak.map((h) => ({ member_id: memberId, vt_report_id: vtId, kategori: h.kategori, poin: h.poin, deskripsi: h.deskripsi, berbatas: h.berbatas, status: st, alasan: curiga || info }));
  // Penanda wajib: laporan tetap dicek link Saturnine-nya walau tidak ada poin (misalnya video wajib SOW).
  baris.push({ member_id: memberId, vt_report_id: vtId, kategori: "cek_saturnine", poin: 0, deskripsi: "Penanda cek link Saturnine", berbatas: false, status: st, alasan: curiga || info });
  await supabaseAdmin.from("poin_tertahan").insert(baris);
  for (const h of hak) pesan.push("+" + h.poin + " poin (" + h.label + ") masuk setelah " + (curiga ? "dicek tim" : "data TikTok masuk"));
  return { pesan, lolos: false };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const member = await getMember(req);
    if (!member) return json({ valid: false, error: "Sesi tidak valid, login ulang." }, 401);
    const memberId = member.id;
    const baru = await aturanBaru();

    const body = await req.json();
    const { requestId, videoUrl } = body;
    if (!requestId || !videoUrl) return json({ valid: false, error: "requestId dan videoUrl wajib diisi." }, 400);

    const { data: sr, error: srErr } = await supabaseAdmin.from("sample_requests")
      .select("id, member_id, status, sumber, tipe_sow_dipilih, requested_at, brand_product_id, brand_products(brand_id, nama_produk, tiktok_product_id, brands(nama_brand))")
      .eq("id", requestId).maybeSingle();
    if (srErr || !sr || sr.member_id !== memberId || sr.status !== "approved") {
      return json({ valid: false, error: "Request sample tidak ditemukan atau bukan milik kamu." }, 400);
    }

    // Aturan 30 Sep: akun tidak aktif ditolak total; akun beku hanya boleh menyelesaikan barang yang sudah dikirim brand.
    if (baru) {
      if (member.status !== "verified") return json({ valid: false, errorType: "nonaktif", error: "Akun kamu sudah tidak aktif." }, 403);
      if (member.is_frozen) {
        const boleh = sr.sumber === "sow" && await barangSudahDikirim(requestId);
        if (!boleh) return json({ valid: false, errorType: "frozen", error: "Akun kamu sedang dibekukan. Kamu hanya bisa menyelesaikan video untuk barang yang sudah dikirim brand." }, 403);
      }
    }

    const { data: dupe } = await supabaseAdmin.from("vt_reports").select("id").eq("video_url", videoUrl).limit(1).maybeSingle();
    if (dupe) return json({ valid: false, errorType: "duplicate", error: DUPE_MESSAGE }, 400);

    const { data: selfReport } = await supabaseAdmin.from("self_reported_products")
      .select("id").eq("sample_request_id", requestId).eq("status", "approved").maybeSingle();
    const isSelfReport = !!selfReport;

    if (isSelfReport) {
      const { start, end } = todayJakartaRange();
      if (baru) {
        const { count: hariIni } = await supabaseAdmin.from("vt_reports")
          .select("id, sample_requests!inner(member_id, sumber)", { count: "exact", head: true })
          .eq("sample_requests.member_id", memberId).eq("sample_requests.sumber", "self_report")
          .gte("submitted_at", start).lte("submitted_at", end);
        if ((hariIni || 0) >= SELF_REPORT_DAILY_CAP_BARU) {
          return json({ valid: false, errorType: "daily_cap", error: "Hari ini kamu sudah kirim " + SELF_REPORT_DAILY_CAP_BARU + " video dari produk milikmu sendiri, kak. Batasnya 5 video per hari, lanjut besok ya 💕" }, 400);
        }
      } else {
        const { count: todayCount } = await supabaseAdmin.from("vt_reports")
          .select("id", { count: "exact", head: true }).eq("sample_request_id", requestId)
          .gte("submitted_at", start).lte("submitted_at", end);
        if ((todayCount || 0) >= SELF_REPORT_DAILY_CAP) {
          return json({ valid: false, errorType: "daily_cap", error: "Kamu udah kirim " + SELF_REPORT_DAILY_CAP + " VT buat produk ini hari ini. Lanjut besok ya 💕" }, 400);
        }
      }
    }

    const brandId = (sr as any).brand_products?.brand_id;
    const brandName = (sr as any).brand_products?.brands?.nama_brand || "-";
    const produkName = (sr as any).brand_products?.nama_produk || "-";
    const tiktokProductId = (sr as any).brand_products?.tiktok_product_id || "";

    // ===== Cek link & tanggal posting video (otomatis, tanpa API) =====
    const info = await bacaVideo(videoUrl);
    if (info.status === "invalid") {
      return json({ valid: false, errorType: "cant_verify", error: "Link ini belum bisa kami buka, kak. Salin ulang link dari tombol Share di video kamu, lalu tempel lagi ya." }, 400);
    }

    // ===== Dicek sebelum disimpan (24 Des 2026): tidak ada laporan yang disimpan lalu ditolak =====
    // 1) Video untuk sampel harus diposting setelah request sampel. Self report: umur video berapa pun boleh.
    if (info.status === "ok" && info.postedAt && !isSelfReport && baru && sr.requested_at && info.postedAt < new Date(sr.requested_at)) {
      const tglReq = tglIndo(ymdJakarta(new Date(sr.requested_at)));
      return json({ valid: false, errorType: "old_video", error: "Video ini diposting sebelum kamu request sampel (" + tglReq + "), kak. Untuk sampel, pakai video baru ya 💕 Kalau ini produk yang kamu beli sendiri, kirim lewat Self Report." }, 400);
    }
    // 2) Duplikat: video yang sama sudah dilaporkan untuk produk yang sama, atau oleh creator lain
    if (baru && info.id) {
      const { data: lain } = await supabaseAdmin.from("vt_reports").select("id, status, sample_requests!inner(member_id, brand_product_id)")
        .eq("oembed_video_id", info.id).neq("status", "rejected").limit(20);
      const ganda = (lain || []).some((x: any) => x.sample_requests?.member_id !== memberId || x.sample_requests?.brand_product_id === sr.brand_product_id);
      if (ganda) return json({ valid: false, errorType: "duplicate", error: DUPE_MESSAGE }, 400);
    }

    // ===== Mencurigakan: masuk antrean Verifikasi VT, poin menunggu keputusan internal =====
    // Creator yang sudah menghubungkan TikTok dicek lewat API TikTok (akun, keranjang Saturnine, penjualan).
    let curiga: string | null = null;
    let pemilik: string | null = null;
    let vk: Verifikasi | null = null;
    if (baru) {
      pemilik = await pemilikVideo(videoUrl);
      vk = await verifikasiTiktok(supabaseAdmin, {
        memberId, pemilik, videoId: info.id, sejak: info.postedAt,
        brandProductId: sr.brand_product_id, namaProduk: produkName, namaBrand: brandName, pid: tiktokProductId,
      });
      const akunTerdaftar = (vk && vk.akun.terhubung) || usernameDariProfil(member.tiktok_profile_link);
      if (pemilik && akunTerdaftar && pemilik !== akunTerdaftar) curiga = "Video dari akun @" + pemilik + ", akun terdaftar @" + akunTerdaftar + ". Cek dulu, kalau itu akun keduanya boleh disetujui.";
      else if (vk && vk.saturnine.status === "ya") curiga = null;
      else if (vk && vk.saturnine.status === "bukan_saturnine") curiga = "Cek TikTok: produk ini ada di etalase creator, tapi BUKAN lewat keranjang Saturnine.";
      else if (vk && vk.saturnine.status === "tidak_ada") curiga = "Cek TikTok: produk ini tidak ditemukan di etalase creator (bisa jadi namanya beda). Cek keranjang di videonya.";
      else if (!tiktokProductId) curiga = "Produk belum terdata di TikTok, jadi link Saturnine tidak bisa dicek otomatis. Cek keranjang di videonya.";

      // 3) Video 3 hari ke atas: data TikTok sudah pasti masuk, jadi dicek di sini. Belum tercatat Saturnine = tidak bisa dikirim.
      const sudahTigaHari = info.postedAt && (Date.now() - info.postedAt.getTime() >= TIGA_HARI_MS);
      if (sudahTigaHari && tiktokProductId && !(vk && vk.saturnine.status === "ya") && !(pemilik && akunTerdaftar && pemilik !== akunTerdaftar)) {
        const { data: ck } = await supabaseAdmin.rpc("cek_saturnine_kirim", { p_member: memberId, p_brand_product: sr.brand_product_id, p_video_id: info.id });
        if (ck && ck[0]?.status === "tidak") return json({ valid: false, errorType: "belum_saturnine", error: BELUM_SATURNINE_MESSAGE }, 400);
      }
    }

    // Lolos -> langsung disetujui. Mencurigakan -> menunggu di Verifikasi VT. Aturan lama: produk sendiri menunggu.
    const statusLaporan = curiga ? "pending" : ((baru || !isSelfReport) ? "approved" : "pending");
    const sekarangIso = new Date().toISOString();
    const { data: insertedRow, error: insErr } = await supabaseAdmin.from("vt_reports").insert({
      sample_request_id: requestId, video_url: videoUrl, status: statusLaporan,
      oembed_video_id: info.id, video_posted_at: info.postedAt ? info.postedAt.toISOString() : null,
      oembed_author: pemilik, oembed_author_checked_at: pemilik ? sekarangIso : null,
      verifikasi_tiktok: vk, verifikasi_tiktok_at: vk ? sekarangIso : null,
      link_verified: vk ? (vk.saturnine.status === "ya" ? true : (vk.saturnine.status === "gagal" ? null : false)) : null,
      link_verify_note: vk ? catatanSingkat(vk) : (baru ? "Creator belum menghubungkan TikTok untuk cek otomatis." : null),
      link_verified_at: vk ? sekarangIso : null
    }).select("id").maybeSingle();
    if (insErr) {
      if ((insErr as any).code === "23505") return json({ valid: false, errorType: "duplicate", error: DUPE_MESSAGE }, 400);
      return json({ valid: false, error: "VT belum tersimpan, coba kirim lagi ya kak. (" + insErr.message + ")" }, 400);
    }

    if (insertedRow?.id) {
      const bgPromise = runThumbSyncInBackground(insertedRow.id);
      // @ts-ignore
      if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) { /* @ts-ignore */ EdgeRuntime.waitUntil(bgPromise); }
    }

    if (baru) {
      const hak: Hak[] = [];
      let totalVt = 0, required = 0;
      if (isSelfReport) {
        // Produk sendiri: setiap video dapat poin, semuanya dalam batas 60 poin/bulan.
        const pv = await getActiveRulePoin("report_vt", 3);
        if (pv) hak.push({ kategori: "report_vt", poin: pv, deskripsi: "Video produk milik sendiri — " + brandName, berbatas: true, label: "video" });
      } else {
        const { count } = await supabaseAdmin.from("vt_reports").select("id", { count: "exact", head: true }).eq("sample_request_id", requestId).eq("status", "approved");
        totalVt = count || 0;
        required = VT_REQUIRED[sr.tipe_sow_dipilih] ?? 0;
        if (!curiga && totalVt > required) {
          const p = await getActiveRulePoin("report_vt", 3);
          if (p) hak.push({ kategori: "report_vt", poin: p, deskripsi: "Video tambahan — " + brandName, berbatas: true, label: "video tambahan" });
        }
        // Bonus tuntas: 3 video selesai paling lambat 3 hari sejak PAKET INI dikonfirmasi diterima.
        if (!curiga && required > 0 && totalVt === required && brandId) {
          const diterima = await tanggalTerimaPaket(memberId, brandId, requestId, sr.requested_at);
          if (diterima) {
            const deadline = new Date(diterima); deadline.setDate(deadline.getDate() + 3);
            if (new Date() <= deadline) {
              const p = await getActiveRulePoin("sow_tuntas", 25);
              if (p) hak.push({ kategori: "sow_tuntas", poin: p, deskripsi: "Tuntas tepat waktu (3 video dalam 3 hari) — " + brandName, berbatas: false, label: "tuntas tepat waktu" });
            }
          }
        }
        // Request Sample yang mencurigakan: poin video tambahan dihitung saat internal menyetujui (seperti video lain).
        if (curiga) {
          const p = await getActiveRulePoin("report_vt", 3);
          if (p && totalVt + 1 > required) hak.push({ kategori: "report_vt", poin: p, deskripsi: "Video tambahan — " + brandName, berbatas: true, label: "video tambahan" });
        }
      }
      if (isPayday()) {
        const p = await getActiveRulePoin("event_post", 5);
        if (p) hak.push({ kategori: "event_post", poin: p, deskripsi: "Posting saat payday — " + brandName, berbatas: true, label: "payday" });
      }
      if (isTanggalKembar()) {
        const p = await getActiveRulePoin("tanggal_kembar", 5);
        if (p) hak.push({ kategori: "tanggal_kembar", poin: p, deskripsi: "Posting di tanggal kembar — " + brandName, berbatas: true, label: "tanggal kembar" });
      }
      const hasil = insertedRow?.id ? await beriAtauTahan(insertedRow.id, memberId, hak, curiga) : { pesan: [], lolos: false };
      const bonuses = hasil.pesan;
      if (!isSelfReport && member.is_frozen && !(await masihAdaUtang(memberId))) await kabariInternalUtangSelesai(member);
      if (curiga) return json({ valid: true, totalVt, required, bonuses, verifikasi: vk, pendingReview: true, message: "VT kamu sudah masuk, kak 💕 Tim kami cek sebentar ya, poin masuk setelah disetujui." });
      if (hasil.lolos) return json({ valid: true, totalVt, required, bonuses, verifikasi: vk, lolos: true, message: "Yeay, VT kamu sudah masuk ✨ Videonya sudah tercatat pakai link Saturnine. Makasih kak 💕" });
      return json({ valid: true, totalVt, required, bonuses, verifikasi: vk, menunggu: true, message: "VT kamu sudah kami terima, kak 💕 Data TikTok biasanya masuk 1–3 hari. Nanti kami cek otomatis, kakak nggak perlu lapor ulang." });
    }

    // ===== aturan lama (saklar mati) =====
    if (isSelfReport) {
      return json({ valid: true, pendingReview: true, message: "Video kamu sudah masuk dan sedang dicek tim. Poin masuk setelah disetujui." });
    }
    const bonuses: string[] = [];
    const { count } = await supabaseAdmin.from("vt_reports").select("id", { count: "exact", head: true }).eq("sample_request_id", requestId).eq("status", "approved");
    const totalVt = count || 0;
    const required = VT_REQUIRED[sr.tipe_sow_dipilih] ?? 0;
    if (totalVt > required) {
      const poin = await getActiveRulePoin("report_vt", 10);
      if (poin !== null) { await awardPoin(memberId, "report_vt", poin, "Report VT melebihi SOW — " + brandName); bonuses.push("+" + poin + " poin (VT melebihi SOW)"); }
    }
    if (isEventDateLama(new Date())) {
      const poin = await getActiveRulePoin("event_post", 5);
      if (poin !== null) { await awardPoin(memberId, "event_post", poin, "Posting saat event — " + brandName); bonuses.push("+" + poin + " poin (posting saat event)"); }
    }
    if (required > 0 && totalVt === required && brandId) {
      const diterima = await tanggalTerimaPaket(memberId, brandId, requestId, sr.requested_at);
      if (diterima) {
        const anchor = new Date(diterima);
        const deadline = new Date(anchor); deadline.setDate(deadline.getDate() + 3);
        const onTime = new Date() <= deadline;
        const { data: streakRow } = await supabaseAdmin.from("creator_sow_streak").select("streak_count").eq("member_id", memberId).maybeSingle();
        let streak = streakRow?.streak_count || 0;
        if (onTime) {
          streak += 1;
          if (streak >= 3) {
            const poin = await getActiveRulePoin("sow_tuntas", 25);
            if (poin !== null) { await awardPoin(memberId, "sow_tuntas", poin, "Tuntas 3 SOW berturut-turut tepat waktu"); bonuses.push("+" + poin + " poin (tuntas 3 SOW berturut-turut)"); }
            streak = 0;
          }
        } else { streak = 0; }
        await supabaseAdmin.from("creator_sow_streak").upsert({ member_id: memberId, streak_count: streak, updated_at: new Date().toISOString() });
      }
    }
    return json({ valid: true, totalVt, required, bonuses });
  } catch (e) {
    return json({ valid: false, error: "Ada gangguan, coba kirim lagi ya kak. (" + String(e) + ")" }, 400);
  }
});
