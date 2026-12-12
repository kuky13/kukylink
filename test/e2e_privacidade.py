"""Privacy end to end: terms at signup and on change, connected devices (list, location, remove), cookies (refuse, wipe),
"Seus dados" (view, download) and the 30-day encrypted backups. Usage: python3 -I test/e2e_privacidade.py BASE ADMIN_EMAIL ADMIN_PASSWORD DB_PATH"""
import http.cookiejar, json, re, sqlite3, sys, time, urllib.error, urllib.parse, urllib.request

BASE, EMAIL, PW, DB = sys.argv[1:5]
fails = 0


def check(name, cond, extra=''):
    global fails
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else f'  -> {extra}'))
    fails += 0 if cond else 1


class NoRedir(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def browser():
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), NoRedir())


def req(op, method, path, data=None, headers=None):
    body = urllib.parse.urlencode(data).encode() if data is not None else None
    h = dict(headers or {})
    if body: h['Content-Type'] = 'application/x-www-form-urlencoded'
    try:
        r = op.open(urllib.request.Request(BASE + path, data=body, method=method, headers=h), timeout=30)
        return r.status, r.headers, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read().decode()


csrf_of = lambda p: re.search(r'name="_csrf" value="([^"]+)"', p).group(1)
db = lambda: sqlite3.connect(DB)
kid = time.strftime('%Y-%m-%d', time.localtime(time.time() - 15 * 365.25 * 86400))



def new_invite():
    adm = browser()
    req(adm, 'POST', '/entrar', {'email': EMAIL, 'senha': PW})
    s, _, p = req(adm, 'GET', '/admin')
    req(adm, 'POST', '/admin/convites', {'_csrf': csrf_of(p), 'usos': '1'})
    s, _, p = req(adm, 'GET', '/admin')
    return re.findall(r'convite=([A-Z2-9]{4}-[A-Z2-9]{4})', p)[-1]


ADULT = {'nascimento': '1990-01-01', 'maior': '1'}
u = browser()
inv = new_invite()
form = {'convite': inv, 'nome': 'Caio', 'email': 'caio@test.local', 'senha': 'senhaforte123', **ADULT}
s, _, p = req(u, 'GET', '/criar-conta')
check('cadastro tem a caixa dos termos', 'name="termos"' in p and 'href="/termos"' in p)
s, _, p = req(u, 'POST', '/criar-conta', form)
check('sem aceitar os termos não cria a conta', s == 400 and 'aceite os Termos' in p, s)
s, _, _ = req(u, 'POST', '/criar-conta', {**form, 'termos': '1'})
check('aceitando, cria a conta', s == 303, s)
row = db().execute("SELECT terms_at FROM users WHERE email='caio@test.local'").fetchone()
check('guarda quando aceitou', row and row[0], row)

# terms changed: an account that accepted before must accept again; until then it can still see, download and delete its data
db_ = db(); db_.execute("UPDATE users SET terms_at=NULL WHERE email='caio@test.local'"); db_.commit()
s, h, _ = req(u, 'GET', '/painel')
check('termos pendentes levam ao aceite', s == 303 and h['Location'].startswith('/termos/aceitar'), (s, h.get('Location')))
s, _, p = req(u, 'GET', '/painel/dados')
check('mesmo sem aceitar, vê os seus dados', s == 200 and 'O que guardamos agora' in p, s)
s, _, p = req(u, 'GET', '/termos/aceitar?voltar=/painel/seguranca')
check('página de aceite com resumo', s == 200 and '30 dias' in p and 'name="termos"' in p, s)
s, _, p2 = req(u, 'POST', '/termos/aceitar', {'_csrf': csrf_of(p), 'voltar': '/painel/seguranca'})
check('aceite exige marcar a caixa', s == 400, s)
s, h, _ = req(u, 'POST', '/termos/aceitar', {'_csrf': csrf_of(p), 'voltar': '/painel/seguranca', 'termos': '1'})
check('aceitou e voltou para onde ia', s == 303 and h['Location'] == '/painel/seguranca', (s, h.get('Location')))

# connected devices: a second "phone" signs in from another IP; the first one sees it and removes it
phone = browser()
UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
req(phone, 'POST', '/entrar', {'email': 'caio@test.local', 'senha': 'senhaforte123'}, {'User-Agent': UA, 'X-Forwarded-For': '8.8.8.8'})
s, _, _ = req(phone, 'GET', '/painel', headers={'User-Agent': UA, 'X-Forwarded-For': '8.8.8.8'})
check('o celular entrou', s == 200, s)
s, _, p = req(u, 'GET', '/painel/seguranca')
check('lista os aparelhos conectados', 'Aparelhos conectados' in p and 'Chrome no Android' in p and 'este aparelho' in p, s)
check('mostra o IP mascarado, nunca inteiro', ('8.8.8.x' in p or '127.0.0.x' in p) and '8.8.8.8' not in p)
import os
if os.path.exists(os.environ.get('KUKYLINK_GEOIP', '/var/lib/kukylink-geo/city.mmdb')):
    check('mostra a cidade/país aproximado pelo IP', 'EUA' in p, re.findall(r'local desconhecido|EUA', p))
