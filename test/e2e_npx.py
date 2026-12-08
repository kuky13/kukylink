"""End-to-end test of the npx agent: install via tarball URL, pair, background daemon, tools, web approval.
Usage: python3 test/e2e_npx.py BASE ADMIN_EMAIL ADMIN_PASSWORD"""
import json, os, pathlib, re, subprocess, sys, tempfile, threading, time, urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from e2e_lib import browser, req, csrf_of, check, fails  # noqa: E402

BASE, EMAIL, PW = sys.argv[1:4]
home = pathlib.Path(tempfile.mkdtemp(prefix='drippy-home-'))
ws = pathlib.Path(tempfile.mkdtemp(prefix='drippy-pasta-'))
(ws / 'nota.txt').write_text('olá do npx\n', encoding='utf-8')
env = {**os.environ, 'DRIPPY_HOME': str(home), 'DRIPPY_NO_SERVICE': '1', 'DRIPPY_NO_BROWSER': '1', 'NO_COLOR': '1'}
NPX = ['npx', '-y', '--allow-remote=all', f'{BASE}/drippy.tgz']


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
check('instalou cópia permanente', (home / 'app' / 'drippy.mjs').exists())
st = drippy('status')
check('status mostra conectado', 'Conectado' in st, st)

# 2. tools through MCP with an API token
s, _, page = req(BASE, adm, 'GET', '/painel')
check('painel mostra app node', '-node' in page, '')
s, _, page = req(BASE, adm, 'POST', '/painel/tokens', {'_csrf': csrf_of(page), 'nome': 'npx-test'})
s, _, page = req(BASE, adm, 'GET', '/painel')
TOKEN = re.search(r'(drp_[A-Za-z0-9_-]{30,})', page).group(1)
CSRF = csrf_of(page)
mid = 0


def tool(name, **args):
    global mid
    mid += 1
    s, _, b = req(BASE, browser(), 'POST', '/mcp', {'jsonrpc': '2.0', 'id': mid, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}},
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

# 3. run_command waits for approval in the dashboard
result = {}
th = threading.Thread(target=lambda: result.update(zip(('err', 'txt'), tool('run_command', command='echo aprovado-no-painel'))))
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

th = threading.Thread(target=lambda: result.update(zip(('err', 'txt'), tool('run_command', command='echo nao-devia'))))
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
s, _, _ = req(BASE, browser(), 'POST', '/painel/aprovacoes/x', {'_csrf': 'x', 'decisao': 'aprovar'})
check('aprovação exige login', s in (303, 403), s)

# 4. permission toggle and stop
out = drippy('edicao', 'off')
check('edicao off', 'desligado' in out, out)
time.sleep(27)
err, txt = tool('write_file', path='x.txt', content='x')
check('servidor vê edição desligada', err and 'não permite editar' in txt, txt)
out = drippy('stop')
time.sleep(1)
st = drippy('status')
check('stop para o agente', 'Parado' in st, st)
out = drippy('start')
check('start reconecta', 'Conectado' in out, out)
out = drippy('desinstalar')
check('desinstalar', 'removido' in out and not (home / 'app').exists(), out)

print('\nTUDO OK' if not fails() else f'\n{fails()} FALHA(S)')
sys.exit(1 if fails() else 0)
