/* ============================================================================
 * RTC CARE — Foto Profil (V77) untuk SEMUA portal: Owner, Admin, Terapis, Wali.
 * - Pemilik akun memilih foto/gambar, menggeser & memperbesar di dalam lingkaran, lalu disimpan.
 * - Gambar dikecilkan di perangkat (256 px, JPEG <= 44.000 karakter) -> tidak memakai Google Drive.
 * - Tampil instan: disimpan di perangkat per-akun (kunci rtc_av_<id>), lalu disegarkan senyap dari server
 *   (balasan hanya beberapa byte bila tidak berubah). Simpan/Hapus bersifat optimistis dan dibatalkan bila server menolak.
 * - Keamanan: hanya data-URL jpeg/png/webp yang divalidasi pola ketat yang boleh masuk ke DOM.
 * Dimuat SEBELUM app.js (defer); memakai STATE/callServer/openModal/showToast saat dipanggil.
 * ============================================================================ */
(function () {
  'use strict';
  var MAX_CHARS = 44000, THUMB_MAX = 11500;
  var OK_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/]+={0,2}$/;
  var cur = { d: '', v: '' }, curFor = '', S = null, curImg = null, loading = false;

  function uid() { try { return (STATE.user && STATE.user.id) || ''; } catch (e) { return ''; } }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function safe(d) { return typeof d === 'string' && d.length <= 48000 && OK_RE.test(d); }
  function ck(id) { return 'rtc_av_' + id; }
  function readCache(id) { try { var x = JSON.parse(window.localStorage.getItem(ck(id)) || 'null'); if (x && safe(x.d)) return x; } catch (e) {} return null; }
  function writeCache(id, v, d) { try { if (d) window.localStorage.setItem(ck(id), JSON.stringify({ v: v, d: d })); else window.localStorage.removeItem(ck(id)); } catch (e) {} }
  function toast(m, t) { if (typeof showToast === 'function') showToast(m, t || 'info'); }
  function initialsOf(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('') || '?'; }

  function hydrate() {
    var id = uid();
    if (!id || id === curFor) return;
    curFor = id; curImg = null;
    var c = readCache(id);
    cur = c ? { d: c.d, v: c.v } : { d: '', v: '' };
  }
  function setCur(d, v) { cur = { d: safe(d) ? d : '', v: v || '' }; curImg = null; }
  function inner(ini) { hydrate(); return cur.d ? '<img src="' + cur.d + '" alt="" decoding="async" draggable="false">' : esc(ini); }
  function span(ini, extra) {
    hydrate();
    return '<span class="rtc-avatar' + (cur.d ? ' has-img' : '') + (extra ? ' ' + extra : '') + '" data-av data-ini="' + esc(ini) + '" aria-hidden="true">' + inner(ini) + '</span>';
  }
  function apply() {
    var els = document.querySelectorAll('[data-av]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i]; el.classList.toggle('has-img', !!cur.d); el.innerHTML = inner(el.getAttribute('data-ini') || '?');
    }
    if (uid()) paintList([uid()]);   // baris saya sendiri di daftar Tim
  }

  /* ---------- MINIATUR UNTUK DAFTAR (Tim & Audit, Portal Wali) ----------
     Daftar tidak pernah memuat foto penuh: hanya miniatur 96 px (~5 KB) yang dibuat di perangkat PEMILIK akun saat menyimpan foto.
     Satu panggilan getAvatarThumbs per halaman (maks 40 id), memakai versi per-akun => bila tidak berubah tidak ada data yang dikirim.
     Cache di memori + sessionStorage (hilang saat tab ditutup/keluar), revalidasi paling cepat tiap 60 detik per akun. */
  var TC = {}, TC_KEY = 'rtc_avt_v1', TTL = 60000, tcTimer = 0, backfilled = {};
  function safeT(t) { return typeof t === 'string' && t.length <= 13000 && OK_RE.test(t); }
  (function tcLoad() {
    try {
      var o = JSON.parse(window.sessionStorage.getItem(TC_KEY) || '{}');
      Object.keys(o).forEach(function (k) { var e = o[k]; if (e && typeof e === 'object' && (e.t === '' || safeT(e.t))) TC[k] = { v: String(e.v || ''), t: e.t, at: +e.at || 0 }; });
    } catch (e) { TC = {}; }
  })();
  function tcSave() {
    clearTimeout(tcTimer);
    tcTimer = setTimeout(function () {
      try { window.sessionStorage.setItem(TC_KEY, JSON.stringify(TC)); }
      catch (e) { var ks = Object.keys(TC).sort(function (a, b) { return (TC[a].at || 0) - (TC[b].at || 0); }); ks.slice(0, Math.ceil(ks.length / 2)).forEach(function (k) { delete TC[k]; }); try { window.sessionStorage.setItem(TC_KEY, JSON.stringify(TC)); } catch (e2) {} }
    }, 300);
  }
  function colorIdx(str) { var h = 0, s = String(str || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 6; }
  function thumbFor(id) { return (id && id === uid() && cur.d) ? cur.d : ((TC[id] && TC[id].t) || ''); }
  /** Markup avatar untuk satu baris daftar. userId boleh kosong (akun belum ada) => inisial berwarna. */
  function listSpan(userId, name) {
    hydrate();
    var id = String(userId || ''), ini = initialsOf(name), t = thumbFor(id);
    return '<span class="rtc-avatar rtc-avatar-list' + (t ? ' has-img' : '') + '" data-c="' + colorIdx(id || name) + '" data-avu="' + esc(id) + '" data-ini="' + esc(ini) + '" aria-hidden="true">' +
      (t ? '<img src="' + t + '" alt="" loading="lazy" decoding="async" draggable="false">' : esc(ini)) + '</span>';
  }
  function paintList(ids) {
    ids.forEach(function (id) {
      var q = '[data-avu="' + String(id).replace(/["\\]/g, '') + '"]', els = document.querySelectorAll(q), t = thumbFor(id);
      for (var i = 0; i < els.length; i++) {
        var el = els[i], img = el.querySelector('img');
        if (t) { if (!img || img.getAttribute('src') !== t) { el.innerHTML = '<img src="' + t + '" alt="" loading="lazy" decoding="async" draggable="false">'; } el.classList.add('has-img'); }
        else if (img) { el.classList.remove('has-img'); el.textContent = el.getAttribute('data-ini') || '?'; }
      }
    });
  }
  /** Isi foto untuk semua [data-avu] di dalam root: dari cache seketika, sisanya 1 panggilan per <= 40 akun. */
  function hydrateList(root) {
    hydrate();
    var els = (root || document).querySelectorAll('[data-avu]'), me = uid(), now = Date.now(), seen = {}, want = [], vers = {}, cached = [];
    for (var i = 0; i < els.length; i++) {
      var id = els[i].getAttribute('data-avu'); if (!id || seen[id]) continue; seen[id] = 1;
      if (id === me) { cached.push(id); continue; }
      var e = TC[id];
      if (e && e.t) cached.push(id);
      if (e && now - (e.at || 0) < TTL) continue;
      want.push(id); if (e && e.t && e.v) vers[id] = e.v;
    }
    if (cached.length) paintList(cached);
    if (!want.length || !STATE.token) return;
    var token = STATE.token;
    for (var c = 0; c < want.length; c += 40) {
      (function (chunk) {
        var vv = {}; chunk.forEach(function (k) { if (vers[k]) vv[k] = vers[k]; });
        callServer('getAvatarThumbs', { token: token, ids: chunk, vers: vv }).then(function (res) {
          if (!res || !res.success || !res.data) return;
          var d = res.data, t0 = Date.now();
          Object.keys(d.items || {}).forEach(function (k) { var it = d.items[k]; if (it && safeT(it.t)) TC[k] = { v: String(it.v || ''), t: it.t, at: t0 }; });
          (d.same || []).forEach(function (k) { if (TC[k]) TC[k].at = t0; });
          (d.none || []).forEach(function (k) { TC[k] = { v: '', t: '', at: t0 }; });
          tcSave(); paintList(chunk);
        }).catch(function () { /* diam: tetap inisial */ });
      })(want.slice(c, c + 40));
    }
  }

  /* ---------- muat dari server (senyap, tanpa menghalangi tampilan) ---------- */
  function load() {
    hydrate();
    var id = uid(); if (!id || !STATE.token || loading) return;
    loading = true;
    callServer('getMyAvatar', { token: STATE.token, ver: cur.d ? cur.v : '' }).then(function (res) {
      loading = false;
      if (uid() !== id || !res || !res.success || !res.data) return;
      if (res.data.unchanged) return;
      var d = res.data.avatar || '';
      if (d && res.data.hasThumb === false && !backfilled[id]) { backfilled[id] = 1; backfill(id, d); }   // foto lama tanpa miniatur: lengkapi sekali
      if (cur.d === d && cur.v === (res.data.version || '')) return;
      setCur(d, res.data.version); writeCache(id, cur.v, cur.d); apply();
    }).catch(function () { loading = false; });
  }
  function thumbFromImage(img, sx, sy, side) {
    var sizes = [96, 80, 64], qs = [0.74, 0.64, 0.54, 0.44];
    for (var a = 0; a < sizes.length; a++) {
      var t = document.createElement('canvas'); t.width = t.height = sizes[a]; var g = t.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, sizes[a], sizes[a]); g.imageSmoothingQuality = 'high'; g.drawImage(img, sx, sy, side, side, 0, 0, sizes[a], sizes[a]);
      for (var b = 0; b < qs.length; b++) { var d = t.toDataURL('image/jpeg', qs[b]); if (d.indexOf('data:image/jpeg;base64,') === 0 && d.length <= THUMB_MAX) return d; }
    }
    return '';
  }
  function backfill(id, dataUrl) {
    var im = new Image();
    im.onload = function () {
      if (uid() !== id) return;
      var side = Math.min(im.naturalWidth, im.naturalHeight), th = thumbFromImage(im, (im.naturalWidth - side) / 2, (im.naturalHeight - side) / 2, side);
      if (!th) return;
      callServer('setMyAvatarThumb', { token: STATE.token, thumbUrl: th }).then(function (r) { if (r && r.success) { TC[id] = { v: '', t: th, at: Date.now() }; tcSave(); } }).catch(function () {});
    };
    im.src = dataUrl;
  }
  function reset(clearCache) {
    TC = {}; backfilled = {}; try { window.sessionStorage.removeItem(TC_KEY); } catch (e) {}
    var id = curFor; if (clearCache && id) writeCache(id, '', ''); cur = { d: '', v: '' }; curFor = ''; curImg = null; S = null;
  }

  /* ---------- jendela ubah foto ---------- */
  var W = 480;
  function $(id) { return document.getElementById(id); }
  function err(msg) { var e = $('avm-err'); if (!e) return; e.textContent = msg || ''; e.hidden = !msg; }
  function icon(p) { return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; }

  function open() {
    var u = STATE.user; if (!u || typeof openModal !== 'function') return;
    hydrate(); S = null;
    var ini = initialsOf(u.displayName);
    var html = '<div class="rtc-avm" data-ini="' + esc(ini) + '">' +
      '<p class="rtc-avm-lead">Pilih foto atau gambar sesuai keinginan Anda. Geser dan perbesar agar pas di dalam lingkaran.</p>' +
      '<div class="rtc-avm-stage"><canvas id="avm-canvas" width="' + W + '" height="' + W + '" tabindex="0" role="img" aria-label="Pratinjau foto profil. Geser dengan jari atau tombol panah, perbesar dengan penggeser atau tombol plus dan minus."></canvas><div class="rtc-avm-mask" aria-hidden="true"></div></div>' +
      '<div class="rtc-avm-zoom">' + icon('<path d="M5 12h14"/>') + '<input id="avm-zoom" type="range" min="1" max="4" step="0.01" value="1" aria-label="Perbesar foto" disabled>' + icon('<path d="M12 5v14M5 12h14"/>') + '</div>' +
      '<div class="rtc-avm-pick">' +
        '<button type="button" class="rtc-avm-btn" id="avm-pick">' + icon('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>') + '<span>Pilih foto</span></button>' +
        '<button type="button" class="rtc-avm-btn" id="avm-cam">' + icon('<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>') + '<span>Ambil foto</span></button>' +
      '</div>' +
      '<input id="avm-file" type="file" accept="image/*" class="rtc-avm-file" tabindex="-1" aria-hidden="true">' +
      '<input id="avm-file2" type="file" accept="image/*" capture="user" class="rtc-avm-file" tabindex="-1" aria-hidden="true">' +
      '<p class="rtc-avm-err" id="avm-err" role="alert" hidden></p>' +
      '<p class="rtc-avm-hint">Format JPG, PNG, atau WEBP. Foto dikecilkan otomatis di perangkat Anda.</p>' +
      '<div class="rtc-avm-foot">' +
        (cur.d ? '<button type="button" class="rtc-avm-del" id="avm-del">' + icon('<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>') + '<span>Hapus foto</span></button>' : '<span></span>') +
        '<div class="rtc-avm-go"><button type="button" class="rtc-avm-cancel" id="avm-cancel">Batal</button><button type="button" class="rtc-avm-save" id="avm-save" disabled>Simpan foto</button></div>' +
      '</div></div>';
    openModal('Foto Profil', html);
    wire(ini);
  }

  function drawBase(g, ini) {
    g.fillStyle = '#0f172a'; g.fillRect(0, 0, W, W);
    g.fillStyle = '#fff'; g.font = '800 ' + Math.round(W * 0.34) + 'px "Plus Jakarta Sans","DM Sans",system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(ini, W / 2, W / 2 + W * 0.02);
  }
  function side() { return Math.min(S.iw, S.ih) / S.zoom; }
  function clamp() { var sd = side(); S.cx = Math.max(sd / 2, Math.min(S.iw - sd / 2, S.cx)); S.cy = Math.max(sd / 2, Math.min(S.ih - sd / 2, S.cy)); }
  function draw(ini) {
    var c = $('avm-canvas'); if (!c) return; var g = c.getContext('2d');
    if (!S) {
      if (curImg && curImg.complete) { g.fillStyle = '#fff'; g.fillRect(0, 0, W, W); g.drawImage(curImg, 0, 0, W, W); } else drawBase(g, ini);
      return;
    }
    clamp(); var sd = side();
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, W); g.drawImage(S.img, S.cx - sd / 2, S.cy - sd / 2, sd, sd, 0, 0, W, W);
  }
  function exportData() {
    var sizes = [256, 208, 160], qs = [0.86, 0.78, 0.7, 0.6, 0.5, 0.42], sd = side();
    for (var a = 0; a < sizes.length; a++) {
      var t = document.createElement('canvas'); t.width = t.height = sizes[a]; var g = t.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, sizes[a], sizes[a]);
      g.imageSmoothingQuality = 'high'; g.drawImage(S.img, S.cx - sd / 2, S.cy - sd / 2, sd, sd, 0, 0, sizes[a], sizes[a]);
      for (var b = 0; b < qs.length; b++) {
        var d = t.toDataURL('image/jpeg', qs[b]);
        if (d.indexOf('data:image/jpeg;base64,') === 0 && d.length <= MAX_CHARS) return { d: d, th: thumbFromImage(S.img, S.cx - sd / 2, S.cy - sd / 2, sd) };
      }
    }
    return null;
  }

  function wire(ini) {
    var canvas = $('avm-canvas'), zoom = $('avm-zoom'), save = $('avm-save');
    if (cur.d) { curImg = new Image(); curImg.onload = function () { if (!S) draw(ini); }; curImg.src = cur.d; }
    draw(ini);
    $('avm-pick').onclick = function () { $('avm-file').click(); };
    $('avm-cam').onclick = function () { $('avm-file2').click(); };
    $('avm-cancel').onclick = function () { closeModal(); };
    var onFile = function (e) { loadFile(e.target.files && e.target.files[0], ini); e.target.value = ''; };
    $('avm-file').onchange = onFile; $('avm-file2').onchange = onFile;
    zoom.oninput = function () { if (!S) return; S.zoom = parseFloat(zoom.value); draw(ini); };
    // geser (1 jari/mouse) & cubit (2 jari)
    var ptrs = {}, lastDist = 0;
    function pts() { return Object.keys(ptrs).map(function (k) { return ptrs[k]; }); }
    canvas.addEventListener('pointerdown', function (e) { if (!S) return; canvas.setPointerCapture(e.pointerId); ptrs[e.pointerId] = { x: e.clientX, y: e.clientY }; lastDist = 0; });
    canvas.addEventListener('pointermove', function (e) {
      if (!S || !ptrs[e.pointerId]) return;
      var p = ptrs[e.pointerId], list = pts(), css = canvas.clientWidth || 240;
      if (list.length === 1) { S.cx -= (e.clientX - p.x) * side() / css; S.cy -= (e.clientY - p.y) * side() / css; }
      ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (list.length === 2) {
        var q = pts(), dist = Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y);
        if (lastDist) { S.zoom = Math.max(1, Math.min(4, S.zoom * dist / lastDist)); zoom.value = S.zoom; }
        lastDist = dist;
      }
      draw(ini);
    });
    function up(e) { delete ptrs[e.pointerId]; lastDist = 0; }
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', function (e) { if (!S) return; e.preventDefault(); S.zoom = Math.max(1, Math.min(4, S.zoom * (e.deltaY < 0 ? 1.06 : 1 / 1.06))); zoom.value = S.zoom; draw(ini); }, { passive: false });
    canvas.addEventListener('keydown', function (e) {
      if (!S) return; var st = side() * 0.04, k = e.key, used = true;
      if (k === 'ArrowLeft') S.cx -= st; else if (k === 'ArrowRight') S.cx += st; else if (k === 'ArrowUp') S.cy -= st; else if (k === 'ArrowDown') S.cy += st;
      else if (k === '+' || k === '=') S.zoom = Math.min(4, S.zoom * 1.08); else if (k === '-') S.zoom = Math.max(1, S.zoom / 1.08); else used = false;
      if (used) { e.preventDefault(); zoom.value = S.zoom; draw(ini); }
    });
    save.onclick = function () { doSave(); };
    var del = $('avm-del'); if (del) del.onclick = function () { doRemove(); };
  }

  function loadFile(file, ini) {
    err('');
    if (!file) return;
    var okType = /^image\//.test(file.type) || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(file.name || '');
    if (!okType) { err('Berkas harus berupa gambar (JPG, PNG, atau WEBP).'); return; }
    if (file.size > 25 * 1024 * 1024) { err('Ukuran berkas terlalu besar (maksimal 25 MB). Pilih foto lain.'); return; }
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      if (!img.naturalWidth || !img.naturalHeight) { err('Gambar tidak dapat dibaca. Coba foto lain.'); return; }
      S = { img: img, iw: img.naturalWidth, ih: img.naturalHeight, zoom: 1, cx: img.naturalWidth / 2, cy: img.naturalHeight / 2 };
      var z = $('avm-zoom'), sv = $('avm-save'); if (!z) return; z.disabled = false; z.value = 1; sv.disabled = false; draw(ini);
      var c = $('avm-canvas'); if (c) c.focus({ preventScroll: true });
    };
    img.onerror = function () { URL.revokeObjectURL(url); err('Gambar tidak dapat dibuka. Gunakan format JPG, PNG, atau WEBP.'); };
    img.src = url;
  }

  function fail(prev, id, msg) { setCur(prev.d, prev.v); writeCache(id, prev.v, prev.d); apply(); toast(msg, 'error'); }
  function doSave() {
    if (!S) return;
    var ex = exportData();
    if (!ex) { err('Foto terlalu rumit untuk disimpan. Coba foto lain.'); return; }
    var d = ex.d, th = ex.th, id = uid(), prev = { d: cur.d, v: cur.v };
    setCur(d, 'pending'); writeCache(id, 'pending', d); apply(); closeModal(); S = null;
    toast('Foto profil diperbarui.', 'success');
    callServer('updateMyAvatar', { token: STATE.token, dataUrl: d, thumbUrl: th }).then(function (res) {
      if (uid() !== id) return;
      if (res && res.success && res.data) { setCur(res.data.avatar, res.data.version); writeCache(id, cur.v, cur.d); if (th) { TC[id] = { v: String(res.data.version || '') + '.t', t: th, at: Date.now() }; tcSave(); } }
      else fail(prev, id, (res && res.message) || 'Foto profil gagal disimpan.');
    }).catch(function () { if (uid() === id) fail(prev, id, 'Tidak dapat terhubung ke server. Foto profil dikembalikan.'); });
  }
  function doRemove() {
    var id = uid(), prev = { d: cur.d, v: cur.v };
    setCur('', prev.v); writeCache(id, '', ''); delete TC[id]; tcSave(); apply(); closeModal(); S = null;
    toast('Foto profil dihapus.', 'success');
    callServer('removeMyAvatar', { token: STATE.token }).then(function (res) {
      if (uid() !== id) return;
      if (res && res.success) { setCur('', (res.data && res.data.version) || ''); }
      else fail(prev, id, (res && res.message) || 'Foto profil gagal dihapus.');
    }).catch(function () { if (uid() === id) fail(prev, id, 'Tidak dapat terhubung ke server. Foto profil dikembalikan.'); });
  }

  window.RTC_AVATAR = { listSpan: listSpan, hydrateList: hydrateList, span: span, inner: inner, apply: apply, load: load, open: open, reset: reset, _state: function () { return { cur: cur, curFor: curFor }; } };
})();
