/* ============================================================================
 * RTC CARE — Modul PWA (V77)
 * - Mendaftarkan service worker (sw.js) + pemberitahuan "versi baru, muat ulang"
 * - Tombol/ajakan Pasang Aplikasi (Android/desktop: dialog bawaan; iPhone/iPad: panduan)
 * - Panduan langkah per perangkat & browser (iPhone/iPad, Android, Komputer)
 * Dimuat SINKRON di <head> agar event beforeinstallprompt tidak terlewat.
 * API: window.RTC_PWA = { isInstalled, canInstall, install, openGuide, copyLink, ... }
 * ============================================================================ */
(function () {
  'use strict';

  var KEY_DISMISS = 'rtc_pwa_dismiss';   // {t: waktu, n: jumlah "Nanti"}
  var KEY_INSTALLED = 'rtc_pwa_installed';
  var DISMISS_DAYS = 7, DISMISS_MAX = 3;
  var deferred = null;                    // event beforeinstallprompt
  var swReg = null, userWantsReload = false;

  function ls(op, k, v) {
    try {
      if (op === 'g') return window.localStorage.getItem(k);
      if (op === 's') window.localStorage.setItem(k, v);
      if (op === 'r') window.localStorage.removeItem(k);
    } catch (e) {}
    return null;
  }

  /* ---------- Deteksi perangkat & browser ---------- */
  function detect() {
    var ua = navigator.userAgent || '';
    var touchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    var isIPad = /iPad/.test(ua) || touchMac;
    var isIPhone = /iPhone|iPod/.test(ua);
    var ios = isIPad || isIPhone;
    var android = /Android/i.test(ua);
    var family = ios ? 'ios' : (android ? 'android' : 'desktop');
    var inApp = /FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|Twitter|Snapchat|TikTok|musical_ly|GSA\/|; wv\)/i.test(ua);
    var browser = 'other';
    if (ios) {
      if (/CriOS/.test(ua)) browser = 'chrome';
      else if (/FxiOS/.test(ua)) browser = 'firefox';
      else if (/EdgiOS/.test(ua)) browser = 'edge';
      else if (/OPiOS/.test(ua)) browser = 'opera';
      else if (/Safari/.test(ua)) browser = 'safari';
    } else if (android) {
      if (/SamsungBrowser/.test(ua)) browser = 'samsung';
      else if (/EdgA/.test(ua)) browser = 'edge';
      else if (/OPR\//.test(ua)) browser = 'opera';
      else if (/Firefox/.test(ua)) browser = 'firefox';
      else if (/Chrome/.test(ua)) browser = 'chrome';
    } else {
      if (/Edg\//.test(ua)) browser = 'edge';
      else if (/OPR\//.test(ua)) browser = 'opera';
      else if (/Firefox/.test(ua)) browser = 'firefox';
      else if (/Chrome/.test(ua)) browser = 'chrome';
      else if (/Safari/.test(ua)) browser = 'safari';
    }
    var device = isIPad ? 'iPad' : (isIPhone ? 'iPhone' : (android ? 'Android' : 'Komputer'));
    return { family: family, browser: browser, inApp: inApp, device: device, isIPad: isIPad };
  }
  var ENV = detect();

  function isStandalone() {
    try {
      if (window.matchMedia && (window.matchMedia('(display-mode: standalone)').matches ||
          window.matchMedia('(display-mode: fullscreen)').matches ||
          window.matchMedia('(display-mode: minimal-ui)').matches ||
          window.matchMedia('(display-mode: window-controls-overlay)').matches)) return true;
    } catch (e) {}
    if (window.navigator.standalone === true) return true;
    if (document.referrer && document.referrer.indexOf('android-app://') === 0) return true;
    return false;
  }

  (function tagHtml() {
    var h = document.documentElement;
    h.classList.add('rtc-os-' + ENV.family);
    if (isStandalone()) h.classList.add('rtc-standalone');
  })();

  /* ---------- Glyph kecil untuk panduan ---------- */
  function svg(inner) {
    return '<span class="rtc-pwa-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + inner + '</svg></span>';
  }
  var G = {
    share: svg('<path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>'),
    addhome: svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>'),
    dotsV: svg('<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>'),
    dotsH: svg('<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>'),
    menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
    install: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><path d="M12 7v5M9.5 10l2.5 2.5 2.5-2.5"/>')
  };

  /* ---------- Isi panduan ---------- */
  var COPY_LINK = '<button type="button" class="rtc-pwa-link" onclick="RTC_PWA.copyLink()">Salin tautan situs</button>';
  var GUIDE = {
    ios: {
      label: 'iPhone / iPad', main: 'safari',
      blocks: {
        safari: {
          label: 'Safari',
          steps: [
            'Buka situs ini di <b>Safari</b> (bukan dari dalam aplikasi lain seperti WhatsApp atau Instagram).',
            'Ketuk tombol <b>Bagikan</b> ' + G.share + ' — di <b>bilah bawah</b> layar (iPad: pojok kanan atas, dekat bilah alamat).',
            'Gulir menu ke bawah, lalu ketuk <b>Tambah ke Layar Utama</b> ' + G.addhome + ' (<i>Add to Home Screen</i>).',
            'Ketuk <b>Tambah</b> di pojok kanan atas. Jika ada pilihan <i>Buka sebagai Aplikasi Web</i>, biarkan aktif.',
            'Buka <b>RTC CARE</b> dari ikon di Layar Utama.'
          ],
          note: 'Pertama kali dibuka dari Layar Utama, Anda perlu <b>login satu kali lagi</b>: penyimpanan aplikasi di Layar Utama terpisah dari Safari.'
        },
        chrome: {
          label: 'Chrome (iOS)',
          steps: [
            'Ketuk tombol <b>Bagikan</b> ' + G.share + ' di bilah alamat bagian atas (atau menu ' + G.dotsH + ' lalu <b>Bagikan</b>).',
            'Pilih <b>Tambah ke Layar Utama</b> ' + G.addhome + '.',
            'Ketuk <b>Tambah</b>, lalu buka <b>RTC CARE</b> dari Layar Utama.'
          ],
          warn: 'Jika pilihan itu tidak ada (iOS di bawah 16.4), buka situs ini di <b>Safari</b> dan ikuti langkah Safari. ' + COPY_LINK
        },
        edge: {
          label: 'Edge (iOS)',
          steps: [
            'Ketuk menu ' + G.dotsH + ' di bilah bawah, lalu <b>Bagikan</b> ' + G.share + '.',
            'Pilih <b>Tambah ke Layar Utama</b> ' + G.addhome + ', ketuk <b>Tambah</b>.'
          ],
          warn: 'Jika pilihan itu tidak ada, buka situs ini di <b>Safari</b>. ' + COPY_LINK
        },
        firefox: {
          label: 'Firefox (iOS)',
          steps: [
            'Ketuk menu ' + G.menu + ', lalu <b>Bagikan</b> ' + G.share + '.',
            'Pilih <b>Tambah ke Layar Utama</b> ' + G.addhome + ', ketuk <b>Tambah</b>.'
          ],
          warn: 'Jika pilihan itu tidak ada, buka situs ini di <b>Safari</b>. ' + COPY_LINK
        }
      }
    },
    android: {
      label: 'Android', main: 'chrome',
      blocks: {
        chrome: {
          label: 'Chrome',
          steps: [
            'Ketuk menu ' + G.dotsV + ' di pojok kanan atas Chrome.',
            'Pilih <b>Instal aplikasi</b> ' + G.install + ' (atau <b>Tambahkan ke layar utama</b>).',
            'Ketuk <b>Instal</b> / <b>Tambah</b> lalu konfirmasi.',
            'Buka <b>RTC CARE</b> dari layar utama atau laci aplikasi.'
          ],
          note: 'Cara tercepat: tekan tombol <b>Pasang Sekarang</b> di atas bila tersedia.'
        },
        samsung: {
          label: 'Samsung Internet',
          steps: [
            'Ketuk menu ' + G.menu + ' di pojok kanan bawah.',
            'Pilih <b>Tambahkan halaman ke</b>, lalu <b>Layar Utama</b> (atau ketuk ikon pasang ' + G.install + ' di bilah alamat bila muncul).',
            'Ketuk <b>Tambah</b> / <b>Instal</b>.'
          ]
        },
        edge: {
          label: 'Edge',
          steps: [
            'Ketuk menu ' + G.dotsH + ' di bilah bawah.',
            'Pilih <b>Tambahkan ke telepon</b> (atau <b>Instal</b>), lalu konfirmasi.'
          ]
        },
        firefox: {
          label: 'Firefox',
          steps: [
            'Ketuk menu ' + G.dotsV + '.',
            'Pilih <b>Instal</b> (atau <b>Tambahkan ke layar utama</b>), lalu konfirmasi.'
          ]
        },
        other: {
          label: 'Browser lain',
          steps: [
            'Buka menu browser, cari <b>Instal aplikasi</b> / <b>Tambahkan ke layar utama</b>.'
          ],
          warn: 'Jika tidak ada, buka situs ini di <b>Chrome</b>. ' + COPY_LINK
        }
      }
    },
    desktop: {
      label: 'Komputer', main: 'chrome',
      blocks: {
        chrome: {
          label: 'Chrome / Brave / Opera',
          steps: [
            'Lihat ujung kanan <b>bilah alamat</b>: klik ikon <b>Pasang</b> ' + G.install + ' (layar dengan panah).',
            'Atau buka menu ' + G.dotsV + ' → <b>Transmisi, simpan, dan bagikan</b> → <b>Instal RTC CARE…</b> (di versi lama: <b>Instal RTC CARE</b>).',
            'Klik <b>Instal</b>. Aplikasi terbuka di jendela sendiri dan muncul di menu Start / Launchpad.',
            'Opsional: sematkan ke taskbar / Dock agar sekali klik.'
          ]
        },
        edge: {
          label: 'Microsoft Edge',
          steps: [
            'Klik ikon <b>Aplikasi tersedia</b> ' + G.install + ' di bilah alamat, lalu <b>Instal</b>.',
            'Atau menu ' + G.dotsH + ' → <b>Aplikasi</b> → <b>Instal situs ini sebagai aplikasi</b>.',
            'Klik <b>Instal</b>; opsional centang <i>Sematkan ke taskbar</i>.'
          ]
        },
        safari: {
          label: 'Safari (macOS)',
          steps: [
            'Di menu atas klik <b>Berkas</b> → <b>Tambahkan ke Dock…</b>.',
            'Klik <b>Tambah</b>. Aplikasi muncul di Dock dan Launchpad.'
          ],
          warn: 'Perlu macOS Sonoma (14) atau lebih baru. Di versi lama, gunakan Chrome atau Edge.'
        },
        firefox: {
          label: 'Firefox',
          steps: [
            'Firefox di komputer belum mendukung pemasangan aplikasi web secara penuh.',
            'Gunakan <b>Chrome</b> atau <b>Edge</b> untuk memasang, atau tekan <b>Ctrl+D</b> untuk menyimpan bookmark.'
          ]
        }
      }
    }
  };

  /* ---------- Util ---------- */
  function toast(msg, type) { if (typeof window.showToast === 'function') window.showToast(msg, type || 'info'); }
  function installedFlag() { return ls('g', KEY_INSTALLED) === '1'; }
  function isInstalled() { return isStandalone(); }
  function canInstall() { return !!deferred; }
  function siteUrl() { return location.origin + location.pathname; }

  function copyLink() {
    var url = siteUrl();
    function ok() { toast('Tautan disalin. Tempel di Safari / Chrome.', 'success'); }
    function fallback() {
      try {
        var ta = document.createElement('textarea'); ta.value = url; ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); document.body.removeChild(ta); ok();
      } catch (e) { window.prompt('Salin tautan ini:', url); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(ok, fallback); else fallback();
  }

  /* ---------- Pop-up langkah pemasangan (sheet) ---------- */
  var currentTab = null, sheetPrevFocus = null;
  var ICO = {
    check: svg('<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>'),
    click: svg('<path d="M9 9l5 12 1.8-5.2L21 14z"/><path d="M7.2 2.2 8 5.1M2.2 7.2 5.1 8M5.6 12.5l2.1-2.1M12.5 5.6l-2.1 2.1"/>'),
    win: svg('<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M3 9h18"/>')
  };
  function illu(fam) {
    var navy = '#0f172a', sage = '#059669', line = '#cbd5e1';
    if (fam === 'desktop') {
      return '<svg viewBox="0 0 240 120" width="240" height="120" aria-hidden="true">' +
        '<rect x="46" y="8" width="148" height="86" rx="9" fill="#fff" stroke="' + line + '" stroke-width="2"/>' +
        '<rect x="46" y="8" width="148" height="86" rx="9" fill="url(#ig)" opacity=".55"/>' +
        '<defs><linearGradient id="ig" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dbeafe"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>' +
        '<path d="M120 28v26" stroke="' + sage + '" stroke-width="5" stroke-linecap="round"/><path d="M108 44l12 12 12-12" fill="none" stroke="' + sage + '" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<rect x="62" y="68" width="116" height="16" rx="6" fill="#e2e8f0"/><rect x="72" y="71" width="11" height="10" rx="3" fill="#94a3b8"/><rect x="87" y="71" width="11" height="10" rx="3" fill="#94a3b8"/>' +
        '<rect x="113" y="70" width="14" height="12" rx="3.5" fill="' + sage + '"/><rect x="143" y="71" width="11" height="10" rx="3" fill="#94a3b8"/><rect x="158" y="71" width="11" height="10" rx="3" fill="#94a3b8"/>' +
        '<path d="M22 100h196" stroke="' + navy + '" stroke-width="5" stroke-linecap="round" opacity=".85"/></svg>';
    }
    var glyph = fam === 'ios'
      ? '<path d="M120 44v26" stroke="' + sage + '" stroke-width="5" stroke-linecap="round"/><path d="M108 56l12-12 12 12" fill="none" stroke="' + sage + '" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M106 72h-4a3 3 0 0 0-3 3v18a3 3 0 0 0 3 3h36a3 3 0 0 0 3-3V75a3 3 0 0 0-3-3h-4" fill="none" stroke="' + sage + '" stroke-width="4" stroke-linecap="round"/>'
      : '<rect x="106" y="50" width="28" height="28" rx="8" fill="' + sage + '"/><path d="M120 57v14M113 64h14" stroke="#fff" stroke-width="4" stroke-linecap="round"/>';
    return '<svg viewBox="0 0 240 120" width="240" height="120" aria-hidden="true">' +
      '<rect x="84" y="2" width="72" height="116" rx="14" fill="#fff" stroke="' + line + '" stroke-width="2"/>' +
      '<rect x="104" y="8" width="32" height="5" rx="2.5" fill="#e2e8f0"/>' + glyph +
      '<rect x="98" y="100" width="44" height="6" rx="3" fill="#e2e8f0"/></svg>';
  }
  function stepsFor(fam, native) {
    var g = GUIDE[fam], mine = (fam === ENV.family);
    var pick = mine && g.blocks[ENV.browser] ? ENV.browser : g.main;
    var out = { sub: '', steps: [], note: '', warn: '', primary: 'Mengerti', native: false };
    if (fam === 'ios') {
      out.sub = 'Di iPhone/iPad, aplikasi dipasang lewat menu Bagikan di Safari.';
      if (pick === 'safari') {
        out.steps = [
          { g: G.share, t: 'Buka halaman ini di <b>Safari</b>, lalu ketuk ikon <b>Bagikan</b> (kotak dengan panah ke atas).' },
          { g: G.addhome, t: 'Gulir lalu pilih <b>Tambahkan ke Layar Utama</b> (<i>Add to Home Screen</i>).' },
          { g: ICO.check, t: 'Ketuk <b>Tambah</b>. Ikon RTC CARE muncul di layar utama.' }];
        out.note = g.blocks.safari.note;
      } else {
        out.steps = g.blocks[pick].steps.map(function (t) { return { t: t }; });
        out.warn = g.blocks[pick].warn || '';
      }
    } else if (native) {
      out.native = true; out.primary = 'Pasang Sekarang';
      out.sub = fam === 'desktop' ? 'Akses RTC CARE di jendela khusus di komputer Anda.' : 'Pasang RTC CARE agar terbuka langsung dari layar utama, layar penuh.';
      out.steps = [
        { g: ICO.click, t: 'Ketuk <b>Pasang Sekarang</b> di bawah.' },
        { g: G.install, t: 'Pada kotak <b>Instal aplikasi</b> dari browser, pilih <b>Instal</b>.' },
        { g: ICO.check, t: fam === 'desktop' ? 'RTC CARE terbuka di jendelanya sendiri. Sematkan ke taskbar/Dock agar sekali klik.' : 'Ikon RTC CARE muncul di layar utama atau laci aplikasi.' }];
    } else {
      out.sub = fam === 'desktop' ? 'Pasang lewat menu browser Anda, ikuti langkah berikut.' : 'Pasang lewat menu browser Anda, ikuti langkah berikut.';
      var blk = g.blocks[pick] || g.blocks[g.main];
      out.steps = blk.steps.map(function (t) { return { t: t }; });
      out.note = ''; out.warn = blk.warn || '';   // catatan "tekan Pasang Sekarang" hanya relevan bila ada dialog bawaan
    }
    return out;
  }
  function sheetHtml(fam) {
    var native = !!deferred && fam === ENV.family && fam !== 'ios';
    var d = stepsFor(fam, native);
    var h = '<span class="rtc-sheet-grip" aria-hidden="true"></span>';
    h += '<button type="button" class="rtc-sheet-x" aria-label="Tutup" onclick="RTC_PWA.close()"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>';
    h += '<div class="rtc-sheet-hero">' + illu(fam) + '</div>';
    h += '<h2 id="rtc-sheet-title">Pasang Aplikasi</h2><p class="rtc-sheet-sub">' + d.sub + '</p>';
    if (isInstalled()) h += '<p class="rtc-pwa-ok">Aplikasi sudah terpasang dan sedang dibuka sebagai aplikasi di perangkat ini.</p>';
    h += '<div class="rtc-sheet-app"><img src="icons/logo-192.png" alt="" width="44" height="44"><div><b>RTC CARE</b><small>' + location.host + '</small></div></div>';
    if (ENV.inApp && fam === ENV.family) {
      h += '<p class="rtc-pwa-warn">Anda membuka situs ini dari <b>dalam aplikasi lain</b> (WhatsApp, Instagram, dll.). Pemasangan tidak bisa dilakukan dari sini. Buka di <b>' + (fam === 'ios' ? 'Safari' : 'Chrome') + '</b> lebih dulu. ' + COPY_LINK + '</p>';
    }
    h += '<ol class="rtc-sheet-steps">' + d.steps.map(function (st, i) {
      return '<li><span class="n">' + (i + 1) + '</span>' + (st.g ? '<span class="g">' + st.g + '</span>' : '') + '<span class="t">' + st.t + '</span></li>';
    }).join('') + '</ol>';
    if (d.note) h += '<p class="rtc-pwa-note">' + d.note + '</p>';
    if (d.warn) h += '<p class="rtc-pwa-warn">' + d.warn + '</p>';
    h += '<div class="rtc-sheet-actions">';
    if (d.native) h += '<button type="button" class="rtc-sheet-ok" data-primary onclick="RTC_PWA._native()">Pasang Sekarang</button><button type="button" class="rtc-sheet-cancel" onclick="RTC_PWA.close()">Batal</button>';
    else h += '<button type="button" class="rtc-sheet-ok" data-primary onclick="RTC_PWA.close()">Mengerti</button>';
    h += '</div>';
    h += '<details class="rtc-sheet-more"' + (fam !== ENV.family ? ' open' : '') + '><summary>Panduan untuk perangkat lain</summary>' + tabsHtml(fam) + '<div id="rtc-pwa-panel" role="tabpanel">' + panelHtml(fam) + '</div></details>';
    return h;
  }
  function blockHtml(b) {
    return '<ol class="rtc-pwa-steps">' + b.steps.map(function (st) { return '<li>' + st + '</li>'; }).join('') + '</ol>' +
      (b.note ? '<p class="rtc-pwa-note">' + b.note + '</p>' : '') + (b.warn ? '<p class="rtc-pwa-warn">' + b.warn + '</p>' : '');
  }
  function panelHtml(fam) {
    var g = GUIDE[fam], mine = (fam === ENV.family);
    var pick = mine && g.blocks[ENV.browser] ? ENV.browser : g.main;
    var html = '<div class="rtc-pwa-bname">' + g.blocks[pick].label + (mine && pick === ENV.browser && !ENV.inApp ? ' <em>· browser Anda</em>' : '') + '</div>' + blockHtml(g.blocks[pick]);
    var others = Object.keys(g.blocks).filter(function (k) { return k !== pick && k !== 'other'; });
    if (others.length) html += '<details class="rtc-pwa-more"><summary>Browser lain di ' + g.label + '</summary>' + others.map(function (k) { return '<div class="rtc-pwa-bname">' + g.blocks[k].label + '</div>' + blockHtml(g.blocks[k]); }).join('') + '</details>';
    return html;
  }
  function tabsHtml(active) {
    return '<div class="rtc-pwa-tabs" role="tablist">' + ['ios', 'android', 'desktop'].map(function (f) {
      var on = f === active;
      return '<button type="button" role="tab" aria-selected="' + on + '" class="rtc-pwa-tab' + (on ? ' on' : '') + '" onclick="RTC_PWA._tab(\'' + f + '\')">' + GUIDE[f].label + (f === ENV.family ? '<small>Perangkat Anda</small>' : '') + '</button>';
    }).join('') + '</div>';
  }
  function trapKeys(e) {
    var sh = document.getElementById('rtc-pwa-sheet'); if (!sh) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSheet(); return; }
    if (e.key !== 'Tab') return;
    var f = sh.querySelectorAll('button, a[href], summary, [tabindex]:not([tabindex="-1"])'); if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function openSheet(tab) {
    currentTab = tab || ENV.family;
    var old = document.getElementById('rtc-pwa-sheet'); if (old) old.remove();
    sheetPrevFocus = document.activeElement;
    hideBanner();
    var el = document.createElement('div'); el.id = 'rtc-pwa-sheet'; el.className = 'rtc-sheet';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'rtc-sheet-title');
    el.innerHTML = '<div class="rtc-sheet-back" onclick="RTC_PWA.close()"></div><div class="rtc-sheet-panel" id="rtc-sheet-panel">' + sheetHtml(currentTab) + '</div>';
    document.body.appendChild(el);
    document.documentElement.classList.add('rtc-sheet-open');
    document.addEventListener('keydown', trapKeys, true);
    requestAnimationFrame(function () { el.classList.add('in'); var p = el.querySelector('[data-primary]'); if (p) { try { p.focus({ preventScroll: true }); } catch (e) {} } });
  }
  function closeSheet() {
    var el = document.getElementById('rtc-pwa-sheet'); if (!el) return;
    document.removeEventListener('keydown', trapKeys, true);
    document.documentElement.classList.remove('rtc-sheet-open');
    el.classList.remove('in'); el.classList.add('out');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 180);
    try { if (sheetPrevFocus && sheetPrevFocus.isConnected && sheetPrevFocus.focus) sheetPrevFocus.focus({ preventScroll: true }); } catch (e) {}
    sheetPrevFocus = null;
  }
  function tabSwitch(f) {
    currentTab = f;
    var panel = document.getElementById('rtc-pwa-panel'); if (!panel) return;
    panel.innerHTML = panelHtml(f);
    var tabs = document.querySelectorAll('#rtc-pwa-sheet .rtc-pwa-tab');
    for (var i = 0; i < tabs.length; i++) { var on = tabs[i].onclick && tabs[i].getAttribute('onclick').indexOf("'" + f + "'") > -1; tabs[i].classList.toggle('on', on); tabs[i].setAttribute('aria-selected', on); }
  }

  /* ---------- Pasang ---------- */
  function nativeInstall() {
    if (!deferred) { openSheet(); return; }
    var p = deferred; deferred = null;
    try {
      p.prompt();
      p.userChoice.then(function (r) {
        if (r && r.outcome === 'accepted') { ls('s', KEY_INSTALLED, '1'); hideBanner(); } else bumpDismiss();
        closeSheet();
      }).catch(function () {});
    } catch (e) { openSheet(); }
  }
  function install() { openSheet(); }                 // ikon/tombol menu: SELALU tampilkan pop-up langkah
  function installNow() { if (deferred) nativeInstall(); else openSheet(); }   // tombol "Pasang" di banner

  /* ---------- Banner ajakan & pembaruan ---------- */
  function dismissState() { try { return JSON.parse(ls('g', KEY_DISMISS) || '{}') || {}; } catch (e) { return {}; } }
  function bumpDismiss() { var s = dismissState(); ls('s', KEY_DISMISS, JSON.stringify({ t: Date.now(), n: (s.n || 0) + 1 })); }
  function shouldPromote() {
    if (isInstalled()) return false;
    if (ENV.inApp) return false;
    var s = dismissState();
    if ((s.n || 0) >= DISMISS_MAX) return false;
    if (s.t && Date.now() - s.t < DISMISS_DAYS * 86400000) return false;
    if (ENV.family === 'desktop' && !deferred) return false;           // Firefox/Safari desktop: cukup lewat menu
    if (ENV.family === 'android' && !deferred) return false;           // tunggu event bawaan
    return true;
  }
  function bannerEl() {
    var el = document.getElementById('rtc-pwa-banner');
    if (!el) { el = document.createElement('div'); el.id = 'rtc-pwa-banner'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Pasang aplikasi'); document.body.appendChild(el); }
    return el;
  }
  function placeBanner(el) {
    var nav = document.querySelector('.rtc-bnav');
    // offsetParent selalu null untuk elemen position:fixed, jadi ukur lewat style & ukuran
    var vis = false;
    if (nav) { var r = nav.getBoundingClientRect(); vis = window.getComputedStyle(nav).display !== 'none' && r.height > 0; }
    el.classList.toggle('above-nav', vis);
  }
  function hideBanner() { var el = document.getElementById('rtc-pwa-banner'); if (el) el.classList.remove('show'); }
  function showPromo() {
    if (!document.body || !shouldPromote()) return;
    var el = bannerEl();
    if (el.dataset.mode === 'update' && el.classList.contains('show')) return; // pembaruan lebih penting
    el.dataset.mode = 'promo';
    var text = ENV.family === 'ios'
      ? 'Pasang RTC CARE di Layar Utama: ketuk <b>Bagikan</b> lalu <b>Tambah ke Layar Utama</b>.'
      : 'Pasang <b>RTC CARE</b> agar bisa dibuka langsung dari ' + (ENV.family === 'desktop' ? 'desktop / taskbar' : 'layar utama') + '.';
    el.innerHTML = '<img src="icons/logo-192.png" alt="" width="40" height="40"><div class="rtc-pwa-bt">' + text + '</div>' +
      '<div class="rtc-pwa-ba"><button type="button" class="rtc-pwa-b1" onclick="RTC_PWA.installNow()">' + (ENV.family === 'ios' ? 'Lihat caranya' : 'Pasang') + '</button>' +
      '<button type="button" class="rtc-pwa-b2" onclick="RTC_PWA._later()">Nanti</button></div>';
    placeBanner(el); el.classList.add('show');
  }
  function later() { bumpDismiss(); hideBanner(); }

  function showUpdate(reg) {
    var el = bannerEl(); el.dataset.mode = 'update';
    el.innerHTML = '<div class="rtc-pwa-bt"><b>Versi baru siap.</b> Muat ulang untuk memakai pembaruan.</div>' +
      '<div class="rtc-pwa-ba"><button type="button" class="rtc-pwa-b1" id="rtc-pwa-reload">Muat ulang</button><button type="button" class="rtc-pwa-b2" onclick="RTC_PWA._hide()">Nanti</button></div>';
    placeBanner(el); el.classList.add('show');
    document.getElementById('rtc-pwa-reload').onclick = function () {
      userWantsReload = true;
      if (reg && reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' }); else location.reload();
    };
  }

  /* ---------- Event bawaan browser ---------- */
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferred = e;
    setTimeout(showPromo, 2500);
    var pn = document.getElementById('rtc-sheet-panel'); if (pn) pn.innerHTML = sheetHtml(currentTab || ENV.family);
  });
  window.addEventListener('appinstalled', function () {
    deferred = null; ls('s', KEY_INSTALLED, '1'); hideBanner(); document.documentElement.classList.add('rtc-installed'); closeSheet();
    toast('RTC CARE berhasil dipasang. Buka dari ikon di perangkat Anda.', 'success');
  });
  window.addEventListener('resize', function () { var el = document.getElementById('rtc-pwa-banner'); if (el && el.classList.contains('show')) placeBanner(el); });

  /* ---------- Service worker ---------- */
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    var host = location.hostname;
    if (location.protocol !== 'https:' && host !== 'localhost' && host !== '127.0.0.1') return;
    navigator.serviceWorker.register('./sw.js').then(function (reg) {
      swReg = reg;
      if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg);
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing; if (!nw) return;
        nw.addEventListener('statechange', function () { if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdate(reg); });
      });
      var hiddenAt = 0;
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
        try { reg.update().catch(function () {}); } catch (e) {}
        // V80.1: perangkat tidak boleh tertinggal versi. Bila pembaruan sudah siap dan aplikasi baru kembali dari latar belakang
        // (>45 dtk) saat tidak ada isian/dialog terbuka, pembaruan diterapkan otomatis.
        setTimeout(function () {
          var busy = (typeof window.rtcUiBusy_ === 'function') ? window.rtcUiBusy_() : false;
          if (reg.waiting && navigator.serviceWorker.controller && hiddenAt && Date.now() - hiddenAt > 45000 && !busy) {
            userWantsReload = true; reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
        }, 4000);
      });
    }).catch(function () {});
    var reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!userWantsReload || reloaded) return;
      reloaded = true; location.reload();
    });
  }
  window.addEventListener('load', function () {
    registerSW();
    setTimeout(showPromo, 3500);
  });

  /* ---------- HTML pintasan untuk menu aplikasi ---------- */
  var INSTALL_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8"/><path d="M10 19v-3.96 3.15"/><path d="M7 19h5"/><rect width="6" height="10" x="16" y="12" rx="2"/></svg>';
  /* Ikon bulat "Pasang Aplikasi" (monitor + ponsel). where: 'hdr' (header aplikasi) | 'login' (melayang di pojok kanan atas) */
  function installBtnHtml(where) {
    if (isInstalled()) return '';
    return '<button type="button" class="rtc-install-btn' + (where === 'login' ? ' rtc-install-fixed' : '') + '" onclick="RTC_PWA.install()" aria-label="Pasang aplikasi di perangkat ini" title="Pasang aplikasi">' + INSTALL_SVG + '</button>';
  }
  function accountItemHtml() {
    if (isInstalled()) return '';
    return '<button onclick="closeModal(); RTC_PWA.install()" class="rtc-acct-item"><i data-lucide="monitor-smartphone" class="w-5 h-5"></i><span>Pasang Aplikasi</span></button>';
  }
  function sideLinkHtml() {
    if (isInstalled()) return '';
    return '<button onclick="RTC_PWA.install()" class="rtc-side-link"><i data-lucide="monitor-smartphone" class="w-4 h-4"></i><span>Pasang Aplikasi</span></button>';
  }
  function loginLinkHtml() { return installBtnHtml('login'); }

  window.RTC_PWA = {
    env: ENV, isInstalled: isInstalled, canInstall: canInstall, install: install, installNow: installNow, openGuide: openSheet, close: closeSheet, installBtnHtml: installBtnHtml,
    copyLink: copyLink, accountItemHtml: accountItemHtml, sideLinkHtml: sideLinkHtml, loginLinkHtml: loginLinkHtml,
    _tab: tabSwitch, _later: later, _hide: hideBanner, _native: nativeInstall
  };
})();
