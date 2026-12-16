# RTC CARE — Frontend V77 (GitHub Pages, PWA)

Frontend statis. Seluruh data & logika ada di backend Google Apps Script (REST API JSON). Repository ini **hanya** berisi tampilan.
Sejak V77 aplikasi dapat **dipasang** di komputer, tablet, dan HP (Android & iOS).

```
index.html          <- halaman utama (harus di root repo)
manifest.json       <- identitas aplikasi (nama, ikon, mode standalone)   [V77]
sw.js               <- service worker (cangkang offline, pembaruan)       [V77]
icons/              <- ikon logo: 192, 512, maskable, iOS 180, favicon     [V77.3]
css/style.css       <- gaya dasar + utilitas
css/theme76.css     <- tema (palet, sidebar, navigasi bawah, kartu KPI)
css/pwa.css         <- ikon pasang bulat, pop-up langkah pemasangan, banner [V77]
css/avatar.css      <- tampilan foto profil                                   [V77.4]
css/ui77.css        <- ukuran tombol baku (SM/MD/LG), sidebar sembunyi/tampil, respons [V77.2]
js/config.js        <- satu-satunya berkas konfigurasi: GAS_URL
js/icons.js         <- ikon inline
js/avatar.js        <- foto profil: pilih, geser, zoom, simpan                [V77.4]
js/pwa.js           <- ikon pasang, deteksi perangkat, pop-up langkah       [V77]
js/app.js           <- logika aplikasi
PANDUAN-INSTALASI.md
```
Tidak ada kredensial, ID spreadsheet, atau data pasien di repository ini.
Data klinis tidak pernah disimpan di cache service worker.
