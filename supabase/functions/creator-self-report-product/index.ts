import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const supabaseAdmin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };

const BATAS_HARI_VIDEO_LAMA = 2; // produk sendiri: video paling lama diposting H-2 dari tanggal lapor (5 Okt 2026, sebelumnya H-1)

const FOTO_REJECT_REASONS: Record<string, string> = {
  produk_tidak_sesuai: "Produk tidak sesuai dengan yang diminta",
  foto_kurang_jelas: "Foto kurang jelas, ulangi fotonya"
};
const FOTO_REJECT_RECO: Record<string, string> = {
  produk_tidak_sesuai: "Coba cek lagi katalog produk brand ini, terus ajukan produk yang sesuai ya!",
  foto_kurang_jelas: "Yuk foto ulang produknya dengan pencahayaan yang lebih jelas, terus ajukan lagi ya!"
};

// Alasan penolakan Report VT dengan bahasa halus.
// Format pemberitahuan: "Video untuk [produk] belum bisa kami terima ya kak 🙏 karena ... 💕"
const VT_ALASAN_KODE = ["video_lama", "duplikat", "bukan_akun", "tanpa_kerkun"];
function alasanHalus(kode: string, ctx: { postedStr?: string | null; cutoffStr?: string; pemilik?: string | null; terdaftar?: string | null; sumber?: string | null }): string {
  if (kode === "duplikat") return "karena video ini sudah pernah dilaporkan sebelumnya. Satu video cukup dilaporkan sekali ya kak, yuk lapor video yang lain \ud83d\udc95";
  if (kode === "bukan_akun") return "karena videonya dari akun " + (ctx.pemilik ? "@" + ctx.pemilik : "lain") + ", bukan akun yang terdaftar di Girlhood Den" + (ctx.terdaftar ? " (@" + ctx.terdaftar + ")" : "") + ". Kalau itu akun kedua kakak, kabari tim kami ya \ud83d\udc95";
  if (kode === "tanpa_kerkun") return "karena di data TikTok, video ini belum tercatat pakai produk versi Saturnine. Cek etalase kamu: kalau ada dua produk yang sama, hapus yang komisinya lebih kecil, lalu pasang ulang versi Saturnine dari link di Girlhood Den dan lapor lagi \ud83d\udc95";
  // video_lama
  if (ctx.sumber && ctx.sumber !== "self_report") return "karena video ini diposting sebelum kakak request sample. Yuk buat video baru, nanti langsung kami cek lagi \ud83d\udc95";
  return "karena video ini diposting " + (ctx.postedStr ? "tgl " + ctx.postedStr + ", " : "") + "paling lambat videonya diposting tgl " + ctx.cutoffStr + " (H-" + BATAS_HARI_VIDEO_LAMA + " dari tanggal lapor). Yuk buat video baru, nanti langsung kami cek lagi \ud83d\udc95";
}
const ALASAN_INTERNAL: Record<string, string> = {
  video_lama: "Video lama", duplikat: "Duplikat", bukan_akun: "Bukan akun sendiri", tanpa_kerkun: "Tidak pakai keranjang link Saturnine"
};
function tiktokUsername(link: string | null | undefined): string | null {
  const m = String(link || "").match(/@([A-Za-z0-9._]+)/);
  return m ? m[1].toLowerCase() : null;
}
function batasTanggal(submittedAt: string): string {
  const d = new Date(submittedAt); d.setDate(d.getDate() - BATAS_HARI_VIDEO_LAMA);
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
}
async function tandaLaporan(ids: string[]): Promise<Record<string, any[]>> {
  const hasil: Record<string, any[]> = {};
  for (let i = 0; i < ids.length; i += 400) {
    const { data } = await supabaseAdmin.rpc("vt_cek_laporan", { p_ids: ids.slice(i, i + 400) });
    for (const r of (data || []) as any[]) hasil[r.vt_id] = r.tanda || [];
  }
  return hasil;
}

function pesanError(e: unknown): string {
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    const bagian = [o.message, o.details, o.hint, o.code].filter(Boolean).join(" | ");
    if (bagian) return bagian;
  }
  return String(e);
}

async function getMemberId(req: Request): Promise<string | null> {
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace("Bearer ", "").trim();
  if (!token) return null;
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: member } = await supabaseAdmin.from("members").select("id").eq("user_id", data.user.id).maybeSingle();
  return member?.id || null;
}

async function verifyInternal(req: Request): Promise<string | null> {
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace("Bearer ", "").trim();
  if (!token) return null;
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: staff } = await supabaseAdmin.from("internal_staff").select("id").eq("auth_user_id", data.user.id).eq("is_active", true).maybeSingle();
  return staff ? data.user.id : null;
}

