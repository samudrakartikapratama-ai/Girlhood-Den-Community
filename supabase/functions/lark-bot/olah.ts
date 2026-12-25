import { db, kirimTeksKeGrup, sheetBaru, mulaiTugas, selesaiTugas, gagalTugas, grupTim, type KonteksTugas } from "./otak.ts";

// Setelah file FastMoss tersimpan: Nadine memilah prioritas per orang, membuat Lark Sheet top 50,
// lalu mengirim ringkasan + link ke grup Lark tim. Tugasnya tampil di Riwayat Hasil (Proses -> Selesai).
// Caca = KOL Top Creator (GMV >= Rp50 jt), Riche = KOL Community (GMV Rp5–50 jt).
const rp = (n: number) => n >= 1e9 ? "Rp" + (n / 1e9).toFixed(1).replace(".", ",") + " M" : n >= 1e6 ? "Rp" + Math.round(n / 1e6) + " jt" : "Rp" + Math.round(n).toLocaleString("id-ID");
const fol = (n: number) => !n ? "" : n >= 1e6 ? (n / 1e6).toFixed(1).replace(".", ",") + " jt followers" : Math.round(n / 1e3) + " rb followers";

const KOLOM = ["No", "Untuk", "Username", "Link TikTok", "Nama", "Kategori", "GMV produk (Rp)", "Terjual", "Followers", "GPM video", "GPM live", "Kontak", "Keterangan"];
const barisSheet = (list: any[], untuk: string, ket: string) => list.map((c: any) => [
  0, untuk, "@" + c.username, "https://www.tiktok.com/@" + c.username, c.nama || "", c.kategori || "",
  c.omzet === null || c.omzet === undefined ? "" : Number(c.omzet), Number(c.terjual) || "", Number(c.followers) || "",
  c.video_gpm || "", c.live_gpm || "", c.ada_kontak ? "ada, lihat di website" : "-", ket,
]);

