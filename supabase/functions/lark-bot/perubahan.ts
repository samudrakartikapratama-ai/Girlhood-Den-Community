import { db, type Ekstra } from "./otak.ts";

// Pengajuan perubahan data website (username, alamat, HP, bekukan/aktifkan, lainnya, bug).
// Tidak ada yang berubah sebelum CEO klik "Setujui" di halaman Kantor AI.
const ALAT = {
  name: "ajukan_perubahan",
  description: "Ajukan perubahan data website atau laporan bug ke CEO untuk disetujui. Jenis: 'username' (ganti username TikTok creator; isi baru.username), 'alamat' (isi baru.alamat, opsional baru.patokan & baru.kode_pos), 'no_hp' (isi baru.no_hp), 'bekukan' / 'aktifkan' (akun creator), 'lainnya' (perubahan lain, jelaskan di alasan), 'bug' (masalah di website, jelaskan di alasan: halaman, apa yang terjadi, langkah). Untuk jenis yang menyangkut creator, isi 'creator' dengan username TikTok creator saat ini. Perubahan BARU dijalankan setelah CEO menyetujui; sampaikan itu ke penanya.",
  input_schema: {
    type: "object",
    properties: {
      jenis: { type: "string", enum: ["username", "alamat", "no_hp", "bekukan", "aktifkan", "lainnya", "bug"] },
      creator: { type: "string", description: "Username TikTok creator saat ini (tanpa @), wajib untuk username/alamat/no_hp/bekukan/aktifkan" },
      baru: { type: "object", description: "Data baru, misal {\"username\":\"namabaru\"} atau {\"alamat\":\"...\",\"kode_pos\":\"...\"} atau {\"no_hp\":\"08...\"}" },
      alasan: { type: "string", description: "Alasan / penjelasan singkat dari penanya" },
    },
    required: ["jenis", "alasan"],
  },
};
const PERLU_CREATOR = ["username", "alamat", "no_hp", "bekukan", "aktifkan"];
const handle = (s: string) => String(s || "").trim().replace(/^.*@/, "").replace(/[/?#].*$/, "").toLowerCase();

export function ekstraPerubahan(oleh: string, sumber: "website" | "lark"): Ekstra {
  return {
    alat: [ALAT],
    jalankan: async (_n, input) => {
      const jenis = String(input?.jenis || "");
      if (!ALAT.input_schema.properties.jenis.enum.includes(jenis)) return "GAGAL: jenis tidak dikenal.";
      const alasan = String(input?.alasan || "").trim().slice(0, 1000);
      const baru = input?.baru && typeof input.baru === "object" ? input.baru : {};
      let memberId: string | null = null, username: string | null = null, lama: Record<string, unknown> = {};
      if (PERLU_CREATOR.includes(jenis)) {
        const h = handle(input?.creator);
        if (!h) return "GAGAL: sebutkan username TikTok creator-nya dulu.";
        const { data: cocok } = await db.from("members").select("id, tiktok_profile_link, alamat, patokan, kode_pos, no_hp, is_frozen, status")
          .ilike("tiktok_profile_link", `%@${h}%`).limit(5);
        const pas = (cocok || []).filter((m: any) => handle(m.tiktok_profile_link) === h);
        if (!pas.length) return `GAGAL: creator @${h} tidak ditemukan di website. Pastikan username-nya benar.`;
        if (pas.length > 1) return `GAGAL: ada ${pas.length} akun dengan username @${h}. Minta CEO cek manual.`;
        const m: any = pas[0];
        memberId = m.id; username = h;
        if (jenis === "username") {
          const b = handle(baru.username);
          if (!/^[a-z0-9._]{2,24}$/.test(b)) return "GAGAL: username baru tidak valid (huruf kecil, angka, titik, garis bawah).";
          baru.username = b; lama = { username: h };
        } else if (jenis === "alamat") {
          if (!String(baru.alamat || "").trim()) return "GAGAL: alamat baru belum diisi.";
          lama = { alamat: m.alamat, patokan: m.patokan, kode_pos: m.kode_pos };
        } else if (jenis === "no_hp") {
          if (!/^\+?[0-9]{8,15}$/.test(String(baru.no_hp || "").replace(/[^0-9+]/g, ""))) return "GAGAL: nomor HP baru tidak valid.";
          lama = { no_hp: m.no_hp };
        } else lama = { dibekukan: !!m.is_frozen, status: m.status };
      } else if (!alasan) return "GAGAL: jelaskan dulu perubahan atau bug-nya.";
      const { data, error } = await db.from("kantor_perubahan").insert({
        jenis, member_id: memberId, username, lama, baru, alasan, diminta_oleh: oleh.slice(0, 120), sumber,
      }).select("id").single();
      if (error) return "GAGAL mengajukan: " + error.message;
      // Hasil untuk karyawan AI sengaja TANPA data lama (alamat/HP lama tidak boleh dibaca AI).
      return `DIAJUKAN #${data.id} (${jenis}${username ? " @" + username : ""}). Menunggu persetujuan CEO di halaman Kantor AI; belum ada yang berubah sampai CEO menyetujui.`;
    },
  };
}
