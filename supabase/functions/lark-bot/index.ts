import {
  db, KARYAWAN, tanyaClaude, balas, larkApi, unduhLark, namaLark, daftarGrup, kirimTeksKeGrup, kirimFileKeGrup, kuota, mintaKuota,
} from "./otak.ts";
import { keBlok, tebakTipe } from "./lampiran.ts";
import { ekstraFastmoss } from "./fastmoss.ts";
import { ekstraPerubahan } from "./perubahan.ts";
import { olahFastmoss, kunciCocok } from "./olah.ts";
import { sapaPagi } from "./sapa.ts";
import { bahanRapat } from "./rapat.ts";
import { ekstraEndorse } from "./endorse.ts";
import { jalankanLaporan } from "./laporan.ts";
import { prosesTombolKeputusan } from "./keputusan.ts";
import type { Ekstra } from "./otak.ts";

// Gabungkan beberapa alat tambahan jadi satu.
function gabung(...daftar: (Ekstra | null)[]): Ekstra {
  const ada = daftar.filter(Boolean) as Ekstra[];
  return { alat: ada.flatMap((e) => e.alat), jalankan: (nama, input) => ada.find((e) => e.alat.some((a) => a.name === nama))!.jalankan(nama, input) };
}

// Pintu masuk Kantor AI:
// 1) Event bot Lark (chat pribadi atau @mention di grup), termasuk gambar/file.
// 2) /web: kolom ngobrol di website (khusus tim internal yang login).
const VERIFY_TOKEN = Deno.env.get("LARK_VERIFICATION_TOKEN") || "";
const ENCRYPT_KEY = Deno.env.get("LARK_ENCRYPT_KEY") || "";
const BATAS_GLOBAL = 400;     // pengaman saldo: total pesan semua orang per hari
const MAKS_LAMPIRAN = 5;
const BUCKET = "kantor-lampiran";

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const awalHariIso = () => new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }) + "T00:00:00+07:00").toISOString();
const namaAman = (n: string) => (n || "file").replace(/[^\w.\-]+/g, "_").slice(-80);

async function dekripsi(teks: string): Promise<string> {
  const kunci = await crypto.subtle.digest("SHA-256", enc.encode(ENCRYPT_KEY));
  const data = Uint8Array.from(atob(teks), (c) => c.charCodeAt(0));
  const k = await crypto.subtle.importKey("raw", kunci, { name: "AES-CBC" }, false, ["decrypt"]);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-CBC", iv: data.slice(0, 16) }, k, data.slice(16)));
}
async function tandaTanganCocok(req: Request, mentah: string): Promise<boolean> {
  const sig = req.headers.get("x-lark-signature");
  if (!sig) return true; // Lark tidak selalu mengirim tanda tangan (misalnya uji URL); token tetap dicek.
  const ts = req.headers.get("x-lark-request-timestamp") || "";
  const nonce = req.headers.get("x-lark-request-nonce") || "";
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(ts + nonce + ENCRYPT_KEY + mentah))) === sig;
}

// ringkasan: hasil hitung browser atas SELURUH isi spreadsheet (file besar tidak dibuka di server).
type Meta = { path: string; nama: string; tipe: string; ukuran: number; ringkasan?: string };
const SHEET = /spreadsheet|ms-excel|text\/csv/;
const BATAS_RINGKASAN = 40000;

async function bacaLampiran(list: Meta[]): Promise<any[]> {
  const blok: any[] = [];
  for (const f of list.slice(0, MAKS_LAMPIRAN)) {
    if (f.ringkasan) { blok.push({ type: "text", text: `Lampiran "${f.nama}":\n${f.ringkasan}` }); continue; }
    const { data, error } = await db.storage.from(BUCKET).download(f.path);
    if (error || !data) { blok.push({ type: "text", text: `Lampiran "${f.nama}" gagal dibuka.` }); continue; }
    blok.push(...await keBlok({ nama: f.nama, tipe: f.tipe, bytes: new Uint8Array(await data.arrayBuffer()) }));
  }
  return blok;
}
const keKonten = (teks: string, blok: any[]) => (blok.length ? [{ type: "text", text: teks || "Tolong baca lampiran ini." }, ...blok] : teks);

