// CLI: node admin.mjs <command>
//   create-admin EMAIL NAME        creates an admin and prints a generated password
//   set-password EMAIL             prints a new generated password
//   invite [USES] [NOTE]           prints an invite link
//   migrate-v1 PATH                imports v1 account token + devices into the first admin
//   create-demo EMAIL NAME DEVICE  creates a regular user plus a paired device; prints password and device token
//   list
//   backups                        lists the daily encrypted backups (kept 30 days)
//   backup-now                     makes today's backup now
//   restore-backup YYYY-MM-DD OUT  decrypts that day's backup into OUT (a plain SQLite file; stop the server before swapping it in)
//   asaas                          asks (without echo) for the Asaas API key and webhook token and saves them in files with mode 600
//   asaas status                   says whether the key exists and which environment (never prints it)
import {DatabaseSync} from 'node:sqlite';
import {db, secret, now, randomUUID, hashPassword, hash} from './src/db.mjs';
import {randomInt} from 'node:crypto';

const [cmd, a, b, c] = process.argv.slice(2);
const BASE = process.env.KUKYLINK_BASE_URL || process.env.DRIPPY_BASE_URL || 'https://mcp.kuky.solutions';
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code = () => { let s = ''; for (let i = 0; i < 8; i++) s += ALPH[randomInt(ALPH.length)]; return s.slice(0, 4) + '-' + s.slice(4); };

