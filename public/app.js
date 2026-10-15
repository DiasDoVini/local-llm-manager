const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtSize = (b) => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(0) + ' MB';

let state = { sources: [], models: [], links: [], presets: [], inbox: [], settings: {}, caps: {}, categories: [] };
let tab = 'models';
let filter = { q: '', source: '', format: '', sort: 'name', dir: 1 };

async function api(path, method = 'GET', body) {
  const r = await fetch('/api/' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Erro ' + r.status);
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
  $('#stats').innerHTML = `<span><b>${state.models.length}</b> modelos</span><span><b>${fmtSize(physical)}</b> em disco</span>` +
    `<span><b>${fmtSize(Math.max(0, logical - physical))}</b> economizados com links</span><span><b>${state.links.length}</b> links criados</span>`;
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
      <input id="q" class="grow" placeholder="Buscar por nome, pasta, tag…" value="${esc(filter.q)}">
      <select id="fs"><option value="">Todos os locais</option>${state.sources.map((s) => `<option value="${s.id}" ${filter.source === s.id ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
      <select id="ff"><option value="">Todos os formatos</option>${formats.map((f) => `<option ${filter.format === f ? 'selected' : ''}>${f}</option>`).join('')}</select>
    </div>
    ${list.length ? `<table><thead><tr>${th('name', 'Modelo')}${th('quant', 'Quant.')}${th('params', 'Params')}${th('size', 'Tamanho', 'num')}<th>Local</th><th></th></tr></thead><tbody>
    ${list.map((m) => `<tr>
      <td><b>${esc(m.name)}</b> ${m.files.length > 1 ? `<span class="tag">${m.files.length} partes</span>` : ''}
        ${m.isLink ? '<span class="tag link">link</span>' : ''}${m.isDir ? '<span class="tag">pasta</span>' : ''}${m.managed ? '<span class="tag warn">gerenciado</span>' : ''}${m.tier ? `<span class="tag">${m.tier === 'hot' ? '🔥 hot' : '❄ cold'}</span>` : ''}${m.hardlinked && !m.isLink ? '<span class="tag link">hardlink</span>' : ''}${m.broken ? '<span class="tag bad">quebrado</span>' : ''}
        ${(m.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
        <div class="path">${esc(m.dir)}</div>${m.notes ? `<div class="hint">${esc(m.notes)}</div>` : ''}</td>
      <td>${esc(m.quant || '—')}${m.arch ? ` <span class="tag">${esc(m.arch)}</span>` : ''}</td><td>${esc(m.params || '—')}</td><td class="num">${fmtSize(m.size)}</td>
      <td>${esc(src[m.sourceId] || '')}</td>
      <td class="num">${state.settings.unifiedRoot && !m.managed && !m.isLink ? `<button data-move="${m.id}">Mover…</button> ` : ''}<button data-link="${m.id}" ${m.broken || m.managed ? 'disabled' : ''}>Criar link…</button> <button data-edit="${m.id}">Notas</button></td></tr>`).join('')}
    </tbody></table>` : `<div class="empty">${state.sources.length ? 'Nenhum modelo encontrado. Clique em Escanear.' : 'Comece cadastrando pastas na aba Locais.'}</div>`}`;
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
  $('#view').innerHTML = items.length ? `<div class="bar"><span class="grow hint">Modelos detectados automaticamente em pastas vigiadas. Já estão no catálogo.</span><button id="clr">Limpar lista</button></div>
    ${items.map((i) => `<div class="card"><div style="display:flex;gap:12px;align-items:center"><div class="grow">
      <b>${esc(i.name)}</b> ${i.status === 'new' ? '<span class="tag ok">novo</span>' : ''}
      ${i.info?.arch ? `<span class="tag">${esc(i.info.arch)}</span>` : ''}${i.info?.quant ? `<span class="tag">${esc(i.info.quant)}</span>` : ''}${i.info?.params ? `<span class="tag">${esc(i.info.params)}</span>` : ''}
      ${i.info?.kind === 'invalid' ? '<span class="tag bad">cabeçalho inválido</span>' : ''}
      ${i.duplicateOf ? `<span class="tag warn">duplicata de ${esc(i.duplicateOf.path)}</span>` : ''}
      <div class="path">${esc(i.path)}</div></div>
      <span class="hint">${fmtSize(i.size)} · ${new Date(i.detectedAt).toLocaleString()}</span>
      ${i.moveError ? `<span class="tag bad" title="${esc(i.moveError)}">falha ao mover</span>` : ''}${i.status === 'moved' ? '<span class="tag ok">movido</span>' : state.settings.unifiedRoot && state.models.some((m) => m.id === i.modelId) ? `<button data-move="${i.modelId}">Mover…</button>` : ''} ${i.status === 'new' ? `<button data-seen="${i.id}">Ok</button>` : ''}</div></div>`).join('')}` : '<div class="empty">Nada novo. Quando um modelo terminar de baixar em uma pasta vigiada, ele aparece aqui.</div>';
  const c = $('#clr'); if (c) c.onclick = guard(async () => { await api('inbox/clear', 'POST'); await load(); });
  document.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => moveDialog(b.dataset.move)));
  document.querySelectorAll('[data-seen]').forEach((b) => (b.onclick = guard(async () => { await api('inbox/' + b.dataset.seen, 'POST'); await load(); })));
}

// ---------- Locais ----------
function viewSources() {
  const known = new Set(state.sources.map((s) => s.path.toLowerCase()));
  const sug = state.presets.filter((p) => !known.has(p.path.toLowerCase()));
  $('#view').innerHTML = `
    <div class="card"><b>Pasta unificada</b>
      <div class="hint">Para onde os modelos são movidos; no lugar de origem fica um link, então as ferramentas continuam enxergando o arquivo.</div>
      <div style="display:flex;gap:8px;margin-top:8px"><input id="ur" class="grow" placeholder="ex.: D:\\AI\\models" value="${esc(state.settings.unifiedRoot || '')}"><button id="urok" class="primary">${state.settings.unifiedRoot ? 'Alterar' : 'Configurar'}</button></div>
      <label style="display:flex;gap:6px;align-items:center;margin-top:10px"><input type="checkbox" id="am" style="width:auto" ${state.settings.autoMove ? 'checked' : ''}> Mover automaticamente novos downloads (sem perguntar)</label>
      <label>Tipo de link ao mover</label><select id="lm"><option value="auto">Automático (recomendado)</option><option value="symlink">Symlink de arquivo</option><option value="junction">Junction (pasta do modelo)</option><option value="hardlink">Hardlink (mesmo disco)</option></select>
      <div class="hint">${state.caps.symlink ? 'Symlink de arquivo disponível neste PC.' : 'Symlink de arquivo indisponível (Modo de Desenvolvedor desligado). No modo automático uso hardlink no mesmo disco e junction entre discos.'}</div></div>
    <div class="bar"><button class="primary" id="add">Adicionar pasta…</button></div>
    <p class="hint">Cada local é uma pasta que o app varre em busca de modelos (.gguf, .safetensors…). Também serve como destino de links — cadastre a pasta de modelos de cada ferramenta (LM Studio, Modly, etc.).</p>
    ${sug.length ? `<div class="card"><b>Detectados neste computador</b>${sug.map((p) => `<div style="margin-top:8px"><button data-preset="${esc(p.path)}" data-label="${esc(p.label)}">+ ${esc(p.label)}</button> <span class="path">${esc(p.path)}</span></div>`).join('')}</div>` : ''}
    ${state.sources.map((s) => `<div class="card"><div style="display:flex;gap:12px;align-items:center"><div class="grow"><b>${esc(s.label)}</b> ${s.kind === 'dirs' ? '<span class="tag">cada subpasta = 1 modelo</span>' : s.kind === 'managed' ? '<span class="tag warn">gerenciado</span>' : ''}<div class="path">${esc(s.path)}</div></div>
      <label style="margin:0;display:flex;gap:6px;align-items:center"><input type="checkbox" data-watch="${s.id}" ${s.watch !== false ? 'checked' : ''} style="width:auto"> Vigiar novos downloads</label><span class="hint">${state.models.filter((m) => m.sourceId === s.id).length} modelos</span><button class="danger" data-rm="${s.id}">Remover</button></div></div>`).join('')}`;
  $('#lm').value = state.settings.linkMode;
  $('#urok').onclick = guard(async () => { await api('settings', 'POST', { unifiedRoot: $('#ur').value.trim() }); toast('Pasta unificada configurada'); await doScan(); });
  $('#am').onchange = guard(async (e) => { await api('settings', 'POST', { autoMove: e.target.checked }); await load(); });
  $('#lm').onchange = guard(async (e) => { await api('settings', 'POST', { linkMode: e.target.value }); await load(); });
  $('#add').onclick = guard(async () => { const p = await pickFolder('Escolha a pasta'); if (p) addSourceDialog(p); });
  document.querySelectorAll('[data-preset]').forEach((b) => (b.onclick = guard(() => addSource(b.dataset.preset, b.dataset.label, b.dataset.label === 'Ollama' ? 'managed' : 'files'))));
  document.querySelectorAll('[data-watch]').forEach((c) => (c.onchange = guard(async () => { await api('sources/' + c.dataset.watch, 'PATCH', { watch: c.checked }); await load(); })));
  document.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = guard(async () => { await api('sources/' + b.dataset.rm, 'DELETE'); await load(); })));
}
async function addSource(path, label, kind) {
  await api('sources', 'POST', { path, label, kind });
  await doScan();
}
function addSourceDialog(path) {
  openDlg(`<h2>Adicionar local</h2><div class="path">${esc(path)}</div>
    <label>Nome</label><input id="sl" value="${esc(path.split(/[\\\\/]/).filter(Boolean).pop() || path)}">
    <label>Como catalogar</label><select id="sk">
      <option value="files">Arquivos de modelo (LM Studio, ComfyUI, Hugging Face…)</option>
      <option value="dirs">Cada subpasta é um modelo (Modly e similares)</option>
      <option value="managed">Store gerenciado — só catalogar, nunca mover (Ollama)</option></select>
    <div class="row"><button id="c">Cancelar</button><button id="ok" class="primary">Adicionar</button></div>`);
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => { await addSource(path, $('#sl').value.trim(), $('#sk').value); dlg.close(); });
}

