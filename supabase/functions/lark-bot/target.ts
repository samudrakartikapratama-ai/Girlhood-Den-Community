import { db } from "./otak.ts";

// Teks progres target bulan berjalan (dari kantor_progres) untuk sapaan pagi dan bahan rapat.
export const rp = (n: number) => n >= 1e9 ? "Rp" + String(parseFloat((n / 1e9).toFixed(2))).replace(".", ",") + " M" : n >= 1e6 ? "Rp" + Math.round(n / 1e6) + " jt" : "Rp" + Math.round(n).toLocaleString("id-ID");
const BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
export const namaBulan = (p: any) => BULAN[Number(String(p.bulan).slice(5, 7)) - 1] || p.bulan;

export async function progres(): Promise<any | null> {
  const { data, error } = await db.rpc("kantor_progres");
  if (error) throw new Error("progres gagal: " + error.message);
  return data && (data.target || []).length ? data : null;
}

// Satu baris per target. Endorse tidak diproyeksikan (deal datang tidak merata).
export function barisTarget(t: any): string {
  if (t.kunci === "ara_endorse") {
    const tanda = t.aktual >= t.target ? "🟢" : "⚪";
    return `${tanda} ${t.pemegang}, ${t.nama}: ${rp(t.aktual)} dari ${rp(t.target)} (${Math.round(t.persen)}%)`;
  }
  return `${t.status === "hijau" ? "🟢" : "🔴"} ${t.pemegang}, ${t.nama}: ${rp(t.aktual)} dari ${rp(t.target)} (${Math.round(t.persen)}%) · proyeksi akhir bulan ${rp(t.proyeksi)}`;
}

// Baris untuk satu orang (sapaan pagi): target, posisi, dan kebutuhan per hari.
export function targetPribadi(p: any, kunci: string): string {
  const t = (p.target || []).find((x: any) => x.kunci === kunci);
  if (!t) return "";
  if (kunci === "ara_endorse") {
    return `Target ${namaBulan(p)} kamu (${t.nama}): ${rp(t.target)}. Tercatat ${rp(t.aktual)} (${Math.round(t.persen)}%). Kalau ada deal, kabari aku "deal endorse brand X Rp…", nanti aku catat.`;
  }
  const sisa = Math.max(0, t.target - t.aktual);
  return `Target ${namaBulan(p)} kamu (${t.nama}): ${rp(t.target)}. Sudah ${rp(t.aktual)} (${Math.round(t.persen)}%), proyeksi akhir bulan ${rp(t.proyeksi)} ${t.status === "hijau" ? "🟢 aman" : "🔴 kurang"}.` +
    (sisa > 0 ? ` Perlu ±${rp(t.perlu_per_hari)} per hari sampai akhir bulan.` : " Target sudah tercapai, tinggal ditambah.");
}
