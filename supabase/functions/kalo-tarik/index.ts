// Tarikan otomatis Kalodata (dipanggil cron, bukan orang):
//  - produk top 100 skincare/makeup/parfum + rilis baru, tiap 3 hari  → kalo_produk (product palette)
//  - toko/brand top 100 per kategori, harian                         → kalo_toko (Pasar vs Kita)
//  - creator yang menjual brand celah terbesar + produk yang naik di TAP kita, harian → hunting (Riani & Fitri)
// Berhenti sendiri kalau saldo kredit menipis, supaya tidak habis diam-diam.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const KALO = "https://www.kalodata.com/openapi/v1";
const KEY = Deno.env.get("KALODATA_API_KEY") || "";
const DASAR = { region: "ID", language: "id-ID", currency: "IDR" };
const KATEGORI: Record<string, string> = { "848776": "Skincare", "848648": "Makeup", "856208": "Parfum" };
const KREDIT_PER_RANK = 0.1;   // per panggilan rank, sampai 100 baris
const SALDO_MINIMAL = 3;       // di bawah ini tarikan berhenti
const KELAS = {                // GMV 30 hari creator
  komunitas: { rentang: "1000000-100000000", maks: 150 },
  top_creator: { rentang: "100000000-10000000000", maks: 80 },
} as const;

let panggilan = 0;
async function kalo(path: string, body: unknown, method = "POST") {
  for (let coba = 0; coba < 4; coba++) {
    const r = await fetch(KALO + path, { method, headers: { "Content-Type": "application/json;charset=UTF-8", "secret-key": KEY }, body: method === "GET" ? undefined : JSON.stringify(body) });
    if (method === "POST") panggilan++;
    const j = await r.json().catch(() => null);
    if (r.status === 554) { await new Promise((s) => setTimeout(s, 1500 * (coba + 1))); continue; } // dipanggil terlalu cepat
    if (!r.ok || j?.success === false) throw new Error(`kalodata ${path} ${r.status} ${j?.code || ""} ${String(j?.message || "").slice(0, 120)}`);
    return j?.data;
  }
  throw new Error(`kalodata ${path} terlalu sering ditolak`);
}
const jeda = () => new Promise((s) => setTimeout(s, 1100)); // batas 10 panggilan / 10 detik
const tgl = (v: unknown) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? String(v).slice(0, 10) : null);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const handle = (v: unknown) => String(v || "").replace(/^@/, "").trim().toLowerCase();

async function catat(jenis: string, ok: boolean, pesan: string, saldo: number | null) {
  await db.from("kalo_tarik_log").insert({ jenis, panggilan, kredit: +(panggilan * KREDIT_PER_RANK).toFixed(2), ok, pesan: pesan.slice(0, 500), saldo_sisa: saldo });
}

