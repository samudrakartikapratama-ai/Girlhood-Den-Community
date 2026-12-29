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
      staff_id: o.staff_id, nama: o.internal_staff.nama, peran: o.peran_kerja || o.jalur,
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

// Laporan sore sebagai kartu Lark (25 Des 2026): angka dari sistem, AI menulis hasil/kendala/saran per orang
// dan hal yang butuh keputusan pimpinan (tombol Setuju / Tolak / Bahas dulu, diproses lark-bot).
type IsiSore = { orang: { nama: string; hasil: string; kendala: string; saran: string }[]; keputusan: { nama: string; isi: string; saran: string }[] };

async function tulisSore(bahan: any): Promise<IsiSore> {
  const { bible, ...data } = bahan;
  const perintah = `Kamu Aura, asisten internal Girlhood Den. Pembacanya skp (CEO, punya ADHD). Dia hanya mau inti yang berbobot. Semua izin, eskalasi, dan keputusan diarahkan ke skp; jangan pernah menyarankan minta izin atau melapor ke Gabriella.

BIBLE (cara kerja skp, dasar saranmu):
${bible}

DATA HARI INI (${data.tgl}):
${JSON.stringify(data).slice(0, 60000)}

Wajib jawab dengan memanggil alat laporan_sore (sekali), tanpa teks lain:

- "orang": hanya anggota tim yang punya laporan harian, tugas, atau chat ke Aura hari ini.
  - hasil: hasil paling berarti hari ini, pakai @creator dan angka. Bukan daftar kegiatan.
  - kendala: hambatan terbesar orang itu (dari laporan, chat, atau data, mis. creator besar yang belum dihubungi). Kosongkan kalau tidak ada.
  - saran: satu langkah konkret untuk besok yang menjawab kendala itu, dari cara kerja di Bible.
  - Tiap kolom maks 110 karakter.
- "keputusan": 0 sampai 3 hal yang tim tidak bisa jalan tanpa izin pimpinan (komisi, budget, aturan, brand). WAJIB: setiap kendala yang menunggu izin atau angka dari skp (mis. persen komisi, budget, boleh/tidak) masuk ke sini, bukan ke saran. isi: siapa butuh apa dan kenapa penting (angka kalau ada), maks 150 karakter. saran: rekomendasi Aura, maks 90 karakter. Jangan masukkan hal yang bisa diputuskan tim sendiri.
- Jangan menulis angka target GMV, GMV harian, creator naik/turun, produk terlaris, pindah link, sampel dan VT tertunda (sudah ditulis sistem dari data "ekstra").
- Jangan menulis masalah yang di data sudah selesai (mis. sudah ditangani tim/sistem); kendala harus yang masih terbuka.
- Bahasa sehari-hari. Dilarang: jalur, celah, layer, KPI, Bible, SOW, opsi, Kantor AI, pegangan, misi.
- Rupiah singkat (Rp29,3 jt). Angka dan nama hanya dari data. Jangan menyebut orang di luar daftar tim.`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: MODEL, max_tokens: 4000, messages: [{ role: "user", content: perintah }],
      tools: [{ name: "laporan_sore", description: "Isi laporan sore", input_schema: {
        type: "object", required: ["orang", "keputusan"],
        properties: {
          orang: { type: "array", items: { type: "object", required: ["nama", "hasil", "kendala", "saran"], properties: { nama: { type: "string" }, hasil: { type: "string" }, kendala: { type: "string" }, saran: { type: "string" } } } },
          keputusan: { type: "array", items: { type: "object", required: ["nama", "isi", "saran"], properties: { nama: { type: "string" }, isi: { type: "string" }, saran: { type: "string" } } } },
        } } }],
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Claude " + r.status + ": " + String(j?.error?.message || "").slice(0, 200));
  const isi: any = (j.content || []).find((b: any) => b.type === "tool_use")?.input;
  if (!isi) throw new Error("Aura tidak mengisi laporan (" + j.stop_reason + ")");
  const namaTim = new Set(data.tim.map((t: any) => t.nama));
  return {
    orang: (Array.isArray(isi.orang) ? isi.orang : []).filter((o: any) => namaTim.has(o?.nama) && String(o?.hasil || "").trim())
      .map((o: any) => ({ nama: o.nama, hasil: potong(o.hasil, 130), kendala: potong(o.kendala, 130), saran: potong(o.saran, 130) })),
    keputusan: (Array.isArray(isi.keputusan) ? isi.keputusan : []).filter((k: any) => namaTim.has(k?.nama) && String(k?.isi || "").trim()).slice(0, 3)
      .map((k: any) => ({ nama: k.nama, isi: potong(k.isi, 170), saran: potong(k.saran, 110) })),
  };
}

