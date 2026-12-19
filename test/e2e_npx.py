"""End-to-end test of the npx agent: install via tarball URL, pair, background daemon, tools, web approval.
Usage: python3 test/e2e_npx.py BASE ADMIN_EMAIL ADMIN_PASSWORD"""
import json, os, pathlib, re, subprocess, sys, tempfile, threading, time, urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from e2e_lib import browser, req, csrf_of, check, fails  # noqa: E402

BASE, EMAIL, PW = sys.argv[1:4]
home = pathlib.Path(tempfile.mkdtemp(prefix='kl-home-'))
ws = pathlib.Path(tempfile.mkdtemp(prefix='kl-pasta-'))
(ws / 'nota.txt').write_text('olá do npx\n', encoding='utf-8')
(ws / '.env').write_text('SENHA_SECRETA=xyz123\n')
(ws / 'chaves').mkdir()
(ws / 'chaves' / 'id_ed25519').write_text('SENHA_SECRETA chave\n')
env = {**os.environ, 'KUKYLINK_HOME': str(home), 'KUKYLINK_NO_SERVICE': '1', 'KUKYLINK_NO_BROWSER': '1', 'NO_COLOR': '1'}
# KUKYLINK_AGENT_BIN runs the same test against another agent build (the native Rust one) instead of the npx agent.
AGENT_BIN = os.environ.get('KUKYLINK_AGENT_BIN')
NPX = [AGENT_BIN] if AGENT_BIN else ['npx', '-y', '--allow-remote=all', f'{BASE}/kukylink.tgz?t={int(time.time())}']


def drippy(*args, timeout=60):
    return subprocess.run(NPX + list(args) + ['--servidor', BASE] if args and args[0] == 'remote' else NPX + list(args),
                          env=env, capture_output=True, text=True, timeout=timeout).stdout


adm = browser()
s, _, _ = req(BASE, adm, 'POST', '/entrar', {'email': EMAIL, 'senha': PW, 'voltar': '/painel'})
check('login admin', s == 303, s)

