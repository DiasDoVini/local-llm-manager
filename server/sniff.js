const fsp = require('fs').promises;

const GGUF_FILE_TYPE = { 0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 32: 'BF16' };
const FIXED = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead);
}

function fmtParams(n) {
  if (!n) return null;
  return n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B` : `${Math.round(n / 1e6)}M`;
}

// Lê só as chaves "general.*" do início do GGUF (por convenção vêm primeiro).
function parseGguf(buf) {
  if (buf.toString('latin1', 0, 4) !== 'GGUF') return null;
  let p = 8; // magic + version
  const need = (n) => { if (p + n > buf.length) throw new Error('eof'); };
  const u32 = () => { need(4); const v = buf.readUInt32LE(p); p += 4; return v; };
  const u64 = () => { need(8); const v = Number(buf.readBigUInt64LE(p)); p += 8; return v; };
  const str = () => { const n = u64(); need(n); const s = buf.toString('utf8', p, p + n); p += n; return s; };
  const value = (t) => {
    if (t === 8) return str();
    if (t === 4) return u32();
    if (t === 10) return u64();
    if (t === 9) throw new Error('array');
    const n = FIXED[t]; if (!n) throw new Error('type'); need(n);
    const v = t === 6 ? buf.readFloatLE(p) : t === 7 ? !!buf[p] : null; p += n; return v;
  };
  const out = {};
  try {
    need(16); p += 8; // pula tensor_count
    const kvCount = u64();
    for (let i = 0; i < kvCount; i++) {
      const key = str();
      if (!key.startsWith('general.')) break;
      out[key] = value(u32());
    }
  } catch {}
  return {
    kind: 'gguf',
    arch: out['general.architecture'] || null,
    title: out['general.name'] || null,
    quant: GGUF_FILE_TYPE[out['general.file_type']] || null,
    params: out['general.size_label'] || null,
    paramCount: out['general.parameter_count'] || null,
  };
}

async function sniff(file, ext) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    if (ext === '.gguf') {
      const info = parseGguf(await readAt(fh, 0, 4 * 1024 * 1024));
      return info || { kind: 'invalid', note: 'Cabeçalho GGUF inválido (arquivo incompleto ou corrompido?)' };
    }
    if (ext === '.safetensors') {
      const head = await readAt(fh, 0, 8);
      if (head.length < 8) return { kind: 'invalid' };
      const n = Number(head.readBigUInt64LE(0));
      if (!n || n > 100 * 1024 * 1024) return { kind: 'invalid', note: 'Cabeçalho safetensors inválido' };
      const json = JSON.parse((await readAt(fh, 8, n)).toString('utf8'));
      let count = 0; const dtypes = new Set();
      for (const [k, t] of Object.entries(json)) {
        if (k === '__metadata__') continue;
        dtypes.add(t.dtype);
        count += (t.shape || []).reduce((a, b) => a * b, 1);
      }
      const arch = json.__metadata__?.architecture || null;
      return { kind: 'safetensors', arch, paramCount: count, params: fmtParams(count), quant: [...dtypes].length === 1 ? [...dtypes][0] : null };
    }
    if (ext === '.pt' || ext === '.pth' || ext === '.ckpt') {
      const head = await readAt(fh, 0, 2);
      return { kind: head.toString('latin1') === 'PK' ? 'pytorch-zip' : 'pytorch' };
    }
    return { kind: ext.slice(1) };
  } catch {
    return { kind: 'unknown' };
  } finally { await fh?.close(); }
}

module.exports = { sniff, fmtParams };
