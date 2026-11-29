(() => {
  'use strict';

  const LANGS = ['nl', 'en'];
  const DOSES = ['morning', 'noon', 'evening', 'night'];
  const TEXT_FIELDS = ['name', 'strength', ...DOSES, 'usage', 'purpose', 'note'];
  const DATE_FIELDS = ['startDate', 'endDate'];
  const RHYTHMS = ['daily', 'weekdays', 'alternate', 'monthly', 'other'];
  const BACKUP_FILE = 'medicijnlijst-reservekopie.json';
  const $ = (id) => document.getElementById(id);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  let state = blank();
  let lang = detectLang();
  let statusKey = 'savedAuto';
  let editId = null;
  let printMode = 'summary'; // summary | detail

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
    $('f_rhythm').innerHTML = RHYTHMS.map((r) => (
      '<option value="' + r + '">' + esc(t('r' + cap(r))) + '</option>'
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
  function fmtDate(value, withTime) {
    const d = value instanceof Date ? value : new Date(value);
    if (isNaN(d)) return '';
    const loc = t('locale');
    const s = d.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric' });
    return withTime ? s + ', ' + d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' }) : s;
  }
  // Datum uit een datumveld ('2026-12-07') als lokale dag, zonder tijdzone-verschuiving.
  function parseDay(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }
  function fmtDay(s) {
    const d = parseDay(s);
    return d ? fmtDate(d) : '';
  }
  function label(m) { return m.name + (m.strength ? ' ' + m.strength : ''); }

  // Ritme. Dagen van de week: 0 = maandag ... 6 = zondag.
  function fmtDays(days) {
    return (Array.isArray(days) ? days : []).map((i) => t('dayNames')[i]).join(', ');
  }
  function rhythmOf(m) {
    const days = Array.isArray(m.days) ? m.days : [];
    return { rhythm: m.rhythm || (days.length ? 'weekdays' : 'daily'), days, rhythmText: m.rhythmText || '' };
  }
  function rhythmLabel(r) {
    switch (r.rhythm) {
      case 'weekdays': return t('onlyOn', { days: fmtDays(r.days) });
      case 'alternate': return t('rAlternate');
      case 'monthly': return t('rMonthly') + (r.rhythmText ? ': ' + r.rhythmText : '');
      case 'other': return r.rhythmText;
      default: return '';
    }
  }
  // Kuur: tekst plus of de einddatum al voorbij is.
  function courseOf(m) {
    const start = fmtDay(m.startDate), end = fmtDay(m.endDate);
    if (!start && !end) return null;
    const text = start && end ? t('courseBoth', { start, end })
      : end ? t('courseEnd', { end }) : t('courseStart', { start });
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return { text, ended: !!end && parseDay(m.endDate) < today };
  }

  // Bijvoorbeeld "Ochtend 1, avond 2".
  function doseSummary(m) {
    const s = DOSES.filter((k) => m[k]).map((k) => t(k).toLowerCase() + ' ' + m[k]).join(', ');
    return s ? cap(s) : '';
  }
  function logEvent(type, med, extra) {
    const ev = Object.assign({ at: new Date().toISOString(), type, medId: med.id, label: label(med) }, extra);
    if (!ev.reason) delete ev.reason;
    state.history.unshift(ev);
    state.updatedAt = ev.at;
  }
  function changeValue(field, v) {
    if (field === 'asNeeded') return t(v ? 'yes' : 'no');
    if (field === 'rhythm') return rhythmLabel(v || {}) || t('everyDay');
    if (field === 'days') return fmtDays(v) || t('everyDay');
    if (DATE_FIELDS.includes(field)) return fmtDay(v) || t('emptyValue');
    return v || t('emptyValue');
  }
  function eventDetail(h) {
    if (h.type === 'changed' && Array.isArray(h.changes)) {
      return h.changes.map((c) => (
        t(c.field) + ': ' + changeValue(c.field, c.from) + ' → ' + changeValue(c.field, c.to)
      )).join(' · ');
    }
    if (h.type === 'added' && h.snapshot) {
      const s = h.snapshot;
      const parts = s.asNeeded
        ? [t('asNeeded').toLowerCase() + (s.usage ? ': ' + s.usage : '')]
        : DOSES.filter((k) => s[k]).map((k) => t(k).toLowerCase() + ' ' + s[k])
            .concat(rhythmLabel(rhythmOf(s)) || []);
      const course = courseOf(s);
      if (course) parts.push(course.text);
      return parts.join(', ');
    }
    return '';
  }

  // ---------- Tekenen ----------
  function rowHtml(m, i, n) {
    const lines = [];
    const rhythm = m.asNeeded ? '' : rhythmLabel(rhythmOf(m));
    // Op het scherm staat het ritme bij de opmerkingen; op de afdruk in de samenvatting.
    if (rhythm) lines.push('<span class="onlyon screen-only">' + esc(rhythm) + '<br></span>');
    if (m.purpose) lines.push(esc(m.purpose));
    if (m.note) lines.push(esc(m.note));
    const course = courseOf(m);
    if (course) {
      lines.push('<span class="course' + (course.ended ? ' ended' : '') + '">' + esc(course.text) +
        (course.ended ? ' (' + esc(t('courseEnded')) + ')' : '') + '</span>');
    }
    const middle = m.asNeeded
      ? '<td class="usage">' + esc(m.usage) + '</td>'
      : DOSES.map((k) => '<td class="dose">' + esc(m[k]) + '</td>').join('') +
        // Alleen op de afdruk: de dagdelen samengevat in één kolom.
        '<td class="usage sum">' + esc(doseSummary(m)) +
        (rhythm ? '<span class="onlyon">' + esc(rhythm) + '</span>' : '') + '</td>';
    const id = esc(m.id);
    return '<tr>' +
      '<td class="name">' + esc(m.name) + (m.strength ? '<span>' + esc(m.strength) + '</span>' : '') + '</td>' +
      middle +
      '<td>' + lines.join('<br>').replace('<br></span><br>', '<br></span>') + '</td>' +
      '<td class="actions">' +
        '<button class="small" data-edit="' + id + '">' + esc(t('edit')) + '</button> ' +
        '<button class="small" data-move="-1" data-id="' + id + '" aria-label="' + esc(t('up')) + '"' + (i === 0 ? ' disabled' : '') + '>▲</button> ' +
        '<button class="small" data-move="1" data-id="' + id + '" aria-label="' + esc(t('down')) + '"' + (i === n - 1 ? ' disabled' : '') + '>▼</button>' +
      '</td></tr>';
  }

  function render() {
    document.querySelectorAll('[data-p]').forEach((el) => {
      if (document.activeElement !== el) el.value = state.person[el.dataset.p] || '';
    });

    const fixed = state.meds.filter((m) => !m.asNeeded);
    const needed = state.meds.filter((m) => m.asNeeded);
    $('rows').innerHTML = fixed.map((m, i) => rowHtml(m, i, fixed.length)).join('');
    $('rowsNeeded').innerHTML = needed.map((m, i) => rowHtml(m, i, needed.length)).join('');
    $('fixedTable').hidden = fixed.length === 0 && needed.length > 0;
    $('neededSection').hidden = needed.length === 0;
    $('empty').hidden = state.meds.length > 0;
    $('foot').textContent = state.updatedAt ? t('lastUpdated', { date: fmtDate(state.updatedAt) }) : '';

    $('log').innerHTML = state.history.map((h) => {
      const detail = eventDetail(h);
      return '<li><time>' + esc(fmtDate(h.at, true)) + '</time><div><strong>' + esc(h.label) + '</strong> ' +
        esc(t('ev' + cap(h.type))) +
        (detail ? '<small>' + esc(detail) + '</small>' : '') +
        (h.reason ? '<small class="reason">' + esc(t('reason') + ': ' + h.reason) + '</small>' : '') +
        '</div></li>';
    }).join('');
    $('logEmpty').hidden = state.history.length > 0;

    $('stoppedTitle').hidden = state.stopped.length === 0;
    $('stopped').innerHTML = state.stopped.map((m) => (
      '<div class="stopped"><div><strong>' + esc(label(m)) + '</strong><br><span class="hint">' +
      esc(t('stoppedOn', { date: fmtDate(m.stoppedAt) })) + '</span></div>' +
      '<button class="small" data-restart="' + esc(m.id) + '">' + esc(t('restart')) + '</button>' +
      '<button class="small quiet" data-delete="' + esc(m.id) + '">' + esc(t('delete')) + '</button></div>'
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
    root.classList.toggle('print-detail', printMode === 'detail');
    const maxPx = 265 * 96 / 25.4; // A4 (297 mm) min marges, met wat speling
    for (let pt = 14; pt >= 6; pt -= 0.5) {
      root.style.setProperty('--print-font', pt + 'pt');
      if (main.scrollHeight <= maxPx) break;
    }
  }
  window.addEventListener('beforeprint', fitPrint);
  window.addEventListener('afterprint', () => document.documentElement.classList.remove('printing'));

  // ---------- Formulier ----------
  function updateSections() {
    const asNeeded = $('f_asNeeded').checked;
    const r = $('f_rhythm').value;
    $('secFixed').hidden = asNeeded;
    $('secUsage').hidden = !asNeeded;
    $('secDays').hidden = r !== 'weekdays';
    $('secRhythmText').hidden = r !== 'monthly' && r !== 'other';
    $('rhythmTextLabel').textContent = t(r === 'monthly' ? 'fMonthly' : 'fOther');
    $('rhythmTextHint').textContent = t(r === 'monthly' ? 'hintMonthly' : 'hintOther');
  }
  $('f_asNeeded').addEventListener('change', updateSections);
  $('f_rhythm').addEventListener('change', updateSections);

  function openDialog(m) {
    editId = m ? m.id : null;
    $('dlgTitle').textContent = t(m ? 'editTitle' : 'addTitle');
    $('stopBtn').hidden = $('deleteBtn').hidden = $('secReason').hidden = !m;
    TEXT_FIELDS.concat(DATE_FIELDS).forEach((f) => { $('f_' + f).value = m ? (m[f] || '') : ''; });
    $('f_asNeeded').checked = !!(m && m.asNeeded);
    const r = rhythmOf(m || {});
    $('f_rhythm').value = r.rhythm;
    $('f_rhythmText').value = r.rhythmText;
    $('f_days').querySelectorAll('input').forEach((c) => { c.checked = r.days.includes(+c.value); });
    $('f_reason').value = '';
    updateSections();
    $('dlg').showModal();
    $('dlg').scrollTop = 0;
    $('f_name').focus();
  }

  // Leest het formulier en ruimt velden op die niet bij de gekozen soort horen.
  function readForm() {
    const v = {};
    TEXT_FIELDS.forEach((f) => { v[f] = $('f_' + f).value.trim(); });
    DATE_FIELDS.forEach((f) => { v[f] = $('f_' + f).value; });
    v.asNeeded = $('f_asNeeded').checked;
    let rhythm = $('f_rhythm').value;
    let days = [...$('f_days').querySelectorAll('input:checked')].map((c) => +c.value);
    let rhythmText = $('f_rhythmText').value.trim();
    if (v.asNeeded) {
      DOSES.forEach((k) => { v[k] = ''; });
      rhythm = 'daily';
    } else {
      v.usage = '';
    }
    if (rhythm === 'weekdays' && !days.length) rhythm = 'daily';
    if (rhythm === 'other' && !rhythmText) rhythm = 'daily';
    if (rhythm !== 'weekdays') days = [];
    if (rhythm !== 'monthly' && rhythm !== 'other') rhythmText = '';
    return Object.assign(v, { rhythm, days, rhythmText });
  }

  $('form').addEventListener('submit', () => {
    const v = readForm();
    if (!v.name) return;
    if (editId) {
      const m = state.meds.find((x) => x.id === editId);
      if (!m) return;
      const changes = [];
      TEXT_FIELDS.forEach((f) => {
        if ((m[f] || '') !== v[f]) changes.push({ field: f, from: m[f] || '', to: v[f] });
      });
      if (!!m.asNeeded !== v.asNeeded) changes.push({ field: 'asNeeded', from: !!m.asNeeded, to: v.asNeeded });
      const before = rhythmOf(m), after = rhythmOf(v);
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'rhythm', from: before, to: after });
      DATE_FIELDS.forEach((f) => {
        if ((m[f] || '') !== v[f]) changes.push({ field: f, from: m[f] || '', to: v[f] });
      });
      if (!changes.length) return;
      const old = { id: m.id, name: m.name, strength: m.strength };
      Object.assign(m, v);
      logEvent('changed', old, { changes, reason: $('f_reason').value.trim() });
    } else {
      v.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      state.meds.push(v);
      logEvent('added', v, { snapshot: Object.assign({}, v) });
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
    logEvent('stopped', m, { reason: $('f_reason').value.trim() });
    save(); render(); $('dlg').close();
  });

  // Echt verwijderen (bij een vergissing): medicijn én zijn regels in de geschiedenis.
  function deleteMed(id) {
    const m = state.meds.concat(state.stopped).find((x) => x.id === id);
    if (!m || !confirm(t('confirmDelete', { name: label(m) }))) return false;
    state.meds = state.meds.filter((x) => x.id !== id);
    state.stopped = state.stopped.filter((x) => x.id !== id);
    state.history = state.history.filter((h) => h.medId !== id);
    state.updatedAt = new Date().toISOString();
    save(); render();
    return true;
  }
  $('deleteBtn').addEventListener('click', () => { if (deleteMed(editId)) $('dlg').close(); });

  $('viewList').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.edit) {
      openDialog(state.meds.find((x) => x.id === b.dataset.edit));
    } else if (b.dataset.move) {
      // Schuift binnen de eigen groep (vast of zo nodig).
      const m = state.meds.find((x) => x.id === b.dataset.id);
      if (!m) return;
      const group = state.meds.filter((x) => !!x.asNeeded === !!m.asNeeded);
      const other = group[group.indexOf(m) + (+b.dataset.move)];
      if (!other) return;
      const i = state.meds.indexOf(m), j = state.meds.indexOf(other);
      [state.meds[i], state.meds[j]] = [state.meds[j], state.meds[i]];
      save(); render();
    }
  });
  $('stopped').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.delete) { deleteMed(b.dataset.delete); return; }
    if (!b.dataset.restart) return;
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
  $('printBtn').addEventListener('click', () => $('printDlg').showModal());
  $('printCancelBtn').addEventListener('click', () => $('printDlg').close());
  $('printDlg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-print]');
    if (!b) return;
    printMode = b.dataset.print;
    dbSet('printMode', printMode).catch(() => {}); // Ctrl+P gebruikt de laatst gekozen soort
    $('printDlg').close();
    setTimeout(() => window.print(), 50);
  });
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
      const [saved, savedLang, savedDir, savedPrint] = await Promise.all(
        [dbGet('state'), dbGet('lang'), dbGet('backupDir'), dbGet('printMode')]);
      if (savedPrint === 'detail') printMode = 'detail';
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