// Riwayat dirapikan: harus mulai dari user dan bergantian user/assistant.
function rapikan(list: { role: string; content: string }[]) {
  const out: { role: string; content: string }[] = [];
  for (const m of list) {
    if (!m.content) continue;
    if (!out.length && m.role !== "user") continue;
    const akhir = out[out.length - 1];
    if (akhir && akhir.role === m.role) akhir.content += "\n" + m.content; else out.push({ ...m });
  }
  if (out.length && out[out.length - 1].role === "user") out.pop();
  return out;
}

// ========================= LARK =========================
type FileLark = { messageId: string; key: string; tipe: "image" | "file"; nama: string };
function uraiPesan(m: any): { teks: string; files: FileLark[] } {
  let c: any = {};
  try { c = JSON.parse(m.content || "{}"); } catch { /* biarkan kosong */ }
  const files: FileLark[] = [];
  let teks = "";
  const t = m.message_type;
  if (t === "text") teks = c.text || "";
  else if (t === "image" && c.image_key) files.push({ messageId: m.message_id, key: c.image_key, tipe: "image", nama: "gambar.jpg" });
  else if ((t === "file" || t === "media") && c.file_key) files.push({ messageId: m.message_id, key: c.file_key, tipe: "file", nama: c.file_name || (t === "media" ? "video.mp4" : "file") });
  else if (t === "post") {
    const isi = c.content ? c : (c.zh_cn || c.en_us || c.ja_jp || Object.values(c)[0] || {});
    if (isi.title) teks += isi.title + "\n";
    for (const baris of (isi.content || [])) {
      for (const el of baris || []) {
        if (el.tag === "text" || el.tag === "a") teks += el.text || "";
        else if (el.tag === "img" && el.image_key) files.push({ messageId: m.message_id, key: el.image_key, tipe: "image", nama: "gambar.jpg" });
        else if (el.tag === "media" && el.file_key) files.push({ messageId: m.message_id, key: el.file_key, tipe: "file", nama: "video.mp4" });
      }
      teks += "\n";
    }
  }
  teks = teks.replace(/@_user_\d+/g, "").replace(/@_all/g, "").trim();
  return { teks, files };
}

async function simpanFileLark(chatId: string, files: FileLark[]): Promise<Meta[]> {
  const out: Meta[] = [];
  for (const f of files.slice(0, MAKS_LAMPIRAN)) {
    const bytes = await unduhLark(f.messageId, f.key, f.tipe);
    const tipe = tebakTipe(f.nama);
    const path = `lark/${namaAman(chatId)}/${crypto.randomUUID()}-${namaAman(f.nama)}`;
    const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: tipe, upsert: false });
    if (error) throw new Error("simpan lampiran gagal: " + error.message);
    out.push({ path, nama: f.nama, tipe, ukuran: bytes.length });
  }
  return out;
}

async function riwayatLark(chatId: string, sebelumId: number) {
  const { data } = await db.from("kantor_lark_log").select("pertanyaan, jawaban")
    .eq("chat_id", chatId).lt("id", sebelumId).not("jawaban", "is", null)
    .gte("created_at", new Date(Date.now() - 12 * 3600 * 1000).toISOString())
    .order("id", { ascending: false }).limit(8);
  const list: { role: string; content: string }[] = [];
  for (const r of (data || []).reverse()) {
    if (!r.pertanyaan || !r.jawaban || r.jawaban.startsWith("(")) continue;
    list.push({ role: "user", content: r.pertanyaan }, { role: "assistant", content: r.jawaban });
  }
  return rapikan(list);
}

