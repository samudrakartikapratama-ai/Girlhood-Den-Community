// GMV total creator pegangan dari Kalodata (30 hari terakhir), untuk dibandingkan dengan GMV lewat link Saturnine (celah).
// Dipanggil dari database (x-kantor-kunci), bukan dari browser. 0,1 kredit per creator.
//  body: { usernames: ["a","b",...] }  (maks 90 per panggilan, supaya selesai < 150 detik)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const KALO = "https://www.kalodata.com/openapi/v1";
const KEY = Deno.env.get("KALODATA_API_KEY") || "";
const DASAR = { region: "ID", language: "id-ID", currency: "IDR", date_range: "last30Day" };
const SALDO_MINIMAL = 3;
const KATEGORI_BEAUTY = ["848776", "848648", "856208"]; // Skincare, Makeup, Parfum

let panggilan = 0;

async function kalo(path: string, body: unknown, method = "POST") {
  for (let coba = 0; coba < 4; coba++) {
    const r = await fetch(KALO + path, { method, headers: { "Content-Type": "application/json;charset=UTF-8", "secret-key": KEY }, body: method === "GET" ? undefined : JSON.stringify(body) });
    if (method === "POST") panggilan++;
    const j = await r.json().catch(() => null);
    if (r.status === 554) { await new Promise((s) => setTimeout(s, 1500 * (coba + 1))); continue; }
    if (r.ok && /not found/i.test(String(j?.message || ""))) return [];
    if (!r.ok || j?.success === false) throw new Error(`kalodata ${path} ${r.status} ${j?.code || ""} ${String(j?.message || "").slice(0, 160)}`);
    return j?.data;
  }
  throw new Error("terlalu sering ditolak");
}
const jeda = () => new Promise((s) => setTimeout(s, 1100));
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const handle = (v: unknown) => String(v || "").replace(/^@/, "").trim().toLowerCase();

Deno.serve(async (req) => {
  const kunci = req.headers.get("x-kantor-kunci");
  const { data: ok } = kunci ? await db.rpc("kantor_cek_kunci_olah", { p_kunci: kunci }) : { data: false };
  if (ok !== true) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  const beauty = b.beauty !== false;
  const PERIODE = beauty ? "last30Day-beauty" : "last30Day";
  const daftar = [...new Set((b.usernames || []).map(handle).filter((u: string) => /^[a-z0-9._]{2,40}$/.test(u)))].slice(0, 90) as string[];
  panggilan = 0;
  let saldo: number | null = null, ketemu = 0, diproses = 0;
  try {
    saldo = num((await kalo("/credit/balance", {}, "GET"))?.totalRemain);
    if (saldo !== null && saldo < SALDO_MINIMAL + daftar.length * 0.1) return Response.json({ ok: false, pesan: "SALDO_KURANG", saldo });
    if (b.tes && ["/tiktok/creator/rank", "/tiktok/product/rank"].includes(b.tes.path)) { // tes kecil 1 panggilan
      const d = await kalo(b.tes.path, { region: "ID", language: "id-ID", currency: "IDR", ...b.tes.body });
      const rows = (d || []).slice(0, 10).map((x: any) => ({ handle: x.creator_handle, revenue: x.revenue, nama: String(x.product_title || x.title || x.product_name || "").slice(0, 60), kategori: x.category_list || x.pri_cate_name || x.category_name, kunci: Object.keys(x).slice(0, 30) }));
      const after = num((await kalo("/credit/balance", {}, "GET"))?.totalRemain);
      return Response.json({ ok: true, baris: (d || []).length, rows, saldo_sebelum: saldo, saldo_sesudah: after });
    }
    if (Array.isArray(b.halaman)) { // ranking creator khusus beauty, simpan semua baris yang ada di pegangan kita
      const peg = new Set(((await db.from("kantor_pemegang").select("username")).data || []).map((r: any) => handle(r.username)));
      const info: any[] = [];
      for (const n of b.halaman.slice(0, 60)) {
        const d = await kalo("/tiktok/creator/rank", { ...DASAR, sort_field: { field: "revenue", type: "DESC" }, page_size: 100, page_number: n, category_ids: KATEGORI_BEAUTY });
        const isi = (d || []).map((c: any, i: number) => ({ username: handle(c.creator_handle), periode: "last30Day-beauty", ketemu: true, creator_id: c.creator_id ? String(c.creator_id) : null, nickname: String(c.creator_nickname || "").slice(0, 120), gmv: num(c.revenue), gmv_video: num(c.video_revenue), gmv_live: num(c.live_revenue), followers: num(c.creator_followers), peringkat: (n - 1) * 100 + i + 1, diambil_at: new Date().toISOString() })).filter((x: any) => peg.has(x.username));
        if (isi.length) { const { error } = await db.from("kalo_creator_total").upsert(isi, { onConflict: "username,periode" }); if (error) throw error; }
        info.push({ n, baris: (d || []).length, cocok: isi.length, atas: num(d?.[0]?.revenue), bawah: num(d?.[(d || []).length - 1]?.revenue) });
        await jeda();
        if ((d || []).length < 100) break;
      }
      await db.from("kalo_tarik_log").insert({ jenis: "celah-beauty", panggilan, kredit: +(panggilan * 0.1).toFixed(2), ok: true, pesan: JSON.stringify(info).slice(0, 500), saldo_sisa: saldo });
      return Response.json({ ok: true, info, panggilan, saldo });
    }
    for (const u of daftar) {
      const d = await kalo("/tiktok/creator/rank", { ...DASAR, sort_field: { field: "revenue", type: "DESC" }, page_size: 10, page_number: 1, keyword: u, ...(beauty ? { category_ids: KATEGORI_BEAUTY } : {}) });
      const c = (d || []).find((x: any) => handle(x.creator_handle) === u);
      const baris = c
        ? { username: u, periode: PERIODE, ketemu: true, creator_id: c.creator_id ? String(c.creator_id) : null, nickname: String(c.creator_nickname || "").slice(0, 120), gmv: num(c.revenue), gmv_video: num(c.video_revenue), gmv_live: num(c.live_revenue), followers: num(c.creator_followers), kategori: (c.category_list || []).slice(0, 5).join(", ").slice(0, 200), diambil_at: new Date().toISOString() }
        : { username: u, periode: PERIODE, ketemu: false, gmv: 0, diambil_at: new Date().toISOString() };
      const { error } = await db.from("kalo_creator_total").upsert(baris, { onConflict: "username,periode" });
      if (error) throw error;
      diproses++; if (c) ketemu++;
      await jeda();
    }
    await db.from("kalo_tarik_log").insert({ jenis: "celah", panggilan, kredit: +(panggilan * 0.1).toFixed(2), ok: true, pesan: `diproses ${diproses}, ketemu ${ketemu}`, saldo_sisa: saldo });
    return Response.json({ ok: true, diproses, ketemu, panggilan, saldo });
  } catch (e) {
    const pesan = String((e as Error)?.message || e);
    await db.from("kalo_tarik_log").insert({ jenis: "celah", panggilan, kredit: +(panggilan * 0.1).toFixed(2), ok: false, pesan: `diproses ${diproses}: ${pesan}`.slice(0, 500), saldo_sisa: saldo });
    return Response.json({ ok: false, galat: pesan, diproses }, { status: 500 });
  }
});
