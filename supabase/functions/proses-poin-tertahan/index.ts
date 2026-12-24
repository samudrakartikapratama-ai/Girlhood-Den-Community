import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Proses laporan video yang poinnya ditahan karena link Saturnine belum terbukti (status 'menunggu').
// Diproses per laporan:
//   ya    -> semua poin laporan itu diberikan (batas 60 poin non-GMV per bulan untuk yang berbatas)
//   tidak -> laporan ditolak otomatis, poin tidak diberikan, creator dikabari dengan bahasa halus + petunjuk etalase
//   belum -> tetap ditahan; bila sudah > 3 hari dan tetap tidak bisa dipastikan, laporan dipindah ke antrean
//            Verifikasi VT (status pending) dan poinnya menunggu keputusan internal (perlu_cek)
// Dipanggil terjadwal dengan header x-sync-secret.
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const KATEGORI_NON_GMV = ["report_vt", "event_post", "tanggal_kembar"];
const BATAS_NON_GMV_BULANAN = 60;
const TIGA_HARI = 3 * 86400000;

function awalBulanJakartaISO(): string {
  const s = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
  return new Date(s.slice(0, 8) + "01T00:00:00+07:00").toISOString();
}
async function sisaKuota(memberId: string): Promise<number> {
  const { data } = await db.from("points_ledger").select("poin").eq("member_id", memberId).in("kategori", KATEGORI_NON_GMV).gte("created_at", awalBulanJakartaISO());
  const terpakai = (data || []).reduce((s: number, r: any) => s + (r.poin || 0), 0);
  return Math.max(0, BATAS_NON_GMV_BULANAN - terpakai);
}

Deno.serve(async (req: Request) => {
  const t0 = Date.now();
  try {
    const { data: r } = await db.from("sistem_rahasia").select("nilai").eq("kunci", "tap_sync").maybeSingle();
    if (!r || req.headers.get("x-sync-secret") !== r.nilai) return J({ error: "tidak diizinkan" }, 403);

    const { data: rows } = await db.from("poin_tertahan").select("*").eq("status", "menunggu").order("dibuat_at").limit(800);
    const perLaporan = new Map<string, any[]>();
    for (const p of rows || []) { const a = perLaporan.get(p.vt_report_id) || []; a.push(p); perLaporan.set(p.vt_report_id, a); }

    let laporanYa = 0, laporanTidak = 0, laporanTetap = 0, keInternal = 0, poinMasuk = 0;
    for (const [vtId, daftar] of perLaporan) {
      if (Date.now() - t0 > 100000) break;
      const sekarang = new Date().toISOString();
      const ids = daftar.map((d) => d.id);
      const memberId = daftar[0].member_id;

      const { data: vt } = await db.from("vt_reports").select("status, sample_requests(brand_products(nama_produk))").eq("id", vtId).maybeSingle();
      if (!vt || vt.status === "rejected") {
        await db.from("poin_tertahan").update({ status: "ditolak", alasan: "laporan ditolak", dicek_at: sekarang, selesai_at: sekarang }).in("id", ids);
        laporanTidak++; continue;
      }
      const produk = (vt as any).sample_requests?.brand_products?.nama_produk || "produk ini";
      const { data: cek } = await db.rpc("cek_saturnine_laporan", { p_vt: vtId });
      const c = (cek && cek[0]) || { status: "belum", info: "gagal cek" };

      if (c.status === "ya") {
        for (const p of daftar) {
          if (!p.poin) continue;
          let poin = p.poin;
          if (p.berbatas) poin = Math.min(poin, await sisaKuota(memberId));
          if (poin > 0) {
            await db.from("points_ledger").insert({ member_id: memberId, kategori: p.kategori, poin, deskripsi: p.deskripsi + (poin < p.poin ? " (sisa batas bulanan)" : "") });
            await db.from("notifications").insert({ kategori: "poin", member_id: memberId, detail_text: "+" + poin + " poin \u2014 " + p.deskripsi });
            poinMasuk += poin;
          }
        }
        await db.from("poin_tertahan").update({ status: "diberikan", alasan: c.info, dicek_at: sekarang, selesai_at: sekarang }).in("id", ids);
        laporanYa++;
      } else if (c.status === "tidak") {
        await db.from("vt_reports").update({ status: "rejected", reviewed_at: sekarang, rejection_reason: "Tidak memakai keranjang link Saturnine (" + c.info + ")." }).eq("id", vtId);
        await db.from("poin_tertahan").update({ status: "ditolak", alasan: c.info, dicek_at: sekarang, selesai_at: sekarang }).in("id", ids);
        await db.from("notifications").insert({ kategori: "status", member_id: memberId,
          detail_text: "Kak, video untuk " + produk + " belum tercatat pakai link Saturnine di data TikTok \ud83d\ude4f Biasanya karena produk di etalase bukan dari link Girlhood Den. " +
            "Pasang ulang dari link kami, lalu kirim lagi ya \ud83d\udc95" });
        laporanTidak++;
      } else {
        const tertua = Math.min(...daftar.map((d) => Date.parse(d.dibuat_at)));
        if (Date.now() - tertua > TIGA_HARI) {
          // Tidak bisa dipastikan otomatis: serahkan ke internal lewat antrean Verifikasi VT.
          const saran = "Link Saturnine tidak bisa dipastikan otomatis setelah 3 hari (" + c.info + "). Cek keranjang di videonya.";
          await db.from("vt_reports").update({ status: "pending" }).eq("id", vtId).eq("status", "approved");
          await db.from("poin_tertahan").update({ status: "perlu_cek", alasan: saran, dicek_at: sekarang }).in("id", ids);
          keInternal++;
        } else {
          await db.from("poin_tertahan").update({ dicek_at: sekarang, alasan: c.info }).in("id", ids);
          laporanTetap++;
        }
      }
    }
    return J({ ok: true, laporan: perLaporan.size, laporanYa, laporanTidak, laporanTetap, keInternal, poinMasuk, detik: Math.round((Date.now() - t0) / 1000) });
  } catch (e) {
    return J({ ok: false, error: String(e) }, 500);
  }
});
