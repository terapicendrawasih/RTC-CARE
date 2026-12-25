/* RTC CARE V92 — menu Informasi, banner, pop-up, penampil gambar/PDF */
(function () {
  let data = null, uid = '', at = 0, filter = 'semua';
  const files = new Map(), E = s => escapeHtml(String(s || ''));
  const $ = (s, r) => (r || document).querySelector(s);
  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } };
  const api = (fn, p) => callServer(fn, Object.assign({ token: STATE.token }, p || {}), { fresh: true, noDedupe: true })
    .then(r => { if (!r || !r.success) throw new Error((r && r.message) || 'Gagal.'); return r; });
  const who = () => STATE.user.id + '_' + STATE.user.activeRole;
  const key = i => i.id + ':' + i.updated_at;
  const seen = () => (ls('rtc_info_seen_' + who()) || '').split('|');
  const see = i => ls('rtc_info_seen_' + who(), seen().filter(Boolean).concat(key(i)).slice(-100).join('|'));
  const inMenu = i => i.type === 'tetap' || i.important === '1';
  const onPop = i => i.type === 'popup' && i.start_date <= data.today && i.end_date >= data.today;

  async function load(force) {
    if (uid !== who()) { data = null; files.clear(); uid = who(); at = 0; }
    if (!force && data && Date.now() - at < 60000) return data;
    const u = uid, r = await api('getInformasi');
    if (u === who()) { data = r.data; at = Date.now(); }
    return data;
  }
  async function file(i) {
    const k = key(i);
    if (!files.has(k)) {
      const p = api('getInformasiFile', { id: i.id }).then(r => {
        const b = atob(r.data.data), a = new Uint8Array(b.length);
        for (let n = 0; n < b.length; n++) a[n] = b.charCodeAt(n);
        const f = new File([a], r.data.name || 'informasi', { type: r.data.mime });
        return { f: f, url: URL.createObjectURL(f) };
      });
      files.set(k, p); p.catch(() => files.delete(k));
    }
    return files.get(k);
  }
  function download(x) {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios && navigator.canShare && navigator.canShare({ files: [x.f] })) { navigator.share({ files: [x.f] }).catch(() => {}); return; }
    const a = document.createElement('a'); a.href = x.url; a.download = x.f.name; document.body.appendChild(a); a.click(); a.remove();
  }
  function overlay(cls, html) {
    const o = document.createElement('div'); o.className = 'rtc-info-ov ' + cls; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true');
    o.innerHTML = html; document.body.appendChild(o);
    const prev = document.activeElement;
    const esc = e => { if (e.key === 'Escape') o.close(); };
    o.close = () => { o.remove(); document.removeEventListener('keydown', esc); if (prev && prev.isConnected) prev.focus(); };
    document.addEventListener('keydown', esc);
    const x = $('[data-x]', o); if (x) { x.onclick = o.close; x.focus(); }
    return o;
  }
  let pdfLib = null;
  function pdfjs() {
    return pdfLib || (pdfLib = new Promise((ok, no) => {
      const s = document.createElement('script'); s.src = 'js/vendor/pdf.min.js';
      s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = 'js/vendor/pdf.worker.min.js'; ok(pdfjsLib); };
      s.onerror = () => { pdfLib = null; no(new Error('Pembaca PDF gagal dimuat.')); };
      document.head.appendChild(s);
    }));
  }
  async function view(i) {
    const o = overlay('rtc-info-full', `<header><button data-x aria-label="Tutup">✕</button><b>${E(i.title)}</b></header><main><p>Memuat…</p></main><footer><button disabled>Unduh</button></footer>`);
    const m = $('main', o), b = $('footer button', o);
    try {
      const x = await file(i);
      b.disabled = false; b.onclick = () => download(x);
      if (i.mime === 'application/pdf') {
        const lib = await pdfjs(), doc = await lib.getDocument({ data: await x.f.arrayBuffer(), isEvalSupported: false }).promise;
        m.innerHTML = '';
        for (let n = 1; n <= doc.numPages && o.isConnected; n++) {
          const pg = await doc.getPage(n), w = Math.min(m.clientWidth - 16, 900);
          const vp = pg.getViewport({ scale: w / pg.getViewport({ scale: 1 }).width * Math.min(devicePixelRatio || 1, 2) });
          const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; c.style.width = w + 'px'; m.appendChild(c);
          await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        }
      } else m.innerHTML = `<img src="${x.url}" alt="${E(i.title)}">`;
    } catch (e) { m.innerHTML = `<p>${E(e.message)}</p>`; }
  }
  function open(i) {
    see(i);
    if (i.has_file && !i.body) return view(i);
    const o = overlay('rtc-info-page', `<header><button data-x aria-label="Kembali">‹</button><b>${E(i.title)}</b></header><main><article>${i.has_file ? '<button class="rtc-info-att">Buka lampiran</button>' : ''}<h2>${E(i.title)}</h2><p>${E(i.body)}</p></article></main>`);
    const b = $('.rtc-info-att', o);
    if (!b) return;
    b.onclick = () => view(i);
    if (i.mime !== 'application/pdf') file(i).then(x => { b.innerHTML = `<img src="${x.url}" alt="Perbesar gambar">`; }).catch(() => {});
  }
  function popup() {
    const i = data.items.find(x => x.status === 'aktif' && onPop(x));
    const k = 'rtc_info_pop_' + who();
    if (!i || data.manage || $('.rtc-info-pop') || ls(k) === data.today + i.id) return;
    const show = x => {
      ls(k, data.today + i.id);
      const o = overlay('rtc-info-pop', `<div class="rtc-info-card">${x ? `<img src="${x.url}" alt="${E(i.title)}">` : ''}<button data-x aria-label="Tutup">✕</button><div><h2>${E(i.title)}</h2><p>${E(i.body)}</p></div><span class="rtc-info-bar"></span></div>`);
      const card = $('.rtc-info-card', o), bar = $('.rtc-info-bar', o);
      let left = 3000, t0 = 0, tm = 0;
      const run = () => { clearTimeout(tm); t0 = Date.now(); bar.style.animationPlayState = 'running'; tm = setTimeout(o.close, left); };
      const hold = () => { clearTimeout(tm); left = Math.max(600, left - (Date.now() - t0)); bar.style.animationPlayState = 'paused'; };
      card.onpointerdown = hold; card.onpointerup = card.onpointercancel = run;
      const img = $('img', o);
      if (img) img.onclick = () => { o.close(); view(i); };
      const close = o.close; o.close = () => { clearTimeout(tm); close(); }; $('[data-x]', o).onclick = o.close;
      run();
    };
    if (i.has_file) file(i).then(x => { const im = new Image(); im.onload = () => show(x); im.src = x.url; }).catch(() => {}); else show(null);
  }
  function banner() {
    const c = document.getElementById('main-content');
    if (!c || !data || data.manage || STATE.activeTab !== 'dashboard') return;
    const old = $('.rtc-info-banner', c); if (old) old.remove();
    const s = seen(), n = data.items.filter(i => inMenu(i) && !(i.type === 'popup' && onPop(i)) && s.indexOf(key(i)) < 0);
    if (!n.length) return;
    const b = document.createElement('button'); b.className = 'rtc-info-banner';
    b.innerHTML = `<span><b>Informasi baru</b><small>${E(n.length > 1 ? n.length + ' informasi' : n[0].title)}</small></span><b>Lihat ›</b>`;
    b.onclick = () => { b.remove(); if (n.length === 1) open(n[0]); else { n.forEach(see); navigateTab('info'); } };
    c.prepend(b);
  }
  const STAT = i => i.status !== 'aktif' ? (i.status === 'draf' ? 'Draf' : 'Ditarik') : i.type === 'tetap' ? 'Tayang' : i.end_date < data.today ? 'Selesai' : i.start_date > data.today ? 'Terjadwal' : 'Tayang';
  const ICONS = {
    txt: '<path d="M5 6h14M5 12h14M5 18h9"/>',
    img: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M3 17l5-5 5 5 3-3 5 5"/>',
    qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h3v3h-3zM20 14v.01M20 20h-3M14 20v.01"/>',
    pdf: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6"/>'
  };
  const kind = i => {
    const k = /qris/i.test(i.title) && i.has_file && i.mime !== 'application/pdf' ? 'qr' : !i.has_file ? 'txt' : i.mime === 'application/pdf' ? 'pdf' : 'img';
    const label = { txt: 'Tulisan', img: 'Gambar', qr: 'QRIS', pdf: 'PDF' }[k];
    return `<svg role="img" aria-label="${label}" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>`;
  };
  const fmt = (d, y) => new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('id-ID', y === false ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  const TAG = '<span class="chip pen">Penting</span>';
  const TO = { semua: 'Wali + Terapis', wali: 'Wali', terapis: 'Terapis' };
  function paint(c) {
    const m = data.manage;
    let list = data.items.filter(i => m || inMenu(i));
    const tabs = m ? [['semua', 'Informasi Tetap'], ['popup', 'Daftar Tayang Pop-up']] : [['semua', 'Semua'], ['penting', 'Penting'], ['dok', 'Dokumen']];
    if (!tabs.some(t => t[0] === filter)) filter = 'semua';
    const jad = m && filter === 'popup';
    if (m) list = list.filter(i => jad ? i.type === 'popup' : inMenu(i));
    else if (filter === 'penting') list = list.filter(i => i.important === '1');
    else if (filter === 'dok') list = list.filter(i => i.mime === 'application/pdf');
    list.sort((a, b) => jad ? a.start_date.localeCompare(b.start_date) : (b.important === '1') - (a.important === '1') || b.updated_at.localeCompare(a.updated_at));
    const acts = i => `<div class="act"><button data-a="ubah" data-id="${E(i.id)}">Ubah</button><button data-a="tarik" data-id="${E(i.id)}"${i.status === 'aktif' ? '' : ' disabled'}>Tarik</button><button data-a="hapus" data-id="${E(i.id)}" class="del">Hapus</button></div>`;
    const card = i => {
      const st = STAT(i);
      const lead = jad ? `<span class="date">${fmt(i.start_date, false)}<br>${fmt(i.end_date, false)}</span>` : `<span class="ic">${kind(i)}</span>`;
      const sub = jad ? `<span class="chip s-${st.toLowerCase()}">${st}</span> <small>${TO[i.target]}</small>`
        : m ? `<small>${TO[i.target]}${i.status === 'aktif' ? '' : ' · ' + st}</small>${i.important === '1' ? TAG : ''}`
        : `<small>${i.type === 'popup' ? 'Berlaku mulai ' + fmt(i.start_date) : (i.has_file ? (i.mime === 'application/pdf' ? 'PDF · ' : 'Gambar · ') : '') + fmt(i.updated_at)}</small>${i.important === '1' ? TAG : ''}`;
      return `<div class="rtc-info-item${!m && i.important === '1' ? ' imp' : ''}"><button class="main" data-id="${E(i.id)}">${lead}<span class="tx"><b>${E(i.title)}</b>${sub}</span>${m ? '' : '<span class="go" aria-hidden="true">›</span>'}</button>${m ? acts(i) : ''}</div>`;
    };
    const sub = !m ? 'Harga, pembayaran, dan pengumuman penting' : jad ? 'Urut tanggal · hanya 1 pop-up per tanggal' : 'Selalu tersedia di menu Wali & Terapis';
    c.innerHTML = `<section class="rtc-info"><div><h1>Informasi</h1><p class="lead">${sub}</p></div><nav class="${m ? 'seg' : 'chips'}">${tabs.map(t => `<button data-f="${t[0]}" aria-pressed="${filter === t[0]}">${t[1]}</button>`).join('')}</nav><div class="rtc-info-grid">${list.map(card).join('') || '<p class="empty">Belum ada informasi.</p>'}</div>${m ? `<button class="add">${jad ? '+ Tambah ke daftar tayang' : '+ Tambah informasi'}</button>` : ''}</section>`;
    const sec = $('section', c);
    sec.onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.f) { filter = b.dataset.f; return paint(c); }
      if (b.classList.contains('add')) return form(null);
      const i = data.items.find(x => x.id === b.dataset.id); if (!i) return;
      if (!b.dataset.a) return open(i);
      if (b.dataset.a === 'ubah') return form(i);
      if (!confirm((b.dataset.a === 'hapus' ? 'Hapus' : 'Tarik') + ' "' + i.title + '"?')) return;
      b.disabled = true;
      try { showToast((await api('removeInformasi', { id: i.id, mode: b.dataset.a })).message, 'success'); await load(true); render(c); }
      catch (err) { showToast(err.message, 'error'); b.disabled = false; }
    };
  }
  async function render(c) {
    if (data && uid === who()) paint(c); else c.innerHTML = '<section class="rtc-info"><p>Memuat…</p></section>';
    try { await load(); if (STATE.activeTab === 'info') paint(c); }
    catch (e) { if (!data) { c.innerHTML = `<section class="rtc-info"><p>${E(e.message)}</p><button class="retry">Coba lagi</button></section>`; $('.retry', c).onclick = () => render(c); } }
  }
  async function pack(f) {
    if (f.type.indexOf('image/') === 0) {
      const im = await createImageBitmap(f), r = Math.min(1, 1600 / Math.max(im.width, im.height)), c = document.createElement('canvas');
      c.width = im.width * r; c.height = im.height * r;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
      return { name: f.name.replace(/\.\w+$/, '') + '.jpg', data: c.toDataURL('image/jpeg', .85).split(',')[1] };
    }
    if (f.size > 5242880) throw new Error('Berkas maksimal 5 MB.');
    return new Promise(ok => { const r = new FileReader(); r.onload = () => ok({ name: f.name, data: r.result.split(',')[1] }); r.readAsDataURL(f); });
  }
  function form(i) {
    const v = i || { type: filter === 'popup' ? 'popup' : 'tetap', target: 'semua', start_date: data.today, end_date: data.today };
    const seg = (name, cur, list) => `<div class="seg">${list.map(o => `<label><input type="radio" name="${name}" value="${o[0]}"${cur === o[0] ? ' checked' : ''}><span>${o[1]}</span></label>`).join('')}</div>`;
    openModal(i ? 'Ubah Informasi' : 'Tambah Informasi', `<div class="rtc-info-form">
      <fieldset><legend>Jenis</legend>${seg('if-type', v.type, [['popup', 'Pop-up'], ['tetap', 'Tetap']])}</fieldset>
      <label>Judul<input id="if-title" maxlength="120" value="${E(v.title)}"></label>
      <label>Isi tulisan (opsional)<textarea id="if-body" rows="3" maxlength="4000">${E(v.body)}</textarea></label>
      <label class="up"><input id="if-file" type="file"><span id="if-name"></span></label>
      <fieldset><legend>Tampilkan di</legend>${seg('if-target', v.target, [['semua', 'Wali + Terapis'], ['wali', 'Wali'], ['terapis', 'Terapis']])}</fieldset>
      <div id="if-pop"><div class="dates"><label>Mulai tayang<input id="if-start" type="date" value="${E(v.start_date)}"></label><label>Berakhir<input id="if-end" type="date" value="${E(v.end_date)}"></label></div>
      <p id="if-hint" role="status"></p>
      <label class="chk"><input id="if-imp" type="checkbox"${v.important === '1' ? ' checked' : ''}><span><b>Informasi penting</b><small>Simpan juga di menu Informasi (tetap)</small></span></label></div>
      <div class="btns"><button type="button" id="if-draft">Simpan draf</button><button type="button" id="if-pub" class="pri">Tayangkan</button></div></div>`);
    const g = id => document.getElementById(id), val = n => document.querySelector(`input[name="${n}"]:checked`).value;
    const sync = () => {
      const pop = val('if-type') === 'popup', a = g('if-start').value, z = g('if-end').value, h = g('if-hint');
      g('if-pop').hidden = !pop;
      g('if-file').accept = 'image/jpeg,image/png,image/webp' + (pop ? '' : ',application/pdf');
      const f = g('if-file').files[0];
      g('if-name').textContent = f ? f.name : v.file_name ? 'Ganti berkas (' + v.file_name + ')' : pop ? 'Unggah gambar poster' : 'Unggah gambar atau PDF';
      const hit = pop && data.items.find(x => x.id !== (i && i.id) && x.type === 'popup' && x.status === 'aktif' && x.start_date <= z && x.end_date >= a);
      const bad = pop && (!a || !z || z < a);
      h.className = hit || bad ? 'bad' : 'ok';
      h.textContent = bad ? 'Tanggal berakhir tidak boleh sebelum tanggal mulai.' : hit ? 'Tanggal bentrok dengan “' + hit.title + '”. Tarik pop-up itu dahulu atau pilih tanggal lain.' : pop ? 'Tanggal tersedia. Pop-up berhenti tayang setelah ' + fmt(z) + '.' : '';
      g('if-pub').textContent = pop && a > data.today ? 'Jadwalkan' : 'Tayangkan';
      g('if-pub').disabled = !!(hit || bad);
    };
    $('.rtc-info-form').onchange = sync; sync();
    const save = async publish => {
      const bs = [g('if-draft'), g('if-pub')]; bs.forEach(b => b.disabled = true);
      try {
        const f = g('if-file').files[0];
        const r = await api('saveInformasi', { id: i && i.id, type: val('if-type'), title: g('if-title').value, body: g('if-body').value, target: val('if-target'),
          start_date: g('if-start').value, end_date: g('if-end').value, important: g('if-imp').checked, publish: publish, file: f ? await pack(f) : null });
        closeModal(); showToast(r.message, 'success'); await load(true);
        if (STATE.activeTab === 'info') paint(document.getElementById('main-content'));
      } catch (e) { showToast(e.message, 'error'); bs.forEach(b => b.disabled = false); sync(); }
    };
    g('if-draft').onclick = () => save(false); g('if-pub').onclick = () => save(true);
  }
  const nav = getNavItemsForRole;
  window.getNavItemsForRole = role => nav(role).concat({ id: 'info', label: 'Informasi', icon: 'info' });
  const after = () => load().then(() => { banner(); popup(); }).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (!document.hidden && STATE.user) after(); });
  window.RTC_INFO = { render: render, banner: banner, afterShell: after };
})();
