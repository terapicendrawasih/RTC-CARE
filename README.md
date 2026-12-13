# RTC CARE — Frontend (GitHub Pages)

Frontend statis aplikasi manajemen klinik terapi RTC CARE V74. Seluruh data & logika bisnis ada di backend
Google Apps Script (REST API JSON); repository ini **hanya** berisi tampilan.

```
index.html          ← halaman utama (GitHub Pages hanya membaca index.html di root)
css/style.css       ← gaya + CSS Tailwind statis
js/config.js        ← SATU-SATUNYA berkas yang perlu diedit: isi GAS_URL
js/icons.js         ← ikon inline
js/app.js           ← seluruh logika aplikasi (fetch ke GAS)
PANDUAN-INSTALASI.md
```

**Sebelum deploy:** buka `js/config.js`, ganti `ISI_URL_EXEC_DI_SINI` dengan URL Web App (berakhiran `/exec`).
Panduan langkah demi langkah: lihat `PANDUAN-INSTALASI.md`.

Repository ini tidak memuat kredensial, ID spreadsheet, atau data pasien.
