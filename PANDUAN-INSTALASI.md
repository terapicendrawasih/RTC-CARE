# PANDUAN INSTALASI — RTC CARE V74
**Backend: Google Apps Script (REST API) • Frontend: GitHub Pages**

---

## 0. Gambaran singkat

```
Browser (HP/laptop)
   │  buka https://USERNAME.github.io/NAMA-REPO/     ← frontend statis (GitHub Pages)
   │  fetch() POST JSON
   ▼
Google Apps Script  (/exec)                           ← backend, logika bisnis, token sesi
   ▼
Google Sheets + Drive                                 ← data lama Anda, TIDAK dipindah
```

**Tidak berubah:** spreadsheet & folder Drive yang sama, akun & kata sandi, hak akses peran, semua fitur V73.
**Tidak perlu:** `MigrateV74`, `setupAppEnvironment()` (itu untuk proyek baru; menjalankannya di sini akan membuat database kosong baru).
**Berubah:** halaman tidak lagi disajikan oleh Apps Script; backend hanya menjawab JSON.

> **Urutan kerja:** A (backend) → B (isi URL) → C (GitHub) → D (uji) → E (matikan V73 lama).
> V73 lama tetap hidup sampai Anda matikan sendiri di langkah E, jadi tidak ada waktu henti.

---

## BAGIAN A — Backend (Google Apps Script)

