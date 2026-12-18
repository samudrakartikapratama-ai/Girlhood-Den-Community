// Kandidat MCN Solo: simpan foto wajah dan video tes kamera ke Google Drive perusahaan.
// HP tim mengunggah langsung ke Google lewat link unggah sekali pakai; tim tidak pernah mendapat akses ke Drive.
// Hanya pimpinan yang bisa membuka file. Izin Google dibatasi drive.file (hanya file yang dibuat Aura).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const KUNCI_SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(URL_SB, KUNCI_SR, { auth: { persistSession: false } });
const G_ID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const G_RAHASIA = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const EMAIL_DRIVE = "samudrakartikapratama@gmail.com";
const BALIK = URL_SB + "/functions/v1/kandidat-drive";
const SCOPE = "https://www.googleapis.com/auth/drive.file openid email";
const FOLDER_INDUK = "Aura MCN Solo";
const BATAS = { foto: 10 * 1024 * 1024, tes_kamera: 500 * 1024 * 1024, ulang: 300 * 1024 * 1024 } as const;
const ASAL = [/^https:\/\/(www\.)?girlhoodden\.com$/, /^http:\/\/localhost:8777$/];
const cors = (o: string) => ({
  "access-control-allow-origin": ASAL.some((r) => r.test(o)) ? o : "https://girlhoodden.com",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS", "vary": "origin",
});

function idSesi(jwt: string): string | null {
  try { return JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).session_id || null; } catch { return null; }
}
// Peran dari fungsi database yang sama dengan halaman (mcn_akses), plus cek sesi passkey.
async function penggunaDari(req: Request) {
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data } = await db.auth.getUser(jwt);
  if (!data?.user) return null;
  const { data: s } = await db.from("internal_staff").select("id, nama").eq("auth_user_id", data.user.id).eq("is_active", true).maybeSingle();
  if (!s) return null;
  const sesi = idSesi(jwt);
  const { data: sah } = sesi ? await db.rpc("aura_sesi_sah", { p_sesi: sesi, p_staff: s.id }) : { data: false };
  if (sah !== true) return null;
  const pengguna = createClient(URL_SB, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: "Bearer " + jwt } }, auth: { persistSession: false } });
  const { data: akses } = await pengguna.rpc("mcn_akses");
  if (akses !== "pimpinan" && akses !== "mcn") return null;
  return { id: s.id as string, nama: s.nama as string, pimpinan: akses === "pimpinan" };
}

// ---------- Google ----------
let tokenCache: { token: string; habis: number } | null = null;
async function tokenAkses(): Promise<string> {
  if (tokenCache && tokenCache.habis > Date.now() + 60_000) return tokenCache.token;
  const { data: g } = await db.from("mcn_google").select("refresh_token").eq("id", 1).maybeSingle();
  if (!g?.refresh_token) throw new Error("DRIVE_BELUM_TERSAMBUNG");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: G_ID, client_secret: G_RAHASIA, refresh_token: g.refresh_token, grant_type: "refresh_token" }),
  });
  const j = await r.json();
  if (!r.ok) { console.error("token google", j.error); throw new Error("DRIVE_PERLU_DISAMBUNG_ULANG"); }
  tokenCache = { token: j.access_token, habis: Date.now() + (j.expires_in || 3600) * 1000 };
  return tokenCache.token;
}
async function drive(path: string, init: RequestInit = {}) {
  const t = await tokenAkses();
  const r = await fetch("https://www.googleapis.com/drive/v3/" + path, { ...init, headers: { ...(init.headers || {}), authorization: "Bearer " + t } });
  if (!r.ok) { console.error("drive", path.split("?")[0], r.status, await r.text()); throw new Error("DRIVE_GAGAL"); }
  return r;
}
async function buatFolder(nama: string, induk?: string): Promise<string> {
  const r = await drive("files?fields=id", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: nama, mimeType: "application/vnd.google-apps.folder", ...(induk ? { parents: [induk] } : {}) }),
  });
  return (await r.json()).id;
}
async function folderKandidat(k: { id: string; nama: string; angkatan: number; drive_folder_id: string | null }) {
  if (k.drive_folder_id) return k.drive_folder_id;
  const { data: g } = await db.from("mcn_google").select("folder_id").eq("id", 1).single();
  const id = await buatFolder(`Angkatan ${k.angkatan} · ${k.nama}`, g!.folder_id);
  await db.from("mcn_kandidat").update({ drive_folder_id: id }).eq("id", k.id);
  return id;
}

