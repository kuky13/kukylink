// Oficina: Pro-only posts about video editing. Each post is a <slug>.md file in BLOG_DIR with a small header
// ("key: value" lines up to a "---" line) and a tiny markdown body. Attachments live in BLOG_DIR/files/.
// The renderer is our own, escapes all HTML and only lets through local images and http(s) or relative links.
import fs from 'node:fs';
import path from 'node:path';

export const BLOG_DIR = path.resolve(process.env.DRIPPY_BLOG_DIR || '/var/lib/drippy-mcp/blog');
export const FILES_DIR = path.join(BLOG_DIR, 'files');
export const STATUS = ['rascunho', 'aprovado', 'publicado', 'recusado'];
const KEYS = ['titulo', 'resumo', 'tags', 'status', 'data', 'capa', 'motivo', 'anunciado'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/;
export const okSlug = s => typeof s === 'string' && SLUG_RE.test(s);
export const okFile = f => typeof f === 'string' && f.length <= 120 && FILE_RE.test(f);
export const slugify = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

// ---------- storage ----------
export function parse(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n'), meta = {};
  const end = lines.indexOf('---');
  if (end < 0) return {meta: {status: 'rascunho'}, body: lines.join('\n')};
  for (const l of lines.slice(0, end)) { const i = l.indexOf(':'); if (i > 0) meta[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
  if (!STATUS.includes(meta.status)) meta.status = 'rascunho';
  return {meta, body: lines.slice(end + 1).join('\n').replace(/^\n+/, '')};
}
const oneLine = v => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
export function serialize(meta, body) {
  return KEYS.filter(k => meta[k]).map(k => `${k}: ${oneLine(meta[k])}`).join('\n') + '\n---\n\n' + String(body || '').replace(/\r\n?/g, '\n').trim() + '\n';
}
const file = slug => path.join(BLOG_DIR, slug + '.md');
export function get(slug) {
  if (!okSlug(slug)) return null;
  try { const {meta, body} = parse(fs.readFileSync(file(slug), 'utf8')); return {slug, ...meta, tags: tagList(meta.tags), body}; } catch { return null; }
}
const tagList = t => String(t || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 8);
export function list() {
  let names = []; try { names = fs.readdirSync(BLOG_DIR); } catch {}
  return names.filter(n => n.endsWith('.md')).map(n => get(n.slice(0, -3))).filter(Boolean)
    .sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')) || a.slug.localeCompare(b.slug));
}
export const published = () => list().filter(p => p.status === 'publicado');
export function save(slug, meta, body) {
  if (!okSlug(slug)) throw new Error('Endereço inválido: use letras minúsculas, números e hífen.');
  fs.mkdirSync(BLOG_DIR, {recursive: true, mode: 0o700});
  const m = {...meta, tags: Array.isArray(meta.tags) ? meta.tags.join(', ') : meta.tags};
  if (m.capa && !okFile(m.capa)) m.capa = '';
  const tmp = file(slug) + '.tmp';
  fs.writeFileSync(tmp, serialize(m, body), {mode: 0o600}); fs.renameSync(tmp, file(slug));
  return get(slug);
}
export function update(slug, patch) {
  const p = get(slug); if (!p) return null;
  const {body, slug: _s, ...meta} = {...p, ...patch};
  return save(slug, meta, body);
}
export const today = () => new Date().toLocaleDateString('sv-SE', {timeZone: 'America/Sao_Paulo'});

// Attachments: only files referenced by the post (body or cover) can be downloaded through it.
export function attachment(p, name) {
  if (!p || !okFile(name)) return null;
  const refd = p.capa === name || new RegExp('files/' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w.-])').test(p.body); // the exact file, not a longer name that starts the same
  if (!refd) return null;
  const f = path.join(FILES_DIR, name);
  if (path.dirname(f) !== FILES_DIR) return null;
  try { const st = fs.lstatSync(f); return st.isFile() ? f : null; } catch { return null; }
}
const TYPES = {jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', zip: 'application/zip', mp4: 'video/mp4', mp3: 'audio/mpeg'};
export const typeOf = name => TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream';
export const isImage = name => /^image\//.test(typeOf(name));

// ---------- mini markdown ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const YT = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/i;
// raw (unescaped) url -> safe href or null
function safeHref(u) {
  u = String(u || '').trim();
  if (/^https?:\/\/[^\s"'<>]+$/i.test(u)) return u;
  if (/^(\/(?!\/)|#|\.{0,2}\/)?[\w\-./#?=&%~+]*$/.test(u) && !u.includes(':') && u) return u;
  return null;
}
function inline(raw, ctx) {
  const out = [], hold = [];
  const keep = html => { hold.push(html); return `\u0000${hold.length - 1}\u0000`; };
  let s = String(raw).replace(/\u0000/g, '');
  // code spans first: their content is never formatted
  s = s.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
  s = s.replace(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
    const f = /^files\/(.+)$/.exec(url);
    if (!f || !okFile(f[1])) return keep(esc(alt));
    return keep(`<img src="${esc(ctx.fileUrl(f[1]))}" alt="${esc(alt)}" loading="lazy">`);
  });
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, t, url) => {
    const h = safeHref(url);
    if (!h) return keep(esc(t));
    const ext = /^https?:/i.test(h);
    return keep(`<a href="${esc(h)}"${ext ? ' rel="noopener" target="_blank"' : ''}>${fmt(esc(t))}</a>`);
  });
  s = fmt(esc(s));
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => hold[i]);
  function fmt(t) { return t.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\w)/g, '$1<em>$2</em>'); }
}
const ytCard = (url, title) => `<a class="ytcard" href="${esc(url)}" rel="noopener" target="_blank"><span class="ytplay" aria-hidden="true">▶</span><span><b>${esc(title || 'Assistir no YouTube')}</b><small>youtube.com</small></span></a>`;

// Splits the body in blocks: {type: p|h2|h3|ul|ol|code|yt|img, ...}
export function blocks(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n'), out = [];
  let para = [], list = null;
  const flush = () => { if (para.length) out.push({type: 'p', text: para.join(' ')}); para = []; if (list) out.push(list); list = null; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], t = l.trim();
    if (/^```/.test(t)) { flush(); const code = []; while (++i < lines.length && !/^```/.test(lines[i].trim())) code.push(lines[i]); out.push({type: 'code', text: code.join('\n')}); continue; }
    if (!t) { flush(); continue; }
    let m;
    if ((m = /^(#{2,3})\s+(.+)$/.exec(t))) { flush(); out.push({type: m[1].length === 2 ? 'h2' : 'h3', text: m[2]}); continue; }
    if ((m = /^[-*]\s+(.+)$/.exec(t))) { if (para.length || list?.type !== 'ul') flush(); list ||= {type: 'ul', items: []}; list.items.push(m[1]); continue; }
    if ((m = /^\d+[.)]\s+(.+)$/.exec(t))) { if (para.length || list?.type !== 'ol') flush(); list ||= {type: 'ol', items: []}; list.items.push(m[1]); continue; }
    const yt = /^(?:\[([^\]]+)\]\((\S+)\)|(\S+))$/.exec(t);
    if (yt && YT.test(yt[2] || yt[3] || '')) { flush(); out.push({type: 'yt', url: yt[2] || yt[3], title: yt[1]}); continue; }
    if (list) flush();
    para.push(t);
  }
  flush();
  return out;
}
export function renderBlocks(bs, ctx) {
  return bs.map(b => {
    if (b.type === 'p') return /^!\[[^\]]*\]\([^)]+\)$/.test(b.text) ? `<figure>${inline(b.text, ctx)}</figure>` : `<p>${inline(b.text, ctx)}</p>`;
    if (b.type === 'h2' || b.type === 'h3') return `<${b.type}>${inline(b.text, ctx)}</${b.type}>`;
    if (b.type === 'ul' || b.type === 'ol') return `<${b.type}>${b.items.map(x => `<li>${inline(x, ctx)}</li>`).join('')}</${b.type}>`;
    if (b.type === 'code') return `<pre><code>${esc(b.text)}</code></pre>`;
    if (b.type === 'yt') return ytCard(b.url, b.title);
    return '';
  }).join('\n');
}
export const render = (md, ctx) => renderBlocks(blocks(md), ctx);
// Preview for who is not Pro: only the first paragraph.
export const firstParagraph = (md, ctx) => { const b = blocks(md).find(x => x.type === 'p' && !/^!\[/.test(x.text)); return b ? renderBlocks([b], ctx) : ''; };
