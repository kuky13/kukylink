// Approximate place of an IP address (city, state, country), looked up on this server in a local
// GeoLite2/DB-IP City database (MaxMind DB format). No IP ever leaves the server for this.
// The file path comes from KUKYLINK_GEOIP; without the file, places are simply empty.
// "This product includes GeoLite2 data created by MaxMind, available from https://www.maxmind.com".
import fs from 'node:fs';

const FILE = process.env.KUKYLINK_GEOIP || '/var/lib/kukylink-geo/city.mmdb';
let db = null, loadedAt = 0, mtime = 0;

function load() {
  // Reload when the file changes (the update script refreshes it), at most once a minute.
  if (Date.now() - loadedAt < 60e3) return db;
  loadedAt = Date.now();
  try {
    const st = fs.statSync(FILE);
    if (db && st.mtimeMs === mtime) return db;
    const buf = fs.readFileSync(FILE);
    const marker = Buffer.from('\xab\xcd\xefMaxMind.com', 'latin1');
    const m = buf.lastIndexOf(marker);
    if (m < 0) return (db = null);
    const meta = decode(buf, m + marker.length, 0)[0];
    const recordSize = meta.record_size, nodeCount = meta.node_count, nodeBytes = recordSize / 4;
    const treeSize = nodeCount * nodeBytes, dataStart = treeSize + 16;
    db = {buf, recordSize, nodeCount, nodeBytes, dataStart, ipv6: meta.ip_version === 6, v4start: null};
    mtime = st.mtimeMs;
  } catch { db = null; }
  return db;
}

function record(d, node, right) {
  const b = d.buf, o = node * d.nodeBytes;
  if (d.recordSize === 24) { const i = o + (right ? 3 : 0); return (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]; }
  if (d.recordSize === 28) {
    if (right) return ((b[o + 3] & 0x0f) << 24) | (b[o + 4] << 16) | (b[o + 5] << 8) | b[o + 6];
    return ((b[o + 3] & 0xf0) << 20) | (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
  }
  return b.readUInt32BE(o + (right ? 4 : 0)); // 32-bit records
}

// Data section decoder (only what City databases use).
function decode(b, off, base) {
  const ctrl = b[off++];
  let type = ctrl >> 5;
  if (type === 1) { // pointer
    const ss = (ctrl >> 3) & 3, v = ctrl & 7;
    let p;
    if (ss === 0) p = (v << 8) | b[off++];
    else if (ss === 1) { p = ((v << 16) | (b[off] << 8) | b[off + 1]) + 2048; off += 2; }
    else if (ss === 2) { p = ((v << 24) | (b[off] << 16) | (b[off + 1] << 8) | b[off + 2]) + 526336; off += 3; }
    else { p = b.readUInt32BE(off); off += 4; }
    return [decode(b, base + p, base)[0], off];
  }
  if (type === 0) type = 7 + b[off++];
  let size = ctrl & 31;
  if (size === 29) size = 29 + b[off++];
  else if (size === 30) { size = 285 + b.readUInt16BE(off); off += 2; }
  else if (size === 31) { size = 65821 + (b[off] << 16 | b[off + 1] << 8 | b[off + 2]); off += 3; }
  const uint = n => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[off + i]; return v; };
  switch (type) {
    case 2: return [b.toString('utf8', off, off + size), off + size];
    case 3: return [b.readDoubleBE(off), off + 8];
    case 4: return [b.subarray(off, off + size), off + size];
    case 5: case 6: case 9: case 10: return [uint(size), off + size];
    case 8: return [size ? b.readIntBE(off, size) : 0, off + size];
    case 7: { const o = {}; for (let i = 0; i < size; i++) { let k, v; [k, off] = decode(b, off, base); [v, off] = decode(b, off, base); o[k] = v; } return [o, off]; }
    case 11: { const a = []; for (let i = 0; i < size; i++) { let v; [v, off] = decode(b, off, base); a.push(v); } return [a, off]; }
    case 14: return [size !== 0, off];
    case 15: return [b.readFloatBE(off), off + 4];
    default: return [null, off + size];
  }
}

function bits(ip) {
  if (ip.startsWith('::ffff:') && ip.includes('.')) ip = ip.slice(7);
  if (ip.includes('.')) { const p = ip.split('.').map(Number); return p.length === 4 && p.every(n => n >= 0 && n < 256) ? {v4: true, bytes: p} : null; }
  const [h, t = ''] = ip.split('::'), hp = h ? h.split(':') : [], tp = t ? t.split(':') : [];
  if (!ip.includes('::') && hp.length !== 8) return null;
  const all = [...hp, ...Array(8 - hp.length - tp.length).fill('0'), ...tp].map(x => parseInt(x || '0', 16));
  return all.some(Number.isNaN) ? null : {v4: false, bytes: all.flatMap(w => [w >> 8, w & 255])};
}

export function lookup(ip) {
  const d = load(), a = ip && bits(String(ip));
  if (!d || !a) return null;
  let node = 0, bytes = a.bytes;
  if (d.ipv6 && a.v4) { // IPv4 lives under ::/96 in IPv6 trees
    if (d.v4start === null) { let n = 0; for (let i = 0; i < 96 && n < d.nodeCount; i++) n = record(d, n, 0); d.v4start = n; }
    node = d.v4start;
  }
  const total = bytes.length * 8;
  for (let i = 0; i < total && node < d.nodeCount; i++) node = record(d, node, (bytes[i >> 3] >> (7 - (i & 7))) & 1);
  if (node <= d.nodeCount) return null; // not found
  try { return decode(d.buf, d.dataStart + node - d.nodeCount - 16, d.dataStart)[0]; } catch { return null; }
}

const PT = r => r?.names?.['pt-BR'] || r?.names?.en || '';
// "São Paulo, SP, Brasil", or '' for private/unknown addresses.
export function place(ip) {
  const r = lookup(ip);
  if (!r) return '';
  const city = PT(r.city), sub = r.subdivisions?.[0], uf = r.country?.iso_code === 'BR' ? sub?.iso_code : PT(sub);
  return [city, uf, PT(r.country)].filter(Boolean).join(', ');
}

// Shown instead of the full address: enough to recognise, not to identify (IPv4 /24, IPv6 /48).
export function maskIp(ip) {
  ip = String(ip || '');
  if (ip.startsWith('::ffff:') && ip.includes('.')) ip = ip.slice(7);
  if (ip.includes('.')) return ip.split('.').slice(0, 3).join('.') + '.x';
  if (ip.includes(':')) return (ip.includes('::') ? ip.split('::')[0] : ip.split(':').slice(0, 3).join(':')) + ':…';
  return '';
}