// ---------- Links ----------
function viewLinks() {
  $('#view').innerHTML = state.links.length ? `<table><thead><tr><th>Modelo</th><th>Tipo</th><th>Destino</th><th>Estado</th><th></th></tr></thead><tbody>
    ${state.links.map((l) => `<tr><td><b>${esc(l.modelName)}</b></td><td>${l.type}${l.origin === 'move' ? ' <span class="tag link">movido</span>' : ''}</td>
      <td class="path">${l.items.map((i) => `${esc(i.linkPath)}<br>→ ${esc(i.realPath)}`).join('<br>')}</td>
      <td><span class="tag ${l.status === 'ok' ? 'ok' : 'bad'}">${l.status === 'ok' ? 'ok' : l.status === 'missing' ? 'ausente' : 'parcial'}</span></td>
      <td class="num">${l.origin === 'move' ? `<button data-undo="${l.id}">Desfazer (trazer de volta)</button>` : `<button class="danger" data-unlink="${l.id}">Remover link</button>`}</td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">Nenhum link criado ainda. Use “Criar link…” na aba Modelos.</div>';
  document.querySelectorAll('[data-undo]').forEach((b) => (b.onclick = guard(async () => {
    if (!confirm('Trazer o modelo de volta ao local original e remover o link?')) return;
    b.disabled = true; await api('moves/' + b.dataset.undo + '/undo', 'POST'); toast('Modelo restaurado'); await load();
  })));
  document.querySelectorAll('[data-unlink]').forEach((b) => (b.onclick = guard(async () => {
    if (!confirm('Remover o link? O arquivo original não é apagado.')) return;
    await api('links/' + b.dataset.unlink, 'DELETE'); toast('Link removido'); await doScan();
  })));
}

