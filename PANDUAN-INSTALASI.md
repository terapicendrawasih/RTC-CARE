# PANDUAN UPGRADE — RTC CARE V75 (dari V74)
**Backend: Google Apps Script (REST API) • Frontend: GitHub Pages `terapicendrawasih/RTC-CARE`**

Tidak ada perubahan skema/data. Spreadsheet, folder Drive, akun, dan URL `/exec` Anda **tetap sama**.
V75 dan V74 saling kompatibel: urutan langkah A/B boleh terbalik tanpa merusak aplikasi (diuji).

## A. Backend (± 5 menit)
1. Buka proyek Apps Script RTC CARE → `Kode.gs` → `Ctrl+A` → hapus → tempel isi **Kode.gs V75** → Simpan.
2. Pilih fungsi **`PindaiDatabaseV75`** → ▶ Run → izinkan bila diminta → lihat *Execution log*:
   harus tertulis `HASIL: semua tabel inti ada`. Jika `HILANG`, **berhenti** dan kirim tangkapan layar.
3. Jalankan **`AmankanKonfigurasiV75`** (sekali; aman diulang). Ia menyalin ID spreadsheet ke *Script Properties*.
4. Jalankan **`CekKeamananV75`** → tidak boleh ada baris `BAHAYA`.
5. **Deploy → Manage deployments → ✏ (edit) → Version: New version → Deploy.** URL `/exec` tidak berubah.
6. Uji: buka URL `/exec` di browser → JSON berisi `"version":"V75"`.

> Rollback bila perlu: Manage deployments → ✏ → pilih *Version* sebelumnya (V74) → Deploy.

## B. Frontend (± 5 menit) — dari folder lokal repo Anda
1. Ekstrak `rtc-care-frontend-V75.zip`. Salin **isi** folder hasil ekstrak (`index.html`, `css`, `js`, dst.) ke folder lokal repo `RTC-CARE` Anda dan **timpa** berkas lama.
   `js/config.js` sudah berisi URL `/exec` Anda; tidak perlu diedit.
2. Buka PowerShell di folder itu (File Explorer → klik address bar → ketik `powershell` → Enter), cek:
   ```powershell
   dir
   ```
   Harus terlihat **`index.html`**, `css`, `js`. Jika tidak, Anda satu level salah folder.
3. Kirim ke GitHub:
   ```powershell
   git add .
   git commit -m "Upgrade V75: tampilan baru + percepatan"
   git push
   ```
4. Tunggu 1–2 menit, buka situs, tekan **Ctrl+Shift+R** (atau Incognito) agar cache lama tidak tampil.

## C. Uji (wajib sebelum dipakai klinik)
- HP Android & iPhone: login → perhatikan sapaan "Halo, …", navigasi bawah melayang, pindah menu cepat.
- Laptop (≥1024 px): sidebar biru di kiri, judul halaman di atas.
- Buka Beranda → Pasien → kembali ke Beranda: tampil **seketika**.
- Simpan satu perubahan kecil (mis. catatan) → data baru muncul, bukan data lama.
- Konsol browser (F12) → ketik `RTC_PERF` → lihat `avgServerMs` dan `saved`.

## Troubleshooting singkat
| Gejala | Solusi |
|---|---|
| Tampilan masih lama | `Ctrl+Shift+R`; pastikan `css/theme.css` ada di repo |
| Polos tanpa gaya | folder `css/` `js/` harus ada di root repo (jangan upload via web GitHub) |
| "Fungsi tidak dikenal: batch" | tidak berbahaya: backend belum V75, aplikasi otomatis memakai cara lama |
| `PindaiDatabaseV75` menulis HILANG | jangan deploy; periksa ID spreadsheet |
| Error git "rejected" | `git pull --rebase origin main` lalu `git push` |
