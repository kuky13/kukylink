// One place for versions: the app (root package.json) and the computer agent (client-node/package.json).
// deploy/versao.sh X.Y.Z bumps every file that carries the version.
import {readFileSync} from 'node:fs';
const read = rel => { try { return JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')).version; } catch { return '0.0.0'; } };
export const VERSION = read('../package.json');
export const agentVersion = () => read('../client-node/package.json'); // read live: a deploy may swap the agent
export const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
