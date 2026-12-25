// Bahan riset harian Dante dari sumber gratis tanpa login: Google News RSS (artikel 24 jam terakhir)
// dan Google Trends RSS (pencarian yang sedang naik di Indonesia).
const CARI_ID = [
  '"tiktok shop" affiliate',
  'tiktok affiliate kreator',
  'tiktok skincare OR kosmetik OR "brand kecantikan" viral',
  '"content creator" tiktok',
  'tiktok fitur baru OR kebijakan OR aturan',
  'tiktok live jualan beauty',
];
const CARI_EN = ['"TikTok Shop" creators affiliate', 'TikTok beauty brand trend'];

const bersih = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;|&gt;/g, "").trim();
const ambilTag = (blok: string, tag: string) => { const m = blok.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)); return m ? bersih(m[1]) : ""; };

async function rss(url: string): Promise<string[]> {
  try {
    const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return [];
    return (await r.text()).split("<item>").slice(1);
  } catch { return []; }
}

export async function ambilTren(): Promise<{ artikel: any[]; trending_google_id: string[] }> {
  const urlBerita = [
    ...CARI_ID.map((q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q + " when:1d")}&hl=id&gl=ID&ceid=ID:id`),
    ...CARI_EN.map((q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q + " when:1d")}&hl=en-US&gl=US&ceid=US:en`),
  ];
  const [hasil, trends] = await Promise.all([Promise.all(urlBerita.map(rss)), rss("https://trends.google.com/trending/rss?geo=ID")]);
  const lihat = new Set<string>();
  const artikel: any[] = [];
  for (const daftar of hasil) {
    for (const it of daftar.slice(0, 8)) {
      const judul = ambilTag(it, "title");
      const kunci = judul.toLowerCase().slice(0, 60);
      if (!judul || lihat.has(kunci)) continue;
      lihat.add(kunci);
      artikel.push({ judul, sumber: ambilTag(it, "source"), link: ambilTag(it, "link"), tanggal: ambilTag(it, "pubDate").slice(0, 16) });
    }
  }
  return { artikel: artikel.slice(0, 40), trending_google_id: trends.slice(0, 20).map((it) => ambilTag(it, "title")).filter(Boolean) };
}
