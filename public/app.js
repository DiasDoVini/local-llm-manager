const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtSize = (b) => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(0) + ' MB';

let state = { sources: [], models: [], links: [], presets: [], inbox: [], settings: {}, caps: {}, categories: [] };
let tab = 'models';
let filter = { q: '', source: '', format: '', sort: 'name', dir: 1 };

async function api(path, method = 'GET', body) {
  const r = await fetch('/api/' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.code && I18N.en['err.' + j.code] ? t('err.' + j.code, j.params) : j.error || t('error') + ' ' + r.status);
  return j;
}
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg; t.className = err ? 'err' : ''; t.style.display = 'block';
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.style.display = 'none'), err ? 8000 : 3000);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

async function load() {
  state = await api('state');
  const real = new Set(state.models.map((m) => m.fileIds[0]));
  const bytes = {}; state.models.forEach((m) => { bytes[m.fileIds[0]] = m.size; });
  const physical = Object.values(bytes).reduce((a, b) => a + b, 0);
  const logical = state.models.reduce((a, m) => a + m.size, 0);
  $('#stats').innerHTML = `<span><b>${state.models.length}</b> ${t('stats.models')}</span><span><b>${fmtSize(physical)}</b> ${t('stats.disk')}</span>` +
    `<span><b>${fmtSize(Math.max(0, logical - physical))}</b> ${t('stats.saved')}</span><span><b>${state.links.length}</b> ${t('stats.links')}</span>`;
  const n = state.inbox.filter((i) => i.status === 'new').length;
  $('#badge').textContent = n ? `(${n})` : '';
  render();
}

function render() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  ({ inbox: viewInbox, models: viewModels, sources: viewSources, links: viewLinks, dups: viewDups })[tab]();
}

// ---------- Modelos ----------
function viewModels() {
  const src = Object.fromEntries(state.sources.map((s) => [s.id, s.label]));
  const formats = [...new Set(state.models.map((m) => m.format))];
  let list = state.models.filter((m) =>
    (!filter.source || m.sourceId === filter.source) && (!filter.format || m.format === filter.format) &&
    (!filter.q || (m.name + ' ' + m.dir + ' ' + (m.tags || []).join(' ') + (m.notes || '')).toLowerCase().includes(filter.q.toLowerCase())));
  const key = filter.sort;
  list.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * filter.dir);
  const th = (k, t, cls = '') => `<th class="${cls}" data-sort="${k}">${t}${filter.sort === k ? (filter.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  $('#view').innerHTML = `
    <div class="bar">
      <input id="q" class="grow" placeholder="${t('models.search')}" value="${esc(filter.q)}">
      <select id="fs"><option value="">${t('models.allSources')}</option>${state.sources.map((s) => `<option value="${s.id}" ${filter.source === s.id ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
      <select id="ff"><option value="">${t('models.allFormats')}</option>${formats.map((f) => `<option ${filter.format === f ? 'selected' : ''}>${f}</option>`).join('')}</select>
    </div>
    ${list.length ? `<table><thead><tr>${th('name', t('col.model'))}${th('quant', t('col.quant'))}${th('params', t('col.params'))}${th('size', t('col.size'), 'num')}<th>${t('col.location')}</th><th></th></tr></thead><tbody>
    ${list.map((m) => `<tr>
      <td><b>${esc(m.name)}</b> ${m.files.length > 1 ? `<span class="tag">${t('tag.parts', { n: m.files.length })}</span>` : ''}
        ${m.isLink ? '<span class="tag link">link</span>' : ''}${m.isDir ? `<span class="tag">${t('tag.folder')}</span>` : ''}${m.managed ? `<span class="tag warn">${t('tag.managed')}</span>` : ''}${m.tier ? `<span class="tag">${m.tier === 'hot' ? '🔥 hot' : '❄ cold'}</span>` : ''}${m.hardlinked && !m.isLink ? '<span class="tag link">hardlink</span>' : ''}${m.broken ? `<span class="tag bad">${t('tag.broken')}</span>` : ''}
        ${(m.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
        <div class="path">${esc(m.dir)}</div>${m.notes ? `<div class="hint">${esc(m.notes)}</div>` : ''}</td>
      <td>${esc(m.quant || '—')}${m.arch ? ` <span class="tag">${esc(m.arch)}</span>` : ''}</td><td>${esc(m.params || '—')}</td><td class="num">${fmtSize(m.size)}</td>
      <td>${esc(src[m.sourceId] || '')}</td>
      <td class="num">${state.settings.unifiedRoot && !m.managed && !m.isLink ? `<button data-move="${m.id}">${t('btn.move')}</button> ` : ''}<button data-link="${m.id}" ${m.broken || m.managed ? 'disabled' : ''}>${t('btn.link')}</button> <button data-edit="${m.id}">${t('btn.notes')}</button></td></tr>`).join('')}
    </tbody></table>` : `<div class="empty">${state.sources.length ? t('models.empty') : t('models.start')}</div>`}`;
  $('#q').oninput = (e) => { filter.q = e.target.value; const p = e.target.selectionStart; viewModels(); $('#q').focus(); $('#q').setSelectionRange(p, p); };
  $('#fs').onchange = (e) => { filter.source = e.target.value; viewModels(); };
  $('#ff').onchange = (e) => { filter.format = e.target.value; viewModels(); };
  document.querySelectorAll('th[data-sort]').forEach((h) => (h.onclick = () => {
    filter.dir = filter.sort === h.dataset.sort ? -filter.dir : 1; filter.sort = h.dataset.sort; viewModels();
  }));
  document.querySelectorAll('[data-link]').forEach((b) => (b.onclick = () => linkDialog(b.dataset.link)));
  document.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => moveDialog(b.dataset.move)));
  document.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => editDialog(b.dataset.edit)));
}

