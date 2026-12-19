// End-to-end test of the agent embedded in the apps, against a throwaway server (temp database, never production).
//   node apps/core/tests/e2e.mjs [--port 18871] [--bin PATH_TO_e2e_agent]
// Proves: pairing with a code, the app showing online, list_directory and read_file through the account's MCP,
// a secret file refused, a command approved on the device and one refused, and permission sync with the website.
import {spawn} from 'node:child_process';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {startServer, callTool, waitOnline, sleep} from '../../../bench/lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const port = Number(arg('--port', 18871));
const bin = arg('--bin', path.join(process.env.CARGO_TARGET_DIR || 'apps/target', 'debug/examples/e2e_agent'));
const dir = fs.mkdtempSync(path.join(process.env.E2E_TMP || '/tmp', 'kl-apps-e2e-'));
const sha = t => createHash('sha256').update(t).digest('hex');
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? 'OK  ' : 'FALHOU'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };

const srv = await startServer({port, dir: path.join(dir, 'srv')});
const ws = path.join(dir, 'casa', 'Pasta IA');
fs.mkdirSync(ws, {recursive: true});
fs.writeFileSync(path.join(ws, 'ola.txt'), 'conteúdo de teste do app');
fs.writeFileSync(path.join(ws, '.env'), 'SENHA=nao');
const agent = spawn(bin, [srv.base, path.join(dir, 'dados'), ws], {stdio: ['pipe', 'pipe', 'inherit']});
const lines = [];
readline.createInterface({input: agent.stdout}).on('line', l => { try { lines.push(JSON.parse(l)); } catch {} });
const waitLine = async (pred, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { const x = lines.find(pred); if (x) return x; await sleep(50); } return null; };

try {
  const start = await waitLine(l => l.code);
  check('pareamento: o app recebeu um código', !!start?.code, start?.code);
  // Same effect as the owner pressing "Aprovar" on /parear (the page needs a browser session; the rows written are the same).
  const db = new DatabaseSync(srv.db);
  const p = db.prepare('SELECT * FROM pairings WHERE user_code=?').get(start.code);
  const id = randomUUID(), token = 'drd_' + randomBytes(32).toString('base64url'), ai = 'dka_' + randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)').run(id, srv.user, p.name, p.os, sha(token), Date.now());
  db.prepare('UPDATE pairings SET user_id=?, device_id=?, token=?, ai_token=? WHERE device_code=?').run(srv.user, id, token, ai, p.device_code);
  const conn = await waitLine(l => l.connected);
  check('o app conectou depois de aprovado', !!conn, conn?.name);
  const online = await waitOnline(srv, 'e2e-app', 15000);
  check('a conta vê o aparelho online', online != null);
  const ls = await callTool(srv, 'list_directory', {device: 'e2e-app', path: '.'});
  check('list_directory pelo MCP da conta', ls.ok && ls.text.includes('ola.txt'), ls.text.split('\n').slice(0, 3).join(' | '));
  const rf = await callTool(srv, 'read_file', {device: 'e2e-app', path: 'ola.txt'});
  check('read_file pelo MCP da conta', rf.ok && rf.text.includes('conteúdo de teste do app'));
  const sec = await callTool(srv, 'read_file', {device: 'e2e-app', path: '.env'});
  check('arquivo de segredo recusado', !sec.ok || !sec.text.includes('SENHA'), sec.text.slice(0, 90));
  const wr = await callTool(srv, 'write_file', {device: 'e2e-app', path: 'feito-pela-ia.txt', content: 'oi'});
  check('write_file pela IA', wr.ok && fs.existsSync(path.join(ws, 'feito-pela-ia.txt')));
  const okc = await callTool(srv, 'run_command', {device: 'e2e-app', command: 'echo aprovar-e2e ok'});
  check('comando aprovado na tela do app', okc.ok && okc.text.includes('aprovar-e2e ok'), okc.text.slice(0, 80));
  const noc = await callTool(srv, 'run_command', {device: 'e2e-app', command: 'echo recusar'});
  check('comando recusado na tela do app', /recusou/.test(noc.text), noc.text.slice(0, 90));
  const saved = JSON.parse(db.prepare('SELECT settings FROM devices WHERE id=?').get(id)?.settings || '{}');
  check('mudança feita no app chegou ao site (admin off)', saved.admin === 'off', JSON.stringify(saved));
  // The website turns editing off: the app applies it on its next poll.
  db.prepare('UPDATE devices SET settings=?, settings_at=? WHERE id=?').run(JSON.stringify({...saved, write: false}), Date.now() + 1, id);
  const off = await waitLine(l => l.allow_write === false, 35000);
  check('mudança feita no site chegou ao app (edição desligada)', !!off);
  await sleep(500);
  const wr2 = await callTool(srv, 'write_file', {device: 'e2e-app', path: 'bloqueado.txt', content: 'x'});
  check('com edição desligada a IA não escreve', !wr2.ok && !fs.existsSync(path.join(ws, 'bloqueado.txt')), wr2.text.slice(0, 90));
  db.close();
} finally {
  agent.stdin.end();
  const fin = await waitLine(l => l.final, 30000);
  check('histórico do app registrou as chamadas', fin && fin.activity >= 5, `atividades: ${fin?.activity}`);
  agent.kill();
  srv.stop();
}
console.log(fails ? `\n${fails} falha(s)` : '\nTudo certo');
process.exit(fails ? 1 : 0);
