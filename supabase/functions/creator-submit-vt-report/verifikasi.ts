// Cek otomatis Report VT lewat API TikTok (app "Girlhood Den Creator Connect", sisi creator, read-only).
// 1) akun pemilik video = akun TikTok yang dihubungkan creator
// 2) produk yang dilaporkan ada di etalase creator dan dipasang lewat keranjang Saturnine Media
// 3) sudah ada order dari video ini
// Hanya membaca data TikTok. Yang ditulis ke database: token akses yang diperpanjang, dan PID produk
// (bila produk website belum punya PID dan cocoknya meyakinkan).
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

const APP_KEY = Deno.env.get("TIKTOK_CREATOR_COLLAB_APP_KEY");
const APP_SECRET = Deno.env.get("TIKTOK_CREATOR_COLLAB_APP_SECRET");
const HOST = "https://open-api.tiktokglobalshop.com";
const SATURNINE_PARTNER_ID = "8651388577769228033";
const BATAS_WAKTU_MS = 12000;

export type Verifikasi = {
  tersambung: boolean;
  akun: { status: "cocok" | "beda" | "tidak_terbaca"; video: string | null; terhubung: string | null };
  saturnine: { status: "ya" | "bukan_saturnine" | "tidak_ada" | "gagal"; produk: string | null; pid: string | null; pid_disimpan?: boolean };
  penjualan: { status: "ada" | "belum" | "gagal"; order: number };
  catatan?: string;
};

async function hmac(msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(APP_SECRET!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function panggil(token: string, method: string, path: string, query: Record<string, string>, body?: unknown): Promise<any> {
  const q: Record<string, string> = { ...query, app_key: APP_KEY!, timestamp: String(Math.floor(Date.now() / 1000)) };
  const bodyStr = body === undefined ? "" : JSON.stringify(body);
  const kunci = Object.keys(q).filter((k) => k !== "sign" && k !== "access_token").sort();
  q.sign = await hmac(APP_SECRET + path + kunci.map((k) => k + q[k]).join("") + bodyStr + APP_SECRET);
  const r = await fetch(HOST + path + "?" + new URLSearchParams(q).toString(), {
    method, headers: { "content-type": "application/json", "x-tts-access-token": token }, body: bodyStr || undefined,
  });
  return await r.json();
}

const kata = (s: string) => [...new Set(String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length >= 2))];

// Seberapa mirip nama produk website dengan judul produk di etalase (0..1). Brand wajib ada di judul atau nama toko.
function skor(namaProduk: string, namaBrand: string, judul: string, toko: string): number {
  const brand = kata(namaBrand)[0];
  const isi = new Set([...kata(judul), ...kata(toko)]);
  if (brand && !isi.has(brand) && !kata(toko).join("").includes(brand) && !kata(judul).join("").includes(brand)) return 0;
  const a = kata(namaProduk);
  if (!a.length) return 0;
  const b = new Set(kata(judul));
  return a.filter((w) => b.has(w)).length / a.length;
}

function lewatSaturnine(it: any): boolean {
  const p = it?.collaboration?.partner;
  return !!p && (String(p.id) === SATURNINE_PARTNER_ID || /saturnine/i.test(String(p.name || "")));
}

function cariBaris(o: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(o)) { for (const x of o) cariBaris(x, out); return out; }
  if (o && typeof o === "object") {
    const r = o as Record<string, unknown>;
    if ("content_id" in r) out.push(r);
    for (const v of Object.values(r)) if (v && typeof v === "object") cariBaris(v, out);
  }
  return out;
}