// ---------- Novos ----------
function viewInbox() {
  const items = state.inbox;
  $('#view').innerHTML = items.length ? `<div class="bar"><span class="grow hint">${t('inbox.hint')}</span><button id="clr">${t('inbox.clear')}</button></div>
    ${items.map((i) => `<div class="card"><div style="display:flex;gap:12px;align-items:center"><div class="grow">
      <b>${esc(i.name)}</b> ${i.status === 'new' ? `<span class="tag ok">${t('inbox.new')}</span>` : ''}
      ${i.info?.arch ? `<span class="tag">${esc(i.info.arch)}</span>` : ''}${i.info?.quant ? `<span class="tag">${esc(i.info.quant)}</span>` : ''}${i.info?.params ? `<span class="tag">${esc(i.info.params)}</span>` : ''}
      ${i.info?.kind === 'invalid' ? `<span class="tag bad">${t('inbox.badHeader')}</span>` : ''}
      ${i.duplicateOf ? `<span class="tag warn">${esc(t('inbox.dupOf', { path: i.duplicateOf.path }))}</span>` : ''}
      <div class="path">${esc(i.path)}</div></div>
      <span class="hint">${fmtSize(i.size)} · ${new Date(i.detectedAt).toLocaleString()}</span>
      ${i.moveError ? `<span class="tag bad" title="${esc(i.moveErrorCode && I18N.en['err.' + i.moveErrorCode] ? t('err.' + i.moveErrorCode, i.moveErrorParams) : i.moveError)}">${t('inbox.moveFailed')}</span>` : ''}${i.status === 'moved' ? `<span class="tag ok">${t('tag.moved')}</span>` : state.settings.unifiedRoot && state.models.some((m) => m.id === i.modelId) ? `<button data-move="${i.modelId}">${t('btn.move')}</button>` : ''} ${i.status === 'new' ? `<button data-seen="${i.id}">${t('btn.ok')}</button>` : ''}</div></div>`).join('')}` : `<div class="empty">${t('inbox.empty')}</div>`;
  const c = $('#clr'); if (c) c.onclick = guard(async () => { await api('inbox/clear', 'POST'); await load(); });
  document.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => moveDialog(b.dataset.move)));
  document.querySelectorAll('[data-seen]').forEach((b) => (b.onclick = guard(async () => { await api('inbox/' + b.dataset.seen, 'POST'); await load(); })));
}

