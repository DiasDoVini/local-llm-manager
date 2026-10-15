const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { sniff } = require('./sniff');
const { createWatcher } = require('./watcher');
const mover = require('./mover');

const MODEL_EXT = new Set(['.gguf', '.safetensors', '.bin', '.pt', '.pth', '.onnx', '.ckpt', '.ggml', '.mlmodel', '.tflite']);
const MIN_SIZE = 5 * 1024 * 1024; // ignora arquivos pequenos (configs, tokenizers)
const SKIP_DIRS = new Set(['node_modules', '.git', '$RECYCLE.BIN', 'System Volume Information']);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const id = (s) => crypto.createHash('sha1').update(s.toLowerCase()).digest('hex').slice(0, 12);
const norm = (p) => path.resolve(p);

function presets() {
  const h = os.homedir();
  return [
    { label: 'LM Studio', path: path.join(h, '.lmstudio', 'models') },
    { label: 'Hugging Face (cache)', path: path.join(h, '.cache', 'huggingface', 'hub') },
    { label: 'GPT4All', path: path.join(h, 'AppData', 'Local', 'nomic.ai', 'GPT4All') },
    { label: 'Jan', path: path.join(h, 'jan', 'models') },
    { label: 'Downloads', path: path.join(h, 'Downloads') },
  ].filter((p) => fs.existsSync(p.path));
}

// ---------- persistência ----------
function createStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'catalog.json');
  let db = { sources: [], models: {}, meta: {}, links: [], inbox: [], settings: { unifiedRoot: null, autoMove: false, linkMode: 'auto' } };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  db.settings = { unifiedRoot: null, autoMove: false, linkMode: 'auto', ...(db.settings || {}) };
  const save = () => fs.writeFileSync(file, JSON.stringify(db, null, 2));
  return { db, save };
}

// ---------- análise de nome ----------
function parseName(name) {
  const base = name.replace(/\.[^.]+$/, '');
  const quant = (base.match(/(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|F16|F32|BF16|fp16|fp8)(?=$|[-_.])/i) || [])[1];
  const params = (base.match(/(?:^|[-_.\s])(\d+(?:\.\d+)?)\s?([BM])(?=$|[-_.\s])/i) || []);
  return { quant: quant ? quant.toUpperCase() : null, params: params[1] ? `${params[1]}${params[2].toUpperCase()}` : null };
}

// ---------- varredura ----------
async function walk(dir, out, depth = 0) {
  if (depth > 12) return;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) await walk(full, out, depth + 1);
    } else if (MODEL_EXT.has(path.extname(e.name).toLowerCase())) {
      try {
        const lst = await fsp.lstat(full);
        const isSymlink = lst.isSymbolicLink();
        let st = lst, target = null, broken = false;
        if (isSymlink) {
          try { target = await fsp.realpath(full); st = await fsp.stat(full); } catch { broken = true; }
        }
        if (!broken && st.size < MIN_SIZE) continue;
        out.push({ path: full, size: broken ? 0 : st.size, mtime: st.mtimeMs, isSymlink, target, broken,
          nlink: st.nlink || 1, fileId: broken ? null : `${st.dev}:${st.ino}` });
      } catch {}
    }
  }
}

function groupFiles(files) {
  // agrupa shards "nome-00001-of-00003.gguf" em um único modelo
  const groups = new Map();
  for (const f of files) {
    const dir = path.dirname(f.path);
    const name = path.basename(f.path);
    const m = name.match(/^(.*)-\d{5}-of-\d{5}(\.[^.]+)$/);
    const key = m ? path.join(dir, m[1] + m[2]) : f.path;
    if (!groups.has(key)) groups.set(key, { key, dir, name: m ? m[1] + m[2] : name, files: [] });
    groups.get(key).files.push(f);
  }
  return [...groups.values()];
}