const acak = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
const halaman = (judul: string, isi: string) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${judul}</title>` +
  `<body style="background:#000;color:#f6efe9;font:16px/1.5 system-ui;padding:40px 24px;max-width:480px;margin:auto"><h1 style="font-size:22px">${judul}</h1><p>${isi}</p></body>`,
  { headers: { "content-type": "text/html; charset=utf-8" } });

// Google mengarahkan kembali ke sini setelah skp menekan Izinkan.
async function terimaIzin(url: URL) {
  const kode = url.searchParams.get("code"), state = url.searchParams.get("state");
  const { data: g } = await db.from("mcn_google").select("oauth_state, oauth_state_at").eq("id", 1).maybeSingle();
  const segar = g?.oauth_state_at && Date.now() - new Date(g.oauth_state_at).getTime() < 15 * 60_000;
  if (!kode || !state || !g?.oauth_state || state !== g.oauth_state || !segar) return halaman("Sambungan gagal", "Link izin sudah kedaluwarsa. Buka Aura dan tekan Sambungkan Drive lagi.");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: kode, client_id: G_ID, client_secret: G_RAHASIA, redirect_uri: BALIK, grant_type: "authorization_code" }),
  });
  const j = await r.json();
  if (!r.ok || !j.refresh_token) { console.error("tukar kode", j.error); return halaman("Sambungan gagal", "Google tidak memberi izin. Coba sambungkan lagi dari Aura."); }
  const email = JSON.parse(atob(j.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email;
  if (String(email).toLowerCase() !== EMAIL_DRIVE) return halaman("Akun salah", `Yang dipakai ${email}. Masuk dengan ${EMAIL_DRIVE}, lalu sambungkan lagi dari Aura.`);
  // Google memberi kotak centang per izin; kalau izin Drive tidak dicentang, sambungan tidak disimpan
  if (!String(j.scope || "").split(" ").includes("https://www.googleapis.com/auth/drive.file"))
    return halaman("Izin Drive belum dicentang", "Di layar Google tadi, centang kotak izin Google Drive sebelum menekan Lanjutkan. Buka Aura, menu Kandidat, lalu tekan Sambungkan Drive lagi.");
  tokenCache = { token: j.access_token, habis: Date.now() + (j.expires_in || 3600) * 1000 };
  const { data: ada } = await db.from("mcn_google").select("folder_id").eq("id", 1).single();
  const folder = ada?.folder_id || await buatFolder(FOLDER_INDUK);
  await db.from("mcn_google").update({ refresh_token: j.refresh_token, email, folder_id: folder, oauth_state: null, diperbarui_at: new Date().toISOString() }).eq("id", 1);
  return halaman("Drive tersambung", `Video dan foto kandidat akan masuk ke folder "${FOLDER_INDUK}" di ${EMAIL_DRIVE}. Tab ini boleh ditutup.`);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET" && url.searchParams.has("state")) {
    try { return await terimaIzin(url); }
    catch (e) { console.error("izin", e); tokenCache = null; return halaman("Sambungan gagal", "Google menolak membuat folder. Buka Aura, menu Kandidat, lalu tekan Sambungkan Drive lagi."); }
  }
  const asal = req.headers.get("origin") || "";
  const h = cors(asal);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const balas = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...h, "content-type": "application/json" } });
  if (req.method !== "POST") return balas({ galat: "metode" }, 405);
  try {
    const p = await penggunaDari(req);
    if (!p) return balas({ galat: "Tidak punya akses" }, 403);
    const b = await req.json().catch(() => ({}));

    if (b.aksi === "hubungkan") {
      if (!p.pimpinan) return balas({ galat: "Hanya Leader yang bisa menyambungkan Drive" }, 403);
      if (!G_ID || !G_RAHASIA) return balas({ galat: "Kunci Google belum dipasang" }, 500);
      const state = acak();
      await db.from("mcn_google").upsert({ id: 1, oauth_state: state, oauth_state_at: new Date().toISOString() });
      const q = new URLSearchParams({ client_id: G_ID, redirect_uri: BALIK, response_type: "code", scope: SCOPE,
        access_type: "offline", prompt: "consent", login_hint: EMAIL_DRIVE, state });
      return balas({ url: "https://accounts.google.com/o/oauth2/v2/auth?" + q });
    }

    if (b.aksi === "unggah") {
      const jenis = String(b.jenis) as keyof typeof BATAS;
      const ukuran = Number(b.ukuran), mime = String(b.mime || "");
      if (!(jenis in BATAS)) return balas({ galat: "Jenis berkas tidak dikenal" }, 400);
      if (!(ukuran > 0 && ukuran <= BATAS[jenis])) return balas({ galat: "Ukuran berkas terlalu besar" }, 400);
      if (jenis === "foto" ? !/^image\/(jpeg|png|webp)$/.test(mime) : !/^video\//.test(mime)) return balas({ galat: "Format berkas tidak cocok" }, 400);
      if (!ASAL.some((r) => r.test(asal))) return balas({ galat: "Asal tidak dikenal" }, 403);
      const { data: k } = await db.from("mcn_kandidat").select("id, nama, angkatan, drive_folder_id, status").eq("id", b.kandidat_id).maybeSingle();
      if (!k) return balas({ galat: "Kandidat tidak ditemukan" }, 404);
      const folder = await folderKandidat(k);
      const waktu = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" }).replace(/[: ]/g, "-").slice(0, 16);
      const ext = jenis === "foto" ? "jpg" : (mime.split("/")[1] || "mp4").replace(/[^a-z0-9]/g, "").slice(0, 5);
      // Sesi unggah dibuat di server dengan header Origin Aura, jadi HP bisa mengirim langsung ke Google tanpa memegang kunci.
      const t = await tokenAkses();
      const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", {
        method: "POST",
        headers: { authorization: "Bearer " + t, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": mime,
          "x-upload-content-length": String(ukuran), origin: asal },
        body: JSON.stringify({ name: `${jenis} ${waktu}.${ext}`, parents: [folder],
          appProperties: { kandidat: k.id, jenis, oleh: p.id } }),
      });
      if (!r.ok) { console.error("sesi unggah", r.status, await r.text()); return balas({ galat: "Google menolak unggahan" }, 502); }
      return balas({ url: r.headers.get("location") });
    }

    if (b.aksi === "selesai") {
      const fid = String(b.file_id || "");
      if (!/^[\w-]{10,200}$/.test(fid)) return balas({ galat: "Id berkas tidak valid" }, 400);
      const f = await (await drive(`files/${fid}?fields=id,size,parents,appProperties`)).json();
      const { data: k } = await db.from("mcn_kandidat").select("id, drive_folder_id").eq("id", b.kandidat_id).maybeSingle();
      // berkas hanya dicatat kalau memang dibuat Aura untuk kandidat ini, di folder kandidat ini
      if (!k || f.appProperties?.kandidat !== k.id || !(f.parents || []).includes(k.drive_folder_id)) return balas({ galat: "Berkas tidak cocok" }, 400);
      const jenis = f.appProperties.jenis;
      const { error } = await db.from("mcn_berkas").insert({ kandidat_id: k.id, jenis, drive_file_id: fid, ukuran: Number(f.size) || null,
        hp: String(b.hp || "").slice(0, 60) || null, diunggah_oleh: p.id });
      if (error && error.code !== "23505") throw error;
      if (jenis === "foto") await db.from("mcn_kandidat").update({ foto_drive_id: fid }).eq("id", k.id);
      return balas({ ok: true });
    }

    if (b.aksi === "lihat") {
      if (!p.pimpinan) return balas({ galat: "Hanya Leader yang bisa membuka berkas" }, 403);
      const { data: x } = b.berkas_id
        ? await db.from("mcn_berkas").select("drive_file_id").eq("id", b.berkas_id).maybeSingle()
        : await db.from("mcn_kandidat").select("drive_file_id:foto_drive_id").eq("id", b.kandidat_id).maybeSingle();
      if (!x?.drive_file_id) return balas({ galat: "Berkas tidak ditemukan" }, 404);
      if (b.gambar) { // foto kecil ditampilkan langsung di Aura
        const r = await drive(`files/${x.drive_file_id}?alt=media`);
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf.length > 3 * 1024 * 1024) return balas({ galat: "Foto terlalu besar" }, 413);
        let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return balas({ data: "data:" + (r.headers.get("content-type") || "image/jpeg") + ";base64," + btoa(s) });
      }
      const f = await (await drive(`files/${x.drive_file_id}?fields=webViewLink`)).json();
      return balas({ url: f.webViewLink });
    }

    return balas({ galat: "Aksi tidak dikenal" }, 400);
  } catch (e) {
    const m = String((e as Error).message || e);
    if (m === "DRIVE_BELUM_TERSAMBUNG") return balas({ galat: "Drive belum disambungkan Leader", kode: m }, 409);
    if (m === "DRIVE_PERLU_DISAMBUNG_ULANG") return balas({ galat: "Sambungan Drive putus, Leader perlu menyambungkan ulang", kode: m }, 409);
    console.error(e);
    return balas({ galat: "Gagal, coba lagi" }, 500);
  }
});
