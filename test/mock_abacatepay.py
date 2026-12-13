"""Fake AbacatePay API v2 for tests, shaped like the real Test Mode answers ({success, data, error}).
Usage: python3 -I test/mock_abacatepay.py PORT   (base URL for the site: http://127.0.0.1:PORT/v2)
Routes: customers/create, transparents/create|check|simulate-payment|refund, products/create|list, subscriptions/create|cancel,
webhooks/create|list|delete. Requests without "Authorization: Bearer abc_..." get 401.
Test helpers (no auth):
  GET  /_state                      everything created plus the log of calls
  POST /_fail   {method, prefix, times}   the next matching calls answer 500
  POST /_config {noSubs: true}            /subscriptions/create answers "Subscription is not available for this store"
  POST /_send   {event, data, id?, secret?, sig?, noQuery?, noHeader?}  sends a webhook to every registered endpoint, signed
       with AbacatePay's public key (HMAC-SHA256 of the raw body, base64); secret/sig override the real ones; returns the answers.
simulate-payment marks the Pix PAID and sends transparent.completed the same way."""
import base64, hashlib, hmac, json, sys, threading, urllib.error, urllib.parse, urllib.request, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
PUBLIC_KEY = 't9dXRhHHo3yDEj5pVDYz0frf7q6bMKyMRmxxCPIPp3RCplBfXRxqlC6ZpiWmOqj4L63qEaeUOtrCI8P0VMUgo6iIga2ri9ogaHFs0WIIywSMg0q7RmBfybe1E5XJcfC4IW3alNqym0tXoAKkzvfEjZxV6bE0oG2zJrNNYmUCKZyV0KZ3JS8Votf9EAWWYdiDkMkpbMdPggfh1EqHlVkMiTady6jOR3hyzGEHrIz2Ret0xHKMbiqkr9HS1JhNHDX9'
S = {'customers': {}, 'transparents': {}, 'products': {}, 'subscriptions': {}, 'webhooks': {}, 'calls': []}
FAIL = []; CONF = {'noSubs': False}
LOCK = threading.Lock()
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
new = lambda p: p + '_' + uuid.uuid4().hex[:24]
ok = lambda d: (200, {'success': True, 'data': d, 'error': None})
err = lambda code, msg: (code, {'success': False, 'data': None, 'error': msg})


