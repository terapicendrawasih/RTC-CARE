# Frontend RTC CARE V76 — cara memasang
1. Salin **isi** folder ini (`index.html`, `css`, `js`, `.nojekyll`) ke folder lokal repo `RTC-CARE`, timpa berkas lama.
   Berkas `css/theme.css` (V75) tidak dipakai lagi; boleh dihapus. Gantinya `css/theme76.css`.
2. `js/config.js` sudah berisi URL `/exec` Anda. `AUTO_BATCH: true` = penggabungan panggilan baca aktif (set `false` bila perlu rollback).
3. Di PowerShell pada folder itu: `git add .` → `git commit -m "Upgrade V76"` → `git push`.
4. Tunggu 1–2 menit, buka situs, tekan Ctrl+Shift+R (HP: tutup tab lalu buka lagi).
