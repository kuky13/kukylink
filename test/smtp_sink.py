"""Tiny SMTP server for tests: accepts any login and appends each message to a JSON-lines file."""
import json, socketserver, sys
OUT = sys.argv[2]

class H(socketserver.StreamRequestHandler):
    def handle(self):
        w = lambda s: self.wfile.write((s + '\r\n').encode())
        w('220 sink'); rcpt = []
        while True:
            line = self.rfile.readline().decode(errors='replace').strip()
            if not line: return
            cmd = line.upper()
            if cmd.startswith(('EHLO', 'HELO')): w('250-sink'); w('250-AUTH PLAIN LOGIN'); w('250 OK')
            elif cmd.startswith('AUTH PLAIN'): w('235 ok')
            elif cmd.startswith('AUTH LOGIN'): w('334 VXNlcm5hbWU6'); self.rfile.readline(); w('334 UGFzc3dvcmQ6'); self.rfile.readline(); w('235 ok')
            elif cmd.startswith('MAIL'): rcpt = []; w('250 ok')
            elif cmd.startswith('RCPT'): rcpt.append(line.split(':', 1)[1].strip(' <>')); w('250 ok')
            elif cmd == 'DATA':
                w('354 go'); data = []
                while (l := self.rfile.readline().decode(errors='replace')) not in ('.\r\n', ''): data.append(l)
                with open(OUT, 'a') as f: f.write(json.dumps({'to': rcpt, 'data': ''.join(data)}) + '\n')
                w('250 queued')
            elif cmd == 'QUIT': w('221 bye'); return
            else: w('250 ok')

socketserver.ThreadingTCPServer.allow_reuse_address = True
socketserver.ThreadingTCPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()