// ---------- Locais ----------
function viewSources() {
  const known = new Set(state.sources.map((s) => s.path.toLowerCase()));
  const sug = state.presets.filter((p) => !known.has(p.path.toLowerCase()));
  $('#view').innerHTML = `
    <div class="card"><b>${t('src.unified')}</b>
      <div class="hint">${t('src.unifiedHint')}</div>
      <div style="display:flex;gap:8px;margin-top:8px"><input id="ur" class="grow" placeholder="${t('src.unifiedPlaceholder')}" value="${esc(state.settings.unifiedRoot || '')}"><button id="urok" class="primary">${state.settings.unifiedRoot ? t('btn.change') : t('btn.set')}</button></div>
      <label style="display:flex;gap:6px;align-items:center;margin-top:10px"><input type="checkbox" id="am" style="width:auto" ${state.settings.autoMove ? 'checked' : ''}> ${t('src.autoMove')}</label>
      <label>${t('src.linkMode')}</label><select id="lm"><option value="auto">${t('src.linkAuto')}</option><option value="symlink">${t('src.linkSymlink')}</option><option value="junction">${t('src.linkJunction')}</option><option value="hardlink">${t('src.linkHardlink')}</option></select>
      <div class="hint">${state.caps.symlink ? t('src.symOk') : t('src.symNo')}</div></div>
    <div class="bar"><button class="primary" id="add">${t('src.addFolder')}</button></div>
    <p class="hint">${t('src.explain')}</p>
    ${sug.length ? `<div class="card"><b>${t('src.detected')}</b>${sug.map((p) => `<div style="margin-top:8px"><button data-preset="${esc(p.path)}" data-label="${esc(p.label)}">+ ${esc(p.label)}</button> <span class="path">${esc(p.path)}</span></div>`).join('')}</div>` : ''}
    ${state.sources.map((s) => `<div class="card"><div style="display:flex;gap:12px;align-items:center"><div class="grow"><b>${esc(s.label)}</b> ${s.kind === 'dirs' ? `<span class="tag">${t('src.eachSubfolder')}</span>` : s.kind === 'managed' ? `<span class="tag warn">${t('tag.managed')}</span>` : ''}<div class="path">${esc(s.path)}</div></div>
      <label style="margin:0;display:flex;gap:6px;align-items:center"><input type="checkbox" data-watch="${s.id}" ${s.watch !== false ? 'checked' : ''} style="width:auto"> ${t('src.watch')}</label><span class="hint">${t('src.modelsCount', { n: state.models.filter((m) => m.sourceId === s.id).length })}</span><button class="danger" data-rm="${s.id}">${t('btn.remove')}</button></div></div>`).join('')}`;
  $('#lm').value = state.settings.linkMode;
  $('#urok').onclick = guard(async () => { await api('settings', 'POST', { unifiedRoot: $('#ur').value.trim() }); toast(t('src.configured')); await doScan(); });
  $('#am').onchange = guard(async (e) => { await api('settings', 'POST', { autoMove: e.target.checked }); await load(); });
  $('#lm').onchange = guard(async (e) => { await api('settings', 'POST', { linkMode: e.target.value }); await load(); });
  $('#add').onclick = guard(async () => { const p = await pickFolder(t('src.pickFolder')); if (p) addSourceDialog(p); });
  document.querySelectorAll('[data-preset]').forEach((b) => (b.onclick = guard(() => addSource(b.dataset.preset, b.dataset.label, b.dataset.label === 'Ollama' ? 'managed' : 'files'))));
  document.querySelectorAll('[data-watch]').forEach((c) => (c.onchange = guard(async () => { await api('sources/' + c.dataset.watch, 'PATCH', { watch: c.checked }); await load(); })));
  document.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = guard(async () => { await api('sources/' + b.dataset.rm, 'DELETE'); await load(); })));
}
async function addSource(path, label, kind) {
  await api('sources', 'POST', { path, label, kind });
  await doScan();
}
function addSourceDialog(path) {
  openDlg(`<h2>${t('add.title')}</h2><div class="path">${esc(path)}</div>
    <label>${t('add.name')}</label><input id="sl" value="${esc(path.split(/[\\\\/]/).filter(Boolean).pop() || path)}">
    <label>${t('add.how')}</label><select id="sk">
      <option value="files">${t('add.files')}</option>
      <option value="dirs">${t('add.dirs')}</option>
      <option value="managed">${t('add.managed')}</option></select>
    <div class="row"><button id="c">${t('btn.cancel')}</button><button id="ok" class="primary">${t('btn.add')}</button></div>`);
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => { await addSource(path, $('#sl').value.trim(), $('#sk').value); dlg.close(); });
}

