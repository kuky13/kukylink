"""End-to-end test against a running server. Usage: python3 -I test/e2e.py BASE ADMIN_EMAIL ADMIN_PASSWORD"""
import base64, hashlib, html, http.cookiejar, json, os, pathlib, queue, re, secrets, sys, tempfile, threading, time, urllib.parse, urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / 'client'))
import drippy  # noqa: E402

BASE, EMAIL, PW = sys.argv[1:4]
fails = 0


def check(name, cond, extra=''):
    global fails
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else f'  -> {extra}'))
    fails += 0 if cond else 1


class NoRedir(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def browser():
    jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar), NoRedir())


def req(op, method, path, data=None, headers=None, form=True):
    body = None
    h = dict(headers or {})
    if data is not None:
        if form:
            body = urllib.parse.urlencode(data).encode(); h['Content-Type'] = 'application/x-www-form-urlencoded'
        else:
            body = json.dumps(data).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(BASE + path if path.startswith('/') else path, data=body, method=method, headers=h)
    try:
        resp = op.open(r, timeout=30)
        return resp.status, resp.headers, resp.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read().decode()


def csrf_of(page):
    m = re.search(r'name="_csrf" value="([^"]+)"', page)
    return html.unescape(m.group(1)) if m else None


def login(email, pw):
    b = browser()
    s, h, _ = req(b, 'POST', '/entrar', {'email': email, 'senha': pw, 'voltar': '/painel'})
    return b, s


# --- login ---
adm, s = login(EMAIL, PW)
check('login admin redireciona', s == 303, s)
s, _, page = req(adm, 'GET', '/painel')
check('painel abre', s == 200 and 'Computadores' in page, s)
csrf = csrf_of(page)
_, s = login(EMAIL, 'errada')
check('senha errada recusada', s == 401, s)

# --- pairing ---
ws_dir = pathlib.Path(tempfile.mkdtemp(prefix='drippy-ws-'))
(ws_dir / 'docs').mkdir()
(ws_dir / 'docs' / 'notas.txt').write_text('linha um\nCliente ACME pagou\nlinha três\n', encoding='utf-8')
(ws_dir / 'pixel.png').write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='))
outside = ws_dir.parent / ('fora-' + secrets.token_hex(3)); outside.mkdir(); (outside / 'segredo.txt').write_text('x')
os.symlink(outside, ws_dir / 'atalho')

codes = queue.Queue()
result = {}


def do_pair():
    result['token'], result['name'] = drippy.pair(BASE, 'PC-Teste', lambda c, u: codes.put((c, u)))


t = threading.Thread(target=do_pair); t.start()
code, url = codes.get(timeout=10)
check('código no formato XXXX-XXXX', re.fullmatch(r'[A-Z2-9]{4}-[A-Z2-9]{4}', code) is not None, code)
s, _, page = req(adm, 'GET', '/parear?codigo=' + code.lower().replace('-', ''))
check('página de aprovação mostra o dispositivo', 'PC-Teste' in page, s)
s, _, page = req(adm, 'POST', '/parear', {'_csrf': csrf_of(page), 'codigo': code, 'acao': 'aprovar'})
check('aprovação ok', 'foi conectado' in page, page[:200])
t.join(15)
check('app recebeu token', result.get('token', '').startswith('drd_'), result)

approvals = []
ws = drippy.Workspace(ws_dir, allow_write=True, allow_commands=True, approve=lambda c, d: approvals.append(c) or True, log=lambda m: None)
events = queue.Queue()
agent = drippy.Agent(BASE, result['token'], ws, events); agent.start()
kind, _ = events.get(timeout=10)
check('app conectou', kind == 'connected', kind)

