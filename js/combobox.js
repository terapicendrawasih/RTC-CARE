/* ============================================================================
 * RTC CARE — Pencarian Langsung satu kolom (V77.6)
 * Satu kolom ketik: daftar hasil muncul & menyempit SAAT mengetik (tanpa kolom cari + dropdown terpisah).
 * Dua mode:
 *   - eksternal  : <div class="rtc-cb" data-cb="external"> berisi <input> + <select> (daftar diisi ulang oleh kode lain,
 *                  mis. filterEnrollPicker). Komponen hanya menampilkan isi <select> sebagai daftar hasil.
 *   - internal   : <select data-live-search="placeholder"> biasa diubah otomatis menjadi kolom pencarian langsung.
 * <select> asli tetap menjadi sumber nilai (id, onchange, .value tidak berubah) sehingga logika lama tetap berjalan.
 * ============================================================================ */
(function () {
  'use strict';
  var uid = 0;
  var MAX = 80;

  function norm(s) {
    s = String(s == null ? '' : s).toLowerCase();
    try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
    return s;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fire(el, type) {
    var ev;
    try { ev = new Event(type, { bubbles: true }); } catch (e) { ev = document.createEvent('Event'); ev.initEvent(type, true, true); }
    el.dispatchEvent(ev);
  }

  function build(root, select, opts) {
    if (root.__rtcCb) return root.__rtcCb;
    var id = 'rtc-cb-' + (++uid);
    var input = root.querySelector('input.rtc-cb-input');
    var external = opts.external;
    var wasRequired = select.hasAttribute('required');

    if (!input) {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'rtc-cb-input';
      input.placeholder = opts.placeholder || 'Ketik untuk mencari...';
      var field = document.createElement('div');
      field.className = 'rtc-cb-field';
      field.appendChild(input);
      root.insertBefore(field, root.firstChild);
    }
    var field = input.parentNode;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', id + '-list');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('inputmode', 'search');
    input.setAttribute('enterkeyhint', 'search');
    if (!field.querySelector('.rtc-cb-clear')) {
      var clr = document.createElement('button');
      clr.type = 'button'; clr.className = 'rtc-cb-clear'; clr.setAttribute('aria-label', 'Hapus pilihan'); clr.hidden = true; clr.innerHTML = '&times;';
      field.appendChild(clr);
    }
    var clearBtn = field.querySelector('.rtc-cb-clear');

    var list = document.createElement('div');
    list.id = id + '-list'; list.className = 'rtc-cb-list'; list.setAttribute('role', 'listbox'); list.hidden = true;
    field.parentNode.insertBefore(list, field.nextSibling);

    select.classList.add('rtc-cb-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    if (wasRequired) { select.removeAttribute('required'); input.setAttribute('aria-required', 'true'); }

    var state = { items: [], shown: [], active: -1, open: false, required: wasRequired || opts.required };

    function items() {
      var out = [];
      for (var i = 0; i < select.options.length; i++) {
        var o = select.options[i];
        if (o.value === '' ) continue;
        out.push({ value: o.value, label: o.textContent.replace(/\s+/g, ' ').trim(), disabled: o.disabled, key: norm(o.textContent) });
      }
      return out;
    }
    function selectedLabel() {
      var o = select.options[select.selectedIndex];
      return (select.value && o) ? o.textContent.replace(/\s+/g, ' ').trim() : '';
    }
    function validity() {
      var ok = !state.required || !!select.value;
      try { input.setCustomValidity(ok ? '' : 'Pilih salah satu dari daftar hasil pencarian.'); } catch (e) {}
      if (state.required) input.required = true;
    }
    function reflect() {
      var lbl = selectedLabel();
      if (select.value) { if (input.value !== lbl) input.value = lbl; root.classList.add('has-value'); }
      else { root.classList.remove('has-value'); }
      clearBtn.hidden = !(select.value || input.value);
      validity();
    }
    function render() {
      state.items = items();
      var q = norm(input.value).trim();
      var showAll = external || !q || (select.value && norm(selectedLabel()) === q);
      var tokens = q ? q.split(/\s+/) : [];
      var matched = showAll ? state.items : state.items.filter(function (it) {
        for (var i = 0; i < tokens.length; i++) if (it.key.indexOf(tokens[i]) === -1) return false;
        return true;
      });
      state.shown = matched.slice(0, MAX);
      var html;
      if (!state.shown.length) {
        html = '<div class="rtc-cb-empty">' + (q ? 'Tidak ada hasil untuk &ldquo;' + esc(input.value.trim()) + '&rdquo;' : 'Tidak ada data.') + '</div>';
      } else {
        html = state.shown.map(function (it, i) {
          var sel = it.value === select.value;
          return '<div role="option" id="' + id + '-o' + i + '" class="rtc-cb-opt' + (sel ? ' is-selected' : '') + (it.disabled ? ' is-disabled' : '') +
            '" data-i="' + i + '" aria-selected="' + (sel ? 'true' : 'false') + '">' + esc(it.label) + '</div>';
        }).join('');
        if (matched.length > state.shown.length) html += '<div class="rtc-cb-more">+' + (matched.length - state.shown.length) + ' hasil lain. Ketik lebih spesifik.</div>';
      }
      list.innerHTML = html;
      state.active = -1;
      if (select.value) {
        for (var k = 0; k < state.shown.length; k++) if (state.shown[k].value === select.value) { state.active = k; break; }
      }
      markActive(false);
    }
    function markActive(scroll) {
      var nodes = list.querySelectorAll('.rtc-cb-opt');
      for (var i = 0; i < nodes.length; i++) nodes[i].classList.toggle('is-active', i === state.active);
      if (state.active >= 0 && nodes[state.active]) {
        input.setAttribute('aria-activedescendant', nodes[state.active].id);
        if (scroll && nodes[state.active].scrollIntoView) nodes[state.active].scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }
    function open() {
      if (state.open) { render(); return; }
      state.open = true; list.hidden = false; root.classList.add('is-open'); input.setAttribute('aria-expanded', 'true'); render();
    }
    function close() {
      if (!state.open) return;
      state.open = false; list.hidden = true; root.classList.remove('is-open'); input.setAttribute('aria-expanded', 'false');
      reflect();
    }
    function choose(i) {
      var it = state.shown[i];
      if (!it || it.disabled) return;
      select.value = it.value;
      input.value = it.label;
      fire(select, 'change');
      reflect();
      close();
    }
    function clearSelection(keepText) {
      var had = !!select.value;
      select.value = '';
      if (!keepText) input.value = '';
      if (had) fire(select, 'change');
      reflect();
    }

    input.addEventListener('focus', function () {
      if (select.value && input.select) { try { input.select(); } catch (e) {} }
      open();
    });
    input.addEventListener('input', function () {
      // mengetik setelah memilih = mulai pencarian baru
      if (select.value && norm(input.value).trim() !== norm(selectedLabel()).trim()) clearSelection(true);
      open();
      reflect();
    });
    input.addEventListener('keydown', function (e) {
      var k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        if (!state.open) { open(); return; }
        var n = state.shown.length; if (!n) return;
        state.active = k === 'ArrowDown' ? (state.active + 1) % n : (state.active <= 0 ? n - 1 : state.active - 1);
        markActive(true);
      } else if (k === 'Enter') {
        if (state.open && state.active >= 0) { e.preventDefault(); choose(state.active); }
        else if (state.open && state.shown.length === 1) { e.preventDefault(); choose(0); }
        else if (state.open) { e.preventDefault(); }
      } else if (k === 'Escape') {
        if (state.open) { e.preventDefault(); e.stopPropagation(); close(); }
      }
    });
    list.addEventListener('pointerdown', function (e) { e.preventDefault(); });   // jaga fokus & papan ketik tetap
    list.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('.rtc-cb-opt') : null;
      if (t) choose(parseInt(t.getAttribute('data-i'), 10));
    });
    clearBtn.addEventListener('click', function () {
      clearSelection(false);
      fire(input, 'input');           // memicu penyaringan ulang (mis. filterEnrollPicker) dengan kolom kosong
      input.focus();
    });
    document.addEventListener('pointerdown', function onDoc(e) {
      if (!document.body.contains(root)) { document.removeEventListener('pointerdown', onDoc); return; }
      if (!root.contains(e.target)) close();
    });
    if (window.MutationObserver) {
      new MutationObserver(function () { if (state.open) render(); reflect(); }).observe(select, { childList: true });
    }
    select.addEventListener('change', reflect);

    var api = { sync: function () { reflect(); if (state.open) render(); }, close: close, input: input, select: select };
    root.__rtcCb = api;
    reflect();
    return api;
  }

  function initExternal(root) {
    var select = root.querySelector('select');
    if (select) build(root, select, { external: true, required: true });
  }
  function initInternal(select) {
    if (select.__rtcCbDone || select.closest('.rtc-cb')) return;
    select.__rtcCbDone = true;
    var root = document.createElement('div');
    root.className = 'rtc-cb';
    select.parentNode.insertBefore(root, select);
    root.appendChild(select);
    build(root, select, { external: false, placeholder: select.getAttribute('data-live-search') || 'Ketik untuk mencari...' });
  }
  function scan(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches && node.matches('.rtc-cb[data-cb="external"]')) initExternal(node);
    if (node.matches && node.matches('select[data-live-search]')) initInternal(node);
    if (node.querySelectorAll) {
      var a = node.querySelectorAll('.rtc-cb[data-cb="external"]'); for (var i = 0; i < a.length; i++) initExternal(a[i]);
      var b = node.querySelectorAll('select[data-live-search]'); for (var j = 0; j < b.length; j++) initInternal(b[j]);
    }
  }
  function start() {
    scan(document.body);
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) for (var j = 0; j < muts[i].addedNodes.length; j++) scan(muts[i].addedNodes[j]);
    }).observe(document.body, { childList: true, subtree: true });
  }
  window.RTC_CB = {
    sync: function (idOrEl) {
      var el = typeof idOrEl === 'string' ? document.getElementById(idOrEl) : idOrEl;
      var root = el && el.closest ? el.closest('.rtc-cb') : null;
      if (root && root.__rtcCb) root.__rtcCb.sync();
    },
    scan: scan
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