if (cmd === 'create-admin' && a && b) {
  const pw = secret(12);
  db.prepare('INSERT INTO users(id,email,name,pass,is_admin,disabled,created_at,adult_at,terms_at) VALUES(?,?,?,?,1,0,?,?,?)').run(randomUUID(), a.toLowerCase(), b, hashPassword(pw), now(), now(), now());
  console.log(JSON.stringify({email: a.toLowerCase(), password: pw}));
} else if (cmd === 'set-password' && a) {
  const pw = secret(12);
  const r = db.prepare('UPDATE users SET pass=? WHERE email=?').run(hashPassword(pw), a.toLowerCase());
  console.log(r.changes ? JSON.stringify({email: a, password: pw}) : 'usuário não encontrado');
} else if (cmd === 'invite') {
  const c = code();
  db.prepare('INSERT INTO invites VALUES(?,NULL,?,?,?,?)').run(c, b || null, Math.max(parseInt(a) || 1, 1), now(), now() + 30 * 864e5);
  console.log(`${BASE}/criar-conta?convite=${c}`);
} else if (cmd === 'migrate-v1' && a) {
  const old = new DatabaseSync(a, {readOnly: true});
  const admin = db.prepare('SELECT id FROM users WHERE is_admin=1 ORDER BY created_at LIMIT 1').get();
  if (!admin) throw new Error('crie o admin primeiro');
  let t = 0, d = 0;
  for (const acc of old.prepare('SELECT id, name, token FROM accounts').all()) {
    if (!db.prepare('SELECT 1 FROM api_tokens WHERE token=?').get(acc.token)) {
      db.prepare('INSERT INTO api_tokens(id,user_id,name,token,created_at) VALUES(?,?,?,?,?)').run(randomUUID(), admin.id, `Token v1 (${acc.name}) · Codex`, acc.token, now()); t++;
    }
    for (const dev of old.prepare('SELECT id, name, token FROM devices WHERE owner=?').all(acc.id)) {
      if (!db.prepare('SELECT 1 FROM devices WHERE id=? OR token=?').get(dev.id, dev.token)) {
        db.prepare('INSERT INTO devices(id,user_id,name,os,token,created_at,legacy) VALUES(?,?,?,?,?,?,1)').run(dev.id, admin.id, dev.name, 'Linux (VPS)', dev.token, now()); d++;
      }
    }
  }
  console.log(JSON.stringify({tokens: t, devices: d}));
} else if (cmd === 'create-demo' && a && b && c) {
  // Reviewer/demo account: no invite, no email step, already has one computer.
  const pw = secret(12), uid = randomUUID(), token = secret(), did = randomUUID();
  db.prepare('INSERT INTO users(id,email,name,pass,is_admin,disabled,created_at) VALUES(?,?,?,?,0,0,?)').run(uid, a.toLowerCase(), b, hashPassword(pw), now());
  db.prepare('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)').run(did, uid, c, 'Linux (demo)', hash(token), now());
  console.log(JSON.stringify({email: a.toLowerCase(), password: pw, device: c, device_token: token}));
} else if (cmd === 'backups') {
  const B = await import('./src/backup.mjs'); console.log(B.listBackups().join('\n') || 'nenhuma cópia', '\npasta:', B.DIR);
} else if (cmd === 'backup-now') {
  const B = await import('./src/backup.mjs'); console.log(B.backupNow() || 'a cópia de hoje já existe'); B.prune();
} else if (cmd === 'restore-backup' && a && b) {
  const B = await import('./src/backup.mjs'); B.decryptTo(a, b); console.log('cópia de', a, 'restaurada em', b);
} else if (cmd === 'asaas') {
  const G = await import('./src/gateway-asaas.mjs');
  const fs = await import('node:fs');
  if (a === 'status') {
    console.log(JSON.stringify({chave: fs.existsSync(G.KEY_FILE), token_webhook: fs.existsSync(G.WEBHOOK_FILE), ambiente: G.enabled() ? G.mode() : null, ligado: G.enabled()}));
  } else {
    const readline = await import('node:readline');
    // Hidden input: nothing typed is echoed to the terminal.
    const ask = (q, hidden = true) => new Promise(res => {
      const rl = readline.createInterface({input: process.stdin, output: process.stdout, terminal: true});
      let muted = false;
      rl._writeToOutput = s => { if (!muted || !hidden) rl.output.write(s); };
      rl.question(q, v => { rl.close(); if (hidden) process.stdout.write('\n'); res(v.trim()); });
      muted = true;
    });
    const env = (await ask('Ambiente (sandbox ou producao) [sandbox]: ', false)).toLowerCase() || 'sandbox';
    if (!['sandbox', 'producao'].includes(env)) { console.error('ambiente inválido'); process.exit(1); }
    const key = await ask('Chave da API do Asaas (não aparece ao digitar): ');
    const tok = await ask('Token do webhook (32 a 255 caracteres, sem espaços; não aparece): ');
    if (!key) { console.error('chave vazia'); process.exit(1); }
    if (!key.startsWith('$aact_')) console.error('aviso: a chave do Asaas costuma começar com $aact_');
    if (tok.length < 32 || tok.length > 255 || /\s/.test(tok)) { console.error('token do webhook precisa ter de 32 a 255 caracteres, sem espaços'); process.exit(1); }
    const put = (f, v) => { fs.writeFileSync(f + '.tmp', v + '\n', {mode: 0o600}); fs.chmodSync(f + '.tmp', 0o600); fs.renameSync(f + '.tmp', f); };
    put(G.KEY_FILE, key); put(G.WEBHOOK_FILE, tok); put(G.MODE_FILE, env);
    console.log(`Pronto: Asaas (${env}) configurado. Arquivos com permissão 600: ${G.KEY_FILE}, ${G.WEBHOOK_FILE}, ${G.MODE_FILE}`);
  }
} else if (cmd === 'list') {
  console.log(JSON.stringify({
    users: db.prepare('SELECT email, name, is_admin, disabled FROM users').all(),
    devices: db.prepare('SELECT d.name, u.email, d.legacy FROM devices d JOIN users u ON u.id=d.user_id').all()
  }, null, 2));
} else {
  console.error('uso: create-admin EMAIL NOME | set-password EMAIL | invite [USOS] [NOTA] | migrate-v1 CAMINHO | list | asaas [status]');
  process.exitCode = 1;
}