async function prosesPesan(ev: any, eventId: string) {
  const m = ev?.message || {};
  const pengirim: string | null = ev?.sender?.sender_id?.open_id || null;
  // Di grup, bot hanya menjawab kalau di-@mention langsung (bukan @all).
  if (m.chat_type === "group" && !(m.mentions || []).some((x: any) => x?.key && x.key !== "@_all")) return;
  const { teks, files } = uraiPesan(m);
  // Membalas (reply) pesan berisi gambar/file sambil @bot: ikut baca file di pesan yang dibalas.
  if (m.parent_id && !files.length) {
    try {
      const d = await larkApi("GET", `/open-apis/im/v1/messages/${encodeURIComponent(m.parent_id)}`);
      const p = d.items?.[0];
      if (p) files.push(...uraiPesan({ message_id: p.message_id, message_type: p.msg_type, content: p.body?.content }).files);
    } catch (e) { console.error("baca pesan induk gagal", e); }
  }
  if (!teks && !files.length) return;

  // Cegah jawaban ganda (Lark bisa mengirim ulang event yang sama).
  const { data: baru, error } = await db.from("kantor_lark_log").insert({
    event_id: eventId, chat_id: m.chat_id, chat_type: m.chat_type, sender_open_id: pengirim,
    pertanyaan: (teks || "[lampiran] " + files.map((f) => f.nama).join(", ")).slice(0, 2000),
  }).select("id").maybeSingle();
  if (error || !baru) return;

  try {
    const disimpan = files.length ? await simpanFileLark(m.chat_id, files) : [];
    if (!teks) {
      await db.from("kantor_lark_log").update({ jawaban: "(lampiran disimpan)", lampiran: disimpan }).eq("id", baru.id);
      await balas(m.message_id, `File ${disimpan.map((f) => f.nama).join(", ")} sudah aku terima. Mau aku apakan?`);
      return;
    }
    if (disimpan.length) await db.from("kantor_lark_log").update({ lampiran: disimpan, dipakai: true }).eq("id", baru.id);

    const key = "lark:" + (pengirim || m.chat_id);
    const k = await kuota(key);
    if (k.pakai > k.batas) {
      const nama = pengirim ? await namaLark(pengirim) : "Pengguna Lark";
      const dibuat = await mintaKuota(key, nama);
      await db.from("kantor_lark_log").update({ jawaban: "(kuota habis)" }).eq("id", baru.id);
      await balas(m.message_id, dibuat
        ? `Jatah ${k.batas} pesan kamu ke karyawan AI hari ini sudah habis. Aku sudah minta tambahan 15 pesan ke CEO. Begitu disetujui, kamu bisa lanjut.`
        : "Jatah pesan kamu hari ini sudah habis dan permintaan tambahan masih menunggu persetujuan CEO.");
      return;
    }
    const { count } = await db.from("kantor_lark_log").select("id", { count: "exact", head: true }).gte("created_at", awalHariIso());
    if ((count || 0) > BATAS_GLOBAL) {
      await balas(m.message_id, "Karyawan AI sedang penuh hari ini. Coba lagi besok ya.");
      await db.from("kantor_lark_log").update({ jawaban: "(kuota habis)" }).eq("id", baru.id);
      return;
    }

    // Lampiran yang dikirim sebelumnya (tanpa teks) oleh orang yang sama dalam 30 menit terakhir.
    const { data: tunda } = await db.from("kantor_lark_log").select("id, lampiran")
      .eq("chat_id", m.chat_id).eq("sender_open_id", pengirim).eq("dipakai", false).neq("lampiran", "[]")
      .gte("created_at", new Date(Date.now() - 30 * 60 * 1000).toISOString()).lt("id", baru.id);
    const semua: Meta[] = [...(tunda || []).flatMap((r: any) => r.lampiran || []), ...disimpan];
    if (tunda?.length) await db.from("kantor_lark_log").update({ dipakai: true }).in("id", tunda.map((r: any) => r.id));

    const konten = keKonten(teks, await bacaLampiran(semua));
    // File spreadsheet di chat ini (3 hari terakhir) yang bisa disimpan ke Data FastMoss.
    const { data: lampLalu } = await db.from("kantor_lark_log").select("lampiran").eq("chat_id", m.chat_id).neq("lampiran", "[]")
      .gte("created_at", new Date(Date.now() - 3 * 86400 * 1000).toISOString()).order("id", { ascending: true });
    const kandidat: Meta[] = [...(lampLalu || []).flatMap((r: any) => r.lampiran || []), ...semua];
    const namaPengirim = pengirim ? await namaLark(pengirim) : "Pengguna Lark";
    const h = await tanyaClaude(konten, await riwayatLark(m.chat_id, baru.id), pengirim, undefined, undefined,
      gabung(ekstraFastmoss(kandidat, null), ekstraPerubahan(namaPengirim + " (Lark)", "lark"), ekstraEndorse(namaPengirim, "lark")),
      { oleh: namaPengirim, sumber: "lark", chatId: m.chat_id });
    await balas(m.message_id, h.teks);
    await db.from("kantor_lark_log").update({ jawaban: h.teks.slice(0, 4000), input_tokens: h.masuk, output_tokens: h.keluar }).eq("id", baru.id);
  } catch (e) {
    const g = String((e as Error)?.message || e).slice(0, 500);
    await db.from("kantor_lark_log").update({ galat: g }).eq("id", baru.id);
    const ramah = /credit|balance|billing/i.test(g) ? "Saldo API bot sedang habis. Minta CEO isi ulang ya." : "Maaf, aku lagi error. Coba tanya lagi sebentar lagi ya.";
    try { await balas(m.message_id, ramah); } catch { /* abaikan */ }
  }
}

