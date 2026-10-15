const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const CATEGORIES = ['llm/gguf', 'llm/safetensors', 'diffusion/checkpoints', 'diffusion/diffusion_models', 'diffusion/loras', 'diffusion/vae', 'diffusion/controlnet', 'diffusion/text_encoders', 'diffusion/upscalers', 'diffusion/embeddings', '3d', 'audio/tts', 'audio/stt', 'audio/music', 'vision', 'other'];
const SKELETON = [...CATEGORIES.filter((c) => c !== 'other'), '_incoming', '_quarantine'];

const err = (status, message) => Object.assign(new Error(message), { status, expose: true });
const lc = (p) => path.resolve(p).toLowerCase();
const isInside = (child, parent) => { const c = lc(child), p = lc(parent); return c === p || c.startsWith(p + path.sep); };

function sameVolume(a, b) {
  if (process.platform === 'win32') return path.parse(path.resolve(a)).root.toLowerCase() === path.parse(path.resolve(b)).root.toLowerCase();
  return fs.statSync(a).dev === fs.statSync(path.dirname(b)).dev;
}

async function exists(p) { try { await fsp.lstat(p); return true; } catch { return false; } }

async function treeSize(p) {
  const st = await fsp.lstat(p);
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const e of await fsp.readdir(p)) n += await treeSize(path.join(p, e));
  return n;
}

function defaultCategory(model) {
  if (model.isDir) return 'other';
  return model.format === 'gguf' ? 'llm/gguf' : 'llm/safetensors';
}

async function ensureSkeleton(root) {
  for (const c of SKELETON) await fsp.mkdir(path.join(root, c), { recursive: true });
}

// Descobre se o ambiente permite symlink de arquivo (no Windows exige Modo de Desenvolvedor).
async function detectSymlink(dir) {
  const a = path.join(dir, '.symlink-probe-target'), b = path.join(dir, '.symlink-probe-link');
  try {
    await fsp.writeFile(a, 'x'); await fsp.rm(b, { force: true });
    await fsp.symlink(a, b, 'file');
    return true;
  } catch { return false; } finally { await fsp.rm(b, { force: true }).catch(() => {}); await fsp.rm(a, { force: true }).catch(() => {}); }
}

// Monta o plano (sem alterar nada no disco).
function plan(store, model, { category, linkMode }, caps) {
  const { db } = store;
  const root = db.settings.unifiedRoot;
  if (!root) throw err(400, 'Configure a pasta unificada primeiro.');
  if (model.managed) throw err(400, 'Este item é um store gerenciado por outra ferramenta e não pode ser movido.');
  if (model.isLink) throw err(400, 'Este modelo já é um link.');
  if (isInside(model.files[0] || model.path, root)) throw err(400, 'O modelo já está na pasta unificada.');
  const src = db.sources.find((s) => s.id === model.sourceId);
  category = category || defaultCategory(model);
  if (!CATEGORIES.includes(category)) throw err(400, 'Categoria inválida.');
  const rootCat = path.join(root, ...category.split('/'));

  let mode = linkMode && linkMode !== 'auto' ? linkMode : null;
  let unit; // o que será movido: {orig, isDir}
  const items = [];
  const rel = (p) => path.relative(src.path, p);
  const parentIsRoot = lc(model.dir) === lc(src.path);

  if (model.isDir) {
    mode = 'junction';
    items.push({ orig: model.path, dest: path.join(rootCat, rel(model.path)), isDir: true });
  } else {
    const dest0 = path.join(rootCat, rel(model.dir));
    const same = sameVolume(model.files[0], root);
    if (!mode) mode = same ? 'hardlink' : caps.symlink ? 'symlink' : parentIsRoot ? 'symlink' : 'junction';
    if (mode === 'junction') {
      if (parentIsRoot) throw err(400, 'Junction exige que o modelo esteja dentro de uma subpasta do local (não na raiz). Use symlink ou hardlink.');
      items.push({ orig: model.dir, dest: dest0, isDir: true, note: 'a pasta inteira do modelo será movida' });
    } else {
      for (const f of model.files) items.push({ orig: f, dest: path.join(dest0, path.basename(f)), isDir: false });
    }
    if (mode === 'hardlink' && !same) throw err(400, 'Hardlink só funciona no mesmo disco. Use symlink ou junction.');
    if (mode === 'symlink' && !caps.symlink) throw err(403, 'Symlink negado pelo Windows (Modo de Desenvolvedor desligado). Use junction ou ative o Modo de Desenvolvedor.');
  }
  return { mode, category, root, items, copy: !sameVolume(items[0].orig, root) };
}

