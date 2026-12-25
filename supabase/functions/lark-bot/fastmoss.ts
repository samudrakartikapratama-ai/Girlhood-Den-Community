import { db, type Ekstra } from "./otak.ts";

// Simpan file ekspor FastMoss (yang dilampirkan di chat website/Lark) ke Data FastMoss.
type Meta = { path: string; nama: string; tipe: string; ukuran: number };
const KOLOM: Record<string, string> = {
  "creator id": "username", "creator name": "nama", "creator email": "email", "other contact information": "kontak", "categories": "kategori",
  "followers": "followers", "units sold": "terjual", "revenue": "omzet", "start promoting time": "mulai", "video gpm": "video_gpm",
  "live gpm": "live_gpm", "fastmoss creator detail": "fastmoss_url",
};
const SPREADSHEET = /spreadsheet|ms-excel|text\/csv/;
const PRIBADI = /e-?mail|contact|kontak|phone|telepon|whats ?app|alamat|address/;

async function bacaBaris(f: Meta): Promise<Record<string, string>[] | null> {
  const { data } = await db.storage.from("kantor-lampiran").download(f.path);
  if (!data) return null;
  const XLSX = await import("npm:xlsx@0.18.5");
  const bytes = new Uint8Array(await data.arrayBuffer());
  const wb = f.tipe === "text/csv" ? XLSX.read(new TextDecoder().decode(bytes), { type: "string" }) : XLSX.read(bytes, { type: "array", cellDates: true });
  const mentah: any[] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: true });
  const rows = mentah.map((r) => {
    const o: Record<string, any> = {}, sisa: Record<string, string> = {};
    for (const [k, v] of Object.entries(r)) {
      const h = String(k).trim().toLowerCase(), nilai = v instanceof Date ? v.toISOString() : String(v);
      let key = KOLOM[h];
      // Ekspor FastMoss lain (misal daftar creator) memakai nama kolom berbeda untuk GMV & terjual.
      if (!key && /gmv|revenue|omzet|sales amount/.test(h) && !/gpm|per |avg|rata/.test(h)) key = "omzet";
      if (!key && /units? sold|terjual|items sold/.test(h)) key = "terjual";
      if (key && !(key in o)) o[key] = nilai;
      else if (!PRIBADI.test(h) && !/profile picture|avatar/.test(h) && nilai !== "") sisa[String(k).trim()] = nilai.slice(0, 200);
    }
    o.mentah = sisa;
    return o;
  }).filter((o) => o.username);
  return rows.length ? rows : null;
}

const ALAT = {
  name: "simpan_fastmoss",
  description: "Simpan file ekspor FastMoss (data creator) yang dilampirkan di obrolan ini ke Data FastMoss di website. Setelah tersimpan, status join creator (belum join / terindikasi Saturnine / sudah terdaftar) dihitung otomatis dan tim bisa melihat kontaknya di website. Pakai setelah nama produknya jelas.",
  input_schema: { type: "object", properties: { produk: { type: "string", description: "Nama produk yang datanya diekspor, misal KIME Jeju Soap" } }, required: ["produk"] },
};

export function ekstraFastmoss(kandidat: Meta[], staffId: string | null): Ekstra | null {
  const files = kandidat.filter((f) => SPREADSHEET.test(f.tipe));
  if (!files.length) return null;
  return {
    alat: [ALAT],
    jalankan: async (_nama, input) => {
      const produk = String(input?.produk || "").trim().slice(0, 200);
      if (!produk) return "GAGAL: nama produk wajib diisi. Tanyakan dulu ke pengirim.";
      for (const f of [...files].reverse()) {
        const { data: ada } = await db.from("fastmoss_uploads").select("id").eq("sumber_path", f.path).maybeSingle();
        if (ada) continue;
        // File sebesar ini bukan ekspor FastMoss biasa dan bisa menghabiskan memori server.
        if ((f.ukuran || 0) > 3 * 1048576) continue;
        const rows = await bacaBaris(f);
        if (!rows) continue;
        const { data: cocok } = await db.from("brand_products").select("id").ilike("nama_produk", `%${produk}%`).limit(2);
        const bp = cocok && cocok.length === 1 ? cocok[0].id : null;
        const { data: n, error } = await db.rpc("fastmoss_simpan", { p_staff: staffId, p_produk: produk, p_brand_product_id: bp, p_file: f.nama, p_rows: rows, p_sumber_path: f.path });
        if (error) return "GAGAL menyimpan: " + error.message;
        return `TERSIMPAN: ${n} creator dari file "${f.nama}" untuk produk "${produk}". Status join sudah dihitung. Hasil filter prioritas (Caca = GMV di atas Rp50 jt, Riche = GMV Rp5–50 jt) otomatis dikirim Nadine ke grup Lark tim dalam 1 menit. Daftar lengkap + kontak di website: Kantor AI > Data FastMoss.`;
      }
      return "Tidak ada file ekspor FastMoss baru di obrolan ini (mungkin sudah tersimpan sebelumnya, atau file-nya bukan ekspor data creator FastMoss).";
    },
  };
}
