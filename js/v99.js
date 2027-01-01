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
  const fab = document.createElement('button'); fab.id = 'v99-open'; fab.type = 'button';
  fab.style.cssText = 'min-height:44px;padding:0 12px;border-radius:12px;border:1px solid #CBD5E1;background:#fff;color:#0F172A;font-weight:700;font-size:13px;white-space:nowrap;margin-right:8px';
  function place() {
    const add = document.querySelector('[onclick="openNewPatientModal()"]') || document.querySelector('input[placeholder^="Cari nama"]');
    if (!add) return;
    if (add.tagName === 'INPUT') { const bar = add.closest('div').parentElement; if (fab.nextElementSibling !== bar) bar.before(fab); return; }
    if (fab.nextElementSibling === add && add.parentElement.id === 'v99-group') return;
    const group = document.createElement('div'); group.id = 'v99-group'; group.style.cssText = 'display:flex;align-items:stretch;gap:8px;flex:none';
    add.before(group); group.append(fab, add);
    fab.className = add.className.replace(/\bbg-\S+|\btext-white\b|\bhover:\S+/g, '');
    fab.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;gap:6px;background:#fff;color:#0F172A;border:1px solid #CBD5E1;white-space:nowrap';
  }
  const box = el('div', 'v99-box', 'position:fixed;inset:0;z-index:45;background:#F8FAFC;overflow:auto;display:none;padding:calc(env(safe-area-inset-top,0px) + 12px) 14px calc(env(safe-area-inset-bottom,0px) + 24px);-webkit-overflow-scrolling:touch');
  let open = null, full = null, view = 'wait', reg = null, cmp = null;
  // Kiriman dengan anak yang sama = satu entri (yang terbaru di depan; rows sudah urut terbaru)
  const waiting = () => { const seen = {}; return rows.filter(r => r.status === 'BARU' && !seen[r.key] && (seen[r.key] = 1)); };
  // ===== Tab di profil pasien: Rekam Medis (bawaan) dan Formulir Data Diri =====
  let tabFor = '';
  const staffRole = r => /^(owner|admin|therapist)$/.test(r);
  window.v99Hidden = (pid, r) => staffRole(r) && tabFor === String(pid);
  function panelHtml(pid) {
    const card = x => `<div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:8px">${x}</div>`;
    const F = (act, label, id) => `<button type="button" data-f="${act}" data-id="${E(id)}" style="min-height:44px;border-radius:12px;border:1px solid #E2E8F0;background:#fff;color:#0F172A;font-weight:700;font-size:13px">${label}</button>`;
    if (!at || (busy && !rows.length)) return card('Memuat formulir…');
    const mine = rows.filter(r => r.status === 'TERTAUT' && String(r.pid) === pid);
    if (!mine.length) return card('Belum ada Formulir Data Diri yang tertaut ke pasien ini.' + (staff() ? F('queue', 'Buka Daftar Tunggu', '') : ''));
    return '<div style="display:flex;flex-direction:column;gap:8px">' + mine.map(r => card(`<b>Formulir Data Diri</b><div style="color:#475569">Dikirim ${E(String(r.at).slice(0, 10).split('-').reverse().join('-'))} · ${E(r.answers['Nama Pengisi Formulir'] || '-')}</div><div style="color:#92400E">Isian orang tua. Bukan hasil asesmen.</div>${F('view', 'Lihat jawaban', r.id)}${staff() && r.hasPdf ? F('pdf', 'Ekspor PDF Formulir', r.id) : ''}`)).join('') + '</div>';
  }
  window.v99Tabs = (pt, r) => {
    if (!staffRole(r)) return '';
    const pid = String(pt.id), form = tabFor === pid;
    const T = (v, label, on) => `<button type="button" role="tab" aria-selected="${on}" data-t="${v}" data-id="${E(pid)}" style="flex:1;min-height:44px;border-radius:12px;font-weight:700;font-size:13px;border:1px solid ${on ? '#0F172A' : '#E2E8F0'};background:${on ? '#0F172A' : '#fff'};color:${on ? '#fff' : '#0F172A'}">${label}</button>`;
    return `<div role="tablist" style="display:flex;gap:8px;margin-top:12px">${T('rekam', 'Rekam Medis', !form)}${T('form', 'Formulir Data Diri', form)}</div><div id="v99-panel" data-id="${E(pid)}" style="margin-top:8px;${form ? '' : 'display:none'}">${form ? panelHtml(pid) : ''}</div>`;
  };
  function paintPanel() {
    const n = document.getElementById('v99-panel');
    if (!n || n.dataset.id !== tabFor) return;
    const h = panelHtml(tabFor);
    if (n.v99 !== h) { n.v99 = h; n.innerHTML = h; }
  }
  document.addEventListener('click', ev => {
    const t = ev.target.closest('[data-t]'), f = ev.target.closest('[data-f]');
    if (t) {
      const form = t.dataset.t === 'form'; tabFor = form ? t.dataset.id : '';
      const n = document.getElementById('v99-panel'), rk = document.getElementById('v99-rekam');
      t.parentElement.querySelectorAll('[data-t]').forEach(x => { const on = x === t; x.setAttribute('aria-selected', on); x.style.background = x.style.borderColor = on ? '#0F172A' : '#fff'; if (!on) x.style.borderColor = '#E2E8F0'; x.style.color = on ? '#fff' : '#0F172A'; });
      if (rk) rk.classList.toggle('hidden', form);
      n.style.display = form ? '' : 'none';
      if (form) { n.v99 = null; paintPanel(); refresh(false); }
    } else if (f) {
      const a = f.dataset.f, id = f.dataset.id;
      if (a === 'queue') return fab.onclick();
      if (a === 'view') { open = full = id; box.style.display = 'block'; box.scrollTop = 0; return paint(); }
      f.disabled = true; f.textContent = 'Memproses…';
      unduh(id).catch(e => alert(e.message)).then(() => { const n = document.getElementById('v99-panel'); if (n) n.v99 = null; paintPanel(); });
    }
  });
  const unduh = id => api('intakePdf', { id }).then(d => { const n = document.createElement('a'); n.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(d.data), c => c.charCodeAt(0))], { type: 'application/pdf' })); n.download = d.name; document.body.appendChild(n); n.click(); n.remove(); });
  function paintFab() {
    paintPanel();
    const ok = allowed(), n = ok ? (staff() ? waiting().length : rows.length) : 0;
    if (ok) {
      place();
      const text = staff() ? (window.innerWidth < 640 ? 'Tunggu' : 'Daftar Tunggu') : 'Formulir';
      const label = E(text) + (staff() && n ? `<span style="background:#B91C1C;color:#fff;border-radius:99px;min-width:20px;padding:0 6px;font-size:11px;line-height:20px;font-weight:700">${n}</span>` : '');
      if (fab.v99 !== label) { fab.v99 = label; fab.innerHTML = label; }
    } else fab.remove();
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
    const card = (x, t) => `<div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:8px">${t ? `<b style="font-size:12px;color:#475569">${t}</b>` : ''}${x}</div>`;
    const row = (k, v) => `<div style="display:flex;justify-content:space-between;gap:12px"><span style="color:#475569">${k}</span><span style="text-align:right">${E(v || '-')}</span></div>`;
    const tgl = v => { const d = new Date(String(v).slice(0, 10) + 'T12:00:00'); return isNaN(d) ? v : d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }); };
    const jam = v => tgl(v) + ', ' + String(v).slice(11, 16).replace(':', '.');
    const chip = (t, bg = '#DBEAFE', fg = '#1E40AF') => `<span style="background:${bg};color:${fg};border-radius:99px;padding:3px 10px;font-size:12px;font-weight:700;white-space:nowrap">${t}</span>`;
    const item = (x, extra) => card(`<div style="display:flex;justify-content:space-between;gap:8px"><b>${E(x.name)}</b>${x.status === 'TERTAUT' ? chip(E(x.rm), '#ECFDF5', '#047857') : x.former ? chip('Bekas pasien', '#F1F5F9', '#475569') : x.match ? chip('Cocok: ' + E(x.match.rm), '#FEF3C7', '#92400E') : x.maybe.length ? chip('Mungkin ganda', '#FEE2E2', '#991B1B') : chip('Baru')}</div><div style="color:#475569">${tgl(x.dob)} · dikirim ${jam(x.at)}${x.answers['Nama Pengisi Formulir'] ? ' · ' + E(x.answers['Hubungan dengan Anak']) + ' ' + E(x.answers['Nama Pengisi Formulir']) : ''}${x.copies > 1 ? ' · ' + x.copies + ' kiriman' : ''}</div>${B('view', extra, '#fff', '#0F172A', x.id)}`);
    if (cmp && r && staff()) {
      h += `<b style="font-size:19px">Bandingkan data</b><div style="color:#475569">Formulir "${E(r.name)}" dengan ${E(cmp.rm)} · ${E(cmp.name)}</div>`;
      h += cmp.rows.map(x => card(`<div style="display:flex;justify-content:space-between"><b style="font-size:12px;color:#475569">${E(x[0])}</b>${x[3] ? chip('Sama', '#ECFDF5', '#047857') : chip('Beda', '#FEF3C7', '#92400E')}</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;overflow-wrap:anywhere"><div><small style="color:#64748B">Formulir</small><br>${E(x[1] || '-')}</div><div><small style="color:#64748B">Data RTC CARE</small><br>${E(x[2] || '-')}</div></div>`)).join('');
      h += card('Data pasien dan wali di RTC CARE tidak diubah. Perbarui lewat Edit Pasien bila perlu.') + B('pick', 'Tautkan ke ' + E(cmp.rm), '#047857', '#fff', r.id) + B('cancel', 'Batal');
    } else if (!r) {
      if (staff()) h += `<div style="display:flex;gap:8px">${['done', 'wait'].map(v => `<div style="flex:1;display:grid">${B('v-' + v, v === 'done' ? 'Terdaftar' : 'Daftar Tunggu (' + waiting().length + ')', view === v ? '#0F172A' : '#fff', view === v ? '#fff' : '#0F172A')}</div>`).join('')}</div>`;
      if (staff() && view === 'done') {
        h += `<input id="v99-s" placeholder="Cari nama / No. RM" style="min-height:44px;border:1px solid #E2E8F0;border-radius:12px;padding:0 12px;font-size:16px">`;
        h += !reg ? card('Memuat pasien…') : reg.map(p => `<div data-s="${E((p.name + ' ' + p.rm).toLowerCase())}">${card(`<div style="display:flex;justify-content:space-between;gap:8px"><b>${E(p.name)}</b>${p.form ? chip('Ada formulir', '#ECFDF5', '#047857') : chip('Belum ada formulir', '#F1F5F9', '#475569')}</div><div style="color:#475569">${E(p.rm)} · ${tgl(p.dob)}</div>${B('profil', 'Buka profil', '#fff', '#0F172A', p.id)}`)}</div>`).join('');
      } else {
      if (staff()) h += waiting().map(x => item(x, 'Periksa')).join('') || card('Tidak ada formulir menunggu.');
      const done = staff() ? [] : rows.filter(x => x.status === 'TERTAUT');
      if (done.length) h += '<b>' + (staff() ? 'Sudah tertaut ke pasien' : 'Pasien yang Anda tangani') + '</b>' + done.map(x => item(x, 'Formulir')).join('');
      if (!staff() && !done.length) h += card('Belum ada formulir dari pasien yang Anda tangani.');
      h += B('reload', 'Muat ulang');
      }
    } else {
      const a = r.answers, hp = String(a['No. HP Orang Tua'] || '').replace(/\D/g, '').replace(/^0/, '62');
      h += `<div><b style="font-size:19px">${E(r.name)}</b><div style="color:#475569">${r.status === 'TERTAUT' ? E(r.rm) + ' · tertaut' : 'Daftar Tunggu · belum ada No. RM'} · dikirim ${jam(r.at)}</div></div><div style="background:#FEF3C7;color:#92400E;border-radius:12px;padding:10px 12px;font-weight:700">Isian orang tua. Bukan hasil asesmen.</div>`;
      h += card(row('Nama', r.name) + row('Panggilan', a['Nama Panggilan']) + row('Tanggal lahir', tgl(r.dob)) + row('Jenis kelamin', a['Jenis Kelamin']), 'ANAK');
      h += card(row('Nama / hubungan', (a['Nama Pengisi Formulir'] || '-') + ' / ' + (a['Hubungan dengan Anak'] || '-')) + row('HP', a['No. HP Orang Tua']) + row('Email', a['Email Orang Tua']) + row('Persetujuan', Object.keys(a).some(k => /^Persetujuan .*PDP/.test(k) && a[k]) ? '✓ PDP' : 'Belum ada') + (hp.length > 9 && staff() ? `<a href="https://wa.me/${hp}" target="_blank" rel="noopener" style="min-height:44px;display:flex;align-items:center;justify-content:center;border:1px solid #E2E8F0;border-radius:12px;font-weight:700;color:#0F172A;text-decoration:none">Chat WhatsApp</a>` : ''), 'WALI');
      h += card((full === r.id ? Object.keys(a).filter(k => !/^(Timestamp|Cap waktu|Tanggal Lahir)$/i.test(k)).map(k => `<div style="border-bottom:1px solid #F1F5F9;padding:4px 0"><div style="color:#64748B;font-size:12px">${E(k)}</div>${E(a[k])}</div>`).join('') : '') + B('full', full === r.id ? 'Sembunyikan jawaban' : 'Lihat jawaban') + (r.hasPdf && staff() ? B('pdf', 'Ekspor PDF', '#fff', '#0F172A', r.id) : ''), 'FORMULIR DATA DIRI');
      const others = rows.filter(x => x.id !== r.id && (x.key === r.key || r.maybe.includes(x.id)));
      if (staff() && others.length) h += others.map(o => {
        const diff = Object.keys(Object.assign({}, a, o.answers)).filter(k => !/^(Timestamp|Cap waktu|ID Respons)$/i.test(k) && a[k] !== o.answers[k]);
        return card(`<b>${o.key === r.key ? 'Kiriman lain' : 'Mungkin ganda'}: ${E(o.name)}</b><div style="color:#475569">${diff.length ? diff.map(k => E(k) + ': ' + E(o.answers[k] || '-')).join('<br>') : 'Isinya sama persis.'}</div>${B('view', 'Buka kiriman ini', '#fff', '#0F172A', o.id)}`);
      }).join('');
      if (r.status === 'TERTAUT' && role() === 'owner') h += B('unlink', 'Lepas tautan', '#fff', '#B91C1C', r.id);
      if (r.status === 'BARU' && staff()) {
        const m = r.mirip || [];
        h += m.length ? card(m.map(p => `<div><b>${E(p.rm)} · ${E(p.name)}</b><div style="color:#92400E">${E(p.why)}</div></div><button data-a="cmp" data-id="${E(r.id)}" data-p="${E(p.id)}" style="min-height:44px;border:0;border-radius:12px;background:#047857;color:#fff;font-weight:700">Tautkan (bandingkan dulu)</button>`).join(''), 'KEMUNGKINAN SUDAH TERDAFTAR')
          : `<div style="background:#ECFDF5;color:#047857;border-radius:12px;padding:10px 12px;font-weight:700">✓ Tidak ada pasien serupa</div>`;
        h += B('reg', 'Daftarkan', m.length ? '#fff' : '#0F172A', m.length ? '#0F172A' : '#fff', r.id);
        h += card(`<input id="v99-q" placeholder="Nama atau No. RM" style="min-height:44px;border:1px solid #E2E8F0;border-radius:12px;padding:0 12px;font-size:16px">${B('find', 'Cari', '#fff', '#0F172A', r.id)}<div id="v99-found"></div>`, 'TAUTKAN KE PASIEN YANG ADA');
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
  box.addEventListener('input', ev => { if (ev.target.id !== 'v99-s') return; const q = ev.target.value.toLowerCase(); box.querySelectorAll('[data-s]').forEach(n => { n.style.display = n.dataset.s.includes(q) ? '' : 'none'; }); });
  fab.onclick = () => { cmp = null; view = 'wait'; open = null; box.style.display = 'block'; paint(); refresh(true); };
  box.onclick = async ev => {
    const b = ev.target.closest('button'); if (!b || b.disabled) return;
    const a = b.dataset.a, id = b.dataset.id, r = rows.find(x => x.id === id);
    if (a === 'back' || a === 'close') cmp = null;
    if (a === 'close') { box.style.display = 'none'; return; }
    if (a === 'back' || a === 'view') { open = a === 'view' ? id : null; box.scrollTop = 0; return paint(); }
    if (a === 'full') { full = full === open ? null : open; return paint(); }
    if (a === 'find') {
      const q = document.getElementById('v99-q').value.trim(); if (q.length < 2) return;
      return api('intakePatients', { q }).then(d => { document.getElementById('v99-found').innerHTML = d.map(p => `<div style="margin-top:6px"><button data-a="cmp" data-id="${E(id)}" data-p="${E(p.id)}" style="width:100%;min-height:44px;border:1px solid #E2E8F0;border-radius:12px;background:#fff">${E(p.rm)} · ${E(p.name)} · ${E(p.dob)}</button></div>`).join('') || 'Tidak ditemukan.'; }).catch(e => paint(e.message));
    }
    if (a === 'cmp') { b.disabled = true; b.textContent = 'Memuat…'; return api('intakeCompare', { id, patient_id: b.dataset.p }).then(d => { cmp = d; box.scrollTop = 0; paint(); }).catch(e => paint(e.message)); }
    if (a === 'cancel') { cmp = null; return paint(); }
    if (a === 'pick') { b.disabled = true; b.textContent = 'Memproses…'; return api('intakeLink', { id, patient_id: cmp.id }).then(() => { cmp = null; open = null; reg = null; busy = null; return refresh(false); }).catch(e => paint(e.message)); }
    if (a === 'v-done' || a === 'v-wait') { view = a.slice(2); paint(); if (view === 'done') api('intakeRegistered', {}).then(d => { reg = d; if (view === 'done' && open === null) paint(); }).catch(e => paint(e.message)); return; }
    if (a === 'profil') {
      const p = reg.find(x => x.id === id); box.style.display = 'none';
      STATE.patientDetail = { id: p.id, rm: p.rm, name: p.name }; return renderActiveTabContent();
    }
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
  async function libur(year, change) {
    const d = await api('liburApi', Object.assign({ year }, change));
    let m = document.getElementById('v99-libur');
    if (!m) { m = el('div', 'v99-libur', 'position:fixed;inset:0;z-index:100000;background:#F8FAFC;overflow:auto;padding:calc(env(safe-area-inset-top,0px) + 12px) 14px calc(env(safe-area-inset-bottom,0px) + 24px)'); }
    m.innerHTML = `<div style="max-width:480px;margin:auto;display:flex;flex-direction:column;gap:8px"><div style="display:flex;justify-content:space-between"><b style="font-size:19px">Libur Nasional ${year}</b>${B('x', 'Tutup')}</div>
      <input id="v99-d" type="date" min="${year}-01-01" max="${year}-12-31" style="min-height:44px;font-size:16px"><input id="v99-nm" placeholder="Nama libur" style="min-height:44px;font-size:16px;padding:0 10px">${B('add', 'Simpan tanggal', '#0F172A', '#fff')}
      ${Object.keys(d).sort().map(k => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;background:#fff;border-radius:12px;padding:6px 10px"><span>${k.split('-').reverse().join('-')} · ${E(d[k])}</span>${B('rm', 'Hapus', '#fff', '#B91C1C', k)}</div>`).join('')}</div>`;
    m.onclick = ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'x') return m.remove();
      const date = b.dataset.a === 'rm' ? b.dataset.id : document.getElementById('v99-d').value;
      if (date) libur(year, { date, name: document.getElementById('v99-nm').value, remove: b.dataset.a === 'rm' }).catch(e => alert(e.message));
    };
  }
  document.addEventListener('click', ev => { if (ev.target.id === 'v99-libur-open') libur(Math.max(2027, Number(STATE.tariffYear) || new Date().getFullYear())).catch(e => alert(e.message)); });
  // Ringan: cek peran tiap 2 detik (tanpa server), ambil data paling sering tiap 5 menit.
  setInterval(() => { paintFab(); if (allowed() && !document.hidden && (Date.now() - at > 300000 || who !== STATE.user.id + STATE.user.activeRole)) { at = Date.now(); refresh(false); } }, 2000);
})();
