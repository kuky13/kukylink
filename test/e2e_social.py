"""End-to-end test of the easy logins (Google, Discord, code by WhatsApp/Discord) and of security notices
per channel. Needs test/mock_providers.py running and the server started with:
  KUKYLINK_SIGNUP=open KUKYLINK_GOOGLE_BASE=$M/g KUKYLINK_DISCORD_BASE=$M/d KUKYLINK_WA_URL=$M/wa KUKYLINK_DC_URL=$M/dc
  KUKYLINK_WA_TOKEN_FILE=$TOKEN KUKYLINK_DC_TOKEN_FILE=$TOKEN   (M = http://127.0.0.1:MOCKPORT)
Usage: python3 test/e2e_social.py BASE ADMIN_EMAIL ADMIN_PASSWORD MOCK_URL SMTP_PORT MAILBOX_FILE (test/smtp_sink.py)"""
import base64, email, hashlib, hmac, html, json, os, re, struct, sys, time, urllib.parse, urllib.request
from email import policy
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_lib import browser, req, csrf_of, check, fails

BASE, AEMAIL, APW, MOCK, SMTP_PORT, BOX = sys.argv[1:7]


def mail_code(to, after=0):
    for _ in range(40):
        try:
            ms = [json.loads(l) for l in open(BOX)][after:]
        except FileNotFoundError:
            ms = []
        for j in reversed(ms):
            m = email.message_from_string(j['data'].replace('\r\n', '\n'), policy=policy.default)
            body = str(m['subject']) + '\n' + m.get_body().get_content()
            if to in j['to'] and 'seu código' in body:
                return re.search(r'\b(\d{6})\b', body).group(1)
        time.sleep(0.25)
    return None


def nmail():
    try:
        return sum(1 for _ in open(BOX))
    except FileNotFoundError:
        return 0



def mock(path, data=None):
    r = urllib.request.Request(MOCK + path, data=json.dumps(data).encode() if data is not None else None,
                               headers={'Content-Type': 'application/json'}, method='POST' if data is not None else 'GET')
    return json.loads(urllib.request.urlopen(r, timeout=10).read() or b'{}')


def sent(kind, after=0):
    return [e for e in mock('/_log')[after:] if e['kind'] == kind]


def nlog():
    return len(mock('/_log'))


