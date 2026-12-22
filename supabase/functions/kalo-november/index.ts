// Tarikan sekali jalan: GMV total November 2026 + top 10 produk November untuk 636 creator pegangan KOL.
// Dipanggil dari database (x-kantor-kunci). Berjalan berantai: satu batch selesai, baru memanggil batch berikutnya,
// jadi tidak pernah ada dua tarikan bersamaan. Berhenti sendiri kalau semua selesai atau saldo < 5 kredit.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const KALO = "https://www.kalodata.com/openapi/v1";
const KEY = Deno.env.get("KALODATA_API_KEY") || "";
const DASAR = { region: "ID", language: "id-ID", currency: "IDR", date_range: "2026-11" };
const PERIODE = "2026-11";
const SALDO_MINIMAL = 5;
const PER_BATCH = 25;
let panggilan = 0;

async function kalo(path: string, body: unknown, method = "POST") {
  for (let coba = 0; coba < 4; coba++) {
    const r = await fetch(KALO + path, { method, headers: { "Content-Type": "application/json;charset=UTF-8", "secret-key": KEY }, body: method === "GET" ? undefined : JSON.stringify(body) });
    if (method === "POST") panggilan++;
    const j = await r.json().catch(() => null);
    if (r.status === 554 || r.status >= 500) { await new Promise((s) => setTimeout(s, 1500 * (coba + 1))); continue; }
    if (r.ok && /not found/i.test(String(j?.message || ""))) return [];
    if (!r.ok || j?.success === false) throw new Error(`kalodata ${path} ${r.status} ${j?.code || ""} ${String(j?.message || "").slice(0, 160)}`);
    return j?.data;
  }
  throw new Error("terlalu sering ditolak");
}
const jeda = () => new Promise((s) => setTimeout(s, 1100));
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const handle = (v: unknown) => String(v || "").replace(/^@/, "").trim().toLowerCase();
const sah = (u: string) => /^[a-z0-9._]{2,40}$/.test(u);

async function sisa(): Promise<string[]> {
  const [{ data: peg }, { data: sudah }] = await Promise.all([
    db.from("kantor_pemegang").select("username"),
    db.from("kalo_creator_total").select("username").eq("periode", PERIODE),
  ]);
  const done = new Set((sudah || []).map((r: any) => r.username));
  return [...new Set((peg || []).map((r: any) => handle(r.username)))].filter((u) => sah(u) && !done.has(u)).sort();
}

Deno.serve(async (req) => {
  const kunci = req.headers.get("x-kantor-kunci");
  const { data: ok } = kunci ? await db.rpc("kantor_cek_kunci_olah", { p_kunci: kunci }) : { data: false };
  if (ok !== true) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  panggilan = 0;
  let saldo: number | null = null, diproses = 0, ketemu = 0;
  try {
    saldo = num((await kalo("/credit/balance", {}, "GET"))?.totalRemain);
    const antre = b.usernames ? (b.usernames as string[]).map(handle).filter(sah) : (await sisa()).slice(0, PER_BATCH);
    if (!antre.length) { await catat(true, "selesai, tidak ada sisa"); return Response.json({ ok: true, selesai: true, saldo }); }
    if (saldo !== null && saldo < SALDO_MINIMAL + antre.length * 0.2) { await catat(false, `berhenti: saldo ${saldo} kurang`); return Response.json({ ok: false, pesan: "SALDO_KURANG", saldo }); }
    for (const u of antre) {
      const d = await kalo("/tiktok/creator/rank", { ...DASAR, sort_field: { field: "revenue", type: "DESC" }, page_size: 10, page_number: 1, keyword: u });
      await jeda();
      const c = (d || []).find((x: any) => handle(x.creator_handle) === u);
      const gmv = c ? num(c.revenue) : 0;
      const { error } = await db.from("kalo_creator_total").upsert(c
        ? { username: u, periode: PERIODE, ketemu: true, creator_id: c.creator_id ? String(c.creator_id) : null, nickname: String(c.creator_nickname || "").slice(0, 120), gmv, gmv_video: num(c.video_revenue), gmv_live: num(c.live_revenue), followers: num(c.creator_followers), diambil_at: new Date().toISOString() }
        : { username: u, periode: PERIODE, ketemu: false, gmv: 0, diambil_at: new Date().toISOString() }, { onConflict: "username,periode" });
      if (error) throw error;
      if (c?.creator_id && (gmv || 0) > 0) {
        const p = await kalo("/tiktok/product/rank", { ...DASAR, sort_field: { field: "revenue", type: "DESC" }, page_size: 10, page_number: 1, creator_id: String(c.creator_id) });
        await jeda();
        const isi = (p || []).slice(0, 10).map((x: any, i: number) => ({ username: u, periode: PERIODE, urut: i + 1, product_id: x.product_id ? String(x.product_id) : null, nama: String(x.product_name || "").slice(0, 200), toko: String(x.seller_name || "").slice(0, 120), gmv: num(x.revenue), terjual: num(x.sales_volumn), kategori: [x.pri_category, x.sec_category].map((k: any) => (k && typeof k === "object" ? (k.name || k.category_name || k.label || Object.values(k).find((v: any) => typeof v === "string" && isNaN(Number(v))) || "") : k)).filter(Boolean).join(" > ").slice(0, 120), diambil_at: new Date().toISOString() }));
        if (isi.length) { const { error: e2 } = await db.from("kalo_creator_produk").upsert(isi, { onConflict: "username,periode,urut" }); if (e2) throw e2; }
      }
      diproses++; if (c) ketemu++;
    }
    await catat(true, `diproses ${diproses}, ketemu ${ketemu}`);
    // lanjut ke batch berikutnya, hanya kalau dipanggil tanpa daftar khusus (mode berantai)
    if (!b.usernames && b.berantai) {
      EdgeRuntime.waitUntil(fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/kalo-november", { method: "POST", headers: { "content-type": "application/json", "x-kantor-kunci": kunci! }, body: JSON.stringify({ berantai: true }) }));
    }
    return Response.json({ ok: true, diproses, ketemu, panggilan, saldo });
  } catch (e) {
    const pesan = String((e as Error)?.message || e);
    await catat(false, `diproses ${diproses}: ${pesan}`);
    return Response.json({ ok: false, galat: pesan, diproses }, { status: 500 });
  }
  async function catat(berhasil: boolean, pesan: string) {
    await db.from("kalo_tarik_log").insert({ jenis: "november", panggilan, kredit: +(panggilan * 0.1).toFixed(2), ok: berhasil, pesan: pesan.slice(0, 500), saldo_sisa: saldo });
  }
});
