/* RTC CARE V89 — Notifikasi (Web Push): aktif/mati per perangkat, pengaturan Owner/Admin, ajakan otomatis per versi. */
(function () {
  'use strict';
  var VER = 'V 1.0.0';
  var LS = 'rtc_push_device', LS_OFF = 'rtc_push_off', LS_OUT = 'rtc_push_logout', LS_INTRO = 'rtc_push_intro', LS_LATER = 'rtc_push_later';
  var CFG_CACHE = 'rtc-push';          // dibaca service worker (tidak ikut terhapus saat ganti versi)
  var publicKey = '', synced = '', introTimer = 0;
  var settings = null, settingsFor = '', serverReady = true;

  function cfg() { return window.RTC_CONFIG || {}; }
  function supported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function isStandalone() { return window.navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches); }
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} }
  function read() { try { return JSON.parse(get(LS) || 'null'); } catch (e) { return null; } }
  function ready() { return !!(STATE.token && STATE.user); }
  function me() { return String(STATE.token).slice(-10); }
  function isManager() { return ready() && (STATE.user.activeRole === 'owner' || STATE.user.activeRole === 'admin'); }
  function toKey(b64) {
    var s = atob((b64 + '==='.slice((b64.length + 3) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function saveForWorker(dev) {
    if (!window.caches) return Promise.resolve();
    return caches.open(CFG_CACHE).then(function (c) {
      if (!dev) return c.delete('./push-config');
      return c.put('./push-config', new Response(JSON.stringify({ gas: cfg().GAS_URL, id: dev.id, key: dev.key })));
    });
  }
  function isOn() { return supported() && Notification.permission === 'granted' && !!read(); }

  /* Angka pada ikon aplikasi (iOS 16.4+, Windows/macOS) dihapus saat aplikasi dibuka */
  function clearBadge() {
    try { if (navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {}); } catch (e) {}
    try { if (window.caches) caches.open(CFG_CACHE).then(function (c) { return c.delete('./badge'); }).catch(function () {}); } catch (e) {}
  }

  /* V97: panggilan latar (tanpa bilah progres, tanpa mengunci tombol, tanpa membuang cache baca) */
  function post(fn, payload) {
    return fetch(cfg().GAS_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', body: JSON.stringify({ fn: fn, payload: payload }) })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j || !j.ok) throw new Error((j && j.error) || 'Server tidak merespons.'); return j.result; });
  }
  function loadKey() {
    if (publicKey) return Promise.resolve(publicKey);
    return post('pushPublicKey', { token: STATE.token }).then(function (r) {
      if (!r || !r.success) throw new Error((r && r.message) || 'Server notifikasi belum siap.');
      publicKey = r.data.publicKey;
      return publicKey;
    });
  }
  function register() {
    var token = STATE.token, who = me();
    return Promise.all([navigator.serviceWorker.ready, loadKey()]).then(function (a) {
      var reg = a[0];
      return reg.pushManager.getSubscription().then(function (sub) {
        return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(a[1]) });
      });
    }).then(function (sub) {
      var old = read();
      return post('pushSubscribe', { token: token, endpoint: sub.endpoint, user_agent: navigator.userAgent, device_key: old ? old.key : '' });
    }).then(function (r) {
      if (!r || !r.success) throw new Error((r && r.message) || 'Gagal mendaftarkan perangkat.');
      if (STATE.token !== token) return;          // sudah keluar saat proses berjalan
      var dev = { id: r.data.deviceId, key: r.data.deviceKey, user: who, ver: VER, at: Date.now() };
      set(LS, JSON.stringify(dev)); set(LS_OFF, null); set(LS_OUT, null);
      return saveForWorker(dev);
    });
  }
  function enable() {
    // requestPermission HARUS dipanggil langsung dari ketukan (aturan iOS)
    Notification.requestPermission().then(function (p) {
      if (p !== 'granted') { showToast('Izin notifikasi ditolak. Ubah di pengaturan perangkat/browser untuk situs ini.', 'warning'); return open(); }
      showToast('Mengaktifkan notifikasi...', 'info');
      return register().then(function () { showToast('Notifikasi aktif di perangkat ini.', 'success'); hideBar(); open(); });
    }).catch(function (e) { showToast(String((e && e.message) || e), 'error'); });
  }
  /* reason: 'user' (dimatikan sendiri, jangan dinyalakan otomatis) | 'logout' (nyalakan lagi saat masuk) */
  function disable(reason) {
    var dev = read();
    set(LS, null);
    if (reason === 'logout') { if (dev) set(LS_OUT, '1'); } else { set(LS_OFF, '1'); set(LS_OUT, null); }
    var p = saveForWorker(null);
    if (dev) p = p.then(function () { return callServer('pushUnsubscribe', { device_id: dev.id, device_key: dev.key }, { quiet: true }); });
    if (supported()) p = p.then(function () {
      return navigator.serviceWorker.getRegistration().then(function (reg) {
        return reg && reg.pushManager.getSubscription().then(function (s) { return s && s.unsubscribe(); });
      });
    });
    return p.then(function () { if (reason !== 'logout') { showToast('Notifikasi dimatikan.', 'info'); open(); } }).catch(function () {});
  }
  function test() {
    callServer('pushTest', { token: STATE.token }).then(function (r) {
      showToast((r && r.message) || 'Gagal.', r && r.success ? 'success' : 'error');
    }).catch(function (e) { showToast(String((e && e.message) || e), 'error'); });
  }

  function btn(label, call, cls) { return '<button type="button" class="rtc-nt-btn ' + (cls || '') + '" onclick="' + call + '">' + label + '</button>'; }
  function guide() {
    if (isIOS() && !isStandalone()) {
      return '<p>Di iPhone/iPad, pasang dulu RTC CARE ke Layar Utama, lalu buka dari ikonnya dan aktifkan notifikasi (perlu iOS 16.4 atau lebih baru).</p>' +
        btn('Cara memasang', 'closeModal(); RTC_PWA.install()');
    }
    if (!supported()) return '<p>Browser ini belum mendukung notifikasi. Gunakan Chrome, Edge, Firefox, atau Safari versi terbaru.</p>';
    if (Notification.permission === 'denied') {
      return '<p>Notifikasi diblokir. ' + (isIOS() ? 'Buka <b>Pengaturan &gt; Notifikasi &gt; RTC CARE</b>, lalu izinkan.' : 'Buka pengaturan situs di browser (Android: tahan ikon aplikasi &gt; Info aplikasi &gt; Notifikasi), pilih Izinkan.') + ' Setelah itu buka menu ini lagi.</p>';
    }
    return '';
  }
  function open() {
    var body = guide();
    if (!body) {
      if (isOn()) {
        body = '<p><b>Aktif di perangkat ini.</b> Pemberitahuan masuk walaupun aplikasi ditutup.</p>' +
          btn('Kirim uji notifikasi', 'RTC_NOTIFY.test()') + btn('Matikan notifikasi', 'RTC_NOTIFY.disable()', 'ghost');
      } else {
        body = '<p>Dapatkan pemberitahuan jadwal, pengingat, laporan, dan tagihan walaupun aplikasi ditutup.</p>' +
          btn('Aktifkan notifikasi', 'RTC_NOTIFY.enable()');
        loadKey().catch(function (e) { showToast(e.message, 'warning'); });   // disiapkan agar ketukan "Aktifkan" langsung jalan
      }
    }
    if (isManager()) body += btn('Pengaturan notifikasi', 'RTC_NOTIFY.settings()', 'ghost');
    openModal('Notifikasi', '<div class="rtc-nt">' + body + '</div>');
  }

  /* ---------- Pengaturan (Owner & Admin) ---------- */
  var TYPES = [['jadwal_baru', 'Jadwal baru', 'Wali, terapis'], ['jadwal_ubah', 'Jadwal dikonfirmasi, diubah, atau batal', 'Wali, terapis'],
    ['no_show', 'Pasien tidak hadir', 'Owner, Admin'], ['laporan_terbit', 'Laporan disetujui', 'Wali'], ['laporan_supervisi', 'Laporan menunggu supervisi', 'Owner'],
    ['laporan_revisi', 'Laporan diminta revisi', 'Pembuat laporan'], ['tagihan', 'Tagihan baru', 'Wali'], ['pembayaran', 'Pembayaran dicatat', 'Wali']];
  function sw(id, on, label) { return '<label class="rtc-nt-sw"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + ' aria-label="' + label + '"><i></i></label>'; }
  function row(title, sub, ctl) { return '<div class="rtc-nt-row"><div class="rtc-nt-lbl"><b>' + title + '</b><small>' + sub + '</small></div><div class="rtc-nt-ctl">' + ctl + '</div></div>'; }
  function card(title, sub, rows) { return '<section class="rtc-nt-sec"><h4>' + title + '</h4><small>' + sub + '</small><div class="rtc-nt-card">' + rows + '</div></section>'; }
  function timeSel(id, val, label) {
    var list = []; for (var m = 0; m < 1440; m += 15) list.push(('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2));
    if (list.indexOf(val) === -1) list = list.concat(val).sort();
    return '<select id="' + id + '" aria-label="' + label + '">' + list.map(function (t) { return '<option value="' + t + '"' + (t === val ? ' selected' : '') + '>' + t.replace(':', '.') + '</option>'; }).join('') + '</select>';
  }
  function formHtml(s) {
    var h = serverReady ? '' : '<p class="rtc-nt-warn">Server notifikasi belum aktif. Jalankan AktifkanNotifikasi() di Apps Script.</p>';
    [['wali', 'Pengingat Wali', 'Jadwal terapi anak'], ['terapis', 'Pengingat Terapis', 'Jadwal mengajar terapis']].forEach(function (g) {
      var r = s.reminders[g[0]], p = 'nt-' + g[0] + '-';
      h += card(g[1], g[2],
        row('H-1', 'Jadwal besok', timeSel(p + 'h1t', r.h1.time, 'Jam H-1') + sw(p + 'h1', r.h1.on, 'H-1')) +
        row('Hari H', 'Jadwal hari ini', timeSel(p + 'dayt', r.dayof.time, 'Jam hari H') + sw(p + 'day', r.dayof.on, 'Hari H')) +
        row('Menjelang sesi', 'Sebelum mulai', '<select id="' + p + 'befh" aria-label="Jam sebelum sesi">' + [1, 2, 3].map(function (n) { return '<option value="' + n + '"' + (r.before.hours === n ? ' selected' : '') + '>' + n + ' jam</option>'; }).join('') + '</select>' + sw(p + 'bef', r.before.on, 'Menjelang sesi')));
    });
    h += card('Notifikasi lainnya', 'Dikirim segera setelah kejadian', TYPES.map(function (t) { return row(t[1], 'Untuk ' + t[2].toLowerCase(), sw('nt-type-' + t[0], s.types[t[0]] !== false, t[1])); }).join(''));
    return h + '<div class="rtc-nt-save">' + btn('Simpan pengaturan', 'RTC_NOTIFY.save()') + '</div>';
  }
  function fill() { var box = document.getElementById('rtc-nt-form'); if (box && settings) box.innerHTML = formHtml(settings); }
  function fetchSettings() {
    var who = me();
    return callServer('pushGetSettings', { token: STATE.token }, { quiet: true }).then(function (r) {
      if (!r || !r.success) throw new Error((r && r.message) || 'Gagal memuat.');
      settings = r.data.settings; settingsFor = who; serverReady = r.data.serverReady;
    });
  }
  function openSettings() {
    if (!isManager()) return;
    var cached = settings && settingsFor === me();
    openModal('Pengaturan Notifikasi', '<div class="rtc-nt" id="rtc-nt-form">' + (cached ? formHtml(settings) : '<p>Memuat pengaturan...</p>') + '</div>');
    // Isian tidak ditimpa bila sudah tampil dari salinan (hindari mengganti saat sedang diubah)
    if (!cached) fetchSettings().then(fill).catch(function (e) { var b = document.getElementById('rtc-nt-form'); if (b) b.innerHTML = '<p>' + String((e && e.message) || e).replace(/</g, '&lt;') + '</p>'; });
  }
  function collect() {
    var el = function (id) { return document.getElementById(id); };
    var out = { types: {}, reminders: {} };
    TYPES.forEach(function (t) { out.types[t[0]] = el('nt-type-' + t[0]).checked; });
    ['wali', 'terapis'].forEach(function (g) {
      var p = 'nt-' + g + '-';
      out.reminders[g] = { h1: { on: el(p + 'h1').checked, time: el(p + 'h1t').value }, dayof: { on: el(p + 'day').checked, time: el(p + 'dayt').value },
        before: { on: el(p + 'bef').checked, hours: Number(el(p + 'befh').value) } };
    });
    return out;
  }
  function save() {
    var data = collect(), b = document.querySelector('.rtc-nt-save button');
    if (b) { b.disabled = true; b.textContent = 'Menyimpan...'; }
    var fail = function (msg) { showToast(msg, 'error'); if (b) { b.disabled = false; b.textContent = 'Simpan pengaturan'; } };
    callServer('pushSaveSettings', { token: STATE.token, settings: data }).then(function (r) {
      if (!r || !r.success) return fail((r && r.message) || 'Gagal menyimpan.');
      settings = r.data.settings; settingsFor = me(); serverReady = r.data.serverReady;
      showToast(r.message, 'success'); closeModal();
    }).catch(function (e) { fail(String((e && e.message) || e)); });
  }

  function accountItemHtml() {
    var item = function (icon, label, call) { return '<button onclick="closeModal(); ' + call + '" class="rtc-acct-item"><i data-lucide="' + icon + '" class="w-5 h-5"></i><span>' + label + '</span></button>'; };
    return item('bell', 'Notifikasi' + (isOn() ? ' (aktif)' : ''), 'RTC_NOTIFY.open()') +
      (isManager() ? item('settings', 'Pengaturan Notifikasi', 'RTC_NOTIFY.settings()') : '');
  }
  function hideBar() { var b = document.getElementById('rtc-nt-bar'); if (b) b.remove(); }
  function later() { set(LS_LATER, String(Date.now())); hideBar(); closeModal(); }

  /* ---------- Ajakan otomatis: sekali per versi, dan sekali lagi setelah aplikasi dipasang ---------- */
  function introKey() { return VER + (isStandalone() ? '|app' : ''); }
  function uiBusy() {
    var m = document.getElementById('modal-backdrop'), s = document.getElementById('rtc-sheet-panel');
    return (m && !m.classList.contains('hidden')) || (s && s.getBoundingClientRect().height > 0) || (typeof window.rtcUiBusy_ === 'function' && window.rtcUiBusy_());
  }
  function showIntro(tries) {
    clearTimeout(introTimer);
    if (!ready() || get(LS_INTRO) === introKey()) return;
    if (uiBusy()) { if (tries < 20) introTimer = setTimeout(function () { showIntro(tries + 1); }, 3000); return; }
    loadKey().then(function () {       // server belum diaktifkan = tidak mengganggu pengguna
      if (!ready() || uiBusy() || get(LS_INTRO) === introKey()) return;
      var body = guide() || '<p>Aktifkan sekali saja agar jadwal, pengingat, laporan, dan tagihan masuk walaupun aplikasi ditutup.</p>' + btn('Aktifkan notifikasi', 'RTC_NOTIFY.enable()');
      set(LS_INTRO, introKey()); set(LS_LATER, String(Date.now())); hideBar();
      openModal('Pembaruan ' + VER + ': Notifikasi', '<div class="rtc-nt">' + body + btn('Nanti', 'RTC_NOTIFY.later()', 'ghost') + '</div>');
    }).catch(function () {});
  }
  /* V97: daftarkan ulang bila akun/versi berganti atau sudah lewat 6 jam (memulihkan perangkat yang dinonaktifkan server) */
  function resync() {
    if (!ready() || !supported() || get(LS_OFF) || Notification.permission !== 'granted') return;
    var dev = read(), stamp = me() + '|' + VER;
    if (dev && dev.user === me() && dev.ver === VER && Date.now() - (dev.at || 0) < 6 * 3600000) return;
    if (synced === stamp) return;
    synced = stamp;
    register().then(function () { synced = ''; }, function () { synced = ''; });
  }
  function autoSetup() {
    if (!supported()) { if (isIOS() && !isStandalone()) showIntro(0); return; }
    var granted = Notification.permission === 'granted', dev = read();
    if (get(LS_OFF)) return;                         // dimatikan sendiri oleh pengguna: hormati
    if (granted) {                                   // izin sudah diberikan: pulihkan sendiri tanpa bertanya
      set(LS_INTRO, introKey());
      resync();
      return;
    }
    if (get(LS_INTRO) !== introKey()) { showIntro(0); return; }
    var last = Number(get(LS_LATER) || 0);
    if (Notification.permission !== 'default' || Date.now() - last < 7 * 86400000 || document.getElementById('rtc-nt-bar')) return;
    var bar = document.createElement('div');
    bar.id = 'rtc-nt-bar';
    bar.innerHTML = '<span>Aktifkan notifikasi jadwal &amp; laporan?</span>' + btn('Aktifkan', 'RTC_NOTIFY.open()') + btn('Nanti', 'RTC_NOTIFY.later()', 'ghost');
    document.body.appendChild(bar);
  }

  var pendingTab = (/[?&]tab=(dashboard|schedules|billing|patients|supervision)\b/.exec(location.search) || [])[1] || '';
  function go(tab) { if (tab && ready() && typeof window.navigateTab === 'function') window.navigateTab(tab); }
  /* Dipanggil setiap kerangka aplikasi digambar (sesudah login / buka aplikasi). */
  function afterShell() {
    if (!ready()) return;
    if (pendingTab) { var t = pendingTab; pendingTab = ''; try { history.replaceState(null, '', location.pathname); } catch (e) {} go(t); }
    clearBadge();
    if (isManager() && settingsFor !== me()) fetchSettings().catch(function () {});   // disiapkan agar menu terbuka tanpa jeda
    autoSetup();
  }

  /* V89: sesudah aksi yang menghasilkan notifikasi, kirim segera TANPA membuat pengguna menunggu */
  var flushing = false, again = false;
  function flush() {
    if (!STATE.token || !cfg().GAS_URL) return;
    if (flushing) { again = true; return; }
    flushing = true;
    var done = function () { flushing = false; if (again) { again = false; flush(); } };
    fetch(cfg().GAS_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', keepalive: true,
      body: JSON.stringify({ fn: 'pushFlush', payload: { token: STATE.token } }) }).then(done, done);
  }
  var baseCall = window.callServer;
  if (typeof baseCall === 'function') {
    window.callServer = function (fn) {
      var pr = baseCall.apply(this, arguments);
      pr.then(function (r) { if (r && r.pushPending) flush(); }, function () {});
      return pr;
    };
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'RTC_OPEN_TAB') { clearBadge(); go(ev.data.tab); }
    });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { clearBadge(); resync(); } });
  window.addEventListener('appinstalled', function () { setTimeout(function () { if (ready() && !isOn()) { set(LS_INTRO, null); showIntro(0); } }, 2000); });

  window.RTC_NOTIFY = { open: open, enable: enable, disable: function () { return disable('user'); }, test: test, later: later, afterShell: afterShell,
    accountItemHtml: accountItemHtml, settings: openSettings, save: save,
    onLogout: function () { hideBar(); clearTimeout(introTimer); clearBadge(); synced = ''; settings = null; settingsFor = ''; return disable('logout'); } };
})();