// ---------- Links ----------
function viewLinks() {
  $('#view').innerHTML = state.links.length ? `<table><thead><tr><th>${t('col.model')}</th><th>${t('col.type')}</th><th>${t('links.dest')}</th><th>${t('col.state')}</th><th></th></tr></thead><tbody>
    ${state.links.map((l) => `<tr><td><b>${esc(l.modelName)}</b></td><td>${l.type}${l.origin === 'move' ? ` <span class="tag link">${t('tag.moved')}</span>` : ''}</td>
      <td class="path">${l.items.map((i) => `${esc(i.linkPath)}<br>→ ${esc(i.realPath)}`).join('<br>')}</td>
      <td><span class="tag ${l.status === 'ok' ? 'ok' : 'bad'}">${l.status === 'ok' ? 'ok' : l.status === 'missing' ? t('links.missing') : t('links.partial')}</span></td>
      <td class="num">${l.origin === 'move' ? `<button data-undo="${l.id}">${t('links.undo')}</button>` : `<button class="danger" data-unlink="${l.id}">${t('links.remove')}</button>`}</td></tr>`).join('')}</tbody></table>`
    : `<div class="empty">${t('links.empty')}</div>`;
  document.querySelectorAll('[data-undo]').forEach((b) => (b.onclick = guard(async () => {
    if (!confirm(t('links.confirmUndo'))) return;
    b.disabled = true; await api('moves/' + b.dataset.undo + '/undo', 'POST'); toast(t('links.restored')); await load();
  })));
  document.querySelectorAll('[data-unlink]').forEach((b) => (b.onclick = guard(async () => {
    if (!confirm(t('links.confirmRemove'))) return;
    await api('links/' + b.dataset.unlink, 'DELETE'); toast(t('links.removed')); await doScan();
  })));
}

// ---------- Duplicados ----------
async function viewDups() {
  $('#view').innerHTML = `<div class="empty">${t('dups.analyzing')}</div>`;
  const groups = await api('duplicates');
  const byId = Object.fromEntries(state.models.map((m) => [m.id, m]));
  $('#view').innerHTML = groups.length ? `<p class="hint">${t('dups.hint')}</p>` +
    groups.map((g) => `<div class="card"><b>${t('dups.perCopy', { size: fmtSize(g.size) })}</b> — ${t('dups.save', { size: fmtSize(g.size * (g.models.length - 1)) })}
      ${g.models.map((i) => `<div class="path">${esc(byId[i]?.files[0])}</div>`).join('')}</div>`).join('')
    : `<div class="empty">${t('dups.none')}</div>`;
}

// ---------- Diálogos ----------
const dlg = $('#dlg');
function openDlg(html) { dlg.innerHTML = html; dlg.showModal(); }

