// Local development helper (cross-platform): everything lives in .dev/ so it never touches a real install.
//   node scripts/dev.mjs server                 site at http://127.0.0.1:18771 (npm run dev adds --watch)
//   node scripts/dev.mjs admin create-admin ... admin CLI on the dev database (npm run admin -- ...)
//   node scripts/dev.mjs agente                 a test "computer" paired to the dev server (npm run agente)
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dev = path.join(root, '.dev');
fs.mkdirSync(path.join(dev, 'pasta'), {recursive: true});
const PORT = process.env.PORT || '18771';
const BASE = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, {
  DRIPPY_DB: process.env.DRIPPY_DB || path.join(dev, 'kukylink.sqlite'),
  DRIPPY_BASE_URL: process.env.DRIPPY_BASE_URL || BASE,
  DRIPPY_SIGNUP: process.env.DRIPPY_SIGNUP || 'open',
  // Never talk to the real WhatsApp or Discord services from a dev server.
  KUKYLINK_WA_TOKEN_FILE: process.env.KUKYLINK_WA_TOKEN_FILE || '/nonexistent',
  KUKYLINK_DC_TOKEN_FILE: process.env.KUKYLINK_DC_TOKEN_FILE || '/nonexistent',
  PORT,
});

const [what, ...rest] = process.argv.slice(2);
if (what === 'server') {
  process.argv = [process.argv[0], path.join(root, 'server.mjs'), ...rest];
  await import('../server.mjs');
} else if (what === 'admin') {
  process.argv = [process.argv[0], path.join(root, 'admin.mjs'), ...rest];
  await import('../admin.mjs');
} else if (what === 'agente') {
  Object.assign(process.env, {KUKYLINK_HOME: path.join(dev, 'agente'), KUKYLINK_NO_SERVICE: '1', KUKYLINK_NO_UPDATE: '1'});
  process.argv = [process.argv[0], path.join(root, 'client-node', 'kukylink.mjs'), ...(rest.length ? rest : ['--servidor', BASE, '--pasta', path.join(dev, 'pasta')])];
  await import('../client-node/kukylink.mjs');
} else {
  console.log('Use: node scripts/dev.mjs server | admin <comando> | agente [subcomando]');
  process.exit(1);
}
