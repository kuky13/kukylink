"""Age gate (ECA Digital) end to end. Usage: python3 -I test/e2e_idade.py BASE ADMIN_EMAIL ADMIN_PASSWORD DB_PATH
Needs the test database path to simulate accounts made before the rule (adult_at empty)."""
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


def new_user(name, email):
    adm = browser()
    s, _, p = req(adm, 'GET', '/entrar')
    req(adm, 'POST', '/entrar', {'email': EMAIL, 'senha': PW})
    s, _, p = req(adm, 'GET', '/admin')
    req(adm, 'POST', '/admin/convites', {'_csrf': csrf_of(p), 'usos': '1'})
    s, _, p = req(adm, 'GET', '/admin')
    inv = re.findall(r'convite=([A-Z2-9]{4}-[A-Z2-9]{4})', p)[-1]
    u = browser()
    s, _, _ = req(u, 'POST', '/criar-conta', {'convite': inv, 'nome': name, 'email': email, 'senha': 'senhaforte123', 'termos': '1', 'nascimento': '1990-01-01', 'maior': '1'})
    check(f'conta {name} criada', s == 303, s)
    return u


def mcp_ok(token):
    body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}).encode()
    r = urllib.request.Request(BASE + '/mcp', data=body, method='POST', headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream'})
    try:
        return urllib.request.urlopen(r, timeout=30).status == 200
    except urllib.error.HTTPError:
        return False


# 1. adult signup stores only the confirmation time, never the birth date
c = db(); row = c.execute("SELECT adult_at, minor FROM users WHERE email='admin@test.local'").fetchone(); c.close()
check('admin criado pela linha de comando já vem confirmado', row and row[0], row)
u = new_user('Caio', 'caio@test.local')
c = db(); cols = [r[1] for r in c.execute('PRAGMA table_info(users)')]; row = c.execute("SELECT adult_at, minor FROM users WHERE email='caio@test.local'").fetchone(); c.close()
check('só guarda a confirmação (sem data de nascimento)', row[0] and row[1] == 0 and not any('nasc' in x or 'birth' in x for x in cols), (row, cols))

# 2. account from before the rule: asked once, then goes back to where it was
c = db(); c.execute("UPDATE users SET adult_at=NULL WHERE email='caio@test.local'"); c.commit(); c.close()
s, h, _ = req(u, 'GET', '/painel/seguranca')
check('conta antiga é levada a confirmar a idade', s == 303 and h['Location'].startswith('/idade?voltar=%2Fpainel%2Fseguranca'), h.get('Location'))
s, _, p = req(u, 'GET', '/idade?voltar=/painel/seguranca')
check('página de idade abre', s == 200 and 'Confirme sua idade' in p)
s, h, _ = req(u, 'POST', '/idade', {'_csrf': csrf_of(p), 'nascimento': '1990-01-01', 'maior': '1', 'voltar': '/painel/seguranca'})
check('confirmar 18+ volta para a página', s == 303 and h['Location'] == '/painel/seguranca', h.get('Location'))
s, _, _ = req(u, 'GET', '/painel')
check('painel liberado depois de confirmar', s == 200, s)

# 3. brand-new account (Google/Discord style) declaring under 18: not created
v = new_user('Duda', 'duda@test.local')
c = db(); c.execute("UPDATE users SET adult_at=NULL WHERE email='duda@test.local'"); c.commit(); c.close()
s, _, p = req(v, 'GET', '/idade')
s, _, p = req(v, 'POST', '/idade', {'_csrf': csrf_of(p), 'nascimento': kid})
c = db(); gone = c.execute("SELECT count(*) FROM users WHERE email='duda@test.local'").fetchone()[0] == 0; c.close()
check('conta nova de menor é apagada', s == 200 and 'Conta não criada' in p and gone, s)

# 4. older account declaring under 18: blocked (web, MCP, API keys) and can delete itself
w = new_user('Enzo', 'enzo@test.local')
s, _, p = req(w, 'GET', '/painel')
req(w, 'POST', '/painel/tokens', {'_csrf': csrf_of(p), 'nome': 'cli'})
s, _, p = req(w, 'GET', '/painel')
tok = re.search(r'(drp_[A-Za-z0-9_-]{30,})', p).group(1)
check('token funciona antes', mcp_ok(tok))
c = db(); c.execute("UPDATE users SET adult_at=NULL, created_at=created_at-3*86400000 WHERE email='enzo@test.local'"); c.commit(); c.close()
s, _, p = req(w, 'GET', '/idade')
s, h, _ = req(w, 'POST', '/idade', {'_csrf': csrf_of(p), 'nascimento': kid})
s, h, _ = req(w, 'GET', '/painel')
check('conta antiga de menor fica bloqueada', s == 303 and h['Location'] == '/idade', h.get('Location'))
s, _, p = req(w, 'GET', '/idade')
check('mostra conta bloqueada com opção de apagar', 'Conta bloqueada' in p and '/idade/apagar' in p)
check('token para de funcionar', not mcp_ok(tok))
s, h, _ = req(w, 'POST', '/idade', {'_csrf': csrf_of(p), 'nascimento': '1990-01-01', 'maior': '1'})
c = db(); still = c.execute("SELECT minor FROM users WHERE email='enzo@test.local'").fetchone()[0]; c.close()
check('não dá para trocar a idade depois de bloqueada', still == 1, still)
s, _, p2 = req(w, 'POST', '/idade/apagar', {'_csrf': csrf_of(p)})
c = db(); gone = c.execute("SELECT count(*) FROM users WHERE email='enzo@test.local'").fetchone()[0] == 0; c.close()
check('conta bloqueada pode se apagar', gone and 'Conta apagada' in p2)

# 5. guide and help
s, _, p = req(browser(), 'GET', '/guia')
check('guia abre para quem não entrou', s == 200 and 'Como usar o Kukylink' in p and 'id="idade"' in p)
s, _, p = req(u, 'GET', '/painel')
check('painel tem botões de ajuda ligados ao guia', p.count('class="help"') >= 6 and '/guia#conectar' in p, p.count('class="help"'))
print('TUDO OK' if not fails else f'{fails} FALHA(S)')
sys.exit(1 if fails else 0)
