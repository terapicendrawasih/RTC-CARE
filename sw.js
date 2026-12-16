/* ============================================================================
 * RTC CARE — Service Worker (V77.5)
 * Tujuan: syarat PWA + buka cepat + cangkang aplikasi tetap terbuka saat offline.
 * DATA KLINIS TIDAK PERNAH DISIMPAN DI SINI: permintaan ke Google Apps Script
 * (script.google.com) dan semua permintaan non-GET dilewatkan langsung ke jaringan.
 * Naikkan VERSION setiap rilis agar cache lama dibuang.
 * ============================================================================ */
const VERSION = 'V77.5';
const CACHE = 'rtc-care-' + VERSION;
const FONT_CACHE = 'rtc-care-fonts';
const CORE = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css?v=' + VERSION,
  './css/theme76.css?v=' + VERSION,
  './css/pwa.css?v=' + VERSION,
  './css/ui77.css?v=' + VERSION,
  './css/avatar.css?v=' + VERSION,
  './js/config.js?v=' + VERSION,
  './js/icons.js?v=' + VERSION,
  './js/pwa.js?v=' + VERSION,
  './js/avatar.js?v=' + VERSION,
  './js/app.js?v=' + VERSION,
  './icons/logo-192.png',
  './icons/logo-mark-160.png',
  './icons/logo-mark-320.png',
  './icons/logo-512.png',
  './icons/logo-apple-180.png'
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

function networkFirstNav(request) {
  return new Promise(function (resolve) {
    var done = false;
    var timer = setTimeout(function () {
      // jaringan lambat >4 dtk: pakai cangkang tersimpan bila ada
      caches.match('./index.html').then(function (hit) { if (hit && !done) { done = true; resolve(hit); } });
    }, 4000);
    fetch(request).then(function (res) {
      clearTimeout(timer);
      if (done) return;
      done = true;
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put('./index.html', copy); }); }
      resolve(res);
    }).catch(function () {
      clearTimeout(timer);
      if (done) return;
      done = true;
      caches.match('./index.html').then(function (hit) {
        resolve(hit || new Response('<h1>Tidak ada koneksi</h1><p>Sambungkan internet lalu muat ulang.</p>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
      });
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

  // 4) Navigasi halaman: jaringan dulu, cadangan cangkang tersimpan
  if (req.mode === 'navigate') {
    event.respondWith(networkFirstNav(req));
    return;
  }

  // 5) Berkas statis bernomor versi (?v=) / ikon / manifest: cache dulu, segarkan di belakang
  event.respondWith(staleWhileRevalidate(req, CACHE));
});