async function tarikProduk() {
  const baris: any[] = [];
  for (const [id, nama] of Object.entries(KATEGORI)) {
    const data = await kalo("/tiktok/product/rank", { ...DASAR, date_range: "last30Day", sort_field: { field: "revenue", type: "DESC" }, page_size: 100, page_number: 1, category_ids: [id], need_extra: true });
    (data || []).forEach((p: any, i: number) => baris.push({ p, kategori_id: id, kategori: nama, peringkat: i + 1, baru: false }));
    await jeda();
  }
  // rilis baru: produk beauty yang diluncurkan < 30 hari, paling laku
  const baru = await kalo("/tiktok/product/rank", { ...DASAR, date_range: "last30Day", sort_field: { field: "revenue", type: "DESC" }, page_size: 50, page_number: 1, category_ids: Object.keys(KATEGORI), launch_date: "<30", need_extra: true });
  (baru || []).forEach((p: any, i: number) => baris.push({ p, kategori_id: null, kategori: null, peringkat: 1000 + i, baru: true }));

  const per = new Map<string, any>();
  for (const b of baris) {
    const p = b.p, idp = String(p.product_id || "");
    if (!/^\d+$/.test(idp)) continue;
    const lama = per.get(idp);
    const isi = {
      product_id: idp, nama: String(p.product_name || "").slice(0, 300), seller_id: p.seller_id ? String(p.seller_id) : null,
      seller_name: p.seller_name ? String(p.seller_name).slice(0, 200) : null,
      kategori_id: b.kategori_id ?? lama?.kategori_id ?? null, kategori: b.kategori ?? lama?.kategori ?? null,
      sub_kategori: p.ter_category?.category_name || p.sec_category?.category_name || null,
      revenue: num(p.revenue), growth: num(p.revenue_growth_rate), komisi: num(p.commission_rate), harga: num(p.unit_price),
      launch_date: tgl(p.launch_date), rilis_baru: b.baru || lama?.rilis_baru || false,
      peringkat: Math.min(b.peringkat, lama?.peringkat ?? 1e9), diambil_at: new Date().toISOString(),
    };
    per.set(idp, isi);
  }
  const isi = [...per.values()];
  if (isi.length) {
    const { error } = await db.from("kalo_produk").upsert(isi, { onConflict: "product_id" });
    if (error) throw error;
    // produk yang sudah tidak masuk daftar selama 10 hari dibuang dari palette pasar
    await db.from("kalo_produk").delete().lt("diambil_at", new Date(Date.now() - 10 * 864e5).toISOString());
  }
  return isi.length;
}

async function tarikToko() {
  const per = new Map<string, any>();
  let urut = 0;
  for (const [id, nama] of Object.entries(KATEGORI)) {
    const data = await kalo("/tiktok/shop/rank", { ...DASAR, date_range: "last30Day", sort_field: { field: "revenue", type: "DESC" }, page_size: 100, page_number: 1, category_ids: [id] });
    for (const s of data || []) {
      const sid = String(s.shop_id || "");
      if (!/^\d+$/.test(sid)) continue;
      urut++;
      const lama = per.get(sid);
      const rev = num(s.revenue) ?? 0;
      if (lama && lama.revenue >= rev) continue; // toko muncul di beberapa kategori: ambil angka terbesar
      per.set(sid, { shop_id: sid, nama: String(s.shop_name || "").slice(0, 200), kategori: nama, revenue: rev,
        affiliate_revenue: num(s.affiliate_revenue), growth: num(s.revenue_growth_rate), peringkat: lama?.peringkat ?? urut, diambil_at: new Date().toISOString() });
    }
    await jeda();
  }
  const isi = [...per.values()];
  if (isi.length) {
    const { error } = await db.from("kalo_toko").upsert(isi, { onConflict: "shop_id" });
    if (error) throw error;
    await db.from("kalo_toko").delete().lt("diambil_at", new Date(Date.now() - 3 * 864e5).toISOString());
  }
  return isi.length;
}

// Nama inti brand dari nama toko, mis. "glad2glow.indo" → "glad2glow", "SKIN1004 Official Store" → "skin1004".
function intiMerek(nama: string): string {
  return String(nama || "").toLowerCase()
    .replace(/official|store|shop|indonesia|\.indo\b|\.id\b|\bid\b/g, " ")
    .replace(/[^a-z0-9]/g, "");
}
// Akun milik brand: handle/nama memuat nama brand yang dijualnya (glad2glow_jerawat menjual toko glad2glow.indo).
function akunBrand(handle: string, nickname: string, merek?: string): boolean {
  if (!merek || merek.length < 4) return false;
  return (handle + nickname).toLowerCase().replace(/[^a-z0-9]/g, "").includes(merek);
}

