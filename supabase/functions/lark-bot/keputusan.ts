// Tombol "Butuh keputusanmu" di kartu laporan sore Aura (dikirim aura-tugas).
// Lark memanggil lark-bot dengan event card.action.trigger. Di sini: catat keputusan, perbarui kartu, kabari staf.
import { db, larkApi } from "./otak.ts";

const LABEL: Record<string, string> = { setuju: "✅ Disetujui", tolak: "❌ Ditolak", bahas: "💬 Dibahas dulu" };
const PESAN: Record<string, (isi: string, oleh: string) => string> = {
  setuju: (isi, oleh) => `Kabar dari ${oleh}: soal "${isi}" DISETUJUI. Silakan dijalankan ya.`,
  tolak: (isi, oleh) => `Kabar dari ${oleh}: soal "${isi}" belum disetujui. Cari jalan lain dulu ya.`,
  bahas: (isi, oleh) => `Kabar dari ${oleh}: soal "${isi}" mau dibahas dulu. Tunggu dihubungi ya.`,
};

// Ganti tombol keputusan di kartu dengan statusnya.
function gantiStatus(kartu: any, id: number, status: string, oleh: string, nama: string) {
  const el = kartu?.body?.elements;
  if (!Array.isArray(el)) return kartu;
  const i = el.findIndex((x: any) => x?.element_id === "kep" + id);
  if (i >= 0) el[i] = { tag: "markdown", element_id: "kep" + id, content: "<font color='grey'>" + (LABEL[status] || status) + " oleh " + oleh + " · sudah dikabari ke " + nama + "</font>" };
  return kartu;
}

async function penerima(): Promise<{ nama: string; open_id: string }[]> {
  const { data } = await db.from("app_config").select("value").eq("key", "aura_rekap_penerima").maybeSingle();
  try { return JSON.parse(String(data?.value || "[]")); } catch { return []; }
}

export async function prosesTombolKeputusan(ev: any): Promise<Response> {
  const jawab = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
  const nilai = ev?.action?.value || {};
  const id = Number(nilai.aura_keputusan), aksi = String(nilai.aksi || "");
  const msgId = String(ev?.context?.open_message_id || "");
  if (!id || !LABEL[aksi]) return jawab({});

  const p = (await penerima()).find((x) => x.open_id === ev?.operator?.open_id);
  if (!p) return jawab({ toast: { type: "error", content: "Tombol ini hanya untuk pimpinan." } });

  const { data: k } = await db.from("aura_keputusan").select("*").eq("id", id).maybeSingle();
  if (!k) return jawab({ toast: { type: "error", content: "Keputusan tidak ditemukan." } });

  let status = k.status, oleh = k.diputuskan_oleh || p.nama, baru = false;
  if (k.status === "menunggu") {
    const { data: u } = await db.from("aura_keputusan").update({ status: aksi, diputuskan_oleh: p.nama, diputuskan_at: new Date().toISOString() })
      .eq("id", id).eq("status", "menunggu").select("status, diputuskan_oleh").maybeSingle();
    if (u) { status = u.status; oleh = u.diputuskan_oleh; baru = true; }
    else {
      const { data: lagi } = await db.from("aura_keputusan").select("status, diputuskan_oleh").eq("id", id).maybeSingle();
      status = lagi?.status || status; oleh = lagi?.diputuskan_oleh || oleh;
    }
  }

  // Kartu yang diklik dibalas langsung; kartu penerima lain diperbarui di belakang.
  const { data: kartuSemua } = await db.from("aura_sore_kartu").select("id, message_id, kartu").eq("tanggal", k.tanggal).eq("contoh", k.contoh);
  let kartuIni: any = null;
  const lain: any[] = [];
  for (const c of kartuSemua || []) {
    const kb = gantiStatus(c.kartu, id, status, oleh, k.nama_staff);
    await db.from("aura_sore_kartu").update({ kartu: kb }).eq("id", c.id);
    if (c.message_id === msgId) kartuIni = kb; else if (c.message_id) lain.push({ message_id: c.message_id, kartu: kb });
  }

  const belakang = (async () => {
    for (const c of lain) {
      try { await larkApi("PATCH", "/open-apis/im/v1/messages/" + c.message_id, { content: JSON.stringify(c.kartu) }); } catch (e) { console.error("perbarui kartu", e); }
    }
    if (!baru || k.contoh) return;
    const teks = PESAN[status](k.isi, oleh);
    if (k.staff_id) await db.from("kantor_chat").insert({ staff_id: k.staff_id, agent: "aura", peran: "assistant", isi: teks });
    const { data: s } = k.staff_id ? await db.from("aura_staff").select("lark_open_id").eq("staff_id", k.staff_id).maybeSingle() : { data: null };
    if (s?.lark_open_id) {
      try { await larkApi("POST", "/open-apis/im/v1/messages?receive_id_type=open_id", { receive_id: s.lark_open_id, msg_type: "text", content: JSON.stringify({ text: teks }) }); }
      catch (e) { console.error("kabari staf", e); }
    }
  })();
  // @ts-ignore
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(belakang); else await belakang;

  const toast = !baru
    ? { type: "info", content: "Sudah diputuskan: " + (LABEL[status] || status) + " oleh " + oleh }
    : { type: "success", content: (LABEL[status] || status) + (k.contoh ? " (contoh, staf tidak dikabari)" : " · " + k.nama_staff + " sudah dikabari") };
  return jawab(kartuIni ? { toast, card: { type: "raw", data: kartuIni } } : { toast });
}