// ===== Aturan 30 Sep (aktif hanya kalau app_config.aturan_30sep = 'on') =====
async function aturanBaru(): Promise<boolean> {
  const { data } = await supabaseAdmin.from("app_config").select("value").eq("key", "aturan_30sep").maybeSingle();
  return data?.value === "on";
}

// actions: 'submit' (creator) | 'list_pending' | 'decide' (foto, internal) | 'list_pending_vt' | 'decide_vt' (internal)
// Verifikasi VT berisi laporan yang ditandai mencurigakan oleh sistem atau belum bisa dipastikan otomatis.
// Poin: aturan & pembayaran hanya di database (poin_vt_hak, poin_tertahan_berikan, sow_tuntas_susulan).
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const body = await req.json();
    const action = body.action;

    if (action === "submit") {
      const memberId = await getMemberId(req);
      if (!memberId) return json({ valid: false, error: "Sesi tidak valid, login ulang." }, 401);

      if (await aturanBaru()) {
        const { data: me } = await supabaseAdmin.from("members").select("status, is_frozen").eq("id", memberId).maybeSingle();
        if (!me || me.status !== "verified") return json({ valid: false, errorType: "nonaktif", error: "Akun kamu sudah tidak aktif." }, 403);
        if (me.is_frozen) return json({ valid: false, errorType: "frozen", error: "Akun kamu sedang dibekukan, jadi belum bisa melaporkan produk milik sendiri." }, 403);
      }

      const { brandProductId, fotoBase64, fotoContentType } = body;
      if (!brandProductId || !fotoBase64) {
        return json({ valid: false, error: "Produk dan foto bukti wajib diisi." }, 400);
      }

      const { data: existing } = await supabaseAdmin.from("self_reported_products")
        .select("id").eq("member_id", memberId).eq("brand_product_id", brandProductId).eq("status", "pending").maybeSingle();
      if (existing) return json({ valid: false, error: "Kamu sudah pernah ajukan produk ini, tunggu direview internal dulu." }, 400);

      const { data: alreadyApproved } = await supabaseAdmin.from("sample_requests")
        .select("id").eq("member_id", memberId).eq("brand_product_id", brandProductId).eq("status", "approved").limit(1).maybeSingle();
      if (alreadyApproved) {
        return json({ valid: false, errorType: "already_approved", sampleRequestId: alreadyApproved.id,
          error: "Produk ini udah pernah di-approve sebelumnya. Nggak perlu ajuin ulang -- langsung submit link video-nya di Report VT ya." }, 400);
      }

      const bytes = Uint8Array.from(atob(fotoBase64), c => c.charCodeAt(0));
      const ext = (fotoContentType || "image/jpeg").includes("png") ? "png" : "jpg";
      const fileName = "selfreport-" + memberId + "-" + Date.now() + "." + ext;
      const { error: upErr } = await supabaseAdmin.storage.from("delivery-confirmations").upload(fileName, bytes, { contentType: fotoContentType || "image/jpeg" });
      if (upErr) return json({ valid: false, error: "Gagal upload foto: " + upErr.message }, 400);
      const { data: urlData } = supabaseAdmin.storage.from("delivery-confirmations").getPublicUrl(fileName);

      const { data: rejectedBefore } = await supabaseAdmin.from("self_reported_products")
        .select("id").eq("member_id", memberId).eq("brand_product_id", brandProductId).eq("status", "rejected")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();

      let rowId: string;
      if (rejectedBefore) {
        const { error: updErr } = await supabaseAdmin.from("self_reported_products").update({
          status: "pending", foto_bukti_url: urlData.publicUrl, rejection_reason: null,
          decided_by: null, decided_at: null, created_at: new Date().toISOString()
        }).eq("id", rejectedBefore.id);
        if (updErr) return json({ valid: false, error: updErr.message }, 400);
        rowId = rejectedBefore.id;
      } else {
        const { data: row, error: insErr } = await supabaseAdmin.from("self_reported_products")
          .insert({ member_id: memberId, brand_product_id: brandProductId, foto_bukti_url: urlData.publicUrl })
          .select("id").single();
        if (insErr) return json({ valid: false, error: insErr.message }, 400);
        rowId = row.id;
      }

      return json({ valid: true, id: rowId });
    }

    if (action === "list_pending") {
      const ok = await verifyInternal(req);
      if (!ok) return json({ valid: false, error: "Sesi internal tidak valid." }, 401);
      const { data, error } = await supabaseAdmin.from("self_reported_products")
        .select("id, foto_bukti_url, created_at, members(nama, no_hp), brand_products(nama_produk, tipe_sow, brand_id, foto_urls, brands(nama_brand))")
        .eq("status", "pending").order("created_at", { ascending: false });
      if (error) return json({ valid: false, error: "Gagal ambil daftar foto: " + pesanError(error) }, 400);
      return json({ valid: true, rows: data });
    }

    if (action === "decide") {
      const userId = await verifyInternal(req);
      if (!userId) return json({ valid: false, error: "Sesi internal tidak valid." }, 401);
      const { id, decision, reasonKey } = body;
      if (!id || !["approve", "reject"].includes(decision)) {
        return json({ valid: false, error: "id dan decision valid wajib diisi." }, 400);
      }

      const { data: row, error: getErr } = await supabaseAdmin.from("self_reported_products")
        .select("*, brand_products(nama_produk, tipe_sow, brands(nama_brand))").eq("id", id).maybeSingle();
      if (getErr || !row) return json({ valid: false, error: "Data tidak ditemukan." }, 404);

      if (decision === "reject") {
        if (!reasonKey || !FOTO_REJECT_REASONS[reasonKey]) {
          return json({ valid: false, error: "Alasan penolakan wajib dipilih." }, 400);
        }
        const reasonText = FOTO_REJECT_REASONS[reasonKey];
        const recoText = FOTO_REJECT_RECO[reasonKey];
        await supabaseAdmin.from("self_reported_products").update({
          status: "rejected", decided_by: userId, decided_at: new Date().toISOString(), rejection_reason: reasonText
        }).eq("id", id);
        await supabaseAdmin.from("notifications").insert({
          kategori: "status", member_id: row.member_id,
          detail_text: "Pengajuan 'Sudah Punya Produk' untuk " + (row as any).brand_products?.nama_produk + " ditolak. Alasan: " + reasonText + ". " + recoText
        });
        return json({ valid: true });
      }

      const { data: newReqId, error: reqErr } = await supabaseAdmin.rpc("approve_self_report", {
        p_member_id: row.member_id,
        p_brand_product_id: row.brand_product_id,
        p_tipe_sow: (row as any).brand_products?.tipe_sow || "VT"
      });
      if (reqErr) {
        const msg = reqErr.message || "";
        if (msg.includes("SELF_REPORT_FREEZE")) {
          return json({ valid: false, error: "Creator masih punya brand aktif yang SOW-nya udah mulai jalan (barang udah dikonfirmasi terima) tapi belum kelar. Minta creator selesaikan dulu minimal 1 brand sebelum ajuan ini bisa di-approve." }, 400);
        }
        return json({ valid: false, error: msg }, 400);
      }

      await supabaseAdmin.from("self_reported_products").update({
        status: "approved", sample_request_id: newReqId, decided_by: userId, decided_at: new Date().toISOString()
      }).eq("id", id);

      await supabaseAdmin.from("notifications").insert({
        kategori: "status", member_id: row.member_id,
        detail_text: "Pengajuan 'Sudah Punya Produk' untuk " + (row as any).brand_products?.nama_produk + " disetujui! Langsung bisa Report VT sekarang."
      });

      return json({ valid: true, sampleRequestId: newReqId });
    }

    if (action === "list_pending_vt") {
      const ok = await verifyInternal(req);
      if (!ok) return json({ valid: false, error: "Sesi internal tidak valid." }, 401);
      // Semua laporan yang menunggu keputusan internal: produk sendiri (antrean lama) + laporan mencurigakan dari mana pun.
      const { data, error } = await supabaseAdmin.from("vt_reports")
        .select("id, video_url, submitted_at, video_posted_at, sample_request_id, sample_requests!inner(member_id, sumber, members(nama), brand_products(nama_produk))")
        .eq("status", "pending")
        .order("submitted_at", { ascending: false })
        .limit(500);
      if (error) return json({ valid: false, error: "Gagal ambil daftar VT: " + pesanError(error) }, 400);

      const ids = (data || []).map((r: any) => r.id);
      const tanda = await tandaLaporan(ids);
      const saran: Record<string, string> = {};
      for (let i = 0; i < ids.length; i += 200) {
        const { data: pt } = await supabaseAdmin.from("poin_tertahan").select("vt_report_id, alasan").in("vt_report_id", ids.slice(i, i + 200)).eq("status", "perlu_cek");
        for (const p of pt || []) if (p.alasan && !saran[p.vt_report_id]) saran[p.vt_report_id] = p.alasan;
      }
      const rows = (data || []).map((r: any) => {
        const cutoffStr = batasTanggal(r.submitted_at);
        const postedStr = r.video_posted_at ? new Date(r.video_posted_at).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }) : null;
        const sumber = r.sample_requests?.sumber || "sow";
        return {
          vtId: r.id,
          videoUrl: r.video_url,
          submittedAt: r.submitted_at,
          videoPostedAt: r.video_posted_at || null,
          // null = tanggal posting belum terbaca (cek manual); true = lewat batas; false = masuk batas
          videoLama: sumber === "self_report" && postedStr ? (postedStr < cutoffStr) : null,
          creatorName: r.sample_requests?.members?.nama || "-",
          produkName: r.sample_requests?.brand_products?.nama_produk || "-",
          cutoffDateStr: cutoffStr,
          batasHari: BATAS_HARI_VIDEO_LAMA,
          jenis: sumber === "self_report" ? "Produk sendiri" : "Request Sample",
          tanda: tanda[r.id] || [],
          saran: saran[r.id] || null
        };
      });
      return json({ valid: true, rows });
    }

    if (action === "decide_vt") {
      const userId = await verifyInternal(req);
      if (!userId) return json({ valid: false, error: "Sesi internal tidak valid." }, 401);
      const { vtId, decision } = body;
      if (!vtId || !["approve", "reject"].includes(decision)) {
        return json({ valid: false, error: "vtId dan decision valid wajib diisi." }, 400);
      }

      const { data: vt, error: vtErr } = await supabaseAdmin.from("vt_reports")
        .select("id, sample_request_id, submitted_at, video_posted_at, oembed_author, status, sample_requests(member_id, sumber, tipe_sow_dipilih, members(tiktok_profile_link), brand_products(brand_id, nama_produk, brands(nama_brand)))")
        .eq("id", vtId).maybeSingle();
      if (vtErr || !vt) return json({ valid: false, error: "VT tidak ditemukan." }, 404);
      if (vt.status !== "pending") return json({ valid: false, error: "VT ini udah pernah direview sebelumnya." }, 400);

      const memberId = (vt as any).sample_requests?.member_id;
      const sumber = (vt as any).sample_requests?.sumber || "sow";
      const produkName = (vt as any).sample_requests?.brand_products?.nama_produk || "-";
      const sekarang = new Date().toISOString();
      const { data: tertahan } = await supabaseAdmin.from("poin_tertahan").select("id").eq("vt_report_id", vtId).in("status", ["perlu_cek", "menunggu"]);

      if (decision === "reject") {
        const kode = VT_ALASAN_KODE.includes(body.reasonKey) ? body.reasonKey : "video_lama";
        const cutoffStr = batasTanggal(vt.submitted_at);
        const postedStr = (vt as any).video_posted_at ? new Date((vt as any).video_posted_at).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }) : null;
        const halus = alasanHalus(kode, { postedStr, cutoffStr, pemilik: (vt as any).oembed_author, terdaftar: tiktokUsername((vt as any).sample_requests?.members?.tiktok_profile_link), sumber });

        await supabaseAdmin.from("vt_reports").update({
          status: "rejected", reviewed_by: userId, reviewed_at: sekarang, rejection_reason: ALASAN_INTERNAL[kode] + " (ditolak internal)"
        }).eq("id", vtId);
        if (tertahan && tertahan.length) {
          await supabaseAdmin.from("poin_tertahan").update({ status: "ditolak", alasan: ALASAN_INTERNAL[kode] + " (ditolak internal)", dicek_at: sekarang, selesai_at: sekarang }).in("id", tertahan.map((t: any) => t.id));
        }
        await supabaseAdmin.from("notifications").insert({
          kategori: "status", member_id: memberId,
          detail_text: "Video untuk " + produkName + " belum bisa kami terima ya kak \ud83d\ude4f " + halus
        });
        return json({ valid: true });
      }

      await supabaseAdmin.from("vt_reports").update({
        status: "approved", reviewed_by: userId, reviewed_at: sekarang
      }).eq("id", vtId);

      // Laporan lama yang belum punya catatan poin: hitung haknya dari aturan tunggal di database.
      let ids: string[] = (tertahan || []).map((t: any) => t.id);
      if (!ids.length) {
        const { data: hak } = await supabaseAdmin.rpc("poin_vt_hak", { p_vt: vtId });
        if (hak && hak.length) {
          const { data: ins } = await supabaseAdmin.from("poin_tertahan").insert((hak as any[]).map((h) => ({
            member_id: memberId, vt_report_id: vtId, kategori: h.kategori, poin: h.poin, deskripsi: h.deskripsi, berbatas: h.berbatas, status: "perlu_cek", alasan: "disetujui internal"
          }))).select("id");
          ids = (ins || []).map((r: any) => r.id);
        }
      }
      // Satu jalur bayar di database. Bonus tuntas dihitung otomatis tiap jam (sow_tuntas_susulan).
      const { data: total } = ids.length
        ? await supabaseAdmin.rpc("poin_tertahan_berikan", { p_ids: ids, p_alasan: "disetujui internal" })
        : { data: 0 };
      await supabaseAdmin.from("notifications").insert({ kategori: "status", member_id: memberId, detail_text: "Video untuk " + produkName + " disetujui" + (Number(total) ? ", poin sudah masuk." : ".") });
      return json({ valid: true });
    }

    return json({ valid: false, error: "action tidak dikenal." }, 400);
  } catch (e) {
    return json({ valid: false, error: "Request tidak valid: " + pesanError(e) }, 400);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