# --- OAuth (claude.ai-like public client) ---
redirect = 'https://claude.ai/api/mcp/auth_callback'
s, _, body = req(urllib.request.build_opener(), 'POST', '/oauth/register', {'client_name': 'Claude', 'redirect_uris': [redirect], 'token_endpoint_auth_method': 'none'}, form=False)
client = json.loads(body)
check('registro dinâmico', s == 201 and client['client_id'].startswith('drc_'), body)
verifier = secrets.token_urlsafe(48)
challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
q = urllib.parse.urlencode({'response_type': 'code', 'client_id': client['client_id'], 'redirect_uri': redirect, 'state': 'xyz',
                            'code_challenge': challenge, 'code_challenge_method': 'S256', 'scope': 'mcp', 'resource': BASE + '/mcp'})
anon = browser()
s, _, page = req(anon, 'GET', '/oauth/authorize?' + q)
check('authorize sem login mostra login', s == 200 and 'Entrar' in page, s)
s, _, page = req(adm, 'GET', '/oauth/authorize?' + q)
check('tela de consentimento', 'quer acessar seus computadores' in page, page[:300])
fields = dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', page))
fields = {k: html.unescape(v) for k, v in fields.items()}
fields['decision'] = 'allow'
s, h, _ = req(adm, 'POST', '/oauth/authorize', fields)
loc = urllib.parse.urlparse(h.get('Location', ''))
qs = urllib.parse.parse_qs(loc.query)
check('redireciona com code e state', s == 303 and qs.get('state') == ['xyz'] and 'code' in qs, h.get('Location'))
tok_body = {'grant_type': 'authorization_code', 'code': qs['code'][0], 'redirect_uri': redirect, 'client_id': client['client_id'], 'code_verifier': 'errado' * 10}
s, _, b = req(urllib.request.build_opener(), 'POST', '/oauth/token', tok_body)
check('PKCE errado recusado (e código queimado)', s == 400, b)
# new code for the real exchange
s, _, page = req(adm, 'GET', '/oauth/authorize?' + q)
fields['_csrf'] = csrf_of(page)
s, h, _ = req(adm, 'POST', '/oauth/authorize', fields)
code2 = urllib.parse.parse_qs(urllib.parse.urlparse(h['Location']).query)['code'][0]
tok_body.update(code=code2, code_verifier=verifier)
s, _, b = req(urllib.request.build_opener(), 'POST', '/oauth/token', tok_body)
tokens = json.loads(b)
check('troca de código por token', s == 200 and tokens['access_token'].startswith('dra_'), b)
s, _, b = req(urllib.request.build_opener(), 'POST', '/oauth/token', {'grant_type': 'refresh_token', 'refresh_token': tokens['refresh_token'], 'client_id': client['client_id']})
tokens2 = json.loads(b)
check('refresh token funciona', s == 200 and 'access_token' in tokens2, b)
s, _, b = req(urllib.request.build_opener(), 'POST', '/oauth/token', {'grant_type': 'refresh_token', 'refresh_token': tokens['refresh_token'], 'client_id': client['client_id']})
check('refresh token antigo recusado (rotação)', s == 400, b)
ACCESS = tokens2['access_token']

# --- MCP ---
mid = 0


def mcp(method, params=None, token=ACCESS, ep='/mcp'):
    global mid
    mid += 1
    s, _, b = req(urllib.request.build_opener(), 'POST', ep, {'jsonrpc': '2.0', 'id': mid, 'method': method, 'params': params or {}},
                  {'Authorization': 'Bearer ' + token, 'Accept': 'application/json, text/event-stream'}, form=False)
    return s, (json.loads(b) if b.startswith('{') else b)


def tool(name, token=ACCESS, **args):
    s, r = mcp('tools/call', {'name': name, 'arguments': args}, token, '/mcp/avancado' if name == 'run_command' else '/mcp')
    res = r.get('result', {}) if isinstance(r, dict) else {}
    c = res.get('content', [{}])[0]
    return res.get('isError', False), c.get('text', c.get('data', '')), c


