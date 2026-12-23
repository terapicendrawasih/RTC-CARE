/* ============================================================================
 * RTC CARE — Service Worker (V84)
 * Tujuan: syarat PWA + buka cepat + cangkang aplikasi tetap terbuka saat offline.
 * DATA KLINIS TIDAK PERNAH DISIMPAN DI SINI: permintaan ke Google Apps Script
 * (script.google.com) dan semua permintaan non-GET dilewatkan langsung ke jaringan.
 * Naikkan VERSION setiap rilis agar cache lama dibuang.
 * ============================================================================ */
const VERSION = 'V84';
// BUILD = token cache berkas; berbeda dari V83 agar perangkat yang sudah memasang V83 mengambil berkas V84
const BUILD = 'V84';
const CACHE = 'rtc-care-' + BUILD;
const FONT_CACHE = 'rtc-care-fonts';
const CORE = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css?v=' + BUILD,
  './css/theme76.css?v=' + BUILD,
  './css/pwa.css?v=' + BUILD,
  './css/ui77.css?v=' + BUILD,
  './css/avatar.css?v=' + BUILD,
  './css/combobox.css?v=' + BUILD,
  './css/ui78.css?v=' + BUILD,
  './css/ui79.css?v=' + BUILD,
  './js/config.js?v=' + BUILD,
  './js/icons.js?v=' + BUILD,
  './js/pwa.js?v=' + BUILD,
  './js/combobox.js?v=' + BUILD,
  './js/avatar.js?v=' + BUILD,
  './js/app.js?v=' + BUILD,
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