const persen = (a: number, b: number) => (b > 0 ? Math.max(0, Math.min(100, Math.round((a / b) * 100))) : 0);
// Diagram batang mendatar (persen) untuk komponen chart kartu Lark.
function diagram(baris: { k: string; v: number }[], warna: string) {
  return {
    tag: "chart", height: (28 * baris.length + 12) + "px",
    chart_spec: {
      type: "bar", direction: "horizontal",
      data: [{ id: "d", values: baris }],
      xField: "v", yField: "k", barWidth: 9,
      bar: { style: { fill: warna, cornerRadius: 4 } },
      barBackground: { visible: true, style: { fill: "#EFEFEF", cornerRadius: 4 } },
      label: { visible: true, position: "outside", style: { fontSize: 11 } },
      axes: [{ orient: "bottom", visible: false, min: 0, max: 100 }, { orient: "left", label: { visible: true } }],
      padding: { top: 4, bottom: 4, left: 4, right: 8 },
    },
  };
}

function tglIndoPendek(ymd: string) {
  const b = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const [, m, d] = ymd.split("-").map(Number);
  return d + " " + b[m - 1];
}

function blokKeputusan(k: { id: number; nama: string; isi: string; saran: string; status?: string; oleh?: string }) {
  const atas = { tag: "markdown", content: "**" + k.nama + ":** " + k.isi + (k.saran ? "\n<font color='blue'>Saran Aura: " + k.saran + "</font>" : "") };
  if (k.status && k.status !== "menunggu") {
    const label: Record<string, string> = { setuju: "✅ Disetujui", tolak: "❌ Ditolak", bahas: "💬 Dibahas dulu" };
    return [atas, { tag: "markdown", element_id: "kep" + k.id, content: "<font color='grey'>" + (label[k.status] || k.status) + (k.oleh ? " oleh " + k.oleh : "") + " · sudah dikabari ke " + k.nama + "</font>" }];
  }
  const tombol = (teks: string, aksi: string, jenis: string) => ({
    tag: "column", width: "auto",
    elements: [{ tag: "button", text: { tag: "plain_text", content: teks }, type: jenis, behaviors: [{ type: "callback", value: { aura_keputusan: k.id, aksi } }] }],
  });
  return [atas, { tag: "column_set", element_id: "kep" + k.id, flex_mode: "flow", columns: [tombol("Setuju", "setuju", "primary"), tombol("Tolak", "tolak", "danger"), tombol("Bahas dulu", "bahas", "default")] }];
}

const pendekProduk = (n: string) => potong(String(n || "").split("|")[0].replace(/[\[【(][^\]】)]*[\]】)]/g, "").replace(/\s+/g, " ").trim(), 48);
const rpSelisih = (n: number) => (n >= 0 ? "+" : "−") + rp(Math.abs(n));