// ========================= WEBSITE =========================
const ASAL = [/^https:\/\/(www\.)?girlhoodden\.com$/, /^https:\/\/([a-z0-9-]+\.)?girlhood-den-community\.pages\.dev$/];
function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") || "";
  return {
    "access-control-allow-origin": ASAL.some((r) => r.test(o)) ? o : "https://girlhoodden.com",
    "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
    "access-control-allow-methods": "POST, OPTIONS",
    "vary": "origin",
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

async function staffDari(req: Request): Promise<{ id: string; nama: string } | null> {
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data } = await db.auth.getUser(jwt);
  if (!data?.user) return null;
  const { data: s } = await db.from("internal_staff").select("id, nama").eq("auth_user_id", data.user.id).eq("is_active", true).maybeSingle();
  return s || null;
}

async function webChat(req: Request, staff: { id: string; nama: string }, b: any) {
  const agent = String(b.agent || "");
  const k = KARYAWAN[agent];
  if (!k) return json(req, { galat: "AGENT" }, 400);
  const pesan = String(b.pesan || "").trim().slice(0, 4000);
  const lampiran: Meta[] = (Array.isArray(b.lampiran) ? b.lampiran : []).slice(0, MAKS_LAMPIRAN)
    .filter((f: any) => typeof f?.path === "string" && f.path.startsWith("web/") && !f.path.includes(".."))
    .map((f: any) => {
      const tipe = tebakTipe(String(f.nama || ""), String(f.tipe || ""));
      const m: Meta = { path: f.path, nama: String(f.nama || "file").slice(0, 120), tipe, ukuran: Number(f.ukuran) || 0 };
      if (typeof f.ringkasan === "string" && f.ringkasan && SHEET.test(tipe)) m.ringkasan = f.ringkasan.slice(0, BATAS_RINGKASAN);
      return m;
    });
  if (!pesan && !lampiran.length) return json(req, { galat: "KOSONG" }, 400);

  const key = "staff:" + staff.id;
  const kq = await kuota(key);
  if (kq.pakai >= kq.batas) return json(req, { galat: "KUOTA", kuota: kq }, 429);
  const { count } = await db.from("kantor_chat").select("id", { count: "exact", head: true }).eq("peran", "user").gte("created_at", awalHariIso());
  if ((count || 0) > BATAS_GLOBAL) return json(req, { galat: "PENUH" }, 429);

  const { data: lalu } = await db.from("kantor_chat").select("peran, isi, lampiran")
    .eq("staff_id", staff.id).eq("agent", agent).gte("created_at", new Date(Date.now() - 3 * 86400 * 1000).toISOString())
    .order("id", { ascending: false }).limit(12);
  const riwayat = rapikan((lalu || []).reverse().map((r: any) => ({
    role: r.peran, content: r.isi + ((r.lampiran || []).length ? `\n[lampiran: ${(r.lampiran || []).map((f: any) => f.nama).join(", ")}]` : ""),
  })));

  const { data: pUser, error: e1 } = await db.from("kantor_chat").insert({ staff_id: staff.id, agent, peran: "user", isi: pesan, lampiran })
    .select("id, peran, isi, lampiran, dikirim_lark, created_at").single();
  if (e1) throw new Error("simpan pesan gagal: " + e1.message);

  // Pertanyaan lanjutan tanpa file baru: pakai lagi ringkasan spreadsheet terakhir di obrolan ini.
  let dipakai = lampiran;
  if (!lampiran.length) {
    const terakhir = [...(lalu || [])].reverse().find((r: any) => r.peran === "user" && (r.lampiran || []).some((f: Meta) => f.ringkasan));
    if (terakhir) dipakai = (terakhir.lampiran as Meta[]).filter((f) => f.ringkasan);
  }
  const blokLampiran = await bacaLampiran(dipakai);
  const konten = keKonten(pesan, lampiran.length || !blokLampiran.length ? blokLampiran
    : [{ type: "text", text: "(Data dari lampiran sebelumnya di obrolan ini:)" }, ...blokLampiran]);
  // (lalu sudah diurutkan lama → baru oleh .reverse() di atas)
  const kandidat: Meta[] = [...(lalu || []).flatMap((r: any) => r.lampiran || []), ...lampiran];
  const h = await tanyaClaude(konten, riwayat, null, agent, `${staff.nama} (tim internal, lewat website)`,
    gabung(ekstraFastmoss(kandidat, staff.id), ekstraPerubahan(staff.nama, "website"), ekstraEndorse(staff.nama, "website")),
    { oleh: staff.nama, sumber: "website" });
  const awal = k.nama + " (" + k.posisi + "):\n";
  const isi = h.teks.startsWith(awal) ? h.teks.slice(awal.length) : h.teks;
  const { data: pAi, error: e2 } = await db.from("kantor_chat").insert({ staff_id: staff.id, agent, peran: "assistant", isi: isi.slice(0, 12000), input_tokens: h.masuk, output_tokens: h.keluar })
    .select("id, peran, isi, lampiran, dikirim_lark, created_at").single();
  if (e2) throw new Error("simpan jawaban gagal: " + e2.message);
  return json(req, { user: pUser, jawab: pAi, kuota: await kuota(key) });
}