# 1. install: read the pairing code from the live output, approve it on the site
p = subprocess.Popen(NPX + ['--servidor', BASE, '--pasta', str(ws)], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
lines, code = [], None
t0 = time.time()
while time.time() - t0 < 90 and code is None:
    line = p.stdout.readline()
    if not line:
        break
    lines.append(line)
    m = re.search(r'\b([A-Z2-9]{4}-[A-Z2-9]{4})\b', line)
    if m:
        code = m.group(1)
check('npx mostra código de pareamento', code is not None, ''.join(lines))
s, _, page = req(BASE, adm, 'GET', '/parear?codigo=' + code)
s, _, page = req(BASE, adm, 'POST', '/parear', {'_csrf': csrf_of(page), 'codigo': code, 'acao': 'aprovar'})
check('aprovado no site', 'foi conectado' in page, page[:200])
rest = p.communicate(timeout=60)[0]
check('npx termina dizendo Conectado', 'Conectado!' in rest, rest)
check('instalou cópia permanente', (home / 'bin' / 'kukylink').exists() if AGENT_BIN else (home / 'app' / 'kukylink.mjs').exists())
st = drippy('status')
check('status mostra conectado', 'Conectado' in st, st)

# 2. tools through MCP with an API token
s, _, page = req(BASE, adm, 'GET', '/painel')
check('painel mostra versão do app', 'app v' in page, '')
s, _, page = req(BASE, adm, 'POST', '/painel/tokens', {'_csrf': csrf_of(page), 'nome': 'npx-test'})
s, _, page = req(BASE, adm, 'GET', '/painel')
TOKEN = re.search(r'(drp_[A-Za-z0-9_-]{30,})', page).group(1)
CSRF = csrf_of(page)
mid = 0


def tool(name, _ep='/mcp', **args):
    global mid
    mid += 1
    s, _, b = req(BASE, browser(), 'POST', _ep, {'jsonrpc': '2.0', 'id': mid, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}},
                  {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/json, text/event-stream'}, form=False)
    r = json.loads(b)['result']
    c = r['content'][0]
    return r.get('isError', False), c.get('text', '')


err, txt = tool('list_directory', path='.')
check('list_directory via agente npx', not err and 'nota.txt' in txt, txt)
err, txt = tool('read_file', path='nota.txt')
check('read_file', 'olá do npx' in txt, txt)
err, txt = tool('write_file', path='sub/novo.md', content='oi')
check('write_file (edição ligada por padrão)', not err and (ws / 'sub' / 'novo.md').read_text() == 'oi', txt)
err, txt = tool('read_file', path='../' + home.name + '/config.json')
check('não sai da pasta', err and 'fora da pasta' in txt, txt)

def tools_at(ep):
    s, _, b = req(BASE, browser(), 'POST', ep, {'jsonrpc': '2.0', 'id': 99, 'method': 'tools/list'},
                  {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/json, text/event-stream'}, form=False)
    return {t['name']: t for t in json.loads(b)['result']['tools']}


pub, adv = tools_at('/mcp'), tools_at('/mcp/avancado')
check('/mcp público não tem run_command', 'run_command' not in pub and 'read_file' in pub, list(pub))
check('/mcp/avancado tem run_command', 'run_command' in adv, list(adv))
check('toda ferramenta tem as 3 anotações explícitas', all(all(k in t.get('annotations', {}) for k in ('readOnlyHint', 'destructiveHint', 'openWorldHint')) for t in pub.values()), '')
check('write_file marcado destrutivo', pub['write_file']['annotations']['destructiveHint'] is True and pub['read_file']['annotations']['readOnlyHint'] is True)
err, txt = tool('read_file', path='.env')
check('.env é recusado', err and 'segurança' in txt, txt)
err, txt = tool('read_file', path='chaves/id_ed25519')
check('chave SSH é recusada', err and 'segurança' in txt, txt)
err, txt = tool('grep', query='SENHA_SECRETA')
check('grep não vasculha arquivos secretos', 'xyz123' not in txt and 'id_ed25519' not in txt, txt)
err, txt = tool('search_files', pattern='*')
check('search_files esconde arquivos secretos', '.env' not in txt and 'id_ed25519' not in txt and 'nota.txt' in txt, txt)
err, txt = tool('run_command', command='echo oi')
check('run_command não existe em /mcp', err, txt)

# 3. run_command waits for approval in the dashboard
result = {}
th = threading.Thread(target=lambda: result.update(zip(('err', 'txt'), tool('run_command', '/mcp/avancado', command='echo aprovado-no-painel'))))
th.start()
pending = []
for _ in range(30):
    s, _, b = req(BASE, adm, 'GET', '/painel/aprovacoes.json')
    pending = json.loads(b)
    if pending:
        break
    time.sleep(0.5)
check('comando aparece para aprovação no painel', pending and pending[0]['command'] == 'echo aprovado-no-painel', pending)
s, _, b = req(BASE, adm, 'POST', '/painel/aprovacoes/' + pending[0]['id'], {'_csrf': CSRF, 'decisao': 'aprovar'})
th.join(60)
check('comando roda depois de aprovado', not result.get('err') and 'aprovado-no-painel' in result.get('txt', ''), result)

th = threading.Thread(target=lambda: result.update(zip(('err', 'txt'), tool('run_command', '/mcp/avancado', command='echo nao-devia'))))
th.start()
for _ in range(30):
    s, _, b = req(BASE, adm, 'GET', '/painel/aprovacoes.json')
    pending = json.loads(b)
    if pending:
        break
    time.sleep(0.5)
req(BASE, adm, 'POST', '/painel/aprovacoes/' + pending[0]['id'], {'_csrf': CSRF, 'decisao': 'recusar'})
th.join(30)
check('comando recusado não roda', result.get('err') and 'recusou' in result.get('txt', ''), result)
th = threading.Thread(target=lambda: result.update(zip(('err', 'txt'), tool('run_command', '/mcp/avancado', command='echo libera-tudo'))))
th.start()
for _ in range(30):
    pending = json.loads(req(BASE, adm, 'GET', '/painel/aprovacoes.json')[2])
    if pending:
        break
    time.sleep(0.5)
req(BASE, adm, 'POST', '/painel/aprovacoes/' + pending[0]['id'], {'_csrf': CSRF, 'decisao': 'sempre', 'prazo': '1a'})
th.join(60)
check('"aprovar este e os próximos" roda o comando', not result.get('err') and 'libera-tudo' in result.get('txt', ''), result)
err, txt = tool('run_command', '/mcp/avancado', command='echo sem-perguntar')
check('próximo comando roda sem pedir aprovação', not err and 'sem-perguntar' in txt, txt)
pg = req(BASE, adm, 'GET', '/painel')[2]
check('painel mostra a liberação de 1 ano com a data', 'Voltar a pedir aprovação' in pg and re.search(r'até \d\d/\d\d/20\d\d', pg), '')
dev_id = json.loads(tool('list_devices')[1])[0]['id']
req(BASE, adm, 'POST', f'/painel/dispositivos/{dev_id}/comandos/encerrar', {'_csrf': CSRF})
th = threading.Thread(target=lambda: result.update(zip(('err', 'txt'), tool('run_command', '/mcp/avancado', command='echo voltou-a-pedir'))))
th.start()
for _ in range(30):
    pending = json.loads(req(BASE, adm, 'GET', '/painel/aprovacoes.json')[2])
    if pending:
        break
    time.sleep(0.5)
check('depois de encerrar volta a pedir aprovação', pending and pending[0]['command'] == 'echo voltou-a-pedir', pending)
req(BASE, adm, 'POST', '/painel/aprovacoes/' + pending[0]['id'], {'_csrf': CSRF, 'decisao': 'recusar'})
th.join(30)
s, _, _ = req(BASE, browser(), 'POST', '/painel/aprovacoes/x', {'_csrf': 'x', 'decisao': 'aprovar'})
check('aprovação exige login', s in (303, 403), s)

# 4. permission toggle and stop
fora = pathlib.Path(tempfile.mkdtemp(prefix='kl-fora-'))
(fora / 'longe.txt').write_text('fora da pasta\n')
(fora / '.env').write_text('SEGREDO=1\n')
check('/mcp público também tem modo admin', 'start_admin_mode' in pub and 'admin' in pub['read_file']['inputSchema']['properties'], '')
check('/mcp/avancado tem modo admin', 'start_admin_mode' in adv and 'admin' in adv['read_file']['inputSchema']['properties'], '')
err, txt = tool('read_file', path=str(fora / 'longe.txt'), admin=True)
check('admin vem com aprovação por padrão', err and 'start_admin_mode' in txt, txt)
out = drippy('admin', 'off')
check('admin off', 'desligado' in out, out)
out = drippy('edicao', 'off')
check('edicao off', 'desligado' in out, out)
out = drippy('admin', 'on')
check('admin on', 'aprovada no painel' in out, out)
time.sleep(27)
err, txt = tool('write_file', path='x.txt', content='x')
check('servidor vê edição desligada', err and 'não permite editar' in txt, txt)
err, txt = tool('read_file', '/mcp/avancado', path=str(fora / 'longe.txt'))
check('sem admin não lê fora da pasta', err, txt)
err, txt = tool('read_file', '/mcp/avancado', path=str(fora / 'longe.txt'), admin=True)
check('admin sem sessão aprovada é recusado', err and 'start_admin_mode' in txt, txt)

def ask_admin(decision):
    res = {}
    th = threading.Thread(target=lambda: res.update(zip(('err', 'txt'), tool('start_admin_mode', '/mcp/avancado', reason='organizar a pasta Downloads'))))
    th.start()
    pend = []
    for _ in range(30):
        pend = [a for a in json.loads(req(BASE, adm, 'GET', '/painel/aprovacoes.json')[2]) if a.get('kind') == 'admin']
        if pend: break
        time.sleep(0.5)
    check('pedido de modo admin aparece no painel', pend and pend[0]['reason'] == 'organizar a pasta Downloads', pend)
    req(BASE, adm, 'POST', '/painel/aprovacoes/' + pend[0]['id'], {'_csrf': CSRF, 'decisao': decision})
    th.join(30)
    return res

r = ask_admin('recusar')
check('modo admin recusado', r.get('err') and 'recusou' in r.get('txt', ''), r)
r = ask_admin('aprovar')
check('modo admin aprovado', not r.get('err') and '30 minutos' in r.get('txt', ''), r)
err, txt = tool('read_file', '/mcp/avancado', path=str(fora / 'longe.txt'), admin=True)
check('admin lê fora da pasta', not err and 'fora da pasta' in txt, txt)
err, txt = tool('read_file', path=str(fora / 'longe.txt'), admin=True)
check('admin também no /mcp público', not err and 'fora da pasta' in txt, txt)
err, txt = tool('write_file', '/mcp/avancado', path=str(fora / 'novo.txt'), content='admin', admin=True)
check('admin escreve fora da pasta (mesmo com edição desligada)', not err and (fora / 'novo.txt').read_text() == 'admin', txt)
err, txt = tool('run_command', '/mcp/avancado', command='echo admin-sem-aprovacao', cwd=str(fora), admin=True)
check('admin roda comando sem aprovar cada um', not err and 'admin-sem-aprovacao' in txt, txt)
err, txt = tool('read_file', '/mcp/avancado', path=str(fora / '.env'), admin=True)
check('admin ainda recusa credenciais', err and 'segurança' in txt, txt)
err, txt = tool('delete_path', '/mcp/avancado', path=str(fora / 'novo.txt'), admin=True)
check('admin apaga para a lixeira', not err and not (fora / 'novo.txt').exists(), txt)
err, txt = tool('delete_path', '/mcp/avancado', path='/', admin=True)
check('admin nunca apaga a raiz do disco', err, txt)
s, _, page = req(BASE, adm, 'GET', '/painel')
check('painel mostra modo admin ativo', 'modo admin ativo' in page and 'Encerrar modo admin' in page, '')
err, txt = tool('end_admin_mode', '/mcp/avancado')
check('end_admin_mode', not err and 'encerrado' in txt, txt)
err, txt = tool('read_file', '/mcp/avancado', path=str(fora / 'longe.txt'), admin=True)
check('depois de encerrar, admin volta a pedir aprovação', err and 'start_admin_mode' in txt, txt)
out = drippy('admin', 'sempre')
check('admin sempre avisa do risco', 'Atenção' in out, out)
time.sleep(27)
err, txt = tool('read_file', '/mcp/avancado', path=str(fora / 'longe.txt'), admin=True)
check('admin sempre: sem pedir aprovação', not err and 'fora da pasta' in txt, txt)
drippy('admin', 'on')
time.sleep(27)  # the terminal change reaches the server

# 4b. permissions from the website and from the terminal
conf_file = home / 'config.json'
dev_id = json.loads(tool('list_devices')[1])[0]['id']
s, _, page = req(BASE, adm, 'GET', '/painel')
check('painel tem "Sempre permitir tudo"', 'Sempre permitir tudo' in page and 'Salvar permissões' in page, '')
req(BASE, adm, 'POST', f'/painel/dispositivos/{dev_id}/permissoes', {'_csrf': CSRF, 'preset': 'tudo'})
got = {}
for _ in range(30):
    got = json.loads(conf_file.read_text())
    if got.get('command_approval') == 'always': break
    time.sleep(0.5)
check('site liberou tudo no computador em segundos', got.get('command_approval') == 'always' and got.get('admin') == 'always' and got.get('allow_write'), got)
time.sleep(2)
err, txt = tool('run_command', '/mcp/avancado', command='echo sem-aprovacao-pelo-site')
check('comando roda sem aprovação depois de "tudo"', not err and 'sem-aprovacao-pelo-site' in txt, txt)
err, txt = tool('read_file', '/mcp/avancado', path=str(fora / 'longe.txt'), admin=True)
check('admin sem pedir depois de "tudo"', not err and 'fora da pasta' in txt, txt)
check('painel mostra comandos sem aprovação', 'comandos sem aprovação' in req(BASE, adm, 'GET', '/painel')[2], '')
st = drippy('status')
check('terminal mostra o que o site mudou', 'sempre permitir' in st and 'SEMPRE' in st, st)
out = drippy('padrao')
check('padrao no terminal', 'Salvo' in out, out)
time.sleep(27)
check('site vê o padrão escolhido no terminal', 'comandos com aprovação' in req(BASE, adm, 'GET', '/painel')[2], '')
res = {}
th = threading.Thread(target=lambda: res.update(zip(('err', 'txt'), tool('run_command', '/mcp/avancado', command='echo pede-de-novo'))))
th.start()
pend = []
for _ in range(30):
    pend = [a for a in json.loads(req(BASE, adm, 'GET', '/painel/aprovacoes.json')[2]) if a.get('kind') == 'command']
    if pend: break
    time.sleep(0.5)
check('depois do padrão o comando volta a pedir aprovação', pend and pend[0]['command'] == 'echo pede-de-novo', pend)
if pend: req(BASE, adm, 'POST', '/painel/aprovacoes/' + pend[0]['id'], {'_csrf': CSRF, 'decisao': 'recusar'})
th.join(30)
out = drippy('site', 'off')
time.sleep(27)
req(BASE, adm, 'POST', f'/painel/dispositivos/{dev_id}/permissoes', {'_csrf': CSRF, 'preset': 'tudo'})
time.sleep(5)
check('com "site off" o site não muda o computador', json.loads(conf_file.read_text()).get('command_approval') == 'ask', conf_file.read_text())
drippy('site', 'on')
drippy('admin', 'on')
out = drippy('stop')
time.sleep(1)
st = drippy('status')
check('stop para o agente', 'Parado' in st, st)
out = drippy('start')
check('start reconecta', 'Conectado' in out, out)
# 3. the AI living on this computer: full-access key from pairing, CLI commands, no approval
conf = json.loads((home / 'config.json').read_text())
check('pareamento entregou a chave da IA', str(conf.get('ai_token', '')).startswith('dka_'), list(conf))
launcher = home / 'bin' / 'kukylink'
check('instalou o comando kukylink', launcher.exists())
K = lambda *a, t=120: subprocess.run([str(launcher), *a], env=env, capture_output=True, text=True, timeout=t)
r = K('computadores')
check('IA local lista os computadores', '"online": true' in r.stdout and conf['name'] in r.stdout, r.stdout + r.stderr)
r = K('chamar', 'read_file', json.dumps({'device': conf['name'], 'path': 'nota.txt'}))
check('IA local lê arquivo', 'olá do npx' in r.stdout, r.stdout + r.stderr)
drippy('edicao', 'on'); time.sleep(2)
r = K('rodar', conf['name'], 'echo ia-total-sem-aprovacao')
check('IA local roda comando sem aprovação', 'ia-total-sem-aprovacao' in r.stdout, r.stdout + r.stderr)
r = K('chamar', 'read_file', json.dumps({'device': conf['name'], 'path': str(fora / 'longe.txt'), 'admin': True}))
check('IA local (acesso total) usa admin sem pedir', 'fora da pasta' in r.stdout, r.stdout + r.stderr)
r = K('ferramentas')
check('IA local vê run_command', 'run_command' in r.stdout, r.stdout[:300])
s, _, page = req(BASE, adm, 'GET', '/painel')
check('painel mostra chave com acesso total', 'acesso total' in page, '')
r = subprocess.run([str(launcher), 'mcp'], env=env, input=json.dumps({'jsonrpc': '2.0', 'id': 7, 'method': 'tools/list', 'params': {}}) + '\n', capture_output=True, text=True, timeout=60)
check('ponte MCP stdio responde', '"id":7' in r.stdout.replace(' ', '') and 'list_devices' in r.stdout, r.stdout[:300] + r.stderr)
# agent paired before AI keys existed: one more approval adds only the key, same computer
devs_before = page.count('class="dev"')
conf.pop('ai_token'); (home / 'config.json').write_text(json.dumps(conf))
p = subprocess.Popen(NPX + ['--servidor', BASE], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
code = None
while code is None:
    line = p.stdout.readline()
    if not line: break
    m = re.search(r'\b([A-Z2-9]{4}-[A-Z2-9]{4})\b', line)
    if m: code = m.group(1)
s, _, page = req(BASE, adm, 'GET', '/parear?codigo=' + code)
check('liberar IA mostra o mesmo computador', conf['name'] in page and 'acesso total' in page, '')
s, _, page = req(BASE, adm, 'POST', '/parear', {'_csrf': csrf_of(page), 'codigo': code, 'acao': 'aprovar'})
p.communicate(timeout=60)
conf2 = json.loads((home / 'config.json').read_text())
check('IA liberada sem novo computador', conf2.get('ai_token', '').startswith('dka_') and conf2['token'] == conf['token'], '')
s, _, page = req(BASE, adm, 'GET', '/painel')
check('nenhum computador duplicado', page.count('class="dev"') == devs_before, (devs_before, page.count('class="dev"')))
r = K('computadores')
check('chave nova funciona', conf['name'] in r.stdout, r.stdout + r.stderr)
out = drippy('desinstalar')
check('desinstalar', 'removido' in out and not (home / 'app').exists(), out)

print('\nTUDO OK' if not fails() else f'\n{fails()} FALHA(S)')
sys.exit(1 if fails() else 0)
