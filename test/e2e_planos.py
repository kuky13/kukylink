"""Plans end to end: Free allowance of tool calls (warning at 80%, pause at the limit), Pix order with the exact amount,
admin confirmation, Pro without limit, Infinito capped at 5 licenses ever, refunds and the device limit.
Usage: python3 -I test/e2e_planos.py BASE ADMIN_EMAIL ADMIN_PASSWORD DB_PATH"""
import json, re, sqlite3, sys, time
sys.path.insert(0, __import__('os').path.dirname(__file__))
from e2e_lib import check, fails, browser, req as _req, csrf_of

BASE, EMAIL, PW, DB = sys.argv[1:5]
req = lambda op, m, p, d=None, h=None, form=True: _req(BASE, op, m, p, d, h, form)
db = lambda: sqlite3.connect(DB)
ADULT = {'nascimento': '1990-01-01', 'maior': '1', 'termos': '1'}

adm = browser(); req(adm, 'POST', '/entrar', {'email': EMAIL, 'senha': PW})
def invite():
    s, _, p = req(adm, 'GET', '/admin'); req(adm, 'POST', '/admin/convites', {'_csrf': csrf_of(p), 'usos': '1'})
    return re.findall(r'convite=([A-Z2-9]{4}-[A-Z2-9]{4})', req(adm, 'GET', '/admin')[2])[-1]
def signup(name):
    b = browser(); email = f'{name}@test.local'
    s, _, _ = req(b, 'POST', '/criar-conta', {'convite': invite(), 'nome': name.title(), 'email': email, 'senha': 'senhaforte123', **ADULT})
    return b, email, db().execute('SELECT id FROM users WHERE email=?', (email,)).fetchone()[0]

s, _, p = req(browser(), 'GET', '/planos')
check('página de planos pública', s == 200 and 'R$\xa014,90' in p and 'R$\xa09,99' in p and '/mês' in p and '% OFF' not in p and 'Restam 5 de 5' in p, s)

u, email, uid = signup('bia')
s, _, p = req(u, 'GET', '/painel')
check('painel mostra o plano Free e a barrinha', 'de 5.000 chamadas este mês' in p and 'class="meter' in p, s)
s, _, p = req(u, 'GET', '/painel')
req(u, 'POST', '/painel/tokens', {'_csrf': csrf_of(p), 'nome': 'teste'})
tok = re.search(r'data-copy="(drp_[^"]+)"', req(u, 'GET', '/painel')[2]).group(1)
H = {'Authorization': 'Bearer ' + tok, 'Accept': 'application/json, text/event-stream'}
def call(i=1):
    s, _, b = req(browser(), 'POST', '/mcp', {'jsonrpc': '2.0', 'id': i, 'method': 'tools/call', 'params': {'name': 'list_devices', 'arguments': {}}}, H, form=False)
    return json.loads(b)['result']
r = call()
check('chamada conta no mês', db().execute('SELECT n FROM calls WHERE user_id=?', (uid,)).fetchone()[0] == 1, r)
month = time.strftime('%Y-%m', time.gmtime())
d = db(); d.execute('UPDATE calls SET n=3999 WHERE user_id=?', (uid,)); d.commit()
r = call(); t = r['content'][0]['text']
check('aviso no chat ao chegar em 80%', 'já usou 4.000 de 5.000' in t, t[-200:])
r = call(); check('sem aviso repetido logo depois', 'Aviso do Kukylink' not in r['content'][0]['text'])
d = db(); d.execute('UPDATE calls SET n=5000 WHERE user_id=?', (uid,)); d.commit()
r = call(); t = r['content'][0]['text']
check('no limite as ferramentas pausam', r.get('isError') and 'Acabaram as 5.000 chamadas' in t and '/planos' in t, t)

