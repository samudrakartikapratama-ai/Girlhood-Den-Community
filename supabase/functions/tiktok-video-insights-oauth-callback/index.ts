import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// App "Girlhood Den Video Insights" di developers.tiktok.com (Login Kit)
// Scope: user.info.basic, user.info.stats, video.list
// Supabase tidak mengizinkan edge function menampilkan HTML, jadi hasilnya selalu dikembalikan
// lewat redirect ke website (tt=ok / tt=gagal&pesan=...), dan website yang menampilkan pesannya.
// Format state: [w:][sandbox:]<member_id>
//   w:       = izin dibuka di jendela terpisah; website menutup jendela itu dan memberi tahu halaman utama
//   sandbox: = pakai kredensial Sandbox
const PROD = { key: Deno.env.get("TIKTOK_VIDEO_INSIGHTS_CLIENT_KEY"), secret: Deno.env.get("TIKTOK_VIDEO_INSIGHTS_CLIENT_SECRET") };
const SANDBOX = { key: Deno.env.get("TIKTOK_VIDEO_INSIGHTS_SANDBOX_CLIENT_KEY"), secret: Deno.env.get("TIKTOK_VIDEO_INSIGHTS_SANDBOX_CLIENT_SECRET") };
const REDIRECT_URI = "https://ovfwbjeotrhkzjaxpuwq.supabase.co/functions/v1/tiktok-video-insights-oauth-callback";
// Creator dikembalikan ke website resmi (domain yang sama dengan Website URL di TikTok Developer).
const KEMBALI = "https://girlhoodden.com/sample-request.html";

function bacaState(raw: string) {
  let s = raw || "";
  const jendela = s.startsWith("w:"); if (jendela) s = s.slice(2);
  const sandbox = s.startsWith("sandbox:"); if (sandbox) s = s.slice(8);
  return { jendela, sandbox, memberId: s };
}

function balik(st: { jendela: boolean; sandbox: boolean }, ok: boolean, pesan = "") {
  const p = new URLSearchParams({ statistik: "1", tt: ok ? "ok" : "gagal" });
  if (pesan) p.set("pesan", pesan.slice(0, 200));
  if (st.sandbox) p.set("vi_sandbox", "1");
  if (st.jendela) p.set("jendela", "1");
  return new Response(null, { status: 302, headers: { Location: KEMBALI + "?" + p.toString() } });
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const st = bacaState(url.searchParams.get("state") || "");
  try {
    const code = url.searchParams.get("code");
    const err = url.searchParams.get("error");

    if (err) return balik(st, false, "Izin dibatalkan atau ditolak TikTok. Coba hubungkan lagi.");
    if (!code) return balik(st, false, "Kode otorisasi dari TikTok tidak diterima. Coba hubungkan lagi.");

    const k = st.sandbox ? SANDBOX : PROD;
    if (!k.key || !k.secret) return balik(st, false, "Server belum siap. Hubungi tim Girlhood Den.");

    const tr = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
      body: new URLSearchParams({ client_key: k.key, client_secret: k.secret, code, grant_type: "authorization_code", redirect_uri: REDIRECT_URI }).toString(),
    });
    const t = await tr.json();
    if (!t.access_token) return balik(st, false, "TikTok menolak permintaan token: " + (t.error_description || t.error || "tidak diketahui"));

    let profil: any = null;
    try {
      const ir = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,follower_count,following_count,likes_count,video_count", { headers: { Authorization: "Bearer " + t.access_token } });
      const u = (await ir.json())?.data?.user || {};
      profil = { display_name: u.display_name || null, avatar_url: u.avatar_url || null, followers: u.follower_count ?? null, following: u.following_count ?? null, likes: u.likes_count ?? null, videos: u.video_count ?? null };
    } catch (_e) { /* profil diambil lagi saat creator membuka statistik */ }

    let memberId: string | null = null;
    if (st.memberId) {
      const { data: mr } = await db.from("members").select("id").eq("id", st.memberId).maybeSingle();
      if (mr) memberId = mr.id;
    }
    if (!memberId) return balik(st, false, "Sesi Girlhood Den tidak dikenali. Login dulu, lalu hubungkan lagi.");

    // Satu creator satu akun: hapus koneksi lama milik creator ini kalau ganti akun.
    await db.from("creator_tiktok_video_insights_authorizations").delete().eq("member_id", memberId).neq("open_id", t.open_id);
    const { error: e2 } = await db.from("creator_tiktok_video_insights_authorizations").upsert({
      open_id: t.open_id, member_id: memberId, is_sandbox: st.sandbox, profil,
      display_name: profil?.display_name || null, avatar_url: profil?.avatar_url || null, granted_scopes: t.scope || null,
      access_token: t.access_token, access_token_expire_in: t.expires_in, refresh_token: t.refresh_token, refresh_token_expire_in: t.refresh_expires_in,
      updated_at: new Date().toISOString(),
    }, { onConflict: "open_id" });
    if (e2) return balik(st, false, "Gagal menyimpan koneksi. Coba lagi sebentar.");

    return balik(st, true);
  } catch (e) {
    return balik(st, false, "Terjadi kesalahan: " + String(e));
  }
});