1. Buka proyek Apps Script RTC CARE Anda yang sekarang (https://script.google.com).
2. Buka berkas **Kode.gs** → tekan `Ctrl+A` → hapus → tempel seluruh isi **Kode.gs V74** → **Simpan** (ikon disket).
   - Berkas `Index.html` di proyek **jangan dihapus dulu** (V73 lama masih memakainya).
3. **Deploy → New deployment (Deployment baru)** → klik ikon roda gigi ⚙ → pilih **Web app**:
   - **Execute as (Jalankan sebagai):** `Me` (akun Anda)
   - **Who has access (Yang memiliki akses):** **`Anyone`** ← wajib. Bukan "Anyone with Google account".
4. Klik **Deploy** → izinkan akses bila diminta → **salin URL Web App** (berakhiran `/exec`).
5. **Uji backend:** tempel URL itu di tab browser baru. Harus muncul teks JSON seperti:
   ```json
   {"success":true,"app":"RTC CARE","version":"V74","mode":"REST API", ...}
   ```
   - Muncul halaman login Google → akses belum `Anyone` (ulangi langkah 3).
   - Muncul halaman putih/galat → salin ulang Kode.gs utuh, simpan, deploy ulang.

Mengapa **New deployment** dan bukan mengedit yang lama: setiap deployment terkunci pada satu versi kode.
Deployment V73 lama tetap menjalankan V73 (halaman lama tetap jalan) dan V74 mendapat URL baru.

---

## BAGIAN B — Isi alamat backend di frontend

1. Ekstrak `rtc-care-frontend.zip` (mis. ke `Documents`). Hasilnya folder **`rtc-care-frontend`**.
2. Buka `rtc-care-frontend\js\config.js` dengan Notepad.
3. Ganti `ISI_URL_EXEC_DI_SINI` dengan URL `/exec` dari langkah A4 (tetap di dalam tanda kutip):
   ```js
   GAS_URL: 'https://script.google.com/macros/s/AKfy.../exec',
   ```
4. Simpan.

---

## BAGIAN C — Deploy ke GitHub Pages (lewat terminal)

> ⚠️ **Folder kerja Anda adalah `rtc-care-frontend`** — folder yang **langsung berisi** `index.html`,
> `css\`, dan `js\`. Perintah `git init` dijalankan **di folder ini**, bukan satu level di atasnya.
> Jangan gunakan "Add file → Upload files" di web GitHub: struktur folder rusak dan CSS/JS jadi 404.

**C1. Pasang Git** — Windows: https://git-scm.com/download/win (pengaturan default). Lalu buka PowerShell dan cek:
```powershell
git --version
```

**C2. Akun GitHub** — daftar di https://github.com. Username Anda menjadi bagian alamat situs (`USERNAME.github.io`).

**C3. Identitas Git (sekali saja):**
```powershell
git config --global user.name "Nama Anda"
git config --global user.email "email-akun-github@contoh.com"
```

**C4. Buat repository** — github.com → tombol **+** → **New repository** → nama mis. `rtc-care` →
**Public** → **jangan** centang README/.gitignore/license → **Create repository**.
> Public wajib untuk GitHub Pages gratis. Aman: repository hanya berisi tampilan, tanpa data/kredensial.

**C5. Masuk ke folder kerja & verifikasi** (di File Explorer buka folder `rtc-care-frontend`, klik address bar, ketik `powershell`, Enter):
```powershell
dir
```
Harus terlihat **`index.html`**, folder **`css`** dan **`js`** (dan `README.md`, `PANDUAN-INSTALASI.md`).
Jika yang terlihat folder lain (mis. `rtc-care-frontend` lagi), Anda satu level terlalu tinggi → `cd rtc-care-frontend`. **Jangan lanjut sebelum `index.html` terlihat.**

**C6. Push pertama** (satu per satu):
```powershell
git init
git add .
git commit -m "Upload pertama"
git branch -M main
git remote add origin https://github.com/USERNAME/NAMA-REPO.git
git push -u origin main
```
- `git add .` — ada **titik** di akhir.
- Saat diminta **Password**, tempel **Personal Access Token** (bukan sandi akun). Layar terlihat kosong saat paste — itu normal; tekan Enter.
- Buat token: https://github.com/settings/tokens → *Generate new token (classic)* → centang **repo** → Generate → salin `ghp_...` (hanya tampil sekali).
- Berhasil jika muncul `[new branch] main -> main`.

**C7. Aktifkan Pages** — repo di github.com → **Settings → Pages** → Source: **Deploy from a branch** →
Branch: **main** / **(root)** → **Save**. Tunggu 1–2 menit. Alamat situs: `https://USERNAME.github.io/NAMA-REPO/`.
Pastikan **Enforce HTTPS** tercentang.

---

## BAGIAN D — Uji

1. Buka alamat situs → layar login RTC CARE tampil dengan gaya lengkap.
2. Login Owner → Dashboard muncul → buka **Pasien**.
3. Buka DevTools (F12) → tab **Network**: permintaan ke `script.google.com/macros/.../exec` berstatus 200, tanpa error CORS.
4. Uji di HP Android & iPhone: login, daftar pasien, unggah foto rekam lama (≤5 MB), ekspor PDF.
5. Matikan data seluler → spanduk "offline" harus tampil.

---

## BAGIAN E — Setelah V74 terbukti normal: matikan deployment V73 lama (penting untuk keamanan)

V74 hanya membuka fungsi backend yang memang dipakai aplikasi. Deployment V73 lama masih menjalankan kode lama
yang tidak memiliki pembatasan itu. Karena itu, setelah V74 terverifikasi di HP & laptop:

1. **Deploy → Manage deployments** → pilih deployment V73 lama → **Archive (Arsipkan)**.
2. Boleh hapus berkas `Index.html` dari proyek Apps Script (tidak dipakai lagi).
3. Buka sheet `audit_logs` dan periksa aktivitas yang mencurigakan (terutama pengaturan ulang sandi Owner yang bukan dari Anda).
   Bila ada, segera ganti sandi Owner.

> Repository GitHub ini **publik**: jangan menulis catatan keamanan, sandi, atau URL internal di berkas mana pun di dalamnya.

---

## BAGIAN F — Update berikutnya

**Frontend** (setelah mengubah berkas) — dari folder `rtc-care-frontend`:
```powershell
git add .
git commit -m "Deskripsi perubahan"
git push
```
Tunggu 1–2 menit; jika masih tampil versi lama tekan **Ctrl+Shift+R** (cache browser).

**Backend** — tempel Kode.gs baru → **Deploy → Manage deployments → ✏ (edit) → Version: New version → Deploy**.
URL `/exec` **tetap sama**, `config.js` tidak perlu diubah.

---

## Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| Notifikasi "GAS_URL belum diisi" | `config.js` belum diedit | Isi `GAS_URL`, simpan, `git add . ; git commit ; git push` |
| "Respons server tidak valid … Anyone" | Akses deployment bukan `Anyone`, atau URL salah | Edit deployment → akses **Anyone**; pastikan URL berakhiran `/exec` |
| "Failed to fetch" / error CORS di Console | URL salah, deployment belum ada, atau jaringan | Buka URL `/exec` langsung di browser — harus tampil JSON |
| Setelah ubah Kode.gs, tidak ada efek | Lupa membuat *New version* | Manage deployments → ✏ → Version: New version |
| Halaman 404 di GitHub Pages | `index.html` tidak di root repo / `git init` salah folder | Buka repo di github.com: `index.html` harus terlihat di root. Jika terlihat folder `rtc-care-frontend`, push ulang dari dalam folder itu dengan `git push -u origin main --force` |
| Tampil polos tanpa gaya (CSS 404) | Folder `css`/`js` tidak ikut / file rata di root | Pastikan `css/style.css` & `js/*.js` ada di repo; ulangi dari C5 |
| `Password authentication is not supported` | GitHub menolak sandi akun | Pakai Personal Access Token (C6) |
| `remote origin already exists` | Sudah pernah `remote add` | Lewati, lanjut `git push -u origin main` |
| `LF will be replaced by CRLF` | Peringatan format baris | Abaikan |
| Situs menampilkan versi lama | Cache | `Ctrl+Shift+R` atau jendela Incognito |
| Login lalu "Sesi tidak valid" berulang | Penyimpanan browser diblokir / mode privat | Gunakan jendela biasa; cek pengaturan cookie/situs |

## Glosarium
- **Repository** — folder proyek di GitHub. **Commit** — simpan perubahan bercatatan. **Push** — kirim ke GitHub.
- **Branch `main`** — cabang utama. **Personal Access Token** — "sandi khusus" GitHub untuk terminal.
- **Deployment (Apps Script)** — instance Web App terkunci pada satu versi kode, dengan URL `/exec` sendiri.
