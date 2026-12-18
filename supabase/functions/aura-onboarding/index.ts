// Video onboarding di Aura. Video disimpan di bucket privat "aura-onboarding";
// hanya staf internal aktif yang mendapat link sementara (berlaku 6 jam).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ASAL = [/^https:\/\/(www\.)?girlhoodden\.com$/, /^http:\/\/localhost:8777$/];
const cors = (o: string) => ({
  "access-control-allow-origin": ASAL.some((r) => r.test(o)) ? o : "https://girlhoodden.com",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS", "vary": "origin",
});

// Urutan tonton. "no" tetap (dipakai sebagai tanda sudah ditonton), "tim" menentukan siapa yang melihat.
// Video tanpa berkas = belum dibuat.
const VIDEO = [
  { no: 7, tim: "semua", judul: "Cara pakai Aura", isi: "Masuk pakai Face ID, menu per tim, tanya Aura, tugas harian, dan belajar", berkas: "video-7-suara" },
  { no: 1, tim: "semua", judul: "Alur uang", isi: "Dari mana uang kita datang dan bagaimana sampai ke kamu", berkas: "video-1" },
  { no: 2, tim: "tap", judul: "Website sisi creator", isi: "Tur semua menu creator: request sampel, cek status, report VT, poin, dan tier", berkas: "video-2" },
  { no: 3, tim: "tap", judul: "Peran, KPI, dan alatmu", isi: "Tiga divisi KOL, target, bonus, Aura, dan Kantor AI", berkas: "video-3" },
  { no: 4, tim: "tap", judul: "Website sisi brand", isi: "Tur semua menu brand: approval, pengiriman, report VT, dan harta karun", berkas: "video-4" },
  { no: 5, tim: "semua", judul: "Budaya kerja", isi: "Integritas, transparan, adil, fun, dan inisiatif", berkas: "video-5" },
  { no: 6, tim: "mcn", judul: "Apa itu IP (tim KIME)", isi: "IP itu apa, kenapa KIME butuh IP, cara membuatnya, dan tugasmu per peran", berkas: "video-6" },
  { no: 8, tim: "mcn", judul: "Alur kandidat MCN Solo", isi: "Tiga jalur kandidat, audisi, tes kamera, bootcamp, percobaan, sampai kontrak", berkas: "video-8" },
  { no: 9, tim: "mcn", judul: "Kerja harian PIC MCN", isi: "Simulasi jam demi jam: apa yang diisi di menu Kandidat dan kapan lapor ke Leader", berkas: "video-9" },
];
const JAM = 6 * 3600;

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

async function staf(req: Request) {
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data } = await db.auth.getUser(jwt);
  if (!data?.user) return null;
  const { data: s } = await db.from("internal_staff").select("id").eq("auth_user_id", data.user.id).eq("is_active", true).maybeSingle();
  if (!s || !(await sesiSah(jwt, s.id))) return null;
  const [{ data: cfg }, { data: a }] = await Promise.all([
    db.from("app_config").select("value").in("key", ["kantor_ceo", "kantor_coo"]),
    db.from("aura_staff").select("tim").eq("staff_id", s.id).maybeSingle(),
  ]);
  const pimpinan = (cfg || []).some((c) => c.value === s.id);
  return { id: s.id, tim: pimpinan ? "pimpinan" : (a?.tim || "tap") };
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin") || "");
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const json = (x: unknown, status = 200) => Response.json(x, { status, headers: h });
  const saya = await staf(req);
  if (!saya) return json({ galat: "BUKAN_INTERNAL" }, 401);
  const milik = VIDEO.filter((v) => saya.tim === "pimpinan" || v.tim === "semua" || v.tim === saya.tim);
  const ada = milik.filter((v) => v.berkas).flatMap((v) => [v.berkas + ".mp4", v.berkas + ".jpg"]);
  const { data, error } = await db.storage.from("aura-onboarding").createSignedUrls(ada, JAM);
  if (error) return json({ galat: "GAGAL" }, 500);
  const url = Object.fromEntries((data || []).map((d) => [d.path, d.signedUrl]));
  return json({
    video: milik.map((v, i) => ({ no: v.no, ke: i + 1, tim: v.tim, judul: v.judul, isi: v.isi, video: v.berkas ? url[v.berkas + ".mp4"] || null : null, sampul: v.berkas ? url[v.berkas + ".jpg"] || null : null })),
  });
});