// Varre um local e substitui no catálogo os modelos que pertencem a ele.
async function scanDirKind(store, src) {
  const found = {};
  const mk = async (p, name, managed) => {
    const lst = await fsp.lstat(p);
    const isLink = lst.isSymbolicLink();
    let real = p; if (isLink) { try { real = await fsp.realpath(p); } catch { return; } }
    const size = await mover.treeSize(real).catch(() => 0);
    const mid = id(p);
    found[mid] = { id: mid, name, dir: managed ? p : path.dirname(p), path: p, sourceId: src.id, files: [], fileIds: [real],
      size, format: managed ? 'gerenciado' : 'pasta', isDir: !managed, managed: !!managed, isLink, linkTarget: isLink ? real : null,
      broken: false, hardlinked: false, quant: null, params: null, arch: null, info: { kind: managed ? 'managed' : 'dir' }, mtime: lst.mtimeMs };
  };
  if (src.kind === 'managed') await mk(src.path, src.label, true);
  else for (const e of await fsp.readdir(src.path, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() || e.isSymbolicLink()) await mk(path.join(src.path, e.name), e.name, false);
  }
  return found;
}

async function scanSource(store, src) {
  const { db } = store;
  let found = {};
  if (src.kind === 'dirs' || src.kind === 'managed') found = await scanDirKind(store, src);
  else {
    const files = [];
    await walk(src.path, files);
    for (const g of groupFiles(files)) {
      const mid = id(g.key);
      const size = g.files.reduce((a, f) => a + f.size, 0);
      const first = g.files[0];
      const prev = db.models[mid];
      // só lê o cabeçalho de arquivos novos ou alterados
      const info = prev && prev.size === size && prev.info ? prev.info
        : first.broken ? null : await sniff(first.isSymlink ? first.target : first.path, path.extname(g.name).toLowerCase());
      const byName = parseName(g.name);
      found[mid] = {
        id: mid, name: g.name, dir: g.dir, sourceId: src.id,
        files: g.files.map((f) => f.path), size, info,
        format: path.extname(g.name).slice(1).toLowerCase(),
        quant: info?.quant || byName.quant, params: info?.params || byName.params,
        arch: info?.arch || null,
        isLink: g.files.every((f) => f.isSymlink),
        linkTarget: first.target, broken: g.files.some((f) => f.broken),
        hardlinked: g.files.some((f) => f.nlink > 1),
        fileIds: g.files.map((f) => f.fileId),
        mtime: Math.max(...g.files.map((f) => f.mtime)),
      };
    }
  }
  for (const [mid, m] of Object.entries(db.models)) if (m.sourceId === src.id) delete db.models[mid];
  Object.assign(db.models, found);
  store.save();
  return Object.keys(found).length;
}

async function scanAll(store) {
  let n = 0;
  for (const src of store.db.sources) n += await scanSource(store, src);
  // remove modelos de locais que não existem mais
  const ids = new Set(store.db.sources.map((s) => s.id));
  for (const [mid, m] of Object.entries(store.db.models)) if (!ids.has(m.sourceId)) delete store.db.models[mid];
  store.save();
  return n;
}

// procura, no catálogo, um arquivo idêntico (outro arquivo físico) ao modelo informado
async function findDuplicateOf(db, model) {
  if (model.broken || model.files.length !== 1) return null;
  const mine = await sampleHash(model.files[0], model.size).catch(() => null);
  if (!mine) return null;
  for (const o of Object.values(db.models)) {
    if (o.id === model.id || o.size !== model.size || o.files.length !== 1 || o.fileIds[0] === model.fileIds[0]) continue;
    if ((await sampleHash(o.files[0], o.size).catch(() => null)) === mine) return { id: o.id, path: o.files[0] };
  }
  return null;
}

// ---------- duplicatas (mesmo tamanho + hash amostrado) ----------
async function sampleHash(file, size) {
  const fh = await fsp.open(file, 'r');
  try {
    const h = crypto.createHash('sha1').update(String(size));
    const CH = 1024 * 1024;
    const buf = Buffer.alloc(CH);
    for (const pos of [0, Math.max(0, Math.floor(size / 2) - CH / 2), Math.max(0, size - CH)]) {
      const { bytesRead } = await fh.read(buf, 0, CH, pos);
      h.update(buf.subarray(0, bytesRead));
    }
    return h.digest('hex');
  } finally { await fh.close(); }
}