def deliver(event, data, eid=None, secret=None, sig=None, no_query=False, no_header=False):
    env = {'id': eid or new('log'), 'event': event, 'apiVersion': 2, 'devMode': True, 'data': data}
    raw = json.dumps(env).encode()
    good = base64.b64encode(hmac.new(PUBLIC_KEY.encode(), raw, hashlib.sha256).digest()).decode()
    out = []
    for w in list(S['webhooks'].values()):
        url, sec = w['endpoint'], w['secret'] if secret is None else secret
        if secret is not None or no_query:
            u = urllib.parse.urlsplit(url); q = urllib.parse.parse_qs(u.query)
            if no_query: q.pop('webhookSecret', None)
            else: q['webhookSecret'] = [sec]
            url = urllib.parse.urlunsplit(u._replace(query=urllib.parse.urlencode(q, doseq=True)))
        h = {'Content-Type': 'application/json', 'X-Webhook-Signature': sig if sig is not None else good}
        if not no_header: h['X-Webhook-Secret'] = sec
        try:
            r = urllib.request.urlopen(urllib.request.Request(url, raw, h, method='POST'), timeout=20)
            out.append({'status': r.status, 'body': r.read().decode()})
        except urllib.error.HTTPError as e:
            out.append({'status': e.code, 'body': e.read().decode()})
    return out


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def out(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)

    def body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return json.loads(self.rfile.read(n) or b'{}') if n else {}

    def route(self, method):
        u = urllib.parse.urlsplit(self.path); path = u.path; qs = dict(urllib.parse.parse_qsl(u.query))
        if path == '/_state': return self.out(200, S)
        if path == '/_fail': FAIL.append(self.body()); return self.out(200, {})
        if path == '/_config': CONF.update(self.body()); return self.out(200, CONF)
        if path == '/_send':
            b = self.body()
            t = S['transparents'].get(((b.get('data') or {}).get('transparent') or {}).get('id'))
            if t and b['event'] == 'transparent.completed': t['status'] = 'PAID'  # as if the Pix had been paid for real
            return self.out(200, deliver(b['event'], b.get('data', {}), b.get('id'), b.get('secret'), b.get('sig'), b.get('noQuery', False), b.get('noHeader', False)))
        if not path.startswith('/v2/'): return self.out(*err(404, 'Not found'))
        path = path[3:]
        auth = self.headers.get('Authorization') or ''
        if not auth.startswith('Bearer abc_'): return self.out(*err(401, 'Invalid or inactive API key'))
        b = self.body() if method == 'POST' else {}
        code, obj = self.handle_api(method, path, qs, b)
        return self.out(code, obj)

    def handle_api(self, method, path, qs, b):
        with LOCK:
            S['calls'].append({'method': method, 'path': path, 'query': qs, 'body': b})
            for f in FAIL:
                if f['method'] == method and path.startswith(f['prefix']) and f.get('times', 1) > 0:
                    f['times'] = f.get('times', 1) - 1
                    return err(500, 'falha de teste')
            if method == 'GET' and path == '/webhooks/list': return ok(list(S['webhooks'].values()))
            if method == 'POST' and path == '/webhooks/create':
                for k in ('name', 'endpoint', 'secret', 'events'):
                    if not b.get(k): return err(422, f"Property '{k}' is missing")
                w = {'id': new('webh'), **b}; S['webhooks'][w['id']] = w; return ok(w)
            if method == 'POST' and path == '/webhooks/delete':
                if not b.get('id'): return err(422, "Property 'id' is missing")
                if not S['webhooks'].pop(b['id'], None): return err(400, 'Webhook not found')
                return ok({'id': b['id']})
            if method == 'POST' and path == '/customers/create':
                if not b.get('email'): return err(422, "Property 'email' is missing")
                for c in S['customers'].values():
                    if c['email'] == b['email']: return ok(c)
                c = {'id': new('cust'), 'devMode': True, 'email': b['email'], 'taxId': b.get('taxId'), 'name': b.get('name'),
                     'cellphone': b.get('cellphone'), 'metadata': b.get('metadata') or {}}
                S['customers'][c['id']] = c; return ok(c)
            if method == 'POST' and path == '/transparents/create':
                d = b.get('data') or {}
                if b.get('method') != 'PIX' or not isinstance(d.get('amount'), int): return err(422, "Property 'amount' is missing")
                for t in S['transparents'].values():  # same externalId + amount while pending: the same charge
                    if t.get('externalId') and t['externalId'] == d.get('externalId') and t['amount'] == d['amount'] and t['status'] == 'PENDING': return ok(t)
                tid = new('pix_char')
                t = {'id': tid, 'amount': d['amount'], 'status': 'PENDING', 'devMode': True,
                     'brCode': '00020101021126580014BR.GOV.BCB.PIX0136devmode-pix-' + tid + '5204000053039865802BR5920AbacatePay DevMode6009Sao Paulo62070503***6304B14F',
                     'brCodeBase64': 'data:image/png;base64,' + PNG, 'platformFee': 80, 'receiptUrl': None,
                     'createdAt': '2026-12-13T10:38:19.491Z', 'updatedAt': '2026-12-13T10:38:19.491Z', 'expiresAt': '2099-12-31T23:59:59.000Z',
                     'metadata': d.get('metadata') or {}, 'externalId': d.get('externalId'), 'description': d.get('description'), 'customer': b.get('customer')}
                S['transparents'][tid] = t; return ok(t)
            if method == 'GET' and path == '/transparents/check':
                t = S['transparents'].get(qs.get('id'))
                return ok({'id': t['id'], 'status': t['status'], 'expiresAt': t['expiresAt']}) if t else err(400, 'Transparent not found')
            if method == 'POST' and path == '/transparents/simulate-payment':
                t = S['transparents'].get(qs.get('id'))
                if not t: return err(400, 'Transparent not found')
                t['status'] = 'PAID'
                data = {'transparent': {'id': t['id'], 'externalId': t['externalId'], 'amount': t['amount'], 'paidAmount': t['amount'], 'platformFee': 80,
                                        'status': 'PAID', 'frequency': 'ONE_TIME', 'receiptUrl': None, 'metadata': t['metadata']}, 'customer': None, 'payerInformation': {'method': 'PIX'}}
                threading.Timer(0.2, deliver, ('transparent.completed', data)).start()
                return ok(t)
            if method == 'POST' and path == '/transparents/refund':
                if not b.get('id'): return err(422, "Property 'id' is missing")
                t = S['transparents'].get(b['id'])
                if not t: return err(400, 'Transparent not found')
                if t['status'] != 'PAID': return err(400, 'Only paid charges can be refunded')
                t['status'] = 'REFUNDED'; return ok(t)
            if method == 'POST' and path == '/products/create':
                for k in ('externalId', 'name', 'price', 'currency'):
                    if k not in b: return err(422, f"Property '{k}' is missing")
                if any(p['externalId'] == b['externalId'] for p in S['products'].values()): return err(400, 'Product with externalId already exists')
                p = {'id': new('prod'), 'externalId': b['externalId'], 'name': b['name'], 'description': '', 'price': b['price'], 'devMode': True,
                     'currency': b['currency'], 'status': 'ACTIVE', 'cycle': b.get('cycle'), 'trialDays': None}
                S['products'][p['id']] = p; return ok(p)
            if method == 'GET' and path == '/products/list': return ok(list(S['products'].values()))
            if method == 'POST' and path == '/subscriptions/create':
                if CONF['noSubs']: return err(400, 'Subscription is not available for this store')
                items = b.get('items') or []
                if not items or items[0].get('id') not in S['products']: return err(400, 'Product not found')
                if b.get('customerId') not in S['customers']: return err(400, 'Customer not found')
                bid = new('bill')
                c = {'id': bid, 'externalId': b.get('externalId'), 'url': 'https://app.abacatepay.com/pay/' + bid, 'amount': S['products'][items[0]['id']]['price'],
                     'paidAmount': None, 'platformFee': 100, 'items': items, 'status': 'PENDING', 'methods': b.get('methods'), 'frequency': 'SUBSCRIPTION',
                     'devMode': True, 'customerId': b.get('customerId'), 'returnUrl': b.get('returnUrl'), 'completionUrl': b.get('completionUrl'),
                     'metadata': b.get('metadata') or {}, 'retryPolicy': b.get('retryPolicy')}
                S['subscriptions'][bid] = c; return ok(c)
            if method == 'POST' and path == '/subscriptions/cancel':
                if not b.get('id'): return err(422, "Property 'id' is missing")
                s = S['subscriptions'].get(b['id'])
                if not s: return err(400, 'Subscription not found')
                s['status'] = 'CANCELLED'; return ok(s)
        return err(404, 'Route not found ' + path)

    def do_GET(self): self.route('GET')
    def do_POST(self): self.route('POST')


ThreadingHTTPServer.allow_reuse_address = True
ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