// move 1 item e deixa o link no lugar; reverte tudo se algo falhar
async function placeAndLink({ orig, dest, isDir }, mode, same) {
  if (await exists(dest)) throw err(409, `Já existe algo em ${dest}`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const makeLink = async () => {
    if (mode === 'hardlink') await fsp.link(dest, orig);
    else await fsp.symlink(dest, orig, isDir ? 'junction' : 'file');
  };
  if (same) {
    await fsp.rename(orig, dest);
    try { await makeLink(); } catch (e) { await fsp.rename(dest, orig).catch(() => {}); throw e; }
    return;
  }
  // entre discos: copia, confere, só então troca o original pelo link
  const part = dest + '.partial';
  try {
    if (isDir) await fsp.cp(orig, part, { recursive: true, errorOnExist: true });
    else await fsp.copyFile(orig, part, fs.constants.COPYFILE_EXCL);
    if ((await treeSize(orig)) !== (await treeSize(part))) throw err(500, 'Verificação de tamanho falhou após a cópia.');
    await fsp.rename(part, dest);
  } catch (e) { await fsp.rm(part, { recursive: true, force: true }).catch(() => {}); throw e; }
  const bak = orig + '.llm-bak';
  await fsp.rename(orig, bak);
  try { await makeLink(); } catch (e) {
    await fsp.rename(bak, orig).catch(() => {});
    await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  await fsp.rm(bak, { recursive: true, force: true });
}

async function moveModel(store, model, opts, caps, ignoreFor) {
  const p = plan(store, model, opts, caps);
  const done = [];
  try {
    for (const it of p.items) {
      ignoreFor?.(it.orig); ignoreFor?.(it.dest);
      await placeAndLink(it, p.mode, !p.copy);
      done.push(it);
    }
  } catch (e) {
    // desfaz o que já tinha sido movido
    for (const it of done.reverse()) await restore(it, p.mode).catch(() => {});
    throw e;
  }
  const rec = { id: `m${Date.now().toString(36)}`, origin: 'move', modelId: model.id, modelName: model.name, type: p.mode, createdAt: Date.now(),
    items: p.items.map((i) => ({ linkPath: i.orig, realPath: i.dest, isDir: i.isDir })) };
  store.db.links.push(rec);
  store.save();
  return rec;
}

// remove o link do lugar original e traz o conteúdo de volta
async function restore(item, mode) {
  const orig = item.linkPath || item.orig, dest = item.realPath || item.dest, isDir = item.isDir;
  const st = await fsp.lstat(orig).catch(() => null);
  if (st) {
    if (st.isSymbolicLink() || (mode === 'hardlink' && st.nlink > 1)) await fsp.unlink(orig).catch(() => fsp.rm(orig, { recursive: false }));
    else throw err(409, `${orig} não é um link; não vou sobrescrever.`);
  }
  await fsp.mkdir(path.dirname(orig), { recursive: true });
  if (sameVolume(dest, orig)) { await fsp.rename(dest, orig); return; }
  const part = orig + '.partial';
  if (isDir) await fsp.cp(dest, part, { recursive: true }); else await fsp.copyFile(dest, part);
  if ((await treeSize(dest)) !== (await treeSize(part))) { await fsp.rm(part, { recursive: true, force: true }); throw err(500, 'Verificação de tamanho falhou.'); }
  await fsp.rename(part, orig);
  await fsp.rm(dest, { recursive: true, force: true });
}

async function undoMove(store, linkId, ignoreFor) {
  const rec = store.db.links.find((l) => l.id === linkId && l.origin === 'move');
  if (!rec) throw err(404, 'Movimentação não encontrada.');
  for (const it of rec.items) { ignoreFor?.(it.linkPath); ignoreFor?.(it.realPath); await restore(it, rec.type); }
  store.db.links = store.db.links.filter((l) => l.id !== linkId);
  store.save();
}

module.exports = { CATEGORIES, ensureSkeleton, detectSymlink, plan, moveModel, undoMove, isInside, treeSize, defaultCategory };