export async function olahFastmoss(uploadId: number): Promise<string> {
  const { data: d, error } = await db.rpc("fastmoss_olah_data", { p_upload: uploadId });
  if (error || !d) throw new Error("olah data gagal: " + (error?.message || "kosong"));
  const ctx: KonteksTugas = { oleh: d.oleh, sumber: "otomatis" };
  const tugasId = await mulaiTugas("nadine", `Filter FastMoss: ${d.produk}`, ctx);
  try {
    const h = d.hitung || {};
    const jml = (tier: string, st: string) => Number(h[`${tier}:${st}`] || 0);
    const BELUM = "Belum join Saturnine, belum dihubungi";
    const AJAK = "Sudah jualan lewat link Saturnine, belum daftar website: ajak daftar";

    // 1) Lark Sheet lengkap (tanpa kontak pribadi; kontak hanya di website).
    let baris: (string | number)[][] = d.ada_gmv
      ? [...barisSheet(d.caca, "Caca (Top Creator)", BELUM), ...barisSheet(d.riche, "Riche (Community)", BELUM)]
      : barisSheet(d.tanpa_gmv, "Prioritas (GPM live tertinggi)", BELUM + "; file tanpa kolom GMV");
    baris = [...baris, ...barisSheet(d.terindikasi, "Ajak daftar", AJAK)];
    baris.forEach((b, i) => (b[0] = i + 1));
    const tgl = new Date().toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short" });
    const link = baris.length ? await sheetBaru(`Prioritas creator ${d.produk} (${tgl})`.slice(0, 100), KOLOM, baris, null) : null;

    // 2) Ringkasan untuk grup Lark.
    const r: string[] = [`Hasil filter FastMoss "${d.produk}" (${d.jumlah} creator, disetor ${d.oleh}).`];
    if (d.ada_gmv) {
      r.push("", `CACA (Top Creator, GMV di atas Rp50 jt): ${jml("caca", "belum")} belum join. Top 50 ada di sheet. 3 teratas:`);
      d.caca.slice(0, 3).forEach((c: any, i: number) => r.push(`${i + 1}. @${c.username} · GMV ${rp(Number(c.omzet))} · ${fol(c.followers)}`));
      r.push("", `RICHE (Community, GMV Rp5–50 jt): ${jml("riche", "belum")} belum join. Top 50 ada di sheet. 3 teratas:`);
      d.riche.slice(0, 3).forEach((c: any, i: number) => r.push(`${i + 1}. @${c.username} · GMV ${rp(Number(c.omzet))} · ${fol(c.followers)}`));
    } else {
      r.push("", `File ini tidak punya kolom GMV, jadi belum bisa dibagi Caca/Riche. ${d.tanpa_gmv.length} creator belum join diurutkan dari GPM live tertinggi. 3 teratas:`);
      d.tanpa_gmv.slice(0, 3).forEach((c: any, i: number) => r.push(`${i + 1}. @${c.username} · GPM live ${c.live_gpm} · ${fol(c.followers)}`));
      r.push("Tip: ekspor FastMoss dari halaman produk → tab Kreator supaya ada kolom GMV.");
    }
    if (d.terindikasi.length) r.push("", `${d.terindikasi.length} creator sudah jualan lewat link Saturnine tapi belum daftar website (ajak daftar, ada di sheet).`);
    if (link) r.push("", "📄 Daftar lengkap (Lark Sheet): " + link);
    r.push("Kontak WA/email: website → Kantor AI → Data FastMoss. Habis dihubungi, ubah Status tim supaya tercatat di laporan Gantara.");
    const pesan = r.join("\n");

    const idOut = `${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" })}-nadine-fastmoss-${uploadId}`;
    await db.from("kantor_outputs").upsert({
      id: idOut, agent: "nadine", untuk: "Caca, Riche", rahasia: false, judul: `Prioritas dikejar: ${d.produk}`.slice(0, 140), isi: pesan.slice(0, 3500),
      data: { bagian: [
        ...(d.ada_gmv ? [{ tipe: "angka", item: [
          { nama: "Caca: belum join", label: String(jml("caca", "belum")), catatan: "GMV > Rp50 jt" },
          { nama: "Riche: belum join", label: String(jml("riche", "belum")), catatan: "GMV Rp5–50 jt" },
          { nama: "Ajak daftar", label: String(d.terindikasi.length), catatan: "sudah jualan lewat Saturnine" },
        ] }] : []),
        ...(link ? [{ tipe: "file", item: [{ nama: "Lark Sheet top 50", url: link }] }] : []),
      ] },
    });
    await db.from("kantor_agents").upsert({ id: "nadine", status: "selesai", task: `Filter FastMoss: ${d.produk}`.slice(0, 200), updated_at: new Date().toISOString() });

    // 3) Kirim ke grup + tandai tugas selesai.
    let terkirim = "tidak terkirim ke Lark (grup tidak ditemukan)";
    const grup = await grupTim();
    if (tugasId) await selesaiTugas(tugasId, "nadine", `Filter FastMoss: ${d.produk}`, ctx, pesan, link);
    else if (grup) await kirimTeksKeGrup(grup.chat_id, "Nadine (Asisten Creator):\n" + pesan);
    if (grup) terkirim = "terkirim ke grup Lark " + grup.nama;
    await db.from("fastmoss_uploads").update({ diolah_at: new Date().toISOString(), hasil_olah: terkirim }).eq("id", uploadId);
    return terkirim;
  } catch (e) {
    if (tugasId) await gagalTugas(tugasId, String((e as Error)?.message || e));
    throw e;
  }
}

// Kunci panggilan internal dari database (trigger/cron) dicek ke Vault lewat RPC.
export async function kunciCocok(k: string | null): Promise<boolean> {
  if (!k) return false;
  const { data } = await db.rpc("kantor_cek_kunci_olah", { p_kunci: k });
  return data === true;
}