async function jalankan(db: SupabaseClient, p: Masukan, auth: any, h: Verifikasi) {
  // Token akses berlaku 7 hari; perpanjang otomatis memakai refresh token (berlaku 1 tahun).
  let token = auth.access_token as string;
  const sekarang = Math.floor(Date.now() / 1000);
  if (Number(auth.access_token_expire_in) < sekarang + 600) {
    const u = new URL("https://auth.tiktok-shops.com/api/v2/token/refresh");
    u.searchParams.set("app_key", APP_KEY!); u.searchParams.set("app_secret", APP_SECRET!);
    u.searchParams.set("refresh_token", auth.refresh_token); u.searchParams.set("grant_type", "refresh_token");
    const rj = await (await fetch(u.toString())).json();
    if (rj.code !== 0 || !rj.data) { h.catatan = "Token TikTok creator tidak bisa diperpanjang (code " + rj.code + "). Creator perlu hubungkan ulang."; return; }
    const d = rj.data;
    await db.from("creator_tiktok_collab_authorizations").update({
      access_token: d.access_token, access_token_expire_in: d.access_token_expire_in,
      refresh_token: d.refresh_token, refresh_token_expire_in: d.refresh_token_expire_in, updated_at: new Date().toISOString(),
    }).eq("open_id", auth.open_id);
    token = d.access_token;
  }

  // 1) akun
  const prof = await panggil(token, "GET", "/affiliate_creator/202405/profiles", {});
  const terhubung = prof?.code === 0 ? String(prof.data?.username || "").toLowerCase() || null : null;
  h.akun.terhubung = terhubung;
  if (terhubung && h.akun.video) h.akun.status = terhubung === h.akun.video ? "cocok" : "beda";

  // 2) etalase
  const barang: any[] = [];
  let halaman = "";
  for (let i = 0; i < 6; i++) {
    const q: Record<string, string> = { page_size: "19", origin: "SHOWCASE" };
    if (halaman) q.page_token = halaman;
    const sc = await panggil(token, "GET", "/affiliate_creator/202405/showcases/products", q);
    if (sc?.code !== 0) { if (!barang.length) { h.catatan = "Etalase TikTok tidak terbaca (code " + sc?.code + ")."; } break; }
    barang.push(...(sc.data?.products || []));
    halaman = sc.data?.next_page_token || "";
    if (!halaman) break;
  }
  if (barang.length || !h.catatan) {
    let pilih: any = null, yakin = 0, unik = false;
    if (p.pid) {
      const sama = barang.filter((it) => String(it.id) === String(p.pid));
      pilih = sama.find(lewatSaturnine) || sama[0] || null;
      yakin = pilih ? 1 : 0; unik = true;
    }
    if (!pilih) {
      const kandidat = barang.map((it) => ({ it, s: skor(p.namaProduk, p.namaBrand, String(it.title || ""), String(it.shop?.name || "")), sat: lewatSaturnine(it) }))
        .filter((x) => x.s >= 0.6)
        .sort((a, b) => (Number(b.sat) - Number(a.sat)) || (b.s - a.s));
      if (kandidat.length) {
        const top = kandidat[0];
        pilih = top.it; yakin = top.s;
        unik = kandidat.filter((x) => x.sat === top.sat && Math.abs(x.s - top.s) < 0.01 && String(x.it.id) !== String(top.it.id)).length === 0;
      }
    }
    if (pilih) {
      h.saturnine = { status: lewatSaturnine(pilih) ? "ya" : "bukan_saturnine", produk: String(pilih.title || "").slice(0, 90), pid: String(pilih.id) };
      // Isi PID produk website yang masih kosong, hanya bila cocoknya meyakinkan dan PID itu belum dipakai produk lain.
      if (!p.pid && h.saturnine.status === "ya" && unik && yakin >= 0.75) {
        const { count } = await db.from("brand_products").select("id", { count: "exact", head: true }).eq("tiktok_product_id", String(pilih.id));
        if (!count) {
          const { data: diisi } = await db.from("brand_products").update({ tiktok_product_id: String(pilih.id) })
            .eq("id", p.brandProductId).is("tiktok_product_id", null).select("id");
          if (diisi && diisi.length) h.saturnine.pid_disimpan = true;
        }
      }
    } else {
      h.saturnine = { status: "tidak_ada", produk: null, pid: null };
    }
  }

  // 3) penjualan dari video ini
  if (p.videoId) {
    const awal = Math.max(sekarang - 60 * 86400, p.sejak ? Math.floor(p.sejak.getTime() / 1000) - 86400 : sekarang - 30 * 86400);
    let jumlah = 0, ok = true;
    let hal = "";
    for (let i = 0; i < 4; i++) {
      const q: Record<string, string> = { page_size: "50" };
      if (hal) q.page_token = hal;
      const od = await panggil(token, "POST", "/affiliate_creator/202410/orders/search", q, { create_time_ge: awal, create_time_lt: sekarang });
      if (od?.code !== 0) { ok = false; break; }
      jumlah += cariBaris(od.data).filter((b) => String(b.content_id) === String(p.videoId)).length;
      hal = od.data?.next_page_token || "";
      if (!hal) break;
    }
    h.penjualan = ok ? { status: jumlah > 0 ? "ada" : "belum", order: jumlah } : { status: "gagal", order: 0 };
  }
}

export type Masukan = {
  memberId: string; pemilik: string | null; videoId: string | null; sejak: Date | null;
  brandProductId: string; namaProduk: string; namaBrand: string; pid: string;
};

// null = creator belum menghubungkan TikTok (cek lama yang dipakai).
export async function verifikasiTiktok(db: SupabaseClient, p: Masukan): Promise<Verifikasi | null> {
  if (!APP_KEY || !APP_SECRET) return null;
  const { data: auth } = await db.from("creator_tiktok_collab_authorizations")
    .select("open_id, access_token, access_token_expire_in, refresh_token")
    .eq("member_id", p.memberId).order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (!auth) return null;
  const h: Verifikasi = {
    tersambung: true,
    akun: { status: "tidak_terbaca", video: p.pemilik, terhubung: null },
    saturnine: { status: "gagal", produk: null, pid: null },
    penjualan: { status: p.videoId ? "gagal" : "belum", order: 0 },
  };
  try {
    await Promise.race([jalankan(db, p, auth, h), new Promise((r) => setTimeout(r, BATAS_WAKTU_MS))]);
  } catch (e) {
    h.catatan = "Cek TikTok gagal: " + String(e).slice(0, 160);
  }
  return h;
}

// Ringkasan satu kalimat untuk kolom link_verify_note (dibaca tim internal).
export function catatanSingkat(v: Verifikasi): string {
  const a = v.akun.status === "cocok" ? "akun cocok" : v.akun.status === "beda" ? "akun BEDA (@" + v.akun.video + " vs @" + v.akun.terhubung + ")" : "akun tidak terbaca";
  const s = v.saturnine.status === "ya" ? "produk lewat keranjang Saturnine" : v.saturnine.status === "bukan_saturnine" ? "produk ada di etalase tapi BUKAN lewat Saturnine" : v.saturnine.status === "tidak_ada" ? "produk tidak ditemukan di etalase" : "etalase tidak terbaca";
  const j = v.penjualan.status === "ada" ? v.penjualan.order + " order dari video ini" : v.penjualan.status === "belum" ? "belum ada penjualan" : "penjualan tidak terbaca";
  return "Cek TikTok: " + a + "; " + s + "; " + j + "." + (v.catatan ? " " + v.catatan : "");
}
