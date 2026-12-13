"""Fake Asaas API for tests: customers, Pix charges with QR, subscriptions and Pix Automático authorizations.
Usage: python3 -I test/mock_asaas.py PORT [--no-pix-auto]
GET /_state returns everything created (for the test to build webhooks); requests without access_token get 401.
POST /_fail {"method", "prefix", "times"} makes the next matching calls answer 500; POST /_config {"noSubId": true} leaves
subscriptionId out of new authorizations (the first cycle then arrives before the authorization is activated)."""
import json, sys, threading, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]); PIX_AUTO = '--no-pix-auto' not in sys.argv
S = {'customers': {}, 'payments': {}, 'subscriptions': {}, 'authorizations': {}, 'calls': []}
FAIL = []; CONF = {'noSubId': False}
LOCK = threading.Lock()
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
new = lambda p: p + '_' + uuid.uuid4().hex[:12]
qr = lambda pid: '00020101021226730014br.gov.bcb.pix2551pix-h.asaas.com/pixqrcode/cobv/' + pid + '5204000053039865802BR5905ASAAS6009Joinville62070503***6304ABCD'


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def out(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)

    def body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return json.loads(self.rfile.read(n) or b'{}') if n else {}

    def route(self, method):
        path = self.path.split('?')[0]
        if path == '/_state': return self.out(200, S)
        if path == '/_fail': FAIL.append({**self.body()}); return self.out(200, {})
        if path == '/_config': CONF.update(self.body()); return self.out(200, CONF)
        if not self.headers.get('access_token'): return self.out(401, {'errors': [{'code': 'invalid_access_token', 'description': 'sem chave'}]})
        b = self.body() if method == 'POST' else {}
        with LOCK:
            S['calls'].append({'method': method, 'path': path, 'body': {k: v for k, v in b.items() if k != 'cpfCnpj'}})
            parts = path.strip('/').split('/')
            for f in FAIL:
                if f['method'] == method and path.startswith(f['prefix']) and f.get('times', 1) > 0:
                    f['times'] = f.get('times', 1) - 1
                    return self.out(500, {'errors': [{'code': 'boom', 'description': 'falha de teste'}]})
            if method == 'POST' and path == '/customers':
                if not b.get('cpfCnpj') or not b.get('name'): return self.out(400, {'errors': [{'code': 'invalid', 'description': 'faltou cpf'}]})
                c = {'id': new('cus'), **b}; S['customers'][c['id']] = c; return self.out(200, c)
            if method == 'POST' and path == '/payments':
                p = {'id': new('pay'), 'status': 'PENDING', **b}; S['payments'][p['id']] = p; return self.out(200, p)
            if method == 'GET' and len(parts) == 3 and parts[0] == 'payments' and parts[2] == 'pixQrCode':
                if parts[1] not in S['payments']: return self.out(404, {'errors': [{'description': 'não achei'}]})
                return self.out(200, {'encodedImage': PNG, 'payload': qr(parts[1]), 'expirationDate': '2030-01-01 23:59:59'})
            if method == 'GET' and len(parts) == 2 and parts[0] == 'payments':
                p = S['payments'].get(parts[1]); return self.out(200, p) if p else self.out(404, {'errors': [{'description': 'não achei'}]})
            if method == 'GET' and path == '/payments':
                q = dict(x.split('=', 1) for x in (self.path.split('?', 1)[1].split('&') if '?' in self.path else []) if '=' in x)
                data = [p for p in S['payments'].values() if all(p.get(k) == v for k, v in q.items() if k in ('subscription', 'status'))]
                return self.out(200, {'data': data})
            if method == 'POST' and path == '/pix/automatic/authorizations':
                if not PIX_AUTO: return self.out(400, {'errors': [{'code': 'not_enabled', 'description': 'Pix Automático não habilitado'}]})
                sub = new('sub'); a = {'id': new('auth'), 'status': 'CREATED', 'subscriptionId': sub, 'payload': qr('AUTH'), 'encodedImage': PNG, **b}
                if CONF['noSubId']: a.pop('subscriptionId')
                S['authorizations'][a['id']] = a; S['subscriptions'][sub] = {'id': sub, 'customer': b.get('customerId'), 'value': b.get('value'), 'cycle': b.get('frequency')}
                return self.out(200, a)
            if method == 'POST' and path == '/subscriptions':
                s = {'id': new('sub'), 'status': 'ACTIVE', **b}; S['subscriptions'][s['id']] = s
                p = {'id': new('pay'), 'status': 'PENDING', 'subscription': s['id'], 'value': b.get('value'), 'customer': b.get('customer'), 'dueDate': b.get('nextDueDate')}
                S['payments'][p['id']] = p; return self.out(200, s)
            if method == 'GET' and len(parts) == 3 and parts[0] == 'subscriptions' and parts[2] == 'payments':
                return self.out(200, {'data': [p for p in S['payments'].values() if p.get('subscription') == parts[1]]})
            if method == 'DELETE' and len(parts) == 2 and parts[0] == 'payments':
                p = S['payments'].get(parts[1])
                if not p: return self.out(404, {'errors': [{'description': 'não achei'}]})
                p['deleted'] = True; return self.out(200, {'deleted': True, 'id': parts[1]})
            if method == 'DELETE' and len(parts) == 2 and parts[0] == 'subscriptions':
                s = S['subscriptions'].get(parts[1])
                if not s: return self.out(404, {'errors': [{'description': 'não achei'}]})
                s['deleted'] = True; return self.out(200, {'deleted': True, 'id': parts[1]})
            if method == 'DELETE' and len(parts) == 4 and parts[:3] == ['pix', 'automatic', 'authorizations']:
                a = S['authorizations'].get(parts[3])
                if not a: return self.out(404, {'errors': [{'description': 'não achei'}]})
                a['status'] = 'CANCELLED'; return self.out(200, a)
        return self.out(404, {'errors': [{'description': 'rota desconhecida ' + path}]})

    def do_GET(self): self.route('GET')
    def do_POST(self): self.route('POST')
    def do_DELETE(self): self.route('DELETE')


ThreadingHTTPServer.allow_reuse_address = True
ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