# order the monthly Pro by Pix
s, _, p = req(u, 'GET', '/planos')
s, h, _ = req(u, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
check('assinar cria o pedido', s == 303 and '/planos/pedido/' in h['Location'], s)
oid = h['Location'].rsplit('/', 1)[1]
s, _, p = req(u, 'GET', h['Location'])
code = re.search(r'data-copy="(000201[^"]+)"', p).group(1)
def crc16(x):
    c = 0xffff
    for b in x.encode():
        c ^= b << 8
        for _ in range(8): c = ((c << 1) ^ 0x1021) & 0xffff if c & 0x8000 else (c << 1) & 0xffff
    return f'{c:04X}'
txid = db().execute('SELECT txid FROM orders WHERE id=?', (oid,)).fetchone()[0]
check('Pix com o valor certo e o código do pedido', '540514.90' in code and txid in code and crc16(code[:-4]) == code[-4:], code)
s2, h2, _ = req(u, 'POST', '/planos/mensal/assinar', {'_csrf': csrf_of(p)})
check('assinar de novo reaproveita o pedido aberto', h2['Location'].endswith(oid))
req(u, 'POST', f'/planos/pedido/{oid}/paguei', {'_csrf': csrf_of(p)})
check('"Já paguei" marca para conferir', db().execute('SELECT status FROM orders WHERE id=?', (oid,)).fetchone()[0] == 'claimed')
other, _, _ = signup('ze')
s, _, _ = req(other, 'GET', f'/planos/pedido/{oid}')
check('outra conta não vê o pedido', s == 404, s)
s, _, p = req(adm, 'GET', '/admin/planos')
check('admin vê o pedido para confirmar', txid in p and 'Pagamento recebido' in p, s)
req(adm, 'POST', f'/admin/planos/{oid}/confirmar', {'_csrf': csrf_of(p)})
row = db().execute('SELECT plan_kind, plan_until FROM users WHERE id=?', (uid,)).fetchone()
check('confirmar libera 30 dias de Pro', row[0] == 'mensal' and abs(row[1] / 1000 - time.time() - 30 * 86400) < 120, row)
r = call(); check('Pro chama sem limite', not r.get('isError'), r)
s, _, p = req(u, 'GET', '/painel')
check('painel mostra o Pro', 'Chamadas sem limite' in p and 'Válido até' in p)
s, _, p = req(adm, 'GET', '/admin/planos')
req(adm, 'POST', f'/admin/planos/{oid}/devolver', {'_csrf': csrf_of(p)})
row = db().execute('SELECT plan_until FROM users WHERE id=?', (uid,)).fetchone()
check('devolver tira os dias que o pedido deu', row[0] / 1000 < time.time() + 120, row)
r = call(); check('depois de devolver, volta ao limite do Free', r.get('isError'))

# Infinito: 5 licenses, ever
buyers = [signup(f'inf{i}') for i in range(6)]
for i, (b, em, bid) in enumerate(buyers[:5]):
    s, _, p = req(b, 'GET', '/planos'); s, h, _ = req(b, 'POST', '/planos/infinito/assinar', {'_csrf': csrf_of(p)})
s, _, p = req(buyers[5][0], 'GET', '/planos')
check('com 5 reservas abertas o Infinito esgota', 'Esgotado' in p and 'Restam' not in p)
s, h, _ = req(buyers[5][0], 'POST', '/planos/infinito/assinar', {'_csrf': csrf_of(p)})
check('a 6ª pessoa não consegue pedir', 'erro=' in h['Location'], h['Location'])
s, _, p = req(adm, 'GET', '/admin/planos')
ids = [r[0] for r in db().execute("SELECT id FROM orders WHERE plan='infinito'")]
for i in ids: req(adm, 'POST', f'/admin/planos/{i}/confirmar', {'_csrf': csrf_of(p)})
check('5 licenças vendidas', db().execute("SELECT value FROM settings WHERE key='infinito_sold'").fetchone()[0] == '5')
check('quem comprou é vitalício', db().execute('SELECT lifetime FROM users WHERE id=?', (buyers[0][2],)).fetchone()[0] == 1)
s, _, p = req(adm, 'GET', '/admin/planos')
req(adm, 'POST', '/admin/planos/dar', {'_csrf': csrf_of(p), 'email': buyers[5][1], 'plano': 'infinito'})
check('nem o admin passa de 5', db().execute('SELECT lifetime FROM users WHERE id=?', (buyers[5][2],)).fetchone()[0] == 0)

# device limit
d = db()
for i in range(5): d.execute('INSERT INTO devices(id,user_id,name,os,token,created_at) VALUES(?,?,?,?,?,?)', (f'dev{i}', uid, f'PC{i}', 'Linux', f'h{i}', 0))
d.execute("INSERT INTO pairings(device_code,user_code,name,os,created_at,expires_at) VALUES('dc1','ABCD-EFGH','PC6','Linux',0,?)", (int(time.time() * 1000) + 600000,)); d.commit()
s, _, p = req(u, 'GET', '/parear')
s, _, p = req(u, 'POST', '/parear', {'_csrf': csrf_of(p), 'codigo': 'ABCD-EFGH', 'acao': 'aprovar'})
check('Free não passa de 5 aparelhos', 'O plano Free permite 5 aparelhos' in p, re.findall(r'class="alert[^>]*>([^<]+)', p))
s, _, p = req(browser(), 'GET', '/termos')
check('termos explicam planos e o vitalício', 'id="planos"' in p and 'enquanto o serviço Kukylink existir' in p and 'art. 49' in p)
print('\n' + ('TUDO OK' if not fails() else f'{fails()} FALHA(S)'))
sys.exit(1 if fails() else 0)