async function webKirim(req: Request, staff: { id: string; nama: string }, b: any) {
  const { data: r } = await db.from("kantor_chat").select("id, agent, isi, staff_id, peran, dikirim_lark").eq("id", Number(b.pesan_id)).maybeSingle();
  if (!r || r.staff_id !== staff.id || r.peran !== "assistant") return json(req, { galat: "PESAN" }, 404);
  const grup = (await daftarGrup()).find((g) => g.chat_id === b.chat_id);
  if (!grup) return json(req, { galat: "GRUP" }, 400);
  const k = KARYAWAN[r.agent];
  await kirimTeksKeGrup(grup.chat_id, `${k.nama} (${k.posisi}), diminta ${staff.nama} lewat website Kantor AI:\n\n${r.isi}`);
  let file = 0;
  if (b.sertakan_lampiran) {
    // File dari pesan tim tepat sebelum jawaban ini (misalnya video final HeyGen / foto).
    const { data: u } = await db.from("kantor_chat").select("lampiran").eq("staff_id", staff.id).eq("agent", r.agent)
      .eq("peran", "user").lt("id", r.id).order("id", { ascending: false }).limit(1).maybeSingle();
    for (const f of (u?.lampiran || []) as Meta[]) {
      const { data } = await db.storage.from(BUCKET).download(f.path);
      if (!data) continue;
      await kirimFileKeGrup(grup.chat_id, f.nama, f.tipe, new Uint8Array(await data.arrayBuffer()));
      file++;
    }
  }
  const catatan = [...(r.dikirim_lark || []), { grup: grup.nama, file, waktu: new Date().toISOString(), oleh: staff.nama }];
  await db.from("kantor_chat").update({ dikirim_lark: catatan }).eq("id", r.id);
  return json(req, { ok: true, grup: grup.nama, file, lark: catatan });
}

async function handleWeb(req: Request) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  const staff = await staffDari(req);
  if (!staff) return json(req, { galat: "BUKAN_INTERNAL" }, 401);
  let b: any = {};
  try { b = await req.json(); } catch { return json(req, { galat: "FORMAT" }, 400); }
  try {
    if (b.aksi === "chat") return await webChat(req, staff, b);
    if (b.aksi === "kirim") return await webKirim(req, staff, b);
    if (b.aksi === "grup") return json(req, { grup: await daftarGrup() });
    if (b.aksi === "minta_kuota") { const dibuat = await mintaKuota("staff:" + staff.id, staff.nama); return json(req, { dibuat, kuota: await kuota("staff:" + staff.id) }); }
    return json(req, { galat: "AKSI" }, 400);
  } catch (e) {
    const g = String((e as Error)?.message || e).slice(0, 300);
    console.error("web", g);
    return json(req, { galat: /credit|balance|billing/i.test(g) ? "SALDO" : "GAGAL", detail: g }, 500);
  }
}

