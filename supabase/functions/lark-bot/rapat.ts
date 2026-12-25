import { db, grupTim, kirimTeksKeGrup, tanyaClaude } from "./otak.ts";
import { progres, barisTarget, namaBulan, rp } from "./target.ts";

// Bahan rapat (Senin/Rabu 08.00, Sabtu 08.30) dikirim Gantara ke grup Lark tim 10 menit sebelum mulai.
type Jenis = "senin" | "rabu" | "sabtu";
const JUDUL: Record<Jenis, string> = { senin: "Rapat Senin 08.00 (60 menit)", rabu: "Rapat Rabu 08.00 (30 menit)", sabtu: "Rapat Sabtu 08.30 (60 menit)" };
const AGENDA: Record<Jenis, string> = {
  senin: "Agenda: tiap orang sebut angkanya minggu lalu dan target minggu ini.",
  rabu: "Agenda: cek merah/hijau saja. Yang merah jelaskan kenapa dan apa yang dilakukan sampai Sabtu.",
  sabtu: "Agenda: tiap orang bacakan 3 kesalahan atau kendala minggu ini, kenapa terjadi, dan polanya.",
};

// Jawaban tim atas sapaan pagi selama 7 hari terakhir, dirangkum jadi catatan lapangan per orang.
async function catatanLapangan(): Promise<string> {
  const { data: cfg } = await db.from("app_config").select("value").eq("key", "kantor_sapa_penerima").maybeSingle();
  const penerima: { nama: string; open_id: string }[] = JSON.parse(String(cfg?.value || "[]"));
  const sejak = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
  const bagian: string[] = [], diam: string[] = [];
  for (const p of penerima) {
    const { data } = await db.from("kantor_lark_log").select("pertanyaan, created_at")
      .eq("sender_open_id", p.open_id).eq("chat_type", "p2p").gte("created_at", sejak).order("id").limit(40);
    const isi = (data || []).map((r: any) => r.pertanyaan).filter((t: string) => t && !t.startsWith("[lampiran]"));
    if (isi.length) bagian.push(`${p.nama}:\n- ` + isi.join("\n- ").slice(0, 3000));
    else diam.push(p.nama);
  }
  let hasil = "";
  if (bagian.length) {
    const h = await tanyaClaude(
      "Rangkum catatan lapangan minggu ini dari jawaban tim atas sapaan pagi. Per orang maksimal 3 poin: kendala atau kesalahan, kenapa terjadi, dan pola yang berulang. Hanya dari teks di bawah, jangan mengarang. Tanpa pembuka.\n\n" + bagian.join("\n\n"),
      [], null, "gantara");
    hasil = h.teks.replace(/^Gantara \(Manager\):\n/, "");
  }
  if (diam.length) hasil += (hasil ? "\n\n" : "") + "Belum membalas sapaan pagi minggu ini: " + diam.join(", ") + ".";
  return hasil || "Belum ada jawaban sapaan pagi minggu ini.";
}

export async function bahanRapat(jenis: Jenis): Promise<string> {
  const p = await progres();
  if (!p) return "dilewati: belum ada target bulan ini";
  const grup = await grupTim();
  if (!grup) return "dilewati: grup tim tidak ditemukan";
  const { data: cfg } = await db.from("app_config").select("value").eq("key", "kantor_rapat_link").maybeSingle();
  const r: string[] = [`Gantara (Manager): bahan ${JUDUL[jenis]}`];
  if (cfg?.value) r.push("Link Google Meet: " + cfg.value);
  r.push("", `Angka ${namaBulan(p)} (data sampai ${p.data_sampai}, hari ke-${String(p.hari_jalan).replace(".", ",")} dari ${p.hari_bulan}):`);
  const urut = ["total_gmv", "caca_gmv", "komunitas_gmv", "ara_endorse"];
  for (const k of urut) { const t = p.target.find((x: any) => x.kunci === k); if (t) r.push(barisTarget(t)); }
  r.push("",
    `Caca: ${p.caca.jualan_bulan_ini} dari ${p.caca.creator_dipegang} creator yang dipegang sudah jualan, rata-rata ${String(p.caca.rata_produk_per_creator ?? 0).replace(".", ",")} produk berbeda per creator.`,
    `Riche: ${p.riche.jualan_bulan_ini} dari ${p.riche.creator_dipegang} creator yang dipegang sudah jualan, ${p.riche.creator_5_50jt} di Rp5–50 jt, ${p.riche.turun_separuh} turun lebih dari separuh dibanding bulan lalu.`);
  if (p.belum_dipegang?.creator > 0) r.push(`Belum dipegang siapa pun: ${p.belum_dipegang.creator} creator (${rp(p.belum_dipegang.gmv)}). Pilih pemegangnya di website → Kantor AI → Pemegang creator.`);
  const merah = p.target.filter((t: any) => t.kunci !== "ara_endorse" && t.kunci !== "total_gmv" && t.status === "merah").map((t: any) => t.pemegang);
  if (jenis !== "senin" && merah.length) r.push("", "Yang merah dan perlu menjelaskan: " + merah.join(", ") + ".");
  if (jenis === "sabtu") r.push("", "Catatan lapangan minggu ini:", await catatanLapangan());
  r.push("", AGENDA[jenis]);
  await kirimTeksKeGrup(grup.chat_id, r.join("\n"));
  return "terkirim ke grup Lark " + grup.nama;
}
