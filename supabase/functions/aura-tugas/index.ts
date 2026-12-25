// Jadwal kerja harian Aura (dipanggil cron database, kunci rahasia dari Vault):
//  pagi   08.00 WIB  buat tugas dari data (tampil di menu Tugas Aura, tanpa Lark)
//  ingat  16.25 WIB  pengingat setor tampil di Aura, tanpa Lark
//  rekap  17.00 WIB  rekap ke skp & Gabriella: siapa setor, tugas selesai, opsi, progres KPI
//  senin  08.30 WIB  (Senin) daftar brand yang tidak merespons request sampel ke skp
//  sore   17.00 WIB  analisa laporan harian tim (hasil, kekurangan, rekomendasi, blind spot) ke skp & Gabriella; { uji: true, tanggal? } = hanya teks
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const LARK = "https://open.larksuite.com";
const LARK_ID = Deno.env.get("LARK_APP_ID") || "cli_aa5449215938df0a";
const LARK_SECRET = Deno.env.get("LARK_APP_SECRET") || "";
const URL_AURA = "girlhoodden.com/aura";

const rp = (n: number) => n >= 1e9 ? "Rp" + (n / 1e9).toFixed(2).replace(".", ",") + " M" : n >= 1e6 ? "Rp" + Math.round(n / 1e6) + " jt" : "Rp" + Math.round(n || 0).toLocaleString("id-ID");
const hariIni = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });

let token: { t: string; sampai: number } | null = null;
async function lark(method: string, path: string, body?: unknown) {
  if (!token || token.sampai < Date.now() + 60_000) {
    const j = await fetch(LARK + "/open-apis/auth/v3/tenant_access_token/internal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app_id: LARK_ID, app_secret: LARK_SECRET }) }).then((r) => r.json());
    if (j.code !== 0) throw new Error("token Lark gagal: " + j.msg);
    token = { t: j.tenant_access_token, sampai: Date.now() + (j.expire - 60) * 1000 };
  }
  const j = await fetch(LARK + path, { method, headers: { "content-type": "application/json; charset=utf-8", authorization: "Bearer " + token.t }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  if (j.code !== 0) throw new Error(path.split("?")[0] + " gagal: " + j.code + " " + j.msg);
  return j.data || {};
}

// Kirim sekali per (jenis, tanggal, penerima): dicatat di kantor_lark_log dengan event_id unik.
async function kirim(jenis: string, openId: string, nama: string, teks: string) {
  const { data: log } = await db.from("kantor_lark_log").insert({
    event_id: `aura-${jenis}-${hariIni()}-${openId}`, chat_type: "p2p", pertanyaan: `[aura ${jenis} otomatis]`, jawaban: teks,
  }).select("id").maybeSingle();
  if (!log) return `${nama}: dilewati (sudah terkirim)`;
  try {
    const m = await lark("POST", "/open-apis/im/v1/messages?receive_id_type=open_id", { receive_id: openId, msg_type: "text", content: JSON.stringify({ text: teks.slice(0, 3800) }) });
    await db.from("kantor_lark_log").update({ chat_id: m.chat_id }).eq("id", log.id);
    return `${nama}: terkirim`;
  } catch (e) {
    await db.from("kantor_lark_log").update({ galat: String((e as Error)?.message || e).slice(0, 300) }).eq("id", log.id);
    return `${nama}: gagal (${String((e as Error)?.message || e).slice(0, 80)})`;
  }
}

async function orangAktif() {
  const { data } = await db.from("aura_staff").select("staff_id, jalur, lark_open_id, kpi_target, internal_staff!inner(nama, is_active)").eq("aktif_tugas", true);
  return (data || []).filter((x: any) => x.internal_staff?.is_active && x.lark_open_id).map((x: any) => ({ ...x, nama: x.internal_staff.nama }));
}

async function kpiTeks(o: any): Promise<string> {
  if (o.jalur === "ae") {
    const awal = hariIni().slice(0, 8) + "01";
    const { data } = await db.from("kantor_endorse").select("nilai").gte("tanggal", awal);
    const total = (data || []).reduce((s: number, r: any) => s + Number(r.nilai || 0), 0);
    return `Endorse bulan ini: ${rp(total)}${o.kpi_target ? ` dari target ${rp(o.kpi_target)}` : ""}.`;
  }
  const { data: k } = await db.rpc("aura_kpi", { p_staff: o.staff_id });
  if (!k || !k.target) return "";
  const status = k.proyeksi >= k.target ? "ON TRACK" : "DI BAWAH TARGET";
  return `KPI GMV kamu bulan ini: ${rp(k.aktual)} dari ${rp(k.target)} (${k.persen}%). Proyeksi akhir bulan ${rp(k.proyeksi)} → ${status}. Perlu ${rp(k.perlu_per_hari)}/hari.`;
}

// Tugas pagi dan pengingat 16.30 tampil di dalam Aura (menu Tugas), tidak dikirim lewat Lark:
// tim didorong bekerja lewat Aura. Lark hanya untuk laporan sore ke pimpinan.
async function pagi() {
  const tgl = hariIni();
  const { data: n, error } = await db.rpc("aura_buat_tugas", { p_tanggal: tgl });
  if (error) throw new Error("buat tugas: " + error.message);
  return [`tugas dibuat: ${n ?? 0}`];
}

async function ingat() {
  return ["pengingat 16.30 tampil di Aura"];
}

async function penerimaPimpinan(): Promise<{ nama: string; open_id: string }[]> {
  const { data } = await db.from("app_config").select("value").eq("key", "aura_rekap_penerima").maybeSingle();
  return JSON.parse(String(data?.value || "[]"));
}

// ---------- Laporan sore (17.00): Aura mengolah laporan harian tim jadi analisa untuk skp & Gabriella (chat pribadi Lark) ----------
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") || "";
const MODEL = "claude-sonnet-5-5";

async function bahanSore(tgl: string) {
  const awal = new Date(tgl + "T00:00:00+07:00").toISOString();
  const { data: cfg } = await db.from("app_config").select("value").in("key", ["kantor_ceo", "kantor_coo"]);
  const pimpinan = new Set((cfg || []).map((c: any) => c.value).filter(Boolean));
  const { data: org } = await db.from("aura_staff").select("staff_id, jalur, peran_kerja, pemegang_kunci, internal_staff!inner(nama, is_active)").neq("jalur", "pimpinan");
  const { data: abai } = await db.from("app_config").select("value").eq("key", "aura_sore_abaikan").maybeSingle();
  let daftarAbai: unknown = abai?.value;
  if (typeof daftarAbai === "string") { try { daftarAbai = JSON.parse(daftarAbai); } catch { daftarAbai = []; } }
  const diabaikan = new Set<string>(Array.isArray(daftarAbai) ? daftarAbai.map(String) : []);
  const { data: prog } = await db.rpc("kantor_progres");
  const tim = [];
  for (const o of (org || []) as any[]) {
    if (!o.internal_staff?.is_active || pimpinan.has(o.staff_id) || diabaikan.has(o.internal_staff.nama)) continue;
    const [{ data: lap }, { data: tugas }, { data: chat }] = await Promise.all([
      db.from("aura_laporan").select("kegiatan, hasil, kendala, rencana, diubah_at").eq("staff_id", o.staff_id).eq("tanggal", tgl).maybeSingle(),
      db.from("aura_tugas").select("urut, judul, status, hasil, kendala, opsi, dilapor_at").eq("staff_id", o.staff_id).eq("tanggal", tgl).order("urut"),
      db.from("kantor_chat").select("isi, created_at").eq("staff_id", o.staff_id).eq("agent", "aura").eq("peran", "user").gte("created_at", awal).order("id"),
    ]);
    tim.push({
      nama: o.internal_staff.nama, peran: o.peran_kerja || o.jalur,
      progres_bulan_ini: ((prog as any)?.per_orang || []).find((p: any) => p.nama === o.internal_staff.nama) || null,
      laporan_harian: lap || "BELUM ADA LAPORAN HARIAN",
      tugas_resmi: tugas || [],
      jumlah_pesan_ke_aura: (chat || []).length,
      cuplikan_pesan: (chat || []).slice(-15).map((c: any) => String(c.isi || "").slice(0, 300)),
      misi_upgrade_link: o.pemegang_kunci ? (await db.rpc("aura_misi_upgrade", { p_pemegang: o.pemegang_kunci, p_tanggal: tgl })).data : null,
    });
  }
  const { data: bible } = await db.from("aura_bible").select("judul, isi").eq("aktif", true).order("urutan");
  // Pimpinan hanya membaca tentang orang di daftar tim ini (staf lama yang diabaikan tidak ikut di angka maupun teks).
  return { tgl, target: ((prog as any)?.target || []).filter((t: any) => ![...diabaikan].some((n) => String(t?.kunci || "").startsWith(n.toLowerCase() + "_"))), data_sampai: (prog as any)?.data_sampai, hari_jalan: (prog as any)?.hari_jalan, hari_bulan: (prog as any)?.hari_bulan, tim, bible: (bible || []).map((b: any) => `## ${b.judul}\n${b.isi}`).join("\n\n") };
}

const potong = (t: unknown, n: number) => { const s = String(t || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };

// Format ringkas (25 Des 2026): angka dihitung kode, AI hanya menulis 1 kalimat per orang + maks 2 hal penting.
async function tulisSore(bahan: any): Promise<string> {
  const { bible, ...data } = bahan;
  const baris: string[] = ["Aura · " + data.tgl];
  const total = (data.target || []).find((t: any) => t.kunci === "total_gmv");
  if (total) baris.push("Target " + rp(total.target) + ": " + rp(total.aktual) + " (" + Math.round(total.persen) + "%) · perlu " + rp(total.perlu_per_hari) + "/hari · proyeksi " + rp(total.proyeksi));
  const misi = data.tim.filter((t: any) => t.misi_upgrade_link && t.misi_upgrade_link.creator_misi);
  if (misi.length) baris.push("Pindah link: " + misi.map((t: any) => t.nama + " " + (t.misi_upgrade_link.sudah_pindah || 0) + "/" + t.misi_upgrade_link.creator_misi + " (" + (t.misi_upgrade_link.dihubungi_hari_ini || 0) + " dihubungi hari ini)").join(" · "));

  const perintah = `Kamu Aura, asisten internal Girlhood Den. Pembacanya skp (CEO, punya ADHD) dan Bu Gabriella (COO). Mereka hanya mau inti yang berbobot.

BIBLE (cara kerja skp):
${bible}

DATA HARI INI (${data.tgl}):
${JSON.stringify(data).slice(0, 60000)}

Balas HANYA JSON tanpa teks lain:
{"orang": {"<nama>": "<satu kalimat>"}, "penting": ["<kalimat>"]}

- "orang": hanya anggota tim yang punya laporan harian, tugas, atau chat ke Aura hari ini. Satu kalimat, maks 150 karakter: hasil paling berarti hari ini (pakai @creator dan angka) lalu langkah besok. Contoh: "@ariesgirl974 dan @elsfrdllp pindah ke link kita; besok kejar @kymaja01 (potensi Rp98 jt)."
- "penting": 0 sampai 2 kalimat, maks 150 karakter, hanya hal yang mengubah keputusan skp (uang hilang, creator besar lepas, tim macet). Kalau tidak ada, kosongkan.
- Jangan mengulang angka target dan pindah link (sudah ditulis sistem).
- Bahasa sehari-hari. Dilarang: jalur, celah, layer, KPI, Bible, SOW, opsi, Kantor AI, pegangan, misi.
- Rupiah singkat (Rp29,3 jt). Angka dan nama hanya dari data. Jangan bertanya, jangan memberi pilihan.`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, messages: [{ role: "user", content: perintah }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Claude " + r.status + ": " + String(j?.error?.message || "").slice(0, 200));
  const mentah = (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
  let isi: any = {};
  try { isi = JSON.parse(mentah.slice(mentah.indexOf("{"), mentah.lastIndexOf("}") + 1)); } catch { isi = {}; }
  const namaTim = new Set(data.tim.map((t: any) => t.nama));
  const orang = Object.entries(isi.orang || {}).filter(([n, k]) => namaTim.has(n) && String(k || "").trim());
  if (orang.length) { baris.push(""); for (const [n, k] of orang) baris.push(n + ": " + potong(k, 170)); }
  const penting = (Array.isArray(isi.penting) ? isi.penting : []).map((k: unknown) => potong(k, 170)).filter(Boolean).slice(0, 2);
  if (penting.length) { baris.push(""); for (const k of penting) baris.push("⚠️ " + k); }
  if (baris.length < 2) throw new Error("laporan sore kosong");
  return baris.join("\n");
}

// uji = true: hanya mengembalikan teks (tidak dikirim), untuk dicek dulu
async function sore(uji = false, tanggal?: string) {
  const tgl = uji && /^\d{4}-\d{2}-\d{2}$/.test(String(tanggal)) ? String(tanggal) : hariIni();
  const bahan = await bahanSore(tgl);
  if (!bahan.tim.some((t: any) => t.jumlah_pesan_ke_aura || typeof t.laporan_harian === "object" || t.tugas_resmi.length)) return ["tidak ada aktivitas tim hari ini"];
  const teks = await tulisSore(bahan);
  if (uji) return [teks];
  const hasil: string[] = [];
  for (const p of await penerimaPimpinan()) hasil.push(await kirim("sore", p.open_id, p.nama, teks));
  return hasil;
}

async function rekap() {
  const tgl = hariIni(), bagian: string[] = [];
  for (const o of await orangAktif()) {
    const { data: t } = await db.from("aura_tugas").select("urut, judul, status, hasil, kendala, opsi, dilapor_at").eq("staff_id", o.staff_id).eq("tanggal", tgl).order("urut");
    if (!t?.length) continue;
    const lapor = t.filter((x: any) => x.dilapor_at), selesai = t.filter((x: any) => x.status === "selesai"), opsi = t.filter((x: any) => (x.opsi || "").trim());
    const kpi = await kpiTeks(o);
    let s = `${lapor.length ? "✅" : "❌"} ${o.nama}: ${lapor.length ? `setor ${lapor.length}/${t.length} tugas, selesai ${selesai.length}, bawa opsi ${opsi.length}` : "BELUM SETOR"}`;
    if (kpi) s += `\n   ${kpi.replace(/^KPI GMV kamu/, "KPI")}`;
    for (const x of t.filter((x: any) => x.dilapor_at)) {
      s += `\n   ${x.urut}. ${x.judul} → ${x.status}${x.hasil ? ": " + String(x.hasil).slice(0, 160) : ""}${x.kendala ? " | kendala: " + String(x.kendala).slice(0, 120) : ""}${x.opsi ? " | opsi: " + String(x.opsi).slice(0, 160) : ""}`;
    }
    bagian.push(s);
  }
  if (!bagian.length) return ["tidak ada tugas hari ini"];
  const teks = `Aura · Rekap kerja ${tgl}\n\n${bagian.join("\n\n")}\n\nRincian: ${URL_AURA} → Tugas`;
  const hasil: string[] = [];
  for (const p of await penerimaPimpinan()) hasil.push(await kirim("rekap", p.open_id, p.nama, teks));
  return hasil;
}

async function senin() {
  const { data } = await db.rpc("aura_brand_diam");
  const daftar = (data || []) as any[];
  const isi = daftar.length
    ? daftar.map((b, i) => `${i + 1}) ${b.brand}: ${b.diabaikan} request hangus/menunggu dari ${b.total} (7 hari terakhir)${b.pic_nama ? ", PIC " + b.pic_nama : ""}`).join("\n")
    : "Tidak ada brand yang mengabaikan request minggu lalu.";
  const teks = `Aura · Brand yang tidak merespons request sampel (7 hari terakhir)\n\n${isi}\n\nBD sudah mendapat daftar ini di tugas paginya di Aura.`;
  const penerima = [...await penerimaPimpinan()].filter((p) => /skp/i.test(p.nama)); // BD melihat daftar yang sama di tugas paginya
  const hasil: string[] = [];
  for (const p of penerima) hasil.push(await kirim("senin", p.open_id, p.nama, teks));
  return hasil;
}

Deno.serve(async (req) => {
  const kunci = req.headers.get("x-kantor-kunci");
  const { data: ok } = kunci ? await db.rpc("kantor_cek_kunci_olah", { p_kunci: kunci }) : { data: false };
  if (ok !== true) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  const kerja: Record<string, () => Promise<string[]>> = { pagi, ingat, rekap, senin, sore: () => sore(b.uji === true, b.tanggal) };
  if (!kerja[b.jenis]) return new Response("bad", { status: 400 });
  try { return new Response(JSON.stringify({ ok: true, hasil: await kerja[b.jenis]() }), { headers: { "content-type": "application/json" } }); }
  catch (e) { console.error(b.jenis, e); return new Response(JSON.stringify({ ok: false, galat: String((e as Error)?.message || e) }), { status: 500 }); }
});
