/* ============================================================================
 * RTC CARE — Service Worker (V 1.0.1)
 * Tujuan: syarat PWA + buka cepat + cangkang aplikasi tetap terbuka saat offline.
 * DATA KLINIS TIDAK PERNAH DISIMPAN DI SINI: permintaan ke Google Apps Script
 * (script.google.com) dan semua permintaan non-GET dilewatkan langsung ke jaringan.
 * Naikkan VERSION setiap rilis agar cache lama dibuang.
 * ============================================================================ */
const VERSION = 'V 1.0.1';
// BUILD = token cache berkas; berbeda dari versi sebelumnya agar perangkat mengambil berkas baru
const BUILD = '1.0.1-2';
const CACHE = 'rtc-care-' + BUILD;
const FONT_CACHE = 'rtc-care-fonts';
const CORE = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css?v=' + BUILD,
  './css/v98.css?v=' + BUILD,
  './js/v98.js?v=' + BUILD,
  './js/v99.js?v=' + BUILD,
  './css/theme76.css?v=' + BUILD,
  './css/pwa.css?v=' + BUILD,
  './css/ui77.css?v=' + BUILD,
  './css/avatar.css?v=' + BUILD,
  './css/combobox.css?v=' + BUILD,
  './css/ui78.css?v=' + BUILD,
  './css/ui79.css?v=' + BUILD,
  './css/notify.css?v=' + BUILD,
  './js/notify.js?v=' + BUILD,
  './js/config.js?v=' + BUILD,
  './js/icons.js?v=' + BUILD,
  './js/pwa.js?v=' + BUILD,
  './js/combobox.js?v=' + BUILD,
  './js/avatar.js?v=' + BUILD,
  './js/app.js?v=' + BUILD,
  './js/info.js?v=' + BUILD,
  './css/info.css?v=' + BUILD,
  './icons/logo-192.png',
  './icons/logo-mark-160.png',
  './icons/logo-mark-320.png',
  './icons/logo-512.png',
  './icons/logo-apple-180.png',
  './icons/badge-96.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      // Satu berkas gagal tidak boleh menggagalkan seluruh pemasangan
      return Promise.all(CORE.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () {});
      }));
    })
  );
  // Tidak skipWaiting otomatis: versi baru menunggu sampai pengguna menekan "Muat ulang"
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k.indexOf('rtc-care-') === 0 && k !== CACHE && k !== FONT_CACHE) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

/* V78: BUKA INSTAN. Halaman utama disajikan dari cache seketika (tanpa menunggu jaringan), lalu diperbarui di belakang layar
   untuk pembukaan berikutnya. Bila belum ada cache (kunjungan pertama) -> jaringan. Aset ber-?v= tetap konsisten karena
   index.html dan aset versi yang sama disimpan bersama saat pemasangan SW. */
function cacheFirstNav(request, event) {
  return caches.match('./index.html').then(function (hit) {
    var fresh = fetch(request).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put('./index.html', copy); }); }
      return res;
    }).catch(function () { return null; });
    if (hit) { if (event && event.waitUntil) event.waitUntil(fresh); return hit; }
    return fresh.then(function (res) {
      return res || new Response('<h1>Tidak ada koneksi</h1><p>Sambungkan internet lalu muat ulang.</p>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    });
  });
}

function staleWhileRevalidate(request, cacheName) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(request).then(function (hit) {
      var fresh = fetch(request).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone());
        return res;
      }).catch(function () { return hit; });
      return hit || fresh;
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  // 1) Google Apps Script & tautan Drive: selalu langsung ke jaringan (data pasien tidak di-cache)
  if (url.hostname === 'script.google.com' || url.hostname.endsWith('googleusercontent.com') || url.hostname === 'drive.google.com') return;

  // 2) Font Google: cache terpisah
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(staleWhileRevalidate(req, FONT_CACHE));
    return;
  }

  // 3) Selain situs ini: biarkan
  if (url.origin !== self.location.origin) return;

  // 4) Navigasi halaman: cache dulu (instan), segarkan di belakang
  if (req.mode === 'navigate') {
    event.respondWith(cacheFirstNav(req, event));
    return;
  }

  // 5) Berkas statis bernomor versi (?v=) / ikon / manifest: cache dulu, segarkan di belakang
  event.respondWith(staleWhileRevalidate(req, CACHE));
});