// ---------- Duplicados ----------
async function viewDups() {
  $('#view').innerHTML = '<div class="empty">Analisando…</div>';
  const groups = await api('duplicates');
  const byId = Object.fromEntries(state.models.map((m) => [m.id, m]));
  $('#view').innerHTML = groups.length ? `<p class="hint">Arquivos idênticos (mesmo tamanho e conteúdo amostrado) ocupando espaço em mais de um lugar. Apague uma cópia manualmente e crie um link no lugar.</p>` +
    groups.map((g) => `<div class="card"><b>${fmtSize(g.size)} por cópia</b> — você economizaria ${fmtSize(g.size * (g.models.length - 1))}
      ${g.models.map((i) => `<div class="path">${esc(byId[i]?.files[0])}</div>`).join('')}</div>`).join('')
    : '<div class="empty">Nenhuma duplicata encontrada 🎉</div>';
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
      openDlg(`<h2>${esc(title)}</h2><input id="fp" value="${esc(d.path)}" placeholder="Cole um caminho e tecle Enter">
        <div class="dirs">${d.parent !== null ? '<div data-p="' + esc(d.parent) + '">⬆ ..</div>' : ''}${d.dirs.map((x) => `<div data-p="${esc(x.path)}">📁 ${esc(x.name)}</div>`).join('')}</div>
        <div class="row"><button id="c">Cancelar</button><button id="o" class="primary" ${d.path ? '' : 'disabled'}>Selecionar esta pasta</button></div>`);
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
  openDlg(`<h2>Criar link para ${esc(m.name)}</h2>
    <label>Pasta de destino</label>
    <select id="dsel"><option value="">— escolher pasta —</option>${state.sources.filter((s) => s.id !== m.sourceId).map((s) => `<option value="${esc(s.path)}">${esc(s.label)} — ${esc(s.path)}</option>`).join('')}</select>
    <div class="row" style="justify-content:flex-start;margin-top:6px"><button id="other">Outra pasta…</button></div>
    <input id="dest" placeholder="Caminho de destino" style="margin-top:6px">
    <label>Subpasta no destino (opcional)</label><input id="sub" placeholder="ex.: publisher/modelo">
    <label>Tipo de link</label>
    <select id="type"><option value="symlink" ${win ? '' : 'selected'}>Symlink (atalho simbólico, funciona entre discos)</option>
      <option value="hardlink" ${win ? 'selected' : ''}>Hardlink (mesmo disco; sem permissão especial)</option></select>
    ${win ? '<div class="hint">No Windows, symlink exige Modo de Desenvolvedor ativo ou administrador. Se falhar, use hardlink (mesmo disco).</div>' : ''}
    <div class="row"><button id="c">Cancelar</button><button id="ok" class="primary">Criar link</button></div>`);
  $('#dsel').onchange = (e) => { $('#dest').value = e.target.value; };
  $('#other').onclick = guard(async () => { const p = await pickFolder('Pasta de destino'); linkDialog(mid); if (p) $('#dest').value = p; });
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => {
    await api('links', 'POST', { modelId: mid, destDir: $('#dest').value.trim(), type: $('#type').value, subfolder: $('#sub').value.trim() });
    dlg.close(); toast('Link criado'); await doScan();
  });
}