async function tarikCreator() {
  const { data: sasaran, error } = await db.rpc("kalo_target_hunting", { p_toko: 6, p_produk: 4 });
  if (error) throw error;
  const sudah = new Set<string>((sasaran?.sudah || []).map((u: string) => String(u).toLowerCase()));
  const masuk: Record<string, any[]> = { komunitas: [], top_creator: [] };
  const fmt = (n: number) => (n >= 1e9 ? (n / 1e9).toFixed(1).replace(".", ",") + " M" : Math.round(n / 1e6) + " jt");
  const daftar = [
    ...(sasaran?.toko || []).map((t: any) => ({ filter: { shop_id: String(t.shop_id) }, merek: intiMerek(t.nama), alasan: `Jual ${t.nama} (celah ${fmt(Number(t.celah) || 0)} di kita)` })),
    ...(sasaran?.produk || []).map((p: any) => ({ filter: { product_id: String(p.product_id) }, alasan: `Produk sedang naik di TAP kita: ${String(p.nama || "").slice(0, 60)}` })),
  ];
  for (const s of daftar) {
    for (const [jalur, k] of Object.entries(KELAS)) {
      if (masuk[jalur].length >= k.maks) continue;
      const data = await kalo("/tiktok/creator/rank", { ...DASAR, date_range: "last30Day", sort_field: { field: "revenue", type: "DESC" }, page_size: 50, page_number: 1, revenue_range: k.rentang, creator_type: "INDEPENDENT", ...s.filter }); // tanpa akun milik brand
      for (const c of data || []) {
        const u = handle(c.creator_handle);
        if (!/^[a-z0-9._]{2,40}$/.test(u) || sudah.has(u)) continue;
        if (akunBrand(u, String(c.creator_nickname || ""), (s as any).merek)) continue; // akun toko/brand yang tetap lolos filter INDEPENDENT
        sudah.add(u);
        masuk[jalur].push({ username: u, creator_id: c.creator_id ? String(c.creator_id) : null, nickname: String(c.creator_nickname || "").slice(0, 120),
          jalur, gmv30: num(c.revenue), followers: num(c.creator_followers), alasan: s.alasan.slice(0, 200) });
        if (masuk[jalur].length >= k.maks) break;
      }
      await jeda();
    }
  }
  const isi = [...masuk.komunitas, ...masuk.top_creator];
  if (isi.length) {
    const { error: e2 } = await db.from("hunting").upsert(isi, { onConflict: "username", ignoreDuplicates: true });
    if (e2) throw e2;
  }
  return { komunitas: masuk.komunitas.length, top_creator: masuk.top_creator.length };
}

Deno.serve(async (req) => {
  const kunci = req.headers.get("x-kantor-kunci");
  const { data: ok } = kunci ? await db.rpc("kantor_cek_kunci_olah", { p_kunci: kunci }) : { data: false };
  if (ok !== true) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  panggilan = 0;
  let saldo: number | null = null;
  try {
    if (!KEY) throw new Error("KALODATA_API_KEY belum dipasang");
    saldo = num((await kalo("/credit/balance", {}, "GET"))?.totalRemain);
    if (saldo !== null && saldo < SALDO_MINIMAL) {
      await catat("lewati", false, `Saldo Kalodata tinggal ${saldo} kredit, tarikan otomatis dihentikan sampai diisi.`, saldo);
      return Response.json({ ok: false, saldo, pesan: "SALDO_MENIPIS" });
    }
    const hasil: Record<string, unknown> = {};
    // produk cukup tiap 3 hari
    const { data: terakhir } = await db.from("kalo_produk").select("diambil_at").order("diambil_at", { ascending: false }).limit(1).maybeSingle();
    const umur = terakhir ? (Date.now() - new Date(terakhir.diambil_at).getTime()) / 36e5 : 1e9;
    if (b.paksa_produk || umur > 70) hasil.produk = await tarikProduk();
    hasil.toko = await tarikToko();
    hasil.creator = await tarikCreator();
    await catat("harian", true, JSON.stringify(hasil), saldo);
    return Response.json({ ok: true, saldo, panggilan, ...hasil });
  } catch (e) {
    console.error("kalo-tarik", e);
    await catat("harian", false, String((e as Error)?.message || e), saldo);
    return Response.json({ ok: false, galat: String((e as Error)?.message || e) }, { status: 500 });
  }
});
