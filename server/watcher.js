const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { sniff } = require('./sniff');

const POLL_MS = 2000;
const STABLE_POLLS = 3; // tamanho igual por 3 checagens seguidas = download terminou

// core: { MODEL_EXT, MIN_SIZE, scanSource, findDuplicateOf }
function createWatcher(store, core, emit) {
  const { db } = store;
  const handles = new Map(); // sourceId -> FSWatcher
  const pending = new Map(); // arquivo -> { size, stable }
  const ignore = new Map();  // arquivo -> expira em (links criados por nós)

  function ignoreFor(file, ms = 600000) { ignore.set(path.resolve(file).toLowerCase(), Date.now() + ms); }
  const isIgnored = (f) => { const l = f.toLowerCase(), now = Date.now(); for (const [k, exp] of ignore) { if (exp < now) ignore.delete(k); else if (l === k || l.startsWith(k + path.sep)) return true; } return false; };

  function onChange(src, rel) {
    if (!rel) return;
    const full = path.join(src.path, rel.toString());
    if (!core.MODEL_EXT.has(path.extname(full).toLowerCase())) return;
    if (isIgnored(full) || pending.has(full)) return;
    pending.set(full, { src, size: -1, stable: 0 });
    schedule(full);
  }

  function schedule(full) {
    setTimeout(() => check(full).catch(() => pending.delete(full)), POLL_MS);
  }

  async function check(full) {
    const p = pending.get(full);
    if (!p) return;
    let lst;
    try { lst = await fsp.lstat(full); } catch { pending.delete(full); return; } // sumiu (download cancelado/renomeado)
    if (lst.isSymbolicLink()) { pending.delete(full); return; }
    p.stable = lst.size === p.size ? p.stable + 1 : 0;
    p.size = lst.size;
    if (p.stable < STABLE_POLLS) return schedule(full);
    pending.delete(full);
    if (lst.size < core.MIN_SIZE) return;
    await handleFinished(p.src, full);
  }

  async function handleFinished(src, full) {
    // se outro programa ainda mantém o arquivo travado, tenta de novo depois
    try { (await fsp.open(full, 'r+')).close(); } catch (e) {
      if (e.code === 'EBUSY' || e.code === 'EPERM') { pending.set(full, { src, size: -1, stable: 0 }); return schedule(full); }
    }
    const info = await sniff(full, path.extname(full).toLowerCase());
    await core.scanSource(src);
    const model = Object.values(db.models).find((m) => m.files.some((f) => f.toLowerCase() === full.toLowerCase()));
    if (!model) return;
    const existing = db.inbox.find((i) => i.modelId === model.id && i.status === 'new');
    if (existing) { existing.size = model.size; store.save(); return; }
    const dupOf = await core.findDuplicateOf(model).catch(() => null);
    const item = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      modelId: model.id, name: model.name, path: full, size: model.size, sourceId: src.id,
      info, duplicateOf: dupOf, status: 'new', detectedAt: Date.now(),
    };
    db.inbox.unshift(item);
    db.inbox = db.inbox.slice(0, 100);
    store.save();
    emit({ type: 'model-detected', item });
    const root = db.settings.unifiedRoot;
    if (db.settings.autoMove && root && !require('./mover').isInside(full, root)) {
      try { await core.autoMove(model); item.status = 'moved'; store.save(); emit({ type: 'model-moved', item }); }
      catch (e) { item.moveError = e.message; item.moveErrorCode = e.code; item.moveErrorParams = e.params; store.save(); emit({ type: 'move-failed', item }); }
    }
  }

  // abre/fecha watchers conforme a lista de locais
  function sync() {
    const wanted = new Map(db.sources.filter((s) => s.watch !== false && s.kind !== 'managed' && s.kind !== 'dirs').map((s) => [s.id, s]));
    for (const [sid, h] of handles) {
      if (!wanted.has(sid) || handles.get(sid).path !== wanted.get(sid).path) { h.w.close(); handles.delete(sid); }
    }
    for (const [sid, src] of wanted) {
      if (handles.has(sid)) continue;
      try {
        const w = fs.watch(src.path, { recursive: true }, (_ev, rel) => onChange(src, rel));
        w.on('error', () => { w.close(); handles.delete(sid); });
        handles.set(sid, { w, path: src.path, close() { w.close(); } });
      } catch {}
    }
  }
  const stop = () => { for (const h of handles.values()) h.w.close(); handles.clear(); };

  return { sync, stop, ignoreFor, watching: () => [...handles.keys()] };
}

module.exports = { createWatcher };