async function findDuplicates(db) {
  // ignora links: considera apenas arquivos "reais" distintos por fileId
  const bySize = new Map();
  for (const m of Object.values(db.models)) {
    if (m.broken || m.files.length !== 1) continue;
    const k = m.size;
    if (!bySize.has(k)) bySize.set(k, []);
    bySize.get(k).push(m);
  }
  const groups = [];
  for (const [size, list] of bySize) {
    if (list.length < 2) continue;
    const byHash = new Map();
    for (const m of list) {
      const real = m.isLink ? m.linkTarget : m.files[0];
      const h = await sampleHash(real, size).catch(() => null);
      if (!h) continue;
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(m);
    }
    for (const g of byHash.values()) {
      // fileId já aponta para o arquivo físico (links e hardlinks compartilham o mesmo)
      if (new Set(g.map((m) => m.fileIds[0])).size > 1) groups.push({ size, models: g.map((m) => m.id) });
    }
  }
  return groups;
}

// ---------- links ----------
async function exists(p) { try { await fsp.lstat(p); return true; } catch { return false; } }

async function createLink(store, { modelId, destDir, type, subfolder }) {
  const { db } = store;
  const model = db.models[modelId];
  if (!model) throw httpError(404, 'Modelo não encontrado. Faça um novo scan.');
  if (!destDir) throw httpError(400, 'Informe a pasta de destino.');
  if (model.managed) throw httpError(400, 'Store gerenciado: não é possível criar links.');
  if (model.isDir) type = 'junction';
  if (!['symlink', 'hardlink', 'junction'].includes(type)) throw httpError(400, 'Tipo de link inválido.');
  if (type === 'junction' && !model.isDir) throw httpError(400, 'Junction só serve para modelos que são pastas.');
  let dest = norm(destDir);
  if (subfolder) {
    if (subfolder.split(/[\\/]/).includes('..') || path.isAbsolute(subfolder)) throw httpError(400, 'Subpasta inválida.');
    dest = path.join(dest, ...subfolder.split(/[\\/]/).filter(Boolean));
  }
  await fsp.mkdir(dest, { recursive: true });
  const made = [];
  try {
    for (const src of (model.isDir ? [model.path] : model.files)) {
      // resolve para o arquivo real, evitando cadeias de links
      const real = await fsp.realpath(src);
      const linkPath = path.join(dest, path.basename(src));
      if (norm(linkPath).toLowerCase() === norm(real).toLowerCase()) throw httpError(400, 'Origem e destino são o mesmo arquivo.');
      if (await exists(linkPath)) throw httpError(409, `Já existe um arquivo em ${linkPath}`);
      store.ignoreFor?.(linkPath); // o watcher não deve tratar o link como download novo
      try {
        if (type === 'junction') await fsp.symlink(real, linkPath, 'junction');
        else if (type === 'symlink') await fsp.symlink(real, linkPath, 'file');
        else await fsp.link(real, linkPath);
      } catch (e) {
        if (e.code === 'EPERM' || e.code === 'EACCES') {
          throw httpError(403, type === 'symlink'
            ? 'O Windows negou o symlink. Ative o "Modo de Desenvolvedor" (Configurações > Sistema > Para desenvolvedores) ou execute como administrador. Alternativa: use hardlink (mesmo disco).'
            : 'Permissão negada ao criar hardlink.');
        }
        if (e.code === 'EXDEV') throw httpError(400, 'Hardlink só funciona dentro do mesmo disco/volume. Use symlink.');
        throw e;
      }
      made.push({ linkPath, realPath: real });
    }
  } catch (e) {
    for (const m of made) await fsp.unlink(m.linkPath).catch(() => {});
    throw e;
  }
  const rec = { id: id(modelId + dest + Date.now()), origin: 'link', modelId, modelName: model.name, type, createdAt: Date.now(), items: made };
  db.links.push(rec);
  store.save();
  return rec;
}