function buatKartu(data: any, isi: IsiSore, keputusan: { id: number; nama: string; isi: string; saran: string }[]) {
  const el: any[] = [];
  const ek = data.ekstra || {};
  if (ek.jam) {
    const a = Number(ek.gmv_hari_ini || 0), b = Number(ek.gmv_kemarin_jam_sama || 0);
    const arah = b > 0 ? (a >= b ? "<font color='green'>▲ " + Math.round((a / b - 1) * 100) + "%</font>" : "<font color='red'>▼ " + Math.round((1 - a / b) * 100) + "%</font>") : "";
    el.push({ tag: "markdown", content: "**GMV hari ini " + rp(a) + "** " + arah + "\n<font color='grey'>Kemarin sampai jam " + ek.jam + ": " + rp(b) + " · seharian kemarin " + rp(Number(ek.gmv_kemarin_penuh || 0)) + "</font>" });
    el.push({ tag: "hr" });
  }
  const t = (data.target || []) as any[];
  const total = t.find((x) => x.kunci === "total_gmv"), top = t.find((x) => x.kunci === "caca_gmv"), kom = t.find((x) => x.kunci === "komunitas_gmv");
  if (total) {
    el.push({ tag: "markdown", content: "**GMV bulan ini " + rp(total.aktual) + "** dari target " + rp(total.target) + " (" + Math.round(total.persen) + "%)\nPerlu " + rp(total.perlu_per_hari) + "/hari · proyeksi akhir bulan " + rp(total.proyeksi) });
    const baris = [{ k: "Total", v: persen(total.aktual, total.target) }];
    if (top) baris.push({ k: "Top creator", v: persen(top.aktual, top.target) });
    if (kom) baris.push({ k: "Komunitas", v: persen(kom.aktual, kom.target) });
    el.push(diagram(baris, "#257de0"));
    const rinci = [top && "Top creator " + rp(top.aktual) + " / " + rp(top.target), kom && "Komunitas " + rp(kom.aktual) + " / " + rp(kom.target)].filter(Boolean).join(" · ");
    if (rinci) el.push({ tag: "markdown", content: "<font color='grey'>" + rinci + " (angka dalam %)</font>" });
  }
  const misi = data.tim.filter((x: any) => x.misi_upgrade_link && x.misi_upgrade_link.creator_misi);
  if (misi.length) {
    el.push({ tag: "hr" });
    el.push({ tag: "markdown", content: "**Creator pindah link**\n" + misi.map((x: any) => x.nama + ": " + (x.misi_upgrade_link.sudah_pindah || 0) + "/" + x.misi_upgrade_link.creator_misi + " · " + (x.misi_upgrade_link.dihubungi_hari_ini || 0) + " dihubungi hari ini").join("\n") });
    el.push(diagram(misi.map((x: any) => ({ k: x.nama, v: persen(x.misi_upgrade_link.sudah_pindah || 0, x.misi_upgrade_link.creator_misi) })), "#00b894"));
  }
  const naik = (ek.naik || []) as any[], turun = (ek.turun || []) as any[];
  if (naik.length || turun.length) {
    el.push({ tag: "hr" });
    const kolom = (judul: string, xs: any[], warna: string, tanda: string) => ({ tag: "column", width: "weighted", weight: 1, elements: [{ tag: "markdown", content: "**" + judul + "**\n" + (xs.length ? xs.map((x) => "<font color='" + warna + "'>" + tanda + "</font> @" + x.u + " " + rpSelisih(Number(x.selisih))).join("\n") : "<font color='grey'>-</font>") }] });
    el.push({ tag: "column_set", flex_mode: "bisect", columns: [kolom("Naik paling banyak", naik, "green", "▲"), kolom("Turun paling banyak", turun, "red", "▼")] });
  }
  const produk = (ek.produk || []) as any[];
  if (produk.length) {
    el.push({ tag: "hr" });
    el.push({ tag: "markdown", content: "**Produk paling laku lewat link kita**\n" + produk.map((x, i) => (i + 1) + ". " + pendekProduk(x.nama) + " · " + rp(Number(x.gmv)) + " · " + Number(x.n).toLocaleString("id-ID") + " order").join("\n") });
  }
  const pindah = (ek.pindah_hari_ini || []) as any[];
  if (pindah.length) {
    el.push({ tag: "markdown", content: "**Pindah link hari ini (" + pindah.length + ")**\n" + pindah.map((x) => "@" + x.u + (Number(x.potensi) ? " (potensi " + rp(Number(x.potensi)) + ")" : "")).join(" · ") });
  }
  const tunda: string[] = [];
  if (Number(ek.sampel_belum_dikirim)) tunda.push("📦 " + ek.sampel_belum_dikirim + " sampel belum dikirim brand lewat 3 hari" + ((ek.sampel_per_brand || []).length ? " · " + (ek.sampel_per_brand as any[]).map((x) => x.brand + " " + x.n).join(", ") : ""));
  if (Number(ek.vt_menunggu_cek)) tunda.push("🎬 " + ek.vt_menunggu_cek + " VT menunggu dicek tim");
  if (tunda.length) { el.push({ tag: "hr" }); el.push({ tag: "markdown", content: "**Tertunda**\n" + tunda.join("\n") }); }
  if (keputusan.length) {
    el.push({ tag: "hr" });
    el.push({ tag: "markdown", content: "**⚠️ Butuh keputusanmu**" });
    for (const k of keputusan) el.push(...blokKeputusan(k));
  }
  if (isi.orang.length) {
    el.push({ tag: "hr" });
    for (const o of isi.orang) {
      el.push({ tag: "markdown", content: "**" + o.nama + "**\n✅ " + o.hasil + (o.kendala ? "\n⚠️ " + o.kendala : "") + (o.saran ? "\n<font color='blue'>💡 " + o.saran + "</font>" : "") });
    }
  }
  return {
    schema: "2.0",
    config: { update_multi: true, width_mode: "fill" },
    header: { title: { tag: "plain_text", content: "Aura · laporan sore " + tglIndoPendek(data.tgl) }, template: "carmine" },
    body: { elements: el },
  };
}

