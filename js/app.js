    /**
     * ========================================================================
     * STATE GLOBAL & KONFIGURASI FRONTEND RTC CARE
     * ========================================================================
     */
    const APP_CONFIG = {
      appName: (window.RTC_CONFIG && window.RTC_CONFIG.appName) || 'RTC CARE',
      appVersion: (window.RTC_CONFIG && window.RTC_CONFIG.appVersion) || '',
      logoUrl: (window.RTC_CONFIG && window.RTC_CONFIG.logoUrl) || '',
      logoLoginUrl: (window.RTC_CONFIG && (window.RTC_CONFIG.logoLoginUrl || window.RTC_CONFIG.logoUrl)) || '',
      gasUrl: (window.RTC_CONFIG && window.RTC_CONFIG.GAS_URL) || '',
      sessionKey: 'rtc_care_session_token'
    };

    /**
     * PENYIMPANAN AMAN (Safari iOS / Android / mode ketat): localStorage -> sessionStorage -> memori.
     * Akses storage bisa melempar SecurityError (cookie diblokir, iframe ter-sandbox, kuota penuh); tidak boleh mematikan aplikasi.
     */
    const Store = (function () {
      const mem = {};
      function works(getter) {
        try { const st = getter(); const k = '__rtc_probe'; st.setItem(k, '1'); st.removeItem(k); return true; } catch (e) { return false; }
      }
      const hasLocal = works(function () { return window.localStorage; });
      const hasSession = works(function () { return window.sessionStorage; });
      return {
        mode: hasLocal ? 'local' : (hasSession ? 'session' : 'memory'),
        get: function (k) {
          try { if (hasLocal) { const v = window.localStorage.getItem(k); if (v !== null) return v; } } catch (e) {}
          try { if (hasSession) { const v = window.sessionStorage.getItem(k); if (v !== null) return v; } } catch (e) {}
          return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
        },
        set: function (k, v) {
          mem[k] = String(v);
          try { if (hasLocal) window.localStorage.setItem(k, String(v)); else if (hasSession) window.sessionStorage.setItem(k, String(v)); } catch (e) {}
        },
        remove: function (k) {
          delete mem[k];
          try { window.localStorage.removeItem(k); } catch (e) {}
          try { window.sessionStorage.removeItem(k); } catch (e) {}
        }
      };
    })();

    const STATE = {
      token: Store.get(APP_CONFIG.sessionKey) || '',
      user: null,
      portalTab: 'employee', // 'employee' | 'wali'
      authMode: 'login',     // 'login' | 'activate' | 'reset'
      activeTab: 'dashboard',
      catalogs: { services: [], rooms: [], packages: [] },
      pagination: {
        patients: { page: 1, limit: 15, search: '', sort: '' },
        appointments: { page: 1, limit: 10, search: '', date: '', status: '' },
        packages: { page: 1, limit: 10, search: '' },
        charges: { page: 1, limit: 5, search: '', type: '', status: '' },
        pkgSummary: { page: 1, limit: 12, search: '' },
        apptSummary: { page: 1, limit: 12, search: '' },
        apptHistory: { page: 1, limit: 8 },
        employees: { page: 1, limit: 20, search: '' },
        publications: { page: 1, limit: 10 },
        pubSummary: { page: 1, limit: 15, search: '' },
        audit: { page: 1, limit: 15, search: '' }
      },
      selectedEnrollmentId: '',
      latestPatients: [],
      patientDetail: null,
      pubPatient: null
    };

    /**
     * ========================================================================
     * WRAPPER PANGGILAN SERVER (V74: fetch ke GAS REST API) & UTILITAS UI (v37: batas waktu, retry baca, sesi kedaluwarsa, indikator sibuk)
     * ========================================================================
     */
    const READ_FN = /^(get[A-Z]|batch$)/;
    const SESSION_ERR = /(sesi tidak valid|sesi telah diakhiri|sesi tidak ditemukan|masa berlaku sesi|akun pengguna tidak aktif)/i;
    const TRANSIENT_ERR = /(too many|service invoked|rate limit|temporar|network|koneksi|failed to fetch|timed? ?out|waktu habis|tidak merespons|internal error|server error|try again|sedang sibuk)/i;
    const NET = { inflight: 0, writes: 0, showTimer: null };

    function netBusy(delta, isWrite) {
      NET.inflight += delta;
      if (isWrite) NET.writes += delta;
      document.body.classList.toggle('rtc-writing', NET.writes > 0);
      const bar = document.getElementById('rtc-progress');
      if (!bar) return;
      if (NET.inflight > 0) {
        if (!NET.showTimer) NET.showTimer = setTimeout(function () { bar.classList.add('on'); }, 250);
      } else {
        clearTimeout(NET.showTimer); NET.showTimer = null; bar.classList.remove('on');
      }
    }

    /* V75: telemetri ringan (lihat window.RTC_PERF di konsol) + deduplikasi permintaan BACA kembar yang sedang berjalan
       (prefetch & klik pengguna untuk data yang sama menumpang satu panggilan, bukan dua eksekusi server). */
    const PERF_LOG = window.RTC_PERF = { calls: 0, slow: 0, lastMs: 0, avgServerMs: 0, saved: 0, batches: 0, batchedCalls: 0, warmHits: 0 };
    const INFLIGHT = new Map();
    function cloneRes_(r) { try { return (r && typeof r === 'object') ? JSON.parse(JSON.stringify(r)) : r; } catch (e) { return r; } }

    /* V76 (gas-scale-turbo 4.2): BATCHER OTOMATIS. Beberapa panggilan BACA yang dibuat pada tick yang sama (Promise.all di Paket,
       Fee, Tim, formulir jadwal, login) digabung menjadi SATU permintaan "batch" => satu eksekusi server, bukan N. Panggilan tunggal
       tetap langsung. Fungsi berat (laporan keuangan) tidak digabung agar tidak menahan tampilan utama. Mundur otomatis ke
       panggilan satuan bila backend lama (V74) tidak punya rute batch. Matikan darurat: window.RTC_CONFIG.AUTO_BATCH = false. */
    let BATCH_OK = true;
    const BATCH_MAX = 8;
    const NO_BATCH_FN = { getBootstrapData: 1, getDashboardSummary: 1, getOwnerCashFlow: 1, getOwnerFinancialAndFeeReport: 1, getLegacyFileContent: 1, getClinicalRecordsByEnrollment: 1 }; // jalur kritis/berat tetap paralel agar tampilan pertama tidak tertahan
    const BQ = { items: [], timer: null };
    function autoBatchOn_() { return BATCH_OK && !(window.RTC_CONFIG && window.RTC_CONFIG.AUTO_BATCH === false); }
    function sessionCheck_(res) {
      if (res && res.success === false && STATE.token && SESSION_ERR.test(String(res.message || ''))) handleSessionExpired(res.message);
    }
    function enqueueBatch_(fn, payload, opts) {
      return new Promise(function (resolve, reject) {
        BQ.items.push({ fn: fn, payload: payload, opts: opts, resolve: resolve, reject: reject });
        if (!BQ.timer) BQ.timer = setTimeout(flushBatchQueue_, 6);
      });
    }
    function flushBatchQueue_() {
      BQ.timer = null;
      const all = BQ.items; BQ.items = [];
      const byToken = new Map();
      all.forEach(function (it) { const t = String((it.payload && it.payload.token) || ''); if (!byToken.has(t)) byToken.set(t, []); byToken.get(t).push(it); });
      byToken.forEach(function (list, token) {
        for (let i = 0; i < list.length; i += BATCH_MAX) sendBatchChunk_(list.slice(i, i + BATCH_MAX), token);
      });
    }
    function sendSingles_(list) {
      list.forEach(function (it) { callServerRaw_(it.fn, it.payload, it.opts).then(it.resolve, it.reject); });
    }
    function sendBatchChunk_(list, token) {
      if (list.length === 1) { sendSingles_(list); return; }
      const allQuiet = list.every(function (it) { return !!(it.opts && it.opts.quiet); });
      const maxTimeout = list.reduce(function (m, it) { return Math.max(m, (it.opts && it.opts.timeout) || 0); }, 0) || 60000;
      PERF_LOG.batches++; PERF_LOG.batchedCalls += list.length; PERF_LOG.saved += list.length - 1;
      callServerRaw_('batch', { token: token, calls: list.map(function (it) { return { fn: it.fn, payload: it.payload }; }) },
        { quiet: allQuiet, timeout: maxTimeout, retry: 1 })
        .then(function (arr) {
          if (!Array.isArray(arr) || arr.length !== list.length) { BATCH_OK = false; PERF_LOG.saved -= list.length - 1; sendSingles_(list); return; }
          arr.forEach(function (r, i) {
            const it = list[i];
            if (r && r.ok) { sessionCheck_(r.result); it.resolve(r.result); }
            else it.reject(new Error((r && r.error) || 'Terjadi kesalahan di server.'));
          });
        })
        .catch(function (err) {
          if (/tidak dikenal|batch/i.test(String(err && err.message))) { BATCH_OK = false; PERF_LOG.saved -= list.length - 1; sendSingles_(list); return; }
          list.forEach(function (it) { it.reject(err); });
        });
    }

    /* V76: "warm hit" — daftar yang baru saja di-prefetch (<= 45 dtk) dipakai langsung tanpa panggilan server. Cache dibuang pada
       setiap tulis (rcClear_), jadi data tidak pernah basi setelah perubahan oleh pengguna ini. */
    const WARM_FN = { getPatients: 1, getPublicationSummaryByPatient: 1, getScheduleSummaryByPatient: 1, getPackageSummaryByPatient: 1 };
    const WARM_TTL = 20000;
    function callServer(functionName, payload, opts) {
      opts = opts || {};
      if (!READ_FN.test(functionName) || opts.noDedupe) return callServerRaw_(functionName, payload, opts);
      if (WARM_FN[functionName] && !opts.fresh) {
        const wh = RC.map.get(rcKey_(functionName, payload));
        if (wh && (Date.now() - wh.at) < WARM_TTL) { PERF_LOG.warmHits++; PERF_LOG.saved++; return Promise.resolve(cloneRes_(wh.res)); }
      }
      const key = RC.epoch + '|' + functionName + '|' + JSON.stringify(payload || {});
      const hit = INFLIGHT.get(key);
      if (hit) { PERF_LOG.saved++; return hit.then(cloneRes_); }
      const canBatch = functionName !== 'batch' && !opts.noBatch && !NO_BATCH_FN[functionName] && autoBatchOn_() && payload && payload.token;
      const pr = canBatch ? enqueueBatch_(functionName, payload, opts) : callServerRaw_(functionName, payload, opts);
      INFLIGHT.set(key, pr);
      const done = function () { if (INFLIGHT.get(key) === pr) INFLIGHT.delete(key); };
      pr.then(done, done);
      return pr;
    }
    function callServerRaw_(functionName, payload, opts) {
      opts = opts || {};
      const isRead = READ_FN.test(functionName);
      const timeoutMs = opts.timeout || (isRead ? 60000 : 90000);
      const maxRetry = opts.retry !== undefined ? opts.retry : (isRead ? 2 : 0); // tulis TIDAK diulang (hindari ganda)

      function once() {
        return new Promise(function (resolve, reject) {
          let done = false;
          const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
          const timer = setTimeout(function () {
            if (done) return; done = true;
            if (ctl) { try { ctl.abort(); } catch (e) {} }
            reject(new Error('Server tidak merespons (waktu habis). Periksa koneksi lalu coba lagi.'));
          }, timeoutMs);
          function fail(err) {
            if (done) return; done = true; clearTimeout(timer);
            reject(err instanceof Error ? err : new Error((err && err.message) ? err.message : String(err || 'Gagal menghubungi server.')));
          }
          const url = APP_CONFIG.gasUrl;
          if (!url || /ISI_URL|XXXX/.test(url)) { fail(new Error('GAS_URL belum diisi. Edit js/config.js dan isi dengan URL Web App (/exec).')); return; }
          try {
            fetch(url, {
              method: 'POST',
              // WAJIB text/plain: tipe application/json memicu CORS preflight yang ditolak Apps Script.
              headers: { 'Content-Type': 'text/plain;charset=utf-8' },
              body: JSON.stringify({ fn: functionName, payload: payload || {} }),
              redirect: 'follow',
              cache: 'no-store',
              signal: ctl ? ctl.signal : undefined
            }).then(function (r) { return r.text(); }).then(function (txt) {
              if (done) return;
              let env;
              try { env = JSON.parse(txt); } catch (e) {
                fail(new Error('Respons server tidak valid. Pastikan URL Web App benar dan akses diatur "Siapa saja" (Anyone).')); return;
              }
              if (!env || typeof env !== 'object') { fail(new Error('Respons server tidak dikenali.')); return; }
              if (typeof env.ms === 'number') { PERF_LOG.calls++; PERF_LOG.lastMs = env.ms; PERF_LOG.avgServerMs = Math.round((PERF_LOG.avgServerMs * (PERF_LOG.calls - 1) + env.ms) / PERF_LOG.calls); if (env.ms > 4000) PERF_LOG.slow++; }
              if (env.v) { try { versionCheck_(env.v); } catch (e) {} }
              if (env.ok === false) { fail(new Error(env.error || 'Terjadi kesalahan di server.')); return; }
              done = true; clearTimeout(timer); resolve(env.result);
            }).catch(fail);
          } catch (e) { fail(e); }
        });
      }
      function attempt(n) {
        return once().catch(function (err) {
          if (n < maxRetry && TRANSIENT_ERR.test(String(err && err.message))) {
            return new Promise(function (r) { setTimeout(r, 700 * (n + 1)); }).then(function () { return attempt(n + 1); });
          }
          throw err;
        });
      }

      const quiet = !!opts.quiet; // V73: prefetch latar belakang tidak memunculkan bilah progres
      if (!quiet) netBusy(1, !isRead);
      return attempt(0).then(function (res) {
        if (!quiet) netBusy(-1, !isRead);
        if (!isRead) rcClear_(); // V72: tulis (berhasil atau tidak) -> cache baca dibuang agar tidak basi
        if (res && res.success === false && STATE.token && functionName !== 'loginUser' && functionName !== 'logoutUser' &&
            SESSION_ERR.test(String(res.message || ''))) {
          handleSessionExpired(res.message);
        }
        return res;
      }, function (err) { if (!quiet) netBusy(-1, !isRead); throw err; });
    }

    /**
     * V72: CACHE BACA KLIEN + stale-while-revalidate.
     * Daftar yang pernah dimuat tampil SEKETIKA dari cache (maks. 5 menit), lalu data segar diambil di latar belakang dan
     * hanya digambar ulang bila isinya berubah. Setiap TULIS yang berhasil (callServer non-get*) mengosongkan seluruh cache,
     * jadi data tidak pernah basi setelah perubahan oleh pengguna ini.
     */
    const RC = { map: new Map(), ttl: 120000, max: 60, epoch: 0 };   // V80.1: 2 menit (sebelumnya 5) agar perubahan dari perangkat lain cepat terlihat
    function rcKey_(fn, payload) {
      const q = Object.assign({}, payload || {}); delete q.token;
      return fn + '|' + String(STATE.token || '').slice(-10) + '|' + (STATE.user ? STATE.user.activeRole : '') + '|' + JSON.stringify(q);
    }
    /* V73: epoch naik setiap cache dibuang (ada tulis / sesi berakhir / muat ulang). Respons baca yang DIMULAI sebelum tulis tetapi
       tiba SESUDAH tulis tidak boleh masuk cache (sebelumnya bisa menyimpan data basi sampai 5 menit). */
    function rcClear_() { RC.map.clear(); RC.epoch++; if (typeof SNAP !== 'undefined') SNAP.map.clear(); }
    function rcStore_(key, res, ep) {
      if (ep !== RC.epoch || !res || !res.success) return false;
      RC.map.set(key, { res: res, at: Date.now(), sig: JSON.stringify(res.data) });
      if (RC.map.size > RC.max) RC.map.delete(RC.map.keys().next().value);
      return true;
    }
    async function readSWR(fn, payload, paint) {
      const key = rcKey_(fn, payload);
      const hit = RC.map.get(key);
      const fresh = hit && (Date.now() - hit.at) < RC.ttl;
      if (fresh) { try { paint(hit.res, true); } catch (e) { console.error(e); } }
      let res;
      const ep = RC.epoch;
      try {
        res = await callServer(fn, payload);
      } catch (err) {
        if (fresh) return hit.res; // cache sudah tampil; galat jaringan tidak merusak tampilan
        throw err;
      }
      if (res && res.success) {
        const sig = JSON.stringify(res.data);
        if (!fresh || hit.sig !== sig) {
          rcStore_(key, res, ep);
          paint(res, false);
        } else if (ep === RC.epoch) {
          hit.at = Date.now();
        }
      } else if (!fresh) {
        paint(res, false);
      }
      return res;
    }

    /**
     * V73: PREFETCH IDLE (gas-instant-ux, prinsip 2). Setelah menu pertama tampil, daftar menu lain yang paling sering dibuka
     * (Pasien; Supervisi untuk Owner/Terapis) dimuat berurutan di latar belakang ke cache baca, sehingga berpindah menu terasa
     * seketika. Dilewati bila Hemat Data aktif / jaringan 2G / tab tersembunyi, dan tidak pernah mengganggu panggilan pengguna.
     */
    /**
     * V75: CACHE TAMPILAN (snapshot). Menu yang pernah dibuka ditampilkan SEKETIKA (hanya-baca, tanpa skeleton) selagi data
     * segar diambil; begitu data tiba tampilan diganti dengan yang hidup. Seluruh snapshot dibuang pada setiap tulis, muat ulang,
     * ganti peran, dan logout (via rcClear_), sehingga tidak pernah menampilkan data basi setelah perubahan oleh pengguna ini.
     * Disimpan di MEMORI saja (bukan localStorage): data pasien tidak tertinggal di perangkat.
     */
    const SNAP = { map: new Map(), ttl: 120000, max: 14 };
    function subKey_(v) { if (!v) return ''; if (typeof v !== 'object') return String(v); return String(v.id || v.patient_id || v.enrollment_id || JSON.stringify(v).slice(0, 60)); }
    function snapKey_() {
      const u = STATE.user; if (!u || !STATE.token) return '';
      return [String(STATE.token).slice(-10), u.activeRole, STATE.activeTab, subKey_(STATE.packagePatient), subKey_(STATE.schedulePatient),
        subKey_(STATE.patientDetail), subKey_(STATE.pubPatient), JSON.stringify(STATE.pagination || {})].join('|');
    }
    function snapSave_(key, html) {
      if (!key || !html || html.length > 600000) return;
      SNAP.map.set(key, { html: html, at: Date.now() });
      if (SNAP.map.size > SNAP.max) SNAP.map.delete(SNAP.map.keys().next().value);
    }
    function snapGet_(key) {
      const h = key && SNAP.map.get(key);
      return (h && (Date.now() - h.at) < SNAP.ttl) ? h.html : null;
    }

    /** V75: prefetch BERKELOMPOK — beberapa daftar dalam SATU permintaan (satu eksekusi server). Mundur otomatis ke panggilan satuan
        bila backend lama (V74) belum punya rute batch. */
    function rcPrefetchBatch_(tasks) {
      const todo = tasks.filter(function (t) { const h = RC.map.get(rcKey_(t[0], t[1])); return !h || (Date.now() - h.at) >= RC.ttl - 30000; });
      if (todo.length === 0) return Promise.resolve(false);
      if (!BATCH_OK || todo.length === 1) return rcPrefetch_(todo[0][0], todo[0][1]);
      const ep = RC.epoch;
      return callServer('batch', { token: STATE.token, calls: todo.map(function (t) { return { fn: t[0], payload: t[1] }; }) }, { quiet: true, retry: 0, timeout: 40000 })
        .then(function (arr) {
          if (!Array.isArray(arr)) { BATCH_OK = false; return false; }
          arr.forEach(function (r, i) { if (r && r.ok) rcStore_(rcKey_(todo[i][0], todo[i][1]), r.result, ep); });
          return true;
        })
        .catch(function (err) {
          if (/tidak dikenal|batch/i.test(String(err && err.message))) BATCH_OK = false;
          return false;
        });
    }
    function rcPrefetch_(fn, payload) {
      const key = rcKey_(fn, payload), hit = RC.map.get(key);
      if (hit && (Date.now() - hit.at) < RC.ttl - 30000) return Promise.resolve(false);
      const ep = RC.epoch;
      return callServer(fn, payload, { quiet: true, retry: 0, timeout: 30000 })
        .then(function (res) { return rcStore_(key, res, ep); })
        .catch(function () { return false; });
    }
    function prefetchTasks_() {
      const u = STATE.user; if (!u) return [];
      const ids = getNavItemsForRole(u.activeRole).map(n => n.id);
      const tasks = [];
      const pp = STATE.pagination.patients;
      if (ids.indexOf('patients') !== -1 && STATE.activeTab !== 'patients') {
        tasks.push(['getPatients', { token: STATE.token, page: pp.page, limit: pp.limit, search: pp.search }]);
      }
      if (ids.indexOf('supervision') !== -1 && STATE.activeTab !== 'supervision' && (u.activeRole === 'owner' || u.activeRole === 'terapis')) {
        const st = STATE.pagination.pubSummary;
        tasks.push(['getPublicationSummaryByPatient', { token: STATE.token, page: st.page, limit: st.limit, search: st.search }]);
      }
      // V76: Jadwal & Paket Terapi (Owner/Admin) ikut diprefetch; urutan kunci payload SAMA dengan yang dipakai tampilannya (kunci cache)
      if (u.activeRole === 'owner' || u.activeRole === 'admin') {
        if (ids.indexOf('schedules') !== -1 && STATE.activeTab !== 'schedules') {
          const sa = STATE.pagination.apptSummary;
          tasks.push(['getScheduleSummaryByPatient', { token: STATE.token, page: sa.page, limit: sa.limit, search: sa.search, scope: STATE.apptScope || 'all' }]);
        }
        if (ids.indexOf('billing') !== -1 && STATE.activeTab !== 'billing') {
          const pk = STATE.pagination.pkgSummary;
          tasks.push(['getPackageSummaryByPatient', { token: STATE.token, page: pk.page, limit: pk.limit, search: pk.search, scope: STATE.pkgScope || 'all' }]);
        }
      }
      return tasks;
    }
    function schedulePrefetch_() {
      clearTimeout(STATE._pfTimer);
      const conn = (typeof navigator !== 'undefined' && navigator.connection) || {};
      if (conn.saveData || /(^|-)2g$/.test(String(conn.effectiveType || ''))) return;
      const token = STATE.token; let tries = 0;
      const step = function () {
        if (!STATE.token || STATE.token !== token || !STATE.user) return;
        if (document.hidden || NET.inflight > 0 || navigator.onLine === false) {
          if (++tries <= 8) STATE._pfTimer = setTimeout(step, 2500);
          return;
        }
        const list = prefetchTasks_().filter(function (x) { const h = RC.map.get(rcKey_(x[0], x[1])); return !h || (Date.now() - h.at) >= RC.ttl - 30000; });
        if (list.length === 0) return;
        rcPrefetchBatch_(list.slice(0, BATCH_MAX)).then(function () { STATE._pfTimer = setTimeout(step, 900); });
      };
      STATE._pfTimer = setTimeout(step, 1800);
    }

    /** V73: spanduk offline permanen (toast hilang dalam beberapa detik; pengguna HP sering tidak sadar sedang offline). */
    function syncOnlineBanner_() {
      let b = document.getElementById('rtc-offline');
      const off = typeof navigator !== 'undefined' && navigator.onLine === false;
      document.body.classList.toggle('rtc-is-offline', off);
      if (off && !b) {
        b = document.createElement('div'); b.id = 'rtc-offline'; b.setAttribute('role', 'status'); b.setAttribute('aria-live', 'polite');
        b.textContent = 'Anda sedang offline. Data yang tampil mungkin belum terbaru dan perubahan belum tersimpan.';
        document.body.appendChild(b);
      } else if (!off && b) { b.remove(); }
    }

    function handleSessionExpired(msg) {
      rcClear_();
      if (STATE._expiring || !STATE.token) return;
      STATE._expiring = true;
      if (window.RTC_AVATAR) RTC_AVATAR.reset(false);
      Store.remove(APP_CONFIG.sessionKey); bootSnapClear_();
      STATE.token = ''; STATE.user = null; STATE.prefetch = null; STATE.activeTab = 'dashboard';
      closeModal();
      renderLoginPage();
      showToast('Sesi berakhir. Silakan masuk kembali.', 'error');
      setTimeout(function () { STATE._expiring = false; }, 1500);
    }

    /* Ambil alih galat yang tak tertangani (mis. jaringan putus saat submit) supaya tombol tidak macet */
    document.addEventListener('submit', function (e) {
      const f = e.target; const b = f && f.querySelector ? f.querySelector('button[type="submit"]') : null;
      STATE._lastSubmitBtn = b; STATE._lastSubmitAt = Date.now();
    }, true);
    window.addEventListener('unhandledrejection', function (ev) {
      try { ev.preventDefault(); } catch (e) {}
      const m = (ev.reason && ev.reason.message) ? ev.reason.message : 'Terjadi kesalahan tak terduga.';
      showToast(m, 'error');
      const b = STATE._lastSubmitBtn;
      if (b && b.isConnected && Date.now() - (STATE._lastSubmitAt || 0) < 120000) b.disabled = false;
    });
    window.addEventListener('offline', function () { syncOnlineBanner_(); showToast('Tidak ada koneksi internet. Perubahan belum tersimpan.', 'error'); });
    window.addEventListener('online', function () { syncOnlineBanner_(); showToast('Koneksi kembali tersambung.', 'success'); });
    syncOnlineBanner_();

    /* V76 (gas-scale-turbo, warmup lapis 2): bangunkan instans Apps Script SEBELUM pengguna menekan sesuatu.
       Saat tab kembali terlihat setelah diam > 4 menit (HP dibuka kembali), kirim "ping" murah (tanpa baca sheet) agar cold start
       terjadi di latar belakang, bukan pada aksi pertama. Tidak dikirim saat offline, hemat data, atau 2G. */
    const IDLE = { last: Date.now() };
    function markActive_() { IDLE.last = Date.now(); }
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) { window.addEventListener(ev, markActive_, { passive: true }); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      const idleMs = Date.now() - IDLE.last; markActive_();
      const conn = (typeof navigator !== 'undefined' && navigator.connection) || {};
      if (idleMs < 240000 || !STATE.token || navigator.onLine === false || conn.saveData || /(^|-)2g$/.test(String(conn.effectiveType || ''))) return;
      callServerRaw_('ping', {}, { quiet: true, retry: 0, timeout: 20000 }).catch(function () {});
    });

    /** Argumen string aman untuk atribut onclick="fn(${jsq(x)})" (nama berisi tanda petik tidak lagi merusak tombol). */
    function jsq(v) { return escapeHtml(JSON.stringify(String(v === null || v === undefined ? '' : v))); }

    /** Urutan permintaan per tampilan: respons lama (basi) tidak boleh menimpa hasil yang lebih baru. */
    const SEQ = {};
    function bumpSeq(name) { SEQ[name] = (SEQ[name] || 0) + 1; return SEQ[name]; }
    function staleSeq(name, n) { return SEQ[name] !== n; }

    /** Jaga fokus + posisi kursor kolom pencarian setelah daftar dirender ulang (keyboard HP tidak menutup). */
    function snapshotFocus() {
      const a = document.activeElement;
      if (!a || !a.id || !(a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return function () {};
      const id = a.id; let s = null, e = null;
      try { s = a.selectionStart; e = a.selectionEnd; } catch (x) {}
      return function () {
        const n = document.getElementById(id);
        if (!n) return;
        // elemen lama sudah diganti saat render; salin ketikan terakhir agar tidak hilang
        if (a !== n && typeof a.value === 'string' && n.value !== a.value) n.value = a.value;
        try { n.focus({ preventScroll: true }); if (s !== null) n.setSelectionRange(s, e); } catch (x) {}
      };
    }

    /** Navigasi halaman seragam: Sebelumnya/Berikutnya + lompat ke halaman. fn = nama fungsi global (string). */
    function renderPager(pag, fn, noun) {
      const p = pag || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
      const jump = p.totalPages > 2 ? `
        <label class="inline-flex items-center gap-1 text-[11px] text-slate-500">Hal.
          <input type="number" inputmode="numeric" min="1" max="${p.totalPages}" value="${p.page}" aria-label="Lompat ke halaman"
            onchange="${fn}(Math.min(${p.totalPages}, Math.max(1, parseInt(this.value, 10) || 1)))"
            class="w-16 px-2 py-1 text-xs rounded-lg border border-slate-200 text-center" /></label>` : '';
      return `
        <div class="mt-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
          <span>Halaman ${p.page} dari ${p.totalPages} (Total ${p.total} ${escapeHtml(noun || 'data')})</span>
          <div class="flex flex-wrap items-center justify-center gap-2">
            <button ${!p.hasPrevPage ? 'disabled' : ''} onclick="${fn}(${p.page - 1})" class="px-3.5 py-2 rounded-lg border border-slate-200 bg-white disabled:opacity-40 font-semibold">Sebelumnya</button>
            ${jump}
            <button ${!p.hasNextPage ? 'disabled' : ''} onclick="${fn}(${p.page + 1})" class="px-3.5 py-2 rounded-lg border border-slate-200 bg-white disabled:opacity-40 font-semibold">Berikutnya</button>
          </div>
        </div>`;
    }

    /** Tabel -> kartu di HP: beri class + data-label dari <thead>. */
    function makeTablesResponsive(root) {
      (root || document).querySelectorAll('table').forEach(function (t) {
        if (t.closest('#print-sheet') || t.classList.contains('rtc-rtable')) return;
        const heads = Array.prototype.map.call(t.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
        if (!heads.length) return;
        t.classList.add('rtc-rtable');
        t.querySelectorAll('tbody tr').forEach(function (tr) {
          Array.prototype.forEach.call(tr.children, function (td, i) {
            if (td.hasAttribute('colspan')) { td.setAttribute('data-label', ''); return; }
            td.setAttribute('data-label', /^(aksi|laporan pdf)$/i.test(heads[i] || '') ? '' : (heads[i] || ''));
          });
        });
      });
    }

    /** Dialog konfirmasi bawaan (pengganti confirm() yang dapat diblokir di iframe Apps Script / browser seluler). */

    /* ---------- V80: waktu WIB konsisten (cap waktu server = UTC) + dialog alasan ---------- */
    function wibParts_(v) {
      const str = String(v === undefined || v === null ? '' : v).trim();
      if (!str) return null;
      if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
        const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(str);
        return m ? { y: m[1], mo: m[2], d: m[3], h: m[4] || null, mi: m[5] || null } : null;
      }
      const dt = new Date(str);
      if (isNaN(dt.getTime())) return null;
      const iso = new Date(dt.getTime() + 7 * 3600000).toISOString();
      return { y: iso.slice(0, 4), mo: iso.slice(5, 7), d: iso.slice(8, 10), h: iso.slice(11, 13), mi: iso.slice(14, 16) };
    }
    /** "2026-12-18" (tanggal WIB) */
    function wibDateOnly_(v) { const q = wibParts_(v); return q ? q.y + '-' + q.mo + '-' + q.d : String(v || '').slice(0, 10); }
    /** "2026-12-18 21:04 WIB" */
    function fmtWibShort_(v) { const q = wibParts_(v); if (!q) return String(v || '-') || '-'; return q.y + '-' + q.mo + '-' + q.d + (q.h !== null ? ' ' + q.h + ':' + q.mi + ' WIB' : ''); }
    /** "18 Desember 2026, 21:04 WIB" */
    function fmtWibLong_(v) {
      const q = wibParts_(v); if (!q) return String(v || '-') || '-';
      return (+q.d) + ' ' + MON_LONG_ID_[+q.mo - 1] + ' ' + q.y + (q.h !== null ? ', ' + q.h + ':' + q.mi + ' WIB' : '');
    }
    /** Tanggal hari ini menurut WIB (yyyy-MM-dd) — bukan tanggal UTC. */
    function wibTodayYmd_() { return new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10); }

    /** Dialog dengan isian alasan wajib. Mengembalikan teks alasan, atau null bila dibatalkan. */
    function askReasonDialog_(title, message, opts) {
      opts = opts || {};
      return new Promise(function (resolve) {
        const prev = document.activeElement;
        const wrap = document.createElement('div');
        wrap.id = 'rtc-confirm'; wrap.setAttribute('role', 'alertdialog'); wrap.setAttribute('aria-modal', 'true');
        wrap.innerHTML = `
          <div class="rtc-confirm-panel">
            <h3 class="text-base font-bold text-slate-900 mb-2">${escapeHtml(title || 'Konfirmasi')}</h3>
            <p class="text-sm text-slate-600" style="white-space:pre-line">${escapeHtml(message || '')}</p>
            <label class="block text-xs font-semibold text-slate-700 mt-3 mb-1">Alasan * <span class="font-normal text-slate-500">(tercatat di log audit)</span></label>
            <textarea id="rtc-reason-input" rows="2" maxlength="200" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" placeholder="${escapeHtml(opts.placeholder || 'Contoh: Salah input data')}"></textarea>
            <div id="rtc-reason-err" class="hidden text-[11px] text-rose-600 mt-1">Isi alasan minimal 5 karakter.</div>
            <div class="mt-4 grid grid-cols-2 gap-2">
              <button type="button" data-act="no" class="py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700">Batal</button>
              <button type="button" data-act="yes" class="py-2.5 rounded-xl text-sm font-semibold text-white ${opts.danger === false ? 'bg-slate-900' : 'bg-rose-600'}">${escapeHtml(opts.confirmText || 'Ya, Lanjutkan')}</button>
            </div>
          </div>`;
        function close(v) {
          document.removeEventListener('keydown', onKey, true);
          wrap.remove();
          try { if (prev && prev.focus) prev.focus({ preventScroll: true }); } catch (e) {}
          resolve(v);
        }
        function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(null); } }
        wrap.addEventListener('click', function (e) {
          if (e.target === wrap) return close(null);
          const act = e.target.closest && e.target.closest('button[data-act]');
          if (!act) return;
          if (act.getAttribute('data-act') !== 'yes') return close(null);
          const val = (wrap.querySelector('#rtc-reason-input').value || '').trim();
          if (val.length < 5) { wrap.querySelector('#rtc-reason-err').classList.remove('hidden'); return; }
          close(val);
        });
        document.addEventListener('keydown', onKey, true);
        document.body.appendChild(wrap);
        const ta = wrap.querySelector('#rtc-reason-input'); if (ta) ta.focus({ preventScroll: true });
      });
    }

    function confirmDialog(message, opts) {
      opts = opts || {};
      return new Promise(function (resolve) {
        const prev = document.activeElement;
        const wrap = document.createElement('div');
        wrap.id = 'rtc-confirm'; wrap.setAttribute('role', 'alertdialog'); wrap.setAttribute('aria-modal', 'true');
        wrap.innerHTML = `
          <div class="rtc-confirm-panel">
            <h3 class="text-base font-bold text-slate-900 mb-2">${escapeHtml(opts.title || 'Konfirmasi')}</h3>
            <p class="text-sm text-slate-600" style="white-space:pre-line">${escapeHtml(message)}</p>
            <div class="mt-5 grid grid-cols-2 gap-2">
              <button type="button" data-act="no" class="py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700">${escapeHtml(opts.cancelText || 'Batal')}</button>
              <button type="button" data-act="yes" class="py-2.5 rounded-xl text-sm font-semibold text-white ${opts.danger === false ? 'bg-slate-900' : 'bg-rose-600'}">${escapeHtml(opts.confirmText || 'Ya, Lanjutkan')}</button>
            </div>
          </div>`;
        function close(v) {
          document.removeEventListener('keydown', onKey, true);
          wrap.remove();
          try { if (prev && prev.focus) prev.focus({ preventScroll: true }); } catch (e) {}
          resolve(v);
        }
        function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(false); } }
        wrap.addEventListener('click', function (e) {
          if (e.target === wrap) return close(false);
          const act = e.target.closest && e.target.closest('button[data-act]');
          if (act) close(act.getAttribute('data-act') === 'yes');
        });
        document.addEventListener('keydown', onKey, true);
        document.body.appendChild(wrap);
        const cancel = wrap.querySelector('button[data-act="no"]'); if (cancel) cancel.focus({ preventScroll: true });
      });
    }

    /**
     * Pratinjau cetak dalam aplikasi (pengganti window.open yang diblokir di iOS/Android).
     * - "Cetak": window.print() dengan CSS @media print yang hanya menampilkan lembar ini.
     * - "Unduh PDF": konversi di server (jalan di semua browser, termasuk Safari iOS).
     */
    function fnameV98_(p) { return p.map(x => String(x || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().replace(/(^|\s)([a-z])/g, (m, a, b) => a + b.toUpperCase())).join('_'); }
    function openPrintSheet(title, fullHtml, fileBase) {
      const old = document.getElementById('print-sheet'); if (old) old.remove();
      const doc = new DOMParser().parseFromString(fullHtml, 'text/html');
      doc.querySelectorAll('.no-print, script').forEach(function (n) { n.remove(); });
      const bodyHtml = doc.body.innerHTML;
      const pdfHtml = '<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;color:#0f172a;margin:16px;line-height:1.5;}.rtc-preserve-text,[style*="pre-line"],[style*="pre-wrap"]{white-space:pre-wrap !important;word-wrap:break-word;overflow-wrap:break-word;}</style></head><body>' + bodyHtml + '</body></html>';
      const sheet = document.createElement('div');
      sheet.id = 'print-sheet'; sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-label', title);
      sheet.innerHTML = `
        <div class="ps-bar">
          <strong class="text-sm text-slate-900">${escapeHtml(title)}</strong>
          <div class="flex flex-wrap items-center gap-2" id="ps-actions">
            <button type="button" id="ps-print" class="px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold">Cetak</button>
            <button type="button" id="ps-pdf" class="px-3 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold">Unduh PDF</button>
            <button type="button" id="ps-close" class="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700">Tutup</button>
          </div>
        </div>
        <div class="ps-body">${bodyHtml}</div>`;
      document.body.appendChild(sheet);
      document.body.classList.add('rtc-modal-open');
      function close() { sheet.remove(); document.body.classList.remove('rtc-printing', 'rtc-modal-open'); }
      sheet.querySelector('#ps-close').onclick = close;
      sheet.querySelector('#ps-print').onclick = function () {
        document.body.classList.add('rtc-printing');
        try { window.print(); } catch (e) { showToast('Cetak tidak tersedia di browser ini. Gunakan "Unduh PDF".', 'error'); }
        setTimeout(function () { document.body.classList.remove('rtc-printing'); }, 1000);
      };
      sheet.querySelector('#ps-pdf').onclick = async function () {
        const btn = this; btn.disabled = true; const label = btn.textContent; btn.textContent = 'Menyiapkan...';
        try {
          const res = await callServer('exportReportPdf', { token: STATE.token, html: pdfHtml, filename: fileBase || 'laporan-rtc-care' });
          if (!res || !res.success) throw new Error((res && res.message) || 'Gagal membuat PDF.');
          const bytes = Uint8Array.from(atob(res.data.base64), function (c) { return c.charCodeAt(0); });
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
          const a = document.createElement('a');
          a.href = url; a.download = res.data.filename; a.target = '_blank'; a.rel = 'noopener';
          a.className = 'ps-btn px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold inline-flex items-center';
          a.textContent = 'Buka / Simpan PDF';
          btn.replaceWith(a);
          showToast('PDF siap. Ketuk "Buka / Simpan PDF".', 'success');
        } catch (err) {
          btn.disabled = false; btn.textContent = label;
          showToast(err.message || 'Gagal membuat PDF.', 'error');
        }
      };
      makeTablesResponsive; // (tabel cetak sengaja tidak diubah menjadi kartu)
    }

    /**
     * PREFETCH: mulai memuat dashboard (dan laporan fee untuk Owner) PARALEL dengan
     * proses startup/login, lalu dipakai satu kali oleh renderDashboardView().
     * Hanya berlaku untuk token yang sama dan maksimal 20 detik.
     */
    function startPrefetch() {
      const t = STATE.token;
      STATE.prefetch = {
        token: t,
        at: Date.now(),
        dashboard: callServer('getDashboardSummary', { token: t }).catch(() => null)
      };
      if (STATE.user && STATE.user.activeRole === 'owner') {
        STATE.prefetch.cash = callServer('getOwnerCashFlow', { token: t, range: String(new Date().getFullYear()) }).catch(() => null);
      }
    }

    function takePrefetch(kind) {
      const p = STATE.prefetch;
      if (!p || p.token !== STATE.token || Date.now() - p.at > 20000 || !p[kind]) return null;
      const promise = p[kind];
      p[kind] = null;
      return promise;
    }

    function escapeHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function formatMultilineHtml(str) {
      if (str === null || str === undefined) return '';
      const normalized = String(str).replace(/\r\n?/g, '\n');
      return escapeHtml(normalized)
        .replace(/ {2}/g, ' &nbsp;')
        .replace(/\n/g, '<br>');
    }

    function showToast(message, type = 'info') {
      const container = document.getElementById('toast-container');
      if (!container) return;
      const id = 'toast-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
      const styles = {
        success: 'bg-emerald-900 text-white border-emerald-700',
        error: 'bg-rose-900 text-white border-rose-700',
        info: 'bg-slate-900 text-white border-slate-700',
        warning: 'rtc-toast-warn text-white'
      };
      const iconName = type === 'success' ? 'check-circle-2' : (type === 'error' ? 'alert-circle' : (type === 'warning' ? 'alert-circle' : 'info'));
      while (container.children.length >= 3) container.removeChild(container.firstChild);

      const el = document.createElement('div');
      el.id = id;
      el.setAttribute('role', (type === 'error' || type === 'warning') ? 'alert' : 'status');
      el.className = `pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-xl border shadow-lg text-sm animate-fade ${styles[type] || styles.info}`;
      el.innerHTML = `
        <i data-lucide="${iconName}" class="w-4 h-4 shrink-0 mt-0.5"></i>
        <div class="flex-1 leading-snug">${escapeHtml(message)}</div>
      `;
      el.onclick = function () { el.remove(); };
      container.appendChild(el);
      refreshIcons();
      setTimeout(() => { const t = document.getElementById(id); if (t) t.remove(); }, type === 'warning' ? 10000 : (type === 'error' ? 7000 : 4500));
    }

    let _modalPrevFocus = null;
    function openModal(title, bodyHtml, opts) {
      opts = opts || {};
      document.getElementById('modal-title').textContent = title;
      document.getElementById('modal-body').innerHTML = bodyHtml;
      const panel = document.getElementById('modal-panel');
      panel.classList.remove('rtc-lg', 'rtc-xl');
      if (opts.size === 'lg') panel.classList.add('rtc-lg');
      if (opts.size === 'xl') panel.classList.add('rtc-xl');
      _modalPrevFocus = document.activeElement;
      const bd = document.getElementById('modal-backdrop');
      bd.classList.remove('hidden');
      bd.classList.add('flex');
      document.body.classList.add('rtc-modal-open');
      document.getElementById('modal-body').scrollTop = 0;
      refreshIcons();
      makeTablesResponsive(document.getElementById('modal-body'));
    }

    function closeModal() {
      STATE.pendingDone = null;   // V96
      const bd = document.getElementById('modal-backdrop');
      bd.classList.add('hidden');
      bd.classList.remove('flex');
      document.getElementById('modal-body').innerHTML = '';
      if (!document.getElementById('print-sheet')) document.body.classList.remove('rtc-modal-open');
      try { if (_modalPrevFocus && _modalPrevFocus.isConnected && _modalPrevFocus.focus) _modalPrevFocus.focus({ preventScroll: true }); } catch (e) {}
      _modalPrevFocus = null;
    }

    (function wireModalDismiss() {
      const bd = document.getElementById('modal-backdrop');
      bd.addEventListener('mousedown', function (e) { if (e.target === bd) bd._down = true; else bd._down = false; });
      bd.addEventListener('click', function (e) { if (e.target === bd && bd._down) closeModal(); bd._down = false; });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !document.getElementById('rtc-confirm') && !bd.classList.contains('hidden')) closeModal();
      });
    })();

    function debounce(fn, delay = 350) {
      let timer;
      return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), delay);
      };
    }

    function formatRupiah(num) {
      const n = parseFloat(num) || 0;
      return 'Rp ' + n.toLocaleString('id-ID');
    }

    function getStatusBadge(status) {
      const s = String(status || '').toLowerCase();
      const tone = {
        active: 'ok', paid: 'ok', completed: 'ok', published: 'ok',
        final: 'info', scheduled: 'info',
        partially_paid: 'warn', 'partially paid': 'warn', submitted: 'warn', pending_activation: 'warn', revision_requested: 'warn',
        unpaid: 'err', no_show: 'err', inactive: 'err',
        draft: 'neutral', deleted: 'neutral', cancelled: 'neutral'
      }[s] || 'neutral';
      return `<span class="rtc-chip rtc-chip-${tone}">${escapeHtml(String(status || '').replace(/_/g, ' '))}</span>`;
    }

    /**
     * ========================================================================
     * INISIALISASI & AUTENTIKASI (DUAL PORTAL: PEGAWAI vs ORANG TUA/WALI)
     * ========================================================================
     */
    /* V77.6: BOOT INSTAN. Snapshot kecil (profil sesi + katalog layanan/ruang/paket; TANPA data pasien) disimpan di perangkat.
       Saat aplikasi dibuka, tampilan utama langsung dirender dari snapshot (0 menunggu server), lalu sesi diverifikasi di latar.
       Bila sesi ternyata tidak valid, callServer() otomatis mengembalikan ke halaman masuk. */
    const BOOT_KEY = 'rtc_boot_v1';
    function tokFp_(t) { t = String(t || ''); return t.length > 20 ? t.slice(-20) : t; }
    function bootSnapSave_() {
      try {
        if (!STATE.token || !STATE.user) return;
        Store.set(BOOT_KEY, JSON.stringify({ f: tokFp_(STATE.token), u: STATE.user, c: STATE.catalogs, at: Date.now() }));
      } catch (e) {}
    }
    function bootSnapClear_() { try { Store.remove(BOOT_KEY); } catch (e) {} }
    function bootSnapLoad_() {
      try {
        const raw = Store.get(BOOT_KEY);
        if (!raw) return null;
        const snap = JSON.parse(raw);
        if (!snap || snap.f !== tokFp_(STATE.token) || !snap.u || !snap.u.activeRole || !snap.u.displayName) return null;
        if (Date.now() - (snap.at || 0) > 14 * 86400000) return null;
        return snap;
      } catch (e) { return null; }
    }

    async function initApp() {
      if (!STATE.token) {
        bootSnapClear_();
        renderLoginPage();
        return;
      }
      const snap = bootSnapLoad_();
      if (snap) {
        const t0 = STATE.token;
        STATE.user = snap.u;
        if (snap.c) STATE.catalogs = snap.c;
        const dash = callServer('getDashboardSummary', { token: t0 }).catch(() => null);
        const verify = callServer('getBootstrapData', { token: t0 }).catch(() => null);
        STATE.prefetch = { token: t0, at: Date.now(), dashboard: dash };
        if (STATE.user.activeRole === 'owner') {
          STATE.prefetch.cash = callServer('getOwnerCashFlow', { token: t0, range: String(new Date().getFullYear()) }).catch(() => null);
        }
        renderMainShell();   // langsung tampil, tanpa menunggu server
        verify.then(res => {
          if (STATE.token !== t0) return;
          if (res && res.success && res.data && res.data.user) {
            const before = JSON.stringify([STATE.user.activeRole, STATE.user.availableRoles, STATE.user.displayName]);
            STATE.user = res.data.user;
            if (res.data.catalogs) STATE.catalogs = res.data.catalogs;
            bootSnapSave_();
            if (before !== JSON.stringify([STATE.user.activeRole, STATE.user.availableRoles, STATE.user.displayName])) renderMainShell();
          }
          // sesi tidak valid ditangani otomatis oleh callServer (handleSessionExpired); galat jaringan: tetap di aplikasi
        });
        return;
      }
      renderLoadingScreen('Memverifikasi sesi aman RTC CARE...');
      try {
        // Dashboard dimuat PARALEL dengan verifikasi sesi + katalog (sebelumnya 3 langkah berurutan).
        const dashEarly = callServer('getDashboardSummary', { token: STATE.token }).catch(() => null);
        const res = await callServer('getBootstrapData', { token: STATE.token });
        if (res && res.success && res.data && res.data.user) {
          STATE.user = res.data.user;
          if (res.data.catalogs) STATE.catalogs = res.data.catalogs;
          STATE.prefetch = { token: STATE.token, at: Date.now(), dashboard: dashEarly };
          if (STATE.user.activeRole === 'owner') {
            STATE.prefetch.cash = callServer('getOwnerCashFlow', { token: STATE.token, range: String(new Date().getFullYear()) }).catch(() => null);
          }
          renderMainShell();
        } else {
          Store.remove(APP_CONFIG.sessionKey); bootSnapClear_();
          STATE.token = '';
          renderLoginPage();
        }
      } catch (e) {
        Store.remove(APP_CONFIG.sessionKey); bootSnapClear_();
        STATE.token = '';
        renderLoginPage();
      }
    }

    async function loadCatalogs() {
      try {
        const res = await callServer('getMasterCatalogs', { token: STATE.token });
        if (res && res.success && res.data) {
          STATE.catalogs = res.data;
        }
      } catch (e) {}
    }

    function toggleLoginPasswordVisibility() {
      const inp = document.getElementById('login-password');
      const ico = document.getElementById('login-password-eye');
      if (!inp) return;
      const isHidden = inp.type === 'password';
      inp.type = isHidden ? 'text' : 'password';
      if (ico) {
        ico.setAttribute('data-lucide', isHidden ? 'eye-off' : 'eye');
        refreshIcons();
      }
    }

    function renderLoadingScreen(msg) {
      document.getElementById('app-root').innerHTML = `
        <div class="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <div class="w-10 h-10 border-2 border-sky-600 border-t-transparent rounded-full animate-spin mb-3"></div>
          <p class="text-xs font-medium text-slate-500">${escapeHtml(msg || 'Memuat...')}</p>
        </div>
      `;
    }

    function renderLoginPage() {
      const isEmployee = STATE.portalTab === 'employee';
      document.getElementById('app-root').innerHTML = `
        <div class="flex-1 flex flex-col justify-center items-center px-4 py-8 rtc-login-bg">
          <div class="w-full max-w-md saas-card p-6 sm:p-8 animate-fade">
            <!-- Brand Header -->
            <div class="flex flex-col items-center text-center mb-6">
              <img src="${escapeHtml(APP_CONFIG.logoLoginUrl)}" alt="Logo Home Therapy Cendrawasih" width="106" height="90" class="h-24 w-auto max-w-[240px] object-contain mb-3" onerror="this.style.display='none'" />
              <h1 class="text-2xl font-extrabold tracking-[0.12em] text-slate-900 uppercase">${escapeHtml(APP_CONFIG.appName)}</h1>
            </div>

            <!-- Dual Portal Switcher (PRD Sistem Login Section 3 & 4) -->
            <div class="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl mb-6">
              <button type="button" onclick="switchLoginPortal('employee')" class="py-2 px-3 rounded-lg text-xs font-semibold transition ${isEmployee ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-700'}">
                Portal Pegawai RTC
              </button>
              <button type="button" onclick="switchLoginPortal('wali')" class="py-2 px-3 rounded-lg text-xs font-semibold transition ${!isEmployee ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-500 hover:text-slate-700'}">
                Portal Orang Tua / Wali
              </button>
            </div>

            ${STATE.authMode === 'login' ? `
              <form id="login-form" onsubmit="handleLoginSubmit(event)" class="space-y-4">
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Email Terdaftar</label>
                  <input type="email" id="login-email" name="email" required autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="email" enterkeyhint="next" placeholder="${isEmployee ? 'nama@rtccare.id' : 'orangtua@email.com'}"
                    class="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 focus:outline-none focus:border-sky-600 focus:ring-2 focus:ring-sky-600/10" />
                </div>
                <div>
                  <div class="flex items-center justify-between mb-1">
                    <label class="block text-xs font-semibold text-slate-700">Kata Sandi</label>
                    <button type="button" onclick="switchAuthMode('reset')" class="text-[11px] font-semibold text-sky-600 hover:underline">Lupa Password?</button>
                  </div>
                  <div class="relative">
                    <input type="password" id="login-password" name="password" required autocomplete="current-password" enterkeyhint="go" placeholder="••••••••"
                      class="w-full pl-3.5 pr-12 py-2.5 text-sm rounded-xl border border-slate-200 focus:outline-none focus:border-sky-600 focus:ring-2 focus:ring-sky-600/10" />
                    <button type="button" onclick="toggleLoginPasswordVisibility()" aria-label="Tampilkan atau sembunyikan kata sandi"
                      class="rtc-touch-btn absolute inset-y-0 right-0 w-11 flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-r-xl">
                      <i id="login-password-eye" data-lucide="eye" class="w-4 h-4"></i>
                    </button>
                  </div>
                </div>
                <button type="submit" id="btn-login-submit" class="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-xl transition flex items-center justify-center gap-2">
                  <span>Masuk ke ${isEmployee ? 'Dashboard Klinik' : 'Portal Wali'}</span>
                  <i data-lucide="arrow-right" class="w-4 h-4"></i>
                </button>
              </form>
              <div class="mt-5 pt-4 border-t border-slate-100 flex flex-col gap-2 text-center">
                <button type="button" onclick="switchAuthMode('activate')" class="text-xs font-semibold text-sky-700 hover:underline">
                  Punya Token Aktivasi Akun Baru? Aktivasi di sini
                </button>
                <p class="text-[10px] font-medium text-slate-400">${escapeHtml(APP_CONFIG.appVersion)}</p>
                <p class="text-[11px] text-slate-400">
                  ${isEmployee ? 'Peran (Owner/Admin/Terapis) ditentukan otomatis oleh sistem.' : 'Nomor RM anak tidak dapat digunakan untuk login. Akun wajib diverifikasi Admin RTC.'}
                </p>
              </div>
            ` : STATE.authMode === 'activate' ? `
              <form onsubmit="handleActivateSubmit(event)" class="space-y-3.5">
                <div class="p-3 rounded-xl bg-sky-50 border border-sky-100 text-xs text-sky-800">
                  Aktivasi akun tanpa password default. Masukkan token undangan yang diberikan RTC dan buat kata sandi baru Anda sendiri.
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Email Akun</label>
                  <input type="email" id="act-email" name="email" required autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="email" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Token Aktivasi</label>
                  <input type="text" id="act-token" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Contoh: RTC-INIT-..." class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 font-mono" />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Buat Kata Sandi Baru (Min. 8 karakter)</label>
                  <input type="password" id="act-pass" name="new-password" required minlength="8" autocomplete="new-password" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
                </div>
                <button type="submit" id="btn-act-submit" class="w-full py-2.5 bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold rounded-xl">
                  Aktifkan Akun Sekarang
                </button>
                <button type="button" onclick="switchAuthMode('login')" class="w-full py-2 text-xs font-semibold text-slate-500">Kembali ke Login</button>
              </form>
            ` : `
              <form onsubmit="handleResetSubmit(event)" class="space-y-3.5">
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Email Akun Terdaftar</label>
                  <input type="email" id="rst-email" name="email" required autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="email" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
                </div>
                <button type="button" onclick="handleRequestResetToken()" class="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-xl">
                  1. Kirim Token Reset ke Email
                </button>
                <div class="border-t border-slate-100 pt-3 space-y-3">
                  <div>
                    <label class="block text-xs font-semibold text-slate-700 mb-1">Token Reset</label>
                    <input type="text" id="rst-token" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="RST-..." class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 font-mono" />
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-slate-700 mb-1">Kata Sandi Baru (Min. 8 karakter)</label>
                    <input type="password" id="rst-pass" name="new-password" required minlength="8" autocomplete="new-password" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
                  </div>
                  <button type="submit" id="btn-rst-submit" class="w-full py-2.5 bg-slate-900 text-white text-sm font-semibold rounded-xl">
                    2. Simpan Kata Sandi Baru
                  </button>
                </div>
                <button type="button" onclick="switchAuthMode('login')" class="w-full py-2 text-xs font-semibold text-slate-500">Kembali ke Login</button>
              </form>
            `}
            ${(window.RTC_PWA && RTC_PWA.loginLinkHtml()) || ''}
          </div>
        </div>
      `;
      refreshIcons();
    }

    function switchLoginPortal(tab) {
      STATE.portalTab = tab;
      STATE.authMode = 'login';
      renderLoginPage();
    }

    function switchAuthMode(mode) {
      STATE.authMode = mode;
      renderLoginPage();
    }

    async function handleLoginSubmit(e) {
      e.preventDefault();
      const btn = document.getElementById('btn-login-submit');
      btn.disabled = true;
      btn.innerHTML = '<span class="animate-pulse">Memproses...</span>';

      try {
        const res = await callServer('loginUser', {
          email: document.getElementById('login-email').value,
          password: document.getElementById('login-password').value,
          portalType: STATE.portalTab
        });
        if (res && res.success && res.data && res.data.token) {
          STATE.token = res.data.token;
          STATE.user = res.data.user;
          STATE.activeTab = 'dashboard';
          Store.set(APP_CONFIG.sessionKey, STATE.token);
          if (Store.mode !== 'local') showToast('Penyimpanan browser dibatasi: sesi hanya bertahan selama tab ini terbuka.', 'info');
          showToast(res.message, 'success');
          startPrefetch();
          await loadCatalogs();
          renderMainShell();
        } else {
          showToast((res && res.message) || 'Login gagal.', 'error');
          btn.disabled = false;
          btn.innerHTML = '<span>Masuk</span>';
        }
      } catch (err) {
        showToast((err && err.message) || 'Terjadi kesalahan koneksi server.', 'error');
        btn.disabled = false;
        btn.innerHTML = '<span>Masuk</span>';
      }
    }

    async function handleActivateSubmit(e) {
      e.preventDefault();
      const btn = document.getElementById('btn-act-submit');
      btn.disabled = true;
      try {
        const res = await callServer('activateAccountWithToken', {
          email: document.getElementById('act-email').value,
          activationToken: document.getElementById('act-token').value,
          newPassword: document.getElementById('act-pass').value
        });
        if (res && res.success) {
          showToast(res.message, 'success');
          STATE.authMode = 'login';
          renderLoginPage();
        } else {
          showToast((res && res.message) || 'Aktivasi gagal.', 'error');
          btn.disabled = false;
        }
      } catch (err) {
        showToast('Gagal menghubungi server.', 'error');
        btn.disabled = false;
      }
    }

    async function handleRequestResetToken() {
      const email = document.getElementById('rst-email').value;
      if (!email) return showToast('Masukkan email Anda terlebih dahulu.', 'error');
      try {
        const res = await callServer('requestPasswordReset', { email });
        showToast((res && res.message) || 'Permintaan dikirim.', res && res.success ? 'success' : 'error');
      } catch (err) {
        showToast((err && err.message) || 'Gagal menghubungi server.', 'error');
      }
    }

    async function handleResetSubmit(e) {
      e.preventDefault();
      const btn = document.getElementById('btn-rst-submit');
      btn.disabled = true;
      try {
        const res = await callServer('confirmPasswordReset', {
          email: document.getElementById('rst-email').value,
          resetToken: document.getElementById('rst-token').value,
          newPassword: document.getElementById('rst-pass').value
        });
        if (res && res.success) {
          showToast(res.message, 'success');
          STATE.authMode = 'login';
          renderLoginPage();
        } else {
          showToast((res && res.message) || 'Reset gagal.', 'error');
          btn.disabled = false;
        }
      } catch (err) {
        btn.disabled = false;
      }
    }

    // Logout wajib tanpa location.reload() (Aturan 10)
    async function logout() {
      const tok = STATE.token;
      if (window.RTC_NOTIFY) RTC_NOTIFY.onLogout();   // V87: perangkat berhenti menerima notifikasi akun ini
      if (window.RTC_AVATAR) RTC_AVATAR.reset(true);   // keluar eksplisit: hapus salinan foto di perangkat ini
      Store.remove(APP_CONFIG.sessionKey); bootSnapClear_();
      try { Object.keys(localStorage).filter(k => k.indexOf('rtcDraft96:') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {}   // V96
      STATE.token = '';
      STATE.user = null;
      STATE.activeTab = 'dashboard';
      renderLoginPage();
      showToast('Anda telah keluar dari sesi RTC CARE.', 'info');
      try { await callServer('logoutUser', { token: tok }); } catch (e) {}
    }

    /**
     * ========================================================================
     * SHELL UTAMA MOBILE-FIRST SAAS & NAVIGASI BERBASIS ROLE
     * ========================================================================
     */
    function getNavItemsForRole(role) {
      if (role === 'owner') {
        return [
          { id: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard' },
          { id: 'supervision', label: 'Supervisi', icon: 'shield-check' },
          { id: 'patients', label: 'Pasien', icon: 'users' },
          { id: 'schedules', label: 'Jadwal', icon: 'calendar' },
          { id: 'billing', label: 'Paket Terapi', icon: 'wallet' },
          { id: 'fees', label: 'Fee & Tarif', icon: 'coins' },
          { id: 'guardian_portal', label: 'Portal Wali', icon: 'shield-user' },
          { id: 'team', label: 'Tim & Audit', icon: 'settings' }
        ];
      }
      if (role === 'admin') {
        return [
          { id: 'dashboard', label: 'Beranda', icon: 'layout-dashboard' },
          { id: 'patients', label: 'Pasien & Wali', icon: 'users' },
          { id: 'schedules', label: 'Jadwal', icon: 'calendar' },
          { id: 'billing', label: 'Paket Terapi', icon: 'credit-card' },
          { id: 'guardian_portal', label: 'Portal Wali', icon: 'shield-user' },
          { id: 'team', label: 'Terapis', icon: 'user-check' }
        ];
      }
      if (role === 'terapis') {
        return [
          { id: 'dashboard', label: 'Beranda', icon: 'layout-dashboard' },
          { id: 'schedules', label: 'Jadwal Sesi', icon: 'calendar' },
          { id: 'patients', label: 'Pasien & RM', icon: 'file-text' },
          { id: 'supervision', label: 'Status Laporan', icon: 'send' }
        ];
      }
      // wali
      return [
        { id: 'dashboard', label: 'Beranda Anak', icon: 'heart-handshake' },
        { id: 'schedules', label: 'Jadwal Terapi', icon: 'calendar' },
        { id: 'patients', label: 'Laporan Terapi', icon: 'file-check-2' },
        { id: 'billing', label: 'Paket & Tagihan', icon: 'receipt' }
      ];
    }

    const MAX_BOTTOM_ITEMS = 5;
    /* V76: label pendek untuk navigasi bawah HP agar tidak terpotong ("Pasien & ..." pada review iOS/Android). Menu desktop memakai label penuh. */
    const NAV_SHORT = { 'Pasien & Wali': 'Pasien', 'Paket Terapi': 'Paket', 'Portal Wali': 'Wali', 'Tim & Audit': 'Tim', 'Fee & Tarif': 'Fee',
      'Status Laporan': 'Laporan', 'Jadwal Sesi': 'Jadwal', 'Pasien & RM': 'Pasien', 'Beranda Anak': 'Beranda', 'Jadwal Terapi': 'Jadwal',
      'Laporan Terapi': 'Laporan', 'Paket & Tagihan': 'Tagihan' };
    function navShort_(label) { return NAV_SHORT[label] || label; }
    function topNavClass(active) {
      return 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 whitespace-nowrap transition ' +
        (active ? 'nav-pill-active' : 'text-slate-600 hover:bg-slate-200/60');
    }
    function botNavClass(active) {
      return 'rtc-bnav-btn transition ' + (active ? 'bottom-nav-active font-bold' : 'font-medium');
    }
    function sideNavClass(active) { return 'rtc-side-item' + (active ? ' is-active' : ''); }

    function renderMainShell() {
      if (window.RTC_NOTIFY) setTimeout(RTC_NOTIFY.afterShell, 1500);
      if (window.RTC_INFO) setTimeout(RTC_INFO.afterShell, 600);   // V90   // V87
      const user = STATE.user;
      bootSnapSave_();
      const navItems = getNavItemsForRole(user.activeRole);
      if (!navItems.some(n => n.id === STATE.activeTab)) {
        STATE.activeTab = navItems[0].id;
      }
      STATE.shellRole = user.activeRole;

      const roleBadgeColors = {
        owner: 'bg-indigo-50 text-indigo-700 border-indigo-200',
        admin: 'bg-sky-50 text-sky-700 border-sky-200',
        terapis: 'bg-teal-50 text-teal-700 border-teal-200',
        wali: 'bg-amber-50 text-amber-700 border-amber-200'
      };
      const hasMultiRole = Array.isArray(user.availableRoles) && user.availableRoles.length > 1;

      // Navigasi bawah (HP): maks. 5 tombol. Bila lebih, 4 menu utama + "Lainnya" (label tidak terpotong, target sentuh besar).
      const needMore = navItems.length > MAX_BOTTOM_ITEMS;
      const bottomItems = needMore ? navItems.slice(0, MAX_BOTTOM_ITEMS - 1) : navItems;
      const moreItems = needMore ? navItems.slice(MAX_BOTTOM_ITEMS - 1) : [];
      const moreActive = moreItems.some(i => i.id === STATE.activeTab);

      const firstName = String(user.displayName || '').trim().split(/\s+/)[0] || 'Pengguna';
      const initials = String(user.displayName || '?').trim().split(/\s+/).slice(0, 2).map(w => w.charAt(0).toUpperCase()).join('') || '?';
      const activeItem = navItems.find(n => n.id === STATE.activeTab) || navItems[0];
      const todayLabel = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      const roleBtn = hasMultiRole
        ? `<button onclick="openRoleSwitchModal()" class="rtc-role rtc-only-desktop" title="Ganti Konteks Peran" aria-label="Ganti peran, saat ini ${escapeHtml(user.activeRole)}"><span>${escapeHtml(user.activeRole.toUpperCase())}</span><i data-lucide="repeat" class="w-3 h-3"></i></button><button onclick="openRoleSwitchModal()" class="rtc-iconbtn rtc-only-mobile" title="Ganti Konteks Peran" aria-label="Ganti peran, saat ini ${escapeHtml(user.activeRole)}"><i data-lucide="repeat" class="w-[18px] h-[18px]"></i></button>`
        : `<span class="rtc-role rtc-only-desktop">${escapeHtml(user.activeRole.toUpperCase())}</span>`;
      const logoImg = `<img src="${escapeHtml(APP_CONFIG.logoUrl)}" alt="" onerror="this.style.display='none'" />`;

      document.getElementById('app-root').innerHTML = `
        <div class="rtc-app">
          <aside class="rtc-side" id="rtc-side" aria-label="Menu utama">
            <div class="rtc-side-brand">
              <span class="rtc-logo-chip">${logoImg}</span>
              <div><b>${escapeHtml(APP_CONFIG.appName)}</b><small>Klinik Terapi</small></div>
              <button type="button" onclick="toggleSidebar()" class="rtc-iconbtn rtc-side-x" aria-label="Sembunyikan menu samping" title="Sembunyikan menu (Ctrl+B)"><i data-lucide="panel-left-close" class="w-5 h-5"></i></button>
            </div>
            <nav class="rtc-side-nav" aria-label="Navigasi utama">
              ${navItems.map(item => `
                <button id="side-nav-${item.id}" data-nav="${item.id}" onclick="navigateTab('${item.id}')" class="${sideNavClass(STATE.activeTab === item.id)}" ${STATE.activeTab === item.id ? 'aria-current="page"' : ''}>
                  <i data-lucide="${item.icon}" class="w-5 h-5 shrink-0"></i><span>${escapeHtml(item.label)}</span>
                </button>`).join('')}
            </nav>
            <div class="rtc-side-foot">
              <div class="rtc-side-user"><button type="button" class="rtc-av-edit" onclick="openAvatarEditor_()" aria-label="Ubah foto profil" title="Ubah foto profil">${avSpan_(initials)}<span class="rtc-av-cam" aria-hidden="true"><i data-lucide="camera" class="w-3 h-3"></i></span></button><div class="min-w-0"><b>${escapeHtml(user.displayName)}</b><small>${escapeHtml(user.activeRole.toUpperCase())}</small></div></div>
              ${(window.RTC_PWA && RTC_PWA.sideLinkHtml()) || ''}
              <button onclick="openChangePasswordModal()" class="rtc-side-link"><i data-lucide="key-round" class="w-4 h-4"></i><span>Ubah Kata Sandi</span></button>
              <button onclick="logout()" class="rtc-side-link danger"><i data-lucide="log-out" class="w-4 h-4"></i><span>Keluar</span></button>
            </div>
          </aside>

          <div class="rtc-stage">
            <header class="rtc-top">
              <div class="rtc-container rtc-top-inner">
                <div class="flex items-center gap-2.5 min-w-0">
                  <button type="button" onclick="toggleSidebar()" class="rtc-iconbtn rtc-only-desktop rtc-side-toggle" aria-controls="rtc-side" aria-expanded="true" aria-label="Sembunyikan menu samping" title="Sembunyikan/tampilkan menu (Ctrl+B)"><i data-lucide="panel-left-close" class="w-5 h-5 ic-hide"></i><i data-lucide="panel-left-open" class="w-5 h-5 ic-show"></i></button>
                  <span class="rtc-logo-chip rtc-only-mobile">${logoImg}</span>
                  <div class="rtc-hello rtc-only-mobile"><small>${escapeHtml(APP_CONFIG.appName)} · ${escapeHtml(user.activeRole.toUpperCase())}</small><b>Halo, ${escapeHtml(firstName)}</b></div>
                  <div class="rtc-only-desktop min-w-0"><h1 id="rtc-page-title" class="rtc-page-title">${escapeHtml(activeItem.label)}</h1><div class="rtc-page-sub">${escapeHtml(todayLabel)}</div></div>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  ${roleBtn}
                  ${(window.RTC_PWA && RTC_PWA.installBtnHtml('hdr')) || ''}
                  <button onclick="refreshCurrentView()" class="rtc-iconbtn" title="Muat ulang data" aria-label="Muat ulang data"><i data-lucide="refresh-cw" class="w-[18px] h-[18px]"></i></button>
                  <button onclick="openAccountMenu()" class="rtc-iconbtn rtc-avatar-btn" title="Akun" aria-label="Menu akun ${escapeHtml(user.displayName)}" aria-haspopup="dialog">${avSpan_(initials)}</button>
                </div>
              </div>
              <div class="hidden md:block rtc-tabs">
                <div class="rtc-container rtc-nav-scroll flex items-center gap-1.5 overflow-x-auto" role="navigation" aria-label="Navigasi utama">
                  ${navItems.map(item => `
                    <button id="top-nav-${item.id}" data-nav="${item.id}" onclick="navigateTab('${item.id}')" class="${topNavClass(STATE.activeTab === item.id)}">
                      <i data-lucide="${item.icon}" class="w-3.5 h-3.5 shrink-0"></i><span>${escapeHtml(item.label)}</span>
                    </button>`).join('')}
                </div>
              </div>
            </header>

            <main id="main-content" class="flex-1 rtc-container rtc-main-pad rtc-dense pt-3 sm:pt-4 pb-8"></main>
          </div>

          <nav class="md:hidden rtc-bnav" aria-label="Navigasi utama">
            <div id="mobile-nav-track" class="flex items-stretch gap-1">
              ${bottomItems.map(item => `
                <button id="mob-nav-${item.id}" data-nav="${item.id}" onclick="navigateTab('${item.id}')" class="${botNavClass(STATE.activeTab === item.id)}" ${STATE.activeTab === item.id ? 'aria-current="page"' : ''}>
                  <i data-lucide="${item.icon}" class="w-5 h-5 shrink-0"></i><span>${escapeHtml(navShort_(item.label))}</span>
                </button>`).join('')}
              ${needMore ? `
                <button id="mob-nav-more" onclick="openMoreMenu()" class="${botNavClass(moreActive)}" aria-haspopup="dialog">
                  <i data-lucide="ellipsis" class="w-5 h-5 shrink-0"></i><span>Lainnya</span>
                </button>` : ''}
            </div>
          </nav>
        </div>
      `;
      STATE.moreItems = moreItems;
      refreshIcons();
      renderActiveTabContent();
      schedulePrefetch_();
      if (window.RTC_AVATAR) RTC_AVATAR.load();   // V77: foto profil (tampil dari cache perangkat, disegarkan senyap)
    }

    function updateNavActive() {
      document.querySelectorAll('[data-nav]').forEach(btn => {
        const active = btn.getAttribute('data-nav') === STATE.activeTab;
        btn.className = btn.id.indexOf('top-nav-') === 0 ? topNavClass(active) : (btn.id.indexOf('side-nav-') === 0 ? sideNavClass(active) : botNavClass(active));
        if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
      });
      const ttl = document.getElementById('rtc-page-title');
      if (ttl) { const it = getNavItemsForRole(STATE.user.activeRole).find(n => n.id === STATE.activeTab); if (it) ttl.textContent = it.label; }
      const more = document.getElementById('mob-nav-more');
      if (more) more.className = botNavClass((STATE.moreItems || []).some(i => i.id === STATE.activeTab));
      const topBtn = document.getElementById('top-nav-' + STATE.activeTab);
      if (topBtn && topBtn.scrollIntoView) topBtn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }

    function openMoreMenu() {
      const items = STATE.moreItems || [];
      openModal('Menu Lainnya', `
        <div class="grid grid-cols-1 gap-2">
          ${items.map(i => `
            <button onclick="closeModal(); navigateTab('${i.id}')" class="flex items-center gap-3 px-4 py-3 rounded-xl border ${STATE.activeTab === i.id ? 'border-sky-300 bg-sky-50 text-sky-800' : 'border-slate-200 bg-white text-slate-800'} text-sm font-semibold text-left">
              <i data-lucide="${i.icon}" class="w-5 h-5 shrink-0"></i><span>${escapeHtml(i.label)}</span>
            </button>`).join('')}
        </div>`);
    }

    /** V76: menu akun (HP & desktop) — memindahkan Ubah Sandi / Muat Ulang / Keluar dari header yang sempit (temuan review: "Halo, Li..." terpotong). */
    function avSpan_(ini) { return (window.RTC_AVATAR ? RTC_AVATAR.span(ini) : '<span class="rtc-avatar" aria-hidden="true">' + escapeHtml(ini) + '</span>'); }
    function avList_(userId, name) { return (window.RTC_AVATAR ? RTC_AVATAR.listSpan(userId, name) : ''); }
    function openAvatarEditor_() { if (window.RTC_AVATAR) RTC_AVATAR.open(); }
    function openAccountMenu() {
      const u = STATE.user; if (!u) return;
      const multi = Array.isArray(u.availableRoles) && u.availableRoles.length > 1;
      const initials = String(u.displayName || '?').trim().split(/\s+/).slice(0, 2).map(w => w.charAt(0).toUpperCase()).join('') || '?';
      openModal('Akun', `
        <div class="rtc-acct-head"><button type="button" class="rtc-av-edit rtc-av-edit-lg" onclick="closeModal(); openAvatarEditor_()" aria-label="Ubah foto profil" title="Ubah foto profil">${avSpan_(initials)}<span class="rtc-av-cam" aria-hidden="true"><i data-lucide="camera" class="w-3.5 h-3.5"></i></span></button><div class="min-w-0"><b>${escapeHtml(u.displayName)}</b><small>${escapeHtml(String(u.activeRole).toUpperCase())}</small></div></div>
        <div class="space-y-1">
          ${multi ? `<button onclick="closeModal(); openRoleSwitchModal()" class="rtc-acct-item"><i data-lucide="repeat" class="w-5 h-5"></i><span>Ganti Peran</span></button>` : ''}
          <button onclick="closeModal(); openAvatarEditor_()" class="rtc-acct-item"><i data-lucide="image-plus" class="w-5 h-5"></i><span>Ubah Foto Profil</span></button>
          <button onclick="closeModal(); refreshCurrentView()" class="rtc-acct-item"><i data-lucide="refresh-cw" class="w-5 h-5"></i><span>Muat Ulang Data</span></button>
          ${(window.RTC_NOTIFY && RTC_NOTIFY.accountItemHtml()) || ''}
          ${(window.RTC_PWA && RTC_PWA.accountItemHtml()) || ''}
          <button onclick="closeModal(); openChangePasswordModal()" class="rtc-acct-item"><i data-lucide="key-round" class="w-5 h-5"></i><span>Ubah Kata Sandi</span></button>
          <button onclick="closeModal(); logout()" class="rtc-acct-item danger"><i data-lucide="log-out" class="w-5 h-5"></i><span>Keluar</span></button>
        </div>`);
    }

    /* ---------- V80.1: SINKRON ANTAR PERANGKAT (desktop, iOS, Android) ----------
       Penyebab data berbeda antar perangkat: (1) cache baca 5-10 menit yang hanya dibuang oleh tulisan perangkat itu sendiri,
       (2) tombol "Muat ulang data" hanya ada di desktop, (3) aplikasi yang dibuka kembali dari latar belakang tidak memeriksa
       perubahan, (4) versi aplikasi/server bisa berbeda tanpa pemberitahuan. Perbaikan: cache 2 menit; muat ulang saat aplikasi
       kembali terlihat (>20 dtk di latar belakang), saat koneksi kembali, dan senyap tiap 3 menit bila pengguna sedang diam;
       tombol muat ulang tersedia di semua perangkat; peringatan bila versi server != versi aplikasi. */
    const SYNC = { hiddenAt: 0, last: Date.now() };
    function uiBusy_() {
      const bd = document.getElementById('modal-backdrop');
      if (bd && !bd.classList.contains('hidden')) return true;
      if (document.getElementById('rtc-confirm') || document.getElementById('print-sheet')) return true;
      const a = document.activeElement, tg = a && a.tagName;
      return tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT';
    }
    window.rtcUiBusy_ = uiBusy_;
    function syncResume_() {
      if (!STATE.token || !STATE.user) return;
      const away = SYNC.hiddenAt ? Date.now() - SYNC.hiddenAt : 0;
      if (away < 20000) return;
      STATE.prefetch = null; rcClear_();
      if (!uiBusy_()) renderActiveTabContent();
    }
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) { window.addEventListener(ev, function () { SYNC.last = Date.now(); }, { passive: true }); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) SYNC.hiddenAt = Date.now(); else syncResume_(); });
    window.addEventListener('pageshow', function (e) { if (e.persisted) { SYNC.hiddenAt = SYNC.hiddenAt || (Date.now() - 60000); syncResume_(); } });
    window.addEventListener('online', function () { if (STATE.token && STATE.user) { rcClear_(); if (!uiBusy_()) renderActiveTabContent(); } });
    setInterval(function () {
      if (document.hidden || !STATE.token || !STATE.user || navigator.onLine === false) return;
      if (Date.now() - SYNC.last < 45000 || uiBusy_()) return;
      const conn = (typeof navigator !== 'undefined' && navigator.connection) || {};
      if (conn.saveData) return;
      renderActiveTabContent();   // stale-while-revalidate: hanya menggambar ulang bila data di server berubah
    }, 180000);
    const VER_WARN = { shown: false };
    /* Skema V 1.0.0: penomoran lama (V98, V99) dianggap lebih tua daripada seri 1.x */
    function verNum_(v) { const m = /V\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?/i.exec(String(v || '')); if (!m) return 0; if (+m[1] >= 50) return (+m[1]) * 100 + (+(m[2] || 0)); return (+m[1]) * 10000 * 100 + (+(m[2] || 0)) * 100 + (+(m[3] || 0)); }
    function versionCheck_(srvV) {
      if (VER_WARN.shown) return;
      const c = verNum_(APP_CONFIG.appVersion), sv = verNum_(srvV);
      if (!c || !sv || Math.floor(c / 1000000) === Math.floor(sv / 1000000)) return;
      VER_WARN.shown = true;
      setTimeout(function () {
        showToast(sv < c ? 'Server masih ' + srvV + ' sedangkan aplikasi ' + APP_CONFIG.appVersion + '. Owner: tempel Kode.gs terbaru ke Apps Script lalu Deploy > Kelola deployment > Versi baru.'
                        : 'Ada versi aplikasi lebih baru (' + srvV + '). Tutup lalu buka lagi aplikasi, atau tekan Muat ulang bila muncul.', 'error');
      }, 600);
    }

    function refreshCurrentView() {
      STATE.prefetch = null;
      rcClear_();
      renderActiveTabContent();
      showToast('Memuat ulang data...', 'info');
    }

    /** V77: sidebar dapat disembunyikan/ditampilkan. Murni CSS (kelas pada <html>), tanpa render ulang & tanpa panggilan server =>
        seketika. Status diingat di perangkat (bukan data pasien). Tidak menyentuh data klinis. */
    const SIDE_KEY = 'rtc_side_hidden';
    function applySidebar_(hidden) {
      document.documentElement.classList.toggle('rtc-side-hidden', !!hidden);
      document.querySelectorAll('.rtc-side-toggle').forEach(function (b) {
        const t = hidden ? 'Tampilkan menu samping' : 'Sembunyikan menu samping';
        b.setAttribute('aria-expanded', hidden ? 'false' : 'true'); b.setAttribute('aria-label', t);
      });
    }
    function toggleSidebar(force) {
      const hidden = typeof force === 'boolean' ? force : !document.documentElement.classList.contains('rtc-side-hidden');
      applySidebar_(hidden);
      try { window.localStorage.setItem(SIDE_KEY, hidden ? '1' : '0'); } catch (e) {}
      // tampil kembali: pudar-masuk 160 ms (hanya opacity/transform, tidak memicu tata letak); dilewati bila reduced-motion
      try {
        const side = document.getElementById('rtc-side');
        const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!hidden && side && side.animate && !calm) side.animate([{ opacity: 0, transform: 'translateX(-14px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'ease-out' });
      } catch (e) {}
      try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    }
    (function wireSidebarKeys() {
      document.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'B')) {
          const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
          if (!document.querySelector('.rtc-side-toggle') || window.innerWidth < 1024) return;
          e.preventDefault(); toggleSidebar();
        }
      });
      try { applySidebar_(window.localStorage.getItem(SIDE_KEY) === '1'); } catch (e) {}
    })();

    /** V77: PREFETCH NIAT (gas-scale-turbo2 §4.4). Saat kursor/jari menyentuh menu, data menu itu diambil SEKARANG (100-300 ms
        sebelum klik selesai). Memakai kunci cache yang sama dengan tampilan, jadi klik berikutnya memakai warm-hit (0 panggilan). */
    const _intentAt = {};
    function prefetchIntent_(tabId) {
      const u = STATE.user; if (!u || !STATE.token || tabId === STATE.activeTab) return;
      if (Date.now() - (_intentAt[tabId] || 0) < 15000) return;
      const conn = (typeof navigator !== 'undefined' && navigator.connection) || {};
      if (conn.saveData || /(^|-)2g$/.test(String(conn.effectiveType || '')) || navigator.onLine === false) return;
      const all = prefetchTasks_();
      const map = { patients: 'getPatients', supervision: 'getPublicationSummaryByPatient', schedules: 'getScheduleSummaryByPatient', billing: 'getPackageSummaryByPatient' };
      const fn = map[tabId]; if (!fn) return;
      const todo = all.filter(function (t) { return t[0] === fn; });
      if (!todo.length) return;
      _intentAt[tabId] = Date.now();
      rcPrefetchBatch_(todo);
    }
    (function wireIntentPrefetch() {
      ['pointerover', 'touchstart', 'focusin'].forEach(function (ev) {
        document.addEventListener(ev, function (e) {
          const b = e.target && e.target.closest && e.target.closest('[data-nav]');
          if (b) prefetchIntent_(b.getAttribute('data-nav'));
        }, { passive: true });
      });
    })();

    function syncViewportAdaptation() {
      const w = window.innerWidth || document.documentElement.clientWidth || 390;
      const h = window.innerHeight || document.documentElement.clientHeight || 844;
      const isLandscape = w > h;
      let deviceClass = 'device-mobile-portrait';
      if (w >= 1280) deviceClass = 'device-desktop';
      else if (w >= 1024) deviceClass = 'device-laptop';
      else if (w >= 768) deviceClass = 'device-tablet';
      else if (isLandscape) deviceClass = 'device-mobile-landscape';
      document.body.dataset.deviceType = deviceClass;
      document.body.dataset.orientation = isLandscape ? 'landscape' : 'portrait';
      document.body.dataset.aspectRatio = String(Number((w / Math.max(h, 1)).toFixed(2)));
    }

    /** V82: tujuan kartu ringkasan per peran bila server belum mengirim `target` (mis. hasil cache lama). */
    function dashTargetFor_(role, idx, m) {
      if (m && m.target) return m.target;
      const map = { owner: ['patients', 'schedule', 'supervision', 'billing'], admin: ['patients', 'schedule', 'schedule', 'billing'],
        terapis: ['patients', 'schedule', 'patients', 'supervision'], wali: ['patients', 'schedule', 'patients', 'billing'] };
      return (map[role] || [])[idx] || '';
    }
    /** V82: baris ringkasan (jadwal hari ini dll.) dapat diketuk menuju halaman terkait. */
    function dashRowGo_(target) { return ` role="button" tabindex="0" onclick="dashGo_('${target}', {})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();dashGo_('${target}', {})}"`; }
    /** V79: kartu Pelayanan di dashboard menuju halaman yang memuat datanya. */
    function dashGo_(target, meta) {
      const tabs = { patients: 'patients', schedule: 'schedules', supervision: 'supervision', billing: 'billing', fees: 'fees' };
      const tab = tabs[target];
      if (!tab) return;
      if (!(getNavItemsForRole(STATE.user.activeRole) || []).some(n => n.id === tab)) return;
      if (target === 'billing') {
        const m = meta || {};
        STATE.pkgScope = Number(m.packages || 0) > 0 ? 'unpaid' : 'all';
        STATE.pkgSearch = '';
        if (STATE.pagination && STATE.pagination.pkgSummary) { STATE.pagination.pkgSummary.page = 1; STATE.pagination.pkgSummary.search = ''; }
        STATE.fold = STATE.fold || {};
        if (Number(m.charges || 0) > 0) STATE.fold.charges = true;
      }
      navigateTab(tab);
    }

    function navigateTab(tabId) {
      // V67: pindah menu mengembalikan daftar ke tampilan ringkas per pasien
      if (STATE.activeTab !== tabId) { STATE.packagePatient = null; STATE.schedulePatient = null; STATE.patientDetail = null; STATE.pubPatient = null; }
      if (STATE.activeTab === tabId && document.getElementById('main-content')) {
        window.scrollTo({ top: 0 });
        return renderActiveTabContent();
      }
      STATE.activeTab = tabId;
      if (document.getElementById('main-content') && STATE.shellRole === (STATE.user && STATE.user.activeRole)) {
        updateNavActive();
        window.scrollTo({ top: 0 });
        renderActiveTabContent();
      } else {
        renderMainShell();
      }
    }

    function openRoleSwitchModal() {
      const user = STATE.user;
      const optionsHtml = user.availableRoles.map(r => `
        <option value="${escapeHtml(r.code)}" ${r.code === user.activeRole ? 'selected' : ''}>
          ${escapeHtml(r.name)} (${escapeHtml(r.code.toUpperCase())})
        </option>
      `).join('');

      openModal('Pergantian Konteks Peran Eksplisit', `
        <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
          Sesuai kebijakan audit RTC CARE, aktivitas klinis (Terapis) dan persetujuan supervisor dipisahkan secara eksplisit dan tercatat di log audit.
        </div>
        <form onsubmit="handleSwitchRoleSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Pilih Konteks Peran Aktif</label>
            <select id="switch-role-select" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200">${optionsHtml}</select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Alasan Pergantian Konteks</label>
            <input type="text" id="switch-role-reason" required value="Menjalankan tugas sesuai kapasitas peran" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Terapkan Konteks Peran</button>
        </form>
      `);
    }

    async function handleSwitchRoleSubmit(e) {
      e.preventDefault();
      const targetRole = document.getElementById('switch-role-select').value;
      const reason = document.getElementById('switch-role-reason').value;
      const res = await callServer('switchRoleContext', { token: STATE.token, targetRole, reason });
      if (res && res.success) {
        STATE.user.activeRole = targetRole;
        STATE.activeTab = 'dashboard';
        STATE.prefetch = null;
        closeModal();
        showToast(res.message, 'success');
        renderMainShell();
      } else {
        showToast((res && res.message) || 'Gagal mengganti peran.', 'error');
      }
    }

    function renderSkeleton() {
      return `
        <div class="space-y-3 animate-pulse">
          <div class="h-24 bg-slate-200/70 rounded-xl"></div>
          <div class="h-32 bg-slate-200/70 rounded-xl"></div>
          <div class="h-32 bg-slate-200/70 rounded-xl"></div>
        </div>
      `;
    }

    async function renderActiveTabContent() {
      const container = document.getElementById('main-content');
      if (!container) return;
      const tabAtStart = STATE.activeTab;
      const myRender = bumpSeq('tab');
      const epochAtStart = RC.epoch;
      const sKey = snapKey_();
      const snapHtml = snapGet_(sKey);
      if (snapHtml) { container.innerHTML = snapHtml; container.classList.add('rtc-snap'); refreshIcons(); }
      else {
        container.classList.remove('rtc-snap');
        // V77: tanpa kedip kosong. Isi lama diredupkan; skeleton baru muncul bila data belum tiba setelah 90 ms (data dari cache = 0 ms).
        if (!container.firstElementChild || container.querySelector('.animate-pulse')) { container.innerHTML = renderSkeleton(); }
        else {
          container.classList.add('rtc-pending');
          clearTimeout(STATE._skelTimer);
          STATE._skelTimer = setTimeout(function () {
            if (container.classList.contains('rtc-pending') && !staleSeq('tab', myRender) && tabAtStart === STATE.activeTab) { container.classList.remove('rtc-pending'); container.innerHTML = renderSkeleton(); }
          }, 90);
        }
      }
      syncViewportAdaptation();

      try {
        switch (STATE.activeTab) {
          case 'dashboard': await renderDashboardView(container); break;
          case 'patients': await renderPatientsView(container); break;
          case 'schedules': await renderSchedulesView(container); break;
          case 'supervision': await renderSupervisionView(container); break;
          case 'billing': await renderBillingView(container, 'packages'); break;
          case 'fees': await renderBillingView(container, 'fees'); break;
          case 'guardian_portal': await renderGuardianPortalView(container); break;
          case 'team': await renderTeamAndAuditView(container); break;
          case 'info': await RTC_INFO.render(container); break;
          default: await renderDashboardView(container);
        }
        if (window.RTC_INFO) RTC_INFO.banner();   // V90
      } catch (err) {
        if (staleSeq('tab', myRender) || tabAtStart !== STATE.activeTab) return;
        container.classList.remove('rtc-snap', 'rtc-pending'); clearTimeout(STATE._skelTimer);
        container.innerHTML = `
          <div class="saas-card p-6 text-center space-y-3">
            <p class="text-sm font-semibold text-rose-700">Gagal memuat halaman</p>
            <p class="text-xs text-slate-500">${escapeHtml((err && err.message) || 'Periksa koneksi internet Anda.')}</p>
            <button onclick="renderActiveTabContent()" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold">Coba Lagi</button>
          </div>`;
      }
      if (staleSeq('tab', myRender) || tabAtStart !== STATE.activeTab) return;
      container.classList.remove('rtc-snap', 'rtc-pending'); clearTimeout(STATE._skelTimer);
      refreshIcons();
      makeTablesResponsive(container);
      if (epochAtStart === RC.epoch && sKey === snapKey_() && !container.querySelector('.animate-pulse')) snapSave_(sKey, container.innerHTML);
    }

    /**
     * ========================================================================
     * VIEW 1: DASHBOARD RINGKASAN SESUAI ROLE
     * ========================================================================
     */
    async function renderDashboardView(container) {
      const isOwnerCtx = !!(STATE.user && STATE.user.activeRole === 'owner');
      const dashPromise = takePrefetch('dashboard') || callServer('getDashboardSummary', { token: STATE.token });
      // V68: data cash flow Owner dimuat PARALEL dengan ringkasan pelayanan
      const cashPromise = isOwnerCtx
        ? (takePrefetch('cash') || callServer('getOwnerCashFlow', { token: STATE.token, range: String(new Date().getFullYear()) }).catch(() => null))
        : null;
      let res = await dashPromise;
      if (!res) res = await callServer('getDashboardSummary', { token: STATE.token });
      if (!res || !res.success || !res.data) {
        container.innerHTML = `<div class="saas-card p-6 text-center text-sm text-rose-600">${escapeHtml((res && res.message) || 'Gagal memuat dashboard.')}</div>`;
        return;
      }

      const d = res.data;
      let extraSection = '';
      if (d.role === 'owner') {
        await renderOwnerDashboard_(container, d, cashPromise);
        mountOrphanCard_(container);          // V86 (tidak menunggu; opsional)
        return;
      } else if ((d.role === 'admin' || d.role === 'terapis') && Array.isArray(d.todayAppointments)) {
        const assignedRows_ = (d.assignedPatients || []).map(item => `
          <button type="button" onclick="openClinicalDrawerModal(${jsq(item.enrollment_id)}, ${jsq(item.patient_name)}, ${jsq(item.service_code)})" class="rtc-prow" aria-label="Rekam klinis ${escapeHtml(item.patient_name)}">
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${escapeHtml(item.patient_name)}</span>
              <span class="block text-[11px] text-slate-500 truncate"><span class="font-mono">${escapeHtml(item.rm_number)}</span> • <span class="font-semibold text-sky-700">${escapeHtml(item.service_code)}</span> ${escapeHtml(item.service_name)}</span>
            </span>
            <span class="text-[11px] font-semibold text-sky-700 shrink-0">Rekam Klinis</span>
            <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
          </button>`);
        const assignedListHtml = (d.role === 'terapis' && Array.isArray(d.assignedPatients)) ? `
          <div class="saas-card mt-3 overflow-hidden">
            <div class="flex items-center justify-between px-3 py-2.5 border-b border-slate-100">
              <h2 class="text-xs font-bold text-slate-900">Pasien Tanggung Jawab & Rekam Klinis</h2>
              <button onclick="navigateTab('patients')" class="text-[11px] font-semibold text-sky-600">Pasien & RM →</button>
            </div>
            ${assignedRows_.length === 0 ? '<p class="text-xs text-slate-400 p-3">Belum ada penugasan enrollment aktif untuk akun terapis ini.</p>' : `<div class="rtc-plist">${cappedRowsHtml_(assignedRows_, 5)}</div>`}
          </div>
        ` : '';

        const todayRows_ = d.todayAppointments.map(a => `
          <div class="rtc-prow rtc-prow-go"${dashRowGo_('schedule')} aria-label="Buka jadwal ${escapeHtml(a.patient_name)}">
            <span class="rtc-time"><span>${escapeHtml(a.start_time)}</span><i>${escapeHtml(a.end_time)}</i></span>
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${escapeHtml(a.patient_name)}</span>
              <span class="block text-[11px] text-slate-500 truncate">${escapeHtml(a.service_code)} • ${escapeHtml(a.room_name)}${d.role === 'admin' ? ' • ' + escapeHtml(a.scheduled_therapist_name) : ''}</span>
            </span>
            ${getStatusBadge(a.status)}
          </div>`);
        extraSection = `
          <div class="saas-card mt-3 overflow-hidden">
            <div class="flex items-center justify-between px-3 py-2.5 border-b border-slate-100">
              <h2 class="text-xs font-bold text-slate-900">Jadwal Terapi Hari Ini</h2>
              <button onclick="navigateTab('schedules')" class="text-[11px] font-semibold text-sky-600">Kelola Jadwal →</button>
            </div>
            ${todayRows_.length === 0 ? '<p class="text-xs text-slate-400 p-3">Tidak ada jadwal terapi hari ini.</p>' : `<div class="rtc-plist">${cappedRowsHtml_(todayRows_, 5)}</div>`}
          </div>
          ${assignedListHtml}
        `;
      } else if (d.role === 'wali' && Array.isArray(d.children)) {
        extraSection = `
          <div class="saas-card p-3 sm:p-4 mt-3">
            <h2 class="text-sm font-bold text-slate-900 mb-3">Profil Anak & Layanan Terdaftar</h2>
            <div class="space-y-3">
              ${d.children.length === 0 ? '<p class="text-xs text-slate-400">Belum ada pasien yang ditautkan ke akun wali Anda.</p>' : d.children.map(c => {
                const enrolls = Array.isArray(c.enrollments) ? c.enrollments : [];
                return `
                  <div class="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/40 space-y-2.5">
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div class="text-sm font-bold text-slate-900">${escapeHtml(c.full_name)}</div>
                        <div class="text-xs text-slate-500">No. RM: ${escapeHtml(c.rm_number)} • Lahir: ${escapeHtml(c.birth_date)}</div>
                      </div>
                      <button onclick="navigateTab('patients')" class="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold rounded-lg self-start sm:self-auto">
                        Semua Laporan
                      </button>
                    </div>
                    <div class="space-y-1.5">
                      ${enrolls.length === 0
                        ? '<div class="text-xs text-slate-400">Belum ada enrollment layanan aktif.</div>'
                        : enrolls.map(en => `
                          <div class="p-2.5 rounded-lg bg-white border border-slate-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div class="text-xs">
                              <span class="px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-bold text-[11px] mr-1.5">${escapeHtml(en.service_code)}</span>
                              <span class="font-semibold text-slate-800">${escapeHtml(en.service_name)}</span>
                              <span class="text-slate-500"> • Terapis Utama: <strong>${escapeHtml(en.primary_therapist_name || 'Belum Ditentukan')}</strong></span>
                              <div class="mt-1">${en.package_has
                                ? `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border ${Number(en.package_remaining_sessions) > 0 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}">Paket berjalan: terpakai ${en.package_used_sessions !== undefined ? Number(en.package_used_sessions) || 0 : Math.max(0, (Number(en.package_total_sessions) || 0) - (Number(en.package_remaining_sessions) || 0))}/${Number(en.package_total_sessions) || 0} sesi${Number(en.package_remaining_sessions) > 0 ? '' : ' • habis'}</span>`
                                : '<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border bg-slate-50 text-slate-500 border-slate-200">Belum ada paket aktif</span>'}</div>
                            </div>
                            <button onclick="openClinicalDrawerModal(${jsq(en.enrollment_id)}, ${jsq(c.full_name)}, ${jsq(en.service_code)})"
                              class="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold self-start sm:self-auto">
                              Baca Laporan
                            </button>
                          </div>
                        `).join('')}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }

      const kpiStyles = [
        { bg: '#e8edf3', fg: '#0f172a', icon: 'users' },
        { bg: '#d1fae5', fg: '#047857', icon: 'calendar-check' },
        { bg: '#fef3c7', fg: '#b45309', icon: 'clipboard-check' },
        { bg: '#e0f2fe', fg: '#0369a1', icon: 'wallet' }
      ];
      const metricsHtml = Array.isArray(d.metrics) ? d.metrics.map((m0, idx) => {
        const st = kpiStyles[idx % kpiStyles.length];
        const m = Object.assign({}, m0, { target: dashTargetFor_(d.role, idx, m0) });
        const goTarget_ = m.target ? ` role="button" tabindex="0" data-go="${escapeHtml(m.target)}" aria-label="${escapeHtml(m.label)}: buka halaman terkait" onclick="dashGo_('${escapeHtml(m.target)}', ${escapeHtml(JSON.stringify(m.meta || {}))})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();dashGo_('${escapeHtml(m.target)}', ${escapeHtml(JSON.stringify(m.meta || {}))})}"` : '';
        return `
          <div class="saas-card rtc-kpi-card rtc-kpi${m.target ? ' rtc-kpi-click' : ''}" style="--kpi-bg:${st.bg};--kpi-fg:${st.fg};"${goTarget_}>
            <span class="rtc-kpi-ico"><i data-lucide="${st.icon}" class="w-5 h-5"></i></span>
            <div class="rtc-kpi-val">${escapeHtml(m.value)}</div>
            <div class="rtc-kpi-label">${escapeHtml(m.label)}</div>
            <div class="rtc-kpi-sub">${escapeHtml(m.sub)}</div>
          </div>
        `;
      }).join('') : '';

      container.innerHTML = `
        <div class="rtc-section-head">
          <div>
            <h1 class="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">Dashboard ${escapeHtml(d.role.toUpperCase())}</h1>
            <p class="hidden lg:block text-xs text-slate-500 mt-0.5">Ringkasan operasional, jadwal terapi, dan layanan terpadu RTC CARE</p>
          </div>
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-200 text-[11px] font-semibold text-slate-600">
            <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
            <span>Sistem Aktif</span>
          </span>
        </div>
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">${metricsHtml}</div>
        ${extraSection}
      `;
      if (d.role === 'admin') mountOrphanCard_(container);   // V86
    }

    /**
     * ========================================================================
     * VIEW 2: PASIEN, ENROLLMENT LAYANAN (TW/SI/OT) & REKAM MEDIS / LAPORAN
     * ========================================================================
     */
    /**
     * ========================================================================
     * V70 — REKAM LAMA (PASIEN PINDAHAN HARD COPY): penanda asal, panel, ringkasan ringkas
     * Opsional & tidak pernah memblokir pelayanan. Tampil bila ada, netral bila kosong.
     * ========================================================================
     */
    function legacyOriginBadge_(en) {
      return (en && en.record_origin === 'LEGACY')
        ? '<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold border bg-violet-50 text-violet-700 border-violet-200">Pasien Lama</span>'
        : '';
    }
    function legacySafeUrl_(u) {
      const s = String(u || '').trim();
      return /^https:\/\/(drive|docs)\.google\.com\/[^\s<>"']+$/i.test(s) ? s : '';
    }
    function legacyApprovalBadge_(sum) {
      return sum && sum.approved
        ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">Disahkan</span>'
        : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">Belum disahkan</span>';
    }
    function legacyFilesListHtml_(files) {
      if (!files || !files.length) return '';
      return '<ul class="space-y-1">' + files.map(f => {
        const url = legacySafeUrl_(f.drive_url);
        const label = escapeHtml(f.title || 'Dokumen');
        const link = f.storage_type === 'UPLOAD'
          ? `<button type="button" data-id="${escapeHtml(f.id)}" onclick="legacyOpenFile_(this.dataset.id)" class="text-sky-700 font-semibold hover:underline text-left">${label}</button>`
          : (url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="text-sky-700 font-semibold hover:underline">${label}</a>` : label);
        return `<li class="text-[11px] text-slate-700"><span class="inline-block px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold mr-1">${escapeHtml(f.doc_type_label || 'Lainnya')}</span>${link}${f.doc_date ? ' <span class="text-slate-400">• ' + escapeHtml(f.doc_date) + '</span>' : ''}</li>`;
      }).join('') + '</ul>';
    }
    function legacySummaryFieldsHtml_(sum) {
      const row = (label, val) => String(val || '').trim()
        ? `<div><div class="text-[10px] font-bold uppercase text-slate-500">${label}</div><div class="rtc-preserve-text text-xs text-slate-800">${formatMultilineHtml(val)}</div></div>` : '';
      return [
        row('Diagnosis / kondisi utama', sum.diagnosis),
        row('Hasil asesmen terakhir', sum.assessment_summary),
        row('Target / tujuan terapi saat ini', sum.therapy_goals),
        row('Evaluasi / perkembangan terakhir' + (sum.last_evaluation_date ? ' (' + escapeHtml(sum.last_evaluation_date) + ')' : ''), sum.last_evaluation),
        row('Catatan penting untuk terapis', sum.therapist_notes)
      ].join('');
    }
    /** Ringkasan ringkas rekam lama (di drawer & atas form catatan sesi). Kosong untuk Pasien Baru tanpa isi. */
    function legacyCompactHtml_(rec, opts) {
      opts = opts || {};
      if (!rec || (!rec.is_legacy && !rec.has_content)) return '';
      const head = `<div class="flex flex-wrap items-center gap-1.5"><span class="text-[11px] font-bold text-violet-900">Rekam Lama (pindahan hard copy)</span>${rec.summary ? legacyApprovalBadge_(rec.summary) : ''}${rec.files.length ? `<span class="text-[10px] text-slate-500">${rec.files.length} berkas scan</span>` : ''}</div>`;
      if (!rec.has_content) {
        return `<div class="px-3 py-2 rounded-xl bg-violet-50/60 border border-violet-200 space-y-0.5">${head}<div class="text-[11px] text-slate-500">Belum ada rekam lama.</div></div>`;
      }
      const sumHtml = rec.summary ? `<div class="space-y-1.5">${legacySummaryFieldsHtml_(rec.summary)}<div class="text-[10px] text-slate-400">Sumber: ${escapeHtml(rec.summary.source_note || 'Hard copy')}${rec.summary.source_doc_date ? ' • dokumen ' + escapeHtml(rec.summary.source_doc_date) : ''} • diinput ${escapeHtml(rec.summary.input_by_name || '-')}</div></div>` : '';
      return `<details ${opts.open ? 'open' : ''} class="px-3 py-2 rounded-xl bg-violet-50/60 border border-violet-200"><summary class="cursor-pointer list-none">${head}</summary><div class="mt-2 space-y-2 max-h-56 overflow-y-auto pr-1">${sumHtml}${legacyFilesListHtml_(rec.files)}</div></details>`;
    }

    async function openLegacyRecordModal(enrollmentId, patientName, serviceCode, fromDrawer) {
      window.__LEG = { enrollmentId: enrollmentId, patientName: patientName || '', serviceCode: serviceCode || '', fromDrawer: !!fromDrawer, rec: null, view: 'list', editId: '' };
      openModal(`Rekam Lama ${serviceCode || ''} — ${patientName || ''}`, '<div class="py-6 text-center text-xs text-slate-400">Memuat rekam lama...</div>', { size: 'lg' });
      const res = await callServer('getLegacyRecord', { token: STATE.token, enrollment_id: enrollmentId });
      if (!res || !res.success || !res.data) {
        document.getElementById('modal-body').innerHTML = `<p class="text-xs text-rose-600">${escapeHtml((res && res.message) || 'Gagal memuat rekam lama.')}</p>`;
        return;
      }
      window.__LEG.rec = res.data;
      renderLegacyPanel_();
    }
    function legacyShow_(view, id) { if (!window.__LEG) return; window.__LEG.view = view; window.__LEG.editId = id || ''; renderLegacyPanel_(); }
    function legacyShowFile_(mode) { if (!window.__LEG) return; window.__LEG.mode = mode === 'link' ? 'link' : 'upload'; legacyShow_('file'); }
    function legacyApplyRec_(rec) {
      const L = window.__LEG; if (!L) return;
      L.rec = rec; L.view = 'list'; L.editId = '';
      STATE.legacyRec = STATE.legacyRec || {}; STATE.legacyRec[L.enrollmentId] = rec;
      if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
      renderLegacyPanel_();
    }
    function legacyBackBtn_(toList) {
      return `<button type="button" onclick="legacyShow_('list')" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"><i data-lucide="arrow-left" class="w-3.5 h-3.5"></i><span>Kembali ke Rekam Lama</span></button>`;
    }
    function renderLegacyPanel_() {
      const L = window.__LEG; if (!L || !L.rec) return;
      const rec = L.rec, perm = rec.permissions || {};
      const body = document.getElementById('modal-body'); if (!body) return;
      let html = '';
      const lbl = 'block text-xs font-semibold text-slate-700 mb-1';
      const inp = 'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 bg-white';
      if (L.view === 'file') {
        const f = L.editId ? (rec.files.find(x => String(x.id) === String(L.editId)) || {}) : {};
        const isUp = f.storage_type === 'UPLOAD';
        const today = wibTodayYmd_();
        const mode = L.mode === 'link' ? 'link' : 'upload';
        const maxTxt = legacyFmtSize_(rec.upload_max_bytes || 5242880);
        const modeHtml = L.editId ? '' : `<div class="flex flex-wrap gap-3">
              <label class="inline-flex items-center gap-1.5 text-xs"><input type="radio" name="lg-mode" value="upload" ${mode === 'upload' ? 'checked' : ''} onchange="legacyModeChange_()" /> Unggah Berkas</label>
              <label class="inline-flex items-center gap-1.5 text-xs"><input type="radio" name="lg-mode" value="link" ${mode === 'link' ? 'checked' : ''} onchange="legacyModeChange_()" /> Tambah Tautan Drive</label></div>`;
        const upBlock = L.editId ? '' : `<div id="lg-up-wrap" class="${mode === 'upload' ? '' : 'hidden'}"><label class="${lbl}">Berkas (PDF atau foto) *</label>
              <input type="file" id="lg-file" accept="application/pdf,image/*,.heic,.heif" class="${inp}" />
              <p class="text-[11px] text-slate-500 mt-1">PDF, JPG, PNG, WebP, atau HEIC. Foto dikompres otomatis di perangkat; maksimal ${escapeHtml(maxTxt)} per berkas. Berkas disimpan di folder Drive klinik dan dibuka lewat aplikasi (hanya yang berhak).</p>
              <p id="lg-up-status" class="text-[11px] text-sky-700 mt-1"></p></div>`;
        const linkBlock = (L.editId && isUp) ? '' : `<div id="lg-link-wrap" class="${(L.editId || mode === 'link') ? '' : 'hidden'}"><label class="${lbl}">Tautan Google Drive *</label><input id="lg-url" maxlength="500" inputmode="url" value="${escapeHtml(f.drive_url || '')}" placeholder="https://drive.google.com/..." class="${inp}" />
              <p class="text-[11px] text-slate-500 mt-1">Hanya tautan yang disimpan; berkas tetap di Drive (pastikan folder bersifat privat).</p></div>`;
        html = `<div class="space-y-3">${legacyBackBtn_()}
          <div class="text-sm font-bold text-slate-900">${L.editId ? (isUp ? 'Ubah Keterangan Berkas' : 'Ubah Keterangan Tautan Arsip') : 'Tambah Arsip Scan'}</div>
          ${L.editId && isUp ? `<div class="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">Berkas: <strong>${escapeHtml(f.file_name || '-')}</strong> (${legacyFmtSize_(f.size_bytes)}). Isi berkas tidak dapat diubah; hapus lalu unggah ulang bila perlu.</div>` : ''}
          <form onsubmit="handleLegacyFileSubmit(event)" class="space-y-3">
            ${modeHtml}
            <div><label class="${lbl}">Jenis Dokumen *</label><select id="lg-type" class="${inp}">${(rec.doc_types || []).map(t => `<option value="${escapeHtml(t.code)}" ${f.doc_type === t.code ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}</select></div>
            <div><label class="${lbl}">Judul / Keterangan Singkat *</label><input id="lg-title" required maxlength="300" value="${escapeHtml(f.title || '')}" placeholder="Contoh: Asesmen awal TW 2024 (scan 3 halaman)" class="${inp}" /></div>
            <div><label class="${lbl}">Tanggal Dokumen Asli (opsional)</label><input type="date" id="lg-date" max="${today}" value="${escapeHtml(f.doc_date || '')}" class="${inp}" /></div>
            ${upBlock}${linkBlock}
            <button type="submit" id="btn-lg-file" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">${L.editId ? 'Simpan Perubahan' : (mode === 'upload' ? 'Unggah Berkas' : 'Tambah Tautan')}</button>
          </form></div>`;
      } else if (L.view === 'summary') {
        const s = rec.summary || {};
        const ta = (id, label, val, ph) => `<div><label class="${lbl}">${label}</label><textarea id="${id}" rows="3" maxlength="4000" placeholder="${ph || ''}" class="${inp}">${escapeHtml(val || '')}</textarea></div>`;
        const today = wibTodayYmd_();
        html = `<div class="space-y-3">${legacyBackBtn_()}
          <div class="text-sm font-bold text-slate-900">Ringkasan Klinis Terakhir</div>
          <div class="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">Semua bagian opsional (isi yang tersedia saja). Satu ringkasan per layanan; menyimpan akan memperbarui ringkasan sebelumnya.</div>
          <form onsubmit="handleLegacySummarySubmit(event)" class="space-y-3">
            ${ta('lg-diag', 'Diagnosis / Kondisi Utama', s.diagnosis)}
            ${ta('lg-asm', 'Ringkasan Hasil Asesmen Terakhir', s.assessment_summary)}
            ${ta('lg-goal', 'Target / Tujuan Terapi Saat Ini', s.therapy_goals)}
            ${ta('lg-eval', 'Evaluasi / Perkembangan Terakhir', s.last_evaluation)}
            <div><label class="${lbl}">Tanggal Evaluasi Terakhir</label><input type="date" id="lg-evdate" max="${today}" value="${escapeHtml(s.last_evaluation_date || '')}" class="${inp}" /></div>
            ${ta('lg-notes', 'Catatan Penting untuk Terapis', s.therapist_notes, 'Hal yang perlu diperhatikan saat sesi')}
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div><label class="${lbl}">Sumber</label><input id="lg-src" maxlength="300" value="${escapeHtml(s.source_note || 'Hard copy')}" class="${inp}" /></div>
              <div><label class="${lbl}">Tanggal Dokumen Sumber</label><input type="date" id="lg-srcdate" max="${today}" value="${escapeHtml(s.source_doc_date || '')}" class="${inp}" /></div>
            </div>
            ${perm.can_change_origin ? `<label class="inline-flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" id="lg-approve" ${s.approved ? 'checked' : ''} /> Sahkan ringkasan ini (Owner)</label>` : ''}
            <button type="submit" id="btn-lg-sum" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Ringkasan</button>
          </form></div>`;
      } else if (L.view === 'carry') {
        html = legacyCarryFormHtml_(rec);
      } else if (L.view === 'origin') {
        html = `<div class="space-y-3">${legacyBackBtn_()}
          <div class="text-sm font-bold text-slate-900">Koreksi Penanda Asal Pasien (Owner)</div>
          <form onsubmit="handleLegacyOriginSubmit(event)" class="space-y-3">
            <div><label class="${lbl}">Asal Layanan Ini *</label><select id="lg-origin" class="${inp}">
              <option value="NEW" ${rec.is_legacy ? '' : 'selected'}>Pasien Baru (alur: pendaftaran → asesmen awal → terapi)</option>
              <option value="LEGACY" ${rec.is_legacy ? 'selected' : ''}>Pasien Lama (pindahan hard copy; tanpa asesmen digital wajib)</option></select></div>
            <div><label class="${lbl}">Alasan Perubahan * (dicatat di audit)</label><input id="lg-reason" required maxlength="300" class="${inp}" /></div>
            <button type="submit" id="btn-lg-origin" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Perubahan Asal</button>
          </form></div>`;
      } else {
        const sum = rec.summary;
        const filesHtml = rec.files.length === 0
          ? '<p class="text-xs text-slate-400">Belum ada arsip scan.</p>'
          : '<div class="space-y-1.5">' + rec.files.map(f => {
              const url = legacySafeUrl_(f.drive_url);
              const isUp = f.storage_type === 'UPLOAD';
              const titleHtml = isUp
                ? `<button type="button" data-id="${escapeHtml(f.id)}" onclick="legacyOpenFile_(this.dataset.id)" class="font-semibold text-sky-700 hover:underline text-left">${escapeHtml(f.title)}</button>`
                : (url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="font-semibold text-sky-700 hover:underline">${escapeHtml(f.title)}</a>` : `<span class="font-semibold">${escapeHtml(f.title)}</span>`);
              return `<div class="p-2.5 rounded-xl border border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
                <div class="min-w-0 text-xs"><span class="inline-block px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold mr-1">${escapeHtml(f.doc_type_label)}</span>
                  ${titleHtml}
                  <div class="text-[10px] text-slate-400">${isUp ? 'Berkas ' + escapeHtml(f.file_name || '') + ' (' + legacyFmtSize_(f.size_bytes) + ') • ' : ''}${f.doc_date ? 'Dokumen ' + escapeHtml(f.doc_date) + ' • ' : ''}ditambahkan ${escapeHtml(f.created_by_name)}</div></div>
                ${isUp ? `<div class="flex gap-1.5 shrink-0"><button type="button" data-id="${escapeHtml(f.id)}" onclick="legacyOpenFile_(this.dataset.id)" class="px-2 py-1 rounded-lg border border-sky-200 bg-sky-50 text-[11px] font-semibold text-sky-700">Buka</button><button type="button" data-id="${escapeHtml(f.id)}" onclick="legacyOpenFile_(this.dataset.id, 'download')" class="px-2 py-1 rounded-lg border border-slate-300 text-[11px] font-semibold text-slate-700">Unduh</button></div>` : ''}
                ${perm.can_manage_files ? `<div class="flex gap-1.5 shrink-0"><button type="button" data-id="${escapeHtml(f.id)}" onclick="legacyShow_('file', this.dataset.id)" class="px-2 py-1 rounded-lg border border-slate-300 text-[11px] font-semibold text-slate-700">Ubah</button><button type="button" data-id="${escapeHtml(f.id)}" onclick="handleLegacyFileDelete(this.dataset.id)" class="px-2 py-1 rounded-lg border border-rose-200 bg-rose-50 text-[11px] font-semibold text-rose-700">Hapus</button></div>` : ''}
              </div>`;
            }).join('') + '</div>';
        const sumHtml = sum
          ? `<div class="p-3 rounded-xl border border-slate-200 bg-white space-y-2">${legacySummaryFieldsHtml_(sum)}<div class="text-[10px] text-slate-400">Sumber: ${escapeHtml(sum.source_note)}${sum.source_doc_date ? ' • dokumen ' + escapeHtml(sum.source_doc_date) : ''} • diinput ${escapeHtml(sum.input_by_name)} • diperbarui ${escapeHtml(fmtWibShort_(sum.updated_at))}${sum.approved ? ' • disahkan ' + escapeHtml(sum.approved_by_name) : ''}</div></div>`
          : '<p class="text-xs text-slate-400">Belum ada ringkasan klinis terakhir.</p>';
        html = `<div class="space-y-4">
          ${L.fromDrawer ? `<button type="button" onclick="openClinicalDrawerModal(${jsq(L.enrollmentId)}, ${jsq(L.patientName)}, ${jsq(L.serviceCode)})" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"><i data-lucide="arrow-left" class="w-3.5 h-3.5"></i><span>Kembali ke Rekam Klinis</span></button>` : ''}
          <div class="flex flex-wrap items-center gap-2"><span class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border ${rec.is_legacy ? 'bg-violet-50 text-violet-700 border-violet-200' : 'bg-slate-50 text-slate-600 border-slate-200'}">${rec.is_legacy ? 'Pasien Lama (pindahan hard copy)' : 'Pasien Baru'}</span>
            ${perm.can_change_origin ? '<button type="button" onclick="legacyShow_(\'origin\')" class="text-[11px] font-semibold text-sky-700 hover:underline">Koreksi asal</button>' : ''}</div>
          ${!rec.is_legacy ? '<div class="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">Layanan ini berasal dari Pasien Baru sehingga rekam lama tidak digunakan.</div>' : ''}
          ${legacyCarryoverCardHtml_(rec)}
          <div class="space-y-2"><div class="flex items-center justify-between gap-2"><div class="text-xs font-bold text-slate-900">Ringkasan Klinis Terakhir ${sum ? legacyApprovalBadge_(sum) : ''}</div>
            <div class="flex gap-1.5">${perm.can_edit_summary ? `<button type="button" onclick="legacyShow_('summary')" class="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold">${sum ? 'Ubah' : '+ Isi Ringkasan'}</button>` : ''}
            ${perm.can_approve ? `<button type="button" onclick="handleLegacyApprove(${sum && sum.approved ? 'false' : 'true'})" class="px-2.5 py-1 rounded-lg border ${sum && sum.approved ? 'border-slate-300 text-slate-700' : 'border-emerald-300 bg-emerald-50 text-emerald-800'} text-[11px] font-semibold">${sum && sum.approved ? 'Cabut Pengesahan' : 'Sahkan'}</button>` : ''}</div></div>${sumHtml}</div>
          <div class="space-y-2"><div class="flex items-center justify-between gap-2"><div class="text-xs font-bold text-slate-900">Arsip Scan (Berkas & Tautan) <span class="font-normal text-slate-400">${rec.files.length}</span></div>
            ${perm.can_manage_files ? '<div class="flex gap-1.5"><button type="button" onclick="legacyShowFile_(\'upload\')" class="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold">+ Unggah Berkas</button><button type="button" onclick="legacyShowFile_(\'link\')" class="px-2.5 py-1 rounded-lg border border-sky-300 text-sky-700 text-[11px] font-semibold">+ Tambah Tautan</button></div>' : ''}</div>${filesHtml}</div>
        </div>`;
      }
      body.innerHTML = html;
      body.scrollTop = 0;
      if (L.view === 'carry') legacyCarryPkgChange_();
      try { refreshIcons(); } catch (e) { /* abaikan */ }
    }
    function legacyVal_(id) { const el = document.getElementById(id); return el ? el.value : ''; }
    async function handleLegacyFileSubmit(e) {
      e.preventDefault();
      const L = window.__LEG; const btn = document.getElementById('btn-lg-file'); if (btn) btn.disabled = true;
      const st = document.getElementById('lg-up-status');
      const base = { token: STATE.token, doc_type: legacyVal_('lg-type'), title: legacyVal_('lg-title'), doc_date: legacyVal_('lg-date') };
      let res;
      if (L.editId) {
        const lu = document.getElementById('lg-url');
        res = await callServer('updateLegacyRecordFile', Object.assign(base, { file_id: L.editId, drive_url: lu ? lu.value : '' }));
      } else {
        const fi = document.getElementById('lg-file'); const file = fi && fi.files && fi.files[0];
        const url = String(legacyVal_('lg-url')).trim();
        if (file) {
          try {
            if (st) st.textContent = 'Menyiapkan berkas...';
            const prep = await legacyPrepareUpload_(file, L.rec && L.rec.upload_max_bytes);
            if (st) st.textContent = 'Mengunggah ' + legacyFmtSize_(prep.size) + '... jangan tutup halaman.';
            res = await callServer('uploadLegacyRecordFile', Object.assign(base, { enrollment_id: L.enrollmentId, file_name: prep.file_name, mime_type: prep.mime_type, data_base64: prep.data_base64 }), { timeout: 180000 });
          } catch (err) {
            if (st) st.textContent = '';
            showToast((err && err.message) || 'Gagal menyiapkan berkas.', 'error'); if (btn) btn.disabled = false; return;
          }
        } else if (url) {
          res = await callServer('addLegacyRecordFile', Object.assign(base, { enrollment_id: L.enrollmentId, drive_url: url }));
        } else {
          showToast('Pilih berkas untuk diunggah, atau isi tautan Google Drive.', 'error'); if (btn) btn.disabled = false; return;
        }
      }
      if (res && res.success) { showToast(res.message, 'success'); legacyApplyRec_(res.data); }
      else { if (st) st.textContent = ''; showToast((res && res.message) || 'Gagal menyimpan berkas.', 'error'); if (btn) btn.disabled = false; }
    }
    async function handleLegacyFileDelete(fileId) {
      if (!(await confirmDialog('Hapus arsip ini dari daftar? Berkas fisik di Google Drive tidak ikut terhapus (jejak rekam medis).'))) return;
      const res = await callServer('deleteLegacyRecordFile', { token: STATE.token, file_id: fileId });
      if (res && res.success) { showToast(res.message, 'success'); legacyApplyRec_(res.data); }
      else showToast((res && res.message) || 'Gagal menghapus tautan.', 'error');
    }
    async function handleLegacySummarySubmit(e) {
      e.preventDefault();
      const L = window.__LEG; const btn = document.getElementById('btn-lg-sum'); if (btn) btn.disabled = true;
      const ap = document.getElementById('lg-approve');
      const res = await callServer('saveLegacyClinicalSummary', {
        token: STATE.token, enrollment_id: L.enrollmentId,
        diagnosis: legacyVal_('lg-diag'), assessment_summary: legacyVal_('lg-asm'), therapy_goals: legacyVal_('lg-goal'),
        last_evaluation: legacyVal_('lg-eval'), last_evaluation_date: legacyVal_('lg-evdate'), therapist_notes: legacyVal_('lg-notes'),
        source_note: legacyVal_('lg-src'), source_doc_date: legacyVal_('lg-srcdate'), approve: !!(ap && ap.checked)
      });
      if (res && res.success) { showToast(res.message, 'success'); legacyApplyRec_(res.data); }
      else { showToast((res && res.message) || 'Gagal menyimpan ringkasan.', 'error'); if (btn) btn.disabled = false; }
    }
    async function handleLegacyApprove(approve) {
      const L = window.__LEG;
      const res = await callServer('approveLegacyClinicalSummary', { token: STATE.token, enrollment_id: L.enrollmentId, approve: !!approve });
      if (res && res.success) { showToast(res.message, 'success'); legacyApplyRec_(res.data); }
      else showToast((res && res.message) || 'Gagal memproses pengesahan.', 'error');
    }
    async function handleLegacyOriginSubmit(e) {
      e.preventDefault();
      const L = window.__LEG; const btn = document.getElementById('btn-lg-origin'); if (btn) btn.disabled = true;
      const res = await callServer('setEnrollmentRecordOrigin', { token: STATE.token, enrollment_id: L.enrollmentId, record_origin: legacyVal_('lg-origin'), reason: legacyVal_('lg-reason') });
      if (res && res.success) {
        showToast(res.message, 'success'); legacyApplyRec_(res.data);
        try { await renderActiveTabContent(); } catch (err) { /* abaikan */ }
      } else { showToast((res && res.message) || 'Gagal mengubah penanda asal.', 'error'); if (btn) btn.disabled = false; }
    }
    function syncPatientOriginUi_() {
      const lg = (document.querySelector('input[name="pt-origin"]:checked') || {}).value === 'LEGACY';
      const w = document.getElementById('pt-regfee-wrap'); if (w) w.classList.toggle('hidden', lg);
      const n = document.getElementById('pt-origin-note'); if (n) n.classList.toggle('hidden', !lg);
      const b = document.getElementById('btn-save-pt');
      if (b) b.textContent = lg ? 'Simpan & Terbitkan No. RM (Pasien Lama)' : 'Simpan, Terbitkan No. RM & Tagihan Pendaftaran';
      if (typeof syncRegCarry_ === 'function') syncRegCarry_();
    }

    /**
     * ========================================================================
     * V71 — UNGGAH BERKAS REKAM LAMA, SALDO AWAL PAKET (PAKET BERJALAN PINDAHAN), form pendaftaran
     * Berkas dibuka LEWAT APLIKASI (server membaca Drive); folder Drive tidak dibagikan.
     * ========================================================================
     */
    function legacyFmtRp_(n) { return 'Rp ' + (Number(n) || 0).toLocaleString('id-ID'); }
    function legacyFmtSize_(b) { b = Number(b) || 0; return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
    function legacyFindFile_(id) {
      const L = window.__LEG; if (!L || !L.rec || !L.rec.files) return null;
      return L.rec.files.find(f => String(f.id) === String(id)) || null;
    }
    /** Kartu "Paket Berjalan (Saldo Awal)" di panel Rekam Lama (hanya enrollment Pasien Lama). */
    function legacyCarryoverCardHtml_(rec) {
      if (!rec || !rec.is_legacy) return '';
      const perm = rec.permissions || {}, c = rec.carryover || null;
      const head = '<div class="text-xs font-bold text-slate-900">Paket Berjalan (Saldo Awal)</div>';
      if (!c) {
        return `<div class="space-y-1.5 p-3 rounded-xl border border-slate-200 bg-white"><div class="flex items-center justify-between gap-2">${head}${perm.can_create_carryover ? '<button type="button" onclick="legacyShow_(\'carry\')" class="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold">+ Buat Saldo Awal</button>' : ''}</div>
          <p class="text-[11px] text-slate-500">Belum ada saldo awal. Isi bila pasien membawa paket yang masih berjalan di hard copy (contoh: paket 4x, sudah terpakai 2x). Tanpa saldo awal, pasien membeli paket seperti biasa.</p></div>`;
      }
      const val = (c.value_remaining_estimate !== undefined)
        ? `<div class="text-[11px] text-slate-600">Nilai sisa paket: <strong>${legacyFmtRp_(c.value_remaining_estimate)}</strong> <span class="text-slate-400">(estimasi tarif katalog ${legacyFmtRp_(c.unit_value_estimate)}/sesi; hanya informasi, bukan pendapatan/kas)</span></div>` : '';
      return `<div class="space-y-1.5 p-3 rounded-xl border border-violet-200 bg-violet-50/40">
        <div class="flex items-center justify-between gap-2">${head}<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold border bg-violet-50 text-violet-700 border-violet-200">Pindahan</span></div>
        <div class="text-xs text-slate-800"><strong>${escapeHtml(c.package_name)}</strong> <span class="font-mono text-[10px] text-slate-400">${escapeHtml(c.purchase_code)}</span></div>
        <div class="text-xs text-slate-700">Terpakai <strong>${Number(c.used)}</strong> dari ${Number(c.total)} sesi • Sisa <strong class="${c.remaining <= 0 ? 'text-rose-600' : 'text-emerald-700'}">${Number(c.remaining)}</strong> sesi <span class="text-slate-400">(sisa terpotong otomatis saat sesi selesai)</span></div>
        ${val}
        <div class="text-[10px] text-slate-400">Terpakai saat pindah: ${Number(c.carryover_used)} sesi${c.note ? ' • ' + escapeHtml(c.note) : ''} • dibuat ${escapeHtml(c.created_by_name || '-')} ${escapeHtml(wibDateOnly_(c.created_at))}</div>
        ${perm.can_modify_carryover ? '<div class="flex gap-1.5 pt-1"><button type="button" onclick="legacyShow_(\'carry\')" class="px-2 py-1 rounded-lg border border-slate-300 text-[11px] font-semibold text-slate-700">Ubah</button><button type="button" onclick="handleLegacyCarryDelete()" class="px-2 py-1 rounded-lg border border-rose-200 bg-rose-50 text-[11px] font-semibold text-rose-700">Hapus</button></div>' : ''}
      </div>`;
    }
    function legacyCarryFormHtml_(rec) {
      const c = rec.carryover || null, pk = rec.carryover_packages || [];
      const lbl = 'block text-xs font-semibold text-slate-700 mb-1', inp = 'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 bg-white';
      const real = c ? (Number(c.used) - Number(c.carryover_used)) : 0;
      const selId = c ? String(c.package_id) : '';
      const cur = pk.find(p => String(p.id) === selId) || pk[0] || { session_count: 4 };
      const total = c && !pk.some(p => String(p.id) === selId) ? Number(c.total) : Number(cur.session_count);
      const usedOpts = Array.from({ length: Math.max(1, total) }, (_, i) => `<option value="${i}" ${c && Number(c.carryover_used) === i ? 'selected' : ''}>${i} sesi</option>`).join('');
      const opts = pk.length === 0 ? '<option value="">Tidak ada paket 4x aktif di katalog</option>' : pk.map(p => `<option value="${escapeHtml(p.id)}" data-count="${Number(p.session_count)}" data-price="${Number(p.price)}" ${String(p.id) === selId ? 'selected' : ''}>${escapeHtml(p.name)} — ${legacyFmtRp_(p.price)}</option>`).join('');
      return `<div class="space-y-3">${legacyBackBtn_()}
        <div class="text-sm font-bold text-slate-900">${c ? 'Ubah Saldo Awal Paket (Owner)' : 'Buat Saldo Awal Paket'}</div>
        <div class="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">Saldo awal = <strong>sisa sesi</strong> paket yang masih berjalan di hard copy. Hanya paket 4x. Tidak ditagih, tidak membuat pendapatan, dan tidak ada fee terapis untuk sesi yang sudah terpakai sebelum pindah.</div>
        <form onsubmit="handleLegacyCarrySubmit(event)" class="space-y-3">
          <div><label class="${lbl}">Paket Katalog *</label><select id="lg-cpkg" onchange="legacyCarryPkgChange_()" class="${inp}" ${real > 0 ? 'disabled' : ''}>${opts}</select>${real > 0 ? '<p class="text-[11px] text-amber-700 mt-1">Paket tidak dapat diganti karena sudah ada sesi yang terpotong di aplikasi.</p>' : ''}</div>
          <div><label class="${lbl}">Sesi yang Sudah Terpakai Sebelum Pindah *</label><select id="lg-cused" onchange="legacyCarryPkgChange_()" class="${inp}">${usedOpts}</select>
            <p id="lg-cinfo" class="text-[11px] text-slate-500 mt-1"></p></div>
          <div><label class="${lbl}">Catatan (opsional)</label><input id="lg-cnote" maxlength="300" value="${escapeHtml(c ? c.note : '')}" placeholder="Contoh: paket 4x, tercatat di buku hlm 3" class="${inp}" /></div>
          <button type="submit" id="btn-lg-carry" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">${c ? 'Simpan Perubahan' : 'Simpan Saldo Awal'}</button>
        </form></div>`;
    }
    function legacyCarryPkgChange_() {
      const sel = document.getElementById('lg-cpkg'), used = document.getElementById('lg-cused'), info = document.getElementById('lg-cinfo');
      if (!sel || !used) return;
      const o = sel.options[sel.selectedIndex]; const count = o ? Number(o.getAttribute('data-count')) || 0 : 0, price = o ? Number(o.getAttribute('data-price')) || 0 : 0;
      if (count && used.options.length !== count) {
        const keep = Math.min(Number(used.value) || 0, count - 1);
        used.innerHTML = Array.from({ length: count }, (_, i) => `<option value="${i}" ${i === keep ? 'selected' : ''}>${i} sesi</option>`).join('');
      }
      const n = Number(used.value) || 0, total = count || used.options.length;
      if (info) info.textContent = 'Sisa ' + Math.max(0, total - n) + ' sesi' + (price && total ? ' • nilai sisa (estimasi tarif katalog): ' + legacyFmtRp_(Math.round(price / total) * Math.max(0, total - n)) : '') + '.';
    }
    async function handleLegacyCarrySubmit(e) {
      e.preventDefault();
      const L = window.__LEG; const btn = document.getElementById('btn-lg-carry'); if (btn) btn.disabled = true;
      const exists = !!(L.rec && L.rec.carryover);
      const pl = { token: STATE.token, enrollment_id: L.enrollmentId, package_id: legacyVal_('lg-cpkg'), sessions_used: legacyVal_('lg-cused'), note: legacyVal_('lg-cnote') };
      const res = await callServer(exists ? 'updateCarryoverPackage' : 'createCarryoverPackage', pl);
      if (res && res.success) { showToast(res.message, 'success'); legacyApplyRec_(res.data); try { await renderActiveTabContent(); } catch (err) { /* abaikan */ } }
      else { showToast((res && res.message) || 'Gagal menyimpan saldo awal.', 'error'); if (btn) btn.disabled = false; }
    }
    async function handleLegacyCarryDelete() {
      if (!(await confirmDialog('Hapus Saldo Awal Paket layanan ini? Sisa sesi pindahan akan hilang dari kuota. Hanya bisa bila belum ada sesi yang terpotong dan tidak ada jadwal aktif.'))) return;
      const L = window.__LEG;
      const res = await callServer('deleteCarryoverPackage', { token: STATE.token, enrollment_id: L.enrollmentId });
      if (res && res.success) { showToast(res.message, 'success'); legacyApplyRec_(res.data); try { await renderActiveTabContent(); } catch (err) { /* abaikan */ } }
      else showToast((res && res.message) || 'Gagal menghapus saldo awal.', 'error');
    }

    /* ---------- Unggah berkas (kompres foto di perangkat, PDF apa adanya) ---------- */
    function legacyModeChange_() {
      const m = (document.querySelector('input[name="lg-mode"]:checked') || {}).value || 'upload';
      const up = document.getElementById('lg-up-wrap'), lk = document.getElementById('lg-link-wrap'), b = document.getElementById('btn-lg-file');
      if (up) up.classList.toggle('hidden', m !== 'upload');
      if (lk) lk.classList.toggle('hidden', m !== 'link');
      if (b) b.textContent = m === 'upload' ? 'Unggah Berkas' : 'Tambah Tautan';
    }
    function legacyReadBase64_(blob) {
      return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => { const s = String(r.result || ''); const i = s.indexOf('base64,'); resolve(i >= 0 ? s.slice(i + 7) : s); };
        r.onerror = () => reject(new Error('Berkas tidak dapat dibaca.'));
        r.readAsDataURL(blob);
      });
    }
    function legacyLoadBitmap_(file) {
      if (typeof createImageBitmap === 'function') {
        return createImageBitmap(file).catch(() => legacyLoadImgEl_(file));
      }
      return legacyLoadImgEl_(file);
    }
    function legacyLoadImgEl_(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file); const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Foto tidak dapat dibaca. Untuk foto HEIC yang gagal, ubah ke JPG di perangkat (Pengaturan Kamera > Paling Kompatibel) lalu pilih lagi.')); };
        img.src = url;
      });
    }
    /** Foto -> JPEG (sisi terpanjang ~1600 px, kualitas ~0,8). HEIC/PNG/WebP juga dikonversi ke JPEG. */
    async function legacyCompressImage_(file, maxBytes) {
      const bmp = await legacyLoadBitmap_(file);
      const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
      if (!w0 || !h0) throw new Error('Foto tidak valid.');
      const tries = [[1600, 0.8], [1600, 0.65], [1280, 0.6], [1024, 0.55]];
      let blob = null;
      for (let i = 0; i < tries.length; i++) {
        const scale = Math.min(1, tries[i][0] / Math.max(w0, h0));
        const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w0 * scale)); cv.height = Math.max(1, Math.round(h0 * scale));
        const cx = cv.getContext('2d'); cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(bmp, 0, 0, cv.width, cv.height);
        blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', tries[i][1]));
        if (blob && blob.size <= maxBytes) break;
      }
      if (bmp.close) { try { bmp.close(); } catch (e) { /* abaikan */ } }
      if (!blob) throw new Error('Foto gagal diproses.');
      return blob;
    }
    /** Siapkan berkas untuk dikirim: validasi jenis & ukuran, kompres foto. Mengembalikan { file_name, mime_type, data_base64, size }. */
    async function legacyPrepareUpload_(file, maxBytes) {
      maxBytes = Number(maxBytes) || 5242880;
      const name = String(file.name || 'berkas'); const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(name) || [, ''])[1].toLowerCase();
      const type = String(file.type || '').toLowerCase();
      const isPdf = type === 'application/pdf' || ext === 'pdf';
      const isImg = /^image\//.test(type) || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'].indexOf(ext) !== -1;
      if (!isPdf && !isImg) throw new Error('Jenis berkas tidak didukung. Pilih PDF atau foto (JPG, PNG, WebP, HEIC).');
      let blob = file, outName = name, mime = 'application/pdf';
      if (isPdf) {
        if (file.size > maxBytes) throw new Error('PDF terlalu besar (' + legacyFmtSize_(file.size) + '). Maksimal ' + legacyFmtSize_(maxBytes) + '. Kecilkan resolusi pindaian lalu coba lagi.');
        if (!/\.pdf$/i.test(outName)) outName += '.pdf';
      } else {
        blob = await legacyCompressImage_(file, maxBytes); mime = 'image/jpeg';
        outName = name.replace(/\.[A-Za-z0-9]{1,5}$/, '') + '.jpg';
        if (blob.size > maxBytes) throw new Error('Foto masih terlalu besar setelah dikompres (' + legacyFmtSize_(blob.size) + '). Maksimal ' + legacyFmtSize_(maxBytes) + '.');
      }
      return { file_name: outName, mime_type: mime, data_base64: await legacyReadBase64_(blob), size: blob.size };
    }

    /* ---------- Buka / unduh berkas lewat aplikasi ---------- */
    function legacyBase64ToBlob_(b64, mime) {
      const bin = atob(b64); const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: mime || 'application/octet-stream' });
    }
    function legacyBackFromViewer_() {
      if (window.__LEG && window.__LEG.rec) renderLegacyPanel_(); else closeModal();
    }
    async function legacyOpenFile_(fileId, mode) {
      const known = legacyFindFile_(fileId);
      let pre = null;
      if (mode !== 'download' && known && known.mime_type === 'application/pdf') { try { pre = window.open('', '_blank'); } catch (e) { pre = null; } }
      showToast('Membuka berkas...', 'info');
      let res;
      try { res = await callServer('getLegacyFileContent', { token: STATE.token, file_id: fileId }, { timeout: 120000 }); }
      catch (err) { res = { success: false, message: (err && err.message) || 'Gagal membuka berkas.' }; }
      if (!res || !res.success || !res.data) {
        if (pre) { try { pre.close(); } catch (e) { /* abaikan */ } }
        showToast((res && res.message) || 'Gagal membuka berkas.', 'error'); return;
      }
      const d = res.data; const blob = legacyBase64ToBlob_(d.data_base64, d.mime_type); const url = URL.createObjectURL(blob);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* abaikan */ } }, 15 * 60 * 1000);
      const isPdf = d.mime_type === 'application/pdf';
      if (mode === 'download') {
        const a = document.createElement('a'); a.href = url; a.download = d.file_name || 'berkas'; document.body.appendChild(a); a.click(); a.remove(); return;
      }
      if (pre && isPdf) { try { pre.location.href = url; return; } catch (e) { /* lanjut ke modal */ } }
      const nm = escapeHtml(d.file_name || 'berkas');
      const body = isPdf
        ? `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700">PDF <strong>${nm}</strong> (${legacyFmtSize_(d.size_bytes)}) siap dibuka.</div>`
        : `<div class="rounded-xl border border-slate-200 bg-slate-50 p-2 text-center"><img src="${url}" alt="${nm}" class="max-w-full max-h-[70vh] mx-auto rounded-lg" /></div><div class="text-[11px] text-slate-500 mt-1">${nm} • ${legacyFmtSize_(d.size_bytes)}</div>`;
      openModal('Berkas Rekam Lama', `<div class="space-y-3">
        <button type="button" onclick="legacyBackFromViewer_()" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline">Kembali ke Rekam Lama</button>
        ${body}
        <div class="flex flex-wrap gap-2"><a href="${url}" target="_blank" rel="noopener noreferrer" class="px-3 py-2 rounded-xl bg-sky-600 text-white text-xs font-semibold">Buka di Tab Baru</a>
          <a href="${url}" download="${nm}" class="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700">Unduh</a></div></div>`, { size: 'lg' });
    }

    /* ---------- Form pendaftaran: paket berjalan (pindahan) untuk Pasien Lama ---------- */
    const REG_CARRY_SERVICES_ = [['TW', 'Terapi Wicara (TW)'], ['SI', 'Sensori Integrasi (SI)'], ['OT', 'Okupasi Terapi (OT)']];
    function regCarryBlockHtml_() {
      return `<div id="pt-carry-wrap" class="hidden space-y-2 p-3 rounded-xl border border-violet-200 bg-violet-50/40">
        <div class="text-xs font-bold text-violet-900">Paket Berjalan (Pindahan) — opsional</div>
        <p class="text-[11px] text-slate-600">Isi bila pasien membawa paket yang masih berjalan (contoh: paket 4x, sudah terpakai 2x → sisa 2 sesi). Hanya paket 4x (paket 1x dilakukan langsung sebelum pertemuan, bukan sebagai paket berjalan). Tidak ditagih dan tidak masuk pendapatan.</p>
        ${REG_CARRY_SERVICES_.map(([c, n]) => `<div id="pt-carry-${c}" class="hidden p-2.5 rounded-xl border border-violet-200 bg-white space-y-1.5">
          <div class="text-[11px] font-semibold text-slate-800">${n}</div>
          <select id="pt-carry-pkg-${c}" onchange="regCarryPkgChange_('${c}')" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"><option value="">Tidak ada paket berjalan</option></select>
          <div id="pt-carry-used-wrap-${c}" class="hidden"><label class="block text-[11px] font-semibold text-slate-700 mb-0.5">Sesi sudah terpakai</label><select id="pt-carry-used-${c}" onchange="regCarryPkgChange_('${c}')" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"></select></div>
          <div id="pt-carry-info-${c}" class="text-[11px] text-slate-500"></div></div>`).join('')}
      </div>`;
    }
    async function loadRegCarryOptions_() {
      try {
        const res = await callServer('getCarryoverPackageOptions', { token: STATE.token });
        const by = (res && res.success && res.data && res.data.by_service) || {};
        window.__REGCARRY = by;
        REG_CARRY_SERVICES_.forEach(([c]) => {
          const sel = document.getElementById('pt-carry-pkg-' + c); if (!sel) return;
          sel.innerHTML = '<option value="">Tidak ada paket berjalan</option>' + (by[c] || []).map(p => `<option value="${escapeHtml(p.id)}" data-count="${Number(p.session_count)}" data-price="${Number(p.price)}">${escapeHtml(p.name)} — ${legacyFmtRp_(p.price)}</option>`).join('');
        });
      } catch (err) { window.__REGCARRY = {}; }
    }
    function regCarryPkgChange_(c) {
      const sel = document.getElementById('pt-carry-pkg-' + c), uw = document.getElementById('pt-carry-used-wrap-' + c), us = document.getElementById('pt-carry-used-' + c), info = document.getElementById('pt-carry-info-' + c);
      if (!sel || !us) return;
      const o = sel.options[sel.selectedIndex]; const count = o ? Number(o.getAttribute('data-count')) || 0 : 0, price = o ? Number(o.getAttribute('data-price')) || 0 : 0;
      if (!sel.value || !count) { if (uw) uw.classList.add('hidden'); if (info) info.textContent = ''; return; }
      if (uw) uw.classList.remove('hidden');
      if (us.options.length !== count) us.innerHTML = Array.from({ length: count }, (_, i) => `<option value="${i}">${i} sesi</option>`).join('');
      const n = Number(us.value) || 0;
      if (info) info.textContent = 'Sisa ' + (count - n) + ' sesi • nilai sisa (estimasi tarif katalog): ' + legacyFmtRp_(Math.round(price / count) * (count - n)) + '.';
    }
    function syncRegCarry_() {
      const lg = (document.querySelector('input[name="pt-origin"]:checked') || {}).value === 'LEGACY';
      const w = document.getElementById('pt-carry-wrap'); if (w) w.classList.toggle('hidden', !lg);
      const checked = Array.from(document.querySelectorAll('input[name="pt-svc"]:checked')).map(cb => cb.value);
      REG_CARRY_SERVICES_.forEach(([c]) => { const d = document.getElementById('pt-carry-' + c); if (d) d.classList.toggle('hidden', !(lg && checked.indexOf(c) !== -1)); });
    }
    function collectRegCarry_() {
      const lg = (document.querySelector('input[name="pt-origin"]:checked') || {}).value === 'LEGACY';
      if (!lg) return [];
      const checked = Array.from(document.querySelectorAll('input[name="pt-svc"]:checked')).map(cb => cb.value);
      const out = [];
      REG_CARRY_SERVICES_.forEach(([c]) => {
        const sel = document.getElementById('pt-carry-pkg-' + c), us = document.getElementById('pt-carry-used-' + c);
        if (checked.indexOf(c) !== -1 && sel && sel.value) out.push({ service_code: c, package_id: sel.value, sessions_used: us ? us.value : '0' });
      });
      return out;
    }

    function assessmentStatusBadge_(status, isFlow) {
      const st = String(status || '').toLowerCase();
      if (!isFlow) return '';
      const map = {
        pending: ['bg-slate-100 text-slate-700 border-slate-200', 'Asesmen: Belum dijadwalkan'],
        scheduled: ['bg-sky-50 text-sky-700 border-sky-200', 'Asesmen: Terjadwal'],
        completed: ['bg-emerald-50 text-emerald-700 border-emerald-200', 'Asesmen: Selesai']
      };
      const m = map[st] || map.pending;
      return `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold border ${m[0]}">${m[1]}</span>`;
    }

    function registrationBannerHtml_(pt, role) {
      const f = pt.flow;
      if (!f || !f.registration_required) return '';
      const canPay = role === 'owner' || role === 'admin';
      if (f.registration_paid) {
        return `<div class="mt-3 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800">Pendaftaran <strong>${escapeHtml(f.registration_charge_code)}</strong> • ${escapeHtml(f.registration_name || 'Biaya Pendaftaran')} — Lunas${f.registration_amount > 0 ? ' (' + formatRupiah(f.registration_amount) + ')' : ''}</div>`;
      }
      return `<div class="mt-3 px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-800 flex flex-wrap items-center justify-between gap-2">
        <span>Biaya pendaftaran <strong>${formatRupiah(f.registration_amount)}</strong> (${escapeHtml(f.registration_charge_code)}) belum dibayar. Asesmen Awal belum dapat dijadwalkan.</span>
        ${canPay ? `<button onclick="openChargePaymentModal(${jsq(f.registration_charge_id)}, ${jsq(f.registration_charge_code)}, ${Number(f.registration_amount) || 0}, ${jsq('Biaya Pendaftaran — ' + pt.full_name)})" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">Bayar Pendaftaran</button>` : ''}
      </div>`;
    }

    /**
     * ========================================================================
     * V72 — PASIEN: daftar ringkas -> klik -> detail (pola sama dengan Jadwal & Paket Terapi)
     * Daftar hanya memuat nama, No. RM, lahir, kode layanan & penanda perhatian.
     * Tombol aksi (Edit, Hapus, Rekam Klinis, dst.) baru tampil setelah baris diketuk.
     * ========================================================================
     */
    const MON_LONG_ID_ = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    function fmtBirth_(ymd) {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
      if (!m) return String(ymd || '-');
      return (+m[3]) + ' ' + MON_LONG_ID_[+m[2] - 1] + ' ' + m[1];
    }
    function initials_(name) {
      const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return '?';
      return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
    }
    function svcChipsHtml_(enrollments) {
      const seen = {};
      return (enrollments || []).map(en => String(en.service_code || '').trim()).filter(c => c && !seen[c] && (seen[c] = 1))
        .map(c => `<span class="inline-flex items-center px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-800 text-[10px] font-bold">${escapeHtml(c)}</span>`).join('');
    }
    function patientAttentionBadge_(pt) {
      const f = pt && pt.flow;
      return (f && f.registration_required && !f.registration_paid)
        ? '<span class="inline-flex items-center px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold">Belum bayar</span>' : '';
    }

    function patientRowHtml_(pt) {
      const isLegacy = (pt.enrollments || []).some(en => en && en.record_origin === 'LEGACY');
      const chips = patientAttentionBadge_(pt)
        + (isLegacy ? '<span class="inline-flex items-center px-1.5 py-0.5 rounded-md bg-violet-50 text-violet-700 border border-violet-200 text-[10px] font-semibold">Pasien Lama</span>' : '')
        + svcChipsHtml_(pt.enrollments);
      return `
        <button type="button" onclick="openPatientDetail(${jsq(pt.id)})" class="rtc-prow" aria-label="Buka detail ${escapeHtml(pt.full_name)}">
          <span class="rtc-avatar" aria-hidden="true">${escapeHtml(initials_(pt.full_name))}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${escapeHtml(pt.full_name)}</span>
            <span class="flex flex-wrap items-center gap-x-2.5 gap-y-0 text-[11px] text-slate-500">
              <span class="font-mono">${escapeHtml(pt.rm_number)}</span>
              <span>Lahir ${escapeHtml(fmtBirth_(pt.birth_date))}</span>
            </span>
            ${chips ? `<span class="flex flex-wrap items-center gap-1 mt-1">${chips}</span>` : ''}
          </span>
          <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
        </button>`;
    }

    function enrollmentCardHtml_(pt, en, role) {
      const isStaff = role === 'owner' || role === 'admin';
      const btn = 'rtc-act inline-flex items-center justify-center px-2.5 py-1.5 rounded-lg text-[11px] font-semibold ';
      const acts = [];
      if (role === 'terapis' || role === 'owner' || role === 'wali') {
        acts.push(`<button onclick="openClinicalDrawerModal('${en.enrollment_id}', ${jsq(pt.full_name)}, ${jsq(en.service_code)})" class="${btn}rtc-act-primary bg-sky-600 hover:bg-sky-700 text-white">Rekam Klinis</button>`);
      }
      if (isStaff && en.assessment_status === 'pending' && pt.flow && pt.flow.registration_paid) {
        acts.push(`<button onclick="openNewAppointmentModal({ enrollmentId: ${jsq(en.enrollment_id)}, type: 'ASSESSMENT', patientName: ${jsq(pt.full_name)} })" class="${btn}rtc-act-primary bg-amber-600 hover:bg-amber-700 text-white">Jadwalkan Asesmen</button>`);
      }
      if (role === 'owner' || ((role === 'admin' || role === 'terapis') && en.record_origin === 'LEGACY')) {
        acts.push(`<button type="button" onclick="openLegacyRecordModal(${jsq(en.enrollment_id)}, ${jsq(pt.full_name)}, ${jsq(en.service_code)})" class="${btn}border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-800">Rekam Lama${en.record_origin === 'LEGACY' ? ' (' + (Number(en.legacy_files) || 0) + ' berkas' + (en.legacy_summary === 'approved' ? ', disahkan' : (en.legacy_summary === 'draft' ? ', ringkasan' : '')) + ')' : ''}</button>`);
      }
      if (isStaff) {
        acts.push(`<button onclick="openHandoverModal('${en.enrollment_id}', ${jsq(pt.full_name)}, ${jsq(en.service_code)})" class="${btn}border border-slate-300 bg-white hover:bg-slate-50 text-slate-700">Terapis / Handover</button>`);
      }
      if (role === 'owner') {
        acts.push(`<button type="button" onclick="openClinicalPdfExportModal('${en.enrollment_id}', ${jsq(pt.full_name)}, ${jsq(pt.rm_number || '')}, ${jsq(en.service_code || '')}, ${jsq(en.service_name || '')})" class="${btn}border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-800">Ekspor PDF</button>`);
      }
      if (role === 'owner') {
        acts.push(`<button type="button" onclick="handleDeleteEnrollment(${jsq(en.enrollment_id)}, ${jsq(pt.full_name)}, ${jsq(en.service_name || en.service_code || '')})" class="${btn}border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700">Hapus Layanan</button>`);
      }
      // Aksi utama selalu terlihat; sisanya dilipat di "Aksi lainnya" bila ada lebih dari 2 aksi (detail tetap ringkas di HP)
      const primary = acts.filter(h => h.indexOf('rtc-act-primary') !== -1);
      const rest = acts.filter(h => h.indexOf('rtc-act-primary') === -1);
      let actHtml = '';
      if (acts.length <= 2) {
        actHtml = acts.length ? `<div class="rtc-act-grid">${acts.join('')}</div>` : '';
      } else {
        const wide = (window.innerWidth || 0) >= 640;
        actHtml = `<div class="rtc-act-wrap"><div class="rtc-act-grid">${primary.join('')}</div>
          <details class="rtc-more"${wide ? ' open' : ''}><summary class="rtc-more-sum">Aksi lainnya (${rest.length})</summary><div class="rtc-act-grid mt-1.5">${rest.join('')}</div></details></div>`;
      }
      return `
        <div class="rtc-enrollment-chip">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-sky-100 text-sky-800 text-[11px] font-bold">${escapeHtml(en.service_code)}</span>
              <span class="text-xs font-semibold text-slate-900">${escapeHtml(en.service_name)}</span>
              ${assessmentStatusBadge_(en.assessment_status, en.is_v64_flow)}
              ${legacyOriginBadge_(en)}
            </div>
            <div class="text-[11px] text-slate-500 mt-1">Terapis Utama: <strong class="text-slate-700">${escapeHtml(en.primary_therapist_name)}</strong></div>
          </div>
          ${actHtml}
        </div>`;
    }

    function patientDetailHtml_(pt, role, canBack) {
      const isStaff = role === 'owner' || role === 'admin';
      const note = String(pt.diagnosis_summary || '').trim();
      return `
        ${canBack ? `<div class="flex items-center justify-between gap-2 mb-2">
          <button type="button" onclick="closePatientDetail()" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 rtc-back"><i data-lucide="arrow-left" class="w-4 h-4"></i><span>Semua pasien</span></button>
        </div>` : ''}
        <div class="saas-card p-3 sm:p-4">
          <div class="flex items-start gap-3">
            <span class="rtc-avatar rtc-avatar-lg" aria-hidden="true">${escapeHtml(initials_(pt.full_name))}</span>
            <div class="min-w-0 flex-1">
              <h2 class="text-sm sm:text-base font-bold text-slate-900 break-words">${escapeHtml(pt.full_name)}</h2>
              <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 mt-0.5">
                <span class="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-700 font-mono text-[11px] font-bold">${escapeHtml(pt.rm_number)}</span>
                <span>Lahir ${escapeHtml(fmtBirth_(pt.birth_date))}</span>
              </div>
            </div>
          </div>
          ${note ? `<p class="text-xs text-slate-600 mt-2 rtc-preserve-text"><span class="font-semibold text-slate-700">Catatan:</span> ${formatMultilineHtml(note)}</p>` : ''}
          ${(isStaff || role === 'owner') ? `
          <div class="rtc-act-grid mt-3">
            ${isStaff ? `<button onclick="openEditPatientModal(${jsq(pt.id)})" class="rtc-act inline-flex items-center justify-center px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold">Edit Pasien</button>` : ''}
            ${role === 'owner' ? `<button onclick="handleDeletePatient(${jsq(pt.id)}, ${jsq(pt.full_name)})" class="rtc-act inline-flex items-center justify-center px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold">Hapus</button>` : ''}
          </div>` : ''}
          ${registrationBannerHtml_(pt, role)}
        </div>
        ${window.v99Tabs ? window.v99Tabs(pt, role) : ''}
        <div class="mt-3 ${window.v99Hidden && window.v99Hidden(pt.id, role) ? 'hidden' : ''}" id="v99-rekam">
          <div class="text-[11px] font-semibold text-slate-500 uppercase mb-1.5 px-0.5">Layanan Terdaftar (Enrollment)</div>
          <div class="space-y-2">
            ${(pt.enrollments || []).length === 0 ? '<p class="saas-card p-4 text-xs text-slate-500">Belum ada enrollment layanan aktif.</p>' : pt.enrollments.map(en => enrollmentCardHtml_(pt, en, role)).join('')}
          </div>
        </div>`;
    }

    function openPatientDetail(id) {
      const pt = (STATE.latestPatients || []).find(x => String(x.id) === String(id));
      if (!pt) return;
      STATE.patientDetail = { id: String(pt.id), rm: String(pt.rm_number || ''), name: String(pt.full_name || '') };
      // Tampil SEKETIKA dari data daftar yang sudah dimuat (tanpa menunggu server)
      const container = document.getElementById('main-content');
      if (container) {
        container.innerHTML = patientDetailHtml_(pt, STATE.user.activeRole, true);
        window.scrollTo({ top: 0 });
        refreshIcons();
      }
    }
    function closePatientDetail() {
      STATE.patientDetail = null;
      window.scrollTo({ top: 0 });
      renderActiveTabContent();
    }

    async function renderPatientsView(container) {
      const role = STATE.user.activeRole;
      const canCreate = role === 'owner' || role === 'admin';
      const pState = STATE.pagination.patients;
      const __seq = bumpSeq('patients');
      const sel = STATE.patientDetail;

      // ===== Mode detail: satu pasien (data segar; hasil tersimpan dipakai dulu bila ada) =====
      if (sel) {
        const payload = { token: STATE.token, page: 1, limit: 10, search: sel.rm || sel.name };
        let shown = false;
        await readSWR('getPatients', payload, function (res) {
          if (staleSeq('patients', __seq) || STATE.activeTab !== 'patients') return;
          const rows = (res && res.success && res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
          const pt = rows.find(x => String(x.id) === sel.id);
          if (!pt) {
            if (res && res.success) { STATE.patientDetail = null; shown = true; renderPatientsView(container); }
            return;
          }
          STATE.latestPatients = rows;
          const restore = snapshotFocus();
          container.innerHTML = patientDetailHtml_(pt, role, true);
          refreshIcons();
          restore();
          shown = true;
        });
        if (!shown && !staleSeq('patients', __seq) && STATE.activeTab === 'patients') {
          container.innerHTML = '<div class="saas-card p-6 text-center space-y-3"><p class="text-sm font-semibold text-rose-700">Gagal memuat data pasien</p><button onclick="renderActiveTabContent()" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold">Coba Lagi</button></div>';
        }
        return;
      }

      // ===== Mode daftar ringkas =====
      const payload = { token: STATE.token, page: pState.page, limit: pState.limit, search: pState.search, sort: role === 'wali' ? '' : (pState.sort || '') };
      let autoOpened = false;
      const paint = function (res) {
        if (autoOpened || staleSeq('patients', __seq) || STATE.activeTab !== 'patients') return;
        if (!(res && res.success)) {
          container.innerHTML = `<div class="saas-card p-6 text-center space-y-3"><p class="text-sm font-semibold text-rose-700">Gagal memuat data pasien</p><p class="text-xs text-slate-500">${escapeHtml((res && res.message) || 'Periksa koneksi internet Anda.')}</p><button onclick="renderActiveTabContent()" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold">Coba Lagi</button></div>`;
          return;
        }
        const rows = (res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
        STATE.latestPatients = rows;
        const pag = (res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
        // Wali dengan satu anak: langsung buka detail (tanpa ketukan tambahan)
        if (role === 'wali' && rows.length === 1 && pag.total === 1 && !pState.search) {
          autoOpened = true;
          container.innerHTML = patientDetailHtml_(rows[0], role, false);
          refreshIcons();
          return;
        }
        const restore = snapshotFocus();
        container.innerHTML = `
          <div class="flex flex-row items-center justify-between gap-2 mb-3">
            <div class="min-w-0">
              <h1 class="text-base sm:text-lg font-bold text-slate-900">${role === 'wali' ? 'Laporan & Layanan Anak' : 'Data Pasien & Layanan'}</h1>
              <p class="text-[11px] sm:text-xs text-slate-500">${role === 'wali' ? 'Ketuk nama anak untuk melihat layanan & laporan' : 'Ketuk nama pasien untuk melihat layanan dan aksi'}</p>
            </div>
            ${canCreate ? `
              <button onclick="openNewPatientModal()" class="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl shrink-0">
                <i data-lucide="user-plus" class="w-4 h-4"></i>
                <span class="hidden sm:inline">Pasien & Wali Baru</span><span class="sm:hidden">Baru</span>
              </button>
            ` : ''}
          </div>

          <div class="saas-card p-3 mb-3 rtc-searchbar">
            <div class="rtc-searchbar-grow">${searchBoxHtml_('search-patient-input', pState.search, 'Cari nama / No. RM...')}</div>
            ${role === 'wali' ? '' : `<label class="rtc-sortbox"><span class="rtc-sr">Urutkan pasien</span>
              <select id="sort-patient-select" aria-label="Urutkan pasien" onchange="changePatientSort(this.value)">
                ${[['', 'Urutan awal'], ['name_asc', 'Nama A–Z'], ['name_desc', 'Nama Z–A'], ['rm_asc', 'No. RM ↑'], ['rm_desc', 'No. RM ↓']].map(o => `<option value="${o[0]}" ${(pState.sort || '') === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}
              </select></label>`}
          </div>

          <div class="saas-card overflow-hidden rtc-plist">
            ${rows.length === 0 ? `
              <div class="p-6 text-center">
                <p class="text-sm font-semibold text-slate-700">${role === 'wali' ? 'Belum ada data anak atau enrollment layanan ditemukan' : 'Belum ada data pasien ditemukan'}</p>
                <p class="text-xs text-slate-500 mt-1">${role === 'wali' ? 'Pastikan akun wali sudah terhubung ke data pasien & enrollment layanan pada sistem.' : 'Gunakan tombol tambah pasien atau ubah kata kunci pencarian.'}</p>
              </div>` : rows.map(patientRowHtml_).join('')}
          </div>

          ${pag.totalPages > 1 || pag.total > rows.length ? renderPager(pag, 'changePatientPage', 'pasien') : (rows.length ? `<p class="mt-3 text-[11px] text-slate-500 text-center">${pag.total} pasien</p>` : '')}
        `;
        const searchInp = document.getElementById('search-patient-input');
        if (searchInp) {
          searchInp.addEventListener('input', debounce(async e => {
            STATE.pagination.patients.search = e.target.value;
            STATE.pagination.patients.page = 1;
            await renderPatientsView(container);
          }, 170));
        }
        refreshIcons();
        restore();
      };
      await readSWR('getPatients', payload, paint);
    }

    function changePatientSort(v) {
      STATE.pagination.patients.sort = String(v || '');
      STATE.pagination.patients.page = 1;
      renderActiveTabContent();
    }

    function changePatientPage(newPage) {
      STATE.pagination.patients.page = Math.max(1, parseInt(newPage, 10) || 1);
      window.scrollTo({ top: 0 });
      renderActiveTabContent();
    }

    async function openNewPatientModal() {
      let regFees = [];
      try {
        const feeRes = await callServer('getRegistrationFeeCatalog', { token: STATE.token });
        regFees = (feeRes && feeRes.success && feeRes.data && Array.isArray(feeRes.data.items)) ? feeRes.data.items.filter(i => i.is_active) : [];
      } catch (err) { regFees = []; }
      const regFeeOptions = regFees.map(i => `<option value="${escapeHtml(i.id)}" ${i.is_default ? 'selected' : ''}>${escapeHtml(i.name)} — ${formatRupiah(i.amount)}</option>`).join('');
      const regFeeBlock0 = regFees.length === 0
        ? `<div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800">Biaya pendaftaran belum diatur Owner. Pasien tetap dapat didaftarkan (tagihan Rp 0), namun Owner perlu mengisi <strong>Tarif Pendaftaran</strong> di menu Paket & Fee.</div>`
        : `<div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Biaya Pendaftaran *</label>
            <select id="pt-regfee" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">${regFeeOptions}</select>
            <p class="text-[11px] text-slate-500 mt-1">Tagihan terbit otomatis. Asesmen Awal baru dapat dijadwalkan setelah biaya pendaftaran dibayar.</p>
          </div>`;
      const regFeeBlock = `<div id="pt-regfee-wrap">${regFeeBlock0}</div>`;
      openModal('Pendaftaran Pasien & Akun Wali', `
        <form onsubmit="handleCreatePatientSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Asal Pasien *</label>
            <div class="flex flex-wrap gap-3">
              <label class="inline-flex items-center gap-1.5 text-xs"><input type="radio" name="pt-origin" value="NEW" checked onchange="syncPatientOriginUi_()" /> Pasien Baru</label>
              <label class="inline-flex items-center gap-1.5 text-xs"><input type="radio" name="pt-origin" value="LEGACY" onchange="syncPatientOriginUi_()" /> Pasien Lama (Pindahan Hard Copy)</label>
            </div>
            <p id="pt-origin-note" class="hidden text-[11px] text-violet-800 bg-violet-50 border border-violet-200 rounded-lg px-2.5 py-1.5 mt-1.5">Pasien lama tidak ditagih pendaftaran/asesmen otomatis dan tidak wajib asesmen digital. Arsip scan & ringkasan klinis bersifat opsional (tombol <strong>Rekam Lama</strong> setelah disimpan).</p>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Lengkap Anak / Pasien *</label>
            <input type="text" id="pt-name" required class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Tanggal Lahir *</label>
              <input type="date" id="pt-dob" required class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Jenis Kelamin</label>
              <select id="pt-gender" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200">
                <option value="L">Laki-laki</option>
                <option value="P">Perempuan</option>
              </select>
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Keluhan Awal / Catatan Rujukan</label>
            <input type="text" id="pt-diag" placeholder="Contoh: Keterlambatan bicara ekspresif" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Layanan yang Akan Diasesmen (Bisa lebih dari satu)</label>
            <div class="flex flex-wrap gap-3 pt-1">
              <label class="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" name="pt-svc" value="TW" checked onchange="syncRegCarry_()" /> Terapi Wicara (TW)</label>
              <label class="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" name="pt-svc" value="SI" onchange="syncRegCarry_()" /> Sensori Integrasi (SI)</label>
              <label class="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" name="pt-svc" value="OT" onchange="syncRegCarry_()" /> Okupasi Terapi (OT)</label>
            </div>
          </div>
          ${regCarryBlockHtml_()}
          ${regFeeBlock}
          <div class="border-t border-slate-100 pt-3">
            <div class="text-xs font-bold text-slate-800 mb-2">Data Orang Tua / Wali Terverifikasi *</div>
            <div class="space-y-2.5">
              <input type="text" id="gd-name" required placeholder="Nama Lengkap Orang Tua / Wali *" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
              <div class="grid grid-cols-2 gap-2">
                <input type="email" id="gd-email" placeholder="Email Wali (untuk Portal)" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
                <input type="tel" id="gd-phone" placeholder="No. HP (08...)" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
              </div>
              <p class="text-[11px] text-slate-500">Token aktivasi portal dikirim ke email wali jika email diisi. Email & No. HP dapat ditambahkan di menu Edit Pasien.</p>
            </div>
          </div>
          <button type="submit" id="btn-save-pt" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan, Terbitkan No. RM & Tagihan Pendaftaran</button>
        </form>
      `);
      loadRegCarryOptions_();
    }

    async function handleCreatePatientSubmit(e) {
      e.preventDefault();
      const btn = document.getElementById('btn-save-pt');
      btn.disabled = true;
      const svcs = Array.from(document.querySelectorAll('input[name="pt-svc"]:checked')).map(cb => cb.value);

      if (!String(document.getElementById('gd-name').value || '').trim()) {
        showToast('Nama lengkap orang tua / wali wajib diisi.', 'error');
        btn.disabled = false;
        return;
      }
      const res = await callServer('createPatientAndGuardian', {
        token: STATE.token,
        full_name: document.getElementById('pt-name').value,
        birth_date: document.getElementById('pt-dob').value,
        gender: document.getElementById('pt-gender').value,
        diagnosis_summary: document.getElementById('pt-diag').value,
        services: svcs,
        registration_fee_id: (document.getElementById('pt-regfee') || {}).value || '',
        record_origin: (document.querySelector('input[name="pt-origin"]:checked') || {}).value || 'NEW',
        carryover: collectRegCarry_(),
        guardian_name: document.getElementById('gd-name').value,
        guardian_email: document.getElementById('gd-email').value,
        guardian_phone: document.getElementById('gd-phone').value
      });

      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        if (STATE.cache && typeof STATE.cache.clear === 'function') {
          STATE.cache.clear();
        }
        await renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menyimpan pasien.', 'error');
        btn.disabled = false;
      }
    }

    /** V80: hapus layanan (enrollment) — Owner. Kaskade per enrollment; layanan kembali bisa ditambahkan lewat Edit Pasien. */
    async function handleDeleteEnrollment(enrollmentId, patientName, serviceName) {
      const msg = 'Layanan "' + serviceName + '" milik ' + patientName + ' akan dihapus beserta jadwal, sesi, fee terapis, paket, tagihan asesmen, dan pembayaran layanan ini.\n'
        + 'Pembayaran layanan lain tidak berubah. Rekam klinis tersimpan tersembunyi.\n'
        + 'Layanan dapat ditambahkan kembali lewat Edit Data Pasien > Tambah Layanan Baru (mulai sebagai layanan baru yang bersih).';
      const reason = await askReasonDialog_('Hapus layanan terdaftar', msg, { confirmText: 'Hapus Layanan', placeholder: 'Contoh: Salah memilih layanan saat pendaftaran' });
      if (!reason) return;
      const res = await callServer('deleteEnrollment', { token: STATE.token, enrollment_id: enrollmentId, reason: reason });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      if (res && res.success) {
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        await renderActiveTabContent();
      }
    }

    async function openHandoverModal(enrollmentId, patientName, serviceCode) {
      const empRes = await callServer('getUsersAndEmployees', { token: STATE.token, page: 1, limit: 100 });
      const allRows = (empRes && empRes.success && empRes.data && Array.isArray(empRes.data.rows))
        ? empRes.data.rows.filter(e => Array.isArray(e.roles) && e.roles.includes('terapis') && String(e.employee_id || '').trim() !== '')
        : [];
      const svcNorm = String(serviceCode || '').trim().toUpperCase();
      const matchedSvc = allRows.filter(t => isTherapistEligibleForService_(t, svcNorm));
      const therapists = matchedSvc.length > 0 ? matchedSvc : allRows;

      const options = therapists.map(t => {
        const svcLabel = (t.active_service_code && t.active_service_code !== '-') ? t.active_service_code : svcNorm;
        return `<option value="${escapeHtml(t.employee_id)}">${escapeHtml(t.full_name)} (${escapeHtml(svcLabel)})</option>`;
      }).join('');

      openModal(`Penugasan / Handover Terapis (${serviceCode})`, `
        <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
          Pasien: <strong>${escapeHtml(patientName)}</strong>. Jika mengganti Terapis utama yang sedang aktif, ringkasan Handover Klinis wajib diisi dan seluruh riwayat rekam medis tetap terhubung.
        </div>
        <form onsubmit="handleHandoverSubmit(event, '${enrollmentId}')" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Pilih Terapis Utama (${escapeHtml(serviceCode)}) *</label>
            <select id="ho-therapist" required data-live-search="Ketik nama terapis untuk mencari..." class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200">
              <option value="">-- Pilih Terapis --</option>
              ${options}
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Alasan Penugasan / Pergantian *</label>
            <input type="text" id="ho-reason" required placeholder="Contoh: Penugasan awal / Penyesuaian jadwal terapis" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Ringkasan Serah Terima Klinis (Wajib jika pergantian Terapis)</label>
            <textarea id="ho-summary" rows="3" placeholder="Kondisi terakhir pasien, target terapi berjalan, dan strategi komunikasi..." class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200"></textarea>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Hal yang Perlu Diwaspadai (Precautions)</label>
            <input type="text" id="ho-precautions" placeholder="Alergi, sensitivitas sensorik, atau pemicu perilaku" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Penugasan & Handover</button>
        </form>
      `);
    }


    function openEditPatientModal(patientId) {
      const pt = (STATE.latestPatients || []).find(x => String(x.id) === String(patientId));
      if (!pt) return;

      const existingSvcCodes = new Set(
        (pt.enrollments || []).map(e => String(e.service_code || '').trim().toUpperCase())
      );
      const availAddServices = ['TW', 'SI', 'OT'].filter(code => !existingSvcCodes.has(code));

      const delSvcBlock = (STATE.user.activeRole === 'owner' && (pt.enrollments || []).length > 0) ? `
        <div>
          <label class="block text-xs font-semibold text-slate-700 mb-1">Layanan Terdaftar</label>
          <div class="space-y-1.5">
            ${(pt.enrollments || []).map(en => `
              <div class="flex items-center justify-between gap-2 p-2 rounded-lg border border-slate-200 bg-slate-50/60">
                <span class="text-xs text-slate-800"><strong>${escapeHtml(en.service_code)}</strong> • ${escapeHtml(en.service_name || '')}</span>
                <button type="button" onclick="closeModal(); handleDeleteEnrollment(${jsq(en.enrollment_id)}, ${jsq(pt.full_name)}, ${jsq(en.service_name || en.service_code || '')})" class="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold">Hapus</button>
              </div>`).join('')}
          </div>
          <p class="text-[10px] text-slate-500 mt-1">Bila salah input, hapus layanan lalu tambahkan lagi dari "Tambah Layanan Baru".</p>
        </div>` : '';
      const addSvcCheckboxes = availAddServices.length > 0 ? `
        <div>
          <label class="block text-xs font-semibold text-slate-700 mb-1">Tambah Layanan Baru (Opsional)</label>
          <div class="mb-1.5"><select id="edit-add-origin" class="px-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white"><option value="NEW">Asal layanan baru: Pasien Baru (asesmen awal)</option><option value="LEGACY">Asal layanan baru: Pasien Lama (pindahan hard copy)</option></select></div>
          <div class="flex flex-wrap gap-3">
            ${availAddServices.map(code => `
              <label class="inline-flex items-center gap-1.5 text-xs text-slate-700">
                <input type="checkbox" name="edit-add-svc" value="${code}" class="rounded border-slate-300" />
                <span>${code} (${escapeHtml(formatServiceFullName(code))})</span>
              </label>
            `).join('')}
          </div>
        </div>
      ` : '';

      const curRel = String(pt.guardian_relation || 'Orang Tua');
      const portalChecked = pt.portal_enabled !== undefined ? Boolean(pt.portal_enabled) : true;
      const gStatusBadge = pt.guardian_email
        ? `<span class="text-[11px] font-semibold ${pt.guardian_user_status === 'active' ? 'text-emerald-700' : 'text-amber-700'}">${pt.guardian_user_status === 'active' ? 'Akun Portal Aktif' : 'Menunggu Aktivasi / Siap Dibuat'}</span>`
        : `<span class="text-[11px] text-slate-500">Belum terhubung ke Portal Wali</span>`;

      openModal(`Edit Data Pasien — ${pt.rm_number}`, `
        <div class="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-800 mb-3">
          Perubahan data identitas/catatan pasien <strong>tidak mengubah</strong> hasil asesmen klinis maupun catatan Rekam Klinis yang sudah diinput Terapis.
        </div>
        <form onsubmit="handleEditPatientSubmit(event, ${jsq(pt.id)})" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Lengkap Pasien *</label>
            <input type="text" id="edit-pt-fullname" value="${escapeHtml(pt.full_name || '')}" required class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Panggilan</label>
              <input type="text" id="edit-pt-nickname" value="${escapeHtml(pt.nickname || '')}" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Tanggal Lahir *</label>
              <input type="date" id="edit-pt-birthdate" value="${escapeHtml((pt.birth_date || '').slice(0, 10))}" required class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
            </div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Jenis Kelamin</label>
              <select id="edit-pt-gender" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 bg-white">
                <option value="L" ${pt.gender === 'P' ? '' : 'selected'}>Laki-laki (L)</option>
                <option value="P" ${pt.gender === 'P' ? 'selected' : ''}>Perempuan (P)</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Status Pasien</label>
              <select id="edit-pt-status" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 bg-white">
                <option value="active" ${String(pt.status || 'active') === 'active' ? 'selected' : ''}>Aktif</option>
                <option value="inactive" ${String(pt.status || '') === 'inactive' ? 'selected' : ''}>Nonaktif</option>
              </select>
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Catatan / Ringkasan Diagnosa Awal</label>
            <textarea id="edit-pt-diag" rows="2" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200">${escapeHtml(pt.diagnosis_summary || '')}</textarea>
          </div>
          ${delSvcBlock}
          ${addSvcCheckboxes}

          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-bold text-slate-800">Data Wali / Orang Tua & Portal Wali</span>
              ${gStatusBadge}
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Wali / Orang Tua *</label>
                <input type="text" id="edit-pt-guardian-name" required value="${escapeHtml(pt.guardian_name || '')}" placeholder="Nama lengkap wali" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Hubungan</label>
                <select id="edit-pt-guardian-rel" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
                  <option value="Orang Tua" ${curRel === 'Orang Tua' ? 'selected' : ''}>Orang Tua</option>
                  <option value="Ibu" ${curRel === 'Ibu' ? 'selected' : ''}>Ibu</option>
                  <option value="Ayah" ${curRel === 'Ayah' ? 'selected' : ''}>Ayah</option>
                  <option value="Wali Lainnya" ${curRel === 'Wali Lainnya' ? 'selected' : ''}>Wali Lainnya</option>
                </select>
              </div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Email Portal Wali</label>
                <input type="email" id="edit-pt-guardian-email" value="${escapeHtml(pt.guardian_email || '')}" placeholder="wali@email.com" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">No. HP / WhatsApp Wali</label>
                <input type="text" id="edit-pt-guardian-phone" value="${escapeHtml(pt.guardian_phone || '')}" placeholder="08xxxxxxxxxx" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white" />
              </div>
            </div>
            <label class="inline-flex items-center gap-2 text-xs text-slate-700 pt-1">
              <input type="checkbox" id="edit-pt-guardian-portal" ${portalChecked ? 'checked' : ''} class="rounded border-slate-300" />
              <span>Aktifkan & siapkan akses Portal Wali pasien (akun/token aktivasi dibuat hanya bila nama & email wali terisi; mengubah data wali memperbarui akun portal yang sama, tidak membuat akun baru)</span>
            </label>
          </div>

          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Perubahan Pasien</button>
        </form>
      `);
    }

    async function handleEditPatientSubmit(e, patientId) {
      e.preventDefault();
      const checkedAddSvc = Array.from(document.querySelectorAll('input[name="edit-add-svc"]:checked')).map(el => el.value);
      const res = await callServer('updatePatientRecord', {
        token: STATE.token,
        patient_id: patientId,
        full_name: document.getElementById('edit-pt-fullname').value,
        nickname: document.getElementById('edit-pt-nickname').value,
        birth_date: document.getElementById('edit-pt-birthdate').value,
        gender: document.getElementById('edit-pt-gender').value,
        status: document.getElementById('edit-pt-status').value,
        diagnosis_summary: document.getElementById('edit-pt-diag').value,
        add_services: checkedAddSvc,
        add_services_origin: (document.getElementById('edit-add-origin') || {}).value || 'NEW',
        guardian_name: document.getElementById('edit-pt-guardian-name').value,
        guardian_relation: document.getElementById('edit-pt-guardian-rel').value,
        guardian_email: document.getElementById('edit-pt-guardian-email').value,
        guardian_phone: document.getElementById('edit-pt-guardian-phone').value,
        enable_portal: document.getElementById('edit-pt-guardian-portal').checked
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        if (STATE.cache && typeof STATE.cache.clear === 'function') {
          STATE.cache.clear();
        }
        await renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal memperbarui data pasien.', 'error');
      }
    }

    async function handleDeletePatient(patientId, fullName) {
      if (!(await confirmDialog(`Hapus data pasien "${fullName}"?\nSeluruh layanan (enrollment), jadwal, sesi, paket, tagihan, dan pembayarannya ikut dihapus dari hitungan. Akun portal wali atas nama anak ini juga ikut dihapus bila wali tidak memiliki anak aktif lain (bila masih ada anak lain, akun wali tetap dan hanya tautan anak ini yang dilepas). Rekam klinis tersimpan tersembunyi. Tindakan ini tidak dapat dibatalkan.`, { confirmText: 'Hapus Pasien' }))) return;
      const res = await callServer('deletePatientRecord', {
        token: STATE.token,
        patient_id: patientId
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        if (STATE.cache && typeof STATE.cache.clear === 'function') {
          STATE.cache.clear();
        }
        if (STATE.pagination) {
          Object.keys(STATE.pagination).forEach(k => {
            if (STATE.pagination[k]) STATE.pagination[k].page = 1;
          });
        }
        await renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menghapus data pasien.', 'error');
      }
    }

    
    // ===== V77.6: Portal Wali ringkas (daftar dulu, detail & aksi setelah diketuk — seperti menu Pasien) =====
    function guardianStatusChip_(ga) {
      return ga.account_status === 'active'
        ? '<span class="rtc-chip rtc-chip-ok">Aktif</span>'
        : (ga.account_status === 'pending_activation'
          ? '<span class="rtc-chip rtc-chip-warn">Menunggu aktivasi</span>'
          : '<span class="rtc-chip rtc-chip-neutral">Belum ada login</span>');
    }
    function guardianRowHtml_(ga, i) {
      const kids = Array.isArray(ga.children_enrollments) ? ga.children_enrollments : [];
      const kidNames = kids.map(k => String(k.patient_name || '').trim()).filter(Boolean);
      const svcs = [];
      kids.forEach(k => (k.enrollments || []).forEach(en => { const c = String(en.service_code || '').trim(); if (c && svcs.indexOf(c) === -1) svcs.push(c); }));
      const svcChips = svcs.map(c => `<span class="inline-flex items-center px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200 text-[10px] font-semibold">${escapeHtml(c)}</span>`).join('');
      return `
        <button type="button" onclick="openGuardianDetail(${i})" class="rtc-prow" aria-label="Buka detail wali ${escapeHtml(ga.full_name || '')}">
          ${avList_(ga.user_id, ga.full_name)}
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${escapeHtml(ga.full_name || '-')}</span>
            <span class="block text-[11px] text-slate-500 truncate">${kidNames.length ? 'Anak: ' + escapeHtml(kidNames.join(', ')) : 'Belum ada anak terhubung'}</span>
            <span class="flex flex-wrap items-center gap-1 mt-1">${guardianStatusChip_(ga)}${svcChips}</span>
          </span>
          <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
        </button>`;
    }
    function openGuardianDetail(i) {
      const ga = (STATE.latestGuardianAccounts || [])[i];
      if (!ga) return;
      const role = STATE.user.activeRole;
      const kids = Array.isArray(ga.children_enrollments) ? ga.children_enrollments : [];
      const childBlocks = kids.length > 0 ? kids.map(ce => {
        const tags = (ce.enrollments || []).map(en =>
          `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-semibold">${escapeHtml(en.service_code)} • ${escapeHtml(en.service_name)} (${escapeHtml(en.primary_therapist_name || 'Belum Ditentukan')})</span>`
        ).join(' ');
        return `<div class="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70 space-y-1.5">
          <div class="text-xs font-bold text-slate-800">${escapeHtml(ce.patient_name)} <span class="font-mono text-[11px] text-slate-500">(${escapeHtml(ce.rm_number)})</span></div>
          <div class="flex flex-wrap gap-1.5">${tags || '<span class="text-[11px] text-slate-400">Belum ada enrollment layanan aktif.</span>'}</div>
        </div>`;
      }).join('') : '<div class="text-xs text-slate-400">Belum ada data anak / enrollment yang terhubung.</div>';
      openModal('Detail Wali', `
        <div class="space-y-3">
          <div class="flex items-center gap-3">
            ${avList_(ga.user_id, ga.full_name)}
            <div class="min-w-0">
              <div class="text-sm font-bold text-slate-900">${escapeHtml(ga.full_name || '-')}</div>
              <div class="flex flex-wrap items-center gap-1.5 mt-0.5">${guardianStatusChip_(ga)}<span class="text-[11px] text-slate-500 rtc-preserve-text">${formatMultilineHtml(ga.relationship_note || 'Orang Tua')}</span></div>
            </div>
          </div>
          <div class="text-xs text-slate-600 space-y-0.5 p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
            <div>Email: <strong class="break-all">${escapeHtml(ga.email || '-')}</strong></div>
            <div>HP/WA: <strong>${escapeHtml(ga.phone || '-')}</strong></div>
          </div>
          ${(ga.account_status === 'pending_activation' || !ga.has_login_account) ? `
          <button type="button" id="btn-reissue-act" onclick="handleReissueActivation(${jsq(ga.guardian_id)}, ${jsq(ga.user_id)}, ${jsq(ga.full_name)})" class="rtc-touch-btn w-full px-3 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold">${ga.has_login_account ? 'Buat Ulang Tautan/Token Aktivasi' : 'Buat Login & Token Aktivasi'}</button>
          <p class="text-[11px] text-slate-500">${ga.has_login_account ? 'Wali menunggu aktivasi: terbitkan token baru (berlaku 72 jam); token lama tidak berlaku lagi.' : 'Wali belum punya login portal: buat login dan terbitkan token aktivasi.'}</p>` : ''}
          <div class="grid grid-cols-2 gap-2">
            <button onclick="openResetGuardianPasswordModal(${jsq(ga.guardian_id)}, ${jsq(ga.user_id)})" class="px-2.5 py-2 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold">Reset Password</button>
            ${role === 'owner' ? `<button onclick="closeModal(); handleDeleteGuardianAccount(${jsq(ga.guardian_id)}, ${jsq(ga.user_id)}, ${jsq(ga.full_name)})" class="px-2.5 py-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold">Hapus Akun</button>` : ''}
          </div>
          <div class="space-y-2">
            <div class="text-[11px] font-semibold text-slate-400 uppercase">Anak & Layanan Terdaftar (Enrollment)</div>
            ${childBlocks}
          </div>
        </div>`);
      refreshIcons();
      const mb = document.getElementById('modal-body');
      if (window.RTC_AVATAR && mb) RTC_AVATAR.hydrateList(mb);
    }

    async function renderGuardianPortalView(container) {
      const role = STATE.user.activeRole;
      if (role !== 'owner' && role !== 'admin') {
        container.innerHTML = `<div class="saas-card p-6 text-center text-xs text-rose-600">Akses menu Portal Wali hanya untuk Owner dan Admin.</div>`;
        return;
      }

      STATE.guardianPortal = STATE.guardianPortal || { search: '', page: 1 };
      const searchVal = STATE.guardianPortal.search || '';
      const __seq = bumpSeq('guardian');
      const res = await callServer('getGuardianPortalAccounts', {
        token: STATE.token,
        search: searchVal,
        page: STATE.guardianPortal.page || 1,
        limit: 10
      });
      if (staleSeq('guardian', __seq) || STATE.activeTab !== 'guardian_portal') return;
      const gPag = (res && res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
      const rows = (res && res.success && res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
      STATE.latestGuardianAccounts = rows;
      const gSum = (res && res.data && res.data.summary) || {};

      container.innerHTML = `
        <div class="flex flex-row items-center justify-between gap-2 mb-3">
          <div>
            <h1 class="text-base sm:text-lg font-bold text-slate-900">Portal Wali & Akses Enrollment</h1>
            <p class="hidden lg:block text-xs text-slate-500">Daftar akun portal wali beserta anak & layanan (enrollment) aktif yang terhubung</p>
          </div>
        </div>

        <div class="saas-card p-3 mb-4">
          <div class="relative">
            <i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3 top-3.5"></i>
            <input type="text" id="search-guardian-portal-input" value="${escapeHtml(searchVal)}" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="none"
              placeholder="Cari nama wali, email, no. HP, nama anak, No. RM, atau layanan (TW / SI / OT)..."
              class="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-200 focus:outline-none focus:border-sky-600" />
          </div>
        </div>

        ${(gSum.pending_activation > 0) ? `
          <div class="saas-card p-3 mb-3 flex items-center justify-between gap-2 border-amber-200 bg-amber-50/60">
            <div class="text-xs text-amber-900"><strong>${gSum.pending_activation} wali menunggu aktivasi.</strong> <span class="hidden sm:inline">Terbitkan token aktivasi baru sekaligus (token lama dicabut).</span></div>
            <button type="button" onclick="openReissueBulkModal(${Number(gSum.pending_activation) || 0})" class="rtc-touch-btn shrink-0 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold">Aktivasi Ulang Semua</button>
          </div>` : ''}

        ${rows.length === 0 ? `
          <div class="saas-card p-8 text-center">
            <p class="text-sm font-semibold text-slate-700">Belum ada akun portal wali ditemukan</p>
            <p class="text-xs text-slate-400 mt-1">Data wali dapat ditambahkan saat pendaftaran pasien atau melalui tombol Edit Pasien.</p>
          </div>
        ` : `<div class="saas-card overflow-hidden rtc-plist">${rows.map((ga, i) => guardianRowHtml_(ga, i)).join('')}</div>`}

        ${renderPager(gPag, 'changeGuardianPage', 'akun wali')}
      `;

      const inp = document.getElementById('search-guardian-portal-input');
      if (inp) {
        inp.addEventListener('input', debounce(async e => {
          STATE.guardianPortal = STATE.guardianPortal || {};
          STATE.guardianPortal.search = e.target.value;
          STATE.guardianPortal.page = 1;
          const restore = snapshotFocus();
          await renderGuardianPortalView(container);
          restore();
        }, 170));
      }
      refreshIcons();
      if (window.RTC_AVATAR) RTC_AVATAR.hydrateList(container);   // V77: foto/avatar akun wali (miniatur, 1 panggilan)
    }

    /* ---------- V81.2: aktivasi ulang akun portal wali (dari menu Portal Wali) ---------- */
    function copyText_(text) {
      const done = function () { showToast('Disalin.', 'success'); };
      try {
        if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(done, function () { copyFallback_(text, done); }); return; }
      } catch (e) {}
      copyFallback_(text, done);
    }
    function copyFallback_(text, done) {   // iOS/Android lama: textarea + execCommand
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
      try { document.execCommand('copy'); done(); } catch (e) { showToast('Tidak bisa menyalin otomatis. Tekan lama pada token lalu pilih Salin.', 'error'); }
      ta.remove();
    }
    function activationMessage_(r) {
      const base = location.origin + location.pathname.replace(/index\.html$/, '');
      return 'Halo ' + (r.full_name || '') + ', berikut token aktivasi akun ' + (r.is_employee ? 'Pegawai' : 'Portal Wali') + ' RTC CARE: ' + r.token + ' (berlaku 72 jam).\nBuka ' + base + ' lalu pilih "Aktivasi di sini", masukkan email ' + r.email + ' dan token tersebut, kemudian buat kata sandi Anda.';
    }
    function activationResultRowHtml_(r, i) {
      if (r.skipped) return `<div class="p-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-600"><strong>${escapeHtml(r.full_name || r.email)}</strong> — dilewati: ${escapeHtml(r.skipped)}</div>`;
      const wa = r.wa_number ? 'https://wa.me/' + encodeURIComponent(r.wa_number) + '?text=' + encodeURIComponent(activationMessage_(r)) : '';
      return `<div class="p-2.5 rounded-xl border border-slate-200 bg-white space-y-1.5">
        <div class="text-xs font-bold text-slate-900">${escapeHtml(r.full_name || '-')} <span class="font-normal text-slate-500 break-all">• ${escapeHtml(r.email)}</span></div>
        <div class="px-2.5 py-2 rounded-lg bg-slate-100 border border-slate-200 font-mono text-sm font-bold text-slate-900 select-all break-all">${escapeHtml(r.token)}</div>
        <div class="text-[11px] text-slate-500">Berlaku 72 jam${r.created_login ? ' • login baru dibuat' : ''}${r.email_note ? ' • ' + escapeHtml(r.email_note) : ''}</div>
        <div class="flex gap-1.5">
          <button type="button" onclick="copyText_(${jsq(activationMessage_(r))})" class="rtc-touch-btn flex-1 px-2.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700">Salin Pesan</button>
          <button type="button" onclick="copyText_(${jsq(r.token)})" class="rtc-touch-btn px-2.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700">Salin Token</button>
          ${wa ? `<a href="${wa}" target="_blank" rel="noopener" class="rtc-touch-btn flex-1 text-center px-2.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">WhatsApp</a>` : ''}
        </div></div>`;
    }
    function showActivationResults_(results, title) {
      const ok = results.filter(r => !r.skipped);
      STATE.lastActivation = ok;
      openModal(title, `
        <div class="space-y-3">
          <p class="text-[11px] text-slate-600">Sampaikan token kepada ${ok.some(r => r.is_employee) ? 'pegawai' : 'wali'} secara aman. Token hanya ditampilkan sekarang; bila hilang, terbitkan ulang.</p>
          ${ok.length > 1 ? `<button type="button" onclick="copyText_(STATE.lastActivation.map(r => r.full_name + ' (' + r.email + '): ' + r.token).join('\\n'))" class="rtc-touch-btn w-full px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700">Salin semua token</button>` : ''}
          <div class="space-y-2">${results.map(activationResultRowHtml_).join('')}</div>
        </div>`, { size: 'lg' });
    }
    async function handleReissueActivation(guardianId, userId, fullName) {
      const btn = document.getElementById('btn-reissue-act');
      if (btn) { if (btn.disabled) return; btn.disabled = true; btn.textContent = 'Memproses...'; }
      const res = await callServer('regenerateGuardianActivation', { token: STATE.token, guardian_id: guardianId, user_id: userId, send_email: true });
      if (res && res.success) {
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        showToast(res.message, 'success');
        showActivationResults_([res.data], 'Token Aktivasi Baru — ' + (fullName || ''));
        renderActiveTabContent();
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Buat Ulang Tautan/Token Aktivasi'; }
        showToast((res && res.message) || 'Gagal menerbitkan token aktivasi.', 'error');
      }
    }
    function openReissueBulkModal(n) {
      openModal('Aktivasi Ulang Semua Wali', `
        <div class="space-y-3 text-xs text-slate-700">
          <p><strong>${n} wali</strong> berstatus "Menunggu aktivasi" akan mendapat token aktivasi baru (berlaku 72 jam). Token lama dicabut. Wali yang sudah aktif tidak tersentuh.</p>
          <label class="flex items-start gap-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200"><input type="checkbox" id="bulk-act-mail" class="mt-0.5" /><span>Kirim juga lewat email ke wali & owner <span class="text-slate-500">(lebih lambat; bisa dikirim lewat WhatsApp dari hasilnya)</span></span></label>
          <button type="button" id="btn-bulk-act" onclick="handleReissueBulk()" class="rtc-touch-btn w-full py-2.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold rounded-xl">Terbitkan Token Sekarang</button>
        </div>`);
    }
    async function handleReissueBulk() {
      const btn = document.getElementById('btn-bulk-act');
      if (btn) { if (btn.disabled) return; btn.disabled = true; btn.textContent = 'Memproses...'; }
      const mail = !!((document.getElementById('bulk-act-mail') || {}).checked);
      const res = await callServer('regenerateGuardianActivationBulk', { token: STATE.token, send_email: mail });
      if (res && res.success && res.data) {
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        closeModal();
        showToast(res.message, 'success');
        showActivationResults_(res.data.results || [], 'Token Aktivasi Baru (' + (res.data.issued || 0) + ' wali)');
        renderActiveTabContent();
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Terbitkan Token Sekarang'; }
        showToast((res && res.message) || 'Gagal menerbitkan token aktivasi.', 'error');
      }
    }

    function changeGuardianPage(p) {
      STATE.guardianPortal = STATE.guardianPortal || { search: '' };
      STATE.guardianPortal.page = Math.max(1, parseInt(p, 10) || 1);
      renderActiveTabContent();
    }

    function openResetGuardianPasswordModal(guardianId, userId) {
      const ga = (STATE.latestGuardianAccounts || []).find(
        x => (guardianId && String(x.guardian_id) === String(guardianId)) ||
             (userId && String(x.user_id) === String(userId))
      ) || {};

      openModal('Reset Password Akun Portal Wali', `
        <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 mb-3">
          Akun Wali: <strong>${escapeHtml(ga.full_name || '-')}</strong> (${escapeHtml(ga.email || '-')}). Kosongkan password baru untuk membuat password sementara otomatis.
        </div>
        <form onsubmit="handleResetGuardianPasswordSubmit(event, ${jsq(ga.guardian_id || guardianId)}, ${jsq(ga.user_id || userId)})" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Password Baru (Opsional, min. 8 karakter)</label>
            <input type="text" id="reset-wali-password" placeholder="Kosongkan untuk generate otomatis" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan & Reset Password</button>
        </form>
      `);
    }

    async function handleResetGuardianPasswordSubmit(e, guardianId, userId) {
      e.preventDefault();
      const newPwd = document.getElementById('reset-wali-password').value.trim();
      const res = await callServer('resetGuardianPortalPassword', {
        token: STATE.token,
        guardian_id: guardianId,
        user_id: userId,
        new_password: newPwd
      });
      if (res && res.success) {
        const tempPwd = res.data && res.data.temp_password ? res.data.temp_password : '';
        closeModal();
        showToast(res.message, 'success');
        if (tempPwd) {
          openModal('Password Baru Akun Portal Wali', `
            <div class="space-y-3 text-xs text-slate-700">
              <p>Password portal wali untuk <strong>${escapeHtml((res.data && res.data.email) || '')}</strong> telah diperbarui dan diaktifkan.</p>
              <div class="p-3 rounded-xl bg-slate-100 border border-slate-200 font-mono text-sm font-bold text-slate-900 select-all">
                ${escapeHtml(tempPwd)}
              </div>
              <p class="text-[11px] text-slate-500">Salin password di atas dan sampaikan secara aman kepada wali pasien.</p>
            </div>
          `);
        }
        await renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal mereset password akun portal wali.', 'error');
      }
    }

    async function handleDeleteGuardianAccount(guardianId, userId, fullName) {
      if (!(await confirmDialog(`Hapus akun portal wali "${fullName || ''}"? Akses login portal wali akan dinonaktifkan/dihapus.`))) return;
      const res = await callServer('deleteGuardianPortalAccount', {
        token: STATE.token,
        guardian_id: guardianId,
        user_id: userId
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        if (STATE.cache && typeof STATE.cache.clear === 'function') {
          STATE.cache.clear();
        }
        await renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menghapus akun portal wali.', 'error');
      }
    }

    
    function renderTherapistFeeDetailContent(employeeId, selectedYm) {
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(employeeId));
      if (!tr) return '<p class="text-xs text-rose-600">Data terapis tidak ditemukan.</p>';

      const ymFilter = String(selectedYm || 'ALL');
      const allDetails = Array.isArray(tr.enrollment_details) ? tr.enrollment_details : [];
      const monthly = Array.isArray(tr.monthly_breakdown) ? tr.monthly_breakdown : [];

      const monthOptions = monthly.map(m =>
        `<option value="${escapeHtml(m.year_month)}" ${ymFilter === String(m.year_month) ? 'selected' : ''}>${escapeHtml(m.month_label)} (${escapeHtml(m.year_month)})</option>`
      ).join('');

      const filteredDetails = allDetails.map(ed => {
        if (ymFilter === 'ALL') {
          return {
            enrollment_code: ed.enrollment_code || '-',
            patient_name: ed.patient_name || '-',
            rm_number: ed.rm_number || '-',
            service_code: ed.service_code || '-',
            service_name: ed.service_name || '-',
            services_count: Number(ed.total_services || 0),
            completed_sessions: Number(ed.completed_sessions || 0),
            noshow_sessions: Number(ed.noshow_sessions || 0),
            fee: Number(ed.total_fee || 0)
          };
        }
        const md = (ed.month_details && ed.month_details[ymFilter]) ? ed.month_details[ymFilter] : null;
        return {
          enrollment_code: ed.enrollment_code || '-',
          patient_name: ed.patient_name || '-',
          rm_number: ed.rm_number || '-',
          service_code: ed.service_code || '-',
          service_name: ed.service_name || '-',
          services_count: md ? Number(md.services_count || 0) : 0,
          completed_sessions: md ? Number(md.completed_sessions || 0) : 0,
          noshow_sessions: md ? Number(md.noshow_sessions || 0) : 0,
          fee: md ? Number(md.fee || 0) : 0
        };
      }).filter(item => ymFilter === 'ALL' || item.services_count > 0 || item.completed_sessions > 0 || item.noshow_sessions > 0);

      const enrollHtml = filteredDetails.length === 0
        ? `<p class="text-xs text-slate-400">Belum ada enrollment yang dikerjakan pada periode ${ymFilter === 'ALL' ? 'ini' : escapeHtml(ymFilter)}.</p>`
        : filteredDetails.map(ed => `
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div class="text-xs font-bold text-slate-900">
                  <span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-bold mr-1">${escapeHtml(ed.service_code)}</span>
                  ${escapeHtml(ed.patient_name)} <span class="font-mono text-[10px] text-slate-500">(${escapeHtml(ed.rm_number)})</span>
                </div>
                <div class="text-[11px] text-slate-500 mt-0.5">
                  Enrollment: <span class="font-mono">${escapeHtml(ed.enrollment_code)}</span> • Layanan Dikerjakan: <strong>${ed.services_count}</strong> (${ed.completed_sessions} selesai, ${ed.noshow_sessions} no-show)
                </div>
              </div>
              <div class="text-xs font-bold text-emerald-700 shrink-0">${formatRupiah(ed.fee)}</div>
            </div>
          `).join('');

      const filteredMonthly = ymFilter === 'ALL'
        ? monthly
        : monthly.filter(mb => String(mb.year_month) === ymFilter);

      const monthHtml = filteredMonthly.length === 0
        ? '<p class="text-xs text-slate-400">Belum ada rekap bulanan.</p>'
        : filteredMonthly.map(mb => `
            <div class="p-2.5 rounded-lg border border-slate-100 bg-white flex items-center justify-between text-xs">
              <div>
                <span class="font-semibold text-slate-800">${escapeHtml(mb.month_label)}</span>
                <span class="text-slate-500"> • ${Number(mb.services_count || 0)} layanan (${Number(mb.completed_sessions || 0)} selesai)</span>
              </div>
              <span class="font-bold text-emerald-700">${formatRupiah(mb.total_fee || 0)}</span>
            </div>
          `).join('');

      return `
        <div class="space-y-4">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <label for="detail-fee-month-select" class="text-xs font-semibold text-slate-700 whitespace-nowrap">Bulan:</label>
              <select id="detail-fee-month-select" onchange="onTherapistDetailMonthChange(${jsq(tr.employee_id)}, this.value)"
                class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800">
                <option value="ALL" ${ymFilter === 'ALL' ? 'selected' : ''}>Semua Bulan</option>
                ${monthOptions}
              </select>
            </div>
            <button type="button" onclick="exportTherapistDetailPdf(${jsq(tr.employee_id)}, document.getElementById('detail-fee-month-select').value)"
              class="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold rounded-lg shrink-0">
              Ekspor PDF Rincian
            </button>
          </div>
          <div>
            <div class="text-xs font-bold text-slate-800 mb-2">Fee per Enrollment yang Dikerjakan</div>
            <div class="space-y-2">${enrollHtml}</div>
          </div>
          <div>
            <div class="text-xs font-bold text-slate-800 mb-2">Akumulasi Bulanan Terapis</div>
            <div class="space-y-1.5">${monthHtml}</div>
          </div>
        </div>
      `;
    }

    function openTherapistEnrollmentFeeModal(employeeId) {
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(employeeId));
      if (!tr) return;
      const defaultMonth = (Array.isArray(tr.monthly_breakdown) && tr.monthly_breakdown[0] && tr.monthly_breakdown[0].year_month)
        ? String(tr.monthly_breakdown[0].year_month)
        : 'ALL';
      openModal(`Rincian Fee Enrollment — ${tr.full_name}`, renderTherapistFeeDetailContent(employeeId, defaultMonth));
    }

    function onTherapistDetailMonthChange(employeeId, ymVal) {
      const bodyEl = document.getElementById('modal-body');
      if (bodyEl) {
        bodyEl.innerHTML = renderTherapistFeeDetailContent(employeeId, ymVal);
      }
    }

    function exportTherapistDetailPdf(employeeId, ymVal) {
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(employeeId));
      if (!tr) return;

      const selectedMonth = String(ymVal || 'ALL');
      const allDetails = Array.isArray(tr.enrollment_details) ? tr.enrollment_details : [];
      const monthly = Array.isArray(tr.monthly_breakdown) ? tr.monthly_breakdown : [];
      const matchedMonthObj = monthly.find(m => String(m.year_month) === selectedMonth) || null;

      const periodTitle = selectedMonth === 'ALL'
        ? 'Semua Bulan (Akumulasi Keseluruhan)'
        : `${matchedMonthObj ? matchedMonthObj.month_label : selectedMonth} (${selectedMonth})`;

      // V82: rincian per enrollment lengkap dengan tanggal tiap tindakan (sumber: enrollment_details[].actions dari server)
      const inMonth_ = d => selectedMonth === 'ALL' || String(d || '').slice(0, 7) === selectedMonth;
      const groups = allDetails.map(ed => {
        let acts = Array.isArray(ed.actions) ? ed.actions.filter(x => inMonth_(x.date)) : null;
        let legacy = null;
        if (acts === null) {
          // payload lama tanpa rincian tanggal: tampilkan ringkasan agar laporan tetap benar
          const md = selectedMonth === 'ALL' ? null : ((ed.month_details && ed.month_details[selectedMonth]) || null);
          const fee = selectedMonth === 'ALL' ? Number(ed.total_fee || 0) : (md ? Number(md.fee || 0) : 0);
          const cnt = selectedMonth === 'ALL' ? Number(ed.total_services || 0) : (md ? Number(md.services_count || 0) : 0);
          if (fee > 0 || cnt > 0) legacy = { fee: fee, count: cnt };
          acts = [];
        }
        acts = acts.slice().sort((x, y) => (String(x.date) + ' ' + String(x.time)).localeCompare(String(y.date) + ' ' + String(y.time)));
        const fee = legacy ? legacy.fee : acts.reduce((t, x) => t + (Number(x.fee) || 0), 0);
        return {
          patient_name: ed.patient_name || '-', rm_number: ed.rm_number || '-', enrollment_code: ed.enrollment_code || '-',
          service_code: ed.service_code || '-', service_name: ed.service_name || '-',
          acts: acts, legacy: legacy, fee: fee,
          done: acts.filter(x => x.kind !== 'No-Show').length, ns: acts.filter(x => x.kind === 'No-Show').length
        };
      }).filter(g => g.acts.length > 0 || g.legacy)
        .sort((x, y) => String(x.patient_name).localeCompare(String(y.patient_name), 'id') || String(x.service_code).localeCompare(String(y.service_code)));

      const totalActions = groups.reduce((t, g) => t + (g.legacy ? g.legacy.count : g.acts.length), 0);
      const totalFee = groups.reduce((t, g) => t + g.fee, 0);
      const totalNs = groups.reduce((t, g) => t + g.ns, 0);
      const th_ = 'padding:6px 8px;border-bottom:1px solid #cbd5e1;background:#f1f5f9;color:#475569;font-size:11px;text-align:';
      const td_ = 'padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:12px;';
      const dLong_ = ymd => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
        if (!m) return escapeHtml(String(ymd || '-'));
        const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        return DAY_ID_[dt.getUTCDay()] + ', ' + (+m[3]) + ' ' + MON_ID_[+m[2] - 1] + ' ' + m[1];
      };
      const blocksHtml = groups.length === 0
        ? '<p style="padding:14px;text-align:center;color:#64748b;font-size:12px;border:1px solid #e2e8f0;border-radius:8px;">Tidak ada layanan/enrollment yang dikerjakan pada periode ini.</p>'
        : groups.map(g => `
          <div style="margin:0 0 14px;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;page-break-inside:avoid;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 10px;background:#f8fafc;border-bottom:1px solid #cbd5e1;">
              <div>
                <div style="font-weight:700;font-size:13px;">${escapeHtml(g.patient_name)} <span style="font-weight:400;color:#64748b;">(${escapeHtml(g.rm_number)})</span></div>
                <div style="font-size:11px;color:#64748b;margin-top:2px;">${escapeHtml(g.service_code)} • ${escapeHtml(g.service_name)} &nbsp;|&nbsp; Enrollment: ${escapeHtml(g.enrollment_code)}</div>
              </div>
              <div style="text-align:right;white-space:nowrap;">
                <div style="font-weight:700;font-size:13px;color:#047857;">${formatRupiah(g.fee)}</div>
                <div style="font-size:11px;color:#64748b;">${g.legacy ? g.legacy.count : g.acts.length} tindakan${g.ns ? ' (' + g.ns + ' no-show)' : ''}</div>
              </div>
            </div>
            <table style="width:100%;border-collapse:collapse;table-layout:fixed;">
              <thead><tr>
                <th style="${th_}center;width:34px;">No</th><th style="${th_}left;width:34%;">Tanggal Tindakan</th><th style="${th_}left;width:58px;">Jam</th>
                <th style="${th_}left;">Jenis Tindakan</th><th style="${th_}right;width:96px;">Fee</th>
              </tr></thead>
              <tbody>${g.legacy
                ? `<tr><td colspan="5" style="${td_}color:#64748b;text-align:center;">Rincian tanggal belum tersedia pada data ini (muat ulang aplikasi lalu buka lagi). Ringkasan: ${g.legacy.count} tindakan.</td></tr>`
                : g.acts.map((x, i) => `<tr>
                    <td style="${td_}text-align:center;color:#64748b;">${i + 1}</td>
                    <td style="${td_}font-weight:600;">${dLong_(x.date)}</td>
                    <td style="${td_}color:#475569;">${escapeHtml(x.time || '-')}</td>
                    <td style="${td_}">${escapeHtml(x.kind)}</td>
                    <td style="${td_}text-align:right;font-weight:600;">${formatRupiah(x.fee)}</td>
                  </tr>`).join('')}</tbody>
            </table>
          </div>`).join('');

      const printHtml = `
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8" />
          <title>Rincian Fee Terapis — ${escapeHtml(tr.full_name)}</title>
        </head>
        <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a;margin:16px;">
          <div style="border-bottom:2px solid #0f172a;padding-bottom:8px;margin-bottom:12px;">
            <h1 style="margin:0;font-size:18px;">Rincian Fee Terapis</h1>
            <div style="font-size:12px;color:#475569;margin-top:3px;">RTC CARE — Home Therapy Cendrawasih</div>
          </div>
          <table style="width:100%;border-collapse:collapse;margin-bottom:12px;font-size:12px;">
            <tr><td style="padding:2px 0;color:#64748b;width:90px;">Terapis</td><td style="padding:2px 0;font-weight:700;">${escapeHtml(tr.full_name)}</td></tr>
            <tr><td style="padding:2px 0;color:#64748b;">Periode</td><td style="padding:2px 0;font-weight:700;">${escapeHtml(periodTitle)}</td></tr>
            <tr><td style="padding:2px 0;color:#64748b;">Dicetak</td><td style="padding:2px 0;">${escapeHtml(fmtWibLong_(new Date().toISOString()))}</td></tr>
          </table>
          <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
            <div style="flex:1;min-width:110px;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;"><div style="font-size:11px;color:#64748b;">Pasien / Enrollment</div><div style="font-size:15px;font-weight:700;">${groups.length}</div></div>
            <div style="flex:1;min-width:110px;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;"><div style="font-size:11px;color:#64748b;">Tindakan Dikerjakan</div><div style="font-size:15px;font-weight:700;">${totalActions}${totalNs ? ' <span style="font-size:11px;font-weight:400;color:#64748b;">(' + totalNs + ' no-show)</span>' : ''}</div></div>
            <div style="flex:1;min-width:110px;border:1px solid #a7f3d0;background:#ecfdf5;border-radius:8px;padding:8px 10px;"><div style="font-size:11px;color:#047857;">Total Fee</div><div style="font-size:15px;font-weight:700;color:#047857;">${formatRupiah(totalFee)}</div></div>
          </div>
          ${blocksHtml}
          <div style="display:flex;justify-content:space-between;font-weight:700;font-size:14px;border-top:2px solid #0f172a;padding-top:8px;margin-top:6px;"><span>TOTAL FEE</span><span>${formatRupiah(totalFee)}</span></div>
        </body>
        </html>
      `;

      openPrintSheet('Rincian Fee Terapis — ' + (tr.full_name || ''), printHtml, fnameV98_(['Rekap Fee Layanan', tr.full_name, selectedMonth === 'ALL' ? 'Semua Periode' : (matchedMonthObj ? matchedMonthObj.month_label : selectedMonth)]));
    }

    function exportMonthlyFeePdf(targetYm) {
      const monthlyAcc = Array.isArray(STATE.latestMonthlyFeeAccumulation) ? STATE.latestMonthlyFeeAccumulation : [];
      const selectedMonths = (!targetYm || targetYm === 'ALL')
        ? monthlyAcc
        : monthlyAcc.filter(m => String(m.year_month) === String(targetYm));

      const monthsToRender = selectedMonths.length > 0 ? selectedMonths : [{
        year_month: targetYm && targetYm !== 'ALL' ? targetYm : wibTodayYmd_().slice(0, 7),
        month_label: 'Periode Laporan',
        services_count: 0,
        completed_sessions: 0,
        noshow_sessions: 0,
        services_by_code: {},
        total_fee: 0,
        therapists: []
      }];

      const blocksHtml = monthsToRender.map(m => {
        const svcEntries = Object.keys(m.services_by_code || {});
        const svcSummary = svcEntries.length > 0
          ? svcEntries.map(k => `${escapeHtml(k)}: ${Number(m.services_by_code[k] || 0)} layanan`).join(' • ')
          : '0 layanan';

        const thRows = Array.isArray(m.therapists) && m.therapists.length > 0
          ? m.therapists.map(t => {
              if (t.is_admin && t.admin) {
                const ad = t.admin;
                return `
                <tr>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(t.full_name || '-')} <span style="color:#92400e;font-size:10px;">(Admin)</span></td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-size:11px;">Gaji Pokok ${formatRupiah(ad.base)} • Kehadiran ${formatRupiah(ad.attendance_total)} • Over Time ${formatRupiah(ad.ot_total)}</td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center;">-</td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center;">${Number(ad.attendance_days || 0)} hari hadir (${Number(ad.attendance_days_weekday || 0)} weekday, ${Number(ad.attendance_days_weekend || 0)} weekend${ad.attendance_days_holiday ? ', ' + ad.attendance_days_holiday + ' libur' : ''}) / ${Number(ad.ot_hours || 0)} jam OT</td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${formatRupiah(t.total_fee || 0)}</td>
                </tr>`;
              }
              const tSvcText = Object.keys(t.services_by_code || {}).length > 0
                ? Object.keys(t.services_by_code).map(k => `${escapeHtml(k)} (${Number(t.services_by_code[k] || 0)})`).join(', ')
                : escapeHtml(t.service_code || '-');
              return `
                <tr>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(t.full_name || '-')}</td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${tSvcText}</td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center;">${Number(t.services_count || 0)}</td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center;">${Number(t.completed_sessions || 0)} selesai / ${Number(t.noshow_sessions || 0)} NS</td>
                  <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${formatRupiah(t.total_fee || 0)}</td>
                </tr>
              `;
            }).join('')
          : `<tr><td colspan="5" style="padding:10px;text-align:center;color:#64748b;">Tidak ada rincian fee terapis pada bulan ini.</td></tr>`;

        return `
          <div style="margin-bottom:24px;border:1px solid #cbd5e1;border-radius:10px;padding:14px;">
            <div style="display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid #e2e8f0;padding-bottom:8px;margin-bottom:10px;">
              <div>
                <div style="font-size:15px;font-weight:700;color:#0f172a;">Periode: ${escapeHtml(m.month_label)} (${escapeHtml(m.year_month)})</div>
                <div style="font-size:12px;color:#475569;margin-top:2px;">Jumlah Layanan Dikerjakan: <strong>${Number(m.services_count || 0)} layanan</strong> (${svcSummary})</div>
              </div>
                          </div>
            <table style="width:100%;border-collapse:collapse;font-size:12px;">
              <thead>
                <tr style="background:#f8fafc;color:#475569;text-align:left;">
                  <th style="padding:8px;border-bottom:1px solid #cbd5e1;">Nama Terapis</th>
                  <th style="padding:8px;border-bottom:1px solid #cbd5e1;">Layanan Dikerjakan</th>
                  <th style="padding:8px;border-bottom:1px solid #cbd5e1;text-align:center;">Jml Layanan</th>
                  <th style="padding:8px;border-bottom:1px solid #cbd5e1;text-align:center;">Sesi</th>
                  <th style="padding:8px;border-bottom:1px solid #cbd5e1;text-align:right;">Akumulasi Fee</th>
                </tr>
              </thead>
              <tbody>${thRows}</tbody>
              <tfoot><tr><td colspan="4" style="padding:8px;font-weight:700;">TOTAL FEE</td><td style="padding:8px;text-align:right;font-weight:700;">${formatRupiah(m.total_fee || 0)}</td></tr></tfoot>
            </table>
          </div>
        `;
      }).join('');

      const printHtml = `
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8" />
          <title>Laporan Akumulasi Fee Terapis Bulanan — RTC CARE</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 24px; }
            @media print { .no-print { display: none; } body { margin: 12px; } }
          </style>
        </head>
        <body>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;">
            <div>
              <h1 style="margin:0;font-size:18px;">Laporan Akumulasi Fee Terapis Bulanan</h1>
              <p style="margin:4px 0 0;font-size:12px;color:#64748b;">RTC CARE • Rekap Fee Berdasarkan Enrollment & Jumlah Layanan Dikerjakan</p>
            </div>
            <button class="no-print" onclick="window.print()" style="padding:8px 14px;background:#0f172a;color:#fff;border:none;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">Cetak / Simpan PDF</button>
          </div>
          ${blocksHtml}
        </body>
        </html>
      `;

      openPrintSheet('Laporan Akumulasi Fee Terapis Bulanan', printHtml, fnameV98_(['Rekap Fee Layanan', 'Semua Terapis', (!targetYm || targetYm === 'ALL') ? 'Semua Periode' : monthsToRender[0].month_label]));
    }

        async function handleHandoverSubmit(e, enrollmentId) {
      e.preventDefault();
      const res = await callServer('assignOrHandoverEnrollmentTherapist', {
        token: STATE.token,
        enrollment_id: enrollmentId,
        new_therapist_id: document.getElementById('ho-therapist').value,
        reason: document.getElementById('ho-reason').value,
        clinical_summary: document.getElementById('ho-summary').value,
        precautions: document.getElementById('ho-precautions').value
      });
      if (res && res.success) {
        STATE.catalogs = STATE.catalogs || {};
        STATE.catalogs.packages = null;
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal memproses handover.', 'error');
      }
    }

    const NON_TW_ASSESSMENT_13_FIELDS_UI = [
      { key: 'vestibular', label: '1. Vestibular', placeholder: 'Ketik penjabaran respon vestibular (keseimbangan, gerak, gravitasi)...' },
      { key: 'propioseptif', label: '2. Propioseptif', placeholder: 'Ketik penjabaran respon propioseptif (kesadaran sendi, otot, tekanan)...' },
      { key: 'taktil', label: '3. Taktil', placeholder: 'Ketik penjabaran respon taktil (sentuhan, tekstur, kepekaan raba)...' },
      { key: 'auditory', label: '4. Auditory', placeholder: 'Ketik penjabaran respon auditory (pendengaran, kepekaan/proses suara)...' },
      { key: 'visual', label: '5. Visual', placeholder: 'Ketik penjabaran respon visual (penglihatan, atensi & persepsi visual)...' },
      { key: 'gustatory', label: '6. Gustatory', placeholder: 'Ketik penjabaran respon gustatory (pengecapan & toleransi rasa)...' },
      { key: 'olvactory', label: '7. Olfactory', placeholder: 'Ketik penjabaran respon olfactory (penciuman & kepekaan aroma)...' },
      { key: 'motorik_halus', label: '8. Motorik Halus', placeholder: 'Ketik penjabaran kemampuan motorik halus & koordinasi tangan...' },
      { key: 'kognitif', label: '9. Kognitif', placeholder: 'Ketik penjabaran kemampuan kognitif, atensi, & pemecahan masalah...' },
      { key: 'sosialisasi', label: '10. Sosialisasi', placeholder: 'Ketik penjabaran interaksi sosial, kontak mata, & regulasi emosi...' },
      { key: 'diagnosa', label: '11. Diagnosa', placeholder: 'Ketik penjabaran diagnosa klinis asesmen awal...' },
      { key: 'rekomendasi_terapi', label: '12. Rekomendasi Terapi', placeholder: 'Ketik penjabaran rekomendasi frekuensi & pendekatan terapi...' },
      { key: 'tujuan_jangka_pendek', label: '13. Tujuan Jangka Pendek', placeholder: 'Ketik rumusan tujuan jangka pendek pada poin ke-13...' },
      { key: 'kesimpulan_hasil_asesmen', label: '14. Kesimpulan Hasil Assesment', placeholder: 'Ketik kesimpulan hasil assesment (ringkas & mudah dipahami orang tua/wali). Butir ini tampil di laporan Wali setelah disetujui Owner...' }
    ];

    function parseNonTwAssessmentItemsClient_(verObj, fieldDefs) {
      const defs = Array.isArray(fieldDefs) && fieldDefs.length > 0 ? fieldDefs : NON_TW_ASSESSMENT_13_FIELDS_UI;
      const out = {};
      defs.forEach(f => { out[f.key] = ''; });
      if (!verObj) return out;
      if (verObj.items_13 && typeof verObj.items_13 === 'object') {
        defs.forEach(f => { out[f.key] = String(verObj.items_13[f.key] || ''); });
        return out;
      }
      try {
        const parsed = typeof verObj.service_specific_json === 'string'
          ? JSON.parse(verObj.service_specific_json || '{}')
          : (verObj.service_specific_json || {});
        const src = (parsed && parsed.assessment_13_items) ? parsed.assessment_13_items : ((parsed && parsed.assessment_items) ? parsed.assessment_items : parsed);
        defs.forEach(f => { out[f.key] = String((src && src[f.key]) || ''); });
      } catch (e) {}
      if (!out.tujuan_jangka_pendek && verObj.plan_summary) {
        out.tujuan_jangka_pendek = String(verObj.plan_summary || '');
      }
      return out;
    }

    const TW_ASSESSMENT_11_FIELDS_UI = [
      { key: 'keluhan_bahasa_bicara', label: '1. Apakah keluhan Bahasa bicara yang dialami oleh anak?', placeholder: 'Ketik penjabaran keluhan bahasa & bicara anak...' },
      { key: 'cara_meminta_sesuatu', label: '2. Bagaimana Cara anak meminta sesuatu?', placeholder: 'Ketik penjabaran cara anak meminta sesuatu...' },
      { key: 'kata_yang_diucapkan', label: '3. Kata apa sajakah yang sudah bisa diucapkan oleh anak?', placeholder: 'Ketik penjabaran kosakata/bunyi yang sudah dapat diucapkan anak...' },
      { key: 'bahasa_reseptif', label: '4a. Permasalahan Bahasa — Kemampuan Bahasa reseptif anak', placeholder: 'Ketik penjabaran kemampuan bahasa reseptif anak...' },
      { key: 'bahasa_ekspresif', label: '4b. Permasalahan Bahasa — Kemampuan Bahasa ekspresif anak', placeholder: 'Ketik penjabaran kemampuan bahasa ekspresif anak...' },
      { key: 'bicara_artikulasi', label: '5a. Permasalahan Bicara — Kemampuan artikulasi', placeholder: 'Ketik penjabaran kemampuan artikulasi...' },
      { key: 'bicara_oral_motor', label: '5b. Permasalahan Bicara — Kemampuan oral motor', placeholder: 'Ketik penjabaran kemampuan oral motor...' },
      { key: 'irama_kelancaran', label: '6. Permasalahan irama kelancaran', placeholder: 'Ketik penjabaran permasalahan irama & kelancaran...' },
      { key: 'permasalahan_suara', label: '7. Permasalahan suara', placeholder: 'Ketik penjabaran permasalahan suara...' },
      { key: 'menelan_tekstur_makanan', label: '8a. Permasalahan menelan — Kemampuan menelan tekstur makanan', placeholder: 'Ketik penjabaran kemampuan menelan tekstur makanan...' },
      { key: 'diagnosa', label: '9. Diagnosa', placeholder: 'Ketik penjabaran diagnosa asesmen awal Terapi Wicara...' },
      { key: 'rekomendasi_terapi', label: '10. Rekomendasi Terapi', placeholder: 'Ketik penjabaran rekomendasi terapi...' },
      { key: 'tujuan_jangka_pendek', label: '11. Tujuan Jangka Pendek', placeholder: 'Ketik penjabaran tujuan jangka pendek...' },
      { key: 'kesimpulan_hasil_asesmen', label: '12. Kesimpulan Hasil Assesment', placeholder: 'Ketik kesimpulan hasil assesment (ringkas & mudah dipahami orang tua/wali). Butir ini tampil di laporan Wali setelah disetujui Owner...' }
    ];

    function isTwServiceCode_(codeOrName) {
      const s = String(codeOrName || '').trim().toUpperCase();
      return s === 'TW' || s === 'TERAPI_WICARA' || s.indexOf('WICARA') !== -1;
    }

    function parseTwAssessmentItemsClient_(verObj, fieldDefs) {
      const defs = Array.isArray(fieldDefs) && fieldDefs.length > 0 ? fieldDefs : TW_ASSESSMENT_11_FIELDS_UI;
      const out = {};
      defs.forEach(f => { out[f.key] = ''; });
      if (!verObj) return out;
      if (verObj.items_11 && typeof verObj.items_11 === 'object') {
        defs.forEach(f => { out[f.key] = String(verObj.items_11[f.key] || ''); });
        return out;
      }
      try {
        const parsed = typeof verObj.service_specific_json === 'string'
          ? JSON.parse(verObj.service_specific_json || '{}')
          : (verObj.service_specific_json || {});
        const src = (parsed && parsed.assessment_11_items) ? parsed.assessment_11_items : parsed;
        defs.forEach(f => { out[f.key] = String((src && src[f.key]) || ''); });
      } catch (e) {}
      return out;
    }

    function parseTwRevisionEntryClient_(revObj, fieldDefs) {
      const defs = Array.isArray(fieldDefs) && fieldDefs.length > 0 ? fieldDefs : TW_ASSESSMENT_11_FIELDS_UI;
      const mapLabel = {};
      defs.forEach(f => { mapLabel[f.key] = f.label; });
      const rawNote = String((revObj && revObj.addendum_note) || '').trim();
      const reason = String((revObj && revObj.reason) || '').trim();
      const dateStr = wibDateOnly_((revObj && revObj.created_at) || '');
      try {
        const obj = JSON.parse(rawNote);
        if (obj && (obj.type === 'tw_assessment_column_revision' || obj.type === 'assessment_column_revision' || obj.field_key)) {
          const fKey = obj.field_key || '';
          const fLabel = obj.field_label || mapLabel[fKey] || fKey;
          return {
            dateStr: dateStr,
            versionNumber: obj.version_number || '',
            fieldKey: fKey,
            fieldLabel: fLabel,
            previousValue: obj.previous_value || '',
            revisedValue: obj.revised_value || '',
            reason: obj.reason || reason
          };
        }
      } catch (e) {}
      return {
        dateStr: dateStr,
        versionNumber: '',
        fieldKey: '',
        fieldLabel: 'Catatan Revisi',
        previousValue: '',
        revisedValue: rawNote,
        reason: reason
      };
    }

    /**
     * ========================================================================
     * REKAM MEDIS KLINIS (ASESMEN AWAL 11 BUTIR KHUSUS TW, REVISI KOLOM & SOAP)
     * ========================================================================
     */
    async function openClinicalDrawerModal(enrollmentId, patientName, serviceCode, section, preRes) {
      // V66: pemanggilan dari daftar (tanpa argumen ke-4) selalu membuka hub 3 pilihan; refresh setelah simpan kembali ke bagian terakhir
      STATE.clinicalSection = (typeof section === 'string') ? section : '';
      openModal(`Rekam Klinis ${serviceCode} — ${patientName}`, '<div class="py-6 text-center text-xs text-slate-400">Memuat dokumen klinis...</div>', { size: 'xl' });
      const res = preRes || await callServer('getClinicalRecordsByEnrollment', { token: STATE.token, enrollment_id: enrollmentId });
      if (!res || !res.success || !res.data) {
        document.getElementById('modal-body').innerHTML = `<p class="text-xs text-rose-600">${escapeHtml((res && res.message) || 'Gagal memuat.')}</p>`;
        return;
      }

      const d = res.data;
      if (d.role === 'wali') {
        const reps = Array.isArray(d.publishedReports) ? d.publishedReports : [];
        const cardHtml = r => {
            if (r.type === 'Laporan Hasil Asesmen') {
              return `
                <div class="p-3.5 rounded-xl bg-amber-50/60 border border-amber-200 space-y-2.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-bold text-amber-900">Laporan Hasil Asesmen${r.service_code ? ' — ' + escapeHtml(r.service_code) : ''}</span>
                    <span class="text-[11px] text-slate-500">${escapeHtml(String(r.published_at || '').slice(0, 10))}</span>
                  </div>
                  <div class="p-2.5 rounded-lg bg-white border border-amber-100 space-y-1 text-xs text-slate-700">
                    <div class="font-semibold text-slate-800">Kesimpulan Hasil Assesment (Poin ${Number(r.conclusion_point) || ''})</div>
                    <p class="leading-relaxed rtc-preserve-text text-slate-700">${formatMultilineHtml(r.conclusion || r.content || '-')}</p>
                  </div>
                </div>
              `;
            }
            if (r.type === 'Laporan Evaluasi Berkala') {
              return `
                <div class="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-2.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-bold text-emerald-900">${escapeHtml(r.type)}</span>
                    <span class="text-[11px] text-slate-500">${escapeHtml(String(r.published_at || '').slice(0, 10))}</span>
                  </div>
                  <div class="p-2.5 rounded-lg bg-white border border-emerald-100 space-y-1 text-xs text-slate-700">
                    <div class="font-semibold text-slate-800">Acuan Tujuan Jangka Pendek Sebelumnya</div>
                    <p class="leading-relaxed rtc-preserve-text text-slate-600">${formatMultilineHtml(r.baseline_goal || '-')}</p>
                  </div>
                  <div class="p-2.5 rounded-lg bg-white border border-emerald-100 space-y-1 text-xs text-slate-700">
                    <div class="font-semibold text-slate-800">Kondisi & Perkembangan Anak Saat Ini</div>
                    <p class="leading-relaxed rtc-preserve-text text-slate-600">${formatMultilineHtml(r.current_condition || '-')}</p>
                  </div>
                  <div class="p-2.5 rounded-lg bg-white border border-emerald-100 space-y-1 text-xs text-slate-700">
                    <div class="font-semibold text-slate-800">Kesimpulan Evaluasi</div>
                    <p class="leading-relaxed rtc-preserve-text text-slate-600">${formatMultilineHtml(r.conclusion || r.content || '-')}</p>
                  </div>
                  <div class="p-2.5 rounded-lg bg-white border border-emerald-100 space-y-1 text-xs text-slate-700">
                    <div class="font-semibold text-slate-800">Tujuan Jangka Pendek Baru & Saran Latihan di Rumah</div>
                    <p class="leading-relaxed rtc-preserve-text text-slate-600"><strong>Tujuan Jangka Pendek Baru:</strong><br>${formatMultilineHtml(r.next_short_term_goals || '-')}</p>
                    <p class="leading-relaxed rtc-preserve-text text-slate-600 mt-1"><strong>Latihan di Rumah:</strong><br>${formatMultilineHtml(r.home_tip || '-')}</p>
                  </div>
                </div>
              `;
            }
            const actText = r.activity || '';
            const respText = r.response || r.content || '';
            const homeText = r.home_tip || '';
            return `
              <div class="p-3.5 rounded-xl bg-sky-50/60 border border-sky-100 space-y-2.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-bold text-sky-900">${escapeHtml(r.type || 'Ringkasan Sesi')}</span>
                  <span class="text-[11px] text-slate-400">${escapeHtml(String(r.published_at || '').slice(0, 10))}</span>
                </div>
                <div class="p-2.5 rounded-lg bg-white border border-sky-100 space-y-1 text-xs text-slate-700">
                  <div class="font-semibold text-slate-800">Aktivitas Terapi yang Dilakukan</div>
                  <p class="leading-relaxed text-slate-600">${escapeHtml(actText || '-')}</p>
                </div>
                <div class="p-2.5 rounded-lg bg-white border border-sky-100 space-y-1 text-xs text-slate-700">
                  <div class="font-semibold text-slate-800">Respon dan Pencapaian Anak</div>
                  <p class="leading-relaxed text-slate-600">${escapeHtml(respText || '-')}</p>
                </div>
                <div class="p-2.5 rounded-lg bg-white border border-sky-100 space-y-1 text-xs text-slate-700">
                  <div class="font-semibold text-slate-800">Rekomendasi Latihan Dirumah (Home Program)</div>
                  <p class="leading-relaxed rtc-preserve-text text-slate-600">${formatMultilineHtml(homeText || '-')}</p>
                </div>
              </div>
            `;
        };
        const asmReps = reps.filter(r => r.type === 'Laporan Hasil Asesmen');
        const evalReps = reps.filter(r => r.type === 'Laporan Evaluasi Berkala');
        const sessReps = reps.filter(r => r.type !== 'Laporan Hasil Asesmen' && r.type !== 'Laporan Evaluasi Berkala');
        const listHtml = (list, empty) => list.length === 0
          ? `<p class="text-xs text-slate-400 text-center py-4">${empty}</p>`
          : `<div class="space-y-2.5">${list.map(cardHtml).join('')}</div>`;
        clinicalHubRender_({
          topHtml: reps.length === 0 ? '<p class="text-xs text-slate-500">Belum ada catatan yang disetujui Supervisor dan dipublikasikan untuk layanan ini.</p>' : '',
          sections: [
            { key: 'assess', title: 'Catatan Asesmen', icon: 'clipboard-list', desc: asmReps.length + ' catatan', html: listHtml(asmReps, 'Belum ada catatan asesmen.') },
            { key: 'sessions', title: 'Catatan Sesi Tindakan', icon: 'notebook-pen', desc: sessReps.length + ' catatan', html: listHtml(sessReps, 'Belum ada catatan sesi tindakan.') },
            { key: 'evals', title: 'Catatan Evaluasi Berkala', icon: 'trending-up', desc: evalReps.length + ' catatan', html: listHtml(evalReps, 'Belum ada catatan evaluasi berkala.') }
          ]
        });
        return;
      }

      STATE.legacyRec = STATE.legacyRec || {};
      STATE.legacyRec[enrollmentId] = d.legacyRecord || null;
      const legacyTopHtml = (d.legacyRecord && (d.legacyRecord.is_legacy || d.legacyRecord.has_content))
        ? `<div class="space-y-1.5">${legacyCompactHtml_(d.legacyRecord, { open: false })}<button type="button" onclick="openLegacyRecordModal(${jsq(enrollmentId)}, ${jsq(patientName)}, ${jsq(serviceCode)}, true)" class="text-[11px] font-semibold text-violet-700 hover:underline">${(d.legacyRecord.permissions && d.legacyRecord.permissions.can_edit_summary) ? 'Kelola Rekam Lama (ringkasan & arsip)' : 'Buka Rekam Lama'}</button></div>`
        : '';
      const isTw = typeof d.isTerapiWicara === 'boolean'
        ? d.isTerapiWicara
        : isTwServiceCode_(serviceCode || (d.enrollment && (d.enrollment.service_code || d.enrollment.service_name)));

      const otherEnrolls = Array.isArray(d.otherEnrollments) ? d.otherEnrollments : [];
      const otherEnrollHtml = otherEnrolls.length > 0 ? `
        <div class="p-3 rounded-xl bg-sky-50/70 border border-sky-200 space-y-1.5">
          <div class="text-[11px] font-bold text-sky-900">Konteks Enrollment Layanan Lain Pasien Ini (Acuan Terintegrasi)</div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
            ${otherEnrolls.map(oe => `
              <div class="p-2.5 rounded-lg bg-white border border-sky-100 text-[11px] text-slate-700 space-y-0.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-bold text-slate-900">${escapeHtml(oe.service_code || oe.service_name || 'Layanan')} (${escapeHtml(oe.enrollment_code)})</span>
                  <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">${escapeHtml(oe.status || '-')}</span>
                </div>
                <div>Asesmen: <strong>${escapeHtml(oe.assessment_status || 'belum_diisi')}</strong></div>
                ${oe.assessment_diagnosa ? `<div>Diagnosa / Analisis:<div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(oe.assessment_diagnosa)}</div></div>` : ''}
                ${oe.assessment_tujuan_jangka_pendek ? `<div>Tujuan Jangka Pendek:<div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(oe.assessment_tujuan_jangka_pendek)}</div></div>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      ` : '';

      const latestAssess = (d.assessments && d.assessments[0]) || null;
      const versions = latestAssess && Array.isArray(latestAssess.versions) ? latestAssess.versions : [];
      const latestVer = versions.length > 0 ? versions[versions.length - 1] : null;
      const isFinal = latestAssess && String(latestAssess.status || '').toLowerCase() === 'final';

      const sessionsHtml = (d.sessions || []).map(s => {
        const cn = s.clinical_note || null;
        const nVers = cn && Array.isArray(cn.versions) ? cn.versions : [];
        const latestNVer = nVers.length > 0 ? nVers[nVers.length - 1] : null;
        // V77.6: Home Program disimpan pada versi ringkasan wali (parent_summary.versions) -> tampilkan juga di Rekam Klinis
        const spObj_ = s.parent_summary || null;
        const spVers_ = spObj_ && Array.isArray(spObj_.versions) ? spObj_.versions : [];
        const homeLatest_ = spVers_.length > 0 ? String(spVers_[spVers_.length - 1].home_practice_tip || '').trim() : '';
        const homeBlockHtml_ = (txt) => `<div class="mt-1 p-2 rounded-lg bg-sky-50/70 border border-sky-100"><strong class="text-sky-900">Home Program (Latihan di Rumah):</strong><div class="rtc-preserve-text mt-0.5">${txt ? formatMultilineHtml(txt) : '<span class="text-slate-400">Belum diisi</span>'}</div></div>`;
        const sPubs = Array.isArray(s.publications) ? s.publications : [];
        const latestPub = sPubs.length > 0 ? sPubs[sPubs.length - 1] : null;

        let approvalBadgeHtml = '';
        if (latestPub) {
          const st = String(latestPub.status || '').toLowerCase();
          if (st === 'published') {
            approvalBadgeHtml = '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">Disetujui & Tayang di Wali</span>';
          } else if (st === 'revision_requested') {
            approvalBadgeHtml = '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-orange-50 text-orange-700 border border-orange-200">Dikembalikan Supervisor</span>';
          } else {
            approvalBadgeHtml = '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">Menunggu Persetujuan Supervisor</span>';
          }
        }

        const noteVersionsHistoryHtml = nVers.length > 1 ? `
          <div class="mt-2 pt-2 border-t border-slate-200/80 space-y-1">
            <div class="text-[10px] font-bold text-slate-600">Riwayat Versi (${nVers.length})</div>
            ${nVers.map((nv, i_) => ({ nv, i_ })).reverse().map(({ nv, i_ }) => `
              <div class="p-2 rounded bg-white border border-slate-200 text-[11px] text-slate-600">
                <div class="flex items-center justify-between text-[10px] text-slate-400 mb-0.5">
                  <span><strong>Versi v${escapeHtml(String(nv.version_number || ''))}</strong></span>
                  <span>${escapeHtml(fmtWibShort_(nv.created_at))}</span>
                </div>
                <div><strong>Aktivitas:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(nv.session_activity || '')}</div></div>
                <div class="mt-0.5"><strong>Respons:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(nv.patient_response || '')}</div></div>
                ${nv.clinical_observation ? `<div class="mt-0.5"><strong>Observasi:</strong> ${formatMultilineHtml(nv.clinical_observation)}</div>` : ''}
                ${spVers_[i_] ? `<div class="mt-0.5"><strong>Home Program:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(String(spVers_[i_].home_practice_tip || '') || '-')}</div></div>` : ''}
              </div>
            `).join('')}
          </div>
        ` : '';

        return `
          <div class="p-3 rounded-xl border border-slate-200 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-xs font-bold text-slate-800">Sesi ${escapeHtml(s.session_date)} (${escapeHtml(s.start_time)})</span>
                ${cn ? getStatusBadge('Tercatat') : ''}
                ${nVers.length > 0 ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700">v${escapeHtml(String(latestNVer.version_number || nVers.length))}</span>` : ''}
                ${approvalBadgeHtml}
              </div>
              ${cn
                ? `<button onclick="openSessionNoteRevisionForm('${s.id}', '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold rounded-lg">Revisi Catatan Sesi</button>`
                : `<button onclick="openSessionNoteForm('${s.id}', '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="px-2.5 py-1 bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold rounded-lg">+ Catatan & Ringkasan Wali</button>`
              }
            </div>
            ${latestNVer ? `
              <div class="text-xs text-slate-600 bg-slate-50 p-2.5 rounded-lg">
                <div><strong>Aktivitas:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(latestNVer.session_activity)}</div></div>
                <div class="mt-1"><strong>Respons:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(latestNVer.patient_response)}</div></div>
                ${homeBlockHtml_(homeLatest_)}
                ${latestNVer.clinical_observation ? `<div class="mt-1"><strong>Observasi:</strong> ${formatMultilineHtml(latestNVer.clinical_observation)}</div>` : ''}
                ${noteVersionsHistoryHtml}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');

      let assessmentSectionHtml = '';

      if (isTw) {
        const fieldDefs = Array.isArray(d.assessmentFieldDefs) && d.assessmentFieldDefs.length > 0
          ? d.assessmentFieldDefs.map(fd => {
              const localMatch = TW_ASSESSMENT_11_FIELDS_UI.find(u => u.key === fd.key);
              return {
                key: fd.key,
                label: fd.label,
                placeholder: localMatch ? localMatch.placeholder : `Ketik penjabaran untuk ${fd.label}...`
              };
            })
          : TW_ASSESSMENT_11_FIELDS_UI;

        const currentItems = parseTwAssessmentItemsClient_(latestVer, fieldDefs);
        const revisionsList = latestAssess && Array.isArray(latestAssess.addenda) ? latestAssess.addenda : [];

        const historyVersionsHtml = versions.length > 0 ? `
          <div class="pt-2 border-t border-slate-200 space-y-1.5">
            <div class="text-[11px] font-bold text-slate-700">Riwayat Versi (${versions.length})</div>
            <div class="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              ${[...versions].reverse().map(v => {
                const vItems = parseTwAssessmentItemsClient_(v, fieldDefs);
                const filledSummary = fieldDefs
                  .filter(f => String(vItems[f.key] || '').trim())
                  .map(f => `<span class="inline-block mr-2"><strong>${escapeHtml(f.label.split('—')[0].trim())}:</strong> ${escapeHtml(vItems[f.key])}</span>`)
                  .join('');
                return `
                  <div class="p-2 rounded-lg bg-slate-100/80 border border-slate-200 text-[11px] text-slate-700">
                    <div class="flex items-center justify-between text-[10px] text-slate-500 mb-0.5">
                      <span><strong>Versi v${escapeHtml(String(v.version_number || ''))}</strong></span>
                      <span>${escapeHtml(fmtWibShort_(v.created_at))}</span>
                    </div>
                    <div class="leading-relaxed">${filledSummary || escapeHtml(v.assessment_analysis || '-')}</div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : '';

        const revisionsLogHtml = revisionsList.length > 0 ? `
          <div class="space-y-1.5">
            <div class="text-[11px] font-bold text-amber-900">Riwayat Revisi per Kolom (${revisionsList.length})</div>
            ${revisionsList.map(ad => {
              const parsedRev = parseTwRevisionEntryClient_(ad, fieldDefs);
              return `
                <div class="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-950 space-y-1">
                  <div class="flex items-center justify-between gap-2">
                    <span><strong>Revisi Kolom: ${escapeHtml(parsedRev.fieldLabel)}</strong> ${parsedRev.versionNumber ? `(v${escapeHtml(String(parsedRev.versionNumber))})` : ''}</span>
                    <span class="text-[10px] text-amber-800">${escapeHtml(parsedRev.dateStr)}</span>
                  </div>
                  ${parsedRev.previousValue ? `<div class="text-slate-600"><strong>Catatan Sebelumnya:</strong> ${escapeHtml(parsedRev.previousValue)}</div>` : ''}
                  <div><strong>Hasil Revisi:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(parsedRev.revisedValue)}</div></div>
                  ${parsedRev.reason ? `<div><strong>Alasan Revisi:</strong> <em class="rtc-preserve-text">${formatMultilineHtml(parsedRev.reason)}</em></div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        ` : '';

        const revisionFormHtml = latestAssess ? `
          <form onsubmit="handleTwRevisionColumnSubmit(event, '${latestAssess.id}', '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="pt-3 border-t border-slate-200 space-y-2">
            <div class="text-[11px] font-bold text-slate-800">Revisi Kolom Asesmen</div>
            <div>
              <label class="block text-[11px] font-semibold text-slate-600 mb-1">Pilih Kolom yang Diperbaiki *</label>
              <select id="tw-rev-field-key" onchange="syncTwRevisionColumnPrefill_()" required class="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white">
                ${fieldDefs.map(f => `<option value="${f.key}">${escapeHtml(f.label)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block text-[11px] font-semibold text-slate-600 mb-1">Isi Revisi *</label>
              <textarea id="tw-rev-note" required rows="3" placeholder="Ketik penjabaran perbaikan pada kolom yang dipilih..." class="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white"></textarea>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-[10px] text-slate-500">Riwayat revisi tersimpan otomatis.</span>
              <button type="submit" class="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg">Simpan Revisi</button>
            </div>
          </form>
        ` : '';

        const twFormHtml = `
          <form onsubmit="handleSaveTwAssessmentSubmit(event, '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="space-y-2.5">
            ${fieldDefs.map(f => `
              <div>
                <label class="block text-[11px] font-semibold text-slate-700 mb-1">${escapeHtml(f.label)} *${f.key === 'kesimpulan_hasil_asesmen' ? ' <span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">Tampil di laporan Wali</span>' : ''}</label>
                <textarea id="tw-assess-11-${f.key}" required rows="${f.key === 'kesimpulan_hasil_asesmen' ? 4 : 2}" placeholder="${escapeHtml(f.placeholder)}" class="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white">${escapeHtml(currentItems[f.key] || '')}</textarea>
              </div>
            `).join('')}
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button type="submit" data-draft="1" onclick="this.form.dataset.draft='1'" class="px-3.5 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-semibold rounded-lg">Simpan Draf</button>
              <button type="submit" onclick="this.form.dataset.draft=''" class="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg">Simpan &amp; Ajukan Supervisi</button>
            </div>
          </form>
        `;

        const twFinalReadOnlyHtml = `
          <div class="space-y-2 text-xs text-slate-700 bg-white p-3 rounded-xl border border-slate-200">
            ${fieldDefs.map(f => `
              <div class="pb-1.5 border-b border-slate-100 last:border-b-0 last:pb-0">
                <div class="font-semibold text-slate-900">${escapeHtml(f.label)}</div>
                <div class="mt-0.5 rtc-preserve-text text-slate-700">${formatMultilineHtml(currentItems[f.key] || '-')}</div>
              </div>
            `).join('')}
          </div>
        `;

        assessmentSectionHtml = `
          <div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold text-slate-900">Asesmen Awal Terapi Wicara</span>
              ${latestAssess ? getStatusBadge(latestAssess.status) : '<span class="text-[11px] text-slate-400">Belum diisi</span>'}
            </div>
            ${isFinal ? `
              ${twFinalReadOnlyHtml}
              ${revisionsLogHtml}
              ${revisionFormHtml}
              ${historyVersionsHtml}
            ` : `
              ${twFormHtml}
              ${revisionsLogHtml}
              ${revisionFormHtml}
              ${historyVersionsHtml}
            `}
          </div>
        `;
      } else {
        // Layanan Non-TW (SI & OT): Struktur Asesmen Awal 13 Butir (Tujuan Jangka Pendek di Poin 13)
        const fieldDefs13 = Array.isArray(d.assessmentFieldDefs) && d.assessmentFieldDefs.length > 0
          ? d.assessmentFieldDefs.map(fd => {
              const localMatch13 = NON_TW_ASSESSMENT_13_FIELDS_UI.find(u => u.key === fd.key);
              return {
                key: fd.key,
                label: fd.label,
                placeholder: localMatch13 ? localMatch13.placeholder : `Ketik penjabaran untuk ${fd.label}...`
              };
            })
          : NON_TW_ASSESSMENT_13_FIELDS_UI;

        const currentItems13 = parseNonTwAssessmentItemsClient_(latestVer, fieldDefs13);
        const revisionsList13 = latestAssess && Array.isArray(latestAssess.addenda) ? latestAssess.addenda : [];

        const historyVersions13Html = versions.length > 0 ? `
          <div class="pt-2 border-t border-slate-200 space-y-1.5">
            <div class="text-[11px] font-bold text-slate-700">Riwayat Versi (${versions.length})</div>
            <div class="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              ${[...versions].reverse().map(v => {
                const vItems13 = parseNonTwAssessmentItemsClient_(v, fieldDefs13);
                const filledSummary13 = fieldDefs13
                  .filter(f => String(vItems13[f.key] || '').trim())
                  .map(f => `<span class="inline-block mr-2"><strong>${escapeHtml(f.label)}:</strong> ${escapeHtml(vItems13[f.key])}</span>`)
                  .join('');
                return `
                  <div class="p-2 rounded-lg bg-slate-100/80 border border-slate-200 text-[11px] text-slate-700">
                    <div class="flex items-center justify-between text-[10px] text-slate-500 mb-0.5">
                      <span><strong>Versi v${escapeHtml(String(v.version_number || ''))}</strong></span>
                      <span>${escapeHtml(fmtWibShort_(v.created_at))}</span>
                    </div>
                    <div class="leading-relaxed">${filledSummary13 || escapeHtml(v.assessment_analysis || '-')}</div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : '';

        const revisionsLog13Html = revisionsList13.length > 0 ? `
          <div class="space-y-1.5">
            <div class="text-[11px] font-bold text-amber-900">Riwayat Revisi per Butir (${revisionsList13.length})</div>
            ${revisionsList13.map(ad => {
              const parsedRev13 = parseTwRevisionEntryClient_(ad, fieldDefs13);
              return `
                <div class="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-950 space-y-1">
                  <div class="flex items-center justify-between gap-2">
                    <span><strong>Revisi Butir: ${escapeHtml(parsedRev13.fieldLabel)}</strong> ${parsedRev13.versionNumber ? `(v${escapeHtml(String(parsedRev13.versionNumber))})` : ''}</span>
                    <span class="text-[10px] text-amber-800">${escapeHtml(parsedRev13.dateStr)}</span>
                  </div>
                  ${parsedRev13.previousValue ? `<div class="text-slate-600"><strong>Catatan Sebelumnya:</strong> ${escapeHtml(parsedRev13.previousValue)}</div>` : ''}
                  <div><strong>Hasil Revisi:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(parsedRev13.revisedValue)}</div></div>
                  ${parsedRev13.reason ? `<div><strong>Alasan Revisi:</strong> <em class="rtc-preserve-text">${formatMultilineHtml(parsedRev13.reason)}</em></div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        ` : '';

        const revisionForm13Html = latestAssess ? `
          <form onsubmit="handleNonTwRevisionColumnSubmit(event, '${latestAssess.id}', '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="pt-3 border-t border-slate-200 space-y-2">
            <div class="text-[11px] font-bold text-slate-800">Revisi Butir Asesmen</div>
            <div>
              <label class="block text-[11px] font-semibold text-slate-600 mb-1">Pilih Butir yang Diperbaiki *</label>
              <select id="nontw-rev-field-key" onchange="syncNonTwRevisionColumnPrefill_()" required class="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white">
                ${fieldDefs13.map(f => `<option value="${f.key}">${escapeHtml(f.label)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block text-[11px] font-semibold text-slate-600 mb-1">Isi Revisi *</label>
              <textarea id="nontw-rev-note" required rows="3" placeholder="Ketik penjabaran perbaikan pada butir yang dipilih..." class="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white"></textarea>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-[10px] text-slate-500">Riwayat revisi tersimpan otomatis.</span>
              <button type="submit" class="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg">Simpan Revisi</button>
            </div>
          </form>
        ` : '';

        const nonTw13FormHtml = `
          <form onsubmit="handleSaveNonTwAssessment13Submit(event, '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="space-y-2.5">
            ${fieldDefs13.map(f => `
              <div>
                <label class="block text-[11px] font-semibold text-slate-700 mb-1">${escapeHtml(f.label)} *${f.key === 'kesimpulan_hasil_asesmen' ? ' <span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">Tampil di laporan Wali</span>' : ''}</label>
                <textarea id="nontw-assess-13-${f.key}" required rows="${f.key === 'kesimpulan_hasil_asesmen' ? 4 : 2}" placeholder="${escapeHtml(f.placeholder)}" class="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white">${escapeHtml(currentItems13[f.key] || '')}</textarea>
              </div>
            `).join('')}
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button type="submit" data-draft="1" onclick="this.form.dataset.draft='1'" class="px-3.5 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-semibold rounded-lg">Simpan Draf</button>
              <button type="submit" onclick="this.form.dataset.draft=''" class="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg">Simpan &amp; Ajukan Supervisi</button>
            </div>
          </form>
        `;

        const nonTw13ReadOnlyHtml = `
          <div class="space-y-2 text-xs text-slate-700 bg-white p-3 rounded-xl border border-slate-200">
            ${fieldDefs13.map(f => `
              <div class="pb-1.5 border-b border-slate-100 last:border-b-0 last:pb-0">
                <div class="font-semibold text-slate-900">${escapeHtml(f.label)}</div>
                <div class="mt-0.5 rtc-preserve-text text-slate-700">${formatMultilineHtml(currentItems13[f.key] || '-')}</div>
              </div>
            `).join('')}
          </div>
        `;

        assessmentSectionHtml = `
          <div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold text-slate-900">Asesmen Awal ${escapeHtml(serviceCode || 'SI / OT')}</span>
              ${latestAssess ? getStatusBadge(latestAssess.status) : '<span class="text-[11px] text-slate-400">Belum diisi</span>'}
            </div>
            ${isFinal ? `
              ${nonTw13ReadOnlyHtml}
              ${revisionsLog13Html}
              ${revisionForm13Html}
              ${historyVersions13Html}
            ` : `
              ${nonTw13FormHtml}
              ${revisionsLog13Html}
              ${revisionForm13Html}
              ${historyVersions13Html}
            `}
          </div>
        `;
      }

      const activeBaseline = d.activeGoalBaseline || {};
      const evalsList = Array.isArray(d.evaluations) ? d.evaluations : [];
      window.__V58_CLINICAL_CTX = {
        enrollmentId,
        patientName,
        serviceCode,
        activeGoalBaseline: activeBaseline,
        sessionsCount: (d.sessions || []).length
      };

      const evalsCardsHtml = evalsList.length === 0
        ? '<p class="text-xs text-slate-400">Belum ada evaluasi berkala.</p>'
        : evalsList.map((ev, eIdx) => {
            const eVers = Array.isArray(ev.versions) ? ev.versions : [];
            const latestEvVer = eVers.length > 0 ? eVers[eVers.length - 1] : null;
            const stObj = latestEvVer && latestEvVer.structured ? latestEvVer.structured : {};
            const ePubs = Array.isArray(ev.publications) ? ev.publications : [];
            const latestEPub = ePubs.length > 0 ? ePubs[ePubs.length - 1] : null;
            return `
              <div class="p-3 rounded-xl bg-emerald-50/40 border border-emerald-200/80 space-y-1.5 text-xs">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="font-bold text-emerald-950">Evaluasi #${eIdx + 1}: ${escapeHtml(ev.period_label || '-')}</span>
                  <div class="flex items-center gap-1.5">
                    ${stObj.goal_achievement_status ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-emerald-200 text-emerald-800">${escapeHtml(stObj.goal_achievement_status)}</span>` : ''}
                    ${latestEPub ? getStatusBadge(latestEPub.status) : ''}
                  </div>
                </div>
                ${stObj.baseline_goal_text ? `<div><strong>Baseline Tujuan Jangka Pendek:</strong> <div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(stObj.baseline_goal_text)}</div></div>` : ''}
                ${stObj.current_condition ? `<div><strong>Kondisi Saat Ini:</strong> <div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(stObj.current_condition)}</div></div>` : ''}
                ${stObj.conclusion ? `<div><strong>Kesimpulan:</strong> <div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(stObj.conclusion)}</div></div>` : ''}
                ${stObj.next_short_term_goals ? `<div class="p-2 rounded-lg bg-white border border-emerald-100"><strong>Tujuan Jangka Pendek Baru (Siklus Berikutnya):</strong> <div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(stObj.next_short_term_goals)}</div></div>` : ''}
              </div>
            `;
          }).join('');

      const evaluationCycleSectionHtml = `
        <div class="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/25 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-slate-900">Evaluasi Berkala, Kesimpulan & Tujuan Jangka Pendek</div>
              <div class="text-[11px] text-slate-500">Acuan saat ini: <strong>${escapeHtml(activeBaseline.source_label || 'Menunggu Asesmen Awal / Tujuan Jangka Pendek')}</strong></div>
            </div>
            <button type="button" onclick="openPeriodicEvaluationModal()" class="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg">
              + Evaluasi & Tujuan Jangka Pendek Baru
            </button>
          </div>
          ${activeBaseline.baseline_goal_text ? `
            <div class="p-2.5 rounded-lg bg-white border border-emerald-100 text-xs text-slate-700">
              <div class="font-semibold text-emerald-900 mb-0.5">Tujuan Jangka Pendek Aktif (${escapeHtml(activeBaseline.point_reference || 'Baseline')})</div>
              <div class="rtc-preserve-text">${formatMultilineHtml(activeBaseline.baseline_goal_text)}</div>
            </div>
          ` : ''}
          <div class="space-y-2">${evalsCardsHtml}</div>
        </div>
      `;

      const fg = d.flowGate || {};
      const flowActive = !!fg.is_v64_flow;
      const canAsm = !flowActive || fg.can_fill_assessment !== false;
      const canTherapyNotes = !flowActive || fg.can_fill_therapy_notes !== false;
      let assessmentSectionFinal = assessmentSectionHtml;
      if (!canAsm && !latestAssess) {
        assessmentSectionFinal = `<div class="p-3.5 rounded-xl border border-amber-200 bg-amber-50 text-xs text-amber-900"><strong>1. Form Asesmen terkunci.</strong> ${escapeHtml(fg.message || 'Jadwalkan Asesmen Awal terlebih dahulu.')}</div>`;
      }
      let evaluationSectionFinal = evaluationCycleSectionHtml;
      let sessionsHtmlFinal = sessionsHtml;
      if (!canTherapyNotes) {
        evaluationSectionFinal = evaluationSectionFinal.replace(/openPeriodicEvaluationModal\(\)/g, 'guardedClinicalStep_()');
        sessionsHtmlFinal = sessionsHtmlFinal.replace(/openSessionNoteForm\(/g, 'guardedClinicalStep_(');
      }
      const asmSessions = Array.isArray(d.assessmentSessions) ? d.assessmentSessions : [];
      const stepChip = (n, label, state) => {
        const cls = state === 'done' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : (state === 'active' ? 'bg-sky-50 text-sky-800 border-sky-300' : 'bg-slate-50 text-slate-400 border-slate-200');
        return `<div class="flex-1 min-w-[7rem] px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold ${cls}">${n}. ${label}${state === 'done' ? ' ✓' : ''}</div>`;
      };
      const asmDone = !flowActive || String(fg.assessment_status || '') === 'completed';
      const formDone = !flowActive || (latestAssess !== null && latestAssess !== undefined);
      const conclPoint = isTw ? 12 : 14;
      const latestItemsForConcl = latestVer ? (isTw ? (latestVer.items_11 || {}) : (latestVer.items_13 || {})) : {};
      const conclPubs = (Array.isArray(d.publications) ? d.publications : []).filter(pb => pb.target_type === 'assessment_conclusion_version')
        .sort((a, b) => String(a.submitted_at || '').localeCompare(String(b.submitted_at || '')));
      const lastConclPub = conclPubs.length ? conclPubs[conclPubs.length - 1] : null;
      const conclStatusMap = { submitted: ['Menunggu persetujuan Supervisor', 'bg-amber-50 text-amber-800 border-amber-200'], published: ['Sudah tampil di laporan Wali', 'bg-emerald-50 text-emerald-700 border-emerald-200'], revision_requested: ['Dikembalikan — perlu revisi', 'bg-orange-50 text-orange-700 border-orange-200'] };
      const conclSt = lastConclPub ? conclStatusMap[String(lastConclPub.status || '').toLowerCase()] : null;
      const conclMissing = !!(latestAssess && !String(latestItemsForConcl.kesimpulan_hasil_asesmen || '').trim());
      const conclBannerHtml = (!latestAssess || d.role === 'wali') ? '' : (conclMissing
        ? `<div class="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5"><strong>Poin ${conclPoint}. Kesimpulan Hasil Assesment belum diisi.</strong> Isi melalui <em>Revisi Kolom</em> pada asesmen di bawah agar tampil sebagai laporan hasil asesmen di akun Wali.</div>`
        : (conclSt ? `<div class="text-[11px] rounded-lg px-2.5 py-1.5 border ${conclSt[1]}">Poin ${conclPoint}. Kesimpulan Hasil Assesment: <strong>${conclSt[0]}</strong>${lastConclPub.revision_note ? ' — Catatan Supervisor: ' + escapeHtml(lastConclPub.revision_note) : ''}</div>` : ''));
      const flowBannerHtml = flowActive ? `
        <div class="space-y-1.5">
          <div class="flex flex-wrap gap-1.5">
            ${stepChip(1, 'Pendaftaran', 'done')}
            ${stepChip(2, 'Asesmen (Form Asesmen)', formDone && asmDone ? 'done' : 'active')}
            ${stepChip(3, 'Terapi (Catatan Sesi)', canTherapyNotes ? (formDone ? 'active' : 'idle') : 'idle')}
            ${stepChip(4, 'Evaluasi Berkala', canTherapyNotes ? 'active' : 'idle')}
          </div>
          ${fg.message ? `<div class="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">${escapeHtml(fg.message)}</div>` : ''}
        </div>` : '';
      const asmSessionsHtml = asmSessions.length === 0 ? '' : `
        <div class="p-3 rounded-xl border border-amber-200 bg-amber-50/40 space-y-1">
          <div class="text-xs font-bold text-slate-900">Tindakan Asesmen Terlaksana (${asmSessions.length})</div>
          ${asmSessions.map(a => `<div class="text-[11px] text-slate-700">${escapeHtml(a.session_date)} • ${escapeHtml(a.start_time)}–${escapeHtml(a.end_time)} • Terapis: <strong>${escapeHtml(a.therapist_name)}</strong> <span class="text-slate-400">(fee mengikuti layanan ${escapeHtml(serviceCode)})</span></div>`).join('')}
        </div>`;

      const prefillAfter = () => {
        if (isTw && latestAssess && document.getElementById('tw-rev-field-key')) {
          window.__TW_LATEST_ASSESS_ITEMS_11 = parseTwAssessmentItemsClient_(latestVer, TW_ASSESSMENT_11_FIELDS_UI);
          syncTwRevisionColumnPrefill_();
        } else if (!isTw && latestAssess && document.getElementById('nontw-rev-field-key')) {
          window.__NONTW_LATEST_ASSESS_ITEMS_13 = parseNonTwAssessmentItemsClient_(latestVer, NON_TW_ASSESSMENT_13_FIELDS_UI);
          syncNonTwRevisionColumnPrefill_();
        }
      };
      const sessCount = (d.sessions || []).length;
      clinicalHubRender_({
        topHtml: `${legacyTopHtml}${flowBannerHtml}${conclBannerHtml}`,
        sections: [
          {
            key: 'assess', title: 'Asesmen Awal', icon: 'clipboard-list',
            desc: (latestAssess ? (isFinal ? 'Final' : 'Draft') : (canAsm ? 'Belum diisi' : 'Terkunci')) + (asmSessions.length ? ' • ' + asmSessions.length + ' tindakan' : ''),
            html: `<div class="space-y-3">${otherEnrollHtml}${asmSessionsHtml}${assessmentSectionFinal}</div>`,
            after: prefillAfter
          },
          {
            key: 'sessions', title: 'Catatan Sesi', icon: 'notebook-pen',
            desc: sessCount + ' sesi terlaksana' + (canTherapyNotes ? '' : ' • Terkunci'),
            html: sessionsHtmlFinal || '<p class="text-xs text-slate-400">Belum ada sesi terapi yang ditandai selesai pada jadwal.</p>'
          },
          {
            key: 'evals', title: 'Evaluasi Berkala', icon: 'trending-up',
            desc: evalsList.length + ' evaluasi' + (canTherapyNotes ? '' : ' • Terkunci'),
            html: evaluationSectionFinal
          }
        ]
      });
    }

    /** V66: hub rekam klinis -- pop-up 3 pilihan lalu masuk ke detail masing-masing form. */
    function clinicalHubRender_(cfg) {
      window.__CLIN_HUB = cfg;
      const resume = STATE.clinicalSection;
      if (resume && cfg.sections.some(x => x.key === resume)) { showClinicalSection_(resume); return; }
      showClinicalHub_();
    }

    function showClinicalHub_() {
      const cfg = window.__CLIN_HUB;
      if (!cfg) return;
      STATE.clinicalSection = '';
      document.getElementById('modal-body').innerHTML = `
        <div class="space-y-3">
          ${cfg.topHtml || ''}
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            ${cfg.sections.map(sec => `
              <button type="button" onclick="showClinicalSection_('${sec.key}')" class="text-left p-3.5 rounded-xl border border-slate-200 bg-white hover:bg-sky-50/60 hover:border-sky-300 transition space-y-1">
                <div class="flex items-center gap-2 text-sky-700"><i data-lucide="${sec.icon}" class="w-4 h-4"></i><span class="text-sm font-bold text-slate-900">${escapeHtml(sec.title)}</span></div>
                <div class="text-[11px] text-slate-500">${escapeHtml(sec.desc || '')}</div>
              </button>`).join('')}
          </div>
        </div>`;
      document.getElementById('modal-body').scrollTop = 0;
      refreshIcons();
    }

    function showClinicalSection_(key) {
      const cfg = window.__CLIN_HUB;
      const sec = cfg && cfg.sections.find(x => x.key === key);
      if (!sec) return;
      STATE.clinicalSection = key;
      document.getElementById('modal-body').innerHTML = `
        <div class="space-y-3">
          <button type="button" onclick="showClinicalHub_()" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"><i data-lucide="arrow-left" class="w-3.5 h-3.5"></i><span>Kembali ke pilihan rekam klinis</span></button>
          <div class="text-sm font-bold text-slate-900">${escapeHtml(sec.title)}</div>
          ${sec.html}
        </div>`;
      document.getElementById('modal-body').scrollTop = 0;
      refreshIcons();
      if (typeof sec.after === 'function') sec.after();
    }

    function guardedClinicalStep_() {
      showToast('Isi Form Asesmen pada tindakan asesmen terlebih dahulu. Catatan Sesi & Evaluasi Berkala terbuka setelah form asesmen tersimpan.', 'error');
    }

    function openPeriodicEvaluationModal() {
      const ctx = window.__V58_CLINICAL_CTX || {};
      const base = ctx.activeGoalBaseline || {};
      openModal(`Evaluasi Berkala & Tujuan Jangka Pendek Baru — ${ctx.patientName || ''}`, `
        <form onsubmit="handlePeriodicEvaluationSubmit(event)" class="space-y-3 text-xs">
          <div class="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-950">
            <div><strong>Enrollment:</strong> <span class="font-mono">${escapeHtml(ctx.enrollmentId || '-')}</span> • <strong>Sumber Baseline:</strong> ${escapeHtml(base.source_label || '-')}</div>
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Label Periode / Siklus Evaluasi *</label>
            <input type="text" id="v58-eval-period" required value="Evaluasi Siklus #${escapeHtml(String(base.cycle_number || 1))} (${escapeHtml(wibTodayYmd_())})" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200" />
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Baseline Tujuan Jangka Pendek (Pembanding Awal)</label>
            <textarea id="v58-eval-baseline" rows="3" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50">${escapeHtml(base.baseline_goal_text || '')}</textarea>
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Kondisi Anak Saat Ini (Berdasarkan Catatan Sesi Periode Berjalan) *</label>
            <textarea id="v58-eval-current" required rows="3" placeholder="Uraikan kondisi dan kemampuan aktual anak saat ini dibandingkan baseline tujuan jangka pendek..." class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200"></textarea>
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Status Capaian Tujuan Sebelumnya</label>
            <select id="v58-eval-status" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white">
              <option value="tercapai">Tercapai</option>
              <option value="berlanjut" selected>Tercapai Sebagian / Berlanjut</option>
              <option value="direvisi">Perlu Penyesuaian / Direvisi</option>
            </select>
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Kesimpulan Evaluasi *</label>
            <textarea id="v58-eval-conclusion" required rows="2" placeholder="Simpulkan hasil perbandingan kondisi awal terhadap kondisi saat ini..." class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200"></textarea>
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Tujuan Jangka Pendek Baru (Untuk Siklus Sesi Berikutnya — 1 baris per tujuan) *</label>
            <textarea id="v58-eval-next-goals" required rows="3" placeholder="Rumuskan tujuan jangka pendek baru yang akan dilanjutkan pada sesi-sesi berikutnya..." class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200"></textarea>
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Rekomendasi Latihan di Rumah / Tindak Lanjut</label>
            <textarea id="v58-eval-home" rows="2" placeholder="Saran latihan mandiri / tindak lanjut..." class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200"></textarea>
          </div>
          <div class="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onclick="openClinicalDrawerModal(${jsq(ctx.enrollmentId || '')}, ${jsq(ctx.patientName || '')}, ${jsq(ctx.serviceCode || '')}, ${jsq(STATE.clinicalSection || '')})" class="px-3 py-1.5 rounded-lg border border-slate-200 font-semibold text-slate-700">Kembali</button>
            <button type="submit" class="px-4 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold">Simpan &amp; Ajukan Supervisi</button>
          </div>
        </form>
      `, { size: 'lg' });
    }

    async function handlePeriodicEvaluationSubmit(e) {
      e.preventDefault();
      const ctx = window.__V58_CLINICAL_CTX || {};
      const base = ctx.activeGoalBaseline || {};
      const done97 = busy97_(e.target);
      if (!done97) return;
      const res = await callServer('savePeriodicEvaluationAndNextGoals', {
        token: STATE.token,
        enrollment_id: ctx.enrollmentId,
        period_label: document.getElementById('v58-eval-period').value.trim(),
        baseline_source_label: base.source_label || '',
        baseline_goal_text: document.getElementById('v58-eval-baseline').value.trim(),
        current_condition: document.getElementById('v58-eval-current').value.trim(),
        goal_achievement_status: document.getElementById('v58-eval-status').value,
        conclusion: document.getElementById('v58-eval-conclusion').value.trim(),
        next_short_term_goals: document.getElementById('v58-eval-next-goals').value.trim(),
        home_recommendation: document.getElementById('v58-eval-home').value.trim(),
        submit_to_supervisor: true
      }).finally(done97);
      if (res && res.success) {
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        showToast(res.message || 'Evaluasi berkala tersimpan.', 'success');
        openClinicalDrawerModal(ctx.enrollmentId, ctx.patientName, ctx.serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan evaluasi berkala.', 'error');
      }
    }

    function syncTwRevisionColumnPrefill_() {
      const sel = document.getElementById('tw-rev-field-key');
      const ta = document.getElementById('tw-rev-note');
      if (!sel || !ta) return;
      const key = sel.value;
      const items = window.__TW_LATEST_ASSESS_ITEMS_11 || {};
      ta.value = items[key] || '';
    }

    function syncNonTwRevisionColumnPrefill_() {
      const sel = document.getElementById('nontw-rev-field-key');
      const ta = document.getElementById('nontw-rev-note');
      if (!sel || !ta) return;
      const key = sel.value;
      const items = window.__NONTW_LATEST_ASSESS_ITEMS_13 || {};
      ta.value = items[key] || '';
    }

    async function handleSaveNonTwAssessment13Submit(e, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const itemsObj = {};
      NON_TW_ASSESSMENT_13_FIELDS_UI.forEach(f => {
        const el = document.getElementById('nontw-assess-13-' + f.key);
        itemsObj[f.key] = el ? el.value : '';
      });
      const final97 = e.target.dataset.draft !== '1';
      const done97 = busy97_(e.target, final97 ? '' : 'button[data-draft]');
      if (!done97) return;
      const res = await callServer('saveInitialAssessmentSOAP', {
        token: STATE.token,
        enrollment_id: enrollmentId,
        items: itemsObj,
        finalize: final97
      }).finally(done97);
      if (res && res.success) {
        showToast(res.message, 'success');
        if (await afterAssessmentSaved96_(enrollmentId, final97)) return;
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan asesmen 14 butir.', 'error');
      }
    }

    async function handleNonTwRevisionColumnSubmit(e, assessmentId, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const res = await callServer('reviseNonTwAssessmentColumn', {
        token: STATE.token,
        assessment_id: assessmentId,
        field_key: document.getElementById('nontw-rev-field-key').value,
        revised_value: document.getElementById('nontw-rev-note').value
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan revisi butir asesmen.', 'error');
      }
    }

    /**
     * Modul Ekspor PDF Rekam Klinis per Enrollment (User Owner).
     * Dirancang modular agar mudah ditambah modul lain (mis. Rencana Terapi, Evaluasi Berkala) di masa depan.
     */
    const CLINICAL_PDF_EXPORT_MODULES = [
      {
        key: 'all',
        label: 'Ekspor Semua Data Rekam Klinis',
        desc: 'Menyertakan seluruh bagian rekam klinis yang tersedia pada enrollment layanan ini.'
      },
      {
        key: 'legacy_summary',
        label: 'Ringkasan Rekam Lama (Pasien Pindahan)',
        desc: 'Ringkasan klinis terakhir dari hard copy (diagnosis, hasil asesmen, tujuan terapi, evaluasi terakhir, catatan, sumber & status pengesahan). Tidak memuat isi berkas unggahan maupun tautan.'
      },
      {
        key: 'initial_assessment',
        label: 'Asesmen Awal',
        desc: 'Penilaian & asesmen awal (termasuk 12 butir asesmen Terapi Wicara atau SOAP layanan terkait, beserta histori/revisi).'
      },
      {
        key: 'session_notes',
        label: 'Catatan Sesi',
        desc: 'Riwayat sesi terlaksana beserta Aktivitas Terapi yang Dilakukan, Respon dan Pencapaian Anak, Rekomendasi Latihan Dirumah (Home Program), dan status publikasi wali.'
      },
      {
        key: 'therapy_plans_evaluations',
        label: 'Rencana Terapi & Evaluasi Berkala (Modul Tambahan)',
        desc: 'Sasaran terapi (therapy goals), rencana terapi, dan laporan evaluasi berkala pada enrollment ini.'
      }
    ];

    const CLINICAL_EXPORT_KEYS_ = ['legacy_summary', 'initial_assessment', 'session_notes', 'therapy_plans_evaluations'];

    function openClinicalPdfExportModal(enrollmentId, patientName, rmNumber, serviceCode, serviceName) {
      if (!STATE.user || STATE.user.activeRole !== 'owner') {
        showToast('Ekspor PDF rekam klinis hanya tersedia untuk peran Owner.', 'error');
        return;
      }
      const svcText = [serviceCode, serviceName].filter(Boolean).join(' — ') || '-';
      const parts = CLINICAL_PDF_EXPORT_MODULES.filter(m => m.key !== 'all');
      openModal(`Ekspor PDF Rekam Klinis — ${patientName}`, `
        <form id="clin-exp-form" onsubmit="handleClinicalPdfExportSubmit(event, '${enrollmentId}', ${jsq(patientName)}, ${jsq(rmNumber || '')}, ${jsq(serviceCode || '')}, ${jsq(serviceName || '')})" class="space-y-3.5">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-0.5">
            <div>Pasien: <strong>${escapeHtml(patientName)}</strong> ${rmNumber ? `<span class="font-mono text-slate-500">(${escapeHtml(rmNumber)})</span>` : ''}</div>
            <div>Enrollment Layanan: <strong>${escapeHtml(svcText)}</strong> • <span class="font-mono text-[11px]">${escapeHtml(enrollmentId)}</span></div>
          </div>

          <div class="space-y-2">
            <div class="text-xs font-bold text-slate-800">Pilih data yang akan diekspor ke PDF:</div>
            <label class="rtc-exp-opt is-on" id="clin-exp-all-wrap">
              <input type="checkbox" id="clin-exp-all" checked onchange="clinicalExportToggleAll_(this.checked)" />
              <div class="text-xs"><div class="font-semibold text-slate-900">${escapeHtml(CLINICAL_PDF_EXPORT_MODULES[0].label)}</div>
                <div class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(CLINICAL_PDF_EXPORT_MODULES[0].desc)}</div></div>
            </label>
            <div class="rtc-exp-sub">
              ${parts.map(m => `
                <label class="rtc-exp-opt is-on">
                  <input type="checkbox" class="clin-exp-item" value="${escapeHtml(m.key)}" checked onchange="clinicalExportSync_()" />
                  <div class="text-xs"><div class="font-semibold text-slate-900">${escapeHtml(m.label)}</div>
                    <div class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(m.desc)}</div></div>
                </label>`).join('')}
            </div>
            <p id="clin-exp-warn" class="hidden text-[11px] font-semibold text-rose-600">Pilih minimal satu data untuk diekspor.</p>
          </div>

          <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onclick="closeModal()" class="px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700">Batal</button>
            <button type="submit" id="btn-generate-clinical-pdf" class="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold">
              Pratinjau & Siapkan PDF
            </button>
          </div>
        </form>
      `, { size: 'lg' });
    }

    /** V82: "Ekspor semua" mencentang/mengosongkan semua bagian. */
    function clinicalExportToggleAll_(on) {
      document.querySelectorAll('.clin-exp-item').forEach(cb => { cb.checked = !!on; });
      clinicalExportSync_();
    }
    /** V82: sinkron status centang induk & gaya kartu; peringatan bila tidak ada yang dipilih. */
    function clinicalExportSync_() {
      const items = Array.prototype.slice.call(document.querySelectorAll('.clin-exp-item'));
      const n = items.filter(cb => cb.checked).length;
      const all = document.getElementById('clin-exp-all');
      if (all) { all.checked = n === items.length; }
      items.forEach(cb => { const w = cb.closest('.rtc-exp-opt'); if (w) w.classList.toggle('is-on', cb.checked); });
      const aw = document.getElementById('clin-exp-all-wrap'); if (aw && all) aw.classList.toggle('is-on', all.checked);
      const warn = document.getElementById('clin-exp-warn'); if (warn) warn.classList.toggle('hidden', n > 0);
    }

    async function handleClinicalPdfExportSubmit(e, enrollmentId, patientName, rmNumber, serviceCode, serviceName) {
      e.preventDefault();
      if (!STATE.user || STATE.user.activeRole !== 'owner') {
        showToast('Ekspor PDF rekam klinis hanya tersedia untuk peran Owner.', 'error');
        return;
      }
      const keys = Array.prototype.slice.call(document.querySelectorAll('.clin-exp-item:checked')).map(cb => cb.value);
      if (keys.length === 0) { const w = document.getElementById('clin-exp-warn'); if (w) w.classList.remove('hidden'); showToast('Pilih minimal satu data untuk diekspor.', 'error'); return; }
      const isAll = CLINICAL_EXPORT_KEYS_.every(k => keys.indexOf(k) !== -1);
      const btn = document.getElementById('btn-generate-clinical-pdf');
      if (btn) { btn.disabled = true; btn.textContent = 'Menyiapkan data...'; }

      try {
        const res = await callServer('getClinicalRecordsByEnrollment', {
          token: STATE.token,
          enrollment_id: enrollmentId
        });
        if (!res || !res.success || !res.data) {
          showToast((res && res.message) || 'Gagal memuat data rekam klinis untuk ekspor PDF.', 'error');
          if (btn) { btn.disabled = false; btn.textContent = 'Pratinjau & Siapkan PDF'; }
          return;
        }
        const printHtml = buildClinicalEnrollmentPdfHtml_(res.data, keys, {
          enrollmentId,
          patientName,
          rmNumber,
          serviceCode,
          serviceName
        });
        const safePt = String(patientName || 'pasien').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const safeSvc = String(serviceCode || 'layanan').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const picked = CLINICAL_PDF_EXPORT_MODULES.filter(m => keys.indexOf(m.key) !== -1 && m.key !== 'all').map(m => m.label.replace(/ \(.*\)$/, '').replace(/&/g, 'dan'));
        const fileBase = fnameV98_(['Rekam Klinis', patientName, (isAll ? 'Semua Catatan' : picked.join(' & ')) + ' ' + (serviceCode || '')]);
        closeModal();
        openPrintSheet(`Rekam Klinis (${isAll ? 'Semua Data' : keys.length + ' bagian'}) — ${patientName}`, printHtml, fileBase);
      } catch (err) {
        showToast((err && err.message) || 'Terjadi kesalahan saat menyiapkan PDF.', 'error');
        if (btn) { btn.disabled = false; btn.textContent = 'Pratinjau & Siapkan PDF'; }
      }
    }

    function buildClinicalEnrollmentPdfHtml_(d, scope, meta) {
      // V82: `scope` = daftar kunci bagian yang dipilih (teks 'all' / satu kunci tetap diterima)
      const keys_ = Array.isArray(scope) ? scope : (scope === 'all' ? CLINICAL_EXPORT_KEYS_.slice() : [scope]);
      const includeAll = CLINICAL_EXPORT_KEYS_.every(k => keys_.indexOf(k) !== -1);
      const includeLegacy = keys_.indexOf('legacy_summary') !== -1;
      const includeAssess = keys_.indexOf('initial_assessment') !== -1;
      const includeSessions = keys_.indexOf('session_notes') !== -1;
      const includeExtra = keys_.indexOf('therapy_plans_evaluations') !== -1;
      const scopeLabel = includeAll ? 'Semua data rekam klinis' : CLINICAL_PDF_EXPORT_MODULES.filter(m => keys_.indexOf(m.key) !== -1).map(m => m.label.replace(/ \(.*\)$/, '')).join(', ');

      const enroll = (d && d.enrollment) || {};
      const ptName = (meta && meta.patientName) || enroll.patient_name || '-';
      const rmNo = (meta && meta.rmNumber) || enroll.rm_number || '-';
      const svcCode = (meta && meta.serviceCode) || enroll.service_code || '-';
      const svcName = (meta && meta.serviceName) || enroll.service_name || '';
      const enrollCode = enroll.enrollment_code || (meta && meta.enrollmentId) || '-';
      const isTw = typeof d.isTerapiWicara === 'boolean' ? d.isTerapiWicara : isTwServiceCode_(svcCode || svcName);

      // V71: ringkasan rekam lama (hanya bila terisi; tanpa isi berkas & tautan). Posisi: sebelum Asesmen Awal.
      let legacyBlockHtml = '';
      const legacySum = (d && d.legacyRecord && d.legacyRecord.summary) ? d.legacyRecord.summary : null;
      if (includeLegacy) {
        if (!legacySum) {
          if (!includeAll) legacyBlockHtml = `<div style="padding:10px;border:1px solid #e2e8f0;border-radius:8px;color:#64748b;font-size:12px;">Belum ada ringkasan rekam lama pada enrollment ini.</div>`;
        } else {
          const lrow = (label, val) => String(val || '').trim() ? `<div style="margin-bottom:6px;padding:6px 8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;"><div style="font-weight:700;font-size:11px;color:#0f172a;">${label}</div><div class="rtc-preserve-text" style="font-size:12px;color:#334155;margin-top:2px;white-space:pre-wrap;line-height:1.5;">${formatMultilineHtml(val)}</div></div>` : '';
          const apprTxt = legacySum.approved
            ? `Disahkan oleh ${escapeHtml(legacySum.approved_by_name || '-')}${legacySum.approved_at ? ' pada ' + escapeHtml(wibDateOnly_(legacySum.approved_at)) : ''}`
            : 'Belum disahkan';
          legacyBlockHtml = `<div style="padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;">
            ${lrow('Diagnosis / Kondisi Utama', legacySum.diagnosis)}
            ${lrow('Hasil Asesmen Terakhir', legacySum.assessment_summary)}
            ${lrow('Target / Tujuan Terapi', legacySum.therapy_goals)}
            ${lrow('Evaluasi / Perkembangan Terakhir' + (legacySum.last_evaluation_date ? ' (' + escapeHtml(legacySum.last_evaluation_date) + ')' : ''), legacySum.last_evaluation)}
            ${lrow('Catatan Penting untuk Terapis', legacySum.therapist_notes)}
            <div style="font-size:11px;color:#475569;margin-top:6px;">Sumber: <strong>${escapeHtml(legacySum.source_note || 'Hard copy')}</strong>${legacySum.source_doc_date ? ' • Tanggal dokumen sumber: <strong>' + escapeHtml(legacySum.source_doc_date) + '</strong>' : ''} • Diinput oleh: <strong>${escapeHtml(legacySum.input_by_name || '-')}</strong> • Status: <strong>${apprTxt}</strong></div>
          </div>`;
        }
      }

      let assessBlockHtml = '';
      if (includeAssess) {
        const assessments = Array.isArray(d.assessments) ? d.assessments : [];
        if (assessments.length === 0) {
          assessBlockHtml = `<div style="padding:10px;border:1px solid #e2e8f0;border-radius:8px;color:#64748b;font-size:12px;">Belum ada data Asesmen Awal tercatat pada enrollment ini.</div>`;
        } else {
          assessBlockHtml = assessments.map((a, idx) => {
            const vers = Array.isArray(a.versions) ? a.versions : [];
            const latestVer = vers.length > 0 ? vers[vers.length - 1] : {};
            const addenda = Array.isArray(a.addenda) ? a.addenda : [];
            let detailHtml = '';
            if (isTw) {
              const fieldDefs = Array.isArray(d.assessmentFieldDefs) && d.assessmentFieldDefs.length > 0 ? d.assessmentFieldDefs : TW_ASSESSMENT_11_FIELDS_UI;
              const items11 = parseTwAssessmentItemsClient_(latestVer, fieldDefs);
              detailHtml = fieldDefs.map(fd => `
                <div style="margin-bottom:6px;padding:6px 8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">
                  <div style="font-weight:700;font-size:11px;color:#0f172a;">${escapeHtml(fd.label)}</div>
                  <div class="rtc-preserve-text" style="font-size:12px;color:#334155;margin-top:2px;white-space:pre-wrap;line-height:1.5;">${formatMultilineHtml(items11[fd.key] || '-')}</div>
                </div>
              `).join('');
            } else {
              detailHtml = `
                <div style="font-size:12px;color:#334155;line-height:1.5;">
                  <div><strong>Subjektif (S):</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;margin-top:2px;">${formatMultilineHtml(latestVer.subjective || '-')}</div></div>
                  <div style="margin-top:4px;"><strong>Objektif (O):</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;margin-top:2px;">${formatMultilineHtml(latestVer.objective || '-')}</div></div>
                  <div style="margin-top:4px;"><strong>Asesmen / Analisis (A):</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;margin-top:2px;">${formatMultilineHtml(latestVer.assessment_analysis || '-')}</div></div>
                  <div style="margin-top:4px;"><strong>Rencana (P):</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;margin-top:2px;">${formatMultilineHtml(latestVer.plan_summary || '-')}</div></div>
                  <div style="margin-top:4px;"><strong>14. Kesimpulan Hasil Assesment:</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;margin-top:2px;">${formatMultilineHtml((latestVer.items_13 && latestVer.items_13.kesimpulan_hasil_asesmen) || '-')}</div></div>
                </div>
              `;
            }
            const revHtml = addenda.length > 0 ? `
              <div style="margin-top:8px;padding-top:6px;border-top:1px dashed #cbd5e1;font-size:11px;color:#475569;">
                <strong>Catatan / Revisi Asesmen (${addenda.length}):</strong>
                ${addenda.map(ad => {
                  const pr = isTw ? parseTwRevisionEntryClient_(ad, TW_ASSESSMENT_11_FIELDS_UI) : null;
                  if (pr && pr.fieldLabel) {
                    return `<div class="rtc-preserve-text" style="margin-top:3px;white-space:pre-wrap;">• ${escapeHtml(pr.fieldLabel)}: ${formatMultilineHtml(pr.revisedValue || '')} ${pr.reason ? `<em>(${formatMultilineHtml(pr.reason)})</em>` : ''}</div>`;
                  }
                  return `<div class="rtc-preserve-text" style="margin-top:3px;white-space:pre-wrap;">• ${formatMultilineHtml(ad.addendum_note || '')} ${ad.reason ? `<em>(${formatMultilineHtml(ad.reason)})</em>` : ''}</div>`;
                }).join('')}
              </div>
            ` : '';
            return `
              <div style="margin-bottom:12px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;">
                <div style="font-weight:700;font-size:12px;color:#0f172a;margin-bottom:6px;">
                  Asesmen #${idx + 1} • Status: ${escapeHtml(a.status || '-')} • Versi v${escapeHtml(String(latestVer.version_number || vers.length || 1))}
                </div>
                ${detailHtml}
                ${revHtml}
              </div>
            `;
          }).join('');
        }
      }

      let sessionsBlockHtml = '';
      if (includeSessions) {
        const sessions = Array.isArray(d.sessions) ? d.sessions : [];
        if (sessions.length === 0) {
          sessionsBlockHtml = `<div style="padding:10px;border:1px solid #e2e8f0;border-radius:8px;color:#64748b;font-size:12px;">Belum ada data sesi terapi tercatat pada enrollment ini.</div>`;
        } else {
          sessionsBlockHtml = sessions.slice().sort((x, y) => (String(x.session_date || '') + ' ' + String(x.start_time || '')).localeCompare(String(y.session_date || '') + ' ' + String(y.start_time || ''))).map((s, idx) => {
            const cn = s.clinical_note || null;
            const nVers = cn && Array.isArray(cn.versions) ? cn.versions : [];
            const latestNv = nVers.length > 0 ? nVers[nVers.length - 1] : {};
            const sp = s.parent_summary || null;
            const spVers = sp && Array.isArray(sp.versions) ? sp.versions : [];
            const latestSpv = spVers.length > 0 ? spVers[spVers.length - 1] : {};
            const actText = latestNv.session_activity || '-';
            const respText = latestNv.patient_response || '-';
            const homeText = latestSpv.home_practice_tip || '-';
            const sPubs = Array.isArray(s.publications) ? s.publications : [];
            const latestPub = sPubs.length > 0 ? sPubs[sPubs.length - 1] : null;
            const pubStatusLabel = latestPub ? String(latestPub.status || '-') : (sp ? String(sp.status || 'draft') : 'belum diajukan');

            return `
              <div style="margin-bottom:10px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:6px;">
                  <strong>Sesi #${idx + 1}: ${escapeHtml(fmtDateShort_(s.session_date))}${s.session_date && String(s.session_date).slice(0, 4) === wibTodayYmd_().slice(0, 4) ? ' ' + escapeHtml(String(s.session_date).slice(0, 4)) : ''} • ${escapeHtml(s.start_time || '-')}${s.therapist_name ? ' • Terapis: ' + escapeHtml(s.therapist_name) : ''}</strong>
                  <span style="font-size:11px;color:#475569;">Status Publikasi Wali: <strong>${escapeHtml(pubStatusLabel)}</strong></span>
                </div>
                <div style="margin-bottom:5px;font-size:12px;">
                  <strong>Aktivitas Terapi yang Dilakukan:</strong>
                  <div class="rtc-preserve-text" style="color:#334155;white-space:pre-wrap;line-height:1.5;margin-top:2px;">${formatMultilineHtml(actText)}</div>
                </div>
                <div style="margin-bottom:5px;font-size:12px;">
                  <strong>Respon dan Pencapaian Anak:</strong>
                  <div class="rtc-preserve-text" style="color:#334155;white-space:pre-wrap;line-height:1.5;margin-top:2px;">${formatMultilineHtml(respText)}</div>
                </div>
                <div style="font-size:12px;">
                  <strong>Rekomendasi Latihan Dirumah (Home Program):</strong>
                  <div class="rtc-preserve-text" style="color:#334155;white-space:pre-wrap;line-height:1.5;margin-top:2px;">${formatMultilineHtml(homeText)}</div>
                </div>
              </div>
            `;
          }).join('');
        }
      }

      let extraBlockHtml = '';
      if (includeExtra) {
        const evalsPdf = Array.isArray(d.evaluations) ? d.evaluations : [];
        const plans = Array.isArray(d.therapyPlans) ? d.therapyPlans : [];
        const evalsPdfHtml = evalsPdf.length === 0
          ? `<div style="color:#64748b;font-size:12px;margin-bottom:10px;">Belum ada laporan evaluasi berkala tercatat pada enrollment ini.</div>`
          : evalsPdf.map((ev, idx) => {
              const eVers = Array.isArray(ev.versions) ? ev.versions : [];
              const latestEvVer = eVers.length > 0 ? eVers[eVers.length - 1] : null;
              const stObj = latestEvVer && latestEvVer.structured ? latestEvVer.structured : {};
              return `
                <div style="margin-bottom:10px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#ffffff;font-size:12px;">
                  <div style="font-weight:700;margin-bottom:4px;">Evaluasi #${idx + 1}: ${escapeHtml(ev.period_label || '-')} ${stObj.goal_achievement_status ? `(${escapeHtml(stObj.goal_achievement_status)})` : ''}</div>
                  <div><strong>Baseline Tujuan Jangka Pendek:</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;line-height:1.5;margin-top:2px;">${formatMultilineHtml(stObj.baseline_goal_text || '-')}</div></div>
                  <div style="margin-top:4px;"><strong>Kondisi Saat Ini:</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;line-height:1.5;margin-top:2px;">${formatMultilineHtml(stObj.current_condition || '-')}</div></div>
                  <div style="margin-top:4px;"><strong>Kesimpulan:</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;line-height:1.5;margin-top:2px;">${formatMultilineHtml(stObj.conclusion || '-')}</div></div>
                  <div style="margin-top:4px;"><strong>Tujuan Jangka Pendek Baru:</strong><div class="rtc-preserve-text" style="white-space:pre-wrap;line-height:1.5;margin-top:2px;">${formatMultilineHtml(stObj.next_short_term_goals || '-')}</div></div>
                </div>
              `;
            }).join('');

        const planItemsHtml = plans.length === 0
          ? `<div style="color:#64748b;font-size:12px;">Belum ada rencana terapi / sasaran terapi tercatat pada enrollment ini.</div>`
          : plans.map((p, idx) => {
              const goals = Array.isArray(p.goals) ? p.goals : [];
              const goalsTxt = goals.length > 0
                ? goals.map(g => `<li class="rtc-preserve-text" style="white-space:pre-wrap;">${escapeHtml(g.goal_code ? (g.goal_code + ': ') : '')}${formatMultilineHtml(g.description || g.id || '-')} (${escapeHtml(g.status || 'active')})</li>`).join('')
                : '<li>Sasaran tercatat pada rencana terapi</li>';
              return `<div style="margin-bottom:8px;font-size:12px;"><strong>Siklus Tujuan #${idx + 1} (${escapeHtml(p.status || 'aktif')}):</strong><ul style="margin:4px 0 0 18px;">${goalsTxt}</ul></div>`;
            }).join('');
        extraBlockHtml = `
          <div style="padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;">
            ${evalsPdfHtml}
            ${planItemsHtml}
          </div>
        `;
      }

      // V82: terapis yang ditugaskan pada enrollment ini
      const asg = Array.isArray(enroll.assigned_therapists) ? enroll.assigned_therapists : [];
      const asgActive = asg.filter(x => x.is_active);
      const asgPast = asg.filter(x => !x.is_active);
      const asgHtml = asg.length === 0
        ? '<span style="color:#64748b;">Belum ada terapis yang ditugaskan</span>'
        : asgActive.map(x => `<strong>${escapeHtml(x.name)}</strong> <span style="color:#64748b;">(Terapis Utama${x.start_date ? ' sejak ' + escapeHtml(x.start_date) : ''})</span>`).join('<br>')
          + (asgPast.length ? `<div style="font-size:11px;color:#64748b;margin-top:2px;">Riwayat penugasan: ${asgPast.map(x => escapeHtml(x.name) + (x.start_date || x.end_date ? ' (' + escapeHtml(x.start_date || '?') + ' s.d. ' + escapeHtml(x.end_date || '?') + ')' : '')).join('; ')}</div>` : '');
      const infoRow_ = (k, v) => `<tr><td style="padding:3px 0;color:#64748b;width:120px;vertical-align:top;font-size:12px;">${k}</td><td style="padding:3px 0;font-size:12px;">${v}</td></tr>`;
      let secNo_ = 0;
      const secHead_ = t => `<h2 style="font-size:14px;margin:0 0 8px;padding:6px 10px;background:#f1f5f9;border-left:4px solid #0f172a;color:#0f172a;">${++secNo_}. ${t}</h2>`;

      return `<!doctype html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>Rekam Klinis — ${escapeHtml(ptName)}</title>
      </head>
      <body style="font-family:Arial,sans-serif;color:#0f172a;margin:16px;">
        <div style="border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:14px;">
          <h1 style="margin:0 0 2px;font-size:18px;">Laporan Rekam Klinis Pasien</h1>
          <div style="font-size:12px;color:#475569;margin-bottom:8px;">RTC CARE — Home Therapy Cendrawasih</div>
          <table style="width:100%;border-collapse:collapse;">
            ${infoRow_('Nama Pasien', `<strong>${escapeHtml(ptName)}</strong>`)}
            ${infoRow_('No. Rekam Medis', `<strong>${escapeHtml(rmNo)}</strong>`)}
            ${infoRow_('Layanan', `<strong>${escapeHtml(svcCode)}</strong>${svcName ? ' (' + escapeHtml(svcName) + ')' : ''}`)}
            ${infoRow_('Enrollment', `<strong>${escapeHtml(enrollCode)}</strong>`)}
            ${infoRow_('Terapis Ditugaskan', asgHtml)}
            ${infoRow_('Cakupan Ekspor', `<strong>${escapeHtml(scopeLabel)}</strong>`)}
            ${infoRow_('Dicetak', `Owner • ${escapeHtml(fmtWibLong_(new Date().toISOString()))}`)}
          </table>
        </div>

        ${legacyBlockHtml ? `
          <div style="margin-bottom:16px;">
            ${secHead_('Ringkasan Rekam Lama (Pasien Pindahan Hard Copy)')}
            ${legacyBlockHtml}
          </div>
        ` : ''}

        ${includeAssess ? `
          <div style="margin-bottom:16px;">
            ${secHead_('Asesmen Awal')}
            ${assessBlockHtml}
          </div>
        ` : ''}

        ${includeSessions ? `
          <div style="margin-bottom:16px;">
            ${secHead_('Catatan Sesi Terapi')}
            ${sessionsBlockHtml}
          </div>
        ` : ''}

        ${includeExtra ? `
          <div style="margin-bottom:16px;">
            ${secHead_('Rencana Terapi & Evaluasi Berkala')}
            ${extraBlockHtml}
          </div>
        ` : ''}
      </body>
      </html>`;
    }

    async function handleSaveTwAssessmentSubmit(e, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const itemsObj = {};
      TW_ASSESSMENT_11_FIELDS_UI.forEach(f => {
        const el = document.getElementById('tw-assess-11-' + f.key);
        itemsObj[f.key] = el ? el.value : '';
      });
      const final97 = e.target.dataset.draft !== '1';
      const done97 = busy97_(e.target, final97 ? '' : 'button[data-draft]');
      if (!done97) return;
      const res = await callServer('saveInitialAssessmentSOAP', {
        token: STATE.token,
        enrollment_id: enrollmentId,
        items: itemsObj,
        finalize: final97
      }).finally(done97);
      if (res && res.success) {
        showToast(res.message, 'success');
        if (await afterAssessmentSaved96_(enrollmentId, final97)) return;
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan asesmen Terapi Wicara.', 'error');
      }
    }

    async function handleTwRevisionColumnSubmit(e, assessmentId, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const reasonEl = document.getElementById('tw-rev-reason');
      const res = await callServer('reviseTwAssessmentColumn', {
        token: STATE.token,
        assessment_id: assessmentId,
        field_key: document.getElementById('tw-rev-field-key').value,
        reason: reasonEl ? reasonEl.value : '',
        revised_value: document.getElementById('tw-rev-note').value
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan revisi kolom Terapi Wicara.', 'error');
      }
    }

    async function handleSaveAssessmentSubmit(e, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const res = await callServer('saveInitialAssessmentSOAP', {
        token: STATE.token,
        enrollment_id: enrollmentId,
        subjective: document.getElementById('soap-s').value,
        objective: document.getElementById('soap-o').value,
        assessment_analysis: document.getElementById('soap-a').value,
        plan_summary: document.getElementById('soap-p').value,
        finalize: document.getElementById('soap-final').checked
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        if (await afterAssessmentSaved96_(enrollmentId, document.getElementById('soap-final') && document.getElementById('soap-final').checked)) return;
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan SOAP.', 'error');
      }
    }

    async function handleAddendumSubmit(e, assessmentId, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const res = await callServer('addAssessmentAddendum', {
        token: STATE.token,
        assessment_id: assessmentId,
        reason: document.getElementById('ad-reason').value,
        addendum_note: document.getElementById('ad-note').value
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan addendum.', 'error');
      }
    }

    function openSessionNoteForm(sessionId, enrollmentId, patientName, serviceCode) {
      openModal(`Catatan Sesi & Ringkasan Wali — ${patientName}`, `
        <form onsubmit="handleSaveSessionNoteSubmit(event, '${sessionId}', '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="space-y-3">
          <div class="text-[11px] text-slate-600 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200">
            Enrollment Layanan: <strong>${escapeHtml(serviceCode || '-')}</strong>${enrollmentId ? ` • <span class="font-mono">${escapeHtml(enrollmentId)}</span>` : ''}
          </div>
          ${legacyCompactHtml_(STATE.legacyRec && STATE.legacyRec[enrollmentId], { open: true })}
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Aktivitas Terapi yang Dilakukan *</label>
            <textarea id="cn-act" required rows="2" placeholder="Tuliskan aktivitas terapi yang dilakukan pada sesi ini..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"></textarea>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Respon dan Pencapaian Anak *</label>
            <textarea id="cn-resp" required rows="2" placeholder="Ketik manual respon serta pencapaian anak selama sesi..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"></textarea>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Rekomendasi Latihan Dirumah (Home Program)</label>
            <textarea id="cn-home" rows="2" placeholder="Tuliskan rekomendasi latihan di rumah (Home Program) untuk orang tua / wali..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"></textarea>
          </div>
          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan &amp; Ajukan Supervisi</button>
        </form>
      `);
    }

    async function openSessionNoteRevisionForm(sessionId, enrollmentId, patientName, serviceCode) {
      openModal(`Revisi Catatan Sesi — ${patientName}`, '<div class="py-6 text-center text-xs text-slate-400">Memuat data catatan sesi & histori...</div>', { size: 'lg' });
      const res = await callServer('getClinicalRecordsByEnrollment', { token: STATE.token, enrollment_id: enrollmentId });
      if (!res || !res.success || !res.data) {
        document.getElementById('modal-body').innerHTML = `<p class="text-xs text-rose-600">${escapeHtml((res && res.message) || 'Gagal memuat data sesi.')}</p>`;
        return;
      }

      const d = res.data;
      const sessionsList = Array.isArray(d.sessions) ? d.sessions : [];
      const sess = sessionsList.find(item => String(item.id || '').trim() === String(sessionId || '').trim());
      if (!sess || !sess.clinical_note) {
        document.getElementById('modal-body').innerHTML = '<p class="text-xs text-rose-600">Catatan sesi tidak ditemukan untuk direvisi.</p>';
        return;
      }

      const cn = sess.clinical_note;
      const nVers = Array.isArray(cn.versions) ? cn.versions : [];
      const latestVer = nVers.length > 0 ? nVers[nVers.length - 1] : {};
      const sp = sess.parent_summary || null;
      const spVers = sp && Array.isArray(sp.versions) ? sp.versions : [];
      const latestSpVer = spVers.length > 0 ? spVers[spVers.length - 1] : {};
      const enrollInfo = d.enrollment || {};
      const enrollLabel = enrollInfo.enrollment_code
        ? `${escapeHtml(enrollInfo.service_code || serviceCode || '-')} (${escapeHtml(enrollInfo.enrollment_code)})`
        : escapeHtml(serviceCode || '-');

      const historyCardsHtml = nVers.length > 0 ? `
        <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
          <div class="text-[11px] font-bold text-slate-800">Histori Catatan Sesi Sebelumnya (${nVers.length} versi tercatat — tidak ditimpa)</div>
          <div class="space-y-1.5 max-h-40 overflow-y-auto pr-1">
            ${nVers.map((v, i_) => ({ v, i_ })).reverse().map(({ v, i_ }) => `
              <div class="p-2 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-600">
                <div class="flex items-center justify-between text-[10px] text-slate-400 mb-0.5">
                  <span><strong>Versi v${escapeHtml(String(v.version_number || ''))}</strong></span>
                  <span>${escapeHtml(fmtWibShort_(v.created_at))}</span>
                </div>
                <div><strong>Aktivitas:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(v.session_activity || '')}</div></div>
                <div class="mt-0.5"><strong>Respons:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(v.patient_response || '')}</div></div>
                ${v.clinical_observation ? `<div class="mt-0.5"><strong>Observasi:</strong> ${formatMultilineHtml(v.clinical_observation)}</div>` : ''}
                ${spVers[i_] ? `<div class="mt-0.5"><strong>Home Program:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(String(spVers[i_].home_practice_tip || '') || '-')}</div></div>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      ` : '';

      document.getElementById('modal-body').innerHTML = `
        <form onsubmit="handleSaveSessionNoteRevisionSubmit(event, '${sess.id}', '${cn.id}', '${enrollmentId}', ${jsq(patientName)}, '${serviceCode}')" class="space-y-3">
          <div class="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 text-[11px] text-amber-950 flex flex-wrap items-center justify-between gap-2">
            <span>Sesi: <strong>${escapeHtml(sess.session_date)} (${escapeHtml(sess.start_time)})</strong> • Enrollment: <strong>${enrollLabel}</strong></span>
            <span>Versi Saat Ini: <strong>v${escapeHtml(String(latestVer.version_number || nVers.length || 1))}</strong></span>
          </div>

          ${historyCardsHtml}

          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Revisi Aktivitas Terapi yang Dilakukan *</label>
            <textarea id="rev-cn-act" required rows="2" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">${escapeHtml(latestVer.session_activity || '')}</textarea>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Revisi Respons & Pencapaian Anak *</label>
            <textarea id="rev-cn-resp" required rows="2" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">${escapeHtml(latestVer.patient_response || '')}</textarea>
          </div>

          <div class="border-t border-slate-100 pt-3 space-y-2.5">
            <div class="text-xs font-bold text-sky-800">Ringkasan untuk Orang Tua / Wali & Persetujuan Supervisor</div>
            <textarea id="rev-cn-parent" rows="2" placeholder="Ringkasan sesi untuk Wali setelah revisi..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">${escapeHtml(latestSpVer.summary_text || '')}</textarea>
            <textarea id="rev-cn-home" rows="2" placeholder="Rekomendasi latihan di rumah (Home Program)..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">${escapeHtml(latestSpVer.home_practice_tip || '')}</textarea>
          </div>

          <div class="flex items-center justify-end gap-2 pt-1">
            <button type="button" onclick="openClinicalDrawerModal('${enrollmentId}', ${jsq(patientName)}, '${serviceCode}', ${jsq(STATE.clinicalSection || '')})" class="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl">Kembali</button>
            <button type="submit" class="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl">Simpan &amp; Ajukan Supervisi</button>
          </div>
        </form>
      `;
    }

    async function handleSaveSessionNoteRevisionSubmit(e, sessionId, clinicalNoteId, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const done97 = busy97_(e.target);
      if (!done97) return;
      const res = await callServer('reviseSessionClinicalNote', {
        token: STATE.token,
        treatment_session_id: sessionId,
        clinical_note_id: clinicalNoteId,
        enrollment_id: enrollmentId,
        session_activity: document.getElementById('rev-cn-act').value,
        patient_response: document.getElementById('rev-cn-resp').value,
        parent_summary_text: document.getElementById('rev-cn-parent').value,
        home_practice_tip: document.getElementById('rev-cn-home').value,
        submit_for_approval: true
      }).finally(done97);
      if (res && res.success) {
        showToast(res.message, 'success');
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan revisi catatan sesi.', 'error');
      }
    }

    async function handleSaveSessionNoteSubmit(e, sessionId, enrollmentId, patientName, serviceCode) {
      e.preventDefault();
      const actVal = String((document.getElementById('cn-act') && document.getElementById('cn-act').value) || '').trim();
      const respVal = String((document.getElementById('cn-resp') && document.getElementById('cn-resp').value) || '').trim();
      const homeVal = String((document.getElementById('cn-home') && document.getElementById('cn-home').value) || '').trim();

      if (!actVal || !respVal) {
        showToast('Aktivitas Terapi yang Dilakukan dan Respon dan Pencapaian Anak wajib diketik manual oleh terapis.', 'error');
        return;
      }

      if (!sessionId && STATE.pendingDone && STATE.pendingDone.step === 'session') {   // V96
        return submitSessionStep96_(STATE.pendingDone, { session_activity: actVal, patient_response: respVal, home_practice_tip: homeVal, submit_to_supervisor: true });
      }

      const done97 = busy97_(e.target);
      if (!done97) return;
      const res = await callServer('saveClinicalNoteAndParentSummary', {
        token: STATE.token,
        treatment_session_id: sessionId,
        enrollment_id: enrollmentId,
        session_activity: actVal,
        patient_response: respVal,
        clinical_observation: '',
        parent_summary_text: respVal,
        home_practice_tip: homeVal,
        submit_to_supervisor: true
      }).finally(done97);
      if (res && res.success) {
        showToast(res.message, 'success');
        openClinicalDrawerModal(enrollmentId, patientName, serviceCode, STATE.clinicalSection);
      } else {
        showToast((res && res.message) || 'Gagal menyimpan catatan sesi.', 'error');
      }
    }

    /**
     * ========================================================================
     * VIEW 3: PENJADWALAN, BENTURAN & KEHADIRAN / NO-SHOW
     * ========================================================================
     */

    // ===================== V67: helper tampilan ringkas =====================
    const DAY_ID_ = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
    const MON_ID_ = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    function fmtDateShort_(ymd) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
      if (!m) return String(ymd || '-');
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return DAY_ID_[d.getUTCDay()] + ', ' + (+m[3]) + ' ' + MON_ID_[+m[2] - 1] + (m[1] !== wibTodayYmd_().slice(0, 4) ? ' ' + m[1] : '');
    }
    function chipBtn_(label, active, onclick) {
      return `<button type="button" onclick="${onclick}" class="px-3 py-1 rounded-full border text-[11px] font-semibold whitespace-nowrap ${active ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}">${label}</button>`;
    }
    function searchBoxHtml_(id, value, placeholder) {
      return `<div class="relative"><i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3 top-3"></i><input type="text" id="${id}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" class="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-200 focus:outline-none focus:border-sky-600" /></div>`;
    }
    function patientBackBarHtml_(name, rm, onBack, label) {
      return `<div class="flex items-center justify-between gap-2 mb-2">
        <button type="button" onclick="${onBack}" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700"><i data-lucide="arrow-left" class="w-4 h-4"></i><span>${label}</span></button>
      </div>
      <div class="saas-card p-3 mb-3 flex items-center justify-between gap-2">
        <div class="min-w-0"><div class="text-sm font-bold text-slate-900 truncate">${escapeHtml(name)}</div><div class="text-[11px] text-slate-500">${escapeHtml(rm)}</div></div>
      </div>`;
    }

    /** Kartu jadwal ringkas (dipakai riwayat pasien Owner/Admin dan daftar Terapis/Wali). */
    // ===== V78: komponen ringkas =====
    function foldOpen_(key, icon, title, sub, defOpen) {
      const st = STATE.fold || (STATE.fold = {});
      const isOpen = st[key] === undefined ? !!defOpen : !!st[key];
      return `<section class="rtc-fold saas-card mt-3 ${isOpen ? 'is-open' : ''}" data-fold="${escapeHtml(key)}">
        <button type="button" class="rtc-prow rtc-fold-head" onclick="toggleFold('${escapeHtml(key)}')" aria-expanded="${isOpen ? 'true' : 'false'}">
          <span class="rtc-avatar" aria-hidden="true"><i data-lucide="${icon}" class="w-4 h-4"></i></span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-bold text-slate-900 leading-snug">${title}</span>
            <span class="block text-[11px] text-slate-500 truncate">${sub || ''}</span>
          </span>
          <i data-lucide="chevron-down" class="rtc-fold-chev w-4 h-4 text-slate-400 shrink-0"></i>
        </button>
        <div class="rtc-fold-body">`;
    }
    function foldClose_() { return '</div></section>'; }
    function toggleFold(key) {
      STATE.fold = STATE.fold || {};
      const el = document.querySelector('[data-fold="' + key + '"]');
      if (!el) return;
      const o = !el.classList.contains('is-open');
      el.classList.toggle('is-open', o);
      STATE.fold[key] = o;
      const h = el.querySelector('.rtc-fold-head');
      if (h) h.setAttribute('aria-expanded', o ? 'true' : 'false');
    }
    function toggleMoreRows(btn) {
      const box = btn.parentNode;
      const hidden = box.querySelectorAll(':scope > .rtc-xrow');
      const showing = btn.getAttribute('data-open') === '1';
      hidden.forEach(n => n.classList.toggle('hidden', showing));
      btn.setAttribute('data-open', showing ? '0' : '1');
      btn.setAttribute('aria-expanded', showing ? 'false' : 'true');
      btn.textContent = showing ? btn.getAttribute('data-label') : 'Tampilkan lebih sedikit';
    }
    /** V82: tambah kelas `rtc-xrow hidden` pada tag PEMBUKA elemen akar baris (tidak menyentuh elemen anak). */
    function markRowHidden_(h) {
      const m = /^(\s*<[a-zA-Z][^\s>]*)([^>]*)>/.exec(h);
      if (!m) return h;
      let attrs = m[2];
      if (/\sclass="/.test(attrs)) attrs = attrs.replace(/(\sclass=")/, '$1rtc-xrow hidden ');
      else attrs += ' class="rtc-xrow hidden"';
      return m[1] + attrs + '>' + h.slice(m[0].length);
    }
    /** Menampilkan maks. `limit` baris; sisanya disembunyikan di balik tombol "Lihat semua". Baris tambahan memakai tata letak yang sama (V82). */
    function cappedRowsHtml_(rowsHtml, limit) {
      if (rowsHtml.length <= limit) return rowsHtml.join('');
      const label = 'Lihat semua (' + rowsHtml.length + ')';
      return rowsHtml.map((h, i) => i < limit ? h : markRowHidden_(h)).join('')
        + `<button type="button" class="rtc-morebtn" data-label="${label}" data-open="0" aria-expanded="false" onclick="toggleMoreRows(this)">${label}</button>`;
    }

    function apptRowHtml_(a, role, showPatient, i) {
      const title = showPatient ? (a.patient_name || '-') : fmtDateShort_(a.appointment_date);
      const sub = (showPatient ? fmtDateShort_(a.appointment_date) + ' • ' : '') + (a.service_code || '') + (a.room_name ? ' • ' + a.room_name : '');
      return `
        <button type="button" onclick="openApptDetail(${i})" class="rtc-prow" aria-label="Detail jadwal ${escapeHtml(title)}">
          <span class="rtc-time"><span>${escapeHtml(a.start_time)}</span><i>${escapeHtml(a.end_time)}</i></span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${escapeHtml(title)}</span>
            <span class="block text-[11px] text-slate-500 truncate">${escapeHtml(sub)}</span>
            <span class="flex flex-wrap items-center gap-1 mt-1">${getStatusBadge(a.status)}${a.is_assessment ? '<span class="rtc-chip rtc-chip-warn">Asesmen</span>' : ''}${a.is_substitute ? '<span class="rtc-chip rtc-chip-info">Pengganti</span>' : ''}</span>
          </span>
          <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
        </button>`;
    }
    function openApptDetail(i) {
      const a = (STATE.latestAppts || [])[i];
      if (!a) return;
      const role = STATE.user.activeRole;
      const canAct = (role === 'admin' || role === 'owner' || role === 'terapis') && a.status !== 'cancelled';
      STATE.apptById = STATE.apptById || {}; STATE.apptById[a.id] = a;
      openModal('Detail Jadwal', `
        <div class="space-y-3">
          <div>
            <div class="text-sm font-bold text-slate-900">${escapeHtml(a.patient_name || '-')} <span class="font-normal text-slate-400">(${escapeHtml(a.rm_number || '')})</span></div>
            <div class="flex flex-wrap items-center gap-1 mt-1">${getStatusBadge(a.status)}${a.is_assessment ? '<span class="rtc-chip rtc-chip-warn">Asesmen</span>' : ''}${a.is_substitute ? '<span class="rtc-chip rtc-chip-info">Pengganti</span>' : ''}</div>
          </div>
          <div class="text-xs text-slate-600 space-y-0.5 p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
            <div>Tanggal: <strong>${escapeHtml(fmtDateShort_(a.appointment_date))}</strong> • ${escapeHtml(a.start_time)}–${escapeHtml(a.end_time)}</div>
            <div>Layanan: <strong>${escapeHtml(a.service_code || '-')}</strong> • Jenis tindakan: <strong>${a.is_assessment ? 'Asesmen Awal' : 'Sesi Terapi'}</strong></div>
            <div>Ruangan: <strong>${escapeHtml(a.room_name || '-')}</strong></div>
            <div>Terapis: <strong>${escapeHtml(a.scheduled_therapist_name || '-')}</strong></div>
          </div>
          ${canAct ? (a.status !== 'completed' ? `
            <div class="grid grid-cols-2 gap-2">
              <button onclick="closeModal(); markAppointmentCompleted('${a.id}', ${a.is_assessment ? 'true' : 'false'})" class="px-3 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg">${a.is_assessment ? 'Asesmen Selesai' : 'Selesai (Hadir)'}</button>
              <button onclick="openNoShowOrCancelModal('${a.id}', ${jsq(a.patient_name)})" class="px-3 py-2.5 border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg">No-Show / Batal</button>
            </div>` : '<div class="text-xs font-semibold text-emerald-700">✓ Sesi Tercatat</div>') : ''}
          ${(role === 'admin' || role === 'owner') && ['cancelled', 'no_show'].indexOf(String(a.status || '')) === -1 ? `
            <button onclick="closeModal(); openApptTypeCorrectionModal('${a.id}')" class="w-full px-3 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold rounded-lg">Koreksi Jenis Tindakan (salah pilih ${a.is_assessment ? 'asesmen' : 'terapi'})</button>
            <button onclick="closeModal(); handleDeleteAppointment('${a.id}')" class="w-full px-3 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold rounded-lg">Hapus Jadwal (hapus total lalu buat ulang)</button>` : ''}
        </div>`);
      refreshIcons();
    }

    function openPackageDetail(idx) {
      const pkg = (STATE.latestPackagePurchases || [])[idx];
      if (!pkg) return;
      const role = STATE.user.activeRole;
      const canTransact = role === 'admin' || role === 'owner';
      const rem = Number(pkg.remaining_sessions || 0);
      const totS = Number(pkg.session_count_snapshot || 0);
      const usedS = Math.min(totS, Math.max(0, totS - rem));
      const isPaidPkg = String(pkg.payment_status || '') === 'Paid';
      openModal('Detail Paket Terapi', `
        <div class="space-y-3">
          <div>
            <div class="text-sm font-bold text-slate-900">${escapeHtml(pkg.package_name_snapshot)} (${escapeHtml(pkg.service_code)})</div>
            ${pkg.patient_name ? `<div class="text-xs text-slate-500">${escapeHtml(pkg.patient_name)} (${escapeHtml(pkg.rm_number)})</div>` : ''}
            <div class="flex flex-wrap items-center gap-1 mt-1"><span class="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100">${escapeHtml(pkg.purchase_code)}</span>${getStatusBadge(pkg.payment_status)}${pkg.is_carryover ? '<span class="rtc-chip rtc-chip-info">Pindahan</span>' : ''}</div>
          </div>
          <div class="text-xs text-slate-600 space-y-0.5 p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
            <div class="${rem <= 0 ? 'text-rose-700 font-semibold' : ''}">Terpakai: <strong>${usedS}/${totS}</strong> sesi${rem <= 0 ? ' • paket habis' : ' • sisa ' + rem}</div>
            ${pkg.is_carryover
              ? `<div class="text-violet-800">Saldo awal paket pindahan (terpakai ${Number(pkg.carryover_used) || 0} sesi sebelum pindah) • nilai sisa (estimasi) <strong>${formatRupiah(pkg.value_remaining_estimate)}</strong> • bukan tagihan/pendapatan. Dapat dikoreksi atau dihapus di sini (Koreksi Paket / Hapus) atau dikelola di Rekam Lama.</div>`
              : `<div>Terbayar: <strong>${formatRupiah(pkg.total_paid)}</strong> / ${formatRupiah(pkg.price_snapshot)}${pkg.remaining_balance > 0 ? ` <span class="text-rose-600 font-semibold">• kurang ${formatRupiah(pkg.remaining_balance)}</span>` : ''}</div>`}
          </div>
          ${canTransact ? `
            <div class="grid grid-cols-2 gap-2">
              ${!pkg.is_carryover && pkg.remaining_balance > 0 ? `<button onclick="openRecordPaymentModal('${pkg.id}', ${jsq(pkg.purchase_code)}, ${pkg.remaining_balance}, ${pkg.session_count_snapshot}, ${pkg.payment_count})" class="px-3 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg">Bayar</button>` : ''}
              ${!pkg.is_carryover ? `<button onclick="openEditPackagePurchaseModal(${idx})" class="px-3 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-semibold rounded-lg">Edit</button>` : ''}
              ${isPaidPkg ? `<button onclick="closeModal(); openPackageCorrectionModal('${pkg.id}')" class="px-3 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold rounded-lg">Koreksi Paket</button>` : ''}
              ${role === 'owner' ? `<button onclick="closeModal(); handleDeletePackagePurchase('${pkg.id}', ${jsq(pkg.purchase_code)}, ${usedS}, ${Number(pkg.total_paid) || 0}, ${pkg.is_carryover ? 'true' : 'false'})" class="px-3 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold rounded-lg">Hapus</button>` : ''}
            </div>` : ''}
        </div>`);
      refreshIcons();
    }

    /** V80: koreksi jenis tindakan jadwal (Asesmen <-> Terapi) — Owner & Admin. */
    async function openApptTypeCorrectionModal(apptId) {
      openModal('Koreksi Jenis Tindakan', '<div class="p-4 text-xs text-slate-500">Memuat pratinjau...</div>');
      const res = await callServer('getAppointmentCorrectionPreview', { token: STATE.token, appointment_id: apptId });
      if (!res || !res.success) { closeModal(); showToast((res && res.message) || 'Gagal memuat pratinjau.', 'error'); return; }
      const d = res.data; STATE.apptCorr = { id: apptId, d: d };
      const lbl = t => t === 'ASSESSMENT' ? 'Asesmen Awal' : 'Sesi Terapi';
      const items = [];
      if (d.assessment_versions > 0) items.push(d.assessment_versions + ' isian hasil asesmen' + (d.assessments_removed > 0 ? ' (asesmen dihapus seluruhnya)' : ''));
      if (d.clinical_notes > 0) items.push(d.clinical_notes + ' catatan sesi terapi');
      if (d.parent_summaries > 0) items.push(d.parent_summaries + ' ringkasan untuk wali');
      if (d.publications > 0) items.push(d.publications + ' pengajuan supervisi / laporan' + (d.published > 0 ? ' (' + d.published + ' sudah disetujui/terbit — hanya Owner)' : ''));
      const pkgNote = d.completed
        ? (d.to_type === 'THERAPY' ? '1 sesi paket terapi akan dipotong (ditolak bila tidak ada sisa paket).' : 'Potongan paket pada sesi ini dilepas (sesi paket kembali).')
        : (d.to_type === 'THERAPY' ? 'Jadwal akan memakai kuota paket terapi.' : 'Tagihan asesmen diterbitkan/dipakai kembali.');
      openModal('Koreksi Jenis Tindakan', `
        <div class="space-y-3">
          <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
            Jenis tindakan jadwal ini akan diubah dari <strong>${lbl(d.from_type)}</strong> menjadi <strong>${lbl(d.to_type)}</strong>.
          </div>
          ${items.length ? `<div class="text-xs text-slate-700"><div class="font-semibold mb-1">Data berikut dihapus (jejaknya tersimpan di log audit):</div><ul class="list-disc pl-6 space-y-0.5">${items.map(x => '<li>' + escapeHtml(x) + '</li>').join('')}</ul><p class="mt-1 text-[11px] text-slate-500">Terapis mengisi ulang catatan yang benar setelah koreksi.</p></div>` : '<p class="text-xs text-slate-600">Belum ada catatan/pengajuan yang terikat pada jadwal ini.</p>'}
          <p class="text-[11px] text-slate-600">${escapeHtml(pkgNote)} Tagihan asesmen yang sudah lunas tidak diubah.</p>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Alasan koreksi * <span class="font-normal text-slate-500">(tercatat di log audit)</span></label>
            <input type="text" id="atc-reason" maxlength="200" placeholder="Contoh: Salah memilih jenis tindakan, seharusnya sesi terapi" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <button type="button" onclick="submitApptTypeCorrection()" class="rtc-touch-btn w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl">Terapkan Koreksi</button>
          <button type="button" onclick="closeModal(); handleDeleteAppointment('${apptId}')" class="rtc-touch-btn w-full py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold rounded-xl">Atau hapus total jadwal ini lalu buat ulang</button>
        </div>`);
    }
    /** V80: hapus jadwal total + seluruh jejaknya pada layanan (enrollment) itu; jadwal baru dibuat ulang lewat Jadwal Baru. */
    async function handleDeleteAppointment(apptId) {
      const pv = await callServer('getAppointmentDeletePreview', { token: STATE.token, appointment_id: apptId });
      if (!pv || !pv.success) { showToast((pv && pv.message) || 'Gagal memuat pratinjau.', 'error'); return; }
      const d = pv.data, items = [];
      if (d.sessions > 0) items.push(d.sessions + ' sesi tercatat');
      if (d.therapist_fees > 0) items.push(d.therapist_fees + ' fee terapis');
      if (d.assessment_versions > 0) items.push(d.assessment_versions + ' isian hasil asesmen');
      if (d.clinical_notes > 0) items.push(d.clinical_notes + ' catatan sesi terapi');
      if (d.parent_summaries > 0) items.push(d.parent_summaries + ' ringkasan wali');
      if (d.publications > 0) items.push(d.publications + ' pengajuan supervisi / laporan' + (d.published > 0 ? ' (' + d.published + ' sudah terbit — hanya Owner)' : ''));
      if (d.charges_unpaid > 0) items.push(d.charges_unpaid + ' tagihan asesmen belum lunas');
      const msg = 'Jadwal ini dihapus TOTAL beserta jejaknya pada layanan ini:\n- ' + (items.length ? items.join('\n- ') : 'tidak ada catatan/sesi yang terikat')
        + (d.package_usages > 0 ? '\nSesi paket yang terpotong (' + d.package_usages + ') dikembalikan.' : '')
        + (d.charges_paid > 0 ? '\nTagihan asesmen yang sudah lunas tetap milik layanan ini.' : '')
        + '\nLayanan/enrollment lain tidak berubah. Buat ulang lewat Jadwal Baru. Tidak dapat dibatalkan.';
      const reason = await askReasonDialog_('Hapus jadwal total', msg, { confirmText: 'Hapus Jadwal', placeholder: 'Contoh: Salah memilih jenis tindakan' });
      if (!reason) return;
      const res = await callServer('deleteAppointmentRecord', { token: STATE.token, appointment_id: apptId, reason: reason });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      if (res && res.success) { if (STATE.cache && STATE.cache.clear) STATE.cache.clear(); await renderActiveTabContent(); }
    }
    async function submitApptTypeCorrection() {
      const c = STATE.apptCorr; if (!c) return;
      const reason = ((document.getElementById('atc-reason') || {}).value || '').trim();
      if (reason.length < 5) { showToast('Isi alasan koreksi (minimal 5 karakter).', 'error'); return; }
      if (!(await confirmDialog('Terapkan koreksi jenis tindakan? Catatan/pengajuan yang salah akan dihapus dan tidak dapat dikembalikan.', { confirmText: 'Terapkan' }))) return;
      const res = await callServer('correctAppointmentType', { token: STATE.token, appointment_id: c.id, new_type: c.d.to_type, reason: reason });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      if (res && res.success) { if (STATE.cache && STATE.cache.clear) STATE.cache.clear(); closeModal(); renderActiveTabContent(); }
    }

    function apptCardHtml_(a, role, showPatient) {
      const canAct = (role === 'admin' || role === 'owner' || role === 'terapis') && a.status !== 'cancelled';
      STATE.apptById = STATE.apptById || {}; STATE.apptById[a.id] = a;
      return `
        <div class="saas-card p-3">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-800 text-[11px] font-bold">${escapeHtml(a.service_code)}</span>
            <span class="text-xs font-bold text-slate-900">${escapeHtml(fmtDateShort_(a.appointment_date))} • ${escapeHtml(a.start_time)}–${escapeHtml(a.end_time)}</span>
            ${a.is_assessment ? '<span class="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">Asesmen</span>' : ''}
            ${getStatusBadge(a.status)}
            ${a.is_substitute ? '<span class="px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-semibold">Pengganti</span>' : ''}
          </div>
          ${showPatient ? `<div class="text-xs font-bold text-slate-900 mt-1">${escapeHtml(a.patient_name)} <span class="font-normal text-slate-400">(${escapeHtml(a.rm_number)})</span></div>` : ''}
          <div class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(a.room_name)} • ${escapeHtml(a.scheduled_therapist_name)}</div>
          ${canAct ? `
            <div class="flex flex-wrap items-center gap-1.5 mt-2">
              ${a.status !== 'completed' ? `
                <button onclick="markAppointmentCompleted('${a.id}', ${a.is_assessment ? 'true' : 'false'})" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg">${a.is_assessment ? 'Asesmen Selesai' : 'Selesai (Hadir)'}</button>
                <button onclick="openNoShowOrCancelModal('${a.id}', ${jsq(a.patient_name)})" class="px-2.5 py-1.5 border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg">No-Show / Batal</button>
              ` : '<span class="text-[11px] font-semibold text-emerald-700">✓ Sesi Tercatat</span>'}
              ${(role === 'admin' || role === 'owner') && a.status !== 'no_show' ? `<button onclick="openApptTypeCorrectionModal('${a.id}')" class="px-2.5 py-1.5 border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold rounded-lg">Koreksi Jenis</button>` : ''}
            </div>` : ''}
        </div>`;
    }

    function selectSchedulePatient(id, name, rm) {
      STATE.schedulePatient = { id: id, name: name, rm: rm };
      STATE.pagination.apptHistory.page = 1;
      STATE.apptHistoryGroup = '';
      window.scrollTo({ top: 0 });
      renderActiveTabContent();
    }
    function clearSchedulePatient() { STATE.schedulePatient = null; renderActiveTabContent(); }
    function setApptScope(v) { STATE.apptScope = v; STATE.pagination.apptSummary.page = 1; renderActiveTabContent(); }
    function setApptHistoryGroup(v) { STATE.apptHistoryGroup = v; STATE.pagination.apptHistory.page = 1; renderActiveTabContent(); }
    function changeApptSummaryPage(p) { STATE.pagination.apptSummary.page = Math.max(1, parseInt(p, 10) || 1); renderActiveTabContent(); }
    function changeApptHistoryPage(p) { STATE.pagination.apptHistory.page = Math.max(1, parseInt(p, 10) || 1); renderActiveTabContent(); }

    /** Jadwal (Owner/Admin): daftar ringkas per pasien -> klik -> riwayat jadwal pasien tersebut. */
    async function renderSchedulesGrouped_(container) {
      const role = STATE.user.activeRole;
      const __seq = bumpSeq('appts');
      const sel = STATE.schedulePatient;
      const headerBtn = `<button onclick="openNewAppointmentModal(${sel ? `{ patientName: ${jsq(sel.name)} }` : ''})" class="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl shrink-0"><i data-lucide="calendar-plus" class="w-4 h-4"></i><span>${sel ? 'Jadwal Baru' : 'Buat Jadwal'}</span></button>`;
      if (!sel) {
        const st = STATE.pagination.apptSummary;
        const scope = STATE.apptScope || 'all';
        const res = await callServer('getScheduleSummaryByPatient', { token: STATE.token, page: st.page, limit: st.limit, search: st.search, scope: scope });
        if (staleSeq('appts', __seq) || STATE.activeTab !== 'schedules') return;
        const rows = (res && res.success && res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
        const pag = (res && res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
        container.innerHTML = `
          <div class="flex flex-row items-center justify-between gap-2 mb-3">
            <div><h1 class="text-base sm:text-lg font-bold text-slate-900">Jadwal Terapi</h1><p class="hidden lg:block text-xs text-slate-500">Pilih pasien untuk melihat riwayat jadwalnya</p></div>
            ${headerBtn}
          </div>
          <div class="saas-card p-3 mb-3 space-y-2">
            ${searchBoxHtml_('search-apptsum-input', st.search, 'Cari nama pasien / No. RM...')}
            <div class="flex items-center gap-1.5 overflow-x-auto">
              ${chipBtn_('Semua', scope === 'all', "setApptScope('all')")}${chipBtn_('Hari ini', scope === 'today', "setApptScope('today')")}${chipBtn_('Jadwal terbuka', scope === 'open', "setApptScope('open')")}
            </div>
          </div>
          <div class="saas-card overflow-hidden">
            ${rows.length === 0 ? '<div class="p-6 text-center text-xs text-slate-500">Tidak ada pasien dengan jadwal ditemukan.</div>' : rows.map(r => `
              <button type="button" onclick="selectSchedulePatient(${jsq(r.patient_id)}, ${jsq(r.patient_name)}, ${jsq(r.rm_number)})" class="rtc-list-row">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5"><span class="text-xs font-bold text-slate-900 truncate">${escapeHtml(r.patient_name)}</span><span class="text-[10px] text-slate-400 shrink-0">${escapeHtml(r.rm_number)}</span></div>
                  <div class="text-[11px] text-slate-500 truncate">${r.next_open ? `Berikutnya: ${escapeHtml(fmtDateShort_(r.next_open.date))} ${escapeHtml(r.next_open.start_time)} • ${escapeHtml(r.next_open.service_code)}${r.next_open.is_assessment ? ' (Asesmen)' : ''}` : 'Tidak ada jadwal terbuka'}</div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  ${r.today_count > 0 ? '<span class="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">Hari ini</span>' : ''}
                  ${r.open_count > 0 ? `<span class="px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-bold">${r.open_count} terbuka</span>` : ''}
                  <span class="text-[10px] text-slate-400">${r.total}</span>
                  <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300"></i>
                </div>
              </button>`).join('')}
          </div>
          ${pag.totalPages > 1 ? renderPager(pag, 'changeApptSummaryPage', 'pasien') : ''}
        `;
        const inp = document.getElementById('search-apptsum-input');
        if (inp) inp.addEventListener('input', debounce(async e => {
          STATE.pagination.apptSummary.search = e.target.value;
          STATE.pagination.apptSummary.page = 1;
          const restore = snapshotFocus();
          await renderSchedulesGrouped_(container);
          refreshIcons();
          restore();
        }, 170));
        return;
      }
      const hs = STATE.pagination.apptHistory;
      const grp = STATE.apptHistoryGroup || '';
      const res = await callServer('getAppointments', { token: STATE.token, page: hs.page, limit: hs.limit, patient_id: sel.id, status_group: grp });
      if (staleSeq('appts', __seq) || STATE.activeTab !== 'schedules') return;
      const rows = (res && res.success && res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
      const pag = (res && res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
      STATE.latestAppts = rows;
      container.innerHTML = `
        <div class="flex flex-row items-center justify-between gap-2 mb-2">
          <button type="button" onclick="clearSchedulePatient()" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700"><i data-lucide="arrow-left" class="w-4 h-4"></i><span>Semua pasien</span></button>
          ${headerBtn}
        </div>
        <div class="saas-card p-3 mb-3">
          <div class="text-sm font-bold text-slate-900 truncate">${escapeHtml(sel.name)}</div>
          <div class="text-[11px] text-slate-500">${escapeHtml(sel.rm)} • Riwayat jadwal (${pag.total || 0})</div>
          <div class="flex items-center gap-1.5 overflow-x-auto mt-2">
            ${chipBtn_('Semua', grp === '', "setApptHistoryGroup('')")}${chipBtn_('Terbuka', grp === 'open', "setApptHistoryGroup('open')")}${chipBtn_('Selesai', grp === 'completed', "setApptHistoryGroup('completed')")}${chipBtn_('Batal / No-Show', grp === 'other', "setApptHistoryGroup('other')")}
          </div>
        </div>
        ${rows.length === 0 ? '<div class="saas-card p-6 text-center text-xs text-slate-500">Tidak ada jadwal pada filter ini.</div>' : `<div class="saas-card overflow-hidden rtc-plist">${rows.map((a, i) => apptRowHtml_(a, role, false, i)).join('')}</div>`}
        ${pag.totalPages > 1 ? renderPager(pag, 'changeApptHistoryPage', 'jadwal') : ''}
      `;
    }

    async function renderSchedulesView(container) {
      const role = STATE.user.activeRole;
      const canManage = role === 'admin' || role === 'owner';
      if (canManage) { await renderSchedulesGrouped_(container); return; }
      const sState = STATE.pagination.appointments;
      const __seq = bumpSeq('appts');

      const res = await callServer('getAppointments', {
        token: STATE.token,
        page: sState.page,
        limit: sState.limit,
        search: sState.search,
        date: sState.date
      });
      if (staleSeq('appts', __seq) || STATE.activeTab !== 'schedules') return;

      const rows = (res && res.success && res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
      STATE.latestAppts = rows;
      const pag = (res && res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };

      container.innerHTML = `
        <div class="flex flex-row items-center justify-between gap-2 mb-3">
          <div>
            <h1 class="text-base sm:text-lg font-bold text-slate-900">Jadwal Terapi & Kehadiran</h1>
            <p class="hidden lg:block text-xs text-slate-500">Deteksi benturan otomatis untuk pasien, terapis terjadwal, dan ruangan</p>
          </div>
          ${canManage ? `
            <button onclick="openNewAppointmentModal()" class="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl">
              <i data-lucide="calendar-plus" class="w-4 h-4"></i>
              <span>Buat Jadwal Baru</span>
            </button>
          ` : ''}
        </div>

        <div class="saas-card p-3 mb-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input type="text" id="search-appt-input" value="${escapeHtml(sState.search)}" placeholder="Cari pasien / RM / terapis..." inputmode="search" enterkeyhint="search" autocomplete="off" class="sm:col-span-2 px-3 py-2 text-xs rounded-lg border border-slate-200" />
          <div class="flex items-center gap-2">
            <label class="relative flex-1 min-w-0"><input type="date" id="filter-appt-date" value="${escapeHtml(sState.date)}" class="w-full min-w-0 px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white" />${sState.date ? '' : '<span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 bg-white">Pilih tanggal</span>'}</label>
            <button type="button" onclick="setApptDateFilter('today')" class="px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 whitespace-nowrap">Hari ini</button>
            ${sState.date ? `<button type="button" onclick="setApptDateFilter('')" class="px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-500" aria-label="Hapus filter tanggal">Semua</button>` : ''}
          </div>
        </div>

        ${rows.length === 0 ? `
          <div class="saas-card p-8 text-center text-xs text-slate-500">Tidak ada jadwal terapi ditemukan.</div>
        ` : `<div class="saas-card overflow-hidden rtc-plist">${rows.map((a, i) => apptRowHtml_(a, role, true, i)).join('')}</div>`}

        ${renderPager(pag, 'changeApptPage', 'jadwal')}
      `;

      document.getElementById('search-appt-input').addEventListener('input', debounce(async e => {
        STATE.pagination.appointments.search = e.target.value;
        STATE.pagination.appointments.page = 1;
        const restore = snapshotFocus();
        await renderSchedulesView(container);
        restore();
      }, 170));
      document.getElementById('filter-appt-date').addEventListener('change', async e => {
        STATE.pagination.appointments.date = e.target.value;
        STATE.pagination.appointments.page = 1;
        await renderSchedulesView(container);
        refreshIcons();
      });
    }

    function setApptDateFilter(v) {
      const d = new Date();
      const today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      STATE.pagination.appointments.date = v === 'today' ? today : '';
      STATE.pagination.appointments.page = 1;
      renderActiveTabContent();
    }

    function changeApptPage(p) {
      STATE.pagination.appointments.page = Math.max(1, parseInt(p, 10) || 1);
      renderActiveTabContent();
    }

    function formatServiceFullName(codeOrText) {
      const raw = String(codeOrText || '').trim();
      const up = raw.toUpperCase();
      if (up === 'TW' || raw.toLowerCase().includes('wicara')) return 'Terapi Wicara';
      if (up === 'SI' || raw.toLowerCase().includes('sensori') || raw.toLowerCase().includes('integrasi')) return 'Sensori Integrasi';
      if (up === 'OT' || raw.toLowerCase().includes('okupasi')) return 'Okupasi Terapi';
      return raw && raw !== '-' ? raw : 'Belum Ditentukan';
    }

    function normalizeServiceCode(codeOrText) {
      const raw = String(codeOrText || '').trim();
      const up = raw.toUpperCase();
      if (up === 'TW' || raw.toLowerCase().includes('wicara')) return 'TW';
      if (up === 'SI' || raw.toLowerCase().includes('sensori') || raw.toLowerCase().includes('integrasi')) return 'SI';
      if (up === 'OT' || raw.toLowerCase().includes('okupasi')) return 'OT';
      return up;
    }

    function resolveTherapistProfessionLabel(t) {
      if (!t) return 'Belum Ditentukan';
      const pos = String(t.position || '').trim();
      const allowed = Array.isArray(t.allowed_service_codes) ? t.allowed_service_codes : [];
      if (pos) {
        if (pos.toLowerCase().includes('okupasi')) {
          return `${pos} (${allowed.length > 0 ? allowed.join(' & ') : 'SI & OT'})`;
        }
        return pos;
      }
      if (t.active_service_name && t.active_service_name !== 'Belum Ditugaskan' && t.active_service_name !== '-') {
        return t.active_service_name;
      }
      if (t.active_service_code && t.active_service_code !== '-') {
        return formatServiceFullName(t.active_service_code);
      }
      return 'Belum Ditentukan';
    }

    /** Picker enrollment (semua pasien, tanpa batas 100): kolom cari + <select> yang difilter di klien. */
    function buildEnrollOptionHtml_(o, mode) {
      const svcCode = normalizeServiceCode(o.service_code);
      const svcLabel = formatServiceFullName(svcCode);
      const base = `${escapeHtml(o.patient_name)} (${escapeHtml(o.rm_number)}) — ${escapeHtml(svcLabel)} (${escapeHtml(svcCode)})`;
      if (mode === 'pkg') {
        const asmTag = o.assessment_status === 'completed' ? '' : ` [Asesmen ${o.assessment_status === 'scheduled' ? 'terjadwal' : 'belum dijadwalkan'}]`;
        return `<option value="${escapeHtml(o.enrollment_id)}" data-svc="${escapeHtml(svcCode)}" data-reg-paid="${o.registration_paid ? '1' : '0'}" data-asm="${escapeHtml(o.assessment_status || 'completed')}" data-origin="${escapeHtml(o.record_origin || 'NEW')}" data-asm-charge="${o.assessment_charge_exists ? '1' : '0'}" data-asm-price="${Number(o.assessment_price) || 0}" data-asm-name="${escapeHtml(o.assessment_tariff_name || '')}">${base}${escapeHtml(asmTag)}</option>`;
      }
      const avail = Math.max(0, Number(o.available_quota) || 0);
      const typeEl = document.getElementById('ap-type');
      const isAsmType = !!(typeEl && typeEl.value === 'ASSESSMENT');
      const asmLabel = { pending: 'Asesmen belum dijadwalkan', scheduled: 'Asesmen terjadwal', completed: 'Asesmen selesai' }[o.assessment_status] || '';
      const quotaBadge = isAsmType
        ? ` [${asmLabel}${o.registration_paid ? '' : ' • Pendaftaran belum lunas'}]`
        : (o.exhausted ? ` [Paket Habis — Sisa ${avail} sesi]` : ` [Sisa ${avail} sesi]`);
      return `<option value="${escapeHtml(o.enrollment_id)}" data-svc="${escapeHtml(svcCode)}" data-primary-th="${escapeHtml(o.primary_therapist_id || '')}" data-exhausted="${o.exhausted ? '1' : '0'}" data-rem="${avail}" data-open-appt="${Number(o.open_therapy_appointments) || 0}" data-reg-paid="${o.registration_paid ? '1' : '0'}" data-origin="${escapeHtml(o.record_origin || 'NEW')}" data-asm="${escapeHtml(o.assessment_status || 'completed')}">` +
        `${base}${escapeHtml(quotaBadge)} [Utama: ${escapeHtml(o.primary_therapist_name || 'Belum Ditentukan')}]</option>`;
    }

    let __enrollPickTimer = null;
    /** Pencarian pasien/layanan: bila daftar awal terpotong (data banyak) pencarian dilakukan di server. */
    function filterEnrollPicker(mode, autoPick) {
      if (!STATE.modalEnrollTruncated) { renderEnrollPickerOptions_(mode, autoPick); return Promise.resolve(); }
      const inp = document.getElementById(mode === 'pkg' ? 'pur-enroll-search' : 'ap-enroll-search');
      const q = inp ? inp.value.trim() : '';
      clearTimeout(__enrollPickTimer);
      return new Promise(resolve => {
        __enrollPickTimer = setTimeout(async () => {
          const r = await callServer('getEnrollmentPickerOptions', { token: STATE.token, q: q, limit: 60 });
          if (r && r.success && r.data) {
            STATE.modalEnrollOptions = Array.isArray(r.data.options) ? r.data.options : [];
            STATE.modalEnrollMatched = Number(r.data.total) || STATE.modalEnrollOptions.length;
          }
          renderEnrollPickerOptions_(mode, autoPick);
          resolve();
        }, q ? 160 : 0);
      });
    }

    function renderEnrollPickerOptions_(mode, autoPick) {
      const sel = document.getElementById(mode === 'pkg' ? 'pur-enroll' : 'ap-enroll');
      const inp = document.getElementById(mode === 'pkg' ? 'pur-enroll-search' : 'ap-enroll-search');
      const hint = document.getElementById(mode === 'pkg' ? 'pur-enroll-hint' : 'ap-enroll-hint');
      if (!sel || !inp) return;
      const q = inp.value.trim().toLowerCase();
      const all = Array.isArray(STATE.modalEnrollOptions) ? STATE.modalEnrollOptions : [];
      const matched = q ? all.filter(o => (String(o.patient_name || '') + ' ' + String(o.rm_number || '') + ' ' + String(o.service_code || '')).toLowerCase().includes(q)) : all;
      const MAX_SHOWN = 100;
      const shown = matched.slice(0, MAX_SHOWN);
      const prev = sel.value;
      sel.innerHTML = '<option value="">-- Pilih Pasien & Layanan --</option>' + shown.map(o => buildEnrollOptionHtml_(o, mode)).join('');
      if (prev && shown.some(o => o.enrollment_id === prev)) sel.value = prev;
      const totalHits = STATE.modalEnrollTruncated ? Math.max(Number(STATE.modalEnrollMatched) || 0, matched.length) : matched.length;
      if (hint) hint.textContent = totalHits > shown.length
        ? `Menampilkan ${shown.length} dari ${totalHits} hasil. Ketik lebih spesifik untuk mempersempit.`
        : `${totalHits} pasien/layanan ditemukan.`;
      // V77.6: tidak lagi memilih otomatis (pasien salah pilih berbahaya di konteks klinis); hanya bila dipanggil dari preset.
      if (autoPick && !sel.value && shown.length === 1) {
        sel.value = shown[0].enrollment_id;
      }
      if (mode === 'pkg') {
        if (typeof syncPackageOptionsByService === 'function') syncPackageOptionsByService();
      } else if (sel.value !== prev) {
        syncAppointmentOptionsByService();
      }
    }

    function enrollPickerHtml_(mode) {
      const idSel = mode === 'pkg' ? 'pur-enroll' : 'ap-enroll';
      const onch = mode === 'pkg' ? 'syncPackageOptionsByService()' : 'syncAppointmentOptionsByService()';
      // V77.6: SATU kolom pencarian langsung (js/combobox.js). <select> asli disembunyikan tetapi tetap menjadi sumber nilai.
      return `
        <div class="rtc-cb" data-cb="external" data-mode="${mode}">
          <div class="rtc-cb-field">
            <input type="text" id="${idSel}-search" class="rtc-cb-input" oninput="filterEnrollPicker('${mode}')" placeholder="Ketik nama pasien / No. RM untuk mencari..." />
          </div>
          <select id="${idSel}" onchange="${onch}">
            <option value="">-- Pilih Pasien & Layanan --</option>
          </select>
        </div>
        <p id="${idSel}-hint" class="text-[11px] text-slate-500 mt-1"></p>`;
    }

    async function openNewAppointmentModal(preset) {
      preset = (preset && typeof preset === 'object') ? preset : {};
      if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
      const [optRes, empRes, catRes] = await Promise.all([
        callServer('getEnrollmentPickerOptions', { token: STATE.token, limit: 60 }),
        callServer('getUsersAndEmployees', { token: STATE.token, page: 1, limit: 100 }),
        callServer('getMasterCatalogs', { token: STATE.token })
      ]);
      if (!optRes || !optRes.success || !optRes.data) {
        showToast((optRes && optRes.message) || 'Gagal memuat daftar pasien & layanan.', 'error');
        return;
      }
      if (catRes && catRes.success && catRes.data) {
        STATE.catalogs = catRes.data;
      }
      const therapists = ((empRes && empRes.success && empRes.data && empRes.data.rows) || [])
        .filter(e => Array.isArray(e.roles) && e.roles.includes('terapis') && e.is_employee_active !== false);
      STATE.modalTherapists = therapists;
      STATE.modalEnrollOptions = Array.isArray(optRes.data.options) ? optRes.data.options : [];
      STATE.modalEnrollTruncated = !!optRes.data.truncated;
      STATE.modalEnrollMatched = Number(optRes.data.total) || STATE.modalEnrollOptions.length;

      const canonicalRoomsCatalog = [
        { id: 'STD-ROOM-TW', name: 'Ruang Terapi Wicara', service_type: 'TW', service_name: 'Terapi Wicara' },
        { id: 'STD-ROOM-SI', name: 'Ruang Sensori Integrasi', service_type: 'SI', service_name: 'Sensori Integrasi' },
        { id: 'STD-ROOM-OT', name: 'Ruang Okupasi Terapi', service_type: 'OT', service_name: 'Okupasi Terapi' }
      ];
      const serverRooms = Array.isArray(STATE.catalogs.rooms) ? STATE.catalogs.rooms : [];
      const allRooms = resolveServiceRoomsList_(canonicalRoomsCatalog, serverRooms, '');
      STATE.modalRooms = allRooms;

      const roomOptions = allRooms.map(r => {
        return `<option value="${escapeHtml(r.id)}" data-svc="${escapeHtml(r.service_type || '')}">${escapeHtml(r.name)}</option>`;
      }).join('');

      const thOptions = therapists.map(t => {
        const profesi = resolveTherapistProfessionLabel(t);
        return `<option value="${t.employee_id}">${escapeHtml(t.full_name)} — Layanan : ${escapeHtml(profesi)}</option>`;
      }).join('');

      openModal('Buat Jadwal Baru', `
        <div id="ap-quota-alert" class="hidden p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 mb-3"></div>
        <form onsubmit="handleCreateAppointmentSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Jenis Jadwal *</label>
            <select id="ap-type" onchange="renderEnrollPickerOptions_('appt'); syncAppointmentOptionsByService()" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="ASSESSMENT" ${preset.type === 'ASSESSMENT' ? 'selected' : ''}>Asesmen Awal (berbayar, tanpa potong paket)</option>
              <option value="THERAPY" ${preset.type === 'ASSESSMENT' ? '' : 'selected'}>Sesi Terapi (memakai paket)</option>
            </select>
            <p class="text-[11px] text-slate-500 mt-1">Urutan: Pendaftaran lunas → Asesmen Awal selesai → Beli paket → Sesi Terapi.</p>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Pasien & Layanan (Enrollment) *</label>
            ${enrollPickerHtml_('appt')}
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Terapis Terjadwal (Utama atau Pengganti) *</label>
            <select id="ap-therapist" required data-live-search="Ketik nama terapis untuk mencari..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="">-- Pilih Terapis --</option>
              ${thOptions}
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Ruangan Terapi (Sesuai Layanan) *</label>
            <select id="ap-room" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="">-- Pilih Ruangan Terapi (TW / SI / OT) --</option>
              ${roomOptions}
            </select>
          </div>
          <div class="grid grid-cols-1 min-[420px]:grid-cols-3 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Tanggal *</label>
              <input type="date" id="ap-date" required value="${wibTodayYmd_()}" class="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Mulai *</label>
              <input type="time" id="ap-start" required value="09:00" class="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Selesai *</label>
              <input type="time" id="ap-end" required value="09:45" class="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
          </div>
          <button type="submit" id="btn-save-appt" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Jadwal</button>
        </form>
      `);
      filterEnrollPicker('appt');
      if (preset.enrollmentId) {
        const selPre = document.getElementById('ap-enroll');
        if (selPre && !Array.from(selPre.options).some(o => o.value === preset.enrollmentId)) {
          const inpPre = document.getElementById('ap-enroll-search');
          if (inpPre) { inpPre.value = preset.patientName || ''; await filterEnrollPicker('appt'); }
        }
        if (selPre) { selPre.value = preset.enrollmentId; if (window.RTC_CB) RTC_CB.sync(selPre); syncAppointmentOptionsByService(); }
      } else if (preset.patientName) {
        const inpName = document.getElementById('ap-enroll-search');
        if (inpName) { inpName.value = preset.patientName; await filterEnrollPicker('appt', true); if (window.RTC_CB) RTC_CB.sync('ap-enroll'); }
      }
    }

    /** Gerbang alur di sisi UI (server tetap memvalidasi ulang). */
    function getApptGateInfo_(opt, type) {
      if (!opt || !opt.value) return { blocked: false, msg: '' };
      const reg = opt.getAttribute('data-reg-paid') === '1';
      const asm = String(opt.getAttribute('data-asm') || 'completed');
      const exhausted = opt.getAttribute('data-exhausted') === '1';
      if (!reg) return { blocked: true, msg: 'Biaya pendaftaran pasien belum dibayar. Catat pembayaran di menu <strong>Paket Terapi</strong> (atau tombol Bayar Pendaftaran di Data Pasien) terlebih dahulu.' };
      if (type === 'ASSESSMENT') {
        if (opt.getAttribute('data-origin') === 'LEGACY') return { blocked: true, msg: 'Pasien Lama (pindahan hard copy): Asesmen Awal digital tidak diperlukan. Pilih jenis <strong>Sesi Terapi</strong>.' };
        if (asm === 'completed') return { blocked: true, msg: 'Asesmen awal layanan ini sudah selesai. Pilih jenis <strong>Sesi Terapi</strong>.' };
        if (asm === 'scheduled') return { blocked: true, msg: 'Sudah ada jadwal Asesmen Awal aktif untuk layanan ini. Selesaikan / batalkan jadwal tersebut dahulu.' };
        return { blocked: false, msg: '' };
      }
      if (asm !== 'completed') return { blocked: true, msg: 'Asesmen awal layanan ini belum selesai. Jadwalkan & selesaikan <strong>Asesmen Awal</strong> terlebih dahulu sebelum sesi terapi.' };
      if (exhausted) return { blocked: true, msg: 'Paket terapi untuk enrollment ini sudah habis atau belum dibeli. Beli / perbarui paket di menu <strong>Paket Terapi</strong>.' };
      if (Number(opt.getAttribute('data-open-appt') || 0) > 0) return { blocked: true, msg: 'Layanan ini masih memiliki jadwal sesi terapi yang belum terlaksana. Selesaikan atau batalkan jadwal tersebut dahulu; jadwal baru untuk layanan ini dapat dibuat setelah sesi sebelumnya terpakai. Layanan lain pasien yang sama tetap dapat dijadwalkan (jam berbeda).' };
      return { blocked: false, msg: '' };
    }

    function applyApptGateUi_(opt) {
      const typeEl = document.getElementById('ap-type');
      const type = typeEl ? typeEl.value : 'THERAPY';
      const info = getApptGateInfo_(opt, type);
      const alertBox = document.getElementById('ap-quota-alert');
      const saveBtn = document.getElementById('btn-save-appt');
      if (alertBox) {
        alertBox.innerHTML = info.msg;
        alertBox.classList.toggle('hidden', !info.blocked);
      }
      if (saveBtn) {
        saveBtn.disabled = info.blocked;
        saveBtn.classList.toggle('opacity-50', info.blocked);
        saveBtn.classList.toggle('cursor-not-allowed', info.blocked);
        saveBtn.textContent = type === 'ASSESSMENT' ? 'Simpan Jadwal Asesmen' : 'Simpan Jadwal';
      }
    }

    async function handleCreateAppointmentSubmit(e) {
      e.preventDefault();
      const enrollSel = document.getElementById('ap-enroll');
      const selectedOpt = enrollSel && enrollSel.selectedOptions ? enrollSel.selectedOptions[0] : null;
      const gateInfo = getApptGateInfo_(selectedOpt, (document.getElementById('ap-type') || {}).value || 'THERAPY');
      if (gateInfo.blocked) {
        applyApptGateUi_(selectedOpt);
        showToast(gateInfo.msg.replace(/<[^>]+>/g, ''), 'error');
        return;
      }
      const btn = document.getElementById('btn-save-appt');
      btn.disabled = true;
      const res = await callServer('createAppointment', {
        token: STATE.token,
        appointment_type: (document.getElementById('ap-type') || {}).value || 'THERAPY',
        enrollment_id: document.getElementById('ap-enroll').value,
        scheduled_therapist_id: document.getElementById('ap-therapist').value,
        room_id: document.getElementById('ap-room').value,
        appointment_date: document.getElementById('ap-date').value,
        start_time: document.getElementById('ap-start').value,
        end_time: document.getElementById('ap-end').value
      });
      if (res && res.success) {
        closeModal();
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Benturan jadwal terdeteksi.', 'error');
        btn.disabled = false;
      }
    }

    /* ===== V96: portal Terapis - Selesai (Hadir) langsung mengisi rekam klinis ===== */
    function findAppt96_(id) {
      return (STATE.apptById && STATE.apptById[id]) || (STATE.latestAppts || []).find(x => String(x.id) === String(id)) || null;
    }
    function draftKey96_(c) { return 'rtcDraft96:' + ((STATE.user && (STATE.user.id || STATE.user.userId || STATE.user.email)) || '') + ':' + c.appointmentId + ':' + c.step; }
    function bindDraft96_(c) {
      const body = document.getElementById('modal-body');
      if (!body) return;
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(draftKey96_(c)) || 'null'); } catch (e) { /* abaikan */ }
      if (saved) Object.keys(saved).forEach(id => { const el = document.getElementById(id); if (el && saved[id]) el.value = saved[id]; });
      if (body.__draft96) return;
      body.__draft96 = true;
      body.addEventListener('input', () => {
        const cur = STATE.pendingDone;
        if (!cur) return;
        const vals = {};
        body.querySelectorAll('textarea[id^="cn-"], textarea[id*="assess-1"], input[id*="assess-1"]:not([type="checkbox"])').forEach(el => { vals[el.id] = el.value; });
        if (!Object.keys(vals).length) return;
        try { localStorage.setItem(draftKey96_(cur), JSON.stringify(vals)); } catch (e) { /* abaikan */ }
      });
    }
    function clearDraft96_(c) { try { localStorage.removeItem(draftKey96_(c)); } catch (e) { /* abaikan */ } }
    function banner96_(text) {
      const body = document.getElementById('modal-body');
      if (body) body.insertAdjacentHTML('afterbegin', `<div class="mb-3 text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2">${escapeHtml(text)}</div>`);
    }
    function openSessionStep96_(c) {
      c.step = 'session';
      openSessionNoteForm('', c.enrollmentId, c.patientName, c.serviceCode);
      banner96_('Jadwal baru berstatus selesai setelah catatan ini disimpan.');
      bindDraft96_(c);
    }
    async function startCompletion96_(a) {
      const c = { appointmentId: a.id, enrollmentId: a.enrollment_id, patientName: a.patient_name || '', serviceCode: a.service_code || '', isAssessment: !!a.is_assessment, step: '' };
      const title = `Rekam Klinis ${c.serviceCode} — ${c.patientName}`;
      openModal(title, '<div class="py-6 text-center text-xs text-slate-400">Memuat rekam klinis...</div>', { size: 'xl' });
      STATE.pendingDone = c;
      let res = null;
      try { res = await callServer('getClinicalRecordsByEnrollment', { token: STATE.token, enrollment_id: c.enrollmentId }); }
      catch (err) { res = { success: false, message: err && err.message }; }
      if (STATE.pendingDone !== c) return;   // pop up ditutup saat memuat
      if (!res || !res.success || !res.data) { closeModal(); showToast((res && res.message) || 'Gagal memuat rekam klinis.', 'error'); return; }
      const d = res.data;
      const asm = (d.assessments && d.assessments[0]) || null;
      const isFinal = !!asm && String(asm.status || '').toLowerCase() === 'final';
      const flow = !!(d.flowGate && d.flowGate.is_v64_flow);
      STATE.legacyRec = STATE.legacyRec || {};
      STATE.legacyRec[c.enrollmentId] = d.legacyRecord || null;
      if (c.isAssessment && isFinal) {
        closeModal();
        if (await confirmDialog('Form Asesmen sudah tersimpan final. Tandai tindakan asesmen ini SELESAI?', { confirmText: 'Tandai Selesai', danger: false })) await completeOnly96_(c);
        return;
      }
      if (c.isAssessment || (flow && !asm)) {
        c.step = 'assessment';
        await openClinicalDrawerModal(c.enrollmentId, c.patientName, c.serviceCode, 'assess', res);
        if (STATE.pendingDone !== c) return;
        banner96_(c.isAssessment ? 'Jadwal baru berstatus selesai setelah Form Asesmen disimpan sebagai FINAL. Draf tidak mengubah status.'
          : 'Pasien baru: isi Form Asesmen dulu, lalu lanjut ke Catatan Sesi.');
        bindDraft96_(c);
        return;
      }
      openSessionStep96_(c);
    }
    async function completeOnly96_(c) {
      const res = await callServer('updateAppointmentStatusAndAttendance', { token: STATE.token, appointment_id: c.appointmentId, status: 'completed', reason: 'Tindakan asesmen awal terlaksana' });
      showToast((res && res.message) || 'Status diperbarui.', res && res.success ? 'success' : 'error');
      if (STATE.cache && STATE.cache.clear) STATE.cache.clear();
      renderActiveTabContent();
      return !!(res && res.success);
    }
    // Dipakai form asesmen (TW / SI-OT / SOAP) setelah berhasil disimpan
    async function afterAssessmentSaved96_(enrollmentId, finalized) {
      const c = STATE.pendingDone;
      if (!c || c.step !== 'assessment' || String(c.enrollmentId) !== String(enrollmentId)) return false;
      clearDraft96_(c);
      if (!c.isAssessment) { openSessionStep96_(c); return true; }
      if (!finalized) { showToast('Draf tersimpan. Status jadwal tetap terjadwal sampai asesmen disimpan final.', 'warning'); closeModal(); renderActiveTabContent(); return true; }
      closeModal();
      await completeOnly96_(c);
      return true;
    }
    /* V97: tombol simpan langsung berganti "Menyimpan..." dan tidak bisa diketuk ganda. Null = sedang menyimpan. */
    function busy97_(form, selector) {
      const btn = form.querySelector(selector || 'button[type="submit"]:not([data-draft])');
      if (!btn) return function () {};
      if (btn.disabled) return null;
      const label = btn.innerHTML;
      btn.disabled = true; btn.textContent = 'Menyimpan...';
      return function () { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = label; } };
    }
    async function submitSessionStep96_(c, report) {
      const btn = document.querySelector('#modal-body button[type="submit"]');
      if (btn) { if (btn.disabled) return; btn.disabled = true; btn.textContent = 'Menyimpan...'; }
      let res = null;
      try { res = await callServer('completeAppointmentWithReport', { token: STATE.token, appointment_id: c.appointmentId, report: report }); }
      catch (err) { res = { success: false, message: err && err.message }; }
      if (!res || !res.success) {
        if (btn) { btn.disabled = false; btn.innerHTML = 'Simpan &amp; Ajukan Supervisi'; }
        showToast((res && res.message) || 'Gagal menyimpan.', 'error');
        return;
      }
      const saved = !res.data || res.data.note_saved !== false;
      if (saved) clearDraft96_(c);
      if (STATE.cache && STATE.cache.clear) STATE.cache.clear();
      closeModal();
      showToast(res.message, saved ? 'success' : 'warning');
      if (res.data && res.data.package_warning) showToast(res.data.package_warning, 'warning');
      renderActiveTabContent();
      if (saved && await confirmDialog('Isi Evaluasi Berkala sekarang? (opsional)', { confirmText: 'Isi Evaluasi', cancelText: 'Nanti', danger: false })) {
        await openClinicalDrawerModal(c.enrollmentId, c.patientName, c.serviceCode, 'evals');
        openPeriodicEvaluationModal();
      }
    }

    async function markAppointmentCompleted(appointmentId, isAssessment) {
      const appt96 = findAppt96_(appointmentId);
      if (STATE.user && STATE.user.activeRole === 'terapis' && appt96 && appt96.enrollment_id) return startCompletion96_(appt96);
      const msg = isAssessment
        ? 'Tandai tindakan ASESMEN AWAL ini SELESAI? Sistem mencatat sesi asesmen, menghitung fee Terapis sesuai layanan (sama dengan fee sesi terapi layanan tersebut), dan membuka pembelian paket terapi. Sesi paket TIDAK dipotong.'
        : 'Tandai sesi ini SELESAI? Sistem akan mencatat Treatment Session, memotong 1 sesi paket aktif, dan menghitung fee Terapis aktual.';
      if (!(await confirmDialog(msg))) return;
      const res = await callServer('updateAppointmentStatusAndAttendance', {
        token: STATE.token,
        appointment_id: appointmentId,
        status: 'completed',
        reason: isAssessment ? 'Tindakan asesmen awal terlaksana' : 'Sesi terapi terlaksana sesuai jadwal'
      });
      showToast((res && res.message) || 'Status diperbarui.', res && res.success ? 'success' : 'error');
      if (res && res.success && res.data && res.data.package_warning) showToast(res.data.package_warning, 'warning');   // V86
      renderActiveTabContent();
    }

    function openNoShowOrCancelModal(appointmentId, patientName) {
      const isOwner = STATE.user.activeRole === 'owner';
      openModal(`No-Show / Pembatalan — ${patientName}`, `
        <form onsubmit="handleNoShowCancelSubmit(event, '${appointmentId}')" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Tindakan *</label>
            <select id="ns-status" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">
              <option value="no_show">No-Show (Pasien Tidak Hadir)</option>
              <option value="cancelled">Cancelled (Dibatalkan)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Alasan / Keterangan *</label>
            <input type="text" id="ns-reason" required placeholder="Contoh: Pasien sakit mendadak tanpa konfirmasi H-1" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          ${isOwner ? `
            <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
              <div class="text-xs font-bold text-amber-900">Keputusan Kebijakan Owner (Khusus No-Show)</div>
              <label class="flex items-center gap-2 text-xs text-amber-900">
                <input type="checkbox" id="ns-deduct" checked /> Potong 1 sesi dari paket pasien
              </label>
              <label class="flex items-center gap-2 text-xs text-amber-900">
                <input type="checkbox" id="ns-fee" checked /> Berikan fee no-show ke Terapis terjadwal
              </label>
            </div>
          ` : `
            <p class="text-[11px] text-slate-500">Catatan: Keputusan pemotongan sesi paket dan fee no-show berada pada kewenangan Owner.</p>
          `}
          <button type="submit" class="w-full py-2.5 bg-rose-600 text-white text-xs font-semibold rounded-xl">Simpan Perubahan Status</button>
        </form>
      `);
    }

    async function handleNoShowCancelSubmit(e, appointmentId) {
      e.preventDefault();
      const deductEl = document.getElementById('ns-deduct');
      const feeEl = document.getElementById('ns-fee');
      const res = await callServer('updateAppointmentStatusAndAttendance', {
        token: STATE.token,
        appointment_id: appointmentId,
        status: document.getElementById('ns-status').value,
        reason: document.getElementById('ns-reason').value,
        deduct_session: deductEl ? deductEl.checked : false,
        grant_therapist_fee: feeEl ? feeEl.checked : false
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        if (res.data && res.data.package_warning) showToast(res.data.package_warning, 'warning');   // V86
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal memproses.', 'error');
      }
    }

    /**
     * ========================================================================
     * VIEW 4: SUPERVISI & PERSETUJUAN PUBLIKASI LAPORAN (FR-043 - FR-047)
     * ========================================================================
     */
    /**
     * ========================================================================
     * V72 — SUPERVISI / STATUS PENGAJUAN: daftar ringkas per pasien -> klik -> daftar laporan pasien -> klik -> pop-up detail
     * ========================================================================
     */
    function pubSvcBadge_(pub) {
      return (pub.service_code ? `<span class="px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200 text-[10px] font-bold">${escapeHtml(pub.service_code)}</span>` : '')
        + (pub.is_assessment_conclusion ? ' <span class="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">Hasil Asesmen</span>' : '');
    }
    function fmtSubmittedAt_(iso) {
      const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(iso || ''));
      if (!m) return String(iso || '-').slice(0, 16).replace('T', ' ') || '-';
      return fmtWibLong_(iso);
    }

    function selectPubPatient(id, name, rm) {
      STATE.pubPatient = { id: String(id), name: String(name || ''), rm: String(rm || '') };
      STATE.pagination.publications.page = 1;
      window.scrollTo({ top: 0 });
      renderActiveTabContent();
    }
    function clearPubPatient() { STATE.pubPatient = null; window.scrollTo({ top: 0 }); renderActiveTabContent(); }
    function changePubSummaryPage(p) { STATE.pagination.pubSummary.page = Math.max(1, parseInt(p, 10) || 1); window.scrollTo({ top: 0 }); renderActiveTabContent(); }
    function changePubPage(p) { STATE.pagination.publications.page = Math.max(1, parseInt(p, 10) || 1); renderActiveTabContent(); }

    function pubSummaryRowHtml_(r, isOwner) {
      const chips = [];
      if (r.submitted > 0) chips.push(`<span class="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">${r.submitted} menunggu</span>`);
      if (!isOwner && r.revision > 0) chips.push(`<span class="px-1.5 py-0.5 rounded-md bg-orange-50 text-orange-800 border border-orange-200 text-[10px] font-bold">${r.revision} revisi</span>`);
      (r.services || []).forEach(c => chips.push(`<span class="inline-flex items-center px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-800 text-[10px] font-bold">${escapeHtml(c)}</span>`));
      const sub = isOwner
        ? `Diajukan terakhir ${escapeHtml(fmtSubmittedAt_(r.latest_submitted_at))}`
        : `${r.total} pengajuan${r.published > 0 ? ' • ' + r.published + ' tayang' : ''}`;
      return `
        <button type="button" onclick="selectPubPatient(${jsq(r.patient_id)}, ${jsq(r.patient_name)}, ${jsq(r.rm_number)})" class="rtc-prow" aria-label="Buka laporan ${escapeHtml(r.patient_name)}">
          <span class="rtc-avatar" aria-hidden="true">${escapeHtml(initials_(r.patient_name))}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${escapeHtml(r.patient_name)}</span>
            <span class="flex flex-wrap items-center gap-x-2.5 text-[11px] text-slate-500"><span class="font-mono">${escapeHtml(r.rm_number)}</span><span>${sub}</span></span>
            ${chips.length ? `<span class="flex flex-wrap items-center gap-1 mt-1">${chips.join('')}</span>` : ''}
          </span>
          <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
        </button>`;
    }

    function pubItemRowHtml_(pub, idx, isOwner) {
      const fn = isOwner ? 'openSupervisionDetailModal' : 'openTherapistReportStatusModal';
      return `
        <button type="button" onclick="${fn}(${idx})" class="rtc-prow" aria-label="Lihat laporan">
          <span class="min-w-0 flex-1">
            <span class="flex flex-wrap items-center gap-1.5">${pubSvcBadge_(pub)} ${getStatusBadge(pub.status)}</span>
            <span class="block text-[11px] text-slate-500 mt-1">Diajukan: <strong class="text-slate-700">${escapeHtml(fmtSubmittedAt_(pub.submitted_at))}</strong></span>
          </span>
          <span class="shrink-0 text-[11px] font-semibold text-sky-700">${isOwner && String(pub.status || '').toLowerCase() === 'submitted' ? 'Periksa' : 'Lihat'}</span>
          <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
        </button>`;
    }

    async function renderSupervisionView(container) {
      const isOwner = STATE.user.activeRole === 'owner';
      const __seq = bumpSeq('supervision');
      const sel = STATE.pubPatient;
      const title = isOwner ? 'Supervisi & Persetujuan Publikasi Laporan' : 'Status Pengajuan Laporan Wali';
      const errCard = res => `<div class="saas-card p-6 text-center space-y-3"><p class="text-sm font-semibold text-rose-700">Gagal memuat data</p><p class="text-xs text-slate-500">${escapeHtml((res && res.message) || 'Periksa koneksi internet Anda.')}</p><button onclick="renderActiveTabContent()" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold">Coba Lagi</button></div>`;
      const alive = () => !staleSeq('supervision', __seq) && STATE.activeTab === 'supervision';

      // ===== Mode laporan satu pasien =====
      if (sel) {
        const hs = STATE.pagination.publications;
        await readSWR('getPendingPublications', { token: STATE.token, page: hs.page, limit: hs.limit, patient_id: sel.id }, function (res) {
          if (!alive()) return;
          if (!(res && res.success)) { container.innerHTML = errCard(res); return; }
          const rows = (res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
          const pag = (res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
          if (rows.length === 0 && (pag.total || 0) > 0 && hs.page > 1) {
            STATE.pagination.publications.page = 1; renderSupervisionView(container); return;
          }
          if (rows.length === 0 && (pag.total || 0) === 0) {
            // Semua laporan pasien ini sudah diproses -> kembali ke daftar
            STATE.pubPatient = null; STATE.supervisionQueueRows = [];
            renderSupervisionView(container);
            return;
          }
          STATE.supervisionQueueRows = rows;
          container.innerHTML = `
            <div class="flex items-center justify-between gap-2 mb-2">
              <button type="button" onclick="clearPubPatient()" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 rtc-back"><i data-lucide="arrow-left" class="w-4 h-4"></i><span>Semua pasien</span></button>
            </div>
            <div class="saas-card p-3 mb-3">
              <div class="text-sm font-bold text-slate-900 break-words">${escapeHtml(sel.name)}</div>
              <div class="text-[11px] text-slate-500"><span class="font-mono">${escapeHtml(sel.rm)}</span> • ${pag.total || rows.length} ${isOwner ? 'laporan menunggu verifikasi' : 'pengajuan laporan'}</div>
            </div>
            <div class="saas-card overflow-hidden">${rows.map((pub, idx) => pubItemRowHtml_(pub, idx, isOwner)).join('')}</div>
            ${pag.totalPages > 1 ? renderPager(pag, 'changePubPage', 'laporan') : ''}
          `;
          refreshIcons();
        });
        return;
      }

      // ===== Mode daftar ringkas per pasien =====
      const st = STATE.pagination.pubSummary;
      await readSWR('getPublicationSummaryByPatient', { token: STATE.token, page: st.page, limit: st.limit, search: st.search }, function (res) {
        if (!alive()) return;
        if (!(res && res.success)) { container.innerHTML = errCard(res); return; }
        const rows = (res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
        const pag = (res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
        STATE.supervisionQueueRows = [];
        const restore = snapshotFocus();
        container.innerHTML = `
          <div class="mb-3">
            <h1 class="text-base sm:text-lg font-bold text-slate-900">${title}</h1>
            <p class="hidden sm:block text-[11px] sm:text-xs text-slate-500">${isOwner
              ? 'Ketuk nama pasien untuk melihat laporan yang menunggu verifikasi'
              : 'Ketuk nama pasien untuk melihat status laporan yang Anda ajukan. Laporan tampil di Portal Wali setelah disetujui Supervisor.'}</p>
          </div>
          ${(rows.length > 0 || st.search) ? `<div class="saas-card p-3 mb-3">${searchBoxHtml_('search-pubsum-input', st.search, 'Cari nama pasien / No. RM...')}</div>` : ''}
          <div class="saas-card overflow-hidden">
            ${rows.length === 0
              ? `<div class="p-6 text-center text-xs text-slate-500">${st.search ? 'Tidak ada pasien yang cocok.' : (isOwner ? 'Tidak ada data pasien yang perlu diverifikasi saat ini.' : 'Belum ada pengajuan laporan publikasi.')}</div>`
              : rows.map(r => pubSummaryRowHtml_(r, isOwner)).join('')}
          </div>
          ${pag.totalPages > 1 ? renderPager(pag, 'changePubSummaryPage', 'pasien') : ''}
        `;
        const inp = document.getElementById('search-pubsum-input');
        if (inp) inp.addEventListener('input', debounce(async e => {
          STATE.pagination.pubSummary.search = e.target.value;
          STATE.pagination.pubSummary.page = 1;
          await renderSupervisionView(container);
        }, 170));
        refreshIcons();
        restore();
      });
    }

    function reportDetailBodyHtml_(pub, actVal, respVal, homeVal) {
      if (pub && pub.is_assessment_conclusion) {
        return `<div class="space-y-2">
            <div class="p-3 rounded-xl bg-amber-50/60 border border-amber-200 space-y-1">
              <div class="text-[11px] font-bold text-amber-900">Laporan Hasil Asesmen — Kesimpulan Hasil Assesment (Poin ${Number(pub.conclusion_point) || ''})</div>
              <p class="text-xs text-slate-700 leading-relaxed rtc-preserve-text">${formatMultilineHtml(pub.conclusion || pub.content_preview || '-')}</p>
            </div>
            <p class="text-[11px] text-slate-500">Setelah disetujui, kesimpulan ini tampil di akun Wali pada enrollment layanan yang sama. Versi lama digantikan otomatis.</p>
          </div>`;
      }
      return `<div class="space-y-2">
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1">
              <div class="text-[11px] font-bold text-slate-800">Aktivitas Terapi yang Dilakukan</div>
              <p class="text-xs text-slate-700 leading-relaxed rtc-preserve-text">${formatMultilineHtml(actVal || '-')}</p>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1">
              <div class="text-[11px] font-bold text-slate-800">Respon dan Pencapaian Anak</div>
              <p class="text-xs text-slate-700 leading-relaxed rtc-preserve-text">${formatMultilineHtml(respVal || '-')}</p>
            </div>
            <div class="p-3 rounded-xl bg-sky-50/60 border border-sky-100 space-y-1">
              <div class="text-[11px] font-bold text-sky-900">Rekomendasi Latihan Dirumah (Home Program)</div>
              <p class="text-xs text-slate-700 leading-relaxed rtc-preserve-text">${formatMultilineHtml(homeVal || '-')}</p>
            </div>
          </div>`;
    }

    function openTherapistReportStatusModal(idx) {
      const list = Array.isArray(STATE.supervisionQueueRows) ? STATE.supervisionQueueRows : [];
      const pub = list[idx];
      if (!pub) return;
      const actVal = pub.activity || '';
      const respVal = pub.response || pub.content_preview || '';
      const homeVal = pub.home_tip || '';
      const submittedStr = fmtWibLong_(pub.submitted_at);
      const svcLabel = pub.service_code ? `${pub.service_code}${pub.service_name ? ` — ${pub.service_name}` : ''}` : '-';

      openModal(`Status Pengajuan Laporan — ${pub.patient_name}`, `
        <div class="space-y-3">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <strong class="text-slate-900">${escapeHtml(pub.patient_name)}</strong>
              <span class="text-slate-500 ml-1">(${escapeHtml(pub.rm_number)})</span>
              <div class="text-[11px] text-slate-600 mt-0.5">
                Layanan / Enrollment: <strong>${escapeHtml(svcLabel)}</strong>${pub.enrollment_id ? ` • <span class="font-mono text-[10px]">${escapeHtml(pub.enrollment_id)}</span>` : ''} • Diajukan: <strong>${escapeHtml(submittedStr || '-')}</strong>
              </div>
            </div>
            ${getStatusBadge(pub.status)}
          </div>

          ${reportDetailBodyHtml_(pub, actVal, respVal, homeVal)}

          ${pub.revision_note ? `<div class="p-2.5 rounded-lg bg-orange-50 border border-orange-200 text-xs text-orange-800"><strong>Catatan Revisi Supervisor:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(pub.revision_note)}</div></div>` : ''}
        </div>
      `, { size: 'lg' });
    }

    function openSupervisionDetailModal(idx) {
      const list = Array.isArray(STATE.supervisionQueueRows) ? STATE.supervisionQueueRows : [];
      const pub = list[idx];
      if (!pub) return;
      const actVal = pub.activity || '';
      const respVal = pub.response || pub.content_preview || '';
      const homeVal = pub.home_tip || '';
      const submittedStr = fmtWibLong_(pub.submitted_at);
      const svcLabel = pub.service_code ? `${pub.service_code}${pub.service_name ? ` — ${pub.service_name}` : ''}` : '-';

      openModal(`${pub.is_assessment_conclusion ? 'Verifikasi Laporan Hasil Asesmen' : 'Verifikasi Catatan Sesi'} — ${pub.patient_name}`, `
        <div class="space-y-3">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <strong class="text-slate-900">${escapeHtml(pub.patient_name)}</strong>
              <span class="text-slate-500 ml-1">(${escapeHtml(pub.rm_number)})</span>
              <div class="text-[11px] text-slate-600 mt-0.5">
                Layanan / Enrollment: <strong>${escapeHtml(svcLabel)}</strong> • Diajukan: <strong>${escapeHtml(submittedStr || '-')}</strong>
              </div>
            </div>
            ${getStatusBadge(pub.status)}
          </div>

          ${reportDetailBodyHtml_(pub, actVal, respVal, homeVal)}

          ${pub.revision_note ? `<div class="p-2.5 rounded-lg bg-orange-50 border border-orange-200 text-xs text-orange-800"><strong>Catatan Revisi Sebelumnya:</strong><div class="rtc-preserve-text mt-0.5">${formatMultilineHtml(pub.revision_note)}</div></div>` : ''}

          ${pub.status === 'submitted' ? `
            <div class="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
              <button type="button" onclick="approvePublication('${pub.id}')" class="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl">
                ✓ Setujui & Publikasikan ke Wali
              </button>
              <button type="button" onclick="openRevisionModal('${pub.id}')" class="px-3.5 py-2 border border-orange-300 text-orange-700 hover:bg-orange-50 text-xs font-semibold rounded-xl">
                Kembalikan untuk Revisi
              </button>
            </div>
          ` : ''}
        </div>
      `, { size: 'lg' });
    }

    async function approvePublication(pubId) {
      if (!(await confirmDialog('Setujui laporan ini dan publikasikan ke Portal Orang Tua/Wali?'))) return;
      const res = await callServer('reviewReportPublication', {
        token: STATE.token,
        publication_id: pubId,
        decision: 'approve_publish'
      });
      if (res && res.success) {
        closeModal();
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        showToast(res.message || 'Disetujui & dipublikasikan ke Wali.', 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal memproses.', 'error');
      }
    }

    function openRevisionModal(pubId) {
      openModal('Kembalikan Laporan untuk Revisi', `
        <form onsubmit="handleRevisionSubmit(event, '${pubId}')" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Catatan Perbaikan untuk Terapis *</label>
            <textarea id="rev-note" required rows="3" placeholder="Jelaskan bagian yang perlu diperjelas atau disesuaikan standar komunikasi RTC..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"></textarea>
          </div>
          <button type="submit" class="w-full py-2.5 bg-orange-600 text-white text-xs font-semibold rounded-xl">Kirim Permintaan Revisi</button>
        </form>
      `);
    }

    async function handleRevisionSubmit(e, pubId) {
      e.preventDefault();
      const res = await callServer('reviewReportPublication', {
        token: STATE.token,
        publication_id: pubId,
        decision: 'request_revision',
        revision_note: document.getElementById('rev-note').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal mengirim revisi.', 'error');
      }
    }

    /**
     * ========================================================================
     * VIEW 5: PAKET TERAPI, PEMBAYARAN (CICILAN MAKS 2X >= 4 SESI) & FEE OWNER
     * ========================================================================
     */
    async function renderBillingView(container, mode) {
      const role = STATE.user.activeRole;
      const canTransact = role === 'admin' || role === 'owner';
      // V66: 'packages' = menu Paket Terapi (tagihan & daftar paket pasien); 'fees' = menu Fee & Tarif (khusus Owner)
      const feeMode = mode === 'fees' && role === 'owner';
      const __seq = bumpSeq('billing');
      // Laporan fee Owner dimulai PARALEL (sebelumnya menunggu daftar paket selesai = 2 round-trip berurutan)
      const feePromiseEarly = feeMode
        ? (takePrefetch('fee') || callServer('getOwnerFinancialAndFeeReport', { token: STATE.token }).catch(() => null))
        : null;
      const expensePromiseEarly = feeMode
        ? callServer('getRtcExpenses', { token: STATE.token, year: STATE.expYear || String(new Date().getFullYear()) }).catch(() => null)
        : null;
      const ch = STATE.pagination.charges;
      // V67: Owner/Admin melihat ringkasan per pasien; klik pasien -> riwayat paket pasien tersebut
      const groupMode = canTransact && !feeMode;
      const selPt = groupMode ? STATE.packagePatient : null;
      const pks = STATE.pagination.pkgSummary;
      const needCatalogs = feeMode || !STATE.catalogs || !Array.isArray(STATE.latestAdminPackageCatalog) || STATE.latestAdminPackageCatalog.length === 0;
      const [res, catRes, pkgAdminRes, chargesRes, regFeeRes, asmTariffRes] = await Promise.all([
        feeMode ? Promise.resolve(null) : (groupMode && !selPt
          ? callServer('getPackageSummaryByPatient', { token: STATE.token, page: pks.page, limit: pks.limit, search: pks.search, scope: STATE.pkgScope || 'all' })
          : callServer('getPackagePurchases', {
              token: STATE.token,
              page: STATE.pagination.packages.page,
              limit: groupMode ? 6 : 10,
              search: groupMode ? '' : STATE.pagination.packages.search,
              patient_id: selPt ? selPt.id : ''
            })),
        (canTransact && needCatalogs) ? callServer('getMasterCatalogs', { token: STATE.token, fresh: true }) : Promise.resolve(null),
        (canTransact && needCatalogs) ? callServer('getTherapyPackageCatalogAdmin', { token: STATE.token, year: feeMode ? (STATE.tariffYear || '') : '' }).catch(() => null) : Promise.resolve(null),
        (canTransact && !feeMode && !selPt) ? callServer('getPatientCharges', { token: STATE.token, page: ch.page, limit: ch.limit, search: ch.search, charge_type: ch.type, payment_status: ch.status }).catch(() => null) : Promise.resolve(null),
        feeMode ? callServer('getRegistrationFeeCatalog', { token: STATE.token, year: STATE.tariffYear || '' }).catch(() => null) : Promise.resolve(null),
        feeMode ? callServer('getAssessmentTariffs', { token: STATE.token, year: STATE.tariffYear || '' }).catch(() => null) : Promise.resolve(null)
      ]);
      const chargeRows = (chargesRes && chargesRes.success && chargesRes.data && Array.isArray(chargesRes.data.rows)) ? chargesRes.data.rows : [];
      const chargePag = (chargesRes && chargesRes.data && chargesRes.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
      const chargeSummary = (chargesRes && chargesRes.data && chargesRes.data.summary) || { registration_paid_total: 0, assessment_paid_total: 0, unpaid_total: 0, unpaid_count: 0 };
      STATE.latestCharges = chargeRows;
      STATE.latestRegFees = (regFeeRes && regFeeRes.success && regFeeRes.data && Array.isArray(regFeeRes.data.items)) ? regFeeRes.data.items : [];
      STATE.latestAsmTariffs = (asmTariffRes && asmTariffRes.success && asmTariffRes.data && Array.isArray(asmTariffRes.data.items)) ? asmTariffRes.data.items : [];
      if (feeMode) {
        // V69: tahun tarif & daftar tahun otomatis dari server (tahun berjalan + histori tahun terlewat)
        const yd = [regFeeRes, asmTariffRes, pkgAdminRes].map(r => (r && r.success && r.data) ? r.data : null).find(d => d && d.year) || null;
        if (yd) {
          STATE.tariffYear = String(yd.year);
          if (Array.isArray(yd.years) && yd.years.length) STATE.tariffYears = yd.years.map(String);
        }
      }
      if (catRes && catRes.success && catRes.data) {
        STATE.catalogs = catRes.data;
      }
      const adminPkgCatalog = (pkgAdminRes && pkgAdminRes.success && pkgAdminRes.data && Array.isArray(pkgAdminRes.data.packages))
        ? pkgAdminRes.data.packages
        : getResolvedPackagesCatalog_().map(pk => ({
            ...pk,
            price_per_session: pk.session_count > 0 ? Math.round(pk.price / pk.session_count) : 0,
            active_enrollment_count: 0,
            purchase_usage_count: 0
          }));
      if (pkgAdminRes && pkgAdminRes.success) {
        STATE.latestAdminPackageCatalog = adminPkgCatalog;
        STATE.latestAdminCatalogServices = (pkgAdminRes.data && Array.isArray(pkgAdminRes.data.services)) ? pkgAdminRes.data.services : [];
      } else if (!needCatalogs) {
        /* katalog paket sudah ada di cache klien */
      } else {
        STATE.latestAdminPackageCatalog = adminPkgCatalog;
        STATE.latestAdminCatalogServices = [];
      }
      const rows = (res && res.success && res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
      if (staleSeq('billing', __seq) || STATE.activeTab !== (feeMode ? 'fees' : 'billing')) return;
      const pkgPag = (res && res.data && res.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
      STATE.latestPackagePurchases = (groupMode && !selPt) ? [] : rows;


      const chargesSectionHtml = !canTransact ? '' : `
        ${foldOpen_('charges', 'receipt', 'Tagihan Pendaftaran & Asesmen Awal', Number(chargeSummary.unpaid_count || 0) > 0 ? 'Belum bayar: ' + Number(chargeSummary.unpaid_count || 0) + ' tagihan • ' + formatRupiah(chargeSummary.unpaid_total || 0) : 'Tidak ada tagihan tertunggak', Number(chargeSummary.unpaid_count || 0) > 0 && false)}
        <div class="saas-card p-3">
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <h2 class="text-xs font-bold text-slate-900">Tagihan Pendaftaran & Asesmen Awal</h2>
            <div class="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
              ${Number(chargeSummary.unpaid_count || 0) > 0 ? `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-100">Belum bayar (${Number(chargeSummary.unpaid_count || 0)}): ${formatRupiah(chargeSummary.unpaid_total || 0)}</span>` : ''}
              <span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-100">Terbayar: ${formatRupiah((chargeSummary.registration_paid_total || 0) + (chargeSummary.assessment_paid_total || 0))}</span>
              <select onchange="setChargeFilterCombined(this.value)" class="px-1.5 py-0.5 text-[11px] rounded-md border border-slate-200 bg-white" aria-label="Filter tagihan">
                <option value="" ${(ch.type === '' && ch.status === '') ? 'selected' : ''}>Semua</option>
                <option value="UNPAID" ${ch.status === 'Unpaid' ? 'selected' : ''}>Belum dibayar</option>
                <option value="REGISTRATION" ${ch.type === 'REGISTRATION' ? 'selected' : ''}>Pendaftaran</option>
                <option value="ASSESSMENT" ${ch.type === 'ASSESSMENT' ? 'selected' : ''}>Asesmen</option>
              </select>
            </div>
          </div>
          ${chargeRows.length === 0 ? '<div class="pt-2 text-[11px] text-slate-400">Belum ada tagihan.</div>' : `
          <div class="mt-2 max-h-48 overflow-y-auto divide-y divide-slate-100 border-t border-slate-100">
            ${chargeRows.map(c => `
              <div class="py-1.5 flex items-center justify-between gap-2 text-[11px] ${c.status === 'void' ? 'opacity-50' : ''}">
                <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono font-bold px-1.5 rounded bg-slate-100 text-slate-700">${escapeHtml(c.charge_code)}</span>
                  <span class="px-1.5 rounded font-bold ${c.charge_type === 'REGISTRATION' ? 'bg-indigo-50 text-indigo-700' : 'bg-amber-50 text-amber-800'}">${c.charge_type === 'REGISTRATION' ? 'Daftar' : 'Asesmen ' + escapeHtml(c.service_code)}</span>
                  <span class="font-semibold text-slate-800 truncate max-w-[10rem] sm:max-w-xs">${escapeHtml(c.patient_name)}</span>
                  <span class="text-slate-600">${formatRupiah(c.amount)}</span>
                  ${c.status === 'void' ? getStatusBadge('cancelled') : getStatusBadge(c.payment_status)}
                </div>
                ${c.status !== 'void' && c.payment_status !== 'Paid' ? `
                  <div class="flex items-center gap-1 shrink-0">
                    <button onclick="openChargePaymentModal(${jsq(c.id)}, ${jsq(c.charge_code)}, ${Number(c.amount) || 0}, ${jsq((c.charge_type === 'REGISTRATION' ? 'Biaya Pendaftaran' : 'Asesmen ' + c.service_code) + ' — ' + c.patient_name)})" class="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-md">Bayar</button>
                    ${role === 'owner' ? `<button onclick="handleVoidCharge(${jsq(c.id)}, ${jsq(c.charge_code)})" class="px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold rounded-md">Batal</button>` : ''}
                  </div>` : ''}
              </div>`).join('')}
          </div>
          ${chargePag.totalPages > 1 ? renderPager(chargePag, 'changeChargePage', 'tagihan') : ''}`}
        </div>
        ${foldClose_()}`;

      let ownerFeeHtml = '';
      let ownerRegAsmHtml = '';
      if (feeMode) {
        const feeRes = await feePromiseEarly;
        const recap = (feeRes && feeRes.success && feeRes.data && Array.isArray(feeRes.data.therapistRecap)) ? feeRes.data.therapistRecap : [];
        const monthlyAcc = (feeRes && feeRes.success && feeRes.data && Array.isArray(feeRes.data.monthlyAccumulation)) ? feeRes.data.monthlyAccumulation : [];
        STATE.latestTherapistRecap = recap;
        STATE.latestExcludedFees = (feeRes && feeRes.data && feeRes.data.excludedFees) || null;
        STATE.feeReportData = (feeRes && feeRes.success && feeRes.data) ? feeRes.data : null;
        if (STATE.feeReportData && Array.isArray(STATE.feeReportData.tariffYears) && STATE.feeReportData.tariffYears.length && !(STATE.tariffYears || []).length) STATE.tariffYears = STATE.feeReportData.tariffYears.map(String);
        applyTariffYearRates_();
        STATE.latestMonthlyFeeAccumulation = monthlyAcc;
        STATE.feeOvertimeFreeHours = (feeRes && feeRes.success && feeRes.data && feeRes.data.overtimeFreeHours) || 5;
        const expRes = await expensePromiseEarly;
        STATE.expenses = (expRes && expRes.success && expRes.data) ? expRes.data : null;
        if (STATE.expenses) STATE.expYear = String(STATE.expenses.year);

        const monthlyRowsHtml = monthlyAcc.length === 0
          ? `<div class="py-3 text-center text-[11px] text-slate-400">Belum ada akumulasi fee bulanan.</div>`
          : monthlyAcc.map(m => {
              const svcBreakdownText = Object.keys(m.services_by_code || {}).length > 0
                ? Object.keys(m.services_by_code).map(sc => `${sc}: ${m.services_by_code[sc]}`).join(', ')
                : '-';
              return `
                <div class="py-2 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-xs font-semibold text-slate-900">${escapeHtml(m.month_label)}</div>
                    <div class="text-[11px] text-slate-500">${Number(m.services_count || 0)} layanan (${escapeHtml(svcBreakdownText)}) • ${Number(m.completed_sessions || 0)} selesai${Number(m.assessment_sessions || 0) > 0 ? ' (termasuk ' + Number(m.assessment_sessions) + ' asesmen)' : ''} • ${Number(m.noshow_sessions || 0)} no-show</div>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <span class="text-sm font-bold text-emerald-700">${formatRupiah(m.total_fee)}</span>
                    <button onclick="exportMonthlyFeePdf(${jsq(m.year_month)})" class="px-2.5 py-1 border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-700 text-[11px] font-semibold rounded-lg whitespace-nowrap">PDF</button>
                  </div>
                </div>
              `;
            }).join('');


        const regFeeItems = STATE.latestRegFees || [];
        const asmItems = STATE.latestAsmTariffs || [];
        ownerRegAsmHtml = `
          <div class="saas-card p-3 sm:p-4 mt-3">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div>
                <h2 class="text-sm font-bold text-slate-900">Tarif Pendaftaran & Tarif Asesmen Awal <span class="text-slate-400 font-semibold">• ${escapeHtml(String(STATE.tariffYear || ''))}</span></h2>
                <p class="hidden lg:block text-[11px] text-slate-500">Biaya pendaftaran dikenakan sekali per pasien. Tarif asesmen dikenakan per layanan (TW / SI / OT). Fee terapis saat asesmen = fee layanan yang sama.</p>
              </div>
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div class="space-y-2">
                <div class="flex items-center justify-between">
                  <div class="text-xs font-bold text-slate-800">Biaya Pendaftaran</div>
                  <button onclick="openRegistrationFeeModal('')" class="rtc-touch-btn px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg">+ Tambah Biaya</button>
                </div>
                ${regFeeItems.length === 0 ? '<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800">Belum ada biaya pendaftaran. Pasien baru akan ditagih Rp 0 sampai Owner menambahkan tarif.</div>' : regFeeItems.map(i => `
                  <div class="py-2 border-b border-slate-100 flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="text-xs font-bold text-slate-900">${escapeHtml(i.name)} ${i.is_default ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">Default</span>' : ''}</div>
                      <div class="text-[11px] text-slate-500">${formatRupiah(i.amount)} • dipakai ${Number(i.usage_count || 0)} tagihan tahun ini${i.description ? ' • ' + escapeHtml(i.description) : ''}</div>
                      ${tariffHistoryLine_(i.history)}
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <button onclick="openRegistrationFeeModal(${jsq(i.id)})" class="px-2.5 py-1 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold rounded-lg">Edit</button>
                      ${tariffIsPast_() ? '' : `<button onclick="handleDeleteRegistrationFee(${jsq(i.id)}, ${jsq(i.name)})" class="px-2.5 py-1 border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold rounded-lg">Hapus</button>`}
                    </div>
                  </div>`).join('')}
              </div>
              <div class="space-y-2">
                <div class="text-xs font-bold text-slate-800">Tarif Asesmen Awal per Layanan</div>
                ${asmItems.map(t => `
                  <div class="py-2 border-b border-slate-100 flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="text-xs font-bold text-slate-900"><span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[11px] mr-1">${escapeHtml(t.service_code)}</span>${escapeHtml(t.service_name)}</div>
                      <div class="text-[11px] ${t.is_configured ? 'text-slate-600' : 'text-amber-700'}">${t.is_configured ? formatRupiah(t.price) + ' • ' + escapeHtml(t.name) : 'Belum diatur (asesmen ditagih Rp 0)'}</div>
                      ${tariffHistoryLine_(t.history)}
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <button onclick="openAssessmentTariffModal(${jsq(t.service_code)})" class="px-2.5 py-1 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold rounded-lg">${t.is_configured ? 'Edit' : 'Atur'}</button>
                      ${(t.is_configured && !tariffIsPast_()) ? `<button onclick="handleDeleteAssessmentTariff(${jsq(t.service_code)})" class="px-2.5 py-1 border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold rounded-lg">Hapus</button>` : ''}
                    </div>
                  </div>`).join('')}
              </div>
            </div>
          </div>
        `;

        const svcFilterVal = STATE.pkgCatalogSvcFilter || 'ALL';
        const filteredCatalogItems = svcFilterVal === 'ALL'
          ? adminPkgCatalog
          : adminPkgCatalog.filter(item => normalizeServiceCode(item.service_code) === svcFilterVal);

        const catalogRowsHtml = filteredCatalogItems.length === 0
          ? `<div class="py-4 text-center text-[11px] text-slate-400">Belum ada pilihan paket untuk filter ini. Klik <strong>Tambah</strong> untuk membuat paket baru.</div>`
          : filteredCatalogItems.map(item => {
              const sCode = normalizeServiceCode(item.service_code);
              const badgeCls = sCode === 'TW'
                ? 'bg-sky-50 text-sky-700 border-sky-200'
                : (sCode === 'SI' ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200');
              const perSess = item.session_count > 0 ? Math.round(Number(item.price || 0) / Number(item.session_count || 1)) : 0;
              return `
                <div class="py-2 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class="px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${badgeCls}">${escapeHtml(sCode)}</span>
                      <span class="text-xs font-semibold text-slate-900">${escapeHtml(item.name)}</span>
                    </div>
                    <div class="text-[11px] text-slate-500 mt-0.5"><strong class="text-slate-800">${formatRupiah(item.price)}</strong> • ${Number(item.session_count || 0)} sesi • ${formatRupiah(perSess)}/sesi • ${Number(item.purchase_usage_count || 0)} transaksi tahun ini${item.is_active === false ? ' • <span class="text-amber-700 font-semibold">dihapus</span>' : ''}</div>
                    ${tariffHistoryLine_((item.history || []).map(h => ({ year: h.year, amount: h.price })))}
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <button type="button" onclick="openEditCatalogPackageModal(${jsq(item.id)})" class="px-2.5 py-1 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold rounded-lg">Edit</button>
                    ${(tariffIsPast_() || item.is_active === false) ? '' : `<button type="button" onclick="handleDeleteCatalogPackage(${jsq(item.id)}, ${jsq(item.name)})" class="px-2.5 py-1 border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold rounded-lg">Hapus</button>`}
                  </div>
                </div>
              `;
            }).join('');

        ownerFeeHtml = `
          ${tariffYearBarHtml_()}
          ${foldOpen_('fee-tarif', 'receipt', 'Tarif Pendaftaran & Asesmen Awal', regFeeItems.length + ' biaya pendaftaran • ' + asmItems.length + ' tarif asesmen')}
          ${ownerRegAsmHtml}
          ${foldClose_()}
          ${foldOpen_('fee-paket', 'banknote', 'Pilihan Paket Terapi & Tarif Layanan', adminPkgCatalog.length + ' pilihan paket')}
          <div class="saas-card p-3 sm:p-4 mt-3">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
              <div>
                <h2 class="text-sm font-bold text-slate-900">Kelola Pilihan Paket Terapi & Tarif Layanan <span class="text-slate-400 font-semibold">• ${escapeHtml(String(STATE.tariffYear || ''))}</span></h2>
                <p class="hidden lg:block text-[11px] text-slate-500">Tambah, hapus, atau ubah jumlah sesi dan harga paket terapi per layanan enrollment (TW / SI / OT). Perubahan otomatis berlaku pada pemilihan paket pasien.</p>
              </div>
              <div class="flex flex-wrap items-center gap-2 shrink-0">
                <select onchange="STATE.pkgCatalogSvcFilter=this.value; renderActiveTabContent();" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-700">
                  <option value="ALL" ${svcFilterVal === 'ALL' ? 'selected' : ''}>Semua layanan</option>
                  <option value="TW" ${svcFilterVal === 'TW' ? 'selected' : ''}>Terapi Wicara (TW)</option>
                  <option value="SI" ${svcFilterVal === 'SI' ? 'selected' : ''}>Sensori Integrasi (SI)</option>
                  <option value="OT" ${svcFilterVal === 'OT' ? 'selected' : ''}>Okupasi Terapi (OT)</option>
                </select>
                <button type="button" onclick="openCreateCatalogPackageModal()" class="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg">
                  <i data-lucide="plus" class="w-3.5 h-3.5"></i>
                  <span>Tambah</span>
                </button>
              </div>
            </div>
            <div class="divide-y divide-slate-100 border-t border-slate-100">${catalogRowsHtml}</div>
          </div>
          ${foldClose_()}

          ${foldOpen_('fee-layanan', 'coins', 'Fee Layanan Terapis', 'Tarif fee per layanan (TW / SI / OT)')}
          <div id="fee-layanan-card" class="saas-card p-3 sm:p-4 mt-3">${feeLayananInnerHtml_()}</div>
          ${foldClose_()}
          ${foldOpen_('fee-recap', 'users', 'Rekap Fee Terapis & Admin', recap.length + ' terapis • akumulasi bulanan & PDF')}
          <div id="fee-recap-card" class="saas-card p-3 sm:p-4 mt-3">${feeRecapInnerHtml_()}</div>
          ${foldClose_()}
          ${foldOpen_('fee-exp', 'wallet', 'Pengeluaran RTC', STATE.expenses ? 'Total ' + (STATE.expenses.year || '') + ': ' + formatRupiah(STATE.expenses.total || 0) : 'Catat pengeluaran di luar fee')}
          <div id="exp-card" class="saas-card p-3 sm:p-4 mt-3">${expenseCardInnerHtml_()}</div>
          ${foldClose_()}
        `;
      }


      const pkgCardHtml_ = (pkg, idx, showPatient) => {
        const rem = Number(pkg.remaining_sessions || 0);
        const totSess = Number(pkg.session_count_snapshot || 0);
        const usedSess = Math.min(totSess, Math.max(0, totSess - rem));
        const remCls = rem <= 0 ? 'rtc-chip-err' : (rem <= 1 ? 'rtc-chip-warn' : 'rtc-chip-ok');
        return `
          <button type="button" onclick="openPackageDetail(${idx})" class="rtc-prow" aria-label="Detail paket ${escapeHtml(pkg.purchase_code)}">
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${showPatient ? escapeHtml(pkg.patient_name) : escapeHtml(pkg.package_name_snapshot)}</span>
              <span class="block text-[11px] text-slate-500 truncate">${showPatient ? escapeHtml(pkg.package_name_snapshot) + ' • ' : ''}${escapeHtml(pkg.service_code)} • <span class="font-mono">${escapeHtml(pkg.purchase_code)}</span></span>
              <span class="flex flex-wrap items-center gap-1 mt-1">
                ${getStatusBadge(pkg.payment_status)}
                <span class="rtc-chip ${remCls}">${rem <= 0 ? 'Habis ' : 'Terpakai '}${usedSess}/${totSess}</span>
                ${pkg.is_carryover ? '<span class="rtc-chip rtc-chip-info">Pindahan</span>' : ''}
                ${!pkg.is_carryover && pkg.remaining_balance > 0 ? `<span class="rtc-chip rtc-chip-err">Kurang ${formatRupiah(pkg.remaining_balance)}</span>` : ''}
              </span>
            </span>
            <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
          </button>`;
      };
      const pkgScope = STATE.pkgScope || 'all';
      let pkgListHtml = '';
      if (groupMode && !selPt) {
        pkgListHtml = `
          <div class="saas-card p-3 mb-3 space-y-2">
            ${searchBoxHtml_('search-pkgsum-input', pks.search, 'Cari nama pasien / No. RM...')}
            <div class="flex items-center gap-1.5 overflow-x-auto">
              ${chipBtn_('Semua', pkgScope === 'all', "setPkgScope('all')")}${chipBtn_('Belum lunas', pkgScope === 'unpaid', "setPkgScope('unpaid')")}${chipBtn_('Sisa sesi', pkgScope === 'active', "setPkgScope('active')")}${chipBtn_('Sesi habis', pkgScope === 'empty', "setPkgScope('empty')")}
            </div>
          </div>
          <div class="saas-card overflow-hidden">
            ${rows.length === 0 ? '<div class="p-6 text-center text-xs text-slate-500">Belum ada pasien dengan paket terapi.</div>' : rows.map(r => `
              <button type="button" onclick="selectPackagePatient(${jsq(r.patient_id)}, ${jsq(r.patient_name)}, ${jsq(r.rm_number)})" class="rtc-list-row">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5"><span class="text-xs font-bold text-slate-900 truncate">${escapeHtml(r.patient_name)}</span><span class="text-[10px] text-slate-400 shrink-0">${escapeHtml(r.rm_number)}</span></div>
                  <div class="flex flex-wrap items-center gap-1 mt-0.5">
                    ${(r.services || []).map(sv => `<span class="px-1.5 py-0.5 rounded-md border text-[10px] font-semibold ${sv.remaining <= 0 ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}">${escapeHtml(sv.code)} ${Number(sv.used) || 0}/${sv.total}</span>`).join('')}
                    ${r.outstanding_total > 0 ? `<span class="px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold">Kurang ${formatRupiah(r.outstanding_total)}</span>` : ''}
                  </div>
                </div>
                <div class="flex items-center gap-1 shrink-0"><span class="text-[10px] text-slate-400">${r.purchase_count} paket</span><i data-lucide="chevron-right" class="w-4 h-4 text-slate-300"></i></div>
              </button>`).join('')}
          </div>
          ${pkgPag.totalPages > 1 ? renderPager(pkgPag, 'changePkgSummaryPage', 'pasien') : ''}`;
      } else if (groupMode && selPt) {
        pkgListHtml = `
          <div class="flex items-center justify-between gap-2 mb-2">
            <button type="button" onclick="clearPackagePatient()" class="inline-flex items-center gap-1 text-xs font-semibold text-sky-700"><i data-lucide="arrow-left" class="w-4 h-4"></i><span>Semua pasien</span></button>
          </div>
          <div class="saas-card p-3 mb-3">
            <div class="text-sm font-bold text-slate-900 truncate">${escapeHtml(selPt.name)}</div>
            <div class="text-[11px] text-slate-500">${escapeHtml(selPt.rm)} • Riwayat paket terapi (${pkgPag.total || 0})</div>
          </div>
          ${rows.length === 0 ? '<div class="saas-card p-6 text-center text-xs text-slate-500">Belum ada pembelian paket untuk pasien ini.</div>' : `<div class="saas-card overflow-hidden rtc-plist">${rows.map((pkg, idx) => pkgCardHtml_(pkg, idx, false)).join('')}</div>`}
          ${pkgPag.totalPages > 1 ? renderPager(pkgPag, 'changePackagePage', 'paket') : ''}`;
      } else {
        pkgListHtml = `
          <div class="saas-card p-3 mb-3">${searchBoxHtml_('search-pkg-input', STATE.pagination.packages.search, 'Cari pasien, No. RM, atau kode paket...')}</div>
          ${rows.length === 0 ? '<div class="saas-card p-6 text-center text-xs text-slate-500">Belum ada data pembelian paket terapi.</div>' : `<div class="saas-card overflow-hidden rtc-plist">${rows.map((pkg, idx) => pkgCardHtml_(pkg, idx, true)).join('')}</div>`}
          ${renderPager(pkgPag, 'changePackagePage', 'paket')}`;
      }

      container.innerHTML = feeMode ? `
        <div class="mb-4">
          <h1 class="text-base sm:text-lg font-bold text-slate-900">Fee & Tarif</h1>
          <p class="hidden lg:block text-xs text-slate-500">Tarif pendaftaran & asesmen, pilihan paket terapi, fee layanan, serta rekap fee terapis & admin.</p>
        </div>
        ${ownerFeeHtml}
      ` : `
        <div class="flex flex-row items-center justify-between gap-2 mb-3">
          <div>
            <h1 class="text-base sm:text-lg font-bold text-slate-900">Paket Terapi</h1>
            <p class="hidden lg:block text-xs text-slate-500">Tagihan pendaftaran & asesmen awal, serta daftar paket terapi pasien.</p>
          </div>
          ${canTransact ? `
            <div class="flex flex-wrap items-center gap-2">
              <button onclick="openNewPackagePurchaseModal()" class="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-slate-900 text-white text-xs font-semibold rounded-xl">
                <i data-lucide="plus-circle" class="w-4 h-4"></i>
                <span>Beli Paket</span>
              </button>
            </div>
          ` : ''}
        </div>

        ${selPt ? '' : chargesSectionHtml}

        ${pkgListHtml}
      `;

      const pkgSumInp = document.getElementById('search-pkgsum-input');
      if (pkgSumInp) {
        pkgSumInp.addEventListener('input', debounce(async e => {
          STATE.pagination.pkgSummary.search = e.target.value;
          STATE.pagination.pkgSummary.page = 1;
          const restore = snapshotFocus();
          await renderBillingView(container, 'packages');
          refreshIcons();
          restore();
        }, 170));
      }
      const pkgInp = document.getElementById('search-pkg-input');
      if (pkgInp) {
        pkgInp.addEventListener('input', debounce(async e => {
          STATE.pagination.packages.search = e.target.value;
          STATE.pagination.packages.page = 1;
          const restore = snapshotFocus();
          await renderBillingView(container, 'packages');
          refreshIcons(); makeTablesResponsive(container);
          restore();
        }, 170));
      }
      if (staleSeq('billing', __seq)) return;
    }

    function selectPackagePatient(id, name, rm) {
      STATE.packagePatient = { id: id, name: name, rm: rm };
      STATE.pagination.packages.page = 1;
      window.scrollTo({ top: 0 });
      renderActiveTabContent();
    }
    function clearPackagePatient() { STATE.packagePatient = null; renderActiveTabContent(); }
    function setPkgScope(v) { STATE.pkgScope = v; STATE.pagination.pkgSummary.page = 1; renderActiveTabContent(); }
    function changePkgSummaryPage(p) { STATE.pagination.pkgSummary.page = Math.max(1, parseInt(p, 10) || 1); renderActiveTabContent(); }

    function changeChargePage(p) {
      STATE.pagination.charges.page = Math.max(1, parseInt(p, 10) || 1);
      renderActiveTabContent();
    }
    function setChargeFilterCombined(v) {
      const c = STATE.pagination.charges;
      c.type = (v === 'REGISTRATION' || v === 'ASSESSMENT') ? v : '';
      c.status = v === 'UNPAID' ? 'Unpaid' : '';
      c.page = 1;
      renderActiveTabContent();
    }
    function setChargeFilter(kind, val) {
      STATE.pagination.charges[kind] = val;
      STATE.pagination.charges.page = 1;
      renderActiveTabContent();
    }

    function openChargePaymentModal(chargeId, code, amount, label) {
      openModal('Catat Pembayaran Tagihan', `
        <form onsubmit="handleChargePaymentSubmit(event, ${jsq(chargeId)})" class="space-y-3">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
            <div class="font-semibold text-slate-900">${escapeHtml(label || 'Tagihan')}</div>
            <div class="text-slate-500 mt-0.5">Kode ${escapeHtml(code)} • Dibayar lunas sekaligus</div>
            <div class="text-base font-bold text-emerald-700 mt-1">${formatRupiah(amount)}</div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Metode Pembayaran *</label>
            <select id="chg-method" onchange="document.getElementById('chg-bank-wrap').classList.toggle('hidden', this.value !== 'transfer_bank')" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="tunai">Tunai</option>
              <option value="transfer_bank">Transfer Bank</option>
              <option value="qris">QRIS</option>
            </select>
          </div>
          <div id="chg-bank-wrap" class="hidden">
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Bank *</label>
            <input type="text" id="chg-bank" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">No. Referensi (opsional)</label>
            <input type="text" id="chg-ref" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <button type="submit" id="btn-chg-pay" class="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl">Catat Lunas ${escapeHtml(formatRupiah(amount))}</button>
        </form>
      `);
    }

    async function handleChargePaymentSubmit(e, chargeId) {
      e.preventDefault();
      const btn = document.getElementById('btn-chg-pay');
      if (btn) btn.disabled = true;
      const res = await callServer('recordChargePayment', {
        token: STATE.token,
        charge_id: chargeId,
        payment_method: document.getElementById('chg-method').value,
        bank_name: document.getElementById('chg-bank').value,
        reference_number: document.getElementById('chg-ref').value
      });
      if (res && res.success) {
        closeModal();
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal mencatat pembayaran.', 'error');
        if (btn) btn.disabled = false;
      }
    }

    async function handleVoidCharge(chargeId, code) {
      const reason = window.prompt('Alasan membatalkan tagihan ' + code + '? (wajib)');
      if (!reason || !reason.trim()) return;
      const res = await callServer('voidPatientCharge', { token: STATE.token, charge_id: chargeId, reason: reason.trim() });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      renderActiveTabContent();
    }

    function openRegistrationFeeModal(id) {
      const cur = (STATE.latestRegFees || []).find(i => i.id === id) || null;
      openModal(cur ? 'Edit Biaya Pendaftaran' : 'Tambah Biaya Pendaftaran', `
        <form onsubmit="handleRegistrationFeeSubmit(event, ${jsq(id || '')})" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Biaya *</label>
            <input type="text" id="rf-name" required value="${escapeHtml(cur ? cur.name : 'Biaya Pendaftaran Pasien Baru')}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nominal (Rp) *</label>
            <input type="number" id="rf-amount" required min="1" value="${cur ? cur.amount : ''}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Keterangan</label>
            <input type="text" id="rf-desc" value="${escapeHtml(cur ? cur.description : '')}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          ${tariffYearNote_()}
          <label class="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700"><input type="checkbox" id="rf-default" ${(!cur || cur.is_default) ? 'checked' : ''} /> Jadikan tarif default pendaftaran</label>
          <p class="text-[11px] text-slate-500">Perubahan tidak mengubah tagihan yang sudah terbit (nominal tersimpan sebagai snapshot).</p>
          <button type="submit" id="btn-rf" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan</button>
        </form>
      `);
    }
    async function handleRegistrationFeeSubmit(e, id) {
      e.preventDefault();
      if (!(await confirmPastYear_())) return;
      const btn = document.getElementById('btn-rf'); if (btn) btn.disabled = true;
      const res = await callServer('saveRegistrationFee', {
        token: STATE.token, id: id, year: STATE.tariffYear || '',
        name: document.getElementById('rf-name').value,
        amount: document.getElementById('rf-amount').value,
        description: document.getElementById('rf-desc').value,
        is_default: document.getElementById('rf-default').checked
      });
      if (res && res.success) { closeModal(); showToast(res.message, 'success'); renderActiveTabContent(); }
      else { showToast((res && res.message) || 'Gagal menyimpan.', 'error'); if (btn) btn.disabled = false; }
    }
    async function handleDeleteRegistrationFee(id, name) {
      if (!(await confirmDialog('Hapus biaya pendaftaran "' + name + '"? Tagihan yang sudah terbit tidak berubah.'))) return;
      const res = await callServer('deleteRegistrationFee', { token: STATE.token, id: id, year: STATE.tariffYear || '' });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      renderActiveTabContent();
    }

    function openAssessmentTariffModal(code) {
      const cur = (STATE.latestAsmTariffs || []).find(t => t.service_code === code) || {};
      openModal('Tarif Asesmen Awal — ' + code, `
        <form onsubmit="handleAssessmentTariffSubmit(event, ${jsq(code)})" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Tarif</label>
            <input type="text" id="at-name" value="${escapeHtml(cur.name || ('Asesmen Awal ' + (cur.service_name || code)))}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Tarif Asesmen (Rp) *</label>
            <input type="number" id="at-price" required min="1" value="${cur.price || ''}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          ${tariffYearNote_()}
          <div class="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-[11px] text-indigo-800">Fee terapis yang melakukan asesmen ${escapeHtml(code)} mengikuti <strong>fee layanan ${escapeHtml(code)}</strong> (atur di Tarif Fee Layanan).</div>
          <button type="submit" id="btn-at" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Tarif Asesmen</button>
        </form>
      `);
    }
    async function handleAssessmentTariffSubmit(e, code) {
      e.preventDefault();
      if (!(await confirmPastYear_())) return;
      const btn = document.getElementById('btn-at'); if (btn) btn.disabled = true;
      const res = await callServer('saveAssessmentTariff', { token: STATE.token, year: STATE.tariffYear || '', service_code: code, name: document.getElementById('at-name').value, price: document.getElementById('at-price').value });
      if (res && res.success) { closeModal(); showToast(res.message, 'success'); renderActiveTabContent(); }
      else { showToast((res && res.message) || 'Gagal menyimpan.', 'error'); if (btn) btn.disabled = false; }
    }
    async function handleDeleteAssessmentTariff(code) {
      if (!(await confirmDialog('Hapus tarif asesmen ' + code + '? Asesmen baru akan ditagih Rp 0 sampai tarif diatur lagi.'))) return;
      const res = await callServer('deleteAssessmentTariff', { token: STATE.token, service_code: code, year: STATE.tariffYear || '' });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      renderActiveTabContent();
    }

    function changePackagePage(p) {
      STATE.pagination.packages.page = Math.max(1, parseInt(p, 10) || 1);
      renderActiveTabContent();
    }

    function resolveServiceRoomsList_(canonicalRoomsCatalog, serverRoomsList, svcCode) {
      const targetCode = normalizeServiceCode(svcCode);
      const serviceSpecs = [
        { code: 'TW', defaultId: 'STD-ROOM-TW', defaultName: 'Ruang Terapi Wicara', serviceName: 'Terapi Wicara' },
        { code: 'SI', defaultId: 'STD-ROOM-SI', defaultName: 'Ruang Sensori Integrasi', serviceName: 'Sensori Integrasi' },
        { code: 'OT', defaultId: 'STD-ROOM-OT', defaultName: 'Ruang Okupasi Terapi', serviceName: 'Okupasi Terapi' }
      ];

      const activeSpecs = targetCode
        ? serviceSpecs.filter(sp => sp.code === targetCode)
        : serviceSpecs;

      return activeSpecs.map(sp => {
        const matchedServerRooms = (Array.isArray(serverRoomsList) ? serverRoomsList : []).filter(r => {
          const rt = normalizeServiceCode(r.service_type || r.name);
          return rt === sp.code;
        });

        if (matchedServerRooms.length > 0) {
          const primary = matchedServerRooms[0];
          return {
            id: primary.id,
            name: sp.defaultName,
            service_type: sp.code,
            service_name: sp.serviceName
          };
        }

        return {
          id: sp.defaultId,
          name: sp.defaultName,
          service_type: sp.code,
          service_name: sp.serviceName
        };
      });
    }

    function isTherapistEligibleForService_(t, svcCode) {
      const target = normalizeServiceCode(svcCode);
      if (!target) return true;
      const allowed = Array.isArray(t && t.allowed_service_codes) ? t.allowed_service_codes.map(c => normalizeServiceCode(c)) : [];
      if (allowed.indexOf(target) !== -1) return true;
      const posLow = String((t && t.position) || '').toLowerCase();
      if ((target === 'SI' || target === 'OT') && (posLow.includes('okupasi') || /\bot\b/.test(posLow))) return true;
      const tCode = normalizeServiceCode(t && t.active_service_code && t.active_service_code !== '-' ? t.active_service_code : (t && t.position));
      return tCode === target;
    }

    function syncAppointmentOptionsByService() {
      const enrollSel = document.getElementById('ap-enroll');
      const thSel = document.getElementById('ap-therapist');
      const roomSel = document.getElementById('ap-room');
      if (!enrollSel || !thSel || !roomSel) return;

      const selectedOpt = enrollSel.options[enrollSel.selectedIndex];
      const svcCode = selectedOpt ? normalizeServiceCode(selectedOpt.getAttribute('data-svc')) : '';
      const primaryThId = selectedOpt ? String(selectedOpt.getAttribute('data-primary-th') || '').trim() : '';

      const allTherapists = Array.isArray(STATE.modalTherapists) ? STATE.modalTherapists : [];
      const filteredTherapists = svcCode
        ? allTherapists.filter(t => isTherapistEligibleForService_(t, svcCode))
        : allTherapists;
      const thListToShow = filteredTherapists.length > 0 ? filteredTherapists : allTherapists;

      thSel.innerHTML = '<option value="">-- Pilih Terapis --</option>' + thListToShow.map(t => {
        const isPrimary = primaryThId && t.employee_id === primaryThId ? 'selected' : '';
        const profesi = resolveTherapistProfessionLabel(t);
        return `<option value="${t.employee_id}" ${isPrimary}>${escapeHtml(t.full_name)} — Layanan : ${escapeHtml(profesi)}</option>`;
      }).join('');

      const canonicalRoomsCatalog = [
        { id: 'STD-ROOM-TW', name: 'Ruang Terapi Wicara', service_type: 'TW', service_name: 'Terapi Wicara' },
        { id: 'STD-ROOM-SI', name: 'Ruang Sensori Integrasi', service_type: 'SI', service_name: 'Sensori Integrasi' },
        { id: 'STD-ROOM-OT', name: 'Ruang Okupasi Terapi', service_type: 'OT', service_name: 'Okupasi Terapi' }
      ];
      const serverRoomsList = Array.isArray(STATE.catalogs.rooms) ? STATE.catalogs.rooms : [];
      const finalRooms = resolveServiceRoomsList_(canonicalRoomsCatalog, serverRoomsList, svcCode);

      roomSel.innerHTML = '<option value="">-- Pilih Ruangan Terapi (TW / SI / OT) --</option>' + finalRooms.map((r, idx) => {
        return `<option value="${escapeHtml(r.id)}" data-svc="${escapeHtml(r.service_type || '')}" ${idx === 0 ? 'selected' : ''}>${escapeHtml(r.name)}</option>`;
      }).join('');
    
      const enSel = document.getElementById('ap-enroll');
      const opt = enSel && enSel.selectedOptions ? enSel.selectedOptions[0] : null;
      applyApptGateUi_(opt);
    }
    function getResolvedPackagesCatalog_() {
      const serverPkgs = (STATE.catalogs && Array.isArray(STATE.catalogs.packages) ? STATE.catalogs.packages : [])
        .filter(pk => parseFloat(pk.price || 0) > 0 && parseInt(pk.session_count || 0, 10) > 0)
        .map(pk => {
          const sCode = normalizeServiceCode(pk.service_code || pk.name);
          const sess = parseInt(pk.session_count || 0, 10);
          const rawP = parseFloat(pk.price || 0);
          return {
            id: pk.id,
            code: pk.code || '',
            name: pk.name || '',
            service_code: sCode,
            service_name: pk.service_name || formatServiceFullName(sCode),
            package_type: pk.package_type || (sess + 'x'),
            session_count: sess,
            price: rawP
          };
        });
      return serverPkgs;
    }


    function syncCatalogPackageNamePreview_(prefix) {
      const svcSel = document.getElementById(prefix + '-svc');
      const sessInp = document.getElementById(prefix + '-sessions');
      const priceInp = document.getElementById(prefix + '-price');
      const nameInp = document.getElementById(prefix + '-name');
      const previewEl = document.getElementById(prefix + '-preview');
      if (!svcSel || !sessInp || !priceInp) return;

      const opt = svcSel.options[svcSel.selectedIndex];
      const svcCode = opt ? String(opt.value || '').toUpperCase() : 'TW';
      const svcName = formatServiceFullName(svcCode);
      const sess = parseInt(sessInp.value || '0', 10) || 0;
      const price = parseFloat(priceInp.value || '0') || 0;

      if (nameInp && nameInp.getAttribute('data-auto-name') === 'true' && sess > 0) {
        nameInp.value = `Paket ${svcName} ${sess}x (${sess} Sesi)`;
      }
      if (previewEl) {
        const perSess = (sess > 0 && price > 0) ? Math.round(price / sess) : 0;
        const enrollCount = opt ? (parseInt(opt.getAttribute('data-enroll-count') || '0', 10) || 0) : 0;
        previewEl.innerHTML = `
          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span>Layanan Enrollment: <strong>${escapeHtml(svcName)} (${escapeHtml(svcCode)})</strong> (${enrollCount} enrollment aktif)</span>
            <span>Tarif per sesi: <strong>${formatRupiah(perSess)}</strong></span>
          </div>
        `;
      }
    }

    function openCreateCatalogPackageModal() {
      const svcs = Array.isArray(STATE.latestAdminCatalogServices) ? STATE.latestAdminCatalogServices : [];
      const getEnrollCnt = code => {
        const found = svcs.find(s => String(s.code || '').toUpperCase() === code);
        return found ? (found.active_enrollment_count || 0) : 0;
      };

      openModal('Tambah Pilihan Paket Terapi Baru', `
        <form onsubmit="handleCreateCatalogPackageSubmit(event)" class="space-y-3">
          <div class="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 text-[11px] text-indigo-900">
            Pilihan paket baru otomatis terhubung ke layanan <strong>Enrollment Pasien</strong> yang dipilih dan langsung tersedia saat pembuatan tagihan paket baru.
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Layanan Enrollment Terkait *</label>
            <select id="cat-add-svc" onchange="syncCatalogPackageNamePreview_('cat-add')" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="TW" data-enroll-count="${getEnrollCnt('TW')}">Terapi Wicara (TW) — ${getEnrollCnt('TW')} enrollment aktif</option>
              <option value="SI" data-enroll-count="${getEnrollCnt('SI')}">Sensori Integrasi (SI) — ${getEnrollCnt('SI')} enrollment aktif</option>
              <option value="OT" data-enroll-count="${getEnrollCnt('OT')}">Okupasi Terapi (OT) — ${getEnrollCnt('OT')} enrollment aktif</option>
            </select>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Jumlah Paket (Total Sesi) *</label>
              <input type="number" id="cat-add-sessions" oninput="syncCatalogPackageNamePreview_('cat-add')" required min="1" max="100" value="4" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Harga Paket Total (Rp) *</label>
              <input type="number" id="cat-add-price" oninput="syncCatalogPackageNamePreview_('cat-add')" required min="1000" step="1000" value="500000" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Paket Terapi *</label>
            <input type="text" id="cat-add-name" data-auto-name="true" oninput="this.setAttribute('data-auto-name','false')" required value="Paket Terapi Wicara 4x (4 Sesi)" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Kode Paket (Opsional, otomatis jika kosong)</label>
            <input type="text" id="cat-add-code" placeholder="Contoh: PKG-TW-12" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 uppercase" />
          </div>
          ${tariffYearNote_()}
          <div id="cat-add-preview" class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700"></div>
          <button type="submit" class="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl">Simpan Pilihan Paket</button>
        </form>
      `);
      syncCatalogPackageNamePreview_('cat-add');
    }

    async function handleCreateCatalogPackageSubmit(e) {
      e.preventDefault();
      if (!(await confirmPastYear_())) return;
      const res = await callServer('createTherapyPackageCatalogItem', {
        token: STATE.token, year: STATE.tariffYear || '',
        service_code: document.getElementById('cat-add-svc').value,
        session_count: document.getElementById('cat-add-sessions').value,
        price: document.getElementById('cat-add-price').value,
        name: document.getElementById('cat-add-name').value,
        code: document.getElementById('cat-add-code').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menambahkan pilihan paket terapi.', 'error');
      }
    }

    function openEditCatalogPackageModal(packageId) {
      const list = Array.isArray(STATE.latestAdminPackageCatalog) ? STATE.latestAdminPackageCatalog : [];
      const item = list.find(x => String(x.id) === String(packageId));
      if (!item) {
        showToast('Data paket katalog tidak ditemukan.', 'error');
        return;
      }
      const svcs = Array.isArray(STATE.latestAdminCatalogServices) ? STATE.latestAdminCatalogServices : [];
      const getEnrollCnt = code => {
        const found = svcs.find(s => String(s.code || '').toUpperCase() === code);
        return found ? (found.active_enrollment_count || 0) : 0;
      };
      const curSvc = normalizeServiceCode(item.service_code);

      openModal(`Edit Paket Terapi — ${item.code || item.name}`, `
        <form onsubmit="handleEditCatalogPackageSubmit(event, ${jsq(item.id)})" class="space-y-3">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
            Perubahan <strong>Jumlah Paket (Sesi)</strong> dan <strong>Harga Paket</strong> akan membuat versi tarif baru dan langsung berlaku pada pemilihan paket enrollment <strong>${escapeHtml(formatServiceFullName(curSvc))}</strong> (pembelian lama tetap menjaga snapshot historisnya).
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Layanan Enrollment Terkait *</label>
            <select id="cat-edit-svc" onchange="syncCatalogPackageNamePreview_('cat-edit')" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="TW" data-enroll-count="${getEnrollCnt('TW')}" ${curSvc === 'TW' ? 'selected' : ''}>Terapi Wicara (TW) — ${getEnrollCnt('TW')} enrollment aktif</option>
              <option value="SI" data-enroll-count="${getEnrollCnt('SI')}" ${curSvc === 'SI' ? 'selected' : ''}>Sensori Integrasi (SI) — ${getEnrollCnt('SI')} enrollment aktif</option>
              <option value="OT" data-enroll-count="${getEnrollCnt('OT')}" ${curSvc === 'OT' ? 'selected' : ''}>Okupasi Terapi (OT) — ${getEnrollCnt('OT')} enrollment aktif</option>
            </select>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Jumlah Paket (Total Sesi) *</label>
              <input type="number" id="cat-edit-sessions" oninput="syncCatalogPackageNamePreview_('cat-edit')" required min="1" max="100" value="${Number(item.session_count || 1)}" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Harga Paket Total (Rp) *</label>
              <input type="number" id="cat-edit-price" oninput="syncCatalogPackageNamePreview_('cat-edit')" required min="1000" step="1000" value="${Number(item.price || 0)}" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Paket Terapi *</label>
            <input type="text" id="cat-edit-name" data-auto-name="false" required value="${escapeHtml(item.name)}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          ${tariffYearNote_()}
          <div id="cat-edit-preview" class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700"></div>
          <button type="submit" class="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl">Simpan Perubahan Jumlah & Harga Paket</button>
        </form>
      `);
      syncCatalogPackageNamePreview_('cat-edit');
    }

    async function handleEditCatalogPackageSubmit(e, packageId) {
      e.preventDefault();
      if (!(await confirmPastYear_())) return;
      const res = await callServer('updateTherapyPackageCatalogItem', {
        token: STATE.token, year: STATE.tariffYear || '',
        package_id: packageId,
        service_code: document.getElementById('cat-edit-svc').value,
        session_count: document.getElementById('cat-edit-sessions').value,
        price: document.getElementById('cat-edit-price').value,
        name: document.getElementById('cat-edit-name').value
      });
      if (res && res.success) {
        STATE.catalogs = STATE.catalogs || {};
        STATE.catalogs.packages = null;
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menyimpan perubahan paket terapi.', 'error');
      }
    }

    async function handleDeleteCatalogPackage(packageId, pkgName) {
      if (!confirm(`Hapus pilihan paket "${pkgName}" dari daftar paket terapi?

Paket tidak akan lagi muncul saat pembelian paket enrollment baru, sedangkan riwayat transaksi lama tetap aman.`)) {
        return;
      }
      const res = await callServer('deleteTherapyPackageCatalogItem', {
        token: STATE.token, year: STATE.tariffYear || '',
        package_id: packageId
      });
      if (res && res.success) {
        STATE.catalogs = STATE.catalogs || {};
        STATE.catalogs.packages = null;
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menghapus pilihan paket terapi.', 'error');
      }
    }

    function updatePackageTariffPreview() {
      const pkgSel = document.getElementById('pur-pkg');
      const box = document.getElementById('pur-tariff-preview');
      if (!pkgSel || !box) return;

      const opt = pkgSel.options[pkgSel.selectedIndex];
      if (opt && opt.getAttribute('data-kind') === 'assessment') {
        const aPrice = parseFloat(opt.getAttribute('data-price') || '0') || 0;
        box.innerHTML = `
          <div class="grid grid-cols-2 gap-2 text-[11px]">
            <div class="p-2.5 rounded-lg bg-white border border-slate-200"><div class="text-slate-400">Layanan</div><div class="font-semibold text-slate-800 mt-0.5">Asesmen Awal — ${escapeHtml(String(opt.getAttribute('data-svc-name') || ''))}</div></div>
            <div class="p-2.5 rounded-lg bg-white border border-slate-200"><div class="text-slate-400">Tarif Asesmen</div><div class="font-bold text-slate-900 mt-0.5">${aPrice > 0 ? formatRupiah(aPrice) : 'Belum diatur Owner (Rp 0)'}</div></div>
          </div>
          <p class="text-[11px] text-slate-500 mt-2">Dibayar lunas sekaligus. Tidak memotong sesi paket terapi.</p>`;
        return;
      }
      const price = opt ? parseFloat(opt.getAttribute('data-price') || '0') : 0;
      const sessions = opt ? parseInt(opt.getAttribute('data-sessions') || '0', 10) : 0;
      const svcName = opt ? String(opt.getAttribute('data-svc-name') || '') : '';
      const pkgType = opt ? String(opt.getAttribute('data-pkg-type') || '') : '';

      if (!opt || !opt.value || price <= 0 || sessions <= 0) {
        box.innerHTML = `<div class="text-[11px] text-amber-700">Pilih pasien & layanan terlebih dahulu untuk melihat paket dan tarif resmi.</div>`;
        return;
      }

      const installmentNote = sessions >= 4
        ? 'Mendukung pembayaran lunas maupun 2x termin (DP & Pelunasan).'
        : 'Paket 1x sesi wajib pembayaran lunas penuh.';

      box.innerHTML = `
        <div class="grid grid-cols-2 gap-2 text-[11px]">
          <div class="p-2.5 rounded-lg bg-white border border-slate-200">
            <div class="text-slate-400">Jenis Layanan & Paket</div>
            <div class="font-semibold text-slate-800 mt-0.5">${escapeHtml(svcName)} — Paket ${escapeHtml(pkgType)} (${sessions} Sesi)</div>
          </div>
          <div class="p-2.5 rounded-lg bg-white border border-slate-200">
            <div class="text-slate-400">Harga Total</div>
            <div class="font-bold text-slate-900 mt-0.5">${formatRupiah(price)}</div>
          </div>
        </div>
        <div class="text-[11px] text-slate-500 mt-2">${installmentNote}</div>
      `;
    }

    function syncPackageOptionsByService() {
      const enrollSel = document.getElementById('pur-enroll');
      const pkgSel = document.getElementById('pur-pkg');
      const svcBadgeEl = document.getElementById('pur-enroll-svc-badge');
      const submitBtn = document.getElementById('pur-submit-btn');
      if (!enrollSel || !pkgSel) return;

      const selectedOpt = enrollSel.options[enrollSel.selectedIndex];
      const hasEnrollSelected = !!(selectedOpt && String(selectedOpt.value || '').trim());
      const svcCode = hasEnrollSelected ? normalizeServiceCode(selectedOpt.getAttribute('data-svc')) : '';
      const allPackages = getResolvedPackagesCatalog_();
      v86OpenPackagesBanner_(hasEnrollSelected ? String(selectedOpt.value).trim() : '');

      const setSubmitEnabled = (enabled) => {
        if (!submitBtn) return;
        submitBtn.disabled = !enabled;
        submitBtn.classList.toggle('opacity-50', !enabled);
        submitBtn.classList.toggle('cursor-not-allowed', !enabled);
      };

      if (submitBtn) submitBtn.textContent = 'Buat Tagihan Paket';
      if (hasEnrollSelected) {
        const regOk = selectedOpt.getAttribute('data-reg-paid') === '1';
        const asmSt = String(selectedOpt.getAttribute('data-asm') || 'completed');
        const asmCharge = selectedOpt.getAttribute('data-asm-charge') === '1';
        const asmPrice = parseFloat(selectedOpt.getAttribute('data-asm-price') || '0') || 0;
        const blockWith = (html, tone) => {
          pkgSel.disabled = true;
          pkgSel.classList.add('opacity-60', 'bg-slate-50');
          pkgSel.innerHTML = '<option value="">-- Belum tersedia --</option>';
          if (svcBadgeEl) svcBadgeEl.innerHTML = `<div class="p-2 rounded-lg ${tone === 'info' ? 'bg-sky-50 border-sky-200 text-sky-800' : 'bg-rose-50 border-rose-200 text-rose-800'} border text-[11px]">${html}</div>`;
          setSubmitEnabled(false);
          updatePackageTariffPreview();
        };
        if (!regOk) {
          blockWith('Biaya pendaftaran pasien belum dibayar. Lunasi dahulu pada bagian <strong>Tagihan Pendaftaran & Asesmen Awal</strong>.');
          return;
        }
        if (asmSt !== 'completed') {
          if (asmSt === 'pending' && !asmCharge) {
            // Layanan Asesmen Awal tersedia sebagai pilihan pembelian (per enrollment)
            const svcFullA = `${formatServiceFullName(svcCode)} (${svcCode})`;
            pkgSel.disabled = false;
            pkgSel.classList.remove('opacity-60', 'bg-slate-50');
            pkgSel.innerHTML = `<option value="__ASSESSMENT__" data-kind="assessment" data-price="${asmPrice}" data-svc-name="${escapeHtml(svcFullA)}">Asesmen Awal ${escapeHtml(svcCode)} — ${formatRupiah(asmPrice)}</option>`;
            if (svcBadgeEl) svcBadgeEl.innerHTML = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-semibold">Layanan Enrollment Terpilih: ${escapeHtml(svcFullA)} — Asesmen Awal dahulu, paket terapi setelah asesmen selesai</span>`;
            if (submitBtn) submitBtn.textContent = 'Buat Tagihan Asesmen';
            setSubmitEnabled(true);
            updatePackageTariffPreview();
            return;
          }
          blockWith(asmCharge
            ? 'Tagihan Asesmen Awal layanan ini sudah terbit. Selesaikan pembayaran pada <strong>Tagihan Pendaftaran & Asesmen Awal</strong> dan jadwalkan asesmen; paket terapi dapat dibeli setelah asesmen selesai.'
            : 'Asesmen Awal layanan ini sedang terjadwal. Paket terapi dapat dibeli setelah asesmen selesai.', 'info');
          return;
        }
      }

      if (allPackages.length === 0) {
        pkgSel.disabled = true;
        pkgSel.classList.add('opacity-60', 'bg-slate-50');
        pkgSel.innerHTML = `<option value="">-- Belum ada paket terapi & tarif yang terdaftar oleh Owner --</option>`;
        if (svcBadgeEl) {
          svcBadgeEl.innerHTML = `<div class="p-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800">Katalog pilihan paket terapi & tarif masih kosong. Owner wajib mendaftarkan paket terlebih dahulu pada menu <strong>Kelola Pilihan Paket Terapi & Tarif Layanan</strong>.</div>`;
        }
        setSubmitEnabled(false);
        updatePackageTariffPreview();
        return;
      }

      if (!hasEnrollSelected || !svcCode) {
        pkgSel.disabled = true;
        pkgSel.classList.add('opacity-60', 'bg-slate-50');
        pkgSel.innerHTML = `<option value="">-- Pilih Pasien & Layanan (Enrollment) terlebih dahulu --</option>`;
        if (svcBadgeEl) {
          svcBadgeEl.innerHTML = `<span class="text-[11px] text-slate-500">Pilih pasien & layanan di atas untuk memuat pilihan paket sesuai enrollment (${allPackages.length} paket aktif di katalog Owner).</span>`;
        }
        setSubmitEnabled(false);
        updatePackageTariffPreview();
        return;
      }

      const filteredPkgs = allPackages.filter(pk => normalizeServiceCode(pk.service_code) === svcCode);
      const svcFull = `${formatServiceFullName(svcCode)} (${svcCode})`;

      if (svcBadgeEl) {
        svcBadgeEl.innerHTML = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 text-[11px] font-semibold">Layanan Enrollment Terpilih: ${escapeHtml(svcFull)} • ${filteredPkgs.length} pilihan paket terdaftar</span>`;
      }

      if (filteredPkgs.length === 0) {
        pkgSel.disabled = true;
        pkgSel.classList.add('opacity-60', 'bg-slate-50');
        pkgSel.innerHTML = `<option value="">-- Belum ada pilihan paket terdaftar untuk ${escapeHtml(svcFull)} --</option>`;
        setSubmitEnabled(false);
      } else {
        pkgSel.disabled = false;
        pkgSel.classList.remove('opacity-60', 'bg-slate-50');
        pkgSel.innerHTML = filteredPkgs.map((pk, idx) => {
          const sCode = normalizeServiceCode(pk.service_code);
          const sName = pk.service_name || formatServiceFullName(sCode);
          const pkgType = pk.package_type || (pk.session_count + 'x');
          const labelName = pk.name ? `${pk.name}` : `${sName} — Paket ${pkgType}`;
          return `<option value="${escapeHtml(pk.id)}" data-price="${pk.price}" data-sessions="${pk.session_count}" data-svc-name="${escapeHtml(sName)}" data-pkg-type="${escapeHtml(pkgType)}" ${idx === 0 ? 'selected' : ''}>` +
            `${escapeHtml(labelName)} [${escapeHtml(sCode)} • ${pk.session_count} Sesi] — ${formatRupiah(pk.price)}` +
            `</option>`;
        }).join('');
        setSubmitEnabled(true);
      }
      updatePackageTariffPreview();
    }

    async function openNewPackagePurchaseModal() {
      const [optRes, catRes] = await Promise.all([
        callServer('getEnrollmentPickerOptions', { token: STATE.token, limit: 60 }),
        callServer('getMasterCatalogs', { token: STATE.token, fresh: true })
      ]);
      if (!optRes || !optRes.success || !optRes.data) {
        showToast((optRes && optRes.message) || 'Gagal memuat daftar pasien & layanan.', 'error');
        return;
      }
      if (catRes && catRes.success && catRes.data) {
        STATE.catalogs = catRes.data;
      }
      STATE.modalEnrollOptions = Array.isArray(optRes.data.options) ? optRes.data.options : [];
      STATE.modalEnrollTruncated = !!optRes.data.truncated;
      STATE.modalEnrollMatched = Number(optRes.data.total) || STATE.modalEnrollOptions.length;

      openModal('Beli Paket / Asesmen', `
        <form onsubmit="handleCreatePurchaseSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Pasien & Layanan (Enrollment) *</label>
            ${enrollPickerHtml_('pkg')}
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Pilih Layanan / Paket (Sesuai Enrollment & Tarif) *</label>
            <div id="pur-enroll-svc-badge" class="mb-1.5"></div>
            <div id="pur-balance-banner" class="mb-1.5"></div>
            <select id="pur-pkg" onchange="updatePackageTariffPreview()" required disabled class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-slate-50 opacity-60">
              <option value="">-- Memuat pilihan paket terdaftar... --</option>
            </select>
          </div>
          <div id="pur-tariff-preview" class="p-3 rounded-xl bg-slate-50 border border-slate-200"></div>
          <button type="submit" id="pur-submit-btn" disabled class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl opacity-50 cursor-not-allowed">Buat Tagihan Paket</button>
        </form>
      `);
      filterEnrollPicker('pkg');
      syncPackageOptionsByService();
    }

    async function handleCreatePurchaseSubmit(e) {
      e.preventDefault();
      const pkgVal = document.getElementById('pur-pkg').value;
      const res = pkgVal === '__ASSESSMENT__'
        ? await callServer('createAssessmentPurchase', { token: STATE.token, enrollment_id: document.getElementById('pur-enroll').value })
        : await callServer('createPackagePurchase', {
            token: STATE.token,
            enrollment_id: document.getElementById('pur-enroll').value,
            package_id: pkgVal
          });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal membuat pembelian paket.', 'error');
      }
    }

    function openRecordPaymentModal(purchaseId, code, remaining, totalSessions, paymentCount) {
      const allowPartial = totalSessions >= 4 && paymentCount === 0;
      openModal(`Catat Pembayaran — ${code}`, `
        <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
          <div>Sisa Tagihan: <strong>${formatRupiah(remaining)}</strong></div>
          <div>Ketentuan: ${allowPartial ? 'Paket ≥ 4 sesi mendukung maksimal 2x pembayaran (DP & Pelunasan).' : 'Wajib pelunasan penuh sisa tagihan.'}</div>
        </div>
        <form onsubmit="handlePaymentSubmit(event, '${purchaseId}')" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nominal Pembayaran (Rp) *</label>
            <input type="number" id="pay-amount" required min="1" max="${remaining}" value="${remaining}" ${!allowPartial ? 'readonly' : ''} class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Metode Pembayaran *</label>
            <select id="pay-method" onchange="toggleBankInput(this.value)" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">
              <option value="transfer_bank">Transfer Bank</option>
              <option value="qris">QRIS</option>
              <option value="tunai">Tunai</option>
            </select>
          </div>
          <div id="bank-input-wrap">
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Bank (Wajib untuk Transfer Bank) *</label>
            <input type="text" id="pay-bank" placeholder="Contoh: Mandiri / BCA / BRI" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nomor Referensi / Bukti</label>
            <input type="text" id="pay-ref" placeholder="Opsional" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <button type="submit" class="w-full py-2.5 bg-emerald-600 text-white text-xs font-semibold rounded-xl">Simpan Pembayaran</button>
        </form>
      `);
    }

    function toggleBankInput(val) {
      const wrap = document.getElementById('bank-input-wrap');
      if (wrap) wrap.style.display = val === 'transfer_bank' ? 'block' : 'none';
    }

    async function handlePaymentSubmit(e, purchaseId) {
      e.preventDefault();
      const res = await callServer('recordPackagePayment', {
        token: STATE.token,
        package_purchase_id: purchaseId,
        amount: document.getElementById('pay-amount').value,
        payment_method: document.getElementById('pay-method').value,
        bank_name: document.getElementById('pay-bank').value,
        reference_number: document.getElementById('pay-ref').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal mencatat pembayaran.', 'error');
      }
    }

    function syncEditPurchaseTariff() {
      const pkgSel = document.getElementById('edit-pur-pkg');
      const priceInput = document.getElementById('edit-pur-price-display');
      const paidInput = document.getElementById('edit-pur-paid');
      if (!pkgSel || !priceInput || !paidInput) return;

      const opt = pkgSel.options[pkgSel.selectedIndex];
      const pkgPrice = opt ? parseFloat(opt.getAttribute('data-price') || '0') : 0;
      if (pkgPrice > 0) {
        priceInput.value = formatRupiah(pkgPrice);
        paidInput.max = pkgPrice;
        if (paidInput.getAttribute('data-auto-sync') === 'true' || parseFloat(paidInput.value || '0') > pkgPrice) {
          paidInput.value = pkgPrice;
        }
      }
    }

    /* ---------- V80: koreksi paket LUNAS (jenis paket + sesi terpakai) — Owner & Admin ---------- */
    async function openPackageCorrectionModal(purchaseId) {
      openModal('Koreksi Paket Terapi', '<div class="p-4 text-xs text-slate-500">Memuat data koreksi...</div>', { size: 'lg' });
      const res = await callServer('getPackageCorrectionContext', { token: STATE.token, purchase_id: purchaseId });
      if (!res || !res.success) { closeModal(); showToast((res && res.message) || 'Gagal memuat data koreksi.', 'error'); return; }
      const d = res.data, p = d.purchase;
      STATE.pkgCorr = d;
      const planOpts = d.catalog.map(c => `<option value="${escapeHtml(c.id)}" data-price="${Number(c.price) || 0}" data-count="${Number(c.session_count) || 0}" ${c.is_current ? 'selected' : ''} ${c.session_count < p.sessions_used ? 'disabled' : ''}>${escapeHtml(c.name)} — ${c.session_count} sesi — ${formatRupiah(c.price)}${c.is_current ? ' (saat ini)' : ''}${c.session_count < p.sessions_used ? ' (kurang dari sesi terpakai)' : ''}</option>`).join('');
      const usageRows = d.usages.length === 0 ? '<p class="text-[11px] text-slate-500">Belum ada pemakaian sesi tercatat pada paket ini.</p>' : d.usages.map((u, i) => `
        <div class="p-2.5 rounded-xl border border-slate-200 bg-white space-y-1.5">
          <div class="text-xs font-semibold text-slate-800">${escapeHtml(u.label)}${u.therapist ? ` <span class="font-normal text-slate-500">• ${escapeHtml(u.therapist)}</span>` : ''}</div>
          <div class="flex flex-col sm:flex-row gap-1.5">
            <select id="pc-use-${i}" class="flex-1 px-2.5 py-2 text-xs rounded-lg border border-slate-200 bg-white">
              <option value="">Kembalikan ke sisa paket ini (batalkan pemotongan)</option>
              ${d.move_targets.map(t => `<option value="${escapeHtml(t.id)}">Pindahkan ke ${escapeHtml(t.purchase_code)} — ${escapeHtml(t.name)} (sisa ${t.remaining})</option>`).join('')}
            </select>
            <button type="button" onclick="submitPackageUsageCorrection(${i})" class="rtc-touch-btn px-3 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg whitespace-nowrap">Terapkan</button>
          </div>
        </div>`).join('');
      openModal('Koreksi Paket Terapi', `
        <div class="space-y-3">
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-0.5">
            <div class="font-bold text-slate-900">${escapeHtml(p.package_name)} (${escapeHtml(p.service_code)}) <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-slate-200">${escapeHtml(p.purchase_code)}</span></div>
            <div>${escapeHtml(p.patient_name)} (${escapeHtml(p.rm_number)})</div>
            <div>Terpakai <strong>${p.sessions_used}/${p.session_count}</strong> • ${p.is_carryover ? 'Saldo awal paket pindahan (tanpa pembayaran; hanya jenis 4x)' : 'Terbayar <strong>' + formatRupiah(p.total_paid) + '</strong> (Lunas)'}</div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Alasan koreksi * <span class="font-normal text-slate-500">(tercatat di log audit)</span></label>
            <input type="text" id="pc-reason" maxlength="200" placeholder="Contoh: Salah pilih paket 1x, seharusnya paket 4x" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div class="space-y-2 p-3 rounded-xl border border-amber-200 bg-amber-50/40">
            <div class="text-xs font-bold text-amber-900">Koreksi jenis paket & sesi terpakai</div>
            <div>
              <label class="block text-[11px] font-semibold text-slate-700 mb-1">Jenis paket</label>
              <select id="pc-pkg" onchange="updatePackageCorrectionPreview_()" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">${planOpts}</select>
            </div>
            <div>
              <label class="block text-[11px] font-semibold text-slate-700 mb-1">Sesi terpakai</label>
              <input type="number" id="pc-used" min="0" value="${p.sessions_used}" oninput="updatePackageCorrectionPreview_()" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white" />
            </div>
            <div id="pc-preview" class="text-[11px] text-slate-700 p-2 rounded-lg bg-white border border-amber-200"></div>
            <button type="button" onclick="submitPackageCorrection('${escapeHtml(p.id)}')" class="rtc-touch-btn w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl">Simpan Koreksi</button>
          </div>
          <div class="space-y-1.5 p-3 rounded-xl border border-slate-200 bg-slate-50/60">
            <div class="text-xs font-bold text-slate-900">Salah paket yang terlaksana — pindahkan pemakaian sesi</div>
            <p class="text-[11px] text-slate-600">Pindahkan pemotongan satu sesi ke paket lain milik layanan yang sama, atau kembalikan ke sisa paket ini.</p>
            ${usageRows}
          </div>
        </div>`, { size: 'lg' });
      updatePackageCorrectionPreview_();
      refreshIcons();
    }

    function updatePackageCorrectionPreview_() {
      const d = STATE.pkgCorr; if (!d) return;
      const p = d.purchase;
      const sel = document.getElementById('pc-pkg'), inp = document.getElementById('pc-used'), box = document.getElementById('pc-preview');
      if (!sel || !inp || !box) return;
      const opt = sel.options[sel.selectedIndex];
      const price = Number(opt.getAttribute('data-price') || 0), cnt = Number(opt.getAttribute('data-count') || 0);
      inp.max = cnt;
      let used = parseInt(inp.value || '0', 10); if (isNaN(used) || used < 0) used = 0;
      const planChanged = sel.value !== p.package_id;
      const rem = cnt - used;
      let html = `Setelah koreksi: terpakai <strong>${used}/${cnt}</strong>${used > cnt ? ' <span class="text-rose-600 font-semibold">(melebihi jenis paket)</span>' : (rem <= 0 ? ' <span class="text-rose-600 font-semibold">• paket habis</span>' : ' • sisa ' + rem)}.`;
      html += p.is_carryover
        ? (planChanged ? '<br>Jenis paket pindahan diganti; tidak ada transaksi pembayaran yang berubah.' : '<br>Jenis paket tetap; saldo awal pindahan tidak memiliki pembayaran.')
        : planChanged
        ? `<br>Nominal terbayar menjadi <strong>${formatRupiah(price)}</strong> (sebelumnya ${formatRupiah(p.total_paid)}); transaksi pembayaran ikut disesuaikan.`
        : `<br>Jenis paket tetap, nominal terbayar tidak berubah (${formatRupiah(p.total_paid)}).`;
      // V86: peringatan risiko bila sisa paket dikurangi
      const risk = d.risk || { scheduled: [], others: [] };
      const oldRem = Number(p.session_count) - Number(p.sessions_used);
      if (rem < oldRem) {
        const parts = [];
        if (risk.scheduled && risk.scheduled.length) {
          parts.push('Ada <strong>' + risk.scheduled.length + ' jadwal aktif</strong> (' + risk.scheduled.slice(0, 3).map(x => escapeHtml(x.date + ' ' + x.start_time)).join(', ') + '). Saat jadwal itu selesai' + (rem <= 0 ? ', paket ini sudah habis sehingga ' : ', ') + (risk.others && risk.others.length ? 'sesi memotong paket lain: <strong>' + risk.others.map(o => escapeHtml(o.purchase_code) + ' (sisa ' + o.remaining + ')').join(', ') + '</strong>.' : 'sesi tercatat <strong>TANPA paket</strong> karena tidak ada paket lain bersaldo.'));
        }
        parts.push('Kurangi sisa hanya bila sesinya <strong>sudah benar-benar terjadi</strong>. Sesi yang akan datang otomatis memotong paket lama ini saat selesai.');
        html += '<div class="rtc-warn-box mt-1.5">' + parts.join('<br>') + '</div>';
      }
      box.innerHTML = html;
    }

    async function submitPackageCorrection(purchaseId) {
      const d = STATE.pkgCorr; if (!d) return;
      const reason = ((document.getElementById('pc-reason') || {}).value || '').trim();
      const pkg = (document.getElementById('pc-pkg') || {}).value || '';
      const used = parseInt((document.getElementById('pc-used') || {}).value || '', 10);
      if (reason.length < 5) { showToast('Isi alasan koreksi (minimal 5 karakter).', 'error'); return; }
      if (isNaN(used) || used < 0) { showToast('Isi sesi terpakai dengan benar.', 'error'); return; }
      const planChanged = pkg && pkg !== d.purchase.package_id;
      const usedChanged = used !== Number(d.purchase.sessions_used);
      if (!planChanged && !usedChanged) { showToast('Belum ada perubahan jenis paket atau sesi terpakai.', 'error'); return; }
      const msg = (planChanged ? 'Jenis paket diganti dan nominal terbayar disesuaikan dengan harga paket baru.\n' : '') + (usedChanged ? 'Sesi terpakai diubah menjadi ' + used + '.\n' : '') + 'Lanjutkan koreksi?';
      if (!(await confirmDialog(msg, { danger: false, confirmText: 'Simpan Koreksi' }))) return;
      const res = await callServer('correctPackagePurchasePlan', { token: STATE.token, purchase_id: purchaseId, package_id: planChanged ? pkg : '', sessions_used: usedChanged ? used : '', reason: reason });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      if (res && res.success) { if (STATE.cache && STATE.cache.clear) STATE.cache.clear(); closeModal(); renderActiveTabContent(); }
    }

    async function submitPackageUsageCorrection(i) {
      const d = STATE.pkgCorr; if (!d || !d.usages[i]) return;
      const reason = (document.getElementById('pc-reason') || {}).value || '';
      if (reason.trim().length < 5) { showToast('Isi alasan koreksi (minimal 5 karakter).', 'error'); return; }
      const target = (document.getElementById('pc-use-' + i) || {}).value || '';
      if (!(await confirmDialog(target ? 'Pindahkan pemakaian sesi ini ke paket yang dipilih?' : 'Kembalikan pemakaian sesi ini ke sisa paket?'))) return;
      const res = await callServer('movePackageSessionUsage', { token: STATE.token, usage_id: d.usages[i].usage_id, target_purchase_id: target, reason: reason.trim() });
      showToast((res && res.message) || 'Selesai.', res && res.success ? 'success' : 'error');
      if (res && res.success) { closeModal(); renderActiveTabContent(); }
    }

    function openEditPackagePurchaseModal(idx) {
      const pkg = (STATE.latestPackagePurchases || [])[idx];
      if (!pkg) return;

      const svcCode = normalizeServiceCode(pkg.service_code);
      const allPackages = getResolvedPackagesCatalog_()
        .filter(p => normalizeServiceCode(p.service_code) === svcCode);

      const currentSess = parseInt(pkg.session_count_snapshot || '0', 10);
      const pkgOptions = allPackages.map(p => {
        const sName = p.service_name || formatServiceFullName(svcCode);
        const pkgType = p.package_type || (p.session_count + 'x');
        const isMatched = (String(p.id) === String(pkg.package_id)) || (parseInt(p.session_count, 10) === currentSess);
        return `<option value="${escapeHtml(p.id)}" data-price="${p.price}" ${isMatched ? 'selected' : ''}>` +
          `${escapeHtml(sName)} (${escapeHtml(svcCode)}) — Paket ${escapeHtml(pkgType)} (${p.session_count} Sesi) — ${formatRupiah(p.price)}` +
          `</option>`;
      }).join('');

      const initialPrice = parseFloat(pkg.price_snapshot || '0');
      const initialPaid = parseFloat(pkg.total_paid || '0');
      const isCurrentlyPaid = String(pkg.payment_status || '').toLowerCase() === 'paid';
      const defaultPaidVal = isCurrentlyPaid ? (initialPaid > 0 ? initialPaid : initialPrice) : initialPaid;
      const payMethod = pkg.last_payment_method || 'transfer_bank';

      openModal(`Edit Paket & Pembayaran — ${pkg.purchase_code}`, `
        <form onsubmit="handleEditPackagePurchaseSubmit(event, ${jsq(pkg.id)})" class="space-y-3">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700">
            <div>Pasien: <strong>${escapeHtml(pkg.patient_name)} (${escapeHtml(pkg.rm_number)})</strong></div>
            <div>Layanan: <strong>${escapeHtml(formatServiceFullName(svcCode))} (${escapeHtml(svcCode)})</strong></div>
          </div>

          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Paket Terapi (Sesuai Tarif Layanan) *</label>
            <select id="edit-pur-pkg" onchange="syncEditPurchaseTariff()" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              ${pkgOptions}
            </select>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Harga Paket Resmi</label>
              <input type="text" id="edit-pur-price-display" readonly value="${formatRupiah(initialPrice)}" class="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 bg-slate-100 text-slate-800" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Nominal Sudah Dibayar (Rp) *</label>
              <input type="number" id="edit-pur-paid" min="0" value="${defaultPaidVal}" data-auto-sync="${isCurrentlyPaid ? 'true' : 'false'}" oninput="this.setAttribute('data-auto-sync','false')" required class="w-full px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 bg-white" />
            </div>
          </div>

          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Metode Pembayaran *</label>
            <select id="edit-pur-method" onchange="document.getElementById('edit-bank-wrap').style.display = this.value === 'transfer_bank' ? 'block' : 'none'" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="transfer_bank" ${payMethod === 'transfer_bank' ? 'selected' : ''}>Transfer Bank</option>
              <option value="qris" ${payMethod === 'qris' ? 'selected' : ''}>QRIS</option>
              <option value="tunai" ${payMethod === 'tunai' ? 'selected' : ''}>Tunai</option>
            </select>
          </div>

          <div id="edit-bank-wrap" style="display:${payMethod === 'transfer_bank' ? 'block' : 'none'}">
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nama Bank (Wajib untuk Transfer Bank)</label>
            <input type="text" id="edit-pur-bank" value="${escapeHtml(pkg.last_bank_name || '')}" placeholder="Contoh: Mandiri / BCA / BRI" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>

          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nomor Referensi / Bukti</label>
            <input type="text" id="edit-pur-ref" value="${escapeHtml(pkg.last_reference_number || '')}" placeholder="Opsional" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>

          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Perubahan</button>
        </form>
      `);
      syncEditPurchaseTariff();
    }

    async function handleEditPackagePurchaseSubmit(e, purchaseId) {
      e.preventDefault();
      const res = await callServer('updatePackagePurchaseRecord', {
        token: STATE.token,
        purchase_id: purchaseId,
        package_id: document.getElementById('edit-pur-pkg').value,
        paid_amount: document.getElementById('edit-pur-paid').value,
        payment_method: document.getElementById('edit-pur-method').value,
        bank_name: document.getElementById('edit-pur-bank').value,
        reference_number: document.getElementById('edit-pur-ref').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal memperbarui data paket.', 'error');
      }
    }

    /* ========================================================================
     * V86 — TAUTAN SESI KE PAKET & KONTROL PENCEGAHAN
     * ======================================================================== */
    /** Kartu "Sesi tanpa paket" (Owner/Admin). Muncul hanya bila ada; gagal memuat = diam (tidak mengganggu dashboard). */
    async function mountOrphanCard_(container) {
      try {
        if (!container || !STATE.user || ['owner', 'admin'].indexOf(STATE.user.activeRole) === -1) return;
        if (!document.getElementById('orphan-slot')) container.insertAdjacentHTML('afterbegin', '<div id="orphan-slot"></div>');
        const res = await callServer('getSessionsWithoutPackage', { token: STATE.token });
        const slot = document.getElementById('orphan-slot');
        if (!slot) return;
        if (!res || !res.success || !res.data || !res.data.count) { slot.innerHTML = ''; return; }
        STATE.orphan = res.data;
        slot.innerHTML = `<button type="button" class="rtc-orphan-card" onclick="openOrphanSessionsModal()" aria-label="${res.data.count} sesi perlu paket. Ketuk untuk menautkan.">
          <i data-lucide="link" class="w-5 h-5 shrink-0"></i>
          <span class="min-w-0 flex-1"><span class="block text-sm font-bold">${res.data.count} sesi perlu paket</span><span class="block text-[11px] opacity-80">Sesi terlaksana belum tertaut ke paket sehingga bruto Rp 0. Ketuk untuk menautkan.</span></span>
          <i data-lucide="chevron-right" class="w-4 h-4 shrink-0"></i></button>`;
        refreshIcons();
      } catch (e) { /* opsional */ }
    }

    async function openOrphanSessionsModal() {
      openModal('Sesi Tanpa Paket', '<div class="p-4 text-xs text-slate-500">Memuat daftar sesi...</div>', { size: 'lg' });
      const res = await callServer('getSessionsWithoutPackage', { token: STATE.token }, { noDedupe: true });
      if (!res || !res.success || !res.data) { closeModal(); showToast((res && res.message) || 'Gagal memuat daftar sesi.', 'error'); return; }
      STATE.orphan = res.data;
      const list = res.data.sessions || [];
      if (!list.length) {
        closeModal(); showToast('Semua sesi sudah tertaut ke paket.', 'success');
        const slot = document.getElementById('orphan-slot'); if (slot) slot.innerHTML = '';
        return;
      }
      openModal('Sesi Tanpa Paket (' + res.data.count + ')', `
        <div class="space-y-2">
          <p class="text-[11px] text-slate-600">Sesi ini sudah terlaksana tetapi belum terhubung ke paket. Tautkan agar bruto dan sisa paket benar. Fee terapis dan data sesi tidak berubah.</p>
          ${list.map((x, i) => `<div class="rtc-orphan-row">
            <div class="min-w-0 flex-1">
              <div class="text-sm font-bold text-slate-900 rtc-clamp2">${escapeHtml(x.patient_name)} <span class="font-normal text-slate-500">(${escapeHtml(x.rm_number)})</span></div>
              <div class="text-[11px] text-slate-500">${escapeHtml(x.service_code)} • ${escapeHtml(x.session_date)} ${escapeHtml(x.start_time)} • ${escapeHtml(x.therapist_name || '-')}</div>
            </div>
            <button type="button" onclick="openLinkSessionModal(${i})" class="rtc-touch-btn px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold shrink-0">Tautkan</button>
          </div>`).join('')}
          ${res.data.count > list.length ? '<p class="text-[11px] text-slate-500">Menampilkan ' + list.length + ' sesi pertama.</p>' : ''}
        </div>`, { size: 'lg' });
    }

    function openLinkSessionModal(i) {
      const x = (STATE.orphan && STATE.orphan.sessions || [])[i]; if (!x) return;
      const cands = x.candidates || [];
      const body = cands.length === 0
        ? `<div class="rtc-warn-box">Belum ada paket bersaldo untuk layanan ini. Buat paket baru di menu <strong>Paket Terapi</strong>, lalu tautkan sesi ini.</div>
           <button type="button" onclick="closeModal(); navigateTab('billing')" class="rtc-touch-btn w-full mt-3 py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Buka Paket Terapi</button>`
        : `<div class="space-y-2" role="radiogroup" aria-label="Pilih paket">
            ${cands.map(c => `<label class="rtc-exp-opt ${c.id === x.suggested_id ? 'is-on' : ''}">
              <input type="radio" name="lk-pkg" value="${escapeHtml(c.id)}" ${c.id === x.suggested_id ? 'checked' : ''} onchange="document.querySelectorAll('.rtc-exp-opt').forEach(function(e){e.classList.toggle('is-on', !!e.querySelector('input:checked'))})" />
              <div class="text-xs min-w-0">
                <div class="font-semibold text-slate-900">${escapeHtml(c.purchase_code)} • ${escapeHtml(c.name)} <span class="font-normal text-slate-500">(${c.is_carryover ? 'paket pindahan' : 'paket aplikasi'})</span></div>
                <div class="text-[11px] text-slate-600 mt-0.5">${c.remaining > 0 ? 'Sisa <strong>' + c.remaining + '</strong> dari ' + c.session_count + ' sesi' : 'Sudah ' + c.used + '/' + c.session_count} • ${formatRupiah(c.unit)}/sesi${c.id === x.suggested_id ? ' • <strong class="text-emerald-700">disarankan (paket lama dulu)</strong>' : ''}</div>
                ${c.remaining === 0 && c.restorable ? '<div class="text-[11px] text-amber-800 mt-0.5">Paket sudah penuh. Memilih ini mengembalikan 1 sesi pindahan agar sesi ini tercatat sebagai sesi ke-' + c.used + ' paket.</div>' : ''}
              </div></label>`).join('')}
          </div>
          <button type="button" id="btn-link-session" onclick="submitLinkSession(${i})" class="rtc-touch-btn w-full mt-3 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl">Tautkan Sesi</button>`;
      openModal('Tautkan Sesi ke Paket', `
        <div class="space-y-3">
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-0.5">
            <div class="font-bold text-slate-900">${escapeHtml(x.patient_name)} <span class="font-normal text-slate-500">(${escapeHtml(x.rm_number)})</span></div>
            <div>${escapeHtml(x.service_code)} • ${escapeHtml(x.enrollment_code)} • ${escapeHtml(x.session_date)} ${escapeHtml(x.start_time)} • ${escapeHtml(x.therapist_name || '-')}</div>
          </div>
          ${body}
        </div>`, { size: 'lg' });
    }

    async function submitLinkSession(i) {
      const x = (STATE.orphan && STATE.orphan.sessions || [])[i]; if (!x) return;
      const picked = document.querySelector('input[name="lk-pkg"]:checked');
      if (!picked) { showToast('Pilih paket terlebih dahulu.', 'error'); return; }
      const c = (x.candidates || []).find(k => k.id === picked.value);
      const btn = document.getElementById('btn-link-session'); if (btn) { btn.disabled = true; btn.textContent = 'Menautkan...'; }
      const res = await callServer('linkSessionToPackage', { token: STATE.token, session_id: x.session_id, package_id: picked.value, restore_carryover: !!(c && c.remaining === 0 && c.restorable), reason: 'Tautkan sesi tanpa paket' });
      if (res && res.success) {
        showToast(res.message, 'success');
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        const left = Math.max(0, Number((STATE.orphan && STATE.orphan.count) || 1) - 1);
        if (left > 0) { await openOrphanSessionsModal(); } else { closeModal(); await renderActiveTabContent(); }
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Tautkan Sesi'; }
        showToast((res && res.message) || 'Gagal menautkan sesi.', 'error');
      }
    }

    /** Hapus paket yang sudah dipakai sesi terlaksana: pilih paket tujuan untuk memindahkan sesinya, lalu hapus. */
    function openMoveBeforeDeleteModal_(data, purchaseId, reason) {
      STATE.moveDel = { purchaseId: purchaseId, reason: reason };
      const cands = data.candidates || [];
      openModal('Pindahkan Sesi Sebelum Menghapus Paket', `
        <div class="space-y-3">
          <div class="rtc-warn-box">Paket <strong>${escapeHtml(data.purchase_code)}</strong> sudah dipakai <strong>${(data.sessions || []).length} sesi terlaksana</strong>. Agar sesi tidak kehilangan paket, pindahkan dulu ke paket lain.
            <ul class="mt-1 list-disc pl-4">${(data.sessions || []).map(s => '<li>' + escapeHtml(s.label) + '</li>').join('')}</ul></div>
          ${cands.length === 0 ? `<p class="text-xs text-slate-700">Tidak ada paket lain dengan sisa cukup (${data.needed} sesi), sehingga paket <strong>tidak dapat dihapus</strong>. Buat paket baru atau perbaiki lewat Koreksi Paket, lalu coba lagi.</p>
            <button type="button" onclick="closeModal()" class="rtc-touch-btn w-full py-2.5 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl">Tutup</button>`
          : `<div class="space-y-2" role="radiogroup" aria-label="Paket tujuan">${cands.map((c, k) => `<label class="rtc-exp-opt ${k === 0 ? 'is-on' : ''}">
              <input type="radio" name="mv-pkg" value="${escapeHtml(c.id)}" ${k === 0 ? 'checked' : ''} onchange="document.querySelectorAll('.rtc-exp-opt').forEach(function(e){e.classList.toggle('is-on', !!e.querySelector('input:checked'))})" />
              <div class="text-xs"><div class="font-semibold text-slate-900">${escapeHtml(c.purchase_code)} • ${escapeHtml(c.name)} <span class="font-normal text-slate-500">(${c.is_carryover ? 'pindahan' : 'aplikasi'})</span></div>
              <div class="text-[11px] text-slate-600">Sisa ${c.remaining} sesi${k === 0 ? ' • <strong class="text-emerald-700">paket lama dulu</strong>' : ''}</div></div></label>`).join('')}</div>
            <button type="button" id="btn-move-del" onclick="submitMoveBeforeDelete_()" class="rtc-touch-btn w-full py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl">Pindahkan Sesi & Hapus Paket</button>`}
        </div>`, { size: 'lg' });
    }

    async function submitMoveBeforeDelete_() {
      const m = STATE.moveDel; if (!m) return;
      const picked = document.querySelector('input[name="mv-pkg"]:checked');
      if (!picked) { showToast('Pilih paket tujuan.', 'error'); return; }
      const btn = document.getElementById('btn-move-del'); if (btn) { btn.disabled = true; btn.textContent = 'Memproses...'; }
      const res = await callServer('deletePackagePurchaseRecord', { token: STATE.token, purchase_id: m.purchaseId, reason: m.reason, move_to_package_id: picked.value });
      if (res && res.success) {
        closeModal(); showToast(res.message, 'success');
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        if (STATE.pagination && STATE.pagination.packages) STATE.pagination.packages.page = 1;
        await renderActiveTabContent();
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Pindahkan Sesi & Hapus Paket'; }
        showToast((res && res.message) || 'Gagal menghapus paket.', 'error');
      }
    }

    /** Banner informasi saat membuat paket baru bila paket lama masih bersaldo (tidak memblokir). */
    let _v86BannerSeq = 0;
    async function v86OpenPackagesBanner_(enrollmentId) {
      const el = document.getElementById('pur-balance-banner'); if (!el) return;
      const seq = ++_v86BannerSeq;
      if (!enrollmentId) { el.innerHTML = ''; return; }
      const res = await callServer('getEnrollmentOpenPackages', { token: STATE.token, enrollment_id: enrollmentId });
      const el2 = document.getElementById('pur-balance-banner');
      if (!el2 || seq !== _v86BannerSeq) return;
      const pk = (res && res.success && res.data && res.data.packages) || [];
      el2.innerHTML = pk.length ? `<div class="rtc-warn-box">Pasien ini <strong>masih punya paket bersaldo</strong>: ${pk.map(c => escapeHtml(c.purchase_code) + ' sisa ' + c.remaining + ' (' + (c.is_carryover ? 'pindahan' : 'aplikasi') + ')').join(', ')}. Sesi berikutnya memotong paket lama ini dulu; paket baru dipakai setelah paket lama habis.</div>` : '';
    }

    async function handleDeletePackagePurchase(purchaseId, purchaseCode, usedSessions, totalPaid, isCarry) {
      const msg = (isCarry ? 'Saldo awal paket pindahan ' : 'Paket ') + purchaseCode + ' dihapus permanen karena salah input.\n'
        + (Number(totalPaid) > 0 ? 'Pembayaran paket ini (' + formatRupiah(totalPaid) + ') ikut dihapus dari catatan keuangan dan tidak tertinggal di layanan lain.\n' : '')
        + (Number(usedSessions) > 0 ? 'Sesi terapi yang sudah terlaksana tetap tercatat; jika paket ini sudah dipakai sesi terlaksana, Anda diminta memindahkan sesinya ke paket lain lebih dulu.\n' : '')
        + 'Tindakan ini tidak dapat dibatalkan.';
      const reason = await askReasonDialog_('Hapus paket terapi', msg, { confirmText: 'Hapus Paket' });
      if (!reason) return;
      const res = await callServer('deletePackagePurchaseRecord', { token: STATE.token, purchase_id: purchaseId, reason: reason });
      if (res && !res.success && res.data && res.data.requires_move) { openMoveBeforeDeleteModal_(res.data, purchaseId, reason); return; }   // V86
      if (res && res.success) {
        showToast(res.message, 'success');
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        if (STATE.pagination && STATE.pagination.packages) STATE.pagination.packages.page = 1;
        await renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menghapus pembelian paket.', 'error');
      }
    }


    async function openSetFeeRateModal(preselectedEmpId, preselectedSvcCode) {
      const targetSvc = String(preselectedSvcCode || 'SI').toUpperCase();
      // V66: gaji & over time admin punya modal tersendiri (tanpa pilihan layanan)
      if (targetSvc === 'ADMIN') return openAdminCompModal(preselectedEmpId);
      openModal('Atur / Edit Fee Layanan', `
        <form onsubmit="handleSetFeeRateSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Layanan / Kategori *</label>
            <select id="fr-svc" onchange="syncFeeModalDefaults()" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="TW" ${targetSvc === 'TW' ? 'selected' : ''}>Terapi Wicara (TW)</option>
              <option value="SI" ${targetSvc === 'SI' ? 'selected' : ''}>Sensori Integrasi (SI)</option>
              <option value="OT" ${targetSvc === 'OT' ? 'selected' : ''}>Okupasi Terapi (OT)</option>
            </select>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Fee Sesi Selesai (Rp) *</label>
              <input type="number" id="fr-fee" required min="0" value="0" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Fee No-Show (Rp) *</label>
              <input type="number" id="fr-noshow" required min="0" value="0" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
          </div>
          ${tariffYearNote_()}
          <button type="submit" id="btn-save-fee-rate" class="rtc-touch-btn w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl">Simpan Fee Layanan</button>
        </form>
      `);
      syncFeeModalDefaults();
    }

    function syncFeeModalDefaults() {
      const svcCode = String((document.getElementById('fr-svc') && document.getElementById('fr-svc').value) || 'SI').toUpperCase();
      const feeInput = document.getElementById('fr-fee');
      const nsInput = document.getElementById('fr-noshow');
      const svcRates = Array.isArray(STATE.latestServiceRates) ? STATE.latestServiceRates : [];
      const found = svcRates.find(sr => String(sr.service_code || '').toUpperCase() === svcCode);
      if (feeInput) feeInput.value = found ? found.fee_per_session : 0;
      if (nsInput) {
        nsInput.value = found ? found.no_show_fee : 0;
        delete nsInput.dataset.touched;
        // V83: layanan baru -> fee no-show mengikuti fee sesi sampai diubah sendiri
        if (!found || !found.is_configured) {
          nsInput.oninput = function () { nsInput.dataset.touched = '1'; };
          if (feeInput) feeInput.oninput = function () { if (!nsInput.dataset.touched) nsInput.value = feeInput.value; };
        }
      }
    }

    async function handleSetFeeRateSubmit(e) {
      e.preventDefault();
      if (!(await confirmPastYear_())) return;
      const btn = document.getElementById('btn-save-fee-rate');
      if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
      const res = await callServer('setTherapistFeeRate', {
        token: STATE.token, year: STATE.tariffYear || '',
        employee_id: 'SERVICE_DEFAULT',
        service_code: String(document.getElementById('fr-svc').value || '').toUpperCase(),
        fee_per_session: document.getElementById('fr-fee').value,
        no_show_fee: document.getElementById('fr-noshow').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        await renderActiveTabContent();
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Simpan Fee Layanan'; }
        showToast((res && res.message) || 'Gagal menyimpan fee layanan.', 'error');
      }
    }

    async function handleDeleteFeeRate(opts, labelText) {
      if (!(await confirmDialog(`Hapus / nonaktifkan ${labelText || 'tarif fee ini'}?`))) return;
      const res = await callServer('deleteFeeRate', Object.assign({ token: STATE.token, year: STATE.tariffYear || '' }, opts || {}));
      if (res && res.success) {
        showToast(res.message, 'success');
        await renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menghapus tarif fee.', 'error');
      }
    }
    /**
     * ========================================================================
     * VIEW 6: TIM PEGAWAI, PENUGASAN LAYANAN & AUDIT LOG TERPUSAT
     * ========================================================================
     */
    // ===== V77.6: Tim & Audit ringkas — daftar pegawai = baris ringkas (detail & aksi setelah diketuk); audit log = panel lipat, dimuat hanya saat dibuka =====
    function employeeRowHtml_(emp, i) {
      const inactive = String(emp.status).toLowerCase() === 'inactive' || !emp.is_employee_active;
      const roleTxt = (emp.roles || []).map(r => String(r).toUpperCase()).join(' / ');
      return `
        <button type="button" onclick="openEmployeeDetail(${i})" class="rtc-prow ${inactive ? 'opacity-75' : ''}" aria-label="Buka detail ${escapeHtml(emp.full_name)}">
          ${avList_(emp.user_id, emp.full_name)}
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-bold text-slate-900 leading-snug rtc-clamp2">${escapeHtml(emp.full_name)}</span>
            <span class="flex flex-wrap items-center gap-x-2.5 text-[11px] text-slate-500"><span class="font-mono">${escapeHtml(emp.employee_code)}</span><span class="truncate">${escapeHtml(emp.position || roleTxt || '-')}</span></span>
            <span class="flex flex-wrap items-center gap-1 mt-1">${getStatusBadge(emp.status)}${roleTxt ? `<span class="rtc-chip rtc-chip-info">${escapeHtml(roleTxt)}</span>` : ''}</span>
          </span>
          <i data-lucide="chevron-right" class="w-4 h-4 text-slate-300 shrink-0"></i>
        </button>`;
    }
    function openEmployeeDetail(i) {
      const emp = (STATE.latestEmployees || [])[i];
      if (!emp) return;
      const isOwner = STATE.user.activeRole === 'owner';
      const isSelf = STATE.user && emp.user_id && STATE.user.id === emp.user_id;
      const isEmpInactive = String(emp.status).toLowerCase() === 'inactive' || !emp.is_employee_active;
      // V94: aktivasi ulang & reset password (data sudah dimuat bersama daftar, tanpa panggilan tambahan)
      const roles = emp.roles || [];
      const canAccount = !isSelf && !isEmpInactive && (isOwner || (!roles.includes('owner') && !roles.includes('admin')
        && (roles.includes('terapis') || (!emp.user_id && /terapis/i.test(emp.position || '')))));
      const isPending = !emp.user_id || String(emp.status).toLowerCase() === 'pending_activation';
      const reissueLabel = emp.user_id ? 'Buat Ulang Tautan/Token Aktivasi' : 'Buat Login & Token Aktivasi';
      openModal('Detail Pegawai', `
        <div class="space-y-3">
          <div class="flex items-center gap-3">
            ${avList_(emp.user_id, emp.full_name)}
            <div class="min-w-0">
              <div class="text-sm font-bold text-slate-900">${escapeHtml(emp.full_name)}</div>
              <div class="flex flex-wrap items-center gap-1.5 mt-0.5"><span class="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded-md bg-slate-100">${escapeHtml(emp.employee_code)}</span>${getStatusBadge(emp.status)}</div>
            </div>
          </div>
          <div class="text-xs text-slate-600 space-y-0.5 p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
            <div>Email: <strong class="break-all">${escapeHtml(emp.email || '-')}</strong></div>
            <div>HP/WA: <strong>${escapeHtml(emp.phone || '-')}</strong></div>
            <div>Peran: <strong>${escapeHtml((emp.roles || []).join(', ') || '-')}</strong></div>
            <div>Jabatan: <strong>${escapeHtml(emp.position || '-')}</strong></div>
            <div>Layanan Aktif: <strong>${escapeHtml(emp.active_service_name || '-')}</strong></div>
          </div>
          ${canAccount && isPending ? `
          <button type="button" id="btn-emp-reissue" onclick="handleReissueEmployeeActivation(${jsq(emp.employee_id)}, ${jsq(emp.full_name)}, ${jsq(reissueLabel)})" class="rtc-touch-btn w-full px-3 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold">${escapeHtml(reissueLabel)}</button>
          <p class="text-[11px] text-slate-500">${emp.user_id ? 'Pegawai menunggu aktivasi: terbitkan token baru (berlaku 72 jam); token lama tidak berlaku lagi.' : 'Pegawai belum punya login: buat login dan terbitkan token aktivasi.'}</p>` : ''}
          <div class="grid grid-cols-2 gap-2">
            ${canAccount && emp.user_id ? `
              <button type="button" onclick="openResetEmployeePasswordModal(${jsq(emp.employee_id)}, ${jsq(emp.full_name)}, ${jsq(emp.email)})" class="rtc-touch-btn px-2.5 py-2 border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold rounded-lg">Reset Password</button>` : ''}
            ${(isOwner || (emp.roles || []).includes('terapis')) ? `
              <button onclick="openEditEmployeeModal('${emp.employee_id}', ${jsq(emp.full_name)}, ${jsq(emp.phone || '')}, ${jsq(emp.position || '')}, ${jsq(emp.email || '')}, ${jsq((emp.roles || [])[0] || 'terapis')})" class="rtc-touch-btn px-2.5 py-2 border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-800 text-xs font-semibold rounded-lg">Edit Pegawai</button>` : ''}
            ${isOwner && emp.user_id ? `
              <button onclick="openChangeEmailModal('${emp.user_id}', ${jsq(emp.full_name)}, ${jsq(emp.email)})" class="px-2.5 py-2 border border-sky-200 bg-sky-50/70 hover:bg-sky-100 text-sky-800 text-xs font-semibold rounded-lg">Ubah Email</button>` : ''}
            ${(emp.roles || []).includes('terapis') ? `
              <button onclick="openChangeTherapistServiceModal('${emp.employee_id}', ${jsq(emp.full_name)})" class="px-2.5 py-2 border border-slate-200 hover:bg-slate-50 text-xs font-semibold rounded-lg">Ubah Layanan Aktif</button>` : ''}
            ${isOwner && !isSelf ? `
              <button onclick="closeModal(); handleToggleEmployeeStatus('${emp.employee_id}', ${jsq(emp.full_name)}, '${isEmpInactive ? 'active' : 'inactive'}')" class="px-2.5 py-2 border ${isEmpInactive ? 'border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100 text-emerald-800' : 'border-amber-200 bg-amber-50/70 hover:bg-amber-100 text-amber-800'} text-xs font-semibold rounded-lg">${isEmpInactive ? 'Aktifkan' : 'Nonaktifkan'}</button>
              <button onclick="closeModal(); handleDeleteEmployee('${emp.employee_id}', ${jsq(emp.full_name)}, ${jsq(emp.employee_code)})" class="px-2.5 py-2 border border-rose-200 bg-rose-50/70 hover:bg-rose-100 text-rose-700 text-xs font-semibold rounded-lg">Hapus</button>` : ''}
          </div>
        </div>`);
      refreshIcons();
      const mb = document.getElementById('modal-body');
      if (window.RTC_AVATAR && mb) RTC_AVATAR.hydrateList(mb);
    }
    async function handleReissueEmployeeActivation(employeeId, fullName, label) {
      const btn = document.getElementById('btn-emp-reissue');
      if (btn) { if (btn.disabled) return; btn.disabled = true; btn.textContent = 'Memproses...'; }
      let res = null;
      try { res = await callServer('regenerateEmployeeActivation', { token: STATE.token, employee_id: employeeId, send_email: true }); }
      catch (err) { res = { success: false, message: err && err.message }; }
      if (res && res.success) {
        if (STATE.cache && typeof STATE.cache.clear === 'function') STATE.cache.clear();
        showToast(res.message, 'success');
        showActivationResults_([res.data], 'Token Aktivasi Baru — ' + (fullName || ''));
        renderActiveTabContent();
      } else {
        if (btn) { btn.disabled = false; btn.textContent = label; }
        showToast((res && res.message) || 'Gagal menerbitkan token aktivasi.', 'error');
      }
    }
    function openResetEmployeePasswordModal(employeeId, fullName, email) {
      openModal('Reset Password Akun Pegawai', `
        <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 mb-3">
          Pegawai: <strong>${escapeHtml(fullName || '-')}</strong> (${escapeHtml(email || '-')}). Kosongkan password baru untuk membuat password sementara otomatis. Sesi login lama akan dikeluarkan.
        </div>
        <form onsubmit="handleResetEmployeePasswordSubmit(event, ${jsq(employeeId)})" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Password Baru (Opsional, min. 8 karakter)</label>
            <input type="text" id="reset-emp-password" minlength="8" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Kosongkan untuk generate otomatis" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200" />
          </div>
          <button type="submit" id="btn-emp-reset" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan & Reset Password</button>
        </form>`);
    }
    async function handleResetEmployeePasswordSubmit(e, employeeId) {
      e.preventDefault();
      const btn = document.getElementById('btn-emp-reset');
      if (btn) { if (btn.disabled) return; btn.disabled = true; btn.textContent = 'Memproses...'; }
      let res = null;
      try { res = await callServer('resetEmployeePassword', { token: STATE.token, employee_id: employeeId, new_password: document.getElementById('reset-emp-password').value.trim() }); }
      catch (err) { res = { success: false, message: err && err.message }; }
      if (res && res.success) {
        showToast(res.message, 'success');
        openModal('Password Baru Akun Pegawai', `
          <div class="space-y-3 text-xs text-slate-700">
            <p>Password untuk <strong class="break-all">${escapeHtml((res.data && res.data.email) || '')}</strong> telah diperbarui dan akun aktif.</p>
            <div class="p-3 rounded-xl bg-slate-100 border border-slate-200 font-mono text-sm font-bold text-slate-900 select-all break-all">${escapeHtml((res.data && res.data.temp_password) || '')}</div>
            <button type="button" onclick="copyText_(${jsq((res.data && res.data.temp_password) || '')})" class="rtc-touch-btn w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700">Salin Password</button>
            <p class="text-[11px] text-slate-500">Sampaikan secara aman. Password hanya ditampilkan sekarang.</p>
          </div>`);
        renderActiveTabContent();
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Simpan & Reset Password'; }
        showToast((res && res.message) || 'Gagal mereset password pegawai.', 'error');
      }
    }
    function toggleAuditPanel() {
      STATE.auditOpen = !STATE.auditOpen;
      renderActiveTabContent();
    }

    async function renderTeamAndAuditView(container) {
      const isOwner = STATE.user.activeRole === 'owner';
      const eState = STATE.pagination.employees;
      const aState = STATE.pagination.audit;
      const auditOpen = !!(isOwner && STATE.auditOpen);
      const __seq = bumpSeq('team');
      // Pegawai dimuat langsung; audit log HANYA dimuat bila panelnya dibuka (menghemat 1 panggilan server tiap buka menu)
      const [empRes, audRes] = await Promise.all([
        callServer('getUsersAndEmployees', { token: STATE.token, page: eState.page, limit: eState.limit, search: eState.search }),
        auditOpen ? callServer('getAuditLogs', { token: STATE.token, page: aState.page, limit: aState.limit, search: aState.search }).catch(() => null) : Promise.resolve(null)
      ]);
      if (staleSeq('team', __seq) || STATE.activeTab !== 'team') return;
      const employees = (empRes && empRes.success && empRes.data && Array.isArray(empRes.data.rows)) ? empRes.data.rows : [];
      STATE.latestEmployees = employees;
      const empPag = (empRes && empRes.data && empRes.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };

      let auditHtml = '';
      if (isOwner) {
        let body = '';
        if (auditOpen) {
          const logs = (audRes && audRes.success && audRes.data && Array.isArray(audRes.data.rows)) ? audRes.data.rows : [];
          const audPag = (audRes && audRes.data && audRes.data.pagination) || { page: 1, totalPages: 1, total: 0, hasPrevPage: false, hasNextPage: false };
          body = `
            <div class="px-3 pb-3">
              <input type="text" id="search-audit-input" value="${escapeHtml(aState.search)}" placeholder="Cari modul, aksi, atau peran..." inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="none"
                class="w-full mb-2 px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:border-sky-600" />
              <div class="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                ${logs.length === 0 ? '<div class="py-4 text-center text-xs text-slate-400">Tidak ada log ditemukan.</div>' : logs.map(l => `
                  <div class="py-2 text-xs">
                    <div class="font-bold text-slate-800 truncate">${escapeHtml(l.action)}</div>
                    <div class="text-[11px] text-slate-500 truncate">[${escapeHtml(l.module)}] ${escapeHtml(l.actor_role)} • <span class="font-mono text-slate-400">${escapeHtml(fmtWibShort_(l.created_at))}</span></div>
                  </div>`).join('')}
              </div>
              ${renderPager(audPag, 'changeAuditPage', 'log')}
            </div>`;
        }
        auditHtml = `
          <div class="saas-card mt-3 overflow-hidden">
            <button type="button" onclick="toggleAuditPanel()" class="rtc-prow" aria-expanded="${auditOpen ? 'true' : 'false'}">
              <span class="rtc-avatar" aria-hidden="true"><i data-lucide="shield-check" class="w-4 h-4"></i></span>
              <span class="min-w-0 flex-1">
                <span class="block text-sm font-bold text-slate-900">Audit Log Terpusat</span>
                <span class="block text-[11px] text-slate-500">Khusus Owner • ${auditOpen ? 'ketuk untuk menutup' : 'ketuk untuk membuka'}</span>
              </span>
              <i data-lucide="${auditOpen ? 'chevron-up' : 'chevron-down'}" class="w-4 h-4 text-slate-300 shrink-0"></i>
            </button>
            ${body}
          </div>`;
      }

      container.innerHTML = `
        <div class="flex flex-row items-center justify-between gap-2 mb-3">
          <div>
            <h1 class="text-base sm:text-lg font-bold text-slate-900">Manajemen Pegawai & Penugasan Layanan</h1>
            <p class="hidden lg:block text-xs text-slate-500">Acuan akun terapis berdasarkan Jabatan (Terapis Okupasi langsung menangani layanan SI & OT sekaligus)</p>
          </div>
          <button onclick="openNewEmployeeModal()" class="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-slate-900 text-white text-xs font-semibold rounded-xl">
            <i data-lucide="user-plus" class="w-4 h-4"></i>
            <span>Tambah Pegawai</span>
          </button>
        </div>

        <div class="saas-card p-3 mb-3">
          <div class="relative">
            <i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3 top-3"></i>
            <input type="text" id="search-emp-input" value="${escapeHtml(eState.search)}" placeholder="Cari nama, email, atau kode pegawai..." inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="none"
              class="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-200 focus:outline-none focus:border-sky-600" />
          </div>
        </div>

        ${employees.length === 0
          ? '<div class="saas-card p-8 text-center text-xs text-slate-500">Tidak ada pegawai ditemukan.</div>'
          : `<div class="saas-card overflow-hidden rtc-plist">${employees.map((emp, i) => employeeRowHtml_(emp, i)).join('')}</div>`}

        ${renderPager(empPag, 'changeEmployeePage', 'pegawai')}

        ${auditHtml}
      `;
      refreshIcons();
      if (window.RTC_AVATAR) RTC_AVATAR.hydrateList(container);   // V77: foto/avatar pegawai (miniatur, 1 panggilan)

      const wireSearch = (id, st, key) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', debounce(async e => {
          STATE.pagination[st].search = e.target.value;
          STATE.pagination[st].page = 1;
          const restore = snapshotFocus();
          await renderTeamAndAuditView(container);
          refreshIcons();
          restore();
        }, 170));
      };
      wireSearch('search-emp-input', 'employees');
      wireSearch('search-audit-input', 'audit');
    }

    function changeEmployeePage(p) {
      STATE.pagination.employees.page = Math.max(1, parseInt(p, 10) || 1);
      renderActiveTabContent();
    }
    function changeAuditPage(p) {
      STATE.pagination.audit.page = Math.max(1, parseInt(p, 10) || 1);
      renderActiveTabContent();
    }

    function syncEmployeeAccountFormFields_(prefix, changedSource) {
      const roleSel = document.getElementById(prefix + 'role');
      const posSel = document.getElementById(prefix + 'pos');
      const svcSel = document.getElementById(prefix + 'svc');
      const svcHint = document.getElementById(prefix + 'svc-hint');
      if (!roleSel || !posSel || !svcSel) return;

      const roleVal = roleSel.value;
      let posVal = String(posSel.value || '');

      if (changedSource === 'role') {
        if (roleVal === 'owner') posSel.value = 'Supervisor / Owner RTC';
        else if (roleVal === 'admin') posSel.value = 'Admin Klinik';
        else if (roleVal === 'terapis' && (posVal === 'Supervisor / Owner RTC' || posVal === 'Admin Klinik' || !posVal)) {
          posSel.value = 'Terapis Wicara';
        }
      } else if (changedSource === 'position') {
        if (posVal === 'Supervisor / Owner RTC' && roleSel.querySelector('option[value="owner"]')) {
          roleSel.value = 'owner';
        } else if (posVal === 'Admin Klinik' && roleSel.querySelector('option[value="admin"]')) {
          roleSel.value = 'admin';
        } else if (posVal === 'Terapis Wicara' || posVal === 'Terapis Okupasi') {
          roleSel.value = 'terapis';
        }
      }

      posVal = String(posSel.value || '');
      const finalRole = roleSel.value;
      const isOkupasi = posVal.toLowerCase().includes('okupasi');
      const isWicara = posVal.toLowerCase().includes('wicara');
      const isTherapistCtx = (finalRole === 'terapis' || isOkupasi || isWicara);

      if (!isTherapistCtx) {
        svcSel.innerHTML = '<option value="">-- Tidak Berlaku (Non-Terapis) --</option>';
        svcSel.disabled = true;
        svcSel.classList.add('opacity-60', 'bg-slate-50');
        if (svcHint) svcHint.textContent = 'Layanan klinis hanya aktif untuk akun dengan jabatan Terapis.';
      } else if (isOkupasi) {
        svcSel.disabled = false;
        svcSel.classList.remove('opacity-60', 'bg-slate-50');
        svcSel.innerHTML = '<option value="SI_OT" selected>Sensori Integrasi (SI) & Okupasi Terapi (OT) — Aktif Sekaligus</option>';
        svcSel.value = 'SI_OT';
        if (svcHint) svcHint.textContent = 'Opsi A Aktif: Jabatan Terapis Okupasi otomatis dapat ditugaskan pada enrollment SI maupun OT sekaligus.';
      } else if (isWicara) {
        svcSel.disabled = false;
        svcSel.classList.remove('opacity-60', 'bg-slate-50');
        svcSel.innerHTML = '<option value="TW" selected>Terapi Wicara (TW)</option>';
        svcSel.value = 'TW';
        if (svcHint) svcHint.textContent = 'Jabatan Terapis Wicara otomatis terhubung ke layanan Terapi Wicara (TW).';
      } else {
        svcSel.disabled = false;
        svcSel.classList.remove('opacity-60', 'bg-slate-50');
        svcSel.innerHTML = `
          <option value="TW">Terapi Wicara (TW)</option>
          <option value="SI_OT">Sensori Integrasi (SI) & Okupasi Terapi (OT)</option>
        `;
        if (svcHint) svcHint.textContent = 'Pilih layanan klinis sesuai jabatan pegawai.';
      }
    }

    function openNewEmployeeModal() {
      const isOwner = STATE.user.activeRole === 'owner';
      openModal('Buat Akun Pegawai Baru (Tanpa Password Default)', `
        <form onsubmit="handleCreateEmployeeSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">1. Nama Lengkap & Gelar *</label>
            <input type="text" id="emp-name" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">2. Email Login *</label>
              <input type="email" id="emp-email" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">3. No. HP (08...) *</label>
              <input type="tel" id="emp-phone" required class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">4. Peran Akun *</label>
              <select id="emp-role" onchange="syncEmployeeAccountFormFields_('emp-', 'role')" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
                <option value="terapis">Terapis Klinis</option>
                ${isOwner ? '<option value="admin">Admin Klinik</option><option value="owner">Supervisor / Owner</option>' : ''}
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">5. Jabatan / Posisi (Pilih Dahulu) *</label>
              <select id="emp-pos" required onchange="syncEmployeeAccountFormFields_('emp-', 'position')" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
                ${buildPositionOptionsHtml('Terapis Wicara')}
              </select>
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">6. Layanan Aktif (Otomatis Mengikuti Jabatan)</label>
            <select id="emp-svc" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="TW">Terapi Wicara (TW)</option>
            </select>
            <p id="emp-svc-hint" class="text-[10px] text-slate-500 mt-1">Terapis Okupasi otomatis dapat menangani layanan Sensori Integrasi (SI) dan Okupasi Terapi (OT) sekaligus.</p>
          </div>
          <button type="submit" class="rtc-touch-btn w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Buat Akun & Kirim Token Aktivasi</button>
        </form>
      `);
      syncEmployeeAccountFormFields_('emp-', 'role');
    }

    async function handleCreateEmployeeSubmit(e) {
      e.preventDefault();
      const res = await callServer('createEmployeeAccount', {
        token: STATE.token,
        full_name: document.getElementById('emp-name').value,
        email: document.getElementById('emp-email').value,
        phone: document.getElementById('emp-phone').value,
        role_code: document.getElementById('emp-role').value,
        service_code: document.getElementById('emp-svc').value,
        position: document.getElementById('emp-pos').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal membuat akun pegawai.', 'error');
      }
    }

    function openChangeTherapistServiceModal(employeeId, fullName) {
      openModal(`Ubah Penugasan Layanan — ${fullName}`, `
        <form onsubmit="handleChangeTherapistServiceSubmit(event, '${employeeId}')" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Layanan Aktif Baru *</label>
            <select id="chg-svc" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">
              <option value="TW">Terapi Wicara (TW)</option>
              <option value="SI">Sensori Integrasi (SI)</option>
              <option value="OT">Okupasi Terapi (OT)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Catatan Perubahan</label>
            <input type="text" id="chg-notes" value="Penyesuaian penugasan layanan aktif" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Penugasan Layanan</button>
        </form>
      `);
    }

    async function handleChangeTherapistServiceSubmit(e, employeeId) {
      e.preventDefault();
      const res = await callServer('assignTherapistService', {
        token: STATE.token,
        employee_id: employeeId,
        service_code: document.getElementById('chg-svc').value,
        notes: document.getElementById('chg-notes').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal mengubah layanan.', 'error');
      }
    }

const RTC_STANDARD_POSITIONS = [
      'Supervisor / Owner RTC',
      'Admin Klinik',
      'Terapis Wicara',
      'Terapis Okupasi'
    ];

    function buildPositionOptionsHtml(selectedVal) {
      const current = String(selectedVal || '').trim();
      const opts = RTC_STANDARD_POSITIONS.slice();
      if (current && !opts.some(o => o.toLowerCase() === current.toLowerCase())) {
        opts.unshift(current);
      }
      return opts.map(pos => {
        const isSel = current.toLowerCase() === pos.toLowerCase() ? 'selected' : '';
        return `<option value="${escapeHtml(pos)}" ${isSel}>${escapeHtml(pos)}</option>`;
      }).join('');
    }

    function openEditEmployeeModal(empOrId, fullName, phone, position, email, roleCode) {
      const emp = (empOrId && typeof empOrId === 'object') ? empOrId : {
        employee_id: empOrId,
        full_name: fullName,
        phone: phone,
        position: position,
        email: email || '',
        roles: roleCode ? [roleCode] : ['terapis']
      };
      const isOwner = STATE.user.activeRole === 'owner';
      const primaryRole = Array.isArray(emp.roles) && emp.roles.includes('owner') ? 'owner'
        : (Array.isArray(emp.roles) && emp.roles.includes('admin') ? 'admin' : 'terapis');

      openModal(`Edit Akun Pegawai — ${emp.full_name}`, `
        <form onsubmit="handleEditEmployeeSubmit(event, '${emp.employee_id}')" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">1. Nama Lengkap & Gelar *</label>
            <input type="text" id="edit-emp-name" required value="${escapeHtml(emp.full_name)}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">2. Email Login *</label>
              <input type="email" id="edit-emp-email" required value="${escapeHtml(emp.email || '')}" ${isOwner ? '' : 'readonly'} class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 ${isOwner ? '' : 'bg-slate-50 text-slate-500'}" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">3. No. HP (08...) *</label>
              <input type="tel" id="edit-emp-phone" required value="${escapeHtml(emp.phone || '')}" placeholder="08..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">4. Peran Akun *</label>
              <select id="edit-emp-role" onchange="syncEmployeeAccountFormFields_('edit-emp-', 'role')" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
                <option value="terapis" ${primaryRole === 'terapis' ? 'selected' : ''}>Terapis Klinis</option>
                ${isOwner ? `
                  <option value="admin" ${primaryRole === 'admin' ? 'selected' : ''}>Admin Klinik</option>
                  <option value="owner" ${primaryRole === 'owner' ? 'selected' : ''}>Supervisor / Owner</option>
                ` : ''}
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">5. Jabatan / Posisi (Pilih Dahulu) *</label>
              <select id="edit-emp-pos" required onchange="syncEmployeeAccountFormFields_('edit-emp-', 'position')" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
                ${buildPositionOptionsHtml(emp.position)}
              </select>
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">6. Layanan Aktif (Otomatis Mengikuti Jabatan)</label>
            <select id="edit-emp-svc" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
              <option value="TW">Terapi Wicara (TW)</option>
            </select>
            <p id="edit-emp-svc-hint" class="text-[10px] text-slate-500 mt-1">Terapis Okupasi otomatis dapat menangani layanan Sensori Integrasi (SI) dan Okupasi Terapi (OT) sekaligus.</p>
          </div>
          <button type="submit" class="rtc-touch-btn w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl">Simpan Perubahan Pegawai</button>
        </form>
      `);
      syncEmployeeAccountFormFields_('edit-emp-', 'init');
    }

    async function handleEditEmployeeSubmit(e, employeeId) {
      e.preventDefault();
      const res = await callServer('updateEmployeeProfile', {
        token: STATE.token,
        employee_id: employeeId,
        full_name: document.getElementById('edit-emp-name').value,
        email: document.getElementById('edit-emp-email').value,
        phone: document.getElementById('edit-emp-phone').value,
        role_code: document.getElementById('edit-emp-role').value,
        position: document.getElementById('edit-emp-pos').value,
        service_code: document.getElementById('edit-emp-svc').value
      });
      if (res && res.success) {
        if (STATE.user && STATE.user.employeeId === employeeId && res.data && res.data.full_name) {
          STATE.user.displayName = res.data.full_name;
        }
        closeModal();
        showToast(res.message, 'success');
        renderMainShell();
      } else {
        showToast((res && res.message) || 'Gagal memperbarui data pegawai.', 'error');
      }
    }

    async function handleToggleEmployeeStatus(employeeId, fullName, targetStatus) {
      const actionLabel = targetStatus === 'inactive' ? 'menonaktifkan' : 'mengaktifkan kembali';
      if (!(await confirmDialog(`Apakah Anda yakin ingin ${actionLabel} pegawai "${fullName}"?`))) {
        return;
      }
      const res = await callServer('toggleEmployeeStatus', {
        token: STATE.token,
        employee_id: employeeId,
        status: targetStatus
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal mengubah status pegawai.', 'error');
      }
    }

    async function handleDeleteEmployee(employeeId, fullName, empCode) {
      if (!(await confirmDialog(`PERINGATAN: Hapus data pegawai "${fullName}" (${empCode})?\nAkun login pegawai akan dicabut secara permanen, sementara histori transaksi & rekam medis tetap aman.`))) {
        return;
      }
      const res = await callServer('deleteEmployeeRecord', {
        token: STATE.token,
        employee_id: employeeId
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal menghapus data pegawai.', 'error');
      }
    }

    function openChangeEmailModal(userId, fullName, currentEmail) {
      openModal(`Ubah Alamat Email — ${fullName}`, `
        <form onsubmit="handleChangeEmailSubmit(event, '${userId}')" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Email Saat Ini</label>
            <input type="text" disabled value="${escapeHtml(currentEmail)}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-slate-50 text-slate-500" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Alamat Email Baru *</label>
            <input type="email" id="chg-new-email" required placeholder="owner.baru@domain.com" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <button type="submit" class="w-full py-2.5 bg-slate-900 text-white text-xs font-semibold rounded-xl">Simpan Email Baru</button>
        </form>
      `);
    }

    async function handleChangeEmailSubmit(e, userId) {
      e.preventDefault();
      const res = await callServer('updateOwnerEmail', {
        token: STATE.token,
        user_id: userId,
        new_email: document.getElementById('chg-new-email').value
      });
      if (res && res.success) {
        if (STATE.user && STATE.user.id === userId && res.data && res.data.new_email) {
          STATE.user.email = res.data.new_email;
        }
        closeModal();
        showToast(res.message, 'success');
        renderActiveTabContent();
      } else {
        showToast((res && res.message) || 'Gagal mengubah email.', 'error');
      }
    }

    function openChangePasswordModal() {
      const emailText = (STATE.user && STATE.user.email) ? STATE.user.email : '';
      openModal('Ubah Kata Sandi Akun', `
        <form onsubmit="handleChangePasswordSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Akun Aktif</label>
            <input type="text" disabled value="${escapeHtml(emailText)}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-slate-50 text-slate-500" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Kata Sandi Saat Ini *</label>
            <input type="password" id="chg-curr-pass" required placeholder="Masukkan kata sandi aktif" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:border-sky-600" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Kata Sandi Baru (Min. 8 karakter) *</label>
            <input type="password" id="chg-new-pass" required minlength="8" placeholder="Minimal 8 karakter" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:border-sky-600" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Konfirmasi Kata Sandi Baru *</label>
            <input type="password" id="chg-conf-pass" required minlength="8" placeholder="Ulangi kata sandi baru" class="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:border-sky-600" />
          </div>
          <button type="submit" id="btn-chg-pass" class="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl">Simpan Kata Sandi Baru</button>
        </form>
      `);
    }

    async function handleChangePasswordSubmit(e) {
      e.preventDefault();
      const currPwd = document.getElementById('chg-curr-pass').value;
      const newPwd = document.getElementById('chg-new-pass').value;
      const confPwd = document.getElementById('chg-conf-pass').value;

      if (newPwd.length < 8) {
        return showToast('Kata sandi baru minimal 8 karakter.', 'error');
      }
      if (newPwd !== confPwd) {
        return showToast('Konfirmasi kata sandi baru tidak cocok.', 'error');
      }

      const btn = document.getElementById('btn-chg-pass');
      btn.disabled = true;
      btn.textContent = 'Menyimpan...';

      try {
        const res = await callServer('changeOwnPassword', {
          token: STATE.token,
          current_password: currPwd,
          new_password: newPwd,
          confirm_password: confPwd
        });
        if (res && res.success) {
          closeModal();
          showToast(res.message || 'Kata sandi berhasil diperbarui.', 'success');
        } else {
          showToast((res && res.message) || 'Gagal mengubah kata sandi.', 'error');
          btn.disabled = false;
          btn.textContent = 'Simpan Kata Sandi Baru';
        }
      } catch (err) {
        showToast('Terjadi kesalahan koneksi server.', 'error');
        btn.disabled = false;
        btn.textContent = 'Simpan Kata Sandi Baru';
      }
    }

    window.addEventListener('resize', () => {
      window.requestAnimationFrame(syncViewportAdaptation);
    });
    window.addEventListener('orientationchange', () => {
      setTimeout(syncViewportAdaptation, 150);
    });

    // Boot aplikasi
    window.addEventListener('DOMContentLoaded', initApp);
  
    /**
     * ========================================================================
     * V68 — FEE & TARIF (ADMIN 3 KOMPONEN, SORTIR BULAN), PENGELUARAN RTC,
     *       DASHBOARD CASH FLOW & PEMBUKUAN (EXCEL / PDF)
     * ========================================================================
     */
    const MONTHS_ID_FULL_ = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const MONTHS_ID_SHORT_ = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

    function ymLabel_(ym) {
      const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
      return m ? MONTHS_ID_FULL_[Math.max(0, Math.min(11, parseInt(m[2], 10) - 1))] + ' ' + m[1] : String(ym || '-');
    }
    function todayLocal_() {
      const d = new Date();
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function fmtCompact_(n) {
      const v = Number(n) || 0, a = Math.abs(v), sg = v < 0 ? '-' : '';
      if (a >= 1e9) return sg + (a / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace('.', ',') + ' M';
      if (a >= 1e6) return sg + (a / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace('.', ',') + ' jt';
      if (a >= 1e3) return sg + Math.round(a / 1e3) + ' rb';
      return sg + Math.round(a);
    }
    function pct_(part, whole) { return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0; }
    function fmtPct_(v) { return String(v).replace('.', ',') + '%'; }
    function durLabel_(min) {
      min = Number(min) || 0;
      if (min <= 0) return '-';
      const h = Math.floor(min / 60), m = min % 60;
      return h + 'j' + (m ? String(m).padStart(2, '0') : '');
    }
    function dayLabel_(iso) {
      const d = new Date(iso + 'T00:00:00');
      if (isNaN(d.getTime())) return iso;
      return ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'][d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS_ID_SHORT_[d.getMonth()] + ' ' + d.getFullYear();
    }

    /* ---------- Unduh berkas (blob) — aman untuk iframe Apps Script / iOS ---------- */
    function offerDownload_(hostId, blob, filename, label) {
      const host = document.getElementById(hostId);
      const url = URL.createObjectURL(blob);
      if (!host) { window.open(url, '_blank'); return; }
      host.innerHTML = '';
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.target = '_blank'; a.rel = 'noopener';
      a.className = 'inline-flex items-center px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold';
      a.textContent = label || 'Buka / Simpan berkas';
      host.appendChild(a);
      showToast('Berkas siap. Ketuk "' + (label || 'Buka / Simpan berkas') + '".', 'success');
    }
    function loadXlsx_() {
      if (window.XLSX) return Promise.resolve(window.XLSX);
      if (STATE._xlsxPromise) return STATE._xlsxPromise;
      const urls = [
        'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
        'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
      ];
      STATE._xlsxPromise = new Promise(function (resolve, reject) {
        let i = 0;
        (function next() {
          if (i >= urls.length) { STATE._xlsxPromise = null; return reject(new Error('Pustaka Excel gagal dimuat.')); }
          const sc = document.createElement('script');
          sc.src = urls[i++]; sc.async = true;
          sc.onload = function () { window.XLSX ? resolve(window.XLSX) : next(); };
          sc.onerror = function () { sc.remove(); next(); };
          document.head.appendChild(sc);
        })();
      });
      return STATE._xlsxPromise;
    }

    /* =====================================================================
     * A. FEE LAYANAN (TW, SI, OT) & ADMIN
     * ===================================================================== */
    /* =====================================================================
     * V69. TARIF & FEE PER TAHUN (histori otomatis; tahun baru muncul sendiri)
     * ===================================================================== */
    function tariffCurYear_() { const ys = STATE.tariffYears || []; return ys.length ? String(ys[0]) : String(new Date().getFullYear()); }
    function tariffIsPast_() { return !!STATE.tariffYear && String(STATE.tariffYear) !== tariffCurYear_(); }
    function applyTariffYearRates_() {
      const d = STATE.feeReportData || {};
      const y = String(STATE.tariffYear || tariffCurYear_());
      STATE.latestServiceRates = (d.serviceRatesByYear && d.serviceRatesByYear[y]) || d.serviceRates || [];
      STATE.latestAdminRates = (d.adminRatesByYear && d.adminRatesByYear[y]) || d.adminRates || [];
      STATE.feePeriods = Array.isArray(d.periods) ? d.periods : [];
    }
    function tariffYearBarHtml_() {
      const ys = STATE.tariffYears && STATE.tariffYears.length ? STATE.tariffYears : [tariffCurYear_()];
      const y = String(STATE.tariffYear || ys[0]);
      const past = tariffIsPast_();
      const opts = ys.map(v => `<option value="${escapeHtml(v)}" ${String(v) === y ? 'selected' : ''}>Tahun ${escapeHtml(v)}${String(v) === ys[0] ? ' (berjalan)' : ''}</option>`).join('');
      return `
        <div class="saas-card p-3 sm:p-4 mt-3 ${past ? 'border-amber-300 bg-amber-50/40' : ''}">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div class="min-w-0">
              <h2 class="text-sm font-bold text-slate-900">Tarif & Fee per Tahun</h2>
              <p class="text-[11px] text-slate-500">Setiap tarif & fee tersimpan per tahun. Mengubah tarif di satu tahun <strong>tidak mengubah</strong> tahun lain. Tahun baru ditambahkan otomatis dengan menyalin tarif tahun sebelumnya.</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              ${past ? '<span class="px-2 py-1 rounded-lg bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold">HISTORI</span>' : '<span class="px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">BERLAKU</span>'}
              <select onchange="setTariffYear(this.value)" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800" aria-label="Pilih tahun tarif">${opts}</select>
            </div>
          </div>
          ${past ? `<p class="mt-2 text-[11px] text-amber-800">Anda melihat histori tahun ${escapeHtml(y)}. Perubahan di sini hanya berlaku untuk tahun ${escapeHtml(y)} (koreksi); penghapusan hanya dapat dilakukan pada tahun berjalan.</p>` : ''}
        </div>`;
    }
    async function setTariffYear(y) { STATE.tariffYear = String(y); await renderActiveTabContent(); }
    function tariffHistoryLine_(history) {
      const list = (Array.isArray(history) ? history : []).filter(h => !h.removed);
      if (list.length < 2) return '';
      return '<div class="text-[10px] text-slate-400 mt-0.5">Riwayat: ' + list.map(h => escapeHtml(h.year) + ' ' + formatRupiah(h.amount !== undefined ? h.amount : h.price)).join(' • ') + '</div>';
    }
    function feeHistoryLine_(kind, key) {
      const d = STATE.feeReportData || {};
      const ys = STATE.tariffYears || [];
      const parts = [];
      ys.slice().reverse().forEach(y => {
        if (kind === 'svc') {
          const r = ((d.serviceRatesByYear || {})[y] || []).find(x => x.service_code === key);
          if (r && r.is_configured) parts.push(y + ' ' + formatRupiah(r.fee_per_session));
        } else {
          const r = ((d.adminRatesByYear || {})[y] || []).find(x => x.employee_id === key);
          if (r && r.is_configured) parts.push(y + ' ' + formatRupiah(r.base_salary));
        }
      });
      return parts.length > 1 ? '<div class="text-[10px] text-slate-400 mt-0.5">Riwayat' + (kind === 'svc' ? ' fee sesi' : ' gaji pokok') + ': ' + parts.map(escapeHtml).join(' • ') + '</div>' : '';
    }
    async function confirmPastYear_() {
      if (!tariffIsPast_()) return true;
      return await confirmDialog('Anda mengubah HISTORI tahun ' + STATE.tariffYear + '. Perubahan hanya berlaku untuk tahun ' + STATE.tariffYear + ' (tahun lain tidak berubah); tagihan & pembelian yang sudah terbit tidak berubah, sedangkan fee terapis/admin tahun tersebut dihitung ulang. Lanjutkan?');
    }
    function tariffYearNote_() {
      const y = escapeHtml(String(STATE.tariffYear || tariffCurYear_()));
      return `<p class="text-[11px] font-semibold ${tariffIsPast_() ? 'text-amber-700' : 'text-sky-700'}">Berlaku untuk tahun ${y}. Tahun lain tidak ikut berubah.</p>`;
    }

    function feeLayananInnerHtml_() {
      const rates = Array.isArray(STATE.latestServiceRates) ? STATE.latestServiceRates : [];
      const admins = Array.isArray(STATE.latestAdminRates) ? STATE.latestAdminRates : [];
      const freeH = Number(STATE.feeOvertimeFreeHours || 5);
      const svcRows = rates.map(sr => `
        <div class="py-2 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-800 text-[10px] font-bold">${escapeHtml(sr.service_code)}</span>
              <span class="text-xs font-semibold text-slate-900">${escapeHtml(sr.service_name)}</span>
              ${sr.is_configured ? '' : '<span class="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-semibold">Belum diatur</span>'}
            </div>
            <div class="text-[11px] text-slate-500 mt-0.5">Sesi <strong class="text-slate-800">${formatRupiah(sr.fee_per_session)}</strong> • No-Show <strong class="text-amber-700">${formatRupiah(sr.no_show_fee)}</strong></div>
            ${feeHistoryLine_('svc', sr.service_code)}
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button onclick="openSetFeeRateModal('', ${jsq(sr.service_code)})" class="px-2.5 py-1 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold rounded-lg">Edit</button>
            ${(sr.is_configured && !tariffIsPast_()) ? `<button onclick="handleDeleteFeeRate({ service_code: ${jsq(sr.service_code)}, rate_id: ${jsq(sr.rate_id || '')} }, ${jsq('Tarif Layanan ' + sr.service_code)})" class="px-2.5 py-1 border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold rounded-lg">Hapus</button>` : ''}
          </div>
        </div>`).join('');
      const adminRows = admins.length === 0
        ? '<div class="py-2 text-[11px] text-slate-400">Belum ada pegawai berstatus Admin. Tambahkan di menu Tim & Audit.</div>'
        : admins.map(a => `
        <div class="py-2 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-bold">ADMIN</span>
              <span class="text-xs font-semibold text-slate-900">${escapeHtml(a.full_name)}</span>
              ${a.is_configured ? '' : '<span class="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-semibold">Belum diatur</span>'}
            </div>
            <div class="text-[11px] text-slate-500 mt-0.5">Gaji Pokok <strong class="text-slate-800">${formatRupiah(a.base_salary)}</strong>/bulan • Kehadiran Weekday <strong class="text-slate-800">${formatRupiah(a.attendance_fee)}</strong>/hari • Weekend <strong class="text-slate-800">${formatRupiah(a.attendance_fee_weekend !== undefined ? a.attendance_fee_weekend : a.attendance_fee)}</strong>/hari • Libur Nasional <strong class="text-slate-800">${formatRupiah(a.attendance_fee_holiday || 0)}</strong>/hari • Over Time <strong class="text-amber-700">${formatRupiah(a.overtime_fee)}</strong>/jam</div>
            ${feeHistoryLine_('adm', a.employee_id)}
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button onclick="openAdminCompModal(${jsq(a.employee_id)})" class="px-2.5 py-1 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold rounded-lg">${a.is_configured ? 'Edit' : 'Atur'}</button>
            ${(a.is_configured && !tariffIsPast_()) ? `<button onclick="handleDeleteFeeRate({ service_code: 'ADMIN', employee_id: ${jsq(a.employee_id)}, rate_id: ${jsq(a.rate_id || '')} }, ${jsq('Gaji Admin ' + a.full_name)})" class="px-2.5 py-1 border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold rounded-lg">Hapus</button>` : ''}
          </div>
        </div>`).join('');
      return `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <div>
            <h2 class="text-sm font-bold text-slate-900">Fee Layanan (TW, SI, OT) & Admin <span class="text-slate-400 font-semibold">• ${escapeHtml(String(STATE.tariffYear || ''))}</span></h2>
            <p class="hidden lg:block text-[11px] text-slate-500">Fee layanan TW, SI, OT serta Gaji Pokok, Kehadiran & Over Time Admin ditetapkan Owner (dapat diedit atau dihapus). Kehadiran & jam kerja admin dihitung otomatis dari layanan yang diselesaikan; lembur mulai jam kerja ke-${freeH + 1}.</p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button onclick="openSetFeeRateModal('', 'SI')" class="rtc-touch-btn px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg">+ Fee Layanan</button>
            <button onclick="openAdminCompModal('')" class="rtc-touch-btn px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg">+ Gaji Admin</button>
          </div>
        </div>
        <div class="divide-y divide-slate-100 border-t border-slate-100">${svcRows}${adminRows}</div>`;
    }

    async function openAdminCompModal(preselectedEmpId) {
      const admins = Array.isArray(STATE.latestAdminRates) ? STATE.latestAdminRates : [];
      const freeH = Number(STATE.feeOvertimeFreeHours || 5);
      const options = admins.map(t => `<option value="${escapeHtml(t.employee_id)}" ${preselectedEmpId && t.employee_id === preselectedEmpId ? 'selected' : ''}>${escapeHtml(t.full_name)}</option>`).join('');
      openModal('Atur Gaji Admin', admins.length === 0
        ? '<p class="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">Belum ada pegawai berstatus Admin. Tambahkan pegawai dengan peran Admin di menu Tim & Audit.</p>'
        : `
        <form onsubmit="handleAdminCompSubmit(event)" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Pilih Pegawai Admin *</label>
            <select id="ac-emp" onchange="syncAdminCompDefaults_()" required data-live-search="Ketik nama admin untuk mencari..." class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">${options}</select>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Gaji Pokok / bulan (Rp) *</label>
              <input type="number" inputmode="numeric" id="ac-base" required min="0" value="0" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Kehadiran Weekday / hari (Rp) *</label>
              <input type="number" inputmode="numeric" id="ac-att" required min="0" value="0" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
              <p class="text-[10px] text-slate-500 mt-0.5">Senin–Jumat</p>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Kehadiran Weekend / hari (Rp) *</label>
              <input type="number" inputmode="numeric" id="ac-att-we" required min="0" value="0" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
              <p class="text-[10px] text-slate-500 mt-0.5">Sabtu–Minggu</p>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Kehadiran Libur Nasional / hari (Rp)</label>
              <input type="number" inputmode="numeric" id="ac-att-hol" min="0" placeholder="Kosong = sama dengan Weekend" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
              <p class="text-[10px] text-slate-500 mt-0.5">Tanggal libur otomatis dari kalender nasional. Bila keliru, ubah Jenis Hari lewat tombol Ubah di rekap admin.</p>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Over Time / jam (Rp) *</label>
              <input type="number" inputmode="numeric" id="ac-ot" required min="0" value="0" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
          </div>
          <ul class="text-[11px] text-slate-600 space-y-1 bg-slate-50 border border-slate-200 rounded-xl p-3 list-disc pl-6">
            <li><strong>Gaji Pokok</strong>: diberikan 1x setiap bulan, tidak dipengaruhi kehadiran.</li>
            <li><strong>Kehadiran</strong>: diberikan untuk setiap hari admin hadir (hari yang memiliki layanan selesai; dapat dikoreksi Owner). Nominal <strong>Weekday</strong> (Senin–Jumat) dan <strong>Weekend</strong> (Sabtu–Minggu) dipisah.</li>
            <li><strong>Over Time</strong>: jika jam kerja (pasien pertama s.d. pasien terakhir) lebih dari ${freeH} jam, lembur dihitung per jam mulai jam kerja ke-${freeH + 1}.</li>
          </ul>
          ${tariffYearNote_()}
          <button type="submit" id="btn-save-admin-comp" class="rtc-touch-btn w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl">Simpan Gaji Admin</button>
        </form>
      `);
      if (admins.length > 0) syncAdminCompDefaults_();
    }

    function syncAdminCompDefaults_() {
      const empId = (document.getElementById('ac-emp') || {}).value || '';
      const found = (STATE.latestAdminRates || []).find(r => r.employee_id === empId);
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || 0; };
      set('ac-base', found ? found.base_salary : 0);
      set('ac-att', found ? found.attendance_fee : 0);
      set('ac-att-we', found ? (found.attendance_fee_weekend !== undefined ? found.attendance_fee_weekend : found.attendance_fee) : 0);
      set('ac-ot', found ? found.overtime_fee : 0);
      const hol = document.getElementById('ac-att-hol'); if (hol) hol.value = found && found.attendance_fee_holiday !== undefined ? found.attendance_fee_holiday : '';
    }

    async function handleAdminCompSubmit(e) {
      e.preventDefault();
      if (!(await confirmPastYear_())) return;
      const btn = document.getElementById('btn-save-admin-comp');
      if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
      const res = await callServer('setTherapistFeeRate', {
        token: STATE.token, year: STATE.tariffYear || '',
        employee_id: document.getElementById('ac-emp').value,
        service_code: 'ADMIN',
        fee_per_session: document.getElementById('ac-base').value,
        attendance_fee: document.getElementById('ac-att').value,
        attendance_fee_weekend: document.getElementById('ac-att-we').value,
        attendance_fee_holiday: document.getElementById('ac-att-hol').value,
        no_show_fee: document.getElementById('ac-ot').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        await renderActiveTabContent();
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Simpan Gaji Admin'; }
        showToast((res && res.message) || 'Gagal menyimpan gaji admin.', 'error');
      }
    }

    /* =====================================================================
     * B. REKAP FEE TERAPIS & ADMIN (sortir bulan + akumulasi bulanan terpadu)
     * ===================================================================== */
    function recapView_(r, ym) {
      const adm = r.admin_totals || null;
      const isAdmin = !!r.is_admin_comp || (Array.isArray(r.roles) && r.roles.indexOf('admin') !== -1 && !!adm && Number(adm.total || 0) > 0);
      const rates = r.rates_by_service || {};
      const unit = c => (rates[c] ? Number(rates[c].fee_per_session || 0) : 0);
      if (ym === 'ALL') {
        return {
          isAdmin: isAdmin, fee: Number(r.grand_total_fee || 0), sessions: Number(r.completed_sessions || 0), noshow: Number(r.noshow_sessions || 0),
          admin: isAdmin ? adm : null,
          chips: (r.service_breakdowns || []).map(sb => {
            const uv = Array.isArray(sb.unit_values) ? sb.unit_values : [];
            const f = sb.completed_fee !== undefined ? Number(sb.completed_fee || 0) : Number(sb.total_fee || 0);
            return { code: sb.service_code, n: Number(sb.completed_sessions || 0), unit: uv.length === 1 ? uv[0] : unit(sb.service_code), mixed: uv.length > 1, fee: f };
          })
        };
      }
      const mb = (r.monthly_breakdown || []).find(x => String(x.year_month) === ym);
      if (!mb) return { isAdmin: isAdmin, fee: 0, sessions: 0, noshow: 0, admin: null, chips: [], empty: true };
      const a = mb.admin ? { base_total: mb.admin.base, attendance_days: mb.admin.attendance_days, attendance_days_weekday: mb.admin.attendance_days_weekday, attendance_days_weekend: mb.admin.attendance_days_weekend, attendance_days_holiday: mb.admin.attendance_days_holiday, attendance_total: mb.admin.attendance_total, ot_hours: mb.admin.ot_hours, ot_total: mb.admin.ot_total, total: mb.admin.total } : null;
      return {
        isAdmin: isAdmin, fee: Number(mb.total_fee || 0), sessions: Number(mb.completed_sessions || 0), noshow: Number(mb.noshow_sessions || 0), admin: a,
        chips: Object.keys(mb.services_by_code || {}).filter(c => c !== 'ADMIN').map(c => {
          const n = Number(mb.services_by_code[c] || 0);
          const f = (mb.services_fee_by_code && mb.services_fee_by_code[c] !== undefined) ? Number(mb.services_fee_by_code[c] || 0) : n * unit(c);
          return { code: c, n: n, unit: n > 0 ? Math.round(f / n) : unit(c), fee: f };
        })
      };
    }

    function adminLine_(a) {
      if (!a) return '';
      return 'Gaji Pokok ' + formatRupiah(a.base_total) + ' • Kehadiran ' + Number(a.attendance_days || 0) + ' hari' + (a.attendance_days_weekend !== undefined ? ' (' + Number(a.attendance_days_weekday || 0) + ' weekday, ' + Number(a.attendance_days_weekend || 0) + ' weekend' + (a.attendance_days_holiday ? ', ' + a.attendance_days_holiday + ' libur' : '') + ')' : '') + ' (' + formatRupiah(a.attendance_total) + ') • Over Time ' + Number(a.ot_hours || 0) + ' jam (' + formatRupiah(a.ot_total) + ')';
    }

    function feeRecapInnerHtml_() {
      const recap = Array.isArray(STATE.latestTherapistRecap) ? STATE.latestTherapistRecap : [];
      const acc = Array.isArray(STATE.latestMonthlyFeeAccumulation) ? STATE.latestMonthlyFeeAccumulation : [];
      // V69: periode otomatis dari server (bulan data paling awal s.d. bulan berjalan) — bulan/tahun baru muncul sendiri
      const periods = (Array.isArray(STATE.feePeriods) && STATE.feePeriods.length) ? STATE.feePeriods : acc.map(m => ({ year_month: m.year_month, month_label: m.month_label }));
      let ym = STATE.feeRecapYm || 'ALL';
      if (ym !== 'ALL' && !periods.some(m => String(m.year_month) === ym)) ym = STATE.feeRecapYm = 'ALL';
      const years = Array.from(new Set(periods.map(m => String(m.year_month).slice(0, 4)))).sort().reverse();
      const options = '<option value="ALL"' + (ym === 'ALL' ? ' selected' : '') + '>Keseluruhan (semua bulan)</option>' +
        years.map(y => `<optgroup label="Tahun ${y}">${periods.filter(m => String(m.year_month).slice(0, 4) === y).map(m => `<option value="${escapeHtml(m.year_month)}" ${ym === String(m.year_month) ? 'selected' : ''}>${escapeHtml(m.month_label)}</option>`).join('')}</optgroup>`).join('');

      const accSel = ym === 'ALL' ? null : acc.find(m => String(m.year_month) === ym);
      const totalFee = ym === 'ALL' ? recap.reduce((s, r) => s + Number(r.grand_total_fee || 0), 0) : Number(accSel ? accSel.total_fee : 0);
      const byCode = {};
      (ym === 'ALL' ? acc : (accSel ? [accSel] : [])).forEach(m => Object.keys(m.services_by_code || {}).forEach(c => { if (c !== 'ADMIN') byCode[c] = (byCode[c] || 0) + Number(m.services_by_code[c] || 0); }));
      const svcTotal = Object.keys(byCode).reduce((s, c) => s + byCode[c], 0);
      const svcText = Object.keys(byCode).length ? ' (' + Object.keys(byCode).map(c => c + ' ' + byCode[c]).join(', ') + ')' : '';

      const rows = recap.map(r => {
        const v = recapView_(r, ym);
        if (ym !== 'ALL' && v.fee <= 0 && v.sessions <= 0 && v.noshow <= 0) return '';
        if (ym === 'ALL' && !r.is_therapist && !v.isAdmin && v.fee <= 0) return '';
        const sub = v.isAdmin
          ? adminLine_(v.admin)
          : (v.sessions + ' sesi' + (v.noshow > 0 ? ' • ' + v.noshow + ' no-show' : ''));
        const chips = (!v.isAdmin && v.chips.length) ? v.chips.map(c => `<span class="inline-block px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200/70 text-[10px] font-semibold mr-1 mb-0.5">${escapeHtml(c.code)}: ${c.n} sesi${c.mixed ? '' : ' × ' + formatRupiah(c.unit)} = ${formatRupiah(c.fee)}</span>`).join('') : '';
        const detailFn = v.isAdmin ? 'openAdminCompDetailModal' : 'openTherapistEnrollmentFeeModal';
        return `
          <div class="py-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="text-xs font-bold text-slate-900 truncate">${escapeHtml(r.full_name)}</div>
                <div class="text-[11px] text-slate-500 truncate">${escapeHtml(r.position || r.service_code || '-')}</div>
              </div>
              <div class="text-right shrink-0">
                <div class="text-sm font-bold text-emerald-700">${formatRupiah(v.fee)}</div>
                ${v.isAdmin ? '' : `<div class="text-[10px] text-slate-500">${escapeHtml(sub)}</div>`}
              </div>
            </div>
            ${v.isAdmin ? `<div class="text-[10px] text-slate-500 mt-0.5">${escapeHtml(sub)}</div>` : ''}
            <div class="mt-1 flex flex-wrap items-center justify-between gap-1">
              <div>${chips}</div>
              <button onclick="${detailFn}(${jsq(r.employee_id)})" class="rtc-touch-btn px-2.5 py-1 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold rounded-lg whitespace-nowrap">Rincian</button>
            </div>
          </div>`;
      }).join('');

      return `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <div>
            <h2 class="text-sm font-bold text-slate-900">Rekap Fee Terapis & Admin</h2>
            <p class="hidden lg:block text-[11px] text-slate-500">Pilih bulan untuk melihat total fee bulan tersebut, atau keseluruhan. Admin: Gaji Pokok + Kehadiran + Over Time.</p>
            <p class="text-[11px] text-emerald-800 mt-0.5">Fee hanya dihitung untuk layanan yang sudah terlaksana (jadwal berstatus selesai).${(STATE.latestExcludedFees && Number(STATE.latestExcludedFees.not_completed) > 0) ? ' <span class="text-amber-700 font-semibold">' + Number(STATE.latestExcludedFees.not_completed) + ' catatan fee dari jadwal yang belum terlaksana tidak ikut direkap.</span>' : ''}</p>
          </div>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <select id="fee-recap-month" onchange="setFeeRecapMonth(this.value)" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800" aria-label="Pilih bulan rekap fee">${options}</select>
            <button type="button" onclick="exportMonthlyFeePdf(document.getElementById('fee-recap-month').value)" class="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold rounded-lg">Ekspor PDF</button>
          </div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 mb-1">
          <div class="text-[11px] text-emerald-800"><strong>${ym === 'ALL' ? 'Total keseluruhan' : 'Total ' + escapeHtml(ymLabel_(ym))}</strong> • ${svcTotal} layanan${escapeHtml(svcText)}</div>
          <div class="text-sm font-bold text-emerald-700">${formatRupiah(totalFee)}</div>
        </div>
        <div class="divide-y divide-slate-100">${rows || '<div class="py-4 text-center text-[11px] text-slate-400">Belum ada fee pada periode ini.</div>'}</div>`;
    }

    function setFeeRecapMonth(v) {
      STATE.feeRecapYm = v || 'ALL';
      const card = document.getElementById('fee-recap-card');
      if (card) card.innerHTML = feeRecapInnerHtml_();
    }

    async function refreshFeeData_() {
      const res = await callServer('getOwnerFinancialAndFeeReport', { token: STATE.token }).catch(() => null);
      if (res && res.success && res.data) {
        STATE.latestTherapistRecap = res.data.therapistRecap || [];
        STATE.latestExcludedFees = res.data.excludedFees || null;
        STATE.feeReportData = res.data;
        applyTariffYearRates_();
        STATE.latestMonthlyFeeAccumulation = res.data.monthlyAccumulation || [];
      }
      const r1 = document.getElementById('fee-recap-card'); if (r1) r1.innerHTML = feeRecapInnerHtml_();
      const r2 = document.getElementById('fee-layanan-card'); if (r2) r2.innerHTML = feeLayananInnerHtml_();
    }

    /* ---------- Rincian Admin: komponen per bulan + kehadiran harian ---------- */
    function openAdminCompDetailModal(employeeId) {
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(employeeId));
      if (!tr) return;
      const months = Array.isArray(tr.admin_months) ? tr.admin_months : [];
      STATE.adminDetail = { empId: String(employeeId), ym: months[0] ? months[0].year_month : 'ALL' };
      openModal('Rincian Fee Admin — ' + tr.full_name, adminDetailBodyHtml_(), { size: 'lg' });
    }

    function adminDetailBodyHtml_() {
      const st = STATE.adminDetail || {};
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(st.empId));
      if (!tr) return '<p class="text-xs text-rose-600">Data admin tidak ditemukan.</p>';
      const months = Array.isArray(tr.admin_months) ? tr.admin_months : [];
      const freeH = Number(STATE.feeOvertimeFreeHours || 5);
      const ym = st.ym || 'ALL';
      const sel = ym === 'ALL' ? null : months.find(m => m.year_month === ym);
      const t = tr.admin_totals || {};
      const sum = sel
        ? { base: sel.base, days: sel.attendance_days, wd: sel.attendance_days_weekday || 0, we: sel.attendance_days_weekend || 0, hol: sel.attendance_days_holiday || 0, att: sel.attendance_total, oth: sel.ot_hours, ot: sel.ot_total, total: sel.total }
        : { base: t.base_total || 0, days: t.attendance_days || 0, wd: t.attendance_days_weekday || 0, we: t.attendance_days_weekend || 0, hol: t.attendance_days_holiday || 0, att: t.attendance_total || 0, oth: t.ot_hours || 0, ot: t.ot_total || 0, total: t.total || 0 };
      const years = Array.from(new Set(months.map(m => m.year_month.slice(0, 4)))).sort().reverse();
      const opts = '<option value="ALL"' + (ym === 'ALL' ? ' selected' : '') + '>Keseluruhan</option>' + years.map(y => `<optgroup label="Tahun ${y}">${months.filter(m => m.year_month.slice(0, 4) === y).map(m => `<option value="${m.year_month}" ${ym === m.year_month ? 'selected' : ''}>${escapeHtml(m.month_label)}</option>`).join('')}</optgroup>`).join('');
      const card = (label, val, sub, cls) => `<div class="p-2.5 rounded-xl border border-slate-200 bg-white"><div class="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">${label}</div><div class="text-sm font-bold ${cls || 'text-slate-900'} mt-0.5">${val}</div><div class="text-[10px] text-slate-500">${sub}</div></div>`;
      const daysHtml = !sel ? `<div class="space-y-1.5">${months.map(m => `
          <button type="button" onclick="setAdminDetailMonth('${m.year_month}')" class="w-full text-left p-2.5 rounded-lg border border-slate-100 bg-white hover:bg-slate-50 flex items-center justify-between gap-2 text-xs">
            <div><span class="font-semibold text-slate-800">${escapeHtml(m.month_label)}</span><span class="text-slate-500"> • ${m.attendance_days} hari hadir (${m.attendance_days_weekday || 0} weekday, ${m.attendance_days_weekend || 0} weekend${m.attendance_days_holiday ? ', ' + m.attendance_days_holiday + ' libur' : ''}) • ${m.ot_hours} jam OT</span></div>
            <span class="font-bold text-emerald-700">${formatRupiah(m.total)}</span>
          </button>`).join('') || '<p class="text-xs text-slate-400">Belum ada data.</p>'}</div>`
        : `<div class="divide-y divide-slate-100 border border-slate-100 rounded-xl bg-white">${sel.days.length === 0 ? '<div class="p-3 text-xs text-slate-400">Belum ada hari kerja tercatat pada bulan ini.</div>' : sel.days.map(d => `
          <div class="p-2.5 flex items-center justify-between gap-2 ${d.present ? '' : 'bg-slate-50 opacity-80'}">
            <div class="min-w-0">
              <div class="text-xs font-semibold text-slate-900">${escapeHtml(dayLabel_(d.date))}
                ${d.holiday ? '<span class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">Libur Nasional</span>' : ''}${d.weekend ? '<span class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200">Weekend</span>' : ''}<span class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${d.source === 'MANUAL' ? 'bg-violet-50 text-violet-700 border border-violet-200' : 'bg-slate-100 text-slate-600'}">${d.source === 'MANUAL' ? 'Dikoreksi' : 'Otomatis'}</span>
                ${d.present ? '' : '<span class="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">Tidak dihitung</span>'}
              </div>
              <div class="text-[11px] text-slate-500">${d.start ? escapeHtml(d.start + '–' + d.end) + ' (' + durLabel_(d.minutes) + ')' : 'Jam kerja tidak tercatat'}${d.present && d.ot_hours > 0 ? ' • <strong class="text-amber-700">Lembur ' + d.ot_hours + ' jam</strong>' : ''}</div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="openAdminDayForm('${escapeHtml(st.empId)}', '${d.date}')" class="px-2 py-1 border border-indigo-200 bg-indigo-50 text-indigo-700 text-[11px] font-semibold rounded-lg">Ubah</button>
              ${d.override_id ? `<button type="button" onclick="handleResetAdminDay('${escapeHtml(d.override_id)}')" class="px-2 py-1 border border-slate-200 bg-white text-slate-700 text-[11px] font-semibold rounded-lg">Otomatis</button>` : ''}
            </div>
          </div>`).join('')}</div>`;
      return `
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <div class="flex items-center gap-2">
              <label for="admin-detail-month" class="text-xs font-semibold text-slate-700">Bulan:</label>
              <select id="admin-detail-month" onchange="setAdminDetailMonth(this.value)" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800">${opts}</select>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button type="button" onclick="exportAdminDetailPdf()" class="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold rounded-lg">Ekspor PDF Rincian</button>
              <button type="button" onclick="openAdminDayForm('${escapeHtml(st.empId)}', '')" class="px-3 py-1.5 bg-slate-900 text-white text-xs font-semibold rounded-lg">+ Koreksi Hari</button>
            </div>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            ${card('Gaji Pokok', formatRupiah(sum.base), ym === 'ALL' ? 'seluruh bulan' : '1x per bulan')}
            ${card('Kehadiran', formatRupiah(sum.att), sum.days + ' hari hadir • ' + sum.wd + ' weekday, ' + sum.we + ' weekend' + (sum.hol ? ', ' + sum.hol + ' libur' : ''))}
            ${card('Over Time', formatRupiah(sum.ot), sum.oth + ' jam lembur')}
            ${card('Total', formatRupiah(sum.total), ym === 'ALL' ? 'keseluruhan' : escapeHtml(sel ? sel.month_label : ''), 'text-emerald-700')}
          </div>
          <p class="text-[11px] text-slate-500">Hari hadir terdeteksi otomatis dari layanan yang diselesaikan. Jam kerja = layanan pertama s.d. terakhir; lembur per jam mulai jam kerja ke-${freeH + 1}. Gunakan <em>Ubah</em> / <em>+ Koreksi Hari</em> bila perlu.</p>
          ${daysHtml}
        </div>`;
    }

    // V96: PDF Rincian Fee Admin - susunan sama dengan Rincian Fee Terapis
    function exportAdminDetailPdf() {
      const st = STATE.adminDetail || {};
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(st.empId));
      if (!tr) return;
      const all = Array.isArray(tr.admin_months) ? tr.admin_months : [];
      const ym = st.ym || 'ALL';
      const months = (ym === 'ALL' ? all.slice() : all.filter(m => m.year_month === ym)).sort((a, b) => a.year_month.localeCompare(b.year_month));
      const periodTitle = ym === 'ALL' ? 'Semua Bulan (Akumulasi Keseluruhan)' : `${months[0] ? months[0].month_label : ym} (${ym})`;
      const th_ = 'padding:6px 8px;border-bottom:1px solid #cbd5e1;background:#f1f5f9;color:#475569;font-size:11px;text-align:';
      const td_ = 'padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:12px;';
      const dLong_ = ymd => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
        if (!m) return escapeHtml(String(ymd || '-'));
        const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        return DAY_ID_[dt.getUTCDay()] + ', ' + (+m[3]) + ' ' + MON_ID_[+m[2] - 1] + ' ' + m[1];
      };
      const n_ = v => Number(v) || 0;
      const sumOf = k => months.reduce((t, m) => t + n_(m[k]), 0);
      const base = sumOf('base'), att = sumOf('attendance_total'), ot = sumOf('ot_total'), total = sumOf('total');
      const days = sumOf('attendance_days'), otH = sumOf('ot_hours');
      const box = (label, val, green) => `<div style="flex:1;min-width:110px;border:1px solid ${green ? '#a7f3d0;background:#ecfdf5' : '#e2e8f0'};border-radius:8px;padding:8px 10px;"><div style="font-size:11px;color:${green ? '#047857' : '#64748b'};">${label}</div><div style="font-size:15px;font-weight:700;${green ? 'color:#047857;' : ''}">${val}</div></div>`;
      const blocksHtml = months.length === 0
        ? '<p style="padding:14px;text-align:center;color:#64748b;font-size:12px;border:1px solid #e2e8f0;border-radius:8px;">Belum ada data pada periode ini.</p>'
        : months.map(m => {
          const list = (m.days || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
          const rows = list.map((d, i) => {
            const unit = d.holiday ? n_(m.att_unit_holiday) : d.weekend ? n_(m.att_unit_weekend) : n_(m.att_unit_weekday);
            const fee = d.present ? unit + n_(d.ot_hours) * n_(m.ot_unit) : 0;
            const notes = [d.holiday ? 'Libur Nasional' : d.weekend ? 'Weekend' : 'Weekday'];
            if (d.present && d.ot_hours > 0) notes.push('Lembur ' + d.ot_hours + ' jam (' + formatRupiah(n_(d.ot_hours) * n_(m.ot_unit)) + ')');
            if (d.source === 'MANUAL') notes.push('Dikoreksi');
            if (!d.present) notes.push('Tidak dihitung');
            return `<tr><td style="${td_}text-align:center;color:#64748b;">${i + 1}</td><td style="${td_}font-weight:600;">${dLong_(d.date)}</td><td style="${td_}color:#475569;">${d.start ? escapeHtml(d.start + '–' + d.end) : '-'}</td><td style="${td_}">${escapeHtml(notes.join(' • '))}</td><td style="${td_}text-align:right;font-weight:600;">${formatRupiah(fee)}</td></tr>`;
          }).join('');
          return `
          <div style="margin:0 0 14px;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 10px;background:#f8fafc;border-bottom:1px solid #cbd5e1;">
              <div><div style="font-weight:700;font-size:13px;">${escapeHtml(m.month_label)}</div>
                <div style="font-size:11px;color:#64748b;margin-top:2px;">Gaji Pokok ${formatRupiah(m.base)} &nbsp;|&nbsp; Kehadiran ${formatRupiah(m.attendance_total)} &nbsp;|&nbsp; Over Time ${formatRupiah(m.ot_total)}</div></div>
              <div style="text-align:right;white-space:nowrap;"><div style="font-weight:700;font-size:13px;color:#047857;">${formatRupiah(m.total)}</div><div style="font-size:11px;color:#64748b;">${n_(m.attendance_days)} hari hadir</div></div>
            </div>
            <table style="width:100%;border-collapse:collapse;table-layout:fixed;">
              <thead><tr><th style="${th_}center;width:34px;">No</th><th style="${th_}left;width:34%;">Tanggal</th><th style="${th_}left;width:78px;">Jam</th><th style="${th_}left;">Keterangan</th><th style="${th_}right;width:96px;">Fee</th></tr></thead>
              <tbody>${rows || `<tr><td colspan="5" style="${td_}color:#64748b;text-align:center;">Belum ada hari kerja tercatat.</td></tr>`}</tbody>
            </table>
          </div>`;
        }).join('');
      const printHtml = `
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8" />
          <title>Rincian Fee Admin — ${escapeHtml(tr.full_name)}</title>
        </head>
        <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a;margin:16px;">
          <div style="border-bottom:2px solid #0f172a;padding-bottom:8px;margin-bottom:12px;">
            <h1 style="margin:0;font-size:18px;">Rincian Fee Admin</h1>
            <div style="font-size:12px;color:#475569;margin-top:3px;">RTC CARE — Home Therapy Cendrawasih</div>
          </div>
          <table style="width:100%;border-collapse:collapse;margin-bottom:12px;font-size:12px;">
            <tr><td style="padding:2px 0;color:#64748b;width:90px;">Admin</td><td style="padding:2px 0;font-weight:700;">${escapeHtml(tr.full_name)}</td></tr>
            <tr><td style="padding:2px 0;color:#64748b;">Periode</td><td style="padding:2px 0;font-weight:700;">${escapeHtml(periodTitle)}</td></tr>
            <tr><td style="padding:2px 0;color:#64748b;">Dicetak</td><td style="padding:2px 0;">${escapeHtml(fmtWibLong_(new Date().toISOString()))}</td></tr>
          </table>
          <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
            ${box('Gaji Pokok', formatRupiah(base))}
            ${box('Kehadiran (' + days + ' hari)', formatRupiah(att))}
            ${box('Over Time (' + otH + ' jam)', formatRupiah(ot))}
            ${box('Total Fee', formatRupiah(total), true)}
          </div>
          ${blocksHtml}
          <div style="display:flex;justify-content:space-between;font-weight:700;font-size:14px;border-top:2px solid #0f172a;padding-top:8px;margin-top:6px;"><span>TOTAL FEE</span><span>${formatRupiah(total)}</span></div>
        </body>
        </html>
      `;
      openPrintSheet('Rincian Fee Admin — ' + (tr.full_name || ''), printHtml, fnameV98_(['Rekap Fee Layanan', tr.full_name, ym === 'ALL' ? 'Semua Periode' : (months[0] ? months[0].month_label : ym)]));
    }

    function setAdminDetailMonth(ym) {
      if (!STATE.adminDetail) return;
      STATE.adminDetail.ym = ym || 'ALL';
      const el = document.getElementById('modal-body');
      if (el) el.innerHTML = adminDetailBodyHtml_();
    }

    function openAdminDayForm(empId, dateIso) {
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(empId));
      let existing = null;
      (tr && tr.admin_months || []).some(m => (m.days || []).some(d => { if (d.date === dateIso) { existing = d; return true; } return false; }));
      const ymSel = STATE.adminDetail && STATE.adminDetail.ym !== 'ALL' ? STATE.adminDetail.ym : '';
      const defDate = dateIso || (ymSel ? (ymSel === todayLocal_().slice(0, 7) ? todayLocal_() : ymSel + '-01') : todayLocal_());
      STATE.adminDayReturn = { empId: String(empId) };
      openModal(dateIso ? 'Ubah Kehadiran — ' + dayLabel_(dateIso) : 'Koreksi Kehadiran Admin', `
        <form onsubmit="handleAdminDaySubmit(event, '${escapeHtml(empId)}')" class="space-y-3">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Tanggal *</label>
              <input type="date" id="ad-date" required value="${escapeHtml(defDate)}" ${dateIso ? 'readonly' : ''} class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 ${dateIso ? 'bg-slate-50' : ''}" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Status *</label>
              <select id="ad-status" onchange="document.getElementById('ad-times').style.display = this.value === 'HADIR' ? '' : 'none'" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white">
                <option value="HADIR" ${!existing || existing.present ? 'selected' : ''}>Hadir (dihitung)</option>
                <option value="TIDAK_HADIR" ${existing && !existing.present ? 'selected' : ''}>Tidak hadir (tidak dihitung)</option>
              </select>
            </div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Jenis Hari</label>
            <select id="ad-type" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200">
              ${[['', 'Otomatis (kalender & libur nasional)'], ['WEEKDAY', 'Weekday'], ['WEEKEND', 'Weekend'], ['HOLIDAY', 'Libur Nasional']].map(o => `<option value="${o[0]}" ${((existing && existing.day_type) || '') === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}
            </select>
          </div>
          <div id="ad-times" class="grid grid-cols-2 gap-2" style="${existing && !existing.present ? 'display:none' : ''}">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Jam Mulai (opsional)</label>
              <input type="time" id="ad-start" value="${escapeHtml(existing ? existing.start : '')}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1">Jam Selesai (opsional)</label>
              <input type="time" id="ad-end" value="${escapeHtml(existing ? existing.end : '')}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            </div>
            <p class="col-span-2 text-[11px] text-slate-500">Kosongkan jam bila ingin memakai jam layanan otomatis. Isi keduanya untuk menetapkan jam kerja (mis. admin bekerja tanpa layanan terjadwal).</p>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Catatan (opsional)</label>
            <input type="text" id="ad-note" maxlength="200" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <button type="submit" id="btn-save-admin-day" class="rtc-touch-btn w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl">Simpan Koreksi</button>
        </form>`);
    }

    async function handleAdminDaySubmit(e, empId) {
      e.preventDefault();
      const btn = document.getElementById('btn-save-admin-day');
      if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
      const res = await callServer('saveAdminAttendance', {
        token: STATE.token, employee_id: empId,
        work_date: document.getElementById('ad-date').value,
        status: document.getElementById('ad-status').value,
        day_type: document.getElementById('ad-type').value,
        start_time: (document.getElementById('ad-start') || {}).value || '',
        end_time: (document.getElementById('ad-end') || {}).value || '',
        note: document.getElementById('ad-note').value
      });
      if (res && res.success) {
        showToast(res.message, 'success');
        await refreshFeeData_();
        reopenAdminDetail_(empId);
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Simpan Koreksi'; }
        showToast((res && res.message) || 'Gagal menyimpan koreksi.', 'error');
      }
    }

    async function handleResetAdminDay(overrideId) {
      if (!(await confirmDialog('Kembalikan hari ini ke perhitungan otomatis (koreksi dihapus)?', { confirmText: 'Ya, Kembalikan', danger: false }))) return;
      const res = await callServer('deleteAdminAttendance', { token: STATE.token, id: overrideId });
      if (res && res.success) {
        showToast(res.message, 'success');
        await refreshFeeData_();
        reopenAdminDetail_(STATE.adminDetail && STATE.adminDetail.empId);
      } else {
        showToast((res && res.message) || 'Gagal menghapus koreksi.', 'error');
      }
    }

    function reopenAdminDetail_(empId) {
      const tr = (STATE.latestTherapistRecap || []).find(r => String(r.employee_id) === String(empId));
      if (!tr) { closeModal(); return; }
      const keep = STATE.adminDetail && STATE.adminDetail.empId === String(empId) ? STATE.adminDetail.ym : null;
      const months = tr.admin_months || [];
      STATE.adminDetail = { empId: String(empId), ym: (keep && (keep === 'ALL' || months.some(m => m.year_month === keep))) ? keep : (months[0] ? months[0].year_month : 'ALL') };
      openModal('Rincian Fee Admin — ' + tr.full_name, adminDetailBodyHtml_(), { size: 'lg' });
    }

    /* =====================================================================
     * D. PENGELUARAN RTC
     * ===================================================================== */
    function expenseCardInnerHtml_() {
      const ex = STATE.expenses;
      if (!ex) return '<div class="p-4 text-center text-xs text-rose-600">Gagal memuat pengeluaran RTC.</div>';
      const open = STATE.expOpen || (STATE.expOpen = {});
      const yearOpts = (ex.years || []).map(y => `<option value="${y}" ${String(ex.year) === String(y) ? 'selected' : ''}>${y}</option>`).join('');
      const exportOpts = `<option value="YEAR">Tahun ${escapeHtml(ex.year)} (semua bulan)</option>` +
        ((ex.period_months && ex.period_months.length) ? ex.period_months : (ex.months || [])).slice().sort((a, b) => a.year_month.localeCompare(b.year_month)).map(m => `<option value="${m.year_month}">${escapeHtml(m.month_label)}</option>`).join('') +
        '<option value="ALL">Keseluruhan (semua tahun)</option>';
      const rows = (ex.months || []).length === 0
        ? '<div class="py-5 text-center text-[11px] text-slate-400">Belum ada pengeluaran pada tahun ini. Klik <strong>+ Pengeluaran</strong> untuk mencatat.</div>'
        : ex.months.map(m => {
            const isOpen = !!open[m.year_month];
            const items = (ex.items || []).filter(i => i.year_month === m.year_month);
            return `
              <div>
                <button type="button" onclick="toggleExpenseMonth('${m.year_month}')" class="w-full py-2.5 flex items-center justify-between gap-2 text-left" aria-expanded="${isOpen}">
                  <div class="min-w-0">
                    <div class="text-xs font-bold text-slate-900">${escapeHtml(m.month_label)}</div>
                    <div class="text-[11px] text-slate-500">${m.count ? m.count + ' pengeluaran' : 'Tidak ada pengeluaran'}</div>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <span class="text-sm font-bold text-rose-700">${formatRupiah(m.total)}</span>
                    <i data-lucide="${isOpen ? 'chevron-up' : 'chevron-down'}" class="w-4 h-4 text-slate-400"></i>
                  </div>
                </button>
                ${isOpen ? `<div class="mb-2 rounded-xl border border-slate-100 bg-slate-50/60 divide-y divide-slate-100">
                  ${items.length ? '' : '<div class="px-2.5 py-2 text-[11px] text-slate-400">Tidak ada pengeluaran pada bulan ini.</div>'}
                  ${items.map(i => `
                    <div class="px-2.5 py-2 flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <div class="text-xs font-semibold text-slate-800 truncate">${escapeHtml(i.description)}</div>
                        <div class="text-[11px] text-slate-500">${escapeHtml(dayLabel_(i.date))} • <strong class="text-slate-700">${formatRupiah(i.amount)}</strong></div>
                      </div>
                      <div class="flex items-center gap-1 shrink-0">
                        <button type="button" onclick="openExpenseModal('${escapeHtml(i.id)}')" class="px-2 py-1 border border-indigo-200 bg-indigo-50 text-indigo-700 text-[11px] font-semibold rounded-lg">Edit</button>
                        <button type="button" onclick="handleDeleteExpense('${escapeHtml(i.id)}', ${jsq(i.description)})" class="px-2 py-1 border border-rose-200 bg-rose-50 text-rose-700 text-[11px] font-semibold rounded-lg">Hapus</button>
                      </div>
                    </div>`).join('')}
                  <div class="p-2"><button type="button" onclick="openExpenseModal('', '${m.year_month}')" class="rtc-touch-btn w-full py-2 border border-rose-200 bg-rose-50 text-rose-700 text-[11px] font-semibold rounded-lg">+ Tambah pengeluaran ${escapeHtml(m.month_label)}</button></div>
                </div>` : ''}
              </div>`;
          }).join('');
      return `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <div>
            <h2 class="text-sm font-bold text-slate-900">Pengeluaran RTC</h2>
            <p class="hidden lg:block text-[11px] text-slate-500">Catat pengeluaran RTC di luar fee terapis & gaji admin. Ketuk bulan untuk melihat rincian.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <select onchange="setExpenseYear(this.value)" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800" aria-label="Tahun pengeluaran">${yearOpts}</select>
            <button type="button" onclick="openExpenseModal('')" class="rtc-touch-btn px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-lg">+ Pengeluaran</button>
          </div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-50 border border-rose-200 mb-1">
          <div class="text-[11px] text-rose-800"><strong>Total pengeluaran ${escapeHtml(ex.year)}</strong></div>
          <div class="text-sm font-bold text-rose-700">${formatRupiah(ex.total)}</div>
        </div>
        <div class="divide-y divide-slate-100">${rows}</div>
        <div class="mt-3 pt-3 border-t border-slate-200 flex flex-wrap items-center gap-2">
          <span class="text-[11px] font-semibold text-slate-600">Ekspor PDF:</span>
          <select id="exp-export-scope" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800">${exportOpts}</select>
          <button type="button" onclick="exportExpensesPdf()" class="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold rounded-lg">Ekspor PDF</button>
        </div>`;
    }

    function toggleExpenseMonth(ym) {
      STATE.expOpen = STATE.expOpen || {};
      STATE.expOpen[ym] = !STATE.expOpen[ym];
      const card = document.getElementById('exp-card');
      if (card) { card.innerHTML = expenseCardInnerHtml_(); refreshIcons(); }
    }

    async function loadExpenses_(year) {
      const y = String(year || STATE.expYear || new Date().getFullYear());
      const res = await callServer('getRtcExpenses', { token: STATE.token, year: y }).catch(() => null);
      if (res && res.success && res.data) { STATE.expenses = res.data; STATE.expYear = String(res.data.year); }
      const card = document.getElementById('exp-card');
      if (card) { card.innerHTML = expenseCardInnerHtml_(); refreshIcons(); }
      return res;
    }
    async function setExpenseYear(y) { STATE.expOpen = {}; await loadExpenses_(y); }

    function openExpenseModal(id, ym) {
      const it = id ? ((STATE.expenses && STATE.expenses.items) || []).find(x => x.id === id) : null;
      if (id && !it) return;
      // V 1.0.1: tanggal mengikuti periode yang dipilih; tahun lalu tanpa bulan = wajib dipilih sendiri (cegah salah periode)
      const today = todayLocal_();
      const vy = String((STATE.expenses && STATE.expenses.year) || '');
      const defDate = ym ? (ym === today.slice(0, 7) ? today : ym + '-01') : (vy && vy !== today.slice(0, 4) ? '' : today);
      openModal(it ? 'Edit Pengeluaran RTC' : 'Tambah Pengeluaran RTC', `
        <form onsubmit="handleExpenseSubmit(event, ${jsq(id || '')})" class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Tanggal *</label>
            <input type="date" id="ex-date" required style="min-height:38px" value="${escapeHtml(it ? it.date : defDate)}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
            <p class="text-[11px] text-slate-500 mt-1">Bulan & tahun pengeluaran mengikuti tanggal ini.</p>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Deskripsi *</label>
            <input type="text" id="ex-desc" required maxlength="200" value="${escapeHtml(it ? it.description : '')}" placeholder="Mis. Listrik & air, ATK, perawatan alat" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">Nominal (Rp) *</label>
            <input type="number" inputmode="numeric" id="ex-amount" required min="1" value="${it ? it.amount : ''}" class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200" />
          </div>
          <button type="submit" id="btn-save-expense" class="rtc-touch-btn w-full py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl">${it ? 'Simpan Perubahan' : 'Simpan Pengeluaran'}</button>
        </form>`);
    }

    async function handleExpenseSubmit(e, id) {
      e.preventDefault();
      const btn = document.getElementById('btn-save-expense');
      if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
      const date = document.getElementById('ex-date').value;
      const res = await callServer('saveRtcExpense', {
        token: STATE.token, id: id || '', expense_date: date,
        description: document.getElementById('ex-desc').value,
        amount: document.getElementById('ex-amount').value
      });
      if (res && res.success) {
        closeModal();
        showToast(res.message, 'success');
        STATE.expOpen = STATE.expOpen || {};
        STATE.expOpen[String(date).slice(0, 7)] = true;
        await loadExpenses_(String(date).slice(0, 4));
      } else {
        if (btn) { btn.disabled = false; btn.textContent = id ? 'Simpan Perubahan' : 'Simpan Pengeluaran'; }
        showToast((res && res.message) || 'Gagal menyimpan pengeluaran.', 'error');
      }
    }

    async function handleDeleteExpense(id, desc) {
      if (!(await confirmDialog('Hapus pengeluaran "' + desc + '"?'))) return;
      const res = await callServer('deleteRtcExpense', { token: STATE.token, id: id });
      if (res && res.success) { showToast(res.message, 'success'); await loadExpenses_(); }
      else showToast((res && res.message) || 'Gagal menghapus pengeluaran.', 'error');
    }

    async function exportExpensesPdf() {
      const scope = (document.getElementById('exp-export-scope') || {}).value || 'YEAR';
      let ex = STATE.expenses;
      if (scope === 'ALL') {
        const res = await callServer('getRtcExpenses', { token: STATE.token, year: 'ALL' }).catch(() => null);
        if (!res || !res.success) return showToast((res && res.message) || 'Gagal memuat data.', 'error');
        ex = res.data;
      }
      if (!ex) return;
      const months = (ex.months || []).filter(m => scope === 'YEAR' || scope === 'ALL' || m.year_month === scope).slice().sort((a, b) => a.year_month.localeCompare(b.year_month));
      const title = scope === 'ALL' ? 'Keseluruhan' : (scope === 'YEAR' ? 'Tahun ' + ex.year : ymLabel_(scope));
      let grand = 0;
      const blocks = months.map(m => {
        const items = (ex.items || []).filter(i => i.year_month === m.year_month).slice().sort((a, b) => a.date.localeCompare(b.date));
        grand += m.total;
        return `
          <div style="margin-bottom:16px;">
            <div style="display:flex;justify-content:space-between;font-weight:700;font-size:13px;border-bottom:2px solid #0f172a;padding-bottom:4px;margin-bottom:4px;"><span>${escapeHtml(m.month_label)}</span><span>${formatRupiah(m.total)}</span></div>
            <table style="width:100%;border-collapse:collapse;font-size:12px;">
              <thead><tr style="background:#f8fafc;text-align:left;"><th style="padding:6px;border-bottom:1px solid #cbd5e1;width:110px;">Tanggal</th><th style="padding:6px;border-bottom:1px solid #cbd5e1;">Deskripsi</th><th style="padding:6px;border-bottom:1px solid #cbd5e1;text-align:right;width:130px;">Nominal</th></tr></thead>
              <tbody>${items.length ? '' : '<tr><td style="padding:6px;border-bottom:1px solid #e2e8f0;">-</td><td style="padding:6px;border-bottom:1px solid #e2e8f0;">Tidak ada pengeluaran</td><td style="padding:6px;border-bottom:1px solid #e2e8f0;text-align:right;">Rp 0</td></tr>'}${items.map(i => `<tr><td style="padding:6px;border-bottom:1px solid #e2e8f0;">${escapeHtml(i.date)}</td><td style="padding:6px;border-bottom:1px solid #e2e8f0;">${escapeHtml(i.description)}</td><td style="padding:6px;border-bottom:1px solid #e2e8f0;text-align:right;">${formatRupiah(i.amount)}</td></tr>`).join('')}</tbody>
            </table>
          </div>`;
      }).join('') || '<table><thead><tr><th>No</th><th>Tanggal</th><th>Deskripsi</th><th style="text-align:right">Nominal</th></tr></thead><tbody><tr><td>-</td><td>-</td><td>Tidak ada pengeluaran pada periode ini</td><td style="text-align:right">Rp 0</td></tr></tbody></table>';
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Rekap Pengeluaran RTC</title></head><body style="font-family:Arial,sans-serif;color:#0f172a;margin:16px;">
        <h1 style="margin:0;font-size:18px;">Rekap Pengeluaran RTC</h1>
        <p style="margin:4px 0 14px;font-size:12px;color:#475569;">RTC CARE • Periode: <strong>${escapeHtml(title)}</strong> • Total: <strong>${formatRupiah(grand)}</strong></p>
        ${blocks}
        <div style="display:flex;justify-content:space-between;font-weight:700;font-size:14px;border-top:2px solid #0f172a;padding-top:6px;"><span>TOTAL PENGELUARAN</span><span>${formatRupiah(grand)}</span></div>
      </body></html>`;
      openPrintSheet('Rekap Pengeluaran RTC — ' + title, html, fnameV98_(['Pengeluaran RTC', title]));
    }

    /* =====================================================================
     * E. DASHBOARD OWNER — KLASTER PELAYANAN + KLASTER CASH FLOW
     * ===================================================================== */
    function kpiCardHtml_(label, value, sub, accent, icon, cls, valueCls, target, meta) {
      const go_ = target ? ` role="button" tabindex="0" data-go="${escapeHtml(target)}" aria-label="${escapeHtml(label)}: buka halaman terkait" onclick="dashGo_('${escapeHtml(target)}', ${escapeHtml(JSON.stringify(meta || {}))})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();dashGo_('${escapeHtml(target)}', ${escapeHtml(JSON.stringify(meta || {}))})}"` : '';
      return `
        <div class="saas-card rtc-kpi-card rtc-kpi ${cls || ''}${target ? ' rtc-kpi-click' : ''}" style="--kpi-bg:${accent}22;--kpi-fg:${accent};"${go_}>
          <span class="rtc-kpi-ico"><i data-lucide="${icon}" class="w-5 h-5"></i></span>
          <div class="rtc-kpi-val ${valueCls || ''}">${escapeHtml(value)}</div>
          <div class="rtc-kpi-label">${escapeHtml(label)}</div>
          <div class="rtc-kpi-sub">${sub}</div>
        </div>`;
    }

    async function renderOwnerDashboard_(container, d, cashPromise) {
      let res = cashPromise ? await cashPromise : null;
      if (!res || !res.success) res = await callServer('getOwnerCashFlow', { token: STATE.token, range: String(new Date().getFullYear()) }).catch(() => null);
      if (!container.isConnected) return;
      const cash = (res && res.success && res.data) ? res.data : null;
      STATE.ownerDash = { d: d, cash: cash, error: cash ? '' : ((res && res.message) || 'Data cash flow belum dapat dimuat.') };
      STATE.cashYm = cash ? ((cash.months || []).some(m => m.ym === cash.now_ym) ? cash.now_ym : 'ALL') : 'ALL';
      container.innerHTML = ownerDashHtml_();
      refreshIcons();
    }

    function ownerDashHtml_() {
      const od = STATE.ownerDash || {};
      const d = od.d || {};
      const accents = ['#0284c7', '#0d9488', '#d97706', '#e11d48'];
      const icons = ['users', 'calendar-check', 'clipboard-check', 'receipt'];
      const kpis = (d.metrics || []).map((m, i) => kpiCardHtml_(m.label, String(m.value), escapeHtml(m.sub || ''), accents[i % 4], icons[i % 4], '', '', dashTargetFor_('owner', i, m), m.meta)).join('');
      const today = Array.isArray(d.todayAppointments) ? d.todayAppointments : [];
      const todayHtml = today.length === 0 ? '' : `
        <div class="saas-card mt-3 overflow-hidden">
          <div class="flex items-center justify-between px-3 py-2.5 border-b border-slate-100">
            <h3 class="text-xs font-bold text-slate-900">Jadwal Hari Ini</h3>
            <button onclick="navigateTab('schedules')" class="text-[11px] font-semibold text-sky-600">Kelola →</button>
          </div>
          <div class="divide-y divide-slate-100">
            ${cappedRowsHtml_(today.map(a => `
              <div class="px-3 py-2 flex items-center justify-between gap-2 rtc-prow-go"${dashRowGo_('schedule')} aria-label="Buka jadwal ${escapeHtml(a.patient_name)}">
                <div class="min-w-0">
                  <div class="text-xs font-semibold text-slate-900 truncate">${escapeHtml(a.start_time)}–${escapeHtml(a.end_time)} • ${escapeHtml(a.patient_name)}</div>
                  <div class="text-[11px] text-slate-500 truncate">${escapeHtml(a.service_code)} • ${escapeHtml(a.scheduled_therapist_name)}</div>
                </div>
                ${getStatusBadge(a.status)}
              </div>`), 5)}
          </div>
        </div>`;
      return `
        <div class="rtc-section-head">
          <div>
            <h1 class="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">Dashboard OWNER</h1>
            <p class="hidden lg:block text-xs text-slate-500 mt-0.5">Pelayanan dan arus kas RTC CARE dalam satu tampilan</p>
          </div>
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-200 text-[11px] font-semibold text-slate-600">
            <span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>Sistem Aktif</span>
          </span>
        </div>
        <section aria-label="Pelayanan">
          <h2 class="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 flex items-center gap-1.5"><i data-lucide="heart-pulse" class="w-3.5 h-3.5"></i>Pelayanan</h2>
          <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">${kpis}</div>
          ${todayHtml}
        </section>
        <section aria-label="Cash Flow" class="mt-5" id="cash-section">${cashClusterHtml_()}</section>`;
    }

    function cashCurrent_() {
      const c = (STATE.ownerDash || {}).cash;
      if (!c) return null;
      const sel = STATE.cashYm || 'ALL';
      const idx = (c.months || []).findIndex(m => m.ym === sel);
      const cur = sel === 'ALL' ? c.period : (c.months[idx] || c.period);
      const prev = (sel !== 'ALL' && idx > 0) ? c.months[idx - 1] : null;
      return { c: c, sel: sel, cur: cur, prev: prev };
    }

    function deltaChip_(now, before, goodWhenUp, label) {
      if (before === null || before === undefined) return '';
      if (!(before > 0) && !(before < 0)) return now > 0 ? `<span class="text-slate-500">baru bulan ini</span>` : '';
      const p = Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
      if (p === 0) return `<span class="text-slate-500">sama dgn ${label}</span>`;
      const up = p > 0, good = goodWhenUp ? up : !up;
      return `<span class="${good ? 'text-emerald-700' : 'text-rose-700'} font-semibold">${up ? '▲' : '▼'} ${fmtPct_(Math.abs(p))}</span> <span class="text-slate-500">vs ${label}</span>`;
    }

    function cashClusterHtml_() {
      const od = STATE.ownerDash || {};
      if (!od.cash) {
        return `<div class="saas-card p-4 text-center text-xs text-rose-600">${escapeHtml(od.error || 'Data cash flow belum dapat dimuat.')}
          <div class="mt-2"><button onclick="setCashRange(String(new Date().getFullYear()))" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold">Coba Lagi</button></div></div>`;
      }
      const k = cashCurrent_();
      const c = k.c, cur = k.cur, sel = k.sel;
      const isAll = sel === 'ALL';
      const rangeIsYear = /^\d{4}$/.test(String(c.range));
      const periodLabel = isAll ? 'Tahun ' + c.range : ymLabel_(sel);
      const rangeOpts = (c.years || []).map(y => `<option value="${y}" ${String(c.range) === String(y) ? 'selected' : ''}>Tahun ${y}${String(y) === String((c.years || [])[0]) ? ' (berjalan)' : ''}</option>`).join('');
      const monthOpts = `<option value="ALL" ${isAll ? 'selected' : ''}>Semua bulan</option>` + (c.months || []).map(m => `<option value="${m.ym}" ${sel === m.ym ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('');
      const hasData = (cur.gross + cur.total_cost + cur.sessions) > 0;
      const stMap = { SEHAT: ['bg-emerald-600', 'SEHAT'], WASPADA: ['bg-amber-500', 'WASPADA'], DEFISIT: ['bg-rose-600', 'DEFISIT'] };
      const st = hasData ? stMap[cur.status] : ['bg-slate-400', 'BELUM ADA DATA'];
      const netCls = cur.net < 0 ? 'text-rose-700' : 'text-emerald-700';
      const prevLbl = 'bulan lalu';
      const prevNet = k.prev ? k.prev.net : null;
      const svc = cur.sessions_by_code || {};
      const adminSub = `Pokok ${fmtCompact_(cur.admin_base)} • Hadir ${fmtCompact_(cur.admin_attendance)} • OT ${fmtCompact_(cur.admin_ot)}`;
      const header = `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
          <h2 class="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5"><i data-lucide="wallet" class="w-3.5 h-3.5"></i>Cash Flow • ${escapeHtml(periodLabel)}</h2>
          <div class="flex flex-wrap items-center gap-2">
            <select onchange="setCashRange(this.value)" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800" aria-label="Pilih periode">${rangeOpts}</select>
            <select onchange="setCashMonth(this.value)" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800" aria-label="Pilih bulan">${monthOpts}</select>
            <button type="button" onclick="openBookkeepingModal()" class="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg">Pembukuan</button>
          </div>
        </div>`;
      const cards = `
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
          ${kpiCardHtml_('Pendapatan Net RTC', formatRupiah(cur.net), `<span class="inline-flex items-center gap-1.5"><span class="px-1.5 py-0.5 rounded text-white text-[10px] font-bold ${st[0]}">${st[1]}</span> Margin ${fmtPct_(cur.margin_pct)} • ${deltaChip_(cur.net, prevNet, true, prevLbl) || 'Σ(bruto sesi − fee terapis) − (gaji admin + pengeluaran)'}</span>`, '#059669', 'trending-up', 'col-span-2', netCls, 'fees')}
          ${kpiCardHtml_('Pendapatan Bruto', formatRupiah(cur.gross), (k.prev ? deltaChip_(cur.gross, k.prev.gross, true, prevLbl) + ' ' : '') + escapeHtml('• Per sesi terlaksana • Kas masuk ' + fmtCompact_(cur.cash_in || 0)), '#0284c7', 'banknote', '', '', 'billing')}
          ${kpiCardHtml_('Fee Terapis', formatRupiah(cur.therapist_fee), fmtPct_(pct_(cur.therapist_fee, cur.gross)) + ' dari bruto', '#7c3aed', 'users', '', '', 'fees')}
          ${kpiCardHtml_('Fee Admin', formatRupiah(cur.admin_fee), escapeHtml(adminSub), '#d97706', 'user-check', '', '', 'fees')}
          ${kpiCardHtml_('Pengeluaran RTC', formatRupiah(cur.expenses), fmtPct_(pct_(cur.expenses, cur.gross)) + ' dari bruto', '#e11d48', 'receipt', '', '', 'fees')}
          ${kpiCardHtml_(isAll ? 'Layanan Periode Ini' : 'Layanan Bulan Ini', String(cur.sessions), `TW ${svc.TW || 0} • SI ${svc.SI || 0} • OT ${svc.OT || 0}`, '#0d9488', 'calendar-check', '', '', 'schedule')}
          ${kpiCardHtml_(isAll ? 'Pasien Periode Ini' : 'Pasien Bulan Ini', String(cur.patients), 'Pasien yang menjalani layanan', '#0891b2', 'user-round', '', '', 'patients')}
        </div>`;
      if (!hasData) {
        return header + cards + `<div class="saas-card p-4 mt-3 text-center text-xs text-slate-500">Belum ada transaksi, layanan, atau pengeluaran pada periode ini.</div>`;
      }
      const ymList = c.months || [];
      const exp = (cur.expense_items || []).slice(0, 5);
      const th = (cur.therapist_items || []).slice().sort((a, b) => b.fee - a.fee).slice(0, 5);
      const bar = (label, val, pctv, color, sub) => `
        <div class="py-1.5">
          <div class="flex items-center justify-between gap-2 text-xs"><span class="font-semibold text-slate-800 truncate">${escapeHtml(label)}</span><span class="text-slate-700 shrink-0">${formatRupiah(val)} <span class="text-slate-400">• ${fmtPct_(pctv)}</span></span></div>
          <div class="h-1.5 rounded-full bg-slate-100 mt-1"><div class="h-1.5 rounded-full" style="width:${Math.max(2, Math.min(100, pctv))}%;background:${color};"></div></div>
          ${sub ? `<div class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(sub)}</div>` : ''}
        </div>`;
      const incomeTypes = [['Sesi terapi', cur.income_by_type.SESSION], ['Asesmen awal', cur.income_by_type.ASSESSMENT], ['No-show terpotong', cur.income_by_type.NOSHOW], ['Pendaftaran', cur.income_by_type.REGISTRATION]].filter(x => x[1] > 0);
      return header + cards + foldOpen_('cash-charts', 'trending-up', 'Grafik & Rincian Arus Kas', 'Tren, komposisi, pengeluaran & fee terbesar') + `
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 p-3">
          <div class="saas-card p-3">
            <h3 class="text-xs font-bold text-slate-900 mb-1">Tren Pendapatan, Biaya & Net</h3>
            <div class="overflow-x-auto">${svgTrendChart_(ymList, sel)}</div>
            <div class="flex flex-wrap gap-3 text-[11px] text-slate-600 mt-1"><span><i class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#0d9488"></i> Bruto</span><span><i class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#8b5cf6"></i> Total biaya</span><span><i class="inline-block w-2.5 h-0.5 align-middle" style="background:#f97316"></i> Net</span></div>
          </div>
          <div class="saas-card p-3">
            <h3 class="text-xs font-bold text-slate-900 mb-1">Jumlah Layanan per Bulan</h3>
            <div class="overflow-x-auto">${svgSessionsChart_(ymList, sel)}</div>
            <div class="flex flex-wrap gap-3 text-[11px] text-slate-600 mt-1"><span><i class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#0ea5e9"></i> TW</span><span><i class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#8b5cf6"></i> SI</span><span><i class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#f59e0b"></i> OT</span></div>
          </div>
          <div class="saas-card p-3">
            <h3 class="text-xs font-bold text-slate-900 mb-2">Komposisi ${isAll ? 'Periode' : 'Bulan'} Ini</h3>
            ${svgDonut_(cur)}
            ${incomeTypes.length ? `<div class="mt-2 pt-2 border-t border-slate-100 text-[11px] text-slate-600"><span class="font-semibold">Sumber pendapatan:</span> ${incomeTypes.map(x => escapeHtml(x[0]) + ' ' + formatRupiah(x[1])).join(' • ')}</div>` : ''}
          </div>
          <div class="saas-card p-3">
            <h3 class="text-xs font-bold text-slate-900 mb-1">Pengeluaran Terbesar</h3>
            ${exp.length ? exp.map(e => bar(e.desc, e.amount, pct_(e.amount, cur.expenses), '#e11d48')).join('') : '<p class="text-[11px] text-slate-400 py-2">Belum ada pengeluaran RTC pada periode ini.</p>'}
            <h3 class="text-xs font-bold text-slate-900 mt-3 mb-1 pt-2 border-t border-slate-100">Fee Terapis Terbesar</h3>
            ${th.length ? th.map(t => bar(t.name, t.fee, pct_(t.fee, cur.therapist_fee), '#7c3aed', t.sessions + ' sesi')).join('') : '<p class="text-[11px] text-slate-400 py-2">Belum ada fee terapis pada periode ini.</p>'}
          </div>
        </div>` + foldClose_();
    }

    function setCashMonth(ym) {
      STATE.cashYm = ym || 'ALL';
      const el = document.getElementById('cash-section');
      if (el) { el.innerHTML = cashClusterHtml_(); refreshIcons(); }
    }
    async function setCashRange(v) {
      const el = document.getElementById('cash-section');
      if (el) el.style.opacity = '0.55';
      const res = await callServer('getOwnerCashFlow', { token: STATE.token, range: String(v) }).catch(() => null);
      if (el) el.style.opacity = '';
      if (res && res.success && res.data && STATE.ownerDash) {
        STATE.ownerDash.cash = res.data;
        STATE.ownerDash.error = '';
        STATE.cashYm = (res.data.months || []).some(m => m.ym === res.data.now_ym) ? res.data.now_ym : 'ALL';
      } else {
        showToast((res && res.message) || 'Gagal memuat cash flow.', 'error');
      }
      if (el) { el.innerHTML = cashClusterHtml_(); refreshIcons(); }
    }

    /* ---------- Grafik SVG ringan (tanpa pustaka) ---------- */
    function svgTrendChart_(months, sel) {
      const W = 640, H = 230, L = 46, R = 8, T = 12, B = 26;
      const n = months.length || 1, pw = W - L - R, ph = H - T - B, gw = pw / n;
      const maxV = Math.max(1, ...months.map(m => Math.max(m.gross, m.total_cost)));
      const minV = Math.min(0, ...months.map(m => m.net));
      const span = (maxV - minV) || 1;
      const y = v => T + ph - ((v - minV) / span) * ph;
      let g = '';
      for (let i = 0; i <= 4; i++) {
        const v = minV + (span * i) / 4, yy = y(v);
        g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#e2e8f0" stroke-width="1"/><text x="${L - 4}" y="${yy + 3}" text-anchor="end" font-size="9" fill="#64748b">${fmtCompact_(v)}</text>`;
      }
      const y0 = y(0);
      let bars = '', pts = [], labels = '', hits = '';
      months.forEach((m, i) => {
        const x0 = L + i * gw, bw = Math.max(4, gw * 0.32);
        const cx = x0 + gw / 2;
        if (sel === m.ym) bars += `<rect x="${x0 + 1}" y="${T}" width="${gw - 2}" height="${ph}" fill="#e0f2fe" rx="3"/>`;
        bars += `<rect x="${cx - bw - 1}" y="${Math.min(y(m.gross), y0)}" width="${bw}" height="${Math.abs(y0 - y(m.gross))}" fill="#0d9488" rx="1.5"/>`;
        bars += `<rect x="${cx + 1}" y="${Math.min(y(m.total_cost), y0)}" width="${bw}" height="${Math.abs(y0 - y(m.total_cost))}" fill="#8b5cf6" rx="1.5"/>`;
        pts.push([cx, y(m.net)]);
        labels += `<text x="${cx}" y="${H - 9}" text-anchor="middle" font-size="9" fill="${sel === m.ym ? '#0369a1' : '#64748b'}" font-weight="${sel === m.ym ? '700' : '400'}">${MONTHS_ID_SHORT_[parseInt(m.ym.slice(5, 7), 10) - 1]}</text>`;
        hits += `<rect x="${x0}" y="${T}" width="${gw}" height="${ph + B}" fill="transparent" style="cursor:pointer" onclick="setCashMonth('${m.ym}')"><title>${escapeHtml(m.label)}: Bruto ${formatRupiah(m.gross)} • Biaya ${formatRupiah(m.total_cost)} • Net ${formatRupiah(m.net)}</title></rect>`;
      });
      const line = pts.length ? `<polyline points="${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}" fill="none" stroke="#f97316" stroke-width="2" stroke-linejoin="round"/>` + pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.6" fill="#f97316"/>`).join('') : '';
      return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:420px;height:auto;display:block" role="img" aria-label="Grafik tren pendapatan bruto, total biaya dan net per bulan">${g}<line x1="${L}" x2="${W - R}" y1="${y0}" y2="${y0}" stroke="#94a3b8" stroke-width="1"/>${bars}${line}${labels}${hits}</svg>`;
    }

    function svgSessionsChart_(months, sel) {
      const W = 640, H = 230, L = 34, R = 8, T = 12, B = 26;
      const n = months.length || 1, pw = W - L - R, ph = H - T - B, gw = pw / n;
      const maxV = Math.max(4, ...months.map(m => m.sessions));
      const y = v => T + ph - (v / maxV) * ph;
      let g = '';
      for (let i = 0; i <= 4; i++) {
        const v = (maxV * i) / 4, yy = y(v);
        g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#e2e8f0" stroke-width="1"/><text x="${L - 4}" y="${yy + 3}" text-anchor="end" font-size="9" fill="#64748b">${Math.round(v)}</text>`;
      }
      let bars = '', labels = '', hits = '';
      months.forEach((m, i) => {
        const x0 = L + i * gw, bw = Math.max(6, gw * 0.55), cx = x0 + gw / 2;
        if (sel === m.ym) bars += `<rect x="${x0 + 1}" y="${T}" width="${gw - 2}" height="${ph}" fill="#e0f2fe" rx="3"/>`;
        let acc = 0;
        [['TW', '#0ea5e9'], ['SI', '#8b5cf6'], ['OT', '#f59e0b']].forEach(s => {
          const v = (m.sessions_by_code || {})[s[0]] || 0;
          if (v > 0) { bars += `<rect x="${cx - bw / 2}" y="${y(acc + v)}" width="${bw}" height="${y(acc) - y(acc + v)}" fill="${s[1]}"/>`; acc += v; }
        });
        if (m.sessions > 0) bars += `<text x="${cx}" y="${y(m.sessions) - 3}" text-anchor="middle" font-size="9" fill="#334155" font-weight="600">${m.sessions}</text>`;
        labels += `<text x="${cx}" y="${H - 9}" text-anchor="middle" font-size="9" fill="${sel === m.ym ? '#0369a1' : '#64748b'}" font-weight="${sel === m.ym ? '700' : '400'}">${MONTHS_ID_SHORT_[parseInt(m.ym.slice(5, 7), 10) - 1]}</text>`;
        hits += `<rect x="${x0}" y="${T}" width="${gw}" height="${ph + B}" fill="transparent" style="cursor:pointer" onclick="setCashMonth('${m.ym}')"><title>${escapeHtml(m.label)}: ${m.sessions} layanan</title></rect>`;
      });
      return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:420px;height:auto;display:block" role="img" aria-label="Grafik jumlah layanan TW, SI, OT per bulan">${g}${bars}${labels}${hits}</svg>`;
    }

    function svgDonut_(cur) {
      const segs = [
        { label: 'Pendapatan Net', v: Math.max(0, cur.net), color: '#059669' },
        { label: 'Fee Terapis', v: cur.therapist_fee, color: '#7c3aed' },
        { label: 'Fee Admin', v: cur.admin_fee, color: '#d97706' },
        { label: 'Pengeluaran RTC', v: cur.expenses, color: '#e11d48' }
      ].filter(s => s.v > 0);
      const total = segs.reduce((a, s) => a + s.v, 0);
      if (total <= 0) return '<p class="text-[11px] text-slate-400 py-4 text-center">Belum ada data untuk komposisi.</p>';
      let offset = 25, arcs = '';
      segs.forEach(s => {
        const p = (s.v / total) * 100;
        arcs += `<circle cx="21" cy="21" r="15.9155" fill="none" stroke="${s.color}" stroke-width="6" stroke-dasharray="${p.toFixed(2)} ${(100 - p).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>`;
        offset -= p;
      });
      const center = cur.net < 0 ? 'Defisit' : fmtPct_(cur.margin_pct);
      const centerSub = cur.net < 0 ? 'biaya > bruto' : 'margin net';
      return `
        <div class="flex items-center gap-4">
          <svg viewBox="0 0 42 42" style="width:132px;height:132px;flex:none" role="img" aria-label="Komposisi pendapatan bruto">
            <circle cx="21" cy="21" r="15.9155" fill="none" stroke="#f1f5f9" stroke-width="6"/>${arcs}
            <text x="21" y="21.5" text-anchor="middle" font-size="5.4" font-weight="700" fill="#0f172a">${center}</text>
            <text x="21" y="26.5" text-anchor="middle" font-size="2.8" fill="#64748b">${centerSub}</text>
          </svg>
          <div class="min-w-0 flex-1 space-y-1.5">
            ${segs.map(s => `<div class="flex items-center justify-between gap-2 text-[11px]"><span class="flex items-center gap-1.5 min-w-0"><i class="inline-block w-2.5 h-2.5 rounded-sm shrink-0" style="background:${s.color}"></i><span class="truncate text-slate-700">${escapeHtml(s.label)}</span></span><span class="text-slate-900 font-semibold shrink-0">${formatRupiah(s.v)} <span class="text-slate-400 font-normal">${fmtPct_(pct_(s.v, total))}</span></span></div>`).join('')}
          </div>
        </div>`;
    }

    /* =====================================================================
     * F. PEMBUKUAN (1 TAHUN / 12 BULAN TERAKHIR) — EXCEL & PDF
     * ===================================================================== */
    async function openBookkeepingModal() {
      const c0 = (STATE.ownerDash || {}).cash;
      const range = c0 ? String(c0.range) : String(new Date().getFullYear());
      STATE.book = { range: range, data: null };
      openModal('Pembukuan RTC CARE', '<div class="p-6 text-center text-xs text-slate-500">Memuat data pembukuan...</div>', { size: 'xl' });
      await loadBookkeeping_(range);
    }

    async function loadBookkeeping_(range) {
      const res = await callServer('getOwnerCashFlow', { token: STATE.token, range: String(range), detail: true }).catch(() => null);
      const body = document.getElementById('modal-body');
      if (!res || !res.success || !res.data) {
        if (body) body.innerHTML = `<p class="text-xs text-rose-600 p-3">${escapeHtml((res && res.message) || 'Gagal memuat data pembukuan.')}</p>`;
        return;
      }
      STATE.book = { range: String(range), data: res.data };
      if (body) body.innerHTML = bookkeepingBodyHtml_();
    }

    function bookTotals_(months) {
      const t = { gross: 0, therapist_fee: 0, admin_fee: 0, expenses: 0, total_cost: 0, net: 0, sessions: 0, cash_in: 0, no_package: 0,
        income: { SESSION: 0, ASSESSMENT: 0, NOSHOW: 0, REGISTRATION: 0 }, admin_base: 0, admin_attendance: 0, admin_ot: 0 };
      months.forEach(m => {
        ['gross', 'therapist_fee', 'admin_fee', 'expenses', 'total_cost', 'net', 'sessions', 'cash_in', 'no_package', 'admin_base', 'admin_attendance', 'admin_ot'].forEach(k => { t[k] += Number(m[k] || 0); });
        ['SESSION', 'ASSESSMENT', 'NOSHOW', 'REGISTRATION'].forEach(k => { t.income[k] += Number((m.income_by_type || {})[k] || 0); });
      });
      t.treatment_gross = t.income.SESSION + t.income.ASSESSMENT + t.income.NOSHOW;   // bruto dari tindakan terlaksana
      t.service_net = t.treatment_gross - t.therapist_fee;                            // jumlah net per layanan
      return t;
    }

    function bookRangeLabel_(data) { return 'Tahun ' + data.range; }

    const BOOK_KIND_LABEL_ = { PAKET: 'Paket terapi', PAKET_PINDAHAN: 'Paket pindahan', TARIF_ASESMEN: 'Tarif asesmen', NOSHOW_PAKET: 'No-show potong paket', TIDAK_DIPOTONG: 'No-show tidak potong sesi', TANPA_PAKET: 'TANPA PAKET (bruto 0)', TANPA_TARIF_ASESMEN: 'TANPA TARIF ASESMEN (bruto 0)', TANPA_SESI: 'TANPA DATA SESI (bruto 0)' };
    const BOOK_WIDTHS_ = { 'Rincian Layanan': [5, 12, 7, 12, 24, 14, 8, 18, 14, 16, 24, 17, 14, 12, 14], 'Arus Kas Masuk': [12, 16, 24, 14, 14, 24, 14, 16], 'Rumus & Catatan': [110] };

    /** Rekap verifikasi: apakah jumlah rincian per tindakan sama dengan angka di kartu/ringkasan. */
    function bookChecks_(data, t) {
      const rows = data.ledger_rows || [];
      const sumG = rows.reduce((a, x) => a + x.gross, 0), sumF = rows.reduce((a, x) => a + x.fee, 0);
      const netCalc = (sumG - sumF) + t.income.REGISTRATION - (t.admin_fee + t.expenses);
      return { rows: rows.length, sumG: sumG, sumF: sumF,
        okG: sumG === t.treatment_gross, okF: sumF === t.therapist_fee, okNet: netCalc === t.net, netCalc: netCalc };
    }

    function bookkeepingBodyHtml_() {
      const b = STATE.book, data = b.data;
      const months = data.months || [];
      const t = bookTotals_(months);
      const ck = bookChecks_(data, t);
      const opts = (data.years || []).map(y => `<option value="${y}" ${String(b.range) === String(y) ? 'selected' : ''}>Tahun ${y}${String(y) === String((data.years || [])[0]) ? ' (berjalan)' : ''}</option>`).join('');
      const margin = t.gross > 0 ? Math.round((t.net / t.gross) * 1000) / 10 : 0;
      const th = 'padding:7px;', td = 'padding:6px 7px;';
      return `
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <div class="flex items-center gap-2">
              <label for="book-range" class="text-xs font-semibold text-slate-700">Periode:</label>
              <select id="book-range" onchange="loadBookkeeping_(this.value)" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold text-slate-800">${opts}</select>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button type="button" id="btn-book-xlsx" onclick="downloadBookkeepingExcel()" class="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">Unduh Excel</button>
              <button type="button" onclick="exportBookkeepingPdf()" class="px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold">Unduh PDF</button>
              <span id="book-dl-host"></span>
            </div>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div class="p-2.5 rounded-xl border border-slate-200 bg-white"><div class="text-[10px] font-semibold text-slate-500 uppercase">Pendapatan Bruto</div><div class="text-sm font-bold text-slate-900">${formatRupiah(t.gross)}</div><div class="text-[10px] text-slate-500">Kas masuk ${formatRupiah(t.cash_in)}</div></div>
            <div class="p-2.5 rounded-xl border border-slate-200 bg-white"><div class="text-[10px] font-semibold text-slate-500 uppercase">Fee Terapis + Admin</div><div class="text-sm font-bold text-slate-900">${formatRupiah(t.therapist_fee + t.admin_fee)}</div></div>
            <div class="p-2.5 rounded-xl border border-slate-200 bg-white"><div class="text-[10px] font-semibold text-slate-500 uppercase">Pengeluaran RTC</div><div class="text-sm font-bold text-slate-900">${formatRupiah(t.expenses)}</div></div>
            <div class="p-2.5 rounded-xl border border-slate-200 bg-white"><div class="text-[10px] font-semibold text-slate-500 uppercase">Net RTC (${fmtPct_(margin)})</div><div class="text-sm font-bold ${t.net < 0 ? 'text-rose-700' : 'text-emerald-700'}">${formatRupiah(t.net)}</div></div>
          </div>
          <div class="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table class="rtc-rtable-off" style="width:100%;border-collapse:collapse;font-size:11.5px;min-width:760px;">
              <thead><tr style="background:#f8fafc;text-align:right;color:#475569;">
                <th style="${th}text-align:left;">Bulan</th><th style="${th}">Bruto Tindakan</th><th style="${th}">Pendaftaran</th><th style="${th}">Fee Terapis</th><th style="${th}">Net Layanan</th><th style="${th}">Gaji Admin</th><th style="${th}">Pengeluaran</th><th style="${th}">Net RTC</th></tr></thead>
              <tbody>${months.map(m => { const tg = Number(m.income_by_type.SESSION || 0) + Number(m.income_by_type.ASSESSMENT || 0) + Number(m.income_by_type.NOSHOW || 0); return `<tr style="border-top:1px solid #e2e8f0;text-align:right;"><td style="${td}text-align:left;font-weight:600;">${escapeHtml(m.label)}</td><td style="${td}">${formatRupiah(tg)}</td><td style="${td}">${formatRupiah(m.income_by_type.REGISTRATION || 0)}</td><td style="${td}">${formatRupiah(m.therapist_fee)}</td><td style="${td}">${formatRupiah(tg - m.therapist_fee)}</td><td style="${td}">${formatRupiah(m.admin_fee)}</td><td style="${td}">${formatRupiah(m.expenses)}</td><td style="${td}font-weight:700;color:${m.net < 0 ? '#be123c' : '#047857'};">${formatRupiah(m.net)}</td></tr>`; }).join('')}
                <tr style="border-top:2px solid #0f172a;text-align:right;font-weight:700;background:#f8fafc;"><td style="${th}text-align:left;">TOTAL</td><td style="${th}">${formatRupiah(t.treatment_gross)}</td><td style="${th}">${formatRupiah(t.income.REGISTRATION)}</td><td style="${th}">${formatRupiah(t.therapist_fee)}</td><td style="${th}">${formatRupiah(t.service_net)}</td><td style="${th}">${formatRupiah(t.admin_fee)}</td><td style="${th}">${formatRupiah(t.expenses)}</td><td style="${th}">${formatRupiah(t.net)}</td></tr>
              </tbody>
            </table>
          </div>
          <div class="p-3 rounded-xl border ${ck.okG && ck.okF && ck.okNet ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'} text-[11px]">
            <strong>${ck.okG && ck.okF && ck.okNet ? 'Pemeriksaan lolos' : 'Perlu diperiksa'}:</strong> ${ck.rows} tindakan terlaksana pada rincian • bruto ${formatRupiah(ck.sumG)} • fee ${formatRupiah(ck.sumF)} • Net RTC = Σ net layanan ${formatRupiah(t.service_net)} + pendaftaran ${formatRupiah(t.income.REGISTRATION)} − (gaji admin ${formatRupiah(t.admin_fee)} + pengeluaran ${formatRupiah(t.expenses)}) = ${formatRupiah(ck.netCalc)}.
            ${t.no_package > 0 ? `<br><strong>${t.no_package} tindakan</strong> terlaksana tanpa paket/tarif sehingga bruto Rp 0 — periksa lembar "Rincian Layanan" (kolom Dasar Bruto).` : ''}
          </div>
          <p class="text-[11px] text-slate-500">Excel/PDF berisi: Ringkasan, Rumus &amp; Catatan, Rincian Layanan (per tindakan: tanggal, pasien, enrollment, terapis, paket, bruto, fee, net), Arus Kas Masuk, Fee Terapis, Gaji Admin, dan Pengeluaran. Periode: ${escapeHtml(bookRangeLabel_(data))}.</p>
        </div>`;
    }

    function bookAoa_(data) {
      const months = data.months || [], t = bookTotals_(months), ck = bookChecks_(data, t);
      const periode = bookRangeLabel_(data);
      const lr = data.ledger_rows || [];
      const mLabel = ym => { const m = months.find(x => x.ym === ym); return m ? m.label : ym; };
      const pct = (n, d) => d > 0 ? Math.round((n / d) * 1000) / 10 : 0;
      const tgOf = m => Number(m.income_by_type.SESSION || 0) + Number(m.income_by_type.ASSESSMENT || 0) + Number(m.income_by_type.NOSHOW || 0);
      const summary = [['RUMAH TERAPI CENDRAWASIH (RTC) — PEMBUKUAN'], ['Periode', periode], ['Dasar perhitungan', 'Bruto per tindakan/sesi TERLAKSANA (bukan kas masuk)'], [],
        ['Bulan', 'Bruto Sesi Terapi', 'Bruto Asesmen Awal', 'Bruto No-Show Terpotong', 'Bruto Tindakan', 'Biaya Pendaftaran', 'Total Pendapatan Bruto', 'Fee Terapis', 'Net Layanan (Bruto Tindakan − Fee)', 'Gaji Admin', 'Pengeluaran RTC', 'Net RTC', 'Margin Net (%)', 'Layanan', 'TW', 'SI', 'OT', 'Pasien', 'Kas Masuk (info)']]
        .concat(months.map(m => [m.label, m.income_by_type.SESSION, m.income_by_type.ASSESSMENT, m.income_by_type.NOSHOW, tgOf(m), m.income_by_type.REGISTRATION, m.gross, m.therapist_fee, tgOf(m) - m.therapist_fee, m.admin_fee, m.expenses, m.net, m.margin_pct, m.sessions, (m.sessions_by_code || {}).TW || 0, (m.sessions_by_code || {}).SI || 0, (m.sessions_by_code || {}).OT || 0, m.patients, m.cash_in]))
        .concat([['TOTAL', t.income.SESSION, t.income.ASSESSMENT, t.income.NOSHOW, t.treatment_gross, t.income.REGISTRATION, t.gross, t.therapist_fee, t.service_net, t.admin_fee, t.expenses, t.net, pct(t.net, t.gross), t.sessions, '', '', '', '', t.cash_in]])
        .concat([[], ['PEMERIKSAAN'],
          ['Jumlah bruto Rincian Layanan', ck.sumG, 'harus = Bruto Tindakan', t.treatment_gross, ck.okG ? 'SESUAI' : 'TIDAK SESUAI'],
          ['Jumlah fee Rincian Layanan', ck.sumF, 'harus = Fee Terapis', t.therapist_fee, ck.okF ? 'SESUAI' : 'TIDAK SESUAI'],
          ['Net RTC dihitung ulang', ck.netCalc, 'harus = Net RTC', t.net, ck.okNet ? 'SESUAI' : 'TIDAK SESUAI'],
          ['Tindakan tanpa paket/tarif (bruto 0)', t.no_package]]);
      const notes = [['RUMUS & CATATAN PERHITUNGAN'], [],
        ['1. Bruto per tindakan = harga per sesi paket yang terpotong (harga paket ÷ jumlah sesi). Paket belum dibayar tetap dihitung karena layanan sudah terlaksana. Paket pindahan memakai harga paketnya.'],
        ['2. Asesmen awal = tarif asesmen enrollment saat sesi asesmen selesai. No-show yang memotong sesi = harga per sesi paket; fee terapisnya = fee no-show (sesuai Fee Layanan).'],
        ['3. Biaya pendaftaran bukan sesi: masuk bruto pada bulan dibayar. Pembayaran paket TIDAK menambah bruto lagi (bruto dihitung saat sesi terlaksana); pembayaran hanya tampil sebagai Kas Masuk (keterangan).'],
        ['4. Net Layanan = Bruto tindakan − Fee Terapis (per tindakan pada lembar Rincian Layanan).'],
        ['5. Net RTC (per bulan) = Σ Net Layanan + Biaya Pendaftaran − (Gaji Admin + Pengeluaran RTC).'],
        ['6. Bulan mengikuti tanggal tindakan (sesi/no-show). Pasien/enrollment/paket yang dihapus tidak ikut terhitung.'],
        ['7. Kolom Dasar Bruto: PAKET / PAKET_PINDAHAN / TARIF_ASESMEN / NOSHOW_PAKET / TIDAK_DIPOTONG; nilai TANPA_... berarti data paket/tarif tidak ditemukan sehingga bruto 0 dan perlu diperiksa.']].map(r => r);
      let no = 0;
      const detail = [['RINCIAN LAYANAN TERLAKSANA (dasar perhitungan bruto & fee)'], ['Periode', periode], [],
        ['No', 'Tanggal', 'Jam', 'Bulan', 'Pasien', 'No. RM', 'Layanan', 'Enrollment', 'Terapis', 'Jenis Tindakan', 'Dasar Bruto', 'Kode Paket', 'Bruto', 'Fee Terapis', 'Net Layanan']]
        .concat(lr.map(x => [++no, x.date, x.time, mLabel(String(x.date).slice(0, 7)), x.patient_name, x.rm_number, x.service_code, x.enrollment_code, x.therapist, x.kind, BOOK_KIND_LABEL_[x.basis] || x.basis, x.package_code, x.gross, x.fee, x.net]))
        .concat([['TOTAL', '', '', '', '', '', '', '', '', '', '', '', ck.sumG, ck.sumF, ck.sumG - ck.sumF]]);
      const bySvc = {}; lr.forEach(x => { const k = x.service_code || '-'; bySvc[k] = bySvc[k] || { n: 0, g: 0, f: 0 }; bySvc[k].n++; bySvc[k].g += x.gross; bySvc[k].f += x.fee; });
      detail.push([], ['REKAP PER LAYANAN'], ['Layanan', 'Jumlah Tindakan', '', '', '', '', '', '', '', '', '', '', 'Bruto', 'Fee Terapis', 'Net Layanan']);
      Object.keys(bySvc).sort().forEach(k => detail.push([k, bySvc[k].n, '', '', '', '', '', '', '', '', '', '', bySvc[k].g, bySvc[k].f, bySvc[k].g - bySvc[k].f]));
      const cr = data.cash_rows || [];
      const cash = [['ARUS KAS MASUK (keterangan — bruto dihitung per sesi terlaksana)'], ['Periode', periode], [],
        ['Tanggal', 'Kode Transaksi', 'Pasien', 'No. RM', 'Metode', 'Jenis Pembayaran', 'Nominal', 'Masuk Bruto (Pendaftaran)']]
        .concat(cr.map(x => [x.date, x.code, x.patient_name, x.rm_number, x.method, x.type, x.amount, x.in_gross]))
        .concat([['TOTAL', '', '', '', '', '', cr.reduce((a, x) => a + x.amount, 0), cr.reduce((a, x) => a + x.in_gross, 0)]]);
      const names = []; months.forEach(m => (m.therapist_items || []).forEach(x => { if (names.indexOf(x.name) === -1) names.push(x.name); }));
      const thRows = names.map(n => {
        let sum = 0; const row = months.map(m => { const it = (m.therapist_items || []).find(x => x.name === n); const v = it ? it.fee : 0; sum += v; return v; });
        return [n].concat(row, [sum]);
      });
      const thTotals = ['TOTAL'].concat(months.map((m, i) => thRows.reduce((a, r) => a + r[i + 1], 0)), [thRows.reduce((a, r) => a + r[months.length + 1], 0)]);
      const therapist = [['Fee Terapis per Bulan'], ['Periode', periode], [], ['Terapis'].concat(months.map(m => m.label), ['Total'])].concat(thRows, [thTotals]);
      const ar = data.admin_rows || [];
      const admin = [['Gaji Admin per Bulan'], ['Periode', periode], [], ['Bulan', 'Admin', 'Gaji Pokok', 'Kehadiran', 'Over Time', 'Total']]
        .concat(ar.length ? ar.map(x => [mLabel(x.ym), x.name, x.base, x.attendance, x.ot, x.total]) : months.map(m => [m.label, '', m.admin_base, m.admin_attendance, m.admin_ot, m.admin_fee]))
        .concat([['TOTAL', '', t.admin_base, t.admin_attendance, t.admin_ot, t.admin_fee]]);
      const exps = data.expense_rows || [];
      const expense = [['Rincian Pengeluaran RTC'], ['Periode', periode], [], ['Tanggal', 'Deskripsi', 'Nominal']]
        .concat(exps.map(x => [x.date, x.description, x.amount])).concat([['TOTAL', '', exps.reduce((a, x) => a + x.amount, 0)]]);
      return { Ringkasan: summary, 'Rumus & Catatan': notes, 'Rincian Layanan': detail, 'Arus Kas Masuk': cash, 'Fee Terapis': therapist, 'Gaji Admin': admin, Pengeluaran: expense };
    }

    async function downloadBookkeepingExcel() {
      const data = STATE.book && STATE.book.data;
      if (!data) return;
      const btn = document.getElementById('btn-book-xlsx');
      if (btn) { btn.disabled = true; btn.textContent = 'Menyiapkan...'; }
      const fname = 'Pembukuan-RTC-' + (/^\d{4}$/.test(String(data.range)) ? data.range : '12-bulan-terakhir');
      const sheets = bookAoa_(data);
      try {
        const X = await loadXlsx_();
        const wb = X.utils.book_new();
        Object.keys(sheets).forEach(name => {
          const ws = X.utils.aoa_to_sheet(sheets[name]);
          const cols = Math.max.apply(null, sheets[name].map(r => r.length));
          const wset = BOOK_WIDTHS_[name];
          ws['!cols'] = Array.from({ length: cols }, (_, i) => ({ wch: wset ? (wset[i] || 14) : (i === 0 ? 24 : (name === 'Pengeluaran' && i === 1 ? 40 : 16)) }));
          X.utils.book_append_sheet(wb, ws, name);
        });
        const out = X.write(wb, { bookType: 'xlsx', type: 'array' });
        offerDownload_('book-dl-host', new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fname + '.xlsx', 'Buka / Simpan Excel');
      } catch (err) {
        // Cadangan: tabel HTML yang dapat dibuka Excel (.xls)
        const esc = escapeHtml;
        const html = '<html><head><meta charset="utf-8"></head><body>' + Object.keys(sheets).map(name => `<h3>${esc(name)}</h3><table border="1">${sheets[name].map(r => '<tr>' + r.map(v => '<td>' + esc(v) + '</td>').join('') + '</tr>').join('')}</table>`).join('<br/>') + '</body></html>';
        offerDownload_('book-dl-host', new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel' }), fname + '.xls', 'Buka / Simpan Excel (.xls)');
      }
      if (btn) { btn.disabled = false; btn.textContent = 'Unduh Excel'; }
    }

    function exportBookkeepingPdf() {
      const data = STATE.book && STATE.book.data;
      if (!data) return;
      const months = data.months || [], t = bookTotals_(months), ck = bookChecks_(data, t), periode = bookRangeLabel_(data);
      const th = 'padding:5px 6px;border-bottom:1px solid #cbd5e1;text-align:right;background:#f1f5f9;';
      const td = 'padding:4px 6px;border-bottom:1px solid #e2e8f0;text-align:right;';
      const tdl = td.replace('text-align:right;', 'text-align:left;');
      const exps = data.expense_rows || [], lr = data.ledger_rows || [], cr = data.cash_rows || [], ar = data.admin_rows || [];
      const tgOf = m => Number(m.income_by_type.SESSION || 0) + Number(m.income_by_type.ASSESSMENT || 0) + Number(m.income_by_type.NOSHOW || 0);
      const R = formatRupiah;
      const dShort = ymd => { const q = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '')); return q ? q[3] + '/' + q[2] + '/' + q[1] : escapeHtml(String(ymd || '')); };
      const bySvc = {}; lr.forEach(x => { const k = x.service_code || '-'; bySvc[k] = bySvc[k] || { n: 0, g: 0, f: 0 }; bySvc[k].n++; bySvc[k].g += x.gross; bySvc[k].f += x.fee; });
      const okAll = ck.okG && ck.okF && ck.okNet;
      const h3 = 'font-size:13px;margin:16px 0 4px;';
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Pembukuan RTC CARE</title></head><body style="font-family:Arial,sans-serif;color:#0f172a;margin:16px;">
        <h1 style="margin:0;font-size:18px;">Pembukuan Rumah Terapi Cendrawasih (RTC)</h1>
        <p style="margin:4px 0 8px;font-size:12px;color:#475569;">Periode: <strong>${escapeHtml(periode)}</strong> • Dicetak: ${escapeHtml(todayLocal_())} • Dasar: bruto per sesi/tindakan terlaksana</p>
        <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;font-size:11px;background:#f8fafc;margin-bottom:10px;">
          <strong>Rumus:</strong> Net Layanan = Bruto tindakan − Fee Terapis. &nbsp; Net RTC = Σ Net Layanan + Biaya Pendaftaran − (Gaji Admin + Pengeluaran RTC).<br>
          Bruto tindakan = harga per sesi paket yang terpotong (paket belum dibayar tetap dihitung) / tarif asesmen / no-show yang memotong sesi. Pembayaran paket hanya tampil sebagai Kas Masuk (keterangan).
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;">
          <thead><tr><th style="${th}text-align:left;">Bulan</th><th style="${th}">Bruto Tindakan</th><th style="${th}">Pendaftaran</th><th style="${th}">Fee Terapis</th><th style="${th}">Net Layanan</th><th style="${th}">Gaji Admin</th><th style="${th}">Pengeluaran</th><th style="${th}">Net RTC</th><th style="${th}">Kas Masuk</th></tr></thead>
          <tbody>${months.map(m => `<tr style="page-break-inside:avoid;"><td style="${tdl}">${escapeHtml(m.label)}</td><td style="${td}">${R(tgOf(m))}</td><td style="${td}">${R(m.income_by_type.REGISTRATION || 0)}</td><td style="${td}">${R(m.therapist_fee)}</td><td style="${td}">${R(tgOf(m) - m.therapist_fee)}</td><td style="${td}">${R(m.admin_fee)}</td><td style="${td}">${R(m.expenses)}</td><td style="${td}font-weight:700;">${R(m.net)}</td><td style="${td}color:#64748b;">${R(m.cash_in || 0)}</td></tr>`).join('')}
          <tr style="font-weight:700;background:#f1f5f9;"><td style="${tdl}">TOTAL</td><td style="${td}">${R(t.treatment_gross)}</td><td style="${td}">${R(t.income.REGISTRATION)}</td><td style="${td}">${R(t.therapist_fee)}</td><td style="${td}">${R(t.service_net)}</td><td style="${td}">${R(t.admin_fee)}</td><td style="${td}">${R(t.expenses)}</td><td style="${td}">${R(t.net)}</td><td style="${td}">${R(t.cash_in)}</td></tr></tbody>
        </table>
        <p style="font-size:11px;margin:6px 0 0;"><strong>Pemeriksaan ${okAll ? 'SESUAI' : 'TIDAK SESUAI'}:</strong> ${lr.length} tindakan • Σ bruto rincian ${R(ck.sumG)} (${ck.okG ? 'sesuai' : 'beda'}) • Σ fee rincian ${R(ck.sumF)} (${ck.okF ? 'sesuai' : 'beda'}) • Net dihitung ulang ${R(ck.netCalc)} (${ck.okNet ? 'sesuai' : 'beda'})${t.no_package > 0 ? ' • <span style="color:#be123c;">' + t.no_package + ' tindakan tanpa paket/tarif (bruto Rp 0)</span>' : ''}</p>
        <h3 style="${h3}">Rekap per Layanan</h3>
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;"><thead><tr><th style="${th}text-align:left;">Layanan</th><th style="${th}">Tindakan</th><th style="${th}">Bruto</th><th style="${th}">Fee Terapis</th><th style="${th}">Net Layanan</th></tr></thead><tbody>${Object.keys(bySvc).sort().map(k => `<tr><td style="${tdl}">${escapeHtml(k)}</td><td style="${td}">${bySvc[k].n}</td><td style="${td}">${R(bySvc[k].g)}</td><td style="${td}">${R(bySvc[k].f)}</td><td style="${td}">${R(bySvc[k].g - bySvc[k].f)}</td></tr>`).join('') || `<tr><td colspan="5" style="${tdl}color:#64748b;">Belum ada tindakan terlaksana.</td></tr>`}</tbody></table>
        <h3 style="${h3}">Rincian Layanan Terlaksana (per tindakan)</h3>
        <table style="width:100%;border-collapse:collapse;font-size:9.5px;"><thead><tr><th style="${th}text-align:left;">Tanggal</th><th style="${th}text-align:left;">Pasien / Enrollment</th><th style="${th}text-align:left;">Terapis</th><th style="${th}text-align:left;">Tindakan / Dasar</th><th style="${th}">Bruto</th><th style="${th}">Fee</th><th style="${th}">Net</th></tr></thead>
          <tbody>${lr.length ? lr.map(x => `<tr style="page-break-inside:avoid;"><td style="${tdl}">${dShort(x.date)}<br><span style="color:#64748b;">${escapeHtml(x.time || '')}</span></td><td style="${tdl}">${escapeHtml(x.patient_name)} (${escapeHtml(x.rm_number)})<br><span style="color:#64748b;">${escapeHtml(x.enrollment_code)}</span></td><td style="${tdl}">${escapeHtml(x.therapist)}</td><td style="${tdl}">${escapeHtml(x.kind)}<br><span style="color:${/^TANPA/.test(x.basis) ? '#be123c' : '#64748b'};">${escapeHtml(BOOK_KIND_LABEL_[x.basis] || x.basis)}${x.package_code ? ' • ' + escapeHtml(x.package_code) : ''}</span></td><td style="${td}">${R(x.gross)}</td><td style="${td}">${R(x.fee)}</td><td style="${td}font-weight:700;">${R(x.net)}</td></tr>`).join('') : `<tr><td colspan="7" style="${tdl}color:#64748b;">Belum ada tindakan terlaksana pada periode ini.</td></tr>`}
          <tr style="font-weight:700;background:#f1f5f9;"><td colspan="4" style="${tdl}">TOTAL</td><td style="${td}">${R(ck.sumG)}</td><td style="${td}">${R(ck.sumF)}</td><td style="${td}">${R(ck.sumG - ck.sumF)}</td></tr></tbody></table>
        <h3 style="${h3}">Arus Kas Masuk (keterangan)</h3>
        <table style="width:100%;border-collapse:collapse;font-size:9.5px;"><thead><tr><th style="${th}text-align:left;">Tanggal</th><th style="${th}text-align:left;">Kode / Pasien</th><th style="${th}text-align:left;">Jenis</th><th style="${th}">Nominal</th><th style="${th}">Masuk Bruto</th></tr></thead>
          <tbody>${cr.length ? cr.map(x => `<tr style="page-break-inside:avoid;"><td style="${tdl}">${dShort(x.date)}</td><td style="${tdl}">${escapeHtml(x.code)}<br><span style="color:#64748b;">${escapeHtml(x.patient_name)} (${escapeHtml(x.rm_number)})</span></td><td style="${tdl}">${escapeHtml(x.type)}</td><td style="${td}">${R(x.amount)}</td><td style="${td}">${R(x.in_gross)}</td></tr>`).join('') : `<tr><td colspan="5" style="${tdl}color:#64748b;">Tidak ada pembayaran pada periode ini.</td></tr>`}
          <tr style="font-weight:700;background:#f1f5f9;"><td colspan="3" style="${tdl}">TOTAL</td><td style="${td}">${R(cr.reduce((a, x) => a + x.amount, 0))}</td><td style="${td}">${R(cr.reduce((a, x) => a + x.in_gross, 0))}</td></tr></tbody></table>
        <h3 style="${h3}">Gaji Admin</h3>
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;"><thead><tr><th style="${th}text-align:left;">Bulan / Admin</th><th style="${th}">Gaji Pokok</th><th style="${th}">Kehadiran</th><th style="${th}">Over Time</th><th style="${th}">Total</th></tr></thead>
          <tbody>${(ar.length ? ar : []).map(x => `<tr><td style="${tdl}">${escapeHtml(x.ym)} • ${escapeHtml(x.name)}</td><td style="${td}">${R(x.base)}</td><td style="${td}">${R(x.attendance)}</td><td style="${td}">${R(x.ot)}</td><td style="${td}">${R(x.total)}</td></tr>`).join('')}
          <tr style="font-weight:700;background:#f1f5f9;"><td style="${tdl}">TOTAL</td><td style="${td}">${R(t.admin_base)}</td><td style="${td}">${R(t.admin_attendance)}</td><td style="${td}">${R(t.admin_ot)}</td><td style="${td}">${R(t.admin_fee)}</td></tr></tbody></table>
        <h3 style="${h3}">Rincian Pengeluaran RTC</h3>
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;"><thead><tr><th style="${tdl}">Tanggal</th><th style="${tdl}">Deskripsi</th><th style="${td}">Nominal</th></tr></thead><tbody>${exps.length ? exps.map(x => `<tr><td style="${tdl}width:90px;">${dShort(x.date)}</td><td style="${tdl}">${escapeHtml(x.description)}</td><td style="${td}width:120px;">${R(x.amount)}</td></tr>`).join('') : `<tr><td style="${tdl}">-</td><td style="${tdl}">Tidak ada pengeluaran pada periode ini</td><td style="${td}">${R(0)}</td></tr>`}
          <tr style="font-weight:700;background:#f1f5f9;"><td colspan="2" style="${tdl}">TOTAL</td><td style="${td}">${R(t.expenses)}</td></tr></tbody></table>
      </body></html>`;
      openPrintSheet('Pembukuan RTC — ' + periode, html, fnameV98_(['Pembukuan RTC', periode]));
    }