def totp(secret):
    key = base64.b32decode(secret.replace(' ', '') + '=' * (-len(secret.replace(' ', '')) % 8))
    h = hmac.new(key, struct.pack('>Q', int(time.time() // 30)), hashlib.sha1).digest()
    o = h[-1] & 15
    return str((struct.unpack('>I', h[o:o + 4])[0] & 0x7fffffff) % 1000000).zfill(6)


def social(b, p, profile, path=None):
    """Runs the whole OAuth dance through the fake provider. Returns (status, location) of the callback."""
    mock('/_set', {'p': p[0], 'profile': profile})
    s, h, _ = req(BASE, b, 'GET', path or f'/entrar/{"google" if p[0] == "g" else "discord"}')
    if s != 303:
        return s, None
    s, h2, _ = req('', b, 'GET', h['Location'])  # the provider sends the browser back with ?code&state
    cb = h2['Location']
    s, h3, body = req('', b, 'GET', cb)
    return s, h3.get('Location') if s in (302, 303) else body


def login_pw(b, email, pw):
    s, h, _ = req(BASE, b, 'POST', '/entrar', {'email': email, 'senha': pw})
    return s, h.get('Location')


def page(b, path):
    return req(BASE, b, 'GET', path)[2]


def post(b, path, data, csrf_from='/painel'):
    c = csrf_of(page(b, csrf_from))
    return req(BASE, b, 'POST', path, {**data, '_csrf': c})


# ---------- before configuration: no easy-login buttons ----------
anon = browser()
p = page(anon, '/entrar')
check('sem configuração: login só com e-mail', 'class="socials"' not in p or '/entrar/google' not in p, p[:200])

# ---------- admin configures Google and Discord ----------
adm = browser()
check('admin entra', login_pw(adm, AEMAIL, APW)[0] == 303)
s, h, _ = post(adm, '/admin/canais', {'secao': 'google', 'google_client_id': 'gid.apps.test', 'google_client_secret': 'gsecret'}, '/admin/canais')
check('admin salva Google', s == 303 and 'salvo' in h['Location'], h.get('Location'))
s, h, _ = post(adm, '/admin/canais', {'secao': 'discord', 'discord_client_id': '123456789012345678', 'discord_client_secret': 'dsecret',
                                      'discord_bot_token': 'x' * 70, 'discord_guild_id': '999999999999999999'}, '/admin/canais')
check('admin salva Discord', s == 303, h.get('Location'))
cfg = [e for e in mock('/_log') if e['kind'] == '/dc/config']
check('token do bot chega ao serviço do bot', cfg and cfg[-1]['body'].get('token') == 'x' * 70 and cfg[-1]['body'].get('guild') == '999999999999999999', cfg)
s, h, _ = post(adm, '/admin/canais', {'smtp_host': '127.0.0.1', 'smtp_port': SMTP_PORT, 'smtp_user': 'kukylink@test.local', 'smtp_pass': 'x', 'smtp_from': 'Kukylink <kukylink@test.local>'}, '/admin/canais')
check('admin liga o e-mail (SMTP de teste)', s == 303)
ap = page(adm, '/admin/canais')
check('página de canais mostra Google ligado e bot online', 'Entrar com Google' in ap and 'bot online' in ap, ap[:300])
check('segredos não aparecem na página', 'gsecret' not in ap and 'dsecret' not in ap and 'x' * 70 not in ap)
time.sleep(0.5)
p = page(anon, '/entrar')
check('login mostra Google, Discord e código', all(x in p for x in ['/entrar/google', '/entrar/discord', '/entrar/codigo', 'Entrar só com código']), p[:400])
check('logos nos botões', p.count('class="logo"') >= 4)
check('cadastro mostra Google e Discord', '/entrar/google' in page(anon, '/criar-conta'))

# ---------- new account with Google ----------
ana = browser()
s, loc = social(ana, 'g', {'sub': 'g-ana', 'email': 'ana@x.test', 'email_verified': True, 'name': 'Ana Teste'})
check('Google cria conta nova', s == 303 and loc == '/painel/seguranca?m=novo', (s, loc))
auth = [e for e in mock('/_log') if e['kind'] == 'auth' and e['p'] == 'g'][-1]['q']
check('Google: PKCE, escopo e state', auth.get('code_challenge_method') == 'S256' and 'email' in auth.get('scope', '') and len(auth.get('state', '')) > 20, auth)
s, h, _ = req(BASE, ana, 'GET', '/painel/seguranca?m=novo')
check('conta nova pelo Google pede a idade antes', s == 303 and h['Location'].startswith('/idade'), (s, h.get('Location')))


def confirm_age(b):
    ip = page(b, '/idade')
    return req(BASE, b, 'POST', '/idade', {'_csrf': csrf_of(ip), 'nascimento': '1992-03-04', 'maior': '1'})


s, h, _ = confirm_age(ana)
check('confirmar a idade libera o painel', s == 303 and h['Location'] == '/painel', h.get('Location'))
sp = page(ana, '/painel/seguranca')
check('página Segurança: formas de entrar e avisos', 'Formas de entrar' in sp and 'Onde receber avisos' in sp and 'ana@x.test' in sp)
check('conta sem senha não pede senha', 'name="senha"' not in sp.split('id="avisos"')[0].split('id="entrar"')[1] if 'id="entrar"' in sp else False)

# state from another browser is refused
evil = browser()
mock('/_set', {'p': 'g', 'profile': {'sub': 'g-ana', 'email': 'ana@x.test', 'email_verified': True}})
s, h, _ = req(BASE, evil, 'GET', '/entrar/google')
s, h2, _ = req('', evil, 'GET', h['Location'])
s, _, _ = req('', browser(), 'GET', h2['Location'])
check('callback em outro navegador é recusado', s == 400, s)

# ---------- existing account linked by the same verified e-mail (Discord) ----------
n0 = nlog()
adm2 = browser()
s, loc = social(adm2, 'd', {'id': '111111111111111111', 'username': 'adminzin', 'global_name': 'Admin', 'email': AEMAIL, 'verified': True})
check('Discord entra na conta existente pelo e-mail', s == 303 and loc == '/painel', (s, loc))
time.sleep(0.8)
check('Discord: entra no servidor do Kukylink (guilds.join)', any(e['body'].get('user') == '111111111111111111' for e in sent('/dc/join', n0)))
check('Discord sem e-mail confirmado não cria conta', social(browser(), 'd', {'id': '333333333333333333', 'username': 'semmail', 'email': 'z@x.test', 'verified': False})[0] == 400)

# ---------- linking from the Security page ----------
s, loc = social(ana, 'd', {'id': '222222222222222222', 'username': 'Ana_DC', 'email': 'outra@x.test', 'verified': True}, '/entrar/discord?ligar=1')
check('Ana liga o Discord pela página Segurança', s == 303 and 'discord-ligado' in loc, (s, loc))
s, body = social(ana, 'd', {'id': '111111111111111111', 'username': 'adminzin', 'email': AEMAIL, 'verified': True}, '/entrar/discord?ligar=1')
check('Discord de outra conta não pode ser ligado', s == 409, s)

# ---------- notice channels ----------
s, h, _ = post(ana, '/painel/seguranca/avisos', {'canal': 'discord'}, '/painel/seguranca')
check('escolhe receber avisos só no Discord', s == 303 and 'avisos-salvos' in h['Location'])
n0 = nlog()
post(ana, '/painel/tokens', {'nome': 'Meu script'})
time.sleep(0.6)
ds = [e['body'] for e in sent('/dc/send', n0)]
check('chave criada: aviso no Discord', any(b.get('kind') == 'notice' and 'chave de acesso' in b.get('title', '') and b.get('user') == '222222222222222222' for b in ds), ds)
check('sem WhatsApp marcado, nada no WhatsApp', not sent('/wa/send', n0))
s, h, _ = post(ana, '/painel/seguranca/avisos', {}, '/painel/seguranca')
check('desmarcar tudo deixa o e-mail', 'avisos-minimo' in h['Location'])

# ---------- login with a code by Discord ----------
b3 = browser()
n0 = nlog()
s, _, p = req(BASE, b3, 'POST', '/entrar/codigo', {'contato': '@ana_dc'})
code = next((e['body'].get('code') for e in sent('/dc/send', n0) if e['body'].get('kind') == 'code'), None)
check('código pelo Discord enviado', s == 200 and code and 'Se esse contato' in p, (s, code))
s, _, _ = req(BASE, b3, 'POST', '/entrar/codigo/confirmar', {'codigo': '000000' if code != '000000' else '111111'})
check('código errado recusado', s == 401)
s, h, _ = req(BASE, b3, 'POST', '/entrar/codigo/confirmar', {'codigo': code})
check('código certo entra', s == 303 and h['Location'] == '/painel', s)
check('sessão aberta com código', 'Sair' in page(b3, '/painel') or 'sair' in page(b3, '/painel'))
nb = browser()
s, _, p = req(BASE, nb, 'POST', '/entrar/codigo', {'contato': '@ninguem_aqui'})
check('contato desconhecido: mesma resposta', s == 200 and 'Se esse contato' in p)
s, _, _ = req(BASE, nb, 'POST', '/entrar/codigo/confirmar', {'codigo': '123456'})
check('contato desconhecido não entra', s == 401)

# ---------- WhatsApp: confirm phone, then login with a code ----------
n0 = nlog()
s, h, _ = post(ana, '/painel/seguranca/telefone', {'telefone': '(11) 91234-5678'}, '/painel/seguranca')
wa = sent('/wa/send', n0)
check('conta sem senha cadastra telefone', s == 303 and wa, (s, h.get('Location')))
c = wa[-1]['body']['card']['code']
s, h, _ = post(ana, '/painel/seguranca/telefone/confirmar', {'codigo': c}, '/painel/seguranca')
check('telefone confirmado', 'telefone-confirmado' in h['Location'])
b4 = browser()
n0 = nlog()
s, _, p = req(BASE, b4, 'POST', '/entrar/codigo', {'contato': '11 91234-5678'})
wa = sent('/wa/send', n0)
check('código pelo WhatsApp enviado', s == 200 and wa and wa[-1]['body']['to'] == '+5511912345678', wa)
s, h, _ = req(BASE, b4, 'POST', '/entrar/codigo/confirmar', {'codigo': wa[-1]['body']['card']['code']})
check('entra com código do WhatsApp', s == 303)

# ---------- WhatsApp + e-mail notices (default for new accounts) ----------
post(ana, '/painel/seguranca/avisos', {'canal': ['email', 'whatsapp']}, '/painel/seguranca')
n0 = nlog()
login_b = browser()
social(login_b, 'g', {'sub': 'g-ana', 'email': 'ana@x.test', 'email_verified': True, 'name': 'Ana Teste'})
time.sleep(0.6)
wa = [e['body'] for e in sent('/wa/send', n0)]
check('login: aviso no WhatsApp com navegador', any('novo acesso' in b.get('text', '') for b in wa), wa)
check('login: nada no Discord (desmarcado)', not sent('/dc/send', n0))

# ---------- two-step login still applies to easy logins ----------
sp = page(ana, '/painel/seguranca')
post(ana, '/painel/seguranca/2fa/iniciar', {}, '/painel/seguranca')
sp = page(ana, '/painel/seguranca')
secret = re.search(r'data-copy="([A-Z2-7 ]{20,})"', sp) or re.search(r'<code>([A-Z2-7 ]{20,})</code>', sp)
secret = html.unescape(secret.group(1)) if secret else ''
act_step = int(time.time() // 30)
s, h, _ = post(ana, '/painel/seguranca/2fa/ativar', {'codigo': totp(secret)}, '/painel/seguranca')
check('2FA ativada na conta Google', s == 200 and 'códigos de recuperação' in _, s)
b5 = browser()
s, loc = social(b5, 'g', {'sub': 'g-ana', 'email': 'ana@x.test', 'email_verified': True})
check('Google com 2FA pede o código do app', s == 303 and loc == '/entrar/verificar', (s, loc))
check('sem o código não há sessão', '/entrar' in (req(BASE, b5, 'GET', '/painel')[1].get('Location') or ''))
b6 = browser()
req(BASE, b6, 'POST', '/entrar/codigo', {'contato': '@ana_dc'})
code = [e['body'] for e in mock('/_log') if e['kind'] == '/dc/send' and e['body'].get('kind') == 'code'][-1]['code']
s, h, _ = req(BASE, b6, 'POST', '/entrar/codigo/confirmar', {'codigo': code})
check('código do Discord com 2FA também pede o app', s == 303 and h['Location'] == '/entrar/verificar', h.get('Location'))

# ---------- login with ONLY the authenticator app code (no password, nothing sent) ----------
b7 = browser()
s, _, p = req(BASE, b7, 'POST', '/entrar/codigo', {'contato': 'ana@x.test'})
check('e-mail: pede o código e oferece o app autenticador', s == 200 and 'app autenticador' in p)
while int(time.time() // 30) <= act_step:
    time.sleep(0.5)
s, h, _ = req(BASE, b7, 'POST', '/entrar/codigo/confirmar', {'codigo': totp(secret)})
check('só o código do app entra direto (sem senha, sem 2ª etapa)', s == 303 and h['Location'] == '/painel', (s, h.get('Location')))
s, h, _ = req(BASE, browser(), 'POST', '/entrar/codigo', {'contato': 'ninguem@x.test'})
check('e-mail desconhecido: mesma resposta', s == 200)

# ---------- last login method, and creating a password ----------
bia = browser()
social(bia, 'g', {'sub': 'g-bia', 'email': 'bia@x.test', 'email_verified': True, 'name': 'Bia'})
confirm_age(bia)
s, h, _ = post(bia, '/painel/seguranca/desligar/google', {}, '/painel/seguranca')
check('não deixa desligar o único jeito de entrar', 'ultimo-metodo' in h['Location'], h.get('Location'))
s, h, _ = post(bia, '/painel/senha', {'nova': 'senha-da-bia-123'})
check('conta Google cria senha sem a senha atual', s == 303)
check('Bia entra com e-mail e a senha nova', login_pw(browser(), 'bia@x.test', 'senha-da-bia-123') == (303, '/painel'))
s, h, _ = post(bia, '/painel/seguranca/desligar/google', {}, '/painel/seguranca')
check('com senha, já pode desligar o Google', 'google-desligado' in h['Location'], h.get('Location'))

# ---------- code by e-mail, and a lost password ----------
n0 = nmail()
b8 = browser()
s, _, p = req(BASE, b8, 'POST', '/entrar/codigo', {'contato': 'BIA@x.test'})
c = mail_code('bia@x.test', n0)
check('código por e-mail enviado', s == 200 and 'por <b>e-mail</b>' in p and c, (s, c))
s, h, _ = req(BASE, b8, 'POST', '/entrar/codigo/confirmar', {'codigo': c})
check('entra só com o código do e-mail', s == 303 and h['Location'] == '/painel', (s, h.get('Location')))
fp = page(anon, '/esqueci-senha')
check('Esqueci minha senha oferece entrar com código', '/entrar/codigo?voltar=%2Fpainel%2Fnova-senha' in fp)
n0 = nmail()
b9 = browser()
req(BASE, b9, 'POST', '/entrar/codigo', {'contato': 'bia@x.test', 'voltar': '/painel/nova-senha'})
s, h, _ = req(BASE, b9, 'POST', '/entrar/codigo/confirmar', {'codigo': mail_code('bia@x.test', n0)})
check('senha perdida: código leva para criar senha nova', s == 303 and h['Location'] == '/painel/nova-senha', h.get('Location'))
np = page(b9, '/painel/nova-senha')
check('página de senha nova sem pedir a antiga', 'name="nova"' in np and 'name="atual"' not in np)
s, h, _ = req(BASE, b9, 'POST', '/painel/nova-senha', {'nova': 'outra-senha-bia-456', '_csrf': csrf_of(np)})
check('senha nova salva', s == 303 and 'senha-nova' in h['Location'])
check('entra com a senha nova', login_pw(browser(), 'bia@x.test', 'outra-senha-bia-456') == (303, '/painel'))

print('\nTUDO OK' if not fails() else f'\n{fails()} FALHA(S)')
sys.exit(1 if fails() else 0)
