import { db, type Ekstra } from "./otak.ts";

// Catat deal endorse (angka utama Ara) supaya progres target dihitung otomatis.
const ALAT = {
  name: "catat_endorse",
  description: "Catat deal endorse yang sudah DEAL (bukan yang masih negosiasi): nama brand dan nilai kontraknya dalam rupiah. Dipakai untuk menghitung progres target endorse bulan ini. Kalau nilai atau brand belum jelas, tanya dulu.",
  input_schema: {
    type: "object",
    properties: {
      brand: { type: "string", description: "Nama brand" },
      nilai: { type: "number", description: "Nilai deal dalam rupiah, misal 30000000" },
      tanggal: { type: "string", description: "Tanggal deal YYYY-MM-DD, kosongkan kalau hari ini" },
      catatan: { type: "string", description: "Opsional: creator yang dipakai, jumlah konten, dll" },
    },
    required: ["brand", "nilai"],
  },
};

export function ekstraEndorse(oleh: string, sumber: "website" | "lark"): Ekstra {
  return {
    alat: [ALAT],
    jalankan: async (_n, input) => {
      const brand = String(input?.brand || "").trim().slice(0, 120);
      const nilai = Math.round(Number(input?.nilai));
      if (!brand || !(nilai > 0)) return "GAGAL: brand dan nilai deal (rupiah) wajib diisi.";
      if (nilai > 5e9) return "GAGAL: nilainya terlalu besar, cek lagi angkanya.";
      const tgl = /^\d{4}-\d{2}-\d{2}$/.test(String(input?.tanggal || "")) ? input.tanggal : undefined;
      const { data, error } = await db.from("kantor_endorse").insert({
        brand, nilai, tanggal: tgl, catatan: String(input?.catatan || "").slice(0, 500) || null, dicatat_oleh: oleh.slice(0, 120), sumber,
      }).select("id, tanggal").single();
      if (error) return "GAGAL mencatat: " + error.message;
      return `TERCATAT #${data.id}: endorse ${brand} Rp${nilai.toLocaleString("id-ID")} (tanggal ${data.tanggal}). Masuk ke progres target endorse bulan itu.`;
    },
  };
}