async function pickFolder(title) {
  if (window.desktop?.pickFolder) return window.desktop.pickFolder(title);
  return new Promise((resolve) => {
    let cur = '';
    const draw = async () => {
      const d = await api('fs?path=' + encodeURIComponent(cur));
      cur = d.path;
      openDlg(`<h2>${esc(title)}</h2><input id="fp" value="${esc(d.path)}" placeholder="${t('picker.paste')}">
        <div class="dirs">${d.parent !== null ? '<div data-p="' + esc(d.parent) + '">⬆ ..</div>' : ''}${d.dirs.map((x) => `<div data-p="${esc(x.path)}">📁 ${esc(x.name)}</div>`).join('')}</div>
        <div class="row"><button id="c">${t('btn.cancel')}</button><button id="o" class="primary" ${d.path ? '' : 'disabled'}>${t('picker.select')}</button></div>`);
      dlg.querySelectorAll('[data-p]').forEach((e) => (e.onclick = () => { cur = e.dataset.p; draw().catch((x) => toast(x.message, true)); }));
      $('#fp').onkeydown = (e) => { if (e.key === 'Enter') { cur = e.target.value; draw().catch((x) => toast(x.message, true)); } };
      $('#c').onclick = () => { dlg.close(); resolve(null); };
      $('#o').onclick = () => { dlg.close(); resolve(cur); };
    };
    dlg.onclose = () => resolve(null);
    draw().catch((x) => { toast(x.message, true); resolve(null); });
  });
}

function linkDialog(mid) {
  const m = state.models.find((x) => x.id === mid);
  const win = state.platform === 'win32';
  openDlg(`<h2>${esc(t('link.title', { name: m.name }))}</h2>
    <label>${t('link.destFolder')}</label>
    <select id="dsel"><option value="">${t('link.choose')}</option>${state.sources.filter((s) => s.id !== m.sourceId).map((s) => `<option value="${esc(s.path)}">${esc(s.label)} — ${esc(s.path)}</option>`).join('')}</select>
    <div class="row" style="justify-content:flex-start;margin-top:6px"><button id="other">${t('link.other')}</button></div>
    <input id="dest" placeholder="${t('link.destPlaceholder')}" style="margin-top:6px">
    <label>${t('link.sub')}</label><input id="sub" placeholder="${t('link.subPlaceholder')}">
    <label>${t('link.type')}</label>
    <select id="type"><option value="symlink" ${win ? '' : 'selected'}>${t('link.symlink')}</option>
      <option value="hardlink" ${win ? 'selected' : ''}>${t('link.hardlink')}</option></select>
    ${win ? `<div class="hint">${t('link.winHint')}</div>` : ''}
    <div class="row"><button id="c">${t('btn.cancel')}</button><button id="ok" class="primary">${t('link.create')}</button></div>`);
  $('#dsel').onchange = (e) => { $('#dest').value = e.target.value; };
  $('#other').onclick = guard(async () => { const p = await pickFolder(t('link.pickDest')); linkDialog(mid); if (p) $('#dest').value = p; });
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => {
    await api('links', 'POST', { modelId: mid, destDir: $('#dest').value.trim(), type: $('#type').value, subfolder: $('#sub').value.trim() });
    dlg.close(); toast(t('link.created')); await doScan();
  });
}