ids = re.findall(r'/painel/seguranca/sessoes/(\d+)/encerrar', p)
check('tem botão de remover só nos outros', len(ids) == 1, ids)
s, h, _ = req(u, 'POST', f'/painel/seguranca/sessoes/{ids[0]}/encerrar', {'_csrf': csrf_of(p)})
check('remover responde', s == 303, s)
s, h, _ = req(phone, 'GET', '/painel', headers={'User-Agent': UA})
check('o aparelho removido saiu da conta', s == 303 and '/entrar' in h['Location'], (s, h.get('Location')))
s, _, _ = req(u, 'GET', '/painel')
check('este aparelho continua dentro', s == 200, s)
# someone else's device id does nothing
other = db().execute("SELECT s.rowid FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.email<>'caio@test.local' LIMIT 1").fetchone()
s, _, p = req(u, 'GET', '/painel/seguranca')
if other:
    req(u, 'POST', f'/painel/seguranca/sessoes/{other[0]}/encerrar', {'_csrf': csrf_of(p)})
    check('não remove aparelho de outra conta', db().execute('SELECT 1 FROM sessions WHERE rowid=?', (other[0],)).fetchone() is not None)

# "Seus dados" and the download
s, _, p = req(u, 'GET', '/painel/dados')
check('Seus dados explica backup de 30 dias', 'Cópias de segurança' in p and '30 dias' in p and 'destruída' in p, s)
s, h, body = req(u, 'GET', '/painel/dados/baixar')
data = json.loads(body) if s == 200 else {}
check('baixa os dados em JSON', s == 200 and 'attachment' in h.get('Content-Disposition', '') and data.get('conta', {}).get('email') == 'caio@test.local', s)
flat = body.lower()
check('o arquivo não tem senha, segredo nem token', not any(k in flat for k in ['"pass"', 'csrf', 'totp_secret', '"token"', 'scrypt']), [k for k in ['"pass"', 'csrf', 'totp', '"token"', 'scrypt'] if k in flat])
check('o arquivo lista os aparelhos', len(data.get('aparelhos_conectados', [])) >= 1)

# cookies: page, refuse (logs out, clears cookies), wipe everything
anon = browser()
s, _, p = req(anon, 'GET', '/')
check('aviso de cookies em toda página', 'id="cookiebar"' in p and 'data-cookies="ok"' in p and 'data-cookies="no"' in p)
s, h, _ = req(anon, 'GET', '/')
check('visitante não recebe cookie nenhum', 'Set-Cookie' not in h, h.get('Set-Cookie'))
s, _, p = req(u, 'GET', '/cookies')
check('página de cookies lista todos', s == 200 and all(n in p for n in ['__Host-drippy', 'kl-mfa', 'kl-oauth', 'kl-code', 'kl-cookies']), s)
s, _, _ = req(u, 'POST', '/cookies/apagar', {'_csrf': 'errado', 'tudo': '1'})
check('apagar cookies exige o token da sessão', s == 403, s)
s, h, _ = req(u, 'POST', '/cookies/apagar', {'_csrf': csrf_of(p), 'tudo': '1'})
check('apagar tudo manda o navegador limpar cookies e dados', s == 303 and 'cookies' in h.get('Clear-Site-Data', '') and 'storage' in h.get('Clear-Site-Data', ''), (s, h.get('Clear-Site-Data')))
s, h, _ = req(u, 'GET', '/painel')
check('depois de apagar, saiu da conta', s == 303 and '/entrar' in h['Location'], s)

# backups: encrypted, restorable, destroyed for good after 30 days
import os, subprocess, tempfile, glob
bdir = tempfile.mkdtemp(prefix='klbak-')  # own folder, so copies made by the test server do not get in the way
env = {**os.environ, 'DRIPPY_DB': DB, 'KUKYLINK_BACKUP_DIR': bdir, 'NODE_NO_WARNINGS': '1'}
r = subprocess.run(['node', 'admin.mjs', 'backup-now'], env=env, capture_output=True, text=True)
files = glob.glob(bdir + '/kukylink-*.kbak')
check('faz a cópia do dia', r.returncode == 0 and len(files) >= 1, r.stderr[-300:])
raw = open(files[0], 'rb').read() if files else b''
check('a cópia é criptografada (não dá para ler)', raw[:5] == b'KLBK1' and b'SQLite format' not in raw and b'caio@test.local' not in raw)
day = re.search(r'kukylink-(\d{4}-\d\d-\d\d)', files[0]).group(1) if files else ''
out = tempfile.mktemp(suffix='.sqlite')
r = subprocess.run(['node', 'admin.mjs', 'restore-backup', day, out], env=env, capture_output=True, text=True)
ok = r.returncode == 0 and open(out, 'rb').read(16) == b'SQLite format 3\x00'
check('a cópia restaura com a chave', ok and sqlite3.connect(out).execute("SELECT 1 FROM users WHERE email='caio@test.local'").fetchone(), r.stderr[-300:])
os.remove(out) if os.path.exists(out) else None
# pretend 31 days passed
r = subprocess.run(['node', '-e', "import('./src/backup.mjs').then(B => console.log(JSON.stringify(B.prune(Date.now() + 31 * 864e5))))"], env=env, capture_output=True, text=True)
keys = json.load(open(bdir + '/keys.json'))
check('depois de 30 dias a chave e o arquivo somem', day not in keys and not os.path.exists(files[0]), (r.stdout, r.stderr[-200:], list(keys)))
r = subprocess.run(['node', 'admin.mjs', 'restore-backup', day, out], env=env, capture_output=True, text=True)
check('e não dá mais para restaurar', r.returncode != 0 and not os.path.exists(out), r.returncode)

print('TUDO OK' if not fails else f'{fails} FALHA(S)')
sys.exit(1 if fails else 0)