async function removeLink(store, linkId) {
  const { db } = store;
  const rec = db.links.find((l) => l.id === linkId);
  if (!rec) throw httpError(404, 'Link não encontrado.');
  if (rec.origin === 'move') throw httpError(400, 'Esta é uma movimentação; use Desfazer.');
  for (const it of rec.items) {
    try {
      const st = await fsp.lstat(it.linkPath);
      if (st.isSymbolicLink()) await fsp.unlink(it.linkPath);
      else if (rec.type === 'hardlink' && st.nlink > 1) await fsp.unlink(it.linkPath);
      // arquivo comum sem outros links: nunca apaga (proteção contra perda de dados)
    } catch {}
  }
  db.links = db.links.filter((l) => l.id !== linkId);
  store.save();
}

async function linkStatus(rec) {
  let ok = 0;
  for (const it of rec.items) {
    try { await fsp.stat(it.linkPath); ok++; } catch {}
  }
  return ok === rec.items.length ? 'ok' : ok === 0 ? 'missing' : 'partial';
}

// ---------- http ----------
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

async function readBody(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e6) throw httpError(413, 'Corpo grande demais'); }
  return s ? JSON.parse(s) : {};
}

async function listDir(p) {
  if (!p) {
    if (process.platform === 'win32') {
      const drives = [];
      for (let c = 65; c <= 90; c++) { const d = String.fromCharCode(c) + ':\\'; if (fs.existsSync(d)) drives.push({ name: d, path: d }); }
      return { path: '', parent: null, dirs: drives };
    }
    p = '/';
  }
  const abs = norm(p);
  const ents = await fsp.readdir(abs, { withFileTypes: true });
  const dirs = ents.filter((e) => e.isDirectory()).map((e) => ({ name: e.name, path: path.join(abs, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const parent = path.dirname(abs) === abs ? (process.platform === 'win32' ? '' : null) : path.dirname(abs);
  return { path: abs, parent, dirs };
}

async function start(port = 4317, dataDir = path.join(os.homedir(), '.local-llm-manager')) {
  const store = createStore(dataDir);
  const { db } = store;

  const clients = new Set();
  const emit = (evt) => { for (const c of clients) c.write(`data: ${JSON.stringify(evt)}\n\n`); };
  const watcher = createWatcher(store, { MODEL_EXT, MIN_SIZE, scanSource: (src) => scanSource(store, src), findDuplicateOf: (m) => findDuplicateOf(db, m),
    autoMove: async (m) => { const rec = await mover.moveModel(store, m, { linkMode: db.settings.linkMode }, caps, watcher.ignoreFor); await scanAll(store); return rec; } }, emit);
  store.ignoreFor = watcher.ignoreFor;
  const caps = { symlink: await mover.detectSymlink(dataDir) };
  watcher.sync();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    try {
      if (url.pathname.startsWith('/api/')) {
        // proteção contra CSRF/DNS rebinding: só aceita Host local e Origin igual
        const host = (req.headers.host || '').split(':')[0];
        if (!['127.0.0.1', 'localhost'].includes(host)) return send(403, { error: 'Host inválido' });
        if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(403, { error: 'Origem inválida' });
        const r = url.pathname.slice(5);
        const m = req.method;

        if (m === 'GET' && r === 'events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          res.write(': ok\n\n');
          clients.add(res);
          req.on('close', () => clients.delete(res));
          return;
        }
        if (m === 'POST' && r.startsWith('inbox/')) {
          const [, iid] = r.split('/');
          if (iid === 'clear') db.inbox = [];
          else { const it = db.inbox.find((i) => i.id === iid); if (it) it.status = 'seen'; }
          store.save();
          return send(200, { ok: true });
        }
        if (m === 'GET' && r === 'state') {
          const links = await Promise.all(db.links.map(async (l) => ({ ...l, status: await linkStatus(l) })));
          const models = Object.values(db.models).map((x) => ({ ...x, ...(db.meta[x.id] || {}) }));
          return send(200, { settings: db.settings, caps, categories: mover.CATEGORIES, inbox: db.inbox, watching: watcher.watching(), sources: db.sources, models, links, presets: presets(), platform: process.platform });
        }
        if (m === 'POST' && r === 'settings') {
          const b = await readBody(req);
          if (b.unifiedRoot) {
            const root = norm(b.unifiedRoot);
            if (!fs.existsSync(path.parse(root).root)) throw httpError(400, 'Disco não encontrado.');
            await mover.ensureSkeleton(root);
            db.settings.unifiedRoot = root;
            if (!db.sources.some((s) => s.path.toLowerCase() === root.toLowerCase()))
              db.sources.push({ id: id(root), label: 'Pasta unificada', path: root, watch: true, kind: 'files' });
          }
          if (typeof b.autoMove === 'boolean') db.settings.autoMove = b.autoMove;
          if (['auto', 'symlink', 'hardlink', 'junction'].includes(b.linkMode)) db.settings.linkMode = b.linkMode;
          store.save(); watcher.sync();
          return send(200, db.settings);
        }
        if (m === 'POST' && (r === 'moves/plan' || r === 'moves')) {
          const b = await readBody(req);
          const model = db.models[b.modelId];
          if (!model) throw httpError(404, 'Modelo não encontrado. Faça um novo scan.');
          const opts = { category: b.category, linkMode: b.linkMode || db.settings.linkMode };
          if (r === 'moves/plan') return send(200, { ...mover.plan(store, model, opts, caps), size: model.size });
          const rec = await mover.moveModel(store, model, opts, caps, watcher.ignoreFor);
          const it = db.inbox.find((i) => i.modelId === model.id); if (it) it.status = 'moved';
          await scanAll(store);
          return send(200, rec);
        }
        if (m === 'POST' && r.startsWith('moves/') && r.endsWith('/undo')) {
          await mover.undoMove(store, r.split('/')[1], watcher.ignoreFor);
          await scanAll(store);
          return send(200, { ok: true });
        }
        if (m === 'POST' && r === 'sources') {
          const b = await readBody(req);
          const p = norm(b.path || '');
          const st = await fsp.stat(p).catch(() => null);
          if (!st || !st.isDirectory()) throw httpError(400, 'Pasta não encontrada.');
          if (db.sources.some((s) => s.path.toLowerCase() === p.toLowerCase())) throw httpError(409, 'Pasta já cadastrada.');
          db.sources.push({ id: id(p), label: b.label || path.basename(p), path: p, watch: true, kind: ['dirs', 'managed'].includes(b.kind) ? b.kind : 'files' });
          store.save(); watcher.sync();
          return send(200, { ok: true });
        }
        if (m === 'PATCH' && r.startsWith('sources/')) {
          const src = db.sources.find((s) => s.id === r.split('/')[1]);
          if (!src) throw httpError(404, 'Local não encontrado.');
          src.watch = !!(await readBody(req)).watch;
          store.save(); watcher.sync();
          return send(200, { ok: true });
        }
        if (m === 'DELETE' && r.startsWith('sources/')) {
          const sid = r.split('/')[1];
          db.sources = db.sources.filter((s) => s.id !== sid);
          store.save(); watcher.sync();
          return send(200, { ok: true });
        }
        if (m === 'POST' && r === 'scan') return send(200, { count: await scanAll(store) });
        if (m === 'PATCH' && r.startsWith('models/')) {
          const mid = r.split('/')[1];
          const b = await readBody(req);
          db.meta[mid] = { ...(db.meta[mid] || {}), tier: ['hot', 'cold'].includes(b.tier) ? b.tier : '', notes: String(b.notes ?? ''), tags: Array.isArray(b.tags) ? b.tags.map(String) : [] };
          store.save();
          return send(200, { ok: true });
        }
        if (m === 'POST' && r === 'links') return send(200, await createLink(store, await readBody(req)));
        if (m === 'DELETE' && r.startsWith('links/')) { await removeLink(store, r.split('/')[1]); return send(200, { ok: true }); }
        if (m === 'GET' && r === 'duplicates') return send(200, await findDuplicates(db));
        if (m === 'GET' && r === 'fs') return send(200, await listDir(url.searchParams.get('path') || ''));
        return send(404, { error: 'Rota não encontrada' });
      }
      // estáticos
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.join(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
      const data = await fsp.readFile(file).catch(() => null);
      if (!data) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      send(e.status || 500, { error: e.message });
    }
  });

  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', ok); });
  server.on('close', () => { watcher.stop(); for (const c of clients) c.end(); });
  return { server, port: server.address().port };
}

module.exports = { start };