s, r = mcp('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 't', 'version': '1'}})
check('MCP initialize', s == 200 and r['result']['serverInfo']['name'] == 'kukylink', r)
s, r = mcp('tools/list')
names = [x['name'] for x in r['result']['tools']]
check('13 ferramentas em /mcp (arquivos + modo admin)', len(names) == 13 and 'run_command' not in names and 'start_admin_mode' in names, names)
err, txt, _ = tool('list_devices')
check('list_devices mostra PC online', 'PC-Teste' in txt and '"online": true' in txt, txt)
err, txt, _ = tool('list_directory', path='.')
check('list_directory', not err and 'docs/' in txt and 'pixel.png' in txt, txt)
err, txt, _ = tool('read_file', path='docs/notas.txt')
check('read_file texto', not err and 'ACME' in txt, txt)
err, txt, _ = tool('read_file', path='docs/notas.txt', offset=1, limit=1)
check('read_file com offset/limit', 'linhas 2-2 de 3' in txt and 'ACME' in txt and 'um' not in txt.split('\n', 1)[1], txt)
err, txt, c = tool('read_file', path='pixel.png')
check('read_file imagem vira conteúdo image', c.get('type') == 'image' and c.get('mimeType') == 'image/png', c)
err, txt, _ = tool('read_file', path='../' + outside.name + '/segredo.txt')
check('bloqueia ../ para fora', err and 'fora da pasta' in txt, txt)
err, txt, _ = tool('read_file', path='atalho/segredo.txt')
check('bloqueia link simbólico para fora', err and 'fora da pasta' in txt, txt)
err, txt, _ = tool('read_file', path=str(outside / 'segredo.txt'))
check('bloqueia caminho absoluto', err, txt)
err, txt, _ = tool('grep', query='acme')
check('grep acha texto', 'docs/notas.txt:2' in txt, txt)
err, txt, _ = tool('search_files', pattern='*.png')
check('search_files', 'pixel.png' in txt, txt)
err, txt, _ = tool('write_file', path='novo/rel.md', content='# Relatório\nolá')
check('write_file cria com pasta', not err and (ws_dir / 'novo' / 'rel.md').read_text(encoding='utf-8') == '# Relatório\nolá', txt)
err, txt, _ = tool('edit_file', path='novo/rel.md', old_text='olá', new_text='tchau')
check('edit_file', not err and 'tchau' in (ws_dir / 'novo' / 'rel.md').read_text(encoding='utf-8'), txt)
err, txt, _ = tool('move_path', **{'from': 'novo/rel.md', 'to': 'arquivo/rel.md'})
check('move_path', not err and (ws_dir / 'arquivo' / 'rel.md').exists(), txt)
err, txt, _ = tool('delete_path', path='arquivo/rel.md')
check('delete_path vai para lixeira', not err and not (ws_dir / 'arquivo' / 'rel.md').exists() and any((ws_dir / '.drippy-lixeira').rglob('rel.md')), txt)
err, txt, _ = tool('run_command', command='echo oi-do-drippy')
check('run_command com aprovação', not err and 'oi-do-drippy' in txt and approvals == ['echo oi-do-drippy'], txt)
ws.allow_write = False
time.sleep(26)  # wait for next long-poll to report new caps
err, txt, _ = tool('write_file', path='x.txt', content='x')
check('servidor respeita edição desligada', err and 'não permite editar' in txt, txt)

# --- pause: the AI loses access at once, the device stays paired ---
J = {'Accept': 'application/json'}
s, _, b = req(adm, 'GET', '/painel/dispositivos.json')
dev = json.loads(b)[0]
check('dispositivos.json traz tipo e pausado', 'kind' in dev and dev.get('paused') is False, dev)
s, _, page = req(adm, 'GET', '/painel')
pc = csrf_of(page)
s, _, b = req(adm, 'POST', f'/painel/dispositivos/{dev["id"]}/pausar', {'_csrf': 'falso'}, J)
check('pausar sem csrf recusado', s == 403, s)
s, _, b = req(adm, 'POST', f'/painel/dispositivos/{dev["id"]}/pausar', {'_csrf': pc}, J)
check('pausar responde JSON', s == 200 and json.loads(b).get('ok'), b)
err, txt, _ = tool('read_file', device='PC-Teste', path='docs/notas.txt')
check('computador pausado recusa a IA', err and 'pausado' in txt and 'ACME' not in txt, txt)
err, txt, _ = tool('list_devices')
check('list_devices mostra pausado', '"pausado": true' in txt, txt)
err, txt, _ = tool('read_file', path='docs/notas.txt')
check('sem aparelho escolhido, avisa que está pausado', err and 'pausado' in txt, txt)
s, _, b = req(adm, 'POST', f'/painel/dispositivos/{dev["id"]}/religar', {'_csrf': pc}, J)
err, txt, _ = tool('read_file', path='docs/notas.txt')
check('religar devolve o acesso', not err and 'ACME' in txt, txt)
s, _, b = req(adm, 'POST', '/painel/dispositivos/pausar-todos', {'_csrf': pc}, J)
check('pausar todos', s == 200 and json.loads(b).get('changed') == 1, b)
err, txt, _ = tool('read_file', path='docs/notas.txt')
check('pausar todos recusa a IA', err and 'pausado' in txt, txt)
s, _, b = req(adm, 'POST', '/painel/dispositivos/religar-todos', {'_csrf': pc}, J)
err, txt, _ = tool('read_file', path='docs/notas.txt')
check('religar todos', not err and 'ACME' in txt, txt)
s, _, b = req(adm, 'POST', '/painel/dispositivos/permissoes-todos', {'_csrf': pc, 'preset': 'leitura'}, J)
r = json.loads(b)
check('preset em todos pula app antigo e diz qual', s == 200 and r.get('ok') and r.get('applied') == 0 and r.get('skipped') == ['PC-Teste'], b)
s, _, b = req(adm, 'POST', '/painel/dispositivos/permissoes-todos', {'_csrf': pc, 'preset': 'nada'}, J)
check('preset desconhecido recusado', not json.loads(b).get('ok'), b)
s, _, b = req(adm, 'POST', '/painel/dispositivos/permissoes-todos', {'_csrf': pc, 'preset': 'padrao'}, J)
s, _, b = req(adm, 'POST', f'/painel/dispositivos/{dev["id"]}/tipo', {'_csrf': pc, 'tipo': 'server'}, J)
s, _, b = req(adm, 'GET', '/painel/dispositivos.json')
check('trocar tipo do aparelho', json.loads(b)[0].get('kind') == 'server', b)

# --- privacy: the activity log keeps the kind of action only, never paths, commands or search text ---
s, _, page = req(adm, 'GET', '/painel')
check('atividade mostra o tipo de ação', 'leu um arquivo' in page and 'rodou um comando' in page, '')
check('atividade não guarda caminhos, buscas nem comandos', not any(x in page for x in ('docs/notas.txt', 'rel.md', 'oi-do-drippy', '*.png')), '')
s, _, page = req(adm, 'POST', '/painel/atividade/apagar', {'_csrf': csrf_of(page)})
s, _, page = req(adm, 'GET', '/painel')
check('apagar histórico', 'Histórico apagado' in page and 'leu um arquivo' not in page, '')

# --- second user isolation ---
s, _, page = req(adm, 'GET', '/admin')
s, h, page = req(adm, 'POST', '/admin/convites', {'_csrf': csrf_of(page), 'nota': 'teste', 'usos': '1'})
s, _, page = req(adm, 'GET', '/admin')
inv = re.search(r'convite=([A-Z2-9]{4}-[A-Z2-9]{4})', page)
check('convite gerado', inv is not None, page[:200])
u2 = browser()
s, _, page = req(u2, 'POST', '/criar-conta', {'convite': 'ERRADO', 'nome': 'Ana', 'email': 'ana@test.local', 'senha': 'senhaforte123', 'termos': '1', 'nascimento': '1990-05-10', 'maior': '1'})
check('convite errado recusado', s == 400, s)
ANA = {'convite': inv.group(1), 'nome': 'Ana', 'email': 'ana@test.local', 'senha': 'senhaforte123'}
kid = time.strftime('%Y-%m-%d', time.localtime(time.time() - 15 * 365.25 * 86400))
s, _, page = req(u2, 'POST', '/criar-conta', {**ANA, 'termos': '1', 'nascimento': kid, 'maior': '1'})
check('menor de 18 não cria conta', s == 400 and 'maiores de 18' in page, s)
s, _, page = req(u2, 'POST', '/criar-conta', {**ANA, 'termos': '1', 'nascimento': '1990-05-10'})
check('sem marcar a declaração não cria conta', s == 400 and '18 anos ou mais' in page, s)
s, _, _ = req(u2, 'POST', '/criar-conta', {**ANA, 'termos': '1', 'nascimento': '1990-05-10', 'maior': '1'})
check('cadastro com convite', s == 303, s)
s, _, page = req(u2, 'GET', '/painel')
s, _, page = req(u2, 'POST', '/painel/tokens', {'_csrf': csrf_of(page), 'nome': 'cli'})
s, _, page = req(u2, 'GET', '/painel')
pat = re.search(r'(drp_[A-Za-z0-9_-]{30,})', page).group(1)
err, txt, _ = tool('list_devices', token=pat)
check('token de API funciona', not err and 'Nenhum computador' in txt, txt)
err, txt, _ = tool('list_directory', token=pat, device='PC-Teste', path='.')
check('usuário B não acessa PC do usuário A', err and 'docs/' not in txt, txt)
s, _, page = req(u2, 'GET', '/painel')
s, _, b = req(u2, 'POST', f'/painel/dispositivos/{dev["id"]}/pausar', {'_csrf': csrf_of(page)}, J)
check('usuário B não pausa PC do usuário A', s == 404, s)
err, txt, _ = tool('list_devices')
check('PC do usuário A continua ligado', '"pausado": false' in txt, txt)
s, _, page = req(u2, 'GET', '/admin')
check('usuário comum não vê admin', s == 404, s)
s, _, _ = req(u2, 'POST', '/painel/tokens', {'_csrf': 'falso', 'nome': 'x'})
check('CSRF falso recusado', s == 403, s)
# --- delete account: everything goes, and the login stops working ---
s, _, page = req(u2, 'GET', '/painel')
check('painel mostra Apagar minha conta', 'Apagar minha conta' in page, '')
s, _, page = req(u2, 'POST', '/painel/conta/apagar', {'_csrf': csrf_of(page), 'senha': 'errada'})
s, _, page = req(u2, 'GET', '/painel')
check('senha errada não apaga a conta', s == 200 and 'não foi apagada' in page, s)
s, _, page = req(u2, 'POST', '/painel/conta/apagar', {'_csrf': csrf_of(page), 'senha': 'senhaforte123'})
check('conta apagada', 'Conta apagada' in page, page[:200])
err, txt, _ = tool('list_devices', token=pat)
check('chave da conta apagada para de funcionar', err or 'Nenhum' not in txt, txt)
s, _, _ = req(browser(), 'POST', '/entrar', {'email': 'ana@test.local', 'senha': 'senhaforte123'})
check('conta apagada não entra mais', s != 303, s)

# --- revoke ---
s, _, page = req(adm, 'GET', '/painel')
m = re.search(r'/painel/conexoes/([^/]+)/revogar', page)
req(adm, 'POST', f'/painel/conexoes/{m.group(1)}/revogar', {'_csrf': csrf_of(page)})
s, r = mcp('tools/list')
check('revogar conexão derruba o token', s == 401, s)
s, _, page = req(adm, 'GET', '/painel')
did = re.search(r'/painel/dispositivos/([0-9a-f-]{36})/remover', page).group(1)
while not events.empty():
    events.get_nowait()
req(adm, 'POST', f'/painel/dispositivos/{did}/remover', {'_csrf': csrf_of(page)})
got = None
for _ in range(40):
    try:
        k, msg = events.get(timeout=1)
        if k == 'revoked':
            got = k; break
    except queue.Empty:
        pass
check('remover computador desconecta o app', got == 'revoked', got)
agent.stop()
print(f'\n{"TUDO OK" if not fails else str(fails) + " FALHA(S)"}')
sys.exit(1 if fails else 0)
