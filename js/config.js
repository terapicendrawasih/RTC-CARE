/* ============================================================================
 * RTC CARE — KONFIGURASI FRONTEND
 * Satu-satunya berkas yang HARUS Anda edit sebelum deploy:
 *   GAS_URL = URL Web App Google Apps Script (berakhiran /exec)
 * ============================================================================ */
window.RTC_CONFIG = {
  GAS_URL: 'https://script.google.com/macros/s/AKfycbxpZj8N103iLAenGE7c7PWMCIx1wTxlnepIsMchX-JyDfyHfD9qOYNBuAJtGVAu8VDolw/exec',
  appName: 'RTC CARE',
  appVersion: 'V 1.0.1',
  CANONICAL_ORIGIN: 'https://rtc-care.pages.dev', // V77.6: alamat resmi (Cloudflare Pages). Alamat lama *.workers.dev dialihkan ke sini (lihat index.html)
  AUTO_BATCH: true, // V76: set false untuk mematikan penggabungan panggilan baca (rollback darurat)
  // V77: logo disimpan di repo (tidak lagi bergantung pada Google Drive): tampil instan, tetap muncul saat offline, tidak terkena batas kuota Drive.
  logoUrl: 'icons/logo-mark-160.png',        // header & sidebar
  logoLoginUrl: 'icons/logo-mark-320.png'   // halaman login
};
