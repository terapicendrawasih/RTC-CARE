# Frontend RTC CARE V77 — cara memasang
1. Salin **isi** folder ini (`index.html`, `manifest.json`, `sw.js`, folder `icons`, `css` (termasuk `ui77.css`), `js`, `.nojekyll`) ke folder lokal repo `RTC-CARE`, timpa berkas lama.
   Berkas `css/theme.css` (V75) tidak dipakai lagi; boleh dihapus.
2. `js/config.js` sudah berisi URL `/exec` Anda. Tidak perlu diubah.
3. Di PowerShell pada folder itu: `git add .` -> `git commit -m "V77 PWA"` -> `git push`.
4. Tunggu 1-2 menit, buka situs, tekan Ctrl+Shift+R (HP: tutup tab lalu buka lagi).
5. Uji pasang: lihat `PANDUAN_PWA_V77.md`.
Backend (Kode.gs V76) TIDAK berubah dan tidak perlu di-deploy ulang.

Catatan revisi: berkas yang berubah memakai nomor cache `?v=V77.2` sehingga HP/komputer yang sudah memasang V77 otomatis mengambil versi baru (muncul banner "Versi baru siap" -> Muat ulang).

V77.4: foto profil membutuhkan `Kode.gs` V77 (paste ke Apps Script lalu Deploy versi baru). Lihat PANDUAN_PWA_V77.md bagian K.
