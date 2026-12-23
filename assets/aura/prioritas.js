// Prioritas Creator (Layer 1/2/3) di Aura > Tugas. Dipakai oleh tugas.html (butuh sb, esc, $ dari sana).
(function () {
  const LAYER = { wajib: 1, cadangan: 2, substitusi: 3 };
  const NAMA = { 1: 'wajib', 2: 'cadangan', 3: 'substitusi' };
  const IRAMA = { 1: 'urus tiap hari', 2: 'tiap minggu', 3: 'sapa 3–5 hari' };
  const STATUS = { belum: ['Belum dihubungi', ''], dihubungi: ['Sudah dihubungi', 'warn'], responsif: ['Responsif', 'ok'], tidak_respon: ['Tidak respon', 'bad'], pindah: ['Sudah pindah link', 'ok'] };
  const ALASAN = ['Responsif, potensi besar', 'Tidak respon', 'Tidak ramah / tidak tertarik', 'Sudah tidak aktif', 'Lainnya'];
  const GALAT = { LAYER_PENUH: 'Layer itu sudah penuh. Lepas satu creator dulu.', BUKAN_PEGANGAN: 'Creator ini bukan peganganmu.', PERLU_PASSKEY: 'Masuk ulang lewat Face ID.', BUKAN_KOL: 'Menu ini khusus KOL.' };
  const rp = n => { n = Number(n || 0); return n >= 1e9 ? 'Rp' + (n / 1e9).toFixed(1).replace('.', ',') + ' M' : n >= 1e6 ? 'Rp' + (n / 1e6).toFixed(1).replace('.', ',') + ' jt' : n >= 1e3 ? 'Rp' + Math.round(n / 1e3) + ' rb' : 'Rp' + Math.round(n); };
  let d = null, tab = 'up', buka = null, pilihPeg = null;
  const el = () => document.getElementById('lihat-prioritas');

  function toast(t) { let e = document.getElementById('p-toast'); if (!e) { e = document.createElement('div'); e.id = 'p-toast'; e.className = 'p-toast'; document.body.appendChild(e); } e.textContent = t; e.classList.add('tampil'); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('tampil'), 1800); }
  const chipLayer = n => n ? `<span class="chip lay l${n}">Layer ${n}</span>` : '<span class="chip">Pegangan biasa</span>';
  const chipSt = s => `<span class="chip ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
  const waNo = v => { let d = String(v || '').replace(/\D/g, '').replace(/^6262/, '62'); if (d.startsWith('0')) d = '62' + d.slice(1); else if (d.startsWith('8')) d = '62' + d; return /^628\d{7,12}$/.test(d) ? d : ''; };
  const waTampil = v => { const d = waNo(v); return d ? '0' + d.slice(2) : ''; };
  const persen = c => c.tot ? Math.max((c.sat || 0) / c.tot * 100, c.sat ? 1.5 : 0) : 0;

  async function muat() {
    const { data, error } = await sb.rpc('prioritas_saya', { p_pemegang: pilihPeg });
    if (error) { el().innerHTML = `<div class="panel"><p>${esc(GALAT[(error.message || '').trim()] || 'Prioritas belum bisa dimuat. Coba lagi.')}</p></div>`; return; }
    d = data; d.items.forEach(c => { c.n = LAYER[c.layer] || 0; c.s = LAYER[c.saran] || 0; });
    gambar();
  }

  function gambar() {
    const items = d.items, hit = n => items.filter(c => c.n === n).length;
    const list = tab === 'up' ? items.filter(c => c.up).sort((a, b) => b.upot - a.upot) : items.filter(c => tab === 'semua' ? true : c.n === tab);
    const r = d.ringkas, porsi = r.luar + r.saturnine ? (r.saturnine / (r.luar + r.saturnine) * 100) : 0;
    el().innerHTML = `
      <div class="panel p-kepala">
        <div class="baris antara"><h2>Prioritas Creator</h2>${d.pimpinan ? `<div class="tabs">${['riani', 'fitri'].map(p => `<button class="btn" data-peg="${p}" aria-pressed="${d.pemegang === p}">${p[0].toUpperCase() + p.slice(1)}</button>`).join('')}</div>` : ''}</div>
        <p class="muted kecil">Saran Aura dari data ${esc(d.periode)}. Kamu yang memutuskan: hubungi creatornya, lalu pindahkan ke layer yang pas.</p>
        <div class="p-kuota">${[1, 2, 3].map(n => `<div><span class="chip lay l${n}">Layer ${n}</span><b>${hit(n)}/${d.kuota[NAMA[n]]}</b><span class="kecil muted">${IRAMA[n]}</span></div>`).join('')}</div>
        <div class="p-angka"><div><span class="muted kecil">GMV di luar Saturnine</span><b>${rp(r.luar)}</b></div><div><span class="muted kecil">Lewat Saturnine</span><b class="sat">${rp(r.saturnine)}</b></div></div>
        <p class="muted kecil">Baru ${porsi.toFixed(1).replace('.', ',')}% penjualan creator ${esc(d.pemegang)} lewat link kita · ${r.ditarik}/${r.creator} creator sudah ada datanya.</p>
      </div>
      ${tab === 'up' ? `<div class="panel p-misi"><b>Wajib kejar sampai 31 Des: upgrade link</b><p class="kecil">${r.upgrade} creator menjual produk brand partner kita lewat link lain, total ${rp(r.upgrade_potensi)} di November. Tidak perlu kirim sampel: ajak pindah ke link Saturnine dengan tawaran dari Leader. Sudah pindah: <b>${r.upgrade_pindah}/${r.upgrade}</b>.</p></div>` : ''}
      <div class="tabs p-tab"><button class="btn" data-tab="up" aria-pressed="${tab === 'up'}">Upgrade link · ${r.upgrade}</button>${[1, 2, 3].map(n => `<button class="btn" data-tab="${n}" aria-pressed="${tab === n}">Layer ${n}</button>`).join('')}<button class="btn" data-tab="semua" aria-pressed="${tab === 'semua'}">Semua</button></div>
      ${list.length ? list.map(kartu).join('') : tab === 'up' ? '<div class="panel"><p class="muted">Belum ada creator yang perlu di-upgrade.</p></div>' : `<div class="panel"><p class="muted">Belum ada creator di Layer ${tab}. Buka tab Semua, pilih creator, lalu tekan ${tab}.</p></div>`}`;
  }

  function kartu(c) {
    const terbuka = buka === c.u, luar = c.tot == null ? null : Math.max(c.tot - (c.sat || 0), 0), modeUp = tab === 'up';
    return `<article class="panel p-kartu">
      <button class="p-baris ${terbuka ? 'aktif' : ''}" data-buka="${esc(c.u)}" aria-expanded="${terbuka}">
        <span class="p-nama">@${esc(c.u)}${modeUp ? `<span class="kecil ${c.wa ? '' : 'muted'}" style="display:block;margin-top:2px">${c.wa ? 'WA ' + esc(waTampil(c.wa)) : 'Belum daftar website · DM TikTok'}</span>` : ''}<span class="baris" style="margin-top:6px">${tab === 'semua' || modeUp ? chipLayer(c.n) : ''}${c.up && !modeUp ? '<span class="chip lay l1">Wajib upgrade link</span>' : ''}${chipSt(c.status)}</span></span>
        ${modeUp ? `<span class="p-celah"><b>${rp(c.upot)}</b><span class="kecil muted">${c.upct ? 'GMV bisa naik ' + Number(c.upct).toLocaleString('id-ID') + '%' : 'belum ada GMV di kita'}</span></span>` : `<span class="p-celah"><b>${luar == null ? '–' : rp(luar)}</b><span class="kecil muted">${luar == null ? 'data belum ada' : 'di luar kita'}</span></span>`}
      </button>
      ${c.tot ? `<div class="p-bar" aria-label="Lewat Saturnine ${rp(c.sat)} dari ${rp(c.tot)}"><i class="s" style="width:${persen(c)}%"></i><i class="l" style="width:${100 - persen(c)}%"></i></div>` : ''}
      ${terbuka ? `
        ${c.up && c.uprod.length ? `<details open><summary>Pindahkan ke link Saturnine (brand partner kita)</summary><ol class="p-produk">${c.uprod.slice(0, 8).map((x, i) => `<li><span class="muted">${i + 1}</span><span>${esc(x.n)}<span class="kecil muted" style="display:block">${esc(x.b || '')}</span></span><b>${rp(x.g)}</b></li>`).join('')}</ol></details>` : ''}
        <div class="p-angka"><div><span class="muted kecil">GMV total November</span><b>${rp(c.tot)}</b></div><div><span class="muted kecil">Lewat Saturnine</span><b class="sat">${rp(c.sat)}</b></div></div>
        ${c.produk.length ? `<details ${c.up ? '' : 'open'}><summary>Top ${c.produk.length} produk November</summary><ol class="p-produk">${c.produk.map((x, i) => `<li><span class="muted">${i + 1}</span><span>${esc(x.n)}<span class="kecil muted" style="display:block">${esc(x.k || '')}</span></span><b>${rp(x.g)}</b></li>`).join('')}</ol></details>` : '<p class="muted kecil">Belum ada data produk.</p>'}
        <div class="p-aksi"><button class="btn" data-st="${esc(c.u)}">Ubah status</button>${waNo(c.wa) ? `<a class="btn utama" href="https://wa.me/${waNo(c.wa)}" target="_blank" rel="noopener">Chat WA</a>` : ''}<a class="btn ${waNo(c.wa) ? '' : 'utama'}" href="https://www.tiktok.com/@${encodeURIComponent(c.u)}" target="_blank" rel="noopener">Buka TikTok</a></div>
        <p class="muted kecil">Masukkan ke layer:</p>
        <div class="p-lompat">${[1, 2, 3].map(n => `<button class="btn l${n}" data-lay="${n}" data-u="${esc(c.u)}" aria-pressed="${c.n === n}">${n}</button>`).join('')}<button class="btn" data-lay="0" data-u="${esc(c.u)}" aria-pressed="${c.n === 0}">Lepas</button></div>` : ''}
    </article>`;
  }

  function lembar(html) {
    let s = document.getElementById('p-lembar'), r = document.getElementById('p-redup');
    if (!s) { r = document.createElement('div'); r.id = 'p-redup'; r.className = 'p-redup'; s = document.createElement('div'); s.id = 'p-lembar'; s.className = 'p-lembar'; s.setAttribute('role', 'dialog'); document.body.append(r, s); r.onclick = tutup; }
    s.innerHTML = html; requestAnimationFrame(() => { s.classList.add('buka'); r.classList.add('buka'); });
  }
  function tutup() { document.getElementById('p-lembar')?.classList.remove('buka'); document.getElementById('p-redup')?.classList.remove('buka'); }

  async function simpan(fn, args, pesan) {
    const { error } = await sb.rpc(fn, args);
    tutup();
    if (error) { toast(GALAT[(error.message || '').trim()] || 'Gagal menyimpan. Coba lagi.'); return; }
    toast(pesan); await muat();
  }

  document.addEventListener('click', e => {
    const t = e.target.closest('[data-peg],[data-tab],[data-buka],[data-st],[data-lay],[data-pilihst],[data-alasan]');
    if (!t || !d) return;
    const x = t.dataset;
    if (x.peg) { pilihPeg = x.peg; buka = null; muat(); }
    else if (x.tab) { tab = x.tab === 'semua' || x.tab === 'up' ? x.tab : +x.tab; buka = null; gambar(); }
    else if (x.buka) { buka = buka === x.buka ? null : x.buka; gambar(); }
    else if (x.st) { const c = d.items.find(i => i.u === x.st); lembar(`<h2>Status @${esc(c.u)}</h2>${Object.entries(STATUS).map(([k, v]) => `<button class="btn ${k === c.status ? 'utama' : ''}" data-pilihst="${k}" data-u="${esc(c.u)}">${v[0]}</button>`).join('')}`); }
    else if (x.pilihst) { simpan('prioritas_status', { p_username: x.u, p_status: x.pilihst }, 'Status: ' + STATUS[x.pilihst][0]); }
    else if (x.lay !== undefined) {
      const n = +x.lay, c = d.items.find(i => i.u === x.u);
      if (c.n === n) return;
      if (n && d.items.filter(i => i.n === n).length >= d.kuota[NAMA[n]]) { toast(GALAT.LAYER_PENUH); return; }
      lembar(`<h2>${n ? 'Pindah ke Layer ' + n : 'Lepas dari prioritas'}</h2><p class="muted kecil">Kenapa? (sekali ketuk)</p>${ALASAN.map(a => `<button class="btn" data-alasan="${esc(a)}" data-u="${esc(c.u)}" data-ke="${n}">${a}</button>`).join('')}`);
    }
    else if (x.alasan) { const n = +x.ke; simpan('prioritas_ubah', { p_username: x.u, p_layer: n ? NAMA[n] : null, p_alasan: x.alasan }, n ? 'Dipindah ke Layer ' + n : 'Dilepas dari prioritas'); }
  });

  window.prioritasMuat = muat;
})();