/* ================= V88: NOTIFIKASI (Web Push) =================
   Push datang TANPA isi. Isi diambil dari server memakai kunci perangkat.
   Setiap push WAJIB menampilkan notifikasi (iOS mencabut langganan bila tidak). */
function pushConfig() {
  return caches.open('rtc-push').then(function (c) { return c.match('./push-config'); })
    .then(function (r) { return r ? r.json() : null; });
}
function pushFetch(conf) {
  var ctl = new AbortController();
  var timer = setTimeout(function () { ctl.abort(); }, 20000);
  return fetch(conf.gas, {
    method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', signal: ctl.signal,
    body: JSON.stringify({ fn: 'pushPull', payload: { device_id: conf.id, device_key: conf.key } })
  }).then(function (r) { return r.json(); }).then(function (j) {
    clearTimeout(timer);
    return (j && j.ok && j.result && j.result.data && j.result.data.items) || [];
  });
}
function pushShow(title, body, tag, tab) {
  return self.registration.showNotification(title, {
    body: body, tag: tag, icon: './icons/logo-192.png', badge: './icons/badge-96.png', data: { tab: tab || 'dashboard' }
  });
}
/* V88: angka pada ikon aplikasi (iOS 16.4+, Windows/macOS). Android menampilkan titik bawaan sendiri. */
function pushBadge(add) {
  if (!self.navigator || !self.navigator.setAppBadge) return Promise.resolve();
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    if (list.some(function (w) { return w.visibilityState === 'visible'; })) return;   // aplikasi sedang dilihat
    return caches.open('rtc-push').then(function (c) {
    return c.match('./badge').then(function (r) { return r ? r.text() : '0'; }).then(function (old) {
      var n = (Number(old) || 0) + add;
      return c.put('./badge', new Response(String(n))).then(function () { return self.navigator.setAppBadge(n); });
    });
    });
  }).catch(function () {});
}
self.addEventListener('push', function (event) {
  var generic = function () { return pushShow('RTC CARE', 'Ada pembaruan. Ketuk untuk membuka.', 'rtc-umum', 'dashboard'); };
  event.waitUntil(
    pushConfig().then(function (conf) { return conf ? pushFetch(conf) : []; }).then(function (items) {
      if (!items.length) return generic().then(function () { return pushBadge(1); });
      return Promise.all(items.map(function (m) { return pushShow(m.title, m.body, m.id, m.tab); }))
        .then(function () { return pushBadge(items.length); });
    }).catch(generic)
  );
});
/* V98: browser mengganti langganan push -> daftarkan alamat baru tanpa campur tangan pengguna */
self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(pushConfig().then(function (conf) {
    if (!conf) return;
    var old = event.oldSubscription;
    var next = event.newSubscription ? Promise.resolve(event.newSubscription)
      : (old ? self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: old.options.applicationServerKey }) : Promise.resolve(null));
    return next.then(function (sub) {
      return sub && fetch(conf.gas, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow',
        body: JSON.stringify({ fn: 'pushRotate', payload: { device_id: conf.id, device_key: conf.key, endpoint: sub.endpoint } }) });
    });
  }).catch(function () {}));
});
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var tab = (event.notification.data && event.notification.data.tab) || 'dashboard';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      if (list.length) {
        list[0].postMessage({ type: 'RTC_OPEN_TAB', tab: tab });
        return list[0].focus();
      }
      return self.clients.openWindow('./?tab=' + encodeURIComponent(tab));
    })
  );
});