async function moveDialog(mid, category, linkMode) {
  const m = state.models.find((x) => x.id === mid);
  let p, error = '';
  try { p = await api('moves/plan', 'POST', { modelId: mid, category, linkMode }); } catch (e) { error = e.message; }
  const cat = category || p?.category || (m.format === 'gguf' ? 'llm/gguf' : 'llm/safetensors');
  openDlg(`<h2>Mover para a pasta unificada</h2><b>${esc(m.name)}</b> <span class="hint">${fmtSize(m.size)}</span>
    <label>Categoria</label><select id="mc">${state.categories.map((c) => `<option ${c === cat ? 'selected' : ''}>${c}</option>`).join('')}</select>
    <label>Tipo de link no lugar original</label><select id="ml">${['auto', 'hardlink', 'symlink', 'junction'].map((x) => `<option value="${x}" ${(linkMode || state.settings.linkMode) === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
    ${error ? `<div class="card" style="margin-top:12px;border-color:var(--bad)">${esc(error)}</div>` : `<div class="card" style="margin-top:12px">
      <div><b>Link: ${p.mode}</b> · ${p.copy ? 'copia entre discos, confere o tamanho e só então troca o original pelo link' : 'mesmo disco: move instantaneamente'}</div>
      ${p.items.map((i) => `<div class="path" style="margin-top:6px">${esc(i.orig)}<br>→ ${esc(i.dest)}${i.note ? ` <i>(${esc(i.note)})</i>` : ''}</div>`).join('')}</div>`}
    <div class="row"><button id="c">Cancelar</button><button id="ok" class="primary" ${error ? 'disabled' : ''}>Mover</button></div>`);
  $('#mc').onchange = () => moveDialog(mid, $('#mc').value, $('#ml').value);
  $('#ml').onchange = () => moveDialog(mid, $('#mc').value, $('#ml').value);
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => {
    $('#ok').disabled = true; $('#ok').textContent = 'Movendo…';
    try { await api('moves', 'POST', { modelId: mid, category: $('#mc').value, linkMode: $('#ml').value }); dlg.close(); toast('Movido; link criado no lugar'); await doScan(); }
    catch (e) { $('#ok').disabled = false; $('#ok').textContent = 'Mover'; throw e; }
  });
}

function editDialog(mid) {
  const m = state.models.find((x) => x.id === mid);
  openDlg(`<h2>${esc(m.name)}</h2><label>Tags (separadas por vírgula)</label><input id="tags" value="${esc((m.tags || []).join(', '))}">
    <label>Uso</label><select id="tier"><option value="">—</option><option value="hot" ${m.tier === 'hot' ? 'selected' : ''}>hot (em uso, manter em disco rápido)</option><option value="cold" ${m.tier === 'cold' ? 'selected' : ''}>cold (arquivo)</option></select><label>Notas</label><input id="notes" value="${esc(m.notes || '')}" placeholder="ex.: bom para código, testado no Modly">
    <div class="row"><button id="c">Cancelar</button><button id="ok" class="primary">Salvar</button></div>`);
  $('#c').onclick = () => dlg.close();
  $('#ok').onclick = guard(async () => {
    await api('models/' + mid, 'PATCH', { tier: $('#tier').value, notes: $('#notes').value, tags: $('#tags').value.split(',').map((t) => t.trim()).filter(Boolean) });
    dlg.close(); await load();
  });
}

// ---------- init ----------
async function doScan() {
  const b = $('#scan'); b.disabled = true; b.textContent = 'Escaneando…';
  try { const r = await api('scan', 'POST'); toast(`${r.count} modelos catalogados`); await load(); }
  finally { b.disabled = false; b.textContent = 'Escanear'; }
}
$('#scan').onclick = guard(doScan);
$('#tabs').onclick = (e) => { if (e.target.dataset.tab) { tab = e.target.dataset.tab; guard(async () => render())(); } };
function listen() {
  const es = new EventSource('/api/events');
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'model-moved') { toast(`Movido para a pasta unificada: ${ev.item.name}`); load(); return; }
    if (ev.type === 'move-failed') { toast(`Falha ao mover ${ev.item.name}: ${ev.item.moveError}`, true); load(); return; }
    if (ev.type !== 'model-detected') return;
    const i = ev.item;
    toast(`Novo modelo: ${i.name} (${fmtSize(i.size)})${i.duplicateOf ? ' — duplicata!' : ''}`);
    try {
      if ('Notification' in window && Notification.permission === 'granted')
        new Notification('Novo modelo catalogado', { body: `${i.name} · ${fmtSize(i.size)}${i.duplicateOf ? ' · duplicata' : ''}` });
    } catch {}
    load();
  };
}
try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch {}
listen();
tab = 'models';
guard(load)();