async function kirimKartu(jenis: string, tgl: string, p: { nama: string; open_id: string }, kartu: unknown, contoh: boolean) {
  if (!contoh) {
    const { data: log } = await db.from("kantor_lark_log").insert({
      event_id: `aura-${jenis}-${tgl}-${p.open_id}`, chat_type: "p2p", pertanyaan: `[aura ${jenis} otomatis]`, jawaban: JSON.stringify(kartu).slice(0, 20000),
    }).select("id").maybeSingle();
    if (!log) return `${p.nama}: dilewati (sudah terkirim)`;
  }
  try {
    const m = await lark("POST", "/open-apis/im/v1/messages?receive_id_type=open_id", { receive_id: p.open_id, msg_type: "interactive", content: JSON.stringify(kartu) });
    await db.from("aura_sore_kartu").insert({ tanggal: tgl, penerima_nama: p.nama, open_id: p.open_id, message_id: m.message_id, kartu, contoh });
    return `${p.nama}: terkirim`;
  } catch (e) {
    return `${p.nama}: gagal (${String((e as Error)?.message || e).slice(0, 160)})`;
  }
}

// uji = true: hanya mengembalikan isi (tidak dikirim). contoh = true: kartu dikirim ke skp saja, tanpa tercatat sebagai laporan harian.
async function sore(uji = false, tanggal?: string, contoh = false) {
  const tgl = (uji || contoh) && /^\d{4}-\d{2}-\d{2}$/.test(String(tanggal)) ? String(tanggal) : hariIni();
  const bahan = await bahanSore(tgl);
  const { data: ekstra } = await db.rpc("aura_sore_ekstra", { p_tanggal: tgl });
  (bahan as any).ekstra = ekstra || {};
  if (!bahan.tim.some((t: any) => t.jumlah_pesan_ke_aura || typeof t.laporan_harian === "object" || t.tugas_resmi.length)) return ["tidak ada aktivitas tim hari ini"];
  const isi = await tulisSore(bahan);
  if (uji) return [JSON.stringify(isi)];
  const staf = new Map(bahan.tim.map((t: any) => [t.nama, t.staff_id]));
  const keputusan: { id: number; nama: string; isi: string; saran: string }[] = [];
  for (const k of isi.keputusan) {
    const { data } = await db.from("aura_keputusan").insert({ tanggal: tgl, staff_id: staf.get(k.nama) || null, nama_staff: k.nama, isi: k.isi, saran: k.saran, contoh }).select("id").single();
    keputusan.push({ id: data!.id, ...k });
  }
  const kartu = buatKartu(bahan, isi, keputusan);
  const penerima = (await penerimaPimpinan()).filter((p) => !contoh || /skp/i.test(p.nama));
  const hasil: string[] = [];
  for (const p of penerima) hasil.push(await kirimKartu("sore", tgl, p, kartu, contoh));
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
  const kerja: Record<string, () => Promise<string[]>> = { pagi, ingat, rekap, senin, sore: () => sore(b.uji === true, b.tanggal, b.contoh === true) };
  if (!kerja[b.jenis]) return new Response("bad", { status: 400 });
  try { return new Response(JSON.stringify({ ok: true, hasil: await kerja[b.jenis]() }), { headers: { "content-type": "application/json" } }); }
  catch (e) { console.error(b.jenis, e); return new Response(JSON.stringify({ ok: false, galat: String((e as Error)?.message || e) }), { status: 500 }); }
});
