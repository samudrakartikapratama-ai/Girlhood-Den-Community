// Base64 tanpa paket luar (bundler Supabase kadang gagal mengunduh dari JSR).
const encodeBase64 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };

// Ubah file lampiran (dari website atau Lark) jadi bagian pesan yang bisa dibaca Claude.
export type Berkas = { nama: string; tipe: string; bytes: Uint8Array };

const BATAS_TEKS = 40000;
const BATAS_SHEET = 1.5 * 1048576;
const PRIBADI = /e-?mail|contact|kontak|phone|telepon|telp|whats ?app|\bwa\b|\bhp\b|no\.? ?hp|alamat|address/i;
const potong = (s: string) => (s.length > BATAS_TEKS ? s.slice(0, BATAS_TEKS) + "\n…(terpotong)" : s);
const mb = (n: number) => (n / 1048576).toFixed(1).replace(".", ",") + " MB";

export function tebakTipe(nama: string, tipe?: string): string {
  if (tipe && tipe !== "application/octet-stream") return tipe;
  const ext = (nama.split(".").pop() || "").toLowerCase();
  return ({
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
    pdf: "application/pdf", csv: "text/csv", txt: "text/plain", md: "text/markdown", json: "application/json",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg",
  } as Record<string, string>)[ext] || "application/octet-stream";
}

export async function keBlok(b: Berkas): Promise<any[]> {
  const t = tebakTipe(b.nama, b.tipe);
  const judul = `Lampiran "${b.nama}"`;
  try {
    if (/^image\/(png|jpeg|gif|webp)$/.test(t) && b.bytes.length <= 5 * 1048576) {
      return [{ type: "text", text: judul + ":" }, { type: "image", source: { type: "base64", media_type: t, data: encodeBase64(b.bytes) } }];
    }
    if (t === "application/pdf" && b.bytes.length <= 20 * 1048576) {
      return [{ type: "text", text: judul + ":" }, { type: "document", source: { type: "base64", media_type: "application/pdf", data: encodeBase64(b.bytes) } }];
    }
    if (/spreadsheet|ms-excel|text\/csv/.test(t)) {
      // Spreadsheet besar dibuka di browser (website), bukan di sini: memori server tidak cukup.
      if (b.bytes.length > BATAS_SHEET) {
        return [{ type: "text", text: `${judul} (spreadsheet ${mb(b.bytes.length)}) terlalu besar untuk dibuka server. Minta pengirim mengirim ulang file ini lewat kolom ngobrol di website (menu Kantor AI, tombol + Lampiran): website meringkas SELURUH isinya otomatis, lalu kamu bisa menganalisanya.` }];
      }
      // Kolom kontak pribadi (email/WA/HP/alamat) dibuang: karyawan AI tidak boleh membaca data pribadi.
      const XLSX = await import("npm:xlsx@0.18.5");
      const wb = t === "text/csv" ? XLSX.read(new TextDecoder().decode(b.bytes), { type: "string" }) : XLSX.read(b.bytes, { type: "array" });
      let dibuang = 0;
      const isi = wb.SheetNames.slice(0, 5).map((n: string) => {
        const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "" });
        const kepala = (rows[0] || []).map((h: unknown) => String(h));
        const simpan = kepala.map((h: string, i: number) => !PRIBADI.test(h) && !/profile picture|avatar/i.test(h) && (h !== "" || rows.some((r) => r[i] !== "")));
        dibuang += kepala.filter((h: string) => PRIBADI.test(h)).length;
        const csv = rows.map((r) => r.filter((_, i) => simpan[i]).map((v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v)).join(",")).join("\n");
        return `--- Sheet "${n}" ---\n` + csv;
      }).join("\n");
      const fastmoss = /creator id/i.test(isi.slice(0, 2000))
        ? "\n[Ini file ekspor FastMoss (data creator). Kalau nama produknya belum jelas, tanyakan dulu ke pengirim. Setelah jelas, simpan ke Data FastMoss dengan alat simpan_fastmoss supaya status join creator dihitung dan kontaknya bisa dilihat tim.]" : "";
      return [{ type: "text", text: `${judul} (isi spreadsheet, format CSV${dibuang ? "; kolom kontak pribadi disembunyikan" : ""}):\n` + potong(isi) + fastmoss }];
    }
    if (/wordprocessingml/.test(t)) {
      const mammoth = await import("npm:mammoth@1.8.0");
      const r = await mammoth.extractRawText({ buffer: b.bytes });
      return [{ type: "text", text: `${judul} (isi dokumen Word):\n` + potong(r.value || "") }];
    }
    if (/^text\/|json/.test(t)) {
      return [{ type: "text", text: `${judul}:\n` + potong(new TextDecoder().decode(b.bytes)) }];
    }
  } catch (e) {
    return [{ type: "text", text: `${judul} tidak bisa dibaca (${String((e as Error)?.message || e).slice(0, 120)}).` }];
  }
  return [{ type: "text", text: `${judul} (${t}, ${mb(b.bytes.length)}) sudah tersimpan, tapi isinya tidak bisa dibaca langsung (misalnya video). Gunakan nama file & keterangan dari pengirim.` }];
}
