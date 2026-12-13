// Public community pages (/comunidade and /novidades) and the hook for Drippy, the Discord bot.
// Drippy herself (AI brain, admin panel /drippy, tickets, voice) is closed source and installed apart, in /opt/drippybot.
// When it is not installed, the site works the same and these hooks do nothing.
import fs from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {getSetting} from './traffic.mjs';
import {communityPage, newsPage} from './views-community.mjs';

const CHANGELOG = fileURLToPath(new URL('../CHANGELOG.md', import.meta.url));
const vnum = v => v.split('.').map(Number);
export const cmpVersion = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
export function changelog() {
  let txt = ''; try { txt = fs.readFileSync(CHANGELOG, 'utf8'); } catch { return []; }
  const out = [];
  for (const block of txt.split(/^## /m).slice(1)) {
    const lines = block.split('\n'), head = lines[0];
    const m = /^(\d+\.\d+\.\d+)(.*)$/.exec(head.trim()); if (!m) continue;
    const e = {version: m[1], important: /importante/i.test(m[2]), date: (/(\d{2}\/\d{2}\/\d{4})/.exec(m[2]) || [])[1] || '', title: '', items: [], forWho: ''};
    for (const l of lines.slice(1)) {
      if (l.startsWith('### ')) e.title = l.slice(4).trim();
      else if (/^[-*] /.test(l)) e.items.push(l.slice(2).trim());
      else if (/^Para quem usa:/i.test(l)) e.forWho = l.replace(/^Para quem usa:\s*/i, '').trim();
    }
    out.push(e);
  }
  return out.sort((a, b) => cmpVersion(b.version, a.version));
}

export function mountCommunity(app) {
  const who = req => req.user && req.user.age === 'ok' ? req.user : null;
  app.get(['/discord', '/bugs'], (req, res) => res.redirect(getSetting('discord_invite') || '/comunidade'));
  app.get('/comunidade', (req, res) => res.send(communityPage({user: who(req), invite: getSetting('discord_invite')})));
  app.get('/novidades', (req, res) => res.send(newsPage({user: who(req), list: changelog(), invite: getSetting('discord_invite')})));
}

let ext = null;
export async function loadDrippy(app, deps) {
  const f = process.env.DRIPPY_EXT || '/opt/drippybot/site.mjs';
  if (!fs.existsSync(f)) return false;
  try { ext = await import(pathToFileURL(f).href); ext.mount(app, {...deps, changelog, cmpVersion}); ext.start?.(); return true; }
  catch (e) { console.error('drippy: extensão não carregou:', e.message); ext = null; return false; }
}
export const syncRoles = uid => { try { return ext?.syncRoles?.(uid); } catch {} };
