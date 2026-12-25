import { db, larkApi, grupTim } from "./otak.ts";
import { progres, targetPribadi } from "./target.ts";

// Sapaan pagi (08.00 WIB, setiap hari) lewat chat pribadi Lark dari asisten masing-masing.
// Penerima diatur di app_config 'kantor_sapa_penerima': [{"agent":"nadine","nama":"Caca","open_id":"ou_..."}]
type Penerima = { agent: string; nama: string; open_id: string; target?: string };
const rp = (n: number) => n >= 1e9 ? "Rp" + (n / 1e9).toFixed(1).replace(".", ",") + " M" : n >= 1e6 ? "Rp" + Math.round(n / 1e6) + " jt" : "Rp" + Math.round(n).toLocaleString("id-ID");

function isiSapa(p: Penerima, d: any, pg: any): string {
  const nama = p.nama;
  const tgt = pg && p.target ? "\n\n" + targetPribadi(pg, p.target) : "";
  const ingatEndorse = p.agent === "caroline" && !tgt ? "\n\nKalau ada endorse yang deal, kabari aku \"deal endorse brand X Rp…\" supaya tercatat di progres endorse kamu." : "";
  if (p.agent === "nadine") {
    const baru = /caca/i.test(nama) ? `${d.creator_baru_50jt} creator GMV di atas Rp50 jt baru terdaftar di website` : `${d.creator_baru} creator baru terdaftar di website`;
    return `Nadine (Asisten Creator):\nPagi ${nama}! 👋\nKemarin: ${baru}, ${d.prospek_diubah} status di daftar FastMoss diubah tim (${d.prospek_join} join).${tgt}\n\nGimana kemarin? Sudah hubungi siapa aja dari daftar prioritas, dan ada yang tertarik?\nBalas di sini aja ya, nanti aku bantu cari target berikutnya.`;
  }
  if (p.agent === "caroline") {
    return `Caroline (Asisten AE):\nPagi ${nama}! 👋\nKemarin: GMV ${rp(Number(d.gmv_kemarin))}, ${d.sample_baru} request sample baru, ${d.sample_disetujui} disetujui. Masih ada ${d.sample_belum_dikirim} sample disetujui tapi brand belum kirim (30 hari terakhir).${tgt}${ingatEndorse}\n\nGimana kemarin? Brand mana yang di-follow up, ada brand atau produk viral baru, atau endorse yang deal?\nBalas di sini aja ya, nanti aku bantu siapkan langkah berikutnya.`;
  }
  if (p.agent === "dante") {
    return `Dante (Sosmed Specialist):\nPagi ${nama}! 👋\nHari ini mau bikin konten apa?\n1) IG Saturnine Media\n2) TikTok Girlhood Den\n\nKasih tahu topik atau ide kasarnya aja, nanti aku buatkan naskah + prompt HeyGen.`;
  }
  return `Pagi ${nama}! Gimana hasil kerja kemarin? Balas di sini aja ya.`;
}

// cek=true: tampilkan anggota grup tim (nama + open_id) untuk mengisi daftar penerima.
export async function sapaPagi(cek = false): Promise<unknown> {
  if (cek) {
    const grup = await grupTim();
    if (!grup) return { galat: "grup tim tidak ditemukan" };
    const d = await larkApi("GET", `/open-apis/im/v1/chats/${grup.chat_id}/members?member_id_type=open_id&page_size=100`);
    return (d.items || []).map((m: any) => ({ nama: m.name, open_id: m.member_id }));
  }
  const { data: cfg } = await db.from("app_config").select("value").eq("key", "kantor_sapa_penerima").maybeSingle();
  const daftar: Penerima[] = JSON.parse(String(cfg?.value || "[]"));
  const { data: d, error } = await db.rpc("kantor_sapa_data");
  if (error) throw new Error("data sapa gagal: " + error.message);
  const pg = await progres().catch(() => null);
  const tgl = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  const hasil: string[] = [];
  for (const p of daftar) {
    const teks = isiSapa(p, d, pg);
    // Dicatat dulu (event_id unik) supaya tidak terkirim dua kali, dan supaya balasan mereka dijawab oleh asisten yang sama.
    const { data: log, error: e1 } = await db.from("kantor_lark_log").insert({
      event_id: `sapa-${tgl}-${p.agent}-${p.open_id}`, chat_type: "p2p", sender_open_id: null, pertanyaan: "[sapaan pagi otomatis]", jawaban: teks,
    }).select("id").maybeSingle();
    if (e1 || !log) { hasil.push(`${p.nama}: dilewati (sudah disapa hari ini)`); continue; }
    try {
      const m = await larkApi("POST", "/open-apis/im/v1/messages?receive_id_type=open_id",
        { receive_id: p.open_id, msg_type: "text", content: JSON.stringify({ text: teks }) });
      await db.from("kantor_lark_log").update({ chat_id: m.chat_id }).eq("id", log.id);
      hasil.push(`${p.nama}: terkirim`);
    } catch (e) {
      await db.from("kantor_lark_log").update({ galat: String((e as Error)?.message || e).slice(0, 300) }).eq("id", log.id);
      hasil.push(`${p.nama}: gagal (${String((e as Error)?.message || e).slice(0, 80)})`);
    }
  }
  return hasil;
}
