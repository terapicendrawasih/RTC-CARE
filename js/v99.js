/* V99: Daftar Tunggu (Owner & Admin). Modul mandiri; data hanya di memori. */
(() => {
  let rows = [], at = 0, who = '', busy = null;
  const E = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const allowed = () => typeof STATE !== 'undefined' && STATE.token && STATE.user && /^(owner|admin|therapist)$/.test(STATE.user.activeRole);
  const role = () => STATE.user.activeRole, staff = () => role() !== 'therapist';
  const api = (fn, p) => callServer(fn, Object.assign({ token: STATE.token }, p), { fresh: true, noDedupe: true, quiet: true })
    .then(r => { if (!r || !r.success) throw new Error((r && r.message) || 'Gagal terhubung.'); return r.data; });
  const el = (tag, id, css) => { let n = document.getElementById(id); if (!n) { n = document.createElement(tag); n.id = id; n.style.cssText = css; document.body.appendChild(n); } return n; };
  const B = (act, label, bg = '#fff', fg = '#0F172A', id = '') => `<button data-a="${act}" data-id="${E(id)}" style="min-height:44px;padding:0 14px;border-radius:12px;border:1px solid #E2E8F0;background:${bg};color:${fg};font-weight:700;font-size:14px">${label}</button>`;
  const fab = el('button', 'v99-fab', 'position:fixed;right:16px;bottom:calc(env(safe-area-inset-bottom,0px) + 88px);z-index:40;min-height:48px;padding:0 16px;border:0;border-radius:99px;background:#0F172A;color:#fff;font-weight:700;display:none');
  const box = el('div', 'v99-box', 'position:fixed;inset:0;z-index:45;background:#F8FAFC;overflow:auto;display:none;padding:calc(env(safe-area-inset-top,0px) + 12px) 14px calc(env(safe-area-inset-bottom,0px) + 24px);-webkit-overflow-scrolling:touch');
  let open = null;
  // Kiriman dengan anak yang sama = satu entri (yang terbaru di depan; rows sudah urut terbaru)
  const waiting = () => { const seen = {}; return rows.filter(r => r.status === 'BARU' && !seen[r.key] && (seen[r.key] = 1)); };
  function paintFab() {
    const ok = allowed(), n = ok ? (staff() ? waiting().length : rows.length) : 0;
    fab.style.display = n ? 'block' : 'none';
    if (n) fab.textContent = staff() ? '🔔 Daftar Tunggu (' + n + ')' : '📄 Formulir Pasien';
    if (!ok) box.style.display = 'none';
    document.querySelectorAll('[data-nav="patients"]').forEach(btn => {
      let m = btn.querySelector('.v99-n');
      const show = ok && staff() ? n : 0;
      if (!show) { if (m) m.remove(); return; }
      if (!m) { m = document.createElement('b'); m.className = 'v99-n'; m.style.cssText = 'margin-left:4px;background:#B91C1C;color:#fff;border-radius:99px;padding:0 6px;font-size:11px'; btn.appendChild(m); }
      if (m.textContent !== String(show)) m.textContent = show;
    });
  }
  function paint(msg) {
    const r = rows.find(x => x.id === open);
    let h = `<div style="max-width:640px;margin:auto;display:flex;flex-direction:column;gap:10px"><div style="display:flex;justify-content:space-between;gap:8px">${r ? B('back', '‹ Kembali') : '<b style="font-size:19px">' + (staff() ? 'Daftar Tunggu' : 'Formulir Pasien') + '</b>'}${B('close', 'Tutup')}</div>`;
    if (msg) h += `<div style="background:#FEF3C7;border-radius:12px;padding:10px">${E(msg)}</div>`;
    const card = x => `<div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:12px">${x}</div>`;
    if (!r) {
      if (staff()) h += waiting().map(x => card(`<b>${E(x.name)}</b> ${x.copies > 1 ? '· ' + x.copies + ' kiriman' : ''}<div style="color:#475569">Lahir ${E(x.dob)} · dikirim ${E(String(x.at).replace('T', ' ').slice(0, 16))}${x.match ? ' · Cocok: ' + E(x.match.rm) : ''}${x.former ? ' · Bekas pasien' : ''}${x.maybe.length ? ' · Mungkin ganda' : ''}</div>${B('view', 'Periksa', '#fff', '#0F172A', x.id)}`)).join('') || card('Tidak ada formulir menunggu.');
      const done = rows.filter(x => x.status === 'TERTAUT');
      if (done.length) h += '<b>' + (staff() ? 'Sudah tertaut ke pasien' : 'Pasien yang Anda tangani') + '</b>' + done.map(x => card(`${E(x.name)} · ${E(x.rm)} ${B('view', 'Formulir', '#fff', '#0F172A', x.id)}`)).join('');
      if (!staff() && !done.length) h += card('Belum ada formulir dari pasien yang Anda tangani.');
      h += B('reload', 'Muat ulang');
    } else {
      h += card(`<b>${E(r.name)}</b><div style="background:#FEF3C7;border-radius:8px;padding:6px 8px;margin-top:6px">Isian orang tua. Bukan hasil asesmen.</div>`);
      h += card(Object.keys(r.answers).map(k => `<div style="padding:4px 0;border-bottom:1px solid #F1F5F9"><div style="color:#64748B;font-size:12px">${E(k)}</div>${E(r.answers[k])}</div>`).join(''));
      const others = rows.filter(x => x.id !== r.id && ((x.key === r.key) || r.maybe.includes(x.id)));
      if (staff() && others.length) h += others.map(o => {
        const diff = Object.keys(Object.assign({}, r.answers, o.answers)).filter(k => !/^(Timestamp|Cap waktu|ID Respons)$/i.test(k) && r.answers[k] !== o.answers[k]);
        return card(`<b>${o.key === r.key ? 'Kiriman lain' : 'Mungkin ganda'}: ${E(o.name)}</b><div style="color:#475569">${diff.length ? diff.map(k => E(k) + ': ' + E(o.answers[k] || '-')).join('<br>') : 'Isinya sama persis.'}</div>${B('view', 'Buka kiriman ini', '#fff', '#0F172A', o.id)}`);
      }).join('');
      if (r.hasPdf && staff()) h += B('pdf', 'Ekspor PDF Formulir', '#fff', '#0F172A', r.id);
      if (r.status === 'TERTAUT' && role() === 'owner') h += B('unlink', 'Lepas tautan', '#fff', '#B91C1C', r.id);
      if (r.status === 'BARU' && staff()) {
        h += r.match ? B('link', `Tautkan ke ${E(r.match.rm)} · ${E(r.match.name)}`, '#047857', '#fff', r.id) : B('reg', 'Daftarkan', '#0F172A', '#fff', r.id);
        if (!r.former) h += B('del', 'Hapus formulir', '#fff', '#B91C1C', r.id);
      }
    }
    box.innerHTML = h + '</div>';
  }
  function load(sync) {
    if (!allowed()) { rows = []; paintFab(); return Promise.resolve(); }
    const me = STATE.user.id + STATE.user.activeRole;
    if (me !== who) { who = me; rows = []; busy = null; }
    return busy || (busy = api('intakeList', { sync: !!sync }).then(d => { if (who === me) { rows = d; at = Date.now(); } })
      .finally(() => { busy = null; paintFab(); }));
  }
  const refresh = sync => load(sync).then(() => box.style.display !== 'none' && paint()).catch(e => box.style.display !== 'none' && paint(e.message));
  async function register(r) {
    box.style.display = 'none';
    await openNewPatientModal();
    const a = r.answers, set = (id, v) => { const n = document.getElementById(id); if (n && v) { n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); } };
    set('pt-name', r.name); set('pt-dob', r.dob); set('pt-gender', /^p/i.test(a['Jenis Kelamin']) ? 'P' : 'L');
    set('gd-name', a['Nama Pengisi Formulir']); set('gd-email', a['Email Orang Tua']); set('gd-phone', a['No. HP Orang Tua']);
    document.querySelectorAll('input[name="pt-svc"]').forEach(n => { n.checked = false; });
  }
  fab.onclick = () => { open = null; box.style.display = 'block'; paint(); refresh(true); };
  box.onclick = async ev => {
    const b = ev.target.closest('button'); if (!b || b.disabled) return;
    const a = b.dataset.a, id = b.dataset.id, r = rows.find(x => x.id === id);
    if (a === 'close') { box.style.display = 'none'; return; }
    if (a === 'back' || a === 'view') { open = a === 'view' ? id : null; box.scrollTop = 0; return paint(); }
    if (a === 'reg') return register(r).catch(e => alert(e.message));
    if (a === 'del' && prompt('Ketik HAPUS untuk menghapus formulir dan file Drive-nya.') !== 'HAPUS') return;
    let reason = '';
    if (a === 'unlink') { reason = (prompt('Lepas tautan dari ' + r.rm + '. Data pasien tidak diubah. Alasan:') || '').trim(); if (!reason) return; }
    if (a === 'link' && !confirm('Tautkan formulir ini ke ' + r.match.rm + ' (' + r.match.name + ')? Data pasien tidak diubah.')) return;
    b.disabled = true; b.textContent = 'Memproses…';
    try {
      if (a === 'reload') return await refresh(true);
      if (a === 'pdf') { const d = await api('intakePdf', { id }); const n = document.createElement('a'); n.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(d.data), c => c.charCodeAt(0))], { type: 'application/pdf' })); n.download = d.name; document.body.appendChild(n); n.click(); n.remove(); return paint(); }
      await api({ link: 'intakeLink', del: 'intakeDelete', unlink: 'intakeUnlink' }[a], { id, reason, patient_id: r.match && r.match.id });
      open = null; busy = null; await refresh(false);
    } catch (e) { paint(e.message); }
  };
  // Konfirmasi data wali kakak-adik (daftar & Edit Pasien). Server belum menulis apa pun saat bertanya.
  const ask = (text, choices) => new Promise(done => {
    const m = document.createElement('div');
    m.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px';
    m.innerHTML = `<div role="dialog" aria-modal="true" style="background:#fff;color:#0F172A;border-radius:16px;padding:16px;max-width:420px;width:100%;display:flex;flex-direction:column;gap:10px"><b>Data wali dipakai bersama</b><div>${E(text)}</div>${choices.map((c, i) => B('c' + i, c[0])).join('')}</div>`;
    m.onclick = e => { const b = e.target.closest('button'); if (b) { m.remove(); done(choices[+b.dataset.a.slice(1)][1]); } };
    document.body.appendChild(m);
  });
  const send = window.callServer;
  window.callServer = async function (fn, payload, opts) {
    if (fn !== 'createPatientAndGuardian' && fn !== 'updatePatientRecord') return send.apply(this, arguments);
    const p = Object.assign({ v99: true }, payload), res = await send.call(this, fn, p, opts);
    const m = res && !res.success && String(res.message || '').match(/^KONFIRMASI_WALI_(DAFTAR|UBAH):([\s\S]*)$/);
    if (!m) return res;
    const extra = await ask(m[2], m[1] === 'DAFTAR'
      ? [['Tetap pakai data lama (disarankan)', { guardian_update: false }], ['Ganti dengan data yang baru diisi', { guardian_update: true }], ['Batal', null]]
      : [['Ubah untuk semua anak tersebut', { confirm_shared: true }], ['Batal', null]]);
    return extra ? send.call(this, fn, Object.assign(p, extra), opts) : { success: false, message: 'Dibatalkan. Tidak ada data yang disimpan.' };
  };
  // Ringan: cek peran tiap 2 detik (tanpa server), ambil data paling sering tiap 5 menit.
  setInterval(() => { paintFab(); if (allowed() && !document.hidden && (Date.now() - at > 300000 || who !== STATE.user.id + STATE.user.activeRole)) { at = Date.now(); refresh(false); } }, 2000);
})();
