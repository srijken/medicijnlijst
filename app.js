(() => {
  'use strict';

  const LANGS = ['nl', 'en'];
  const DOSES = ['morning', 'noon', 'evening', 'night'];
  const FIELDS = ['name', 'strength', ...DOSES, 'purpose', 'note'];
  const BACKUP_FILE = 'medicijnlijst-reservekopie.json';
  const $ = (id) => document.getElementById(id);

  let state = blank();
  let lang = detectLang();
  let statusKey = 'savedAuto';
  let editId = null;

  // ---------- Opslag (IndexedDB) ----------
  // Eén object-store 'kv' met: 'state' (lijst + geschiedenis), 'lang', 'backupDir'.
  let db = null;
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('medicijnlijst', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function dbGet(key) {
    return new Promise((resolve, reject) => {
      if (!db) return reject(new Error('no db'));
      const req = db.transaction('kv').objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function dbSet(key, value) {
    return new Promise((resolve, reject) => {
      if (!db) return reject(new Error('no db'));
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  function blank() {
    return { version: 2, person: {}, meds: [], stopped: [], history: [], updatedAt: null };
  }
  function valid(d) {
    return !!d && typeof d === 'object' && Array.isArray(d.meds) && Array.isArray(d.history);
  }
  function normalize(d) {
    return Object.assign(blank(), d, {
      person: d.person && typeof d.person === 'object' ? d.person : {},
      stopped: Array.isArray(d.stopped) ? d.stopped : []
    });
  }
  async function save() {
    try {
      await dbSet('state', state);
      setStatus('saved');
    } catch (e) {
      setStatus('saveFailed');
    }
    scheduleBackup();
  }
  function setStatus(key) {
    statusKey = key;
    $('saved').textContent = t(key);
  }

  // ---------- Taal ----------
  function detectLang() {
    const prefs = navigator.languages || [navigator.language || 'nl'];
    for (const p of prefs) {
      const code = String(p).slice(0, 2).toLowerCase();
      if (LANGS.includes(code)) return code;
    }
    return 'en';
  }
  function t(key, vars) {
    let s = window.I18N[lang][key];
    if (s == null) s = window.I18N.nl[key];
    if (s == null) return key;
    for (const k in vars || {}) s = s.replace('{' + k + '}', vars[k]);
    return s;
  }
  function applyLang() {
    document.documentElement.lang = lang;
    document.title = t('title');
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    const other = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length];
    $('langBtn').textContent = window.I18N[other].langName;
    $('langBtn').lang = other;
    $('f_days').innerHTML = t('dayShort').map((d, i) => (
      '<label class="day" title="' + esc(t('dayNames')[i]) + '"><input type="checkbox" value="' + i + '"> ' + esc(d) + '</label>'
    )).join('');
    setStatus(statusKey);
    render();
  }

  // ---------- Hulpjes ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  function fmtDate(iso, withTime) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const loc = t('locale');
    const s = d.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric' });
    return withTime ? s + ', ' + d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' }) : s;
  }
  // Dagen van de week: 0 = maandag ... 6 = zondag. Leeg = elke dag.
  function fmtDays(days) {
    return (Array.isArray(days) ? days : []).map((i) => t('dayNames')[i]).join(', ');
  }
  function label(m) { return m.name + (m.strength ? ' ' + m.strength : ''); }
  function logEvent(type, med, extra) {
    state.history.unshift(Object.assign({ at: new Date().toISOString(), type, label: label(med) }, extra));
    state.updatedAt = new Date().toISOString();
  }
  function eventDetail(h) {
    if (h.type === 'changed' && Array.isArray(h.changes)) {
      return h.changes.map((c) => {
        if (c.field === 'days') {
          return t('days') + ': ' + (fmtDays(c.from) || t('everyDay')) + ' → ' + (fmtDays(c.to) || t('everyDay'));
        }
        return t(c.field) + ': ' + (c.from || t('emptyValue')) + ' → ' + (c.to || t('emptyValue'));
      }).join(' · ');
    }
    if (h.type === 'added' && h.doses) {
      const parts = DOSES.filter((k) => h.doses[k]).map((k) => t(k).toLowerCase() + ' ' + h.doses[k]);
      if (h.days && h.days.length) parts.push(t('onlyOn', { days: fmtDays(h.days) }).toLowerCase());
      return parts.join(', ');
    }
    return '';
  }

  // ---------- Tekenen ----------
  function render() {
    document.querySelectorAll('[data-p]').forEach((el) => {
      if (document.activeElement !== el) el.value = state.person[el.dataset.p] || '';
    });

    const n = state.meds.length;
    $('rows').innerHTML = state.meds.map((m, i) => {
      const only = m.days && m.days.length
        ? '<span class="onlyon">' + esc(t('onlyOn', { days: fmtDays(m.days) })) + '</span>' : '';
      const extra = [only].concat([m.purpose, m.note].filter(Boolean).map(esc)).filter(Boolean).join('<br>');
      return '<tr>' +
        '<td class="name">' + esc(m.name) + (m.strength ? '<span>' + esc(m.strength) + '</span>' : '') + '</td>' +
        DOSES.map((k) => '<td class="dose">' + esc(m[k]) + '</td>').join('') +
        '<td>' + extra + '</td>' +
        '<td class="actions">' +
          '<button class="small" data-edit="' + esc(m.id) + '">' + esc(t('edit')) + '</button> ' +
          '<button class="small" data-move="-1" data-i="' + i + '" aria-label="' + esc(t('up')) + '"' + (i === 0 ? ' disabled' : '') + '>▲</button> ' +
          '<button class="small" data-move="1" data-i="' + i + '" aria-label="' + esc(t('down')) + '"' + (i === n - 1 ? ' disabled' : '') + '>▼</button>' +
        '</td></tr>';
    }).join('');
    $('empty').hidden = n > 0;
    $('foot').textContent = state.updatedAt ? t('lastUpdated', { date: fmtDate(state.updatedAt) }) : '';

    $('log').innerHTML = state.history.map((h) => {
      const typeKey = 'ev' + h.type.charAt(0).toUpperCase() + h.type.slice(1);
      const detail = eventDetail(h);
      return '<li><time>' + esc(fmtDate(h.at, true)) + '</time><div><strong>' + esc(h.label) + '</strong> ' +
        esc(t(typeKey)) + (detail ? '<small>' + esc(detail) + '</small>' : '') + '</div></li>';
    }).join('');
    $('logEmpty').hidden = state.history.length > 0;

    $('stoppedTitle').hidden = state.stopped.length === 0;
    $('stopped').innerHTML = state.stopped.map((m) => (
      '<div class="stopped"><div><strong>' + esc(label(m)) + '</strong><br><span class="hint">' +
      esc(t('stoppedOn', { date: fmtDate(m.stoppedAt) })) + '</span></div>' +
      '<button class="small" data-restart="' + esc(m.id) + '">' + esc(t('restart')) + '</button></div>'
    )).join('');

    renderBackup();
  }

  function show(history) {
    $('viewList').hidden = history;
    $('viewHistory').hidden = !history;
    $('tabList').setAttribute('aria-pressed', String(!history));
    $('tabHistory').setAttribute('aria-pressed', String(history));
    window.scrollTo(0, 0);
  }

  // ---------- Afdrukken op 1 A4 ----------
  function fitPrint() {
    show(false);
    const root = document.documentElement;
    const main = document.querySelector('main');
    root.classList.add('printing');
    const maxPx = 265 * 96 / 25.4; // A4 (297 mm) min marges, met wat speling
    for (let pt = 14; pt >= 6; pt -= 0.5) {
      root.style.setProperty('--print-font', pt + 'pt');
      if (main.scrollHeight <= maxPx) break;
    }
  }
  window.addEventListener('beforeprint', fitPrint);
  window.addEventListener('afterprint', () => document.documentElement.classList.remove('printing'));

  // ---------- Medicijn toevoegen / wijzigen / stoppen ----------
  function openDialog(m) {
    editId = m ? m.id : null;
    $('dlgTitle').textContent = t(m ? 'editTitle' : 'addTitle');
    $('stopBtn').hidden = !m;
    FIELDS.forEach((f) => { $('f_' + f).value = m ? (m[f] || '') : ''; });
    const days = (m && m.days) || [];
    $('f_days').querySelectorAll('input').forEach((c) => { c.checked = days.includes(+c.value); });
    $('dlg').showModal();
    $('f_name').focus();
  }

  $('form').addEventListener('submit', () => {
    const v = {};
    FIELDS.forEach((f) => { v[f] = $('f_' + f).value.trim(); });
    if (!v.name) return;
    v.days = [...$('f_days').querySelectorAll('input:checked')].map((c) => +c.value);
    if (editId) {
      const m = state.meds.find((x) => x.id === editId);
      if (!m) return;
      const changes = FIELDS.filter((f) => (m[f] || '') !== v[f])
        .map((f) => ({ field: f, from: m[f] || '', to: v[f] }));
      const oldDays = m.days || [];
      if (oldDays.join() !== v.days.join()) changes.push({ field: 'days', from: oldDays, to: v.days });
      if (!changes.length) return;
      const before = { name: m.name, strength: m.strength };
      Object.assign(m, v);
      logEvent('changed', before, { changes });
    } else {
      v.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      state.meds.push(v);
      const doses = {};
      DOSES.forEach((k) => { if (v[k]) doses[k] = v[k]; });
      logEvent('added', v, { doses, days: v.days });
    }
    save(); render();
  });
  $('cancelBtn').addEventListener('click', () => $('dlg').close());
  $('stopBtn').addEventListener('click', () => {
    const i = state.meds.findIndex((x) => x.id === editId);
    if (i < 0) return;
    const m = state.meds[i];
    if (!confirm(t('confirmStop', { name: label(m) }))) return;
    state.meds.splice(i, 1);
    m.stoppedAt = new Date().toISOString();
    state.stopped.unshift(m);
    logEvent('stopped', m);
    save(); render(); $('dlg').close();
  });

  $('rows').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.edit) {
      openDialog(state.meds.find((x) => x.id === b.dataset.edit));
    } else if (b.dataset.move) {
      const i = +b.dataset.i, j = i + (+b.dataset.move), a = state.meds;
      if (j < 0 || j >= a.length) return;
      [a[i], a[j]] = [a[j], a[i]];
      save(); render();
    }
  });
  $('stopped').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-restart]');
    if (!b) return;
    const i = state.stopped.findIndex((x) => x.id === b.dataset.restart);
    if (i < 0) return;
    const m = state.stopped.splice(i, 1)[0];
    delete m.stoppedAt;
    state.meds.push(m);
    logEvent('restarted', m);
    save(); render();
  });

  document.querySelectorAll('[data-p]').forEach((el) => {
    el.addEventListener('input', () => {
      state.person[el.dataset.p] = el.value;
      save();
    });
  });

  $('addBtn').addEventListener('click', () => openDialog(null));
  $('tabList').addEventListener('click', () => show(false));
  $('tabHistory').addEventListener('click', () => show(true));
  $('printBtn').addEventListener('click', () => window.print());
  $('langBtn').addEventListener('click', () => {
    lang = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length];
    dbSet('lang', lang).catch(() => {});
    applyLang();
  });

  // ---------- Reservekopie: handmatig ----------
  $('exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = BACKUP_FILE.replace('.json', '-' + new Date().toISOString().slice(0, 10) + '.json');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', function () {
    const file = this.files[0];
    this.value = '';
    if (!file) return;
    const r = new FileReader();
    r.onload = () => {
      let d = null;
      try { d = JSON.parse(r.result); } catch (e) {}
      if (!valid(d)) { alert(t('notBackup')); return; }
      if (!confirm(t('confirmRestore'))) return;
      state = normalize(d);
      save(); render(); show(false);
    };
    r.readAsText(file);
  });

  // ---------- Reservekopie: automatisch naar een map (alleen Edge/Chrome) ----------
  const canAutoBackup = 'showDirectoryPicker' in window;
  let dirHandle = null;
  let backupStatus = 'off'; // off | on | paused | failed
  let lastBackup = null;
  let backupTimer = null;

  async function hasPermission() {
    try { return (await dirHandle.queryPermission({ mode: 'readwrite' })) === 'granted'; }
    catch (e) { return false; }
  }
  async function writeBackup() {
    if (!dirHandle) return;
    if (!(await hasPermission())) {
      backupStatus = 'paused';
    } else {
      try {
        const file = await dirHandle.getFileHandle(BACKUP_FILE, { create: true });
        const w = await file.createWritable();
        await w.write(JSON.stringify(state, null, 2));
        await w.close();
        backupStatus = 'on';
        lastBackup = new Date();
      } catch (e) {
        backupStatus = 'failed';
      }
    }
    renderBackup();
  }
  function scheduleBackup() {
    if (!dirHandle) return;
    clearTimeout(backupTimer);
    backupTimer = setTimeout(writeBackup, 1500);
  }
  function renderBackup() {
    $('autoBackup').hidden = !canAutoBackup;
    const folder = dirHandle ? dirHandle.name : '';
    let text;
    if (backupStatus === 'on' && lastBackup) {
      const time = lastBackup.toLocaleTimeString(t('locale'), { hour: '2-digit', minute: '2-digit' });
      text = t('autoOnLast', { time, folder });
    } else {
      text = t({ off: 'autoOff', on: 'autoOn', paused: 'autoPaused', failed: 'autoFailed' }[backupStatus], { folder });
    }
    $('autoStatus').textContent = text;
    $('chooseBtn').textContent = t(backupStatus === 'off' ? 'backupChoose' : 'backupChange');
    $('resumeBtn').hidden = backupStatus !== 'paused';
    $('offBtn').hidden = backupStatus === 'off';
    $('backupBanner').hidden = backupStatus !== 'paused';
  }
  async function chooseFolder() {
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'medicijnlijst', mode: 'readwrite', startIn: 'documents' });
    } catch (e) { return; } // geannuleerd
    dirHandle = handle;
    dbSet('backupDir', handle).catch(() => {});
    await writeBackup();
  }
  async function resumeBackup() {
    if (!dirHandle) return;
    try { await dirHandle.requestPermission({ mode: 'readwrite' }); } catch (e) {}
    await writeBackup();
  }
  $('chooseBtn').addEventListener('click', chooseFolder);
  $('resumeBtn').addEventListener('click', resumeBackup);
  $('resumeBannerBtn').addEventListener('click', resumeBackup);
  $('offBtn').addEventListener('click', () => {
    dirHandle = null; backupStatus = 'off'; lastBackup = null;
    dbSet('backupDir', null).catch(() => {});
    renderBackup();
  });

  // ---------- Starten ----------
  async function init() {
    try {
      db = await openDb();
      const [saved, savedLang, savedDir] = await Promise.all([dbGet('state'), dbGet('lang'), dbGet('backupDir')]);
      if (valid(saved)) state = normalize(saved);
      if (LANGS.includes(savedLang)) lang = savedLang;
      if (canAutoBackup && savedDir) {
        dirHandle = savedDir;
        backupStatus = (await hasPermission()) ? 'on' : 'paused';
      }
    } catch (e) {
      statusKey = 'saveFailed';
    }
    applyLang();

    // Vraag de browser de gegevens niet automatisch op te ruimen.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  init();
})();