async function moveDialog(mid, category, linkMode) {
  const m = state.models.find((x) => x.id === mid);
  let p, error = '';
  try { p = await api('moves/plan', 'POST', { modelId: mid, category, linkMode }); } catch (e) { error = e.message; }
  const cat = category || p?.category || (m.format === 'gguf' ? 'llm/gguf' : 'llm/safetensors');
  openDlg(`<h2>${t('move.title')}</h2><b>${esc(m.name)}</b> <span class="hint">${fmtSize(m.size)}</span>
    <label>${t('move.category')}</label><select id="mc">${state.categories.map((c) => `<option ${c === cat ? 'selected' : ''}>${c}</option>`).join('')}</select>
    <label>${t('move.linkType')}</label><select id="ml">${['auto', 'hardlink', 'symlink', 'junction'].map((x) => `<option value="${x}" ${(linkMode || state.settings.linkMode) === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
    ${error ? `<div class="card" style="margin-top:12px;border-color:var(--bad)">${esc(error)}</div>` : `<div class="card" style="margin-top:12px">
      <div><b>${t('move.link', { mode: p.mode })}</b> · ${p.copy ? t('move.copy') : t('move.same')}</div>
      ${p.items.map((i) => `<div class="path" style="margin-top:6px">${esc(i.orig)}<br>→ ${esc(i.dest)}${i.note ? ` <i>(${esc(i.noteCode ? t(i.noteCode) : i.note)})</i>` : ''}</div>`).join('')}</div>`}
    <div class="row"><button id="c">${t('btn.cancel')}</button><button id="ok" class="primary" ${error ? 'disabled' : ''}>${t('move.go')}</button></div>`);
  $('#mc').onchange = () => moveDialog(mid, $('#mc').value, $('#ml').value);
  $('#ml').onchange = () => moveDialog(mid, $('#mc').value, $('#ml').value);
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => {
    $('#ok').disabled = true; $('#ok').textContent = t('move.doing');
    try { await api('moves', 'POST', { modelId: mid, category: $('#mc').value, linkMode: $('#ml').value }); dlg.close(); toast(t('move.done')); await doScan(); }
    catch (e) { $('#ok').disabled = false; $('#ok').textContent = t('move.go'); throw e; }
  });
}

function editDialog(mid) {
  const m = state.models.find((x) => x.id === mid);
  openDlg(`<h2>${esc(m.name)}</h2><label>${t('edit.tags')}</label><input id="tags" value="${esc((m.tags || []).join(', '))}">
    <label>${t('edit.usage')}</label><select id="tier"><option value="">—</option><option value="hot" ${m.tier === 'hot' ? 'selected' : ''}>${t('edit.hot')}</option><option value="cold" ${m.tier === 'cold' ? 'selected' : ''}>${t('edit.cold')}</option></select><label>${t('edit.notes')}</label><input id="notes" value="${esc(m.notes || '')}" placeholder="${esc(t('edit.notesPlaceholder'))}">
    <div class="row"><button id="c">${t('btn.cancel')}</button><button id="ok" class="primary">${t('btn.save')}</button></div>`);
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => {
    await api('models/' + mid, 'PATCH', { tier: $('#tier').value, notes: $('#notes').value, tags: $('#tags').value.split(',').map((t) => t.trim()).filter(Boolean) });
    dlg.close(); await load();
  });
}

// ---------- init ----------
async function doScan() {
  const b = $('#scan'); b.disabled = true; b.textContent = t('scanning');
  try { const r = await api('scan', 'POST'); toast(t('scan.done', { n: r.count })); await load(); }
  finally { b.disabled = false; b.textContent = t('scan'); }
}
$('#scan').onclick = guard(doScan);
$('#tabs').onclick = (e) => { const b = e.target.closest('button[data-tab]'); if (b) { tab = b.dataset.tab; guard(async () => render())(); } };
$('#lang').innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === lang ? 'selected' : ''}>${v}</option>`).join('');
$('#lang').onchange = guard(async (e) => { setLang(e.target.value); applyStaticI18n(); await load(); });
applyStaticI18n();
function listen() {
  const es = new EventSource('/api/events');
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'model-moved') { toast(t('ev.moved', { name: ev.item.name })); load(); return; }
    if (ev.type === 'move-failed') { toast(t('ev.moveFailed', { name: ev.item.name, err: ev.item.moveErrorCode && I18N.en['err.' + ev.item.moveErrorCode] ? t('err.' + ev.item.moveErrorCode, ev.item.moveErrorParams) : ev.item.moveError }), true); load(); return; }
    if (ev.type !== 'model-detected') return;
    const i = ev.item;
    toast(t('ev.newModel', { name: i.name, size: fmtSize(i.size) }) + (i.duplicateOf ? t('ev.dup') : ''));
    try {
      if ('Notification' in window && Notification.permission === 'granted')
        new Notification(t('ev.notifTitle'), { body: `${i.name} · ${fmtSize(i.size)}${i.duplicateOf ? t('ev.dupShort') : ''}` });
    } catch {}
    load();
  };
}
try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch {}
listen();
tab = 'models';
guard(load)();