// ========================= SERVER =========================
Deno.serve(async (req) => {
  const jalur = new URL(req.url).pathname.replace(/\/+$/, "");
  if (jalur.endsWith("/web")) return handleWeb(req);
  if (jalur.endsWith("/sapa")) {
    // Dipanggil cron database setiap hari 08.00 WIB (kunci rahasia dari Vault).
    if (!(await kunciCocok(req.headers.get("x-kantor-kunci")))) return new Response("forbidden", { status: 403 });
    const b = await req.json().catch(() => ({}));
    try { return new Response(JSON.stringify({ ok: true, hasil: await sapaPagi(!!b.cek) }), { headers: { "content-type": "application/json" } }); }
    catch (e) { console.error("sapa", e); return new Response(JSON.stringify({ ok: false, galat: String((e as Error)?.message || e) }), { status: 500 }); }
  }
  if (jalur.endsWith("/rapat")) {
    // Dipanggil cron database 10 menit sebelum rapat Senin/Rabu/Sabtu (kunci rahasia dari Vault).
    if (!(await kunciCocok(req.headers.get("x-kantor-kunci")))) return new Response("forbidden", { status: 403 });
    const b = await req.json().catch(() => ({}));
    if (!["senin", "rabu", "sabtu"].includes(b.jenis)) return new Response("bad", { status: 400 });
    try { return new Response(JSON.stringify({ ok: true, hasil: await bahanRapat(b.jenis) }), { headers: { "content-type": "application/json" } }); }
    catch (e) { console.error("rapat", e); return new Response(JSON.stringify({ ok: false, galat: String((e as Error)?.message || e) }), { status: 500 }); }
  }
  if (jalur.endsWith("/laporan")) {
    // Laporan terjadwal karyawan AI, dipanggil cron database (kunci rahasia dari Vault).
    if (!(await kunciCocok(req.headers.get("x-kantor-kunci")))) return new Response("forbidden", { status: 403 });
    const b = await req.json().catch(() => ({}));
    if (!["gantara_pagi", "gisella", "gantara_sore", "dante", "gregorius"].includes(b.jenis)) return new Response("bad", { status: 400 });
    try { return new Response(JSON.stringify({ ok: true, hasil: await jalankanLaporan(b.jenis) }), { headers: { "content-type": "application/json" } }); }
    catch (e) { console.error("laporan", e); return new Response(JSON.stringify({ ok: false, galat: String((e as Error)?.message || e) }), { status: 500 }); }
  }
  if (jalur.endsWith("/olah")) {
    // Dipanggil database setelah file FastMoss tersimpan (kunci rahasia dari Vault).
    if (!(await kunciCocok(req.headers.get("x-kantor-kunci")))) return new Response("forbidden", { status: 403 });
    const b = await req.json().catch(() => ({}));
    const id = Number(b.upload_id);
    if (!id) return new Response("bad", { status: 400 });
    const kerja = olahFastmoss(id).catch(async (e) => {
      console.error("olah", e);
      await db.from("fastmoss_uploads").update({ hasil_olah: "gagal: " + String(e?.message || e).slice(0, 200) }).eq("id", id);
    });
    // @ts-ignore
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(kerja); else await kerja;
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  }
  if (req.method !== "POST") return new Response("ok");
  const mentah = await req.text();
  let body: any;
  try { body = JSON.parse(mentah); } catch { return new Response("bad", { status: 400 }); }
  if (!(await tandaTanganCocok(req, mentah))) return new Response("bad signature", { status: 401 });
  if (body.encrypt) {
    if (!ENCRYPT_KEY) return new Response("no key", { status: 500 });
    try { body = JSON.parse(await dekripsi(body.encrypt)); } catch { return new Response("bad", { status: 400 }); }
  }
  const token = body.token || body.header?.token;
  if (!VERIFY_TOKEN || token !== VERIFY_TOKEN) return new Response("bad token", { status: 401 });
  if (body.type === "url_verification") {
    return new Response(JSON.stringify({ challenge: body.challenge }), { headers: { "content-type": "application/json" } });
  }
  if (body.header?.event_type === "card.action.trigger") return await prosesTombolKeputusan(body.event);
  if (body.header?.event_type === "im.message.receive_v1") {
    const kerja = prosesPesan(body.event, body.header.event_id);
    // @ts-ignore
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(kerja); else await kerja;
  }
  return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
});
