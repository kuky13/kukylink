#!/usr/bin/env python3
"""Drippy: connects one folder of this computer to your Drippy account so your AI (Claude, ChatGPT) can use it.

GUI:       python drippy.py
Headless:  python drippy.py --headless --pasta /caminho/da/pasta [--permitir-edicao]
"""
import argparse, base64, fnmatch, json, os, pathlib, platform, queue, re, shutil, socket, stat, subprocess, sys, threading, time
import urllib.error, urllib.parse, urllib.request, webbrowser
from datetime import datetime

VERSION = '2.0.0'
DEFAULT_SERVER = 'https://mcp.kuky.solutions'
CONF_DIR = pathlib.Path.home() / '.drippy'
CONF = CONF_DIR / 'config.json'
TRASH = '.drippy-lixeira'
TEXT_LIMIT = 256 * 1024
IMAGE_LIMIT = 4 * 1024 * 1024
IMAGE_TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp'}
SKIP_DIRS = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', TRASH, '.next', 'dist', 'build'}


# ---------------- config ----------------
def load_conf():
    try:
        return json.loads(CONF.read_text(encoding='utf-8'))
    except Exception:
        return {}


def save_conf(c):
    CONF_DIR.mkdir(exist_ok=True)
    tmp = CONF.with_suffix('.tmp')
    tmp.write_text(json.dumps(c, indent=2), encoding='utf-8')
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, CONF)


# ---------------- HTTP ----------------
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        raise urllib.error.URLError('redirect refused')


OPENER = urllib.request.build_opener(NoRedirect())


def check_server(url):
    u = urllib.parse.urlparse(url)
    if u.scheme != 'https' and not (u.scheme == 'http' and u.hostname in ('127.0.0.1', 'localhost')):
        raise ValueError('Use um servidor HTTPS.')
    return url.rstrip('/')


def post(server, path, body, token=None, timeout=15):
    headers = {'Content-Type': 'application/json', 'User-Agent': f'drippy/{VERSION}'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(server + path, data=json.dumps(body).encode(), headers=headers, method='POST')
    with OPENER.open(req, timeout=timeout) as r:
        return json.loads(r.read() or b'{}')


# ---------------- workspace operations ----------------
class Workspace:
    def __init__(self, root, allow_write=False, allow_commands=False, approve=None, log=print):
        self.root = pathlib.Path(root).expanduser().resolve(strict=True)
        if not self.root.is_dir():
            raise ValueError('A pasta escolhida não existe.')
        home = pathlib.Path.home().resolve()
        if self.root == pathlib.Path(self.root.anchor) or self.root == home:
            raise ValueError('Escolha uma pasta específica, não a pasta pessoal inteira nem a raiz do disco.')
        self.allow_write, self.allow_commands = allow_write, allow_commands
        self.approve, self.log = approve, log

    # Resolves a relative path and guarantees it stays inside the workspace (symlinks included).
    def path(self, p, must_exist=True):
        if not isinstance(p, str) or '\x00' in p:
            raise ValueError('caminho inválido')
        rel = pathlib.PurePath(p.replace('\\', '/'))
        if rel.is_absolute() or rel.drive or p.startswith(('/', '\\')):
            raise ValueError('use um caminho relativo à pasta compartilhada')
        target = self.root / rel
        real = pathlib.Path(os.path.realpath(target))
        if real != self.root and self.root not in real.parents:
            raise ValueError('caminho fora da pasta compartilhada')
        if must_exist and not real.exists():
            raise FileNotFoundError(f'não existe: {p}')
        return real

    def rel(self, p):
        r = p.relative_to(self.root).as_posix()
        return r or '.'

    def need_write(self):
        if not self.allow_write:
            raise PermissionError('edição desativada neste computador')

    def run(self, action, a):
        fn = getattr(self, 'do_' + action, None)
        if not fn:
            raise ValueError(f'ação desconhecida: {action}')
        return fn(**a)

    def do_system_info(self, **_):
        return json.dumps({'os': platform.system(), 'release': platform.release(), 'machine': platform.machine()})

    def do_list_directory(self, path='.', **_):
        p = self.path(path)
        if not p.is_dir():
            raise ValueError('não é uma pasta')
        rows = []
        items = sorted(p.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower()))
        for x in items[:1000]:
            try:
                s = x.stat()
                kind = 'pasta' if x.is_dir() else 'arquivo'
                size = '' if x.is_dir() else human(s.st_size)
                rows.append(f"{'[D]' if x.is_dir() else '   '} {x.name}{'/' if x.is_dir() else ''}\t{size}\t{datetime.fromtimestamp(s.st_mtime):%Y-%m-%d %H:%M}")
            except OSError:
                rows.append(f'    {x.name}\t(sem acesso)')
        more = f'\n… e mais {len(items) - 1000} itens' if len(items) > 1000 else ''
        return f'{self.rel(p)}/ ({len(items)} itens)\n' + '\n'.join(rows) + more if rows else f'{self.rel(p)}/ está vazia'

    def do_file_info(self, path, **_):
        p = self.path(path)
        s = p.stat()
        return json.dumps({'caminho': self.rel(p), 'tipo': 'pasta' if p.is_dir() else 'arquivo', 'tamanho_bytes': s.st_size,
                           'modificado': datetime.fromtimestamp(s.st_mtime).isoformat(timespec='seconds'),
                           'criado': datetime.fromtimestamp(getattr(s, 'st_birthtime', s.st_ctime)).isoformat(timespec='seconds')}, ensure_ascii=False)

    def do_read_file(self, path, offset=None, limit=None, **_):
        p = self.path(path)
        if not p.is_file():
            raise ValueError('não é um arquivo')
        ext = p.suffix.lower()
        if ext in IMAGE_TYPES:
            if p.stat().st_size > IMAGE_LIMIT:
                raise ValueError('imagem maior que 4 MB')
            return {'kind': 'image', 'mime': IMAGE_TYPES[ext], 'output': base64.b64encode(p.read_bytes()).decode()}
        with p.open('rb') as f:
            head = f.read(8192)
        if b'\x00' in head:
            raise ValueError(f'arquivo binário ({ext or "sem extensão"}, {human(p.stat().st_size)}); só texto e imagens podem ser lidos')
        if offset is None and limit is None and p.stat().st_size > TEXT_LIMIT:
            with p.open('r', encoding='utf-8', errors='replace') as f:
                data = f.read(TEXT_LIMIT)
            n = data.count('\n')
            return data + f'\n\n[arquivo grande ({human(p.stat().st_size)}): mostrados os primeiros 256 KB (~{n} linhas). Use offset/limit para ler o resto.]'
        with p.open('r', encoding='utf-8', errors='replace') as f:
            lines = f.readlines()
        start = int(offset or 0)
        end = start + int(limit) if limit else len(lines)
        out = ''.join(lines[start:end])
        if len(out.encode()) > TEXT_LIMIT:
            out = out.encode()[:TEXT_LIMIT].decode('utf-8', 'ignore') + '\n[cortado em 256 KB; reduza limit]'
        if offset or limit:
            out = f'[linhas {start + 1}-{min(end, len(lines))} de {len(lines)}]\n' + out
        return out

    def walk(self, base):
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not os.path.islink(os.path.join(dirpath, d))]
            for f in filenames:
                yield pathlib.Path(dirpath) / f

    def do_search_files(self, pattern, path='.', **_):
        base = self.path(path)
        pat = pattern.replace('\\', '/')
        found = []
        for f in self.walk(base):
            r = f.relative_to(base).as_posix()
            if fnmatch.fnmatch(r, pat) or fnmatch.fnmatch(f.name, pat) or (pat.startswith('**/') and fnmatch.fnmatch(f.name, pat[3:])):
                found.append(self.rel(f))
                if len(found) >= 500:
                    break
        return '\n'.join(found) + ('\n[limite de 500 resultados]' if len(found) >= 500 else '') if found else 'Nada encontrado.'

    def do_grep(self, query, path='.', regex=False, case_sensitive=False, **_):
        base = self.path(path)
        flags = 0 if case_sensitive else re.IGNORECASE
        rx = re.compile(query if regex else re.escape(query), flags)
        hits, files = [], [base] if base.is_file() else self.walk(base)
        for f in files:
            try:
                if f.stat().st_size > 5 * 1024 * 1024:
                    continue
                with f.open('rb') as fh:
                    if b'\x00' in fh.read(4096):
                        continue
                with f.open('r', encoding='utf-8', errors='replace') as fh:
                    for i, line in enumerate(fh, 1):
                        if rx.search(line):
                            hits.append(f'{self.rel(f)}:{i}: {line.strip()[:240]}')
                            if len(hits) >= 300:
                                return '\n'.join(hits) + '\n[limite de 300 resultados]'
            except OSError:
                continue
        return '\n'.join(hits) if hits else 'Nenhuma ocorrência.'

    def do_write_file(self, path, content, **_):
        self.need_write()
        p = self.path(path, must_exist=False)
        if p.is_dir():
            raise ValueError('existe uma pasta com esse nome')
        p.parent.mkdir(parents=True, exist_ok=True)
        existed = p.exists()
        tmp = p.with_name(p.name + '.drippy-tmp')
        tmp.write_text(content, encoding='utf-8', newline='')
        os.replace(tmp, p)
        self.log(f'Arquivo {"alterado" if existed else "criado"}: {self.rel(p)}')
        return f'{"Substituído" if existed else "Criado"}: {self.rel(p)} ({human(len(content.encode()))})'

    def do_edit_file(self, path, old_text, new_text, replace_all=False, **_):
        self.need_write()
        p = self.path(path)
        data = p.read_text(encoding='utf-8')
        n = data.count(old_text)
        if n == 0:
            raise ValueError('old_text não encontrado no arquivo')
        if n > 1 and not replace_all:
            raise ValueError(f'old_text aparece {n} vezes; inclua mais contexto ou use replace_all')
        data = data.replace(old_text, new_text) if replace_all else data.replace(old_text, new_text, 1)
        tmp = p.with_name(p.name + '.drippy-tmp')
        tmp.write_text(data, encoding='utf-8', newline='')
        os.replace(tmp, p)
        self.log(f'Arquivo editado: {self.rel(p)}')
        return f'Editado: {self.rel(p)} ({n if replace_all else 1} substituição)'

    def do_create_directory(self, path, **_):
        self.need_write()
        p = self.path(path, must_exist=False)
        p.mkdir(parents=True, exist_ok=True)
        return f'Pasta pronta: {self.rel(p)}'

    def do_move_path(self, **a):
        self.need_write()
        src, dst = self.path(a['from']), self.path(a['to'], must_exist=False)
        if src == self.root:
            raise ValueError('não é possível mover a pasta raiz')
        if dst.exists():
            raise ValueError('o destino já existe')
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        self.log(f'Movido: {self.rel(dst)}')
        return f'Movido: {a["from"]} → {self.rel(dst)}'

    def do_delete_path(self, path, **_):
        self.need_write()
        p = self.path(path)
        if p == self.root:
            raise ValueError('não é possível apagar a pasta raiz')
        trash = self.root / TRASH / datetime.now().strftime('%Y%m%d-%H%M%S')
        trash.mkdir(parents=True, exist_ok=True)
        dest = trash / p.name
        shutil.move(str(p), str(dest))
        self.log(f'Enviado para a lixeira: {self.rel(dest)}')
        return f'Enviado para a lixeira: {self.rel(dest)} (recuperável)'

    def do_run_command(self, command, cwd='.', deadline=None, **_):
        if not self.allow_commands:
            raise PermissionError('comandos desativados neste computador')
        wd = self.path(cwd)
        if not wd.is_dir():
            raise ValueError('cwd não é uma pasta')
        if not self.approve or not self.approve(command, self.rel(wd)):
            raise PermissionError('o dono do computador recusou o comando')
        left = 120 if not deadline else max(5, min(120, deadline / 1000 - time.time() - 5))
        self.log(f'Executando: {command}')
        p = subprocess.run(command, shell=True, cwd=wd, capture_output=True, text=True, timeout=left,
                           encoding='utf-8', errors='replace', stdin=subprocess.DEVNULL)
        out = f'código de saída: {p.returncode}\n'
        if p.stdout:
            out += '--- saída ---\n' + p.stdout[-40000:]
        if p.stderr:
            out += '\n--- erros ---\n' + p.stderr[-20000:]
        return out


def human(n):
    for u in ('B', 'KB', 'MB', 'GB'):
        if n < 1024:
            return f'{n:.0f} {u}' if u == 'B' else f'{n:.1f} {u}'
        n /= 1024
    return f'{n:.1f} TB'


# ---------------- agent loop ----------------
class Agent(threading.Thread):
    def __init__(self, server, token, ws, events):
        super().__init__(daemon=True)
        self.server, self.token, self.ws, self.events = server, token, ws, events
        self.stop_flag = threading.Event()

    def emit(self, kind, msg=''):
        self.events.put((kind, msg))

    def run(self):
        connected, backoff = False, 2
        while not self.stop_flag.is_set():
            try:
                body = {'wait': 25 if connected else 0, 'version': VERSION, 'workspace': self.ws.root.name,
                        'caps': {'write': self.ws.allow_write, 'commands': self.ws.allow_commands}}
                job = post(self.server, '/node/poll', body, self.token, timeout=40).get('job')
                if not connected:
                    connected, backoff = True, 2
                    self.emit('connected')
                if job and not self.stop_flag.is_set():
                    threading.Thread(target=self.handle, args=(job,), daemon=True).start()
            except urllib.error.HTTPError as e:
                connected = False
                if e.code == 401:
                    self.emit('revoked', 'Este computador foi removido da conta. Pareie de novo.')
                    return
                self.emit('disconnected', f'servidor respondeu {e.code}')
                self.stop_flag.wait(backoff); backoff = min(backoff * 2, 30)
            except Exception as e:
                connected = False
                self.emit('disconnected', 'sem conexão (' + type(e).__name__ + ')')
                self.stop_flag.wait(backoff); backoff = min(backoff * 2, 30)

    def handle(self, job):
        action = job.get('action', '')
        self.emit('activity', f'IA pediu: {action} {job.get("args", {}).get("path") or job.get("args", {}).get("command") or ""}'.strip())
        try:
            args = dict(job.get('args') or {})
            if action == 'run_command':
                args['deadline'] = job.get('deadline')
            r = self.ws.run(action, args)
            payload = {'ok': True, **r} if isinstance(r, dict) else {'ok': True, 'output': r}
        except Exception as e:
            payload = {'ok': False, 'output': str(e) or type(e).__name__}
        payload['id'] = job['id']
        payload['output'] = payload['output'][:6_000_000 if payload.get('kind') == 'image' else 400_000]
        try:
            post(self.server, '/node/result', payload, self.token, timeout=30)
        except Exception:
            pass

    def stop(self):
        self.stop_flag.set()


def pair(server, name, on_code, cancelled=lambda: False):
    """Runs device pairing; calls on_code(user_code, url) and returns (token, device_name) once approved."""
    r = post(server, '/api/pair/start', {'name': name, 'os': f'{platform.system()} {platform.release()}'})
    on_code(r['user_code'], r['verification_uri_complete'])
    end = time.time() + r.get('expires_in', 600)
    while time.time() < end and not cancelled():
        time.sleep(r.get('interval', 3))
        try:
            s = post(server, '/api/pair/poll', {'device_code': r['device_code']})
        except urllib.error.HTTPError as e:
            if e.code == 400:
                raise TimeoutError('código expirou')
            continue
        except Exception:
            continue
        if s.get('status') == 'approved':
            return s['token'], s.get('name') or name
        if s.get('status') == 'denied':
            raise PermissionError('pareamento recusado')
    raise TimeoutError('código expirou')


# ---------------- headless ----------------
def headless(args):
    conf = load_conf()
    server = check_server(args.servidor or conf.get('server') or DEFAULT_SERVER)
    if args.pasta:
        conf['workspace'] = str(pathlib.Path(args.pasta).expanduser().resolve())
    if not conf.get('workspace'):
        sys.exit('Informe a pasta: --pasta /caminho')
    if conf.get('server') != server:
        conf.pop('token', None)
    conf['server'] = server
    if not conf.get('token'):
        def show(code, url):
            print(f'\nPara conectar este computador, abra:\n  {url}\ne confirme o código:  {code}\n', flush=True)
        conf['token'], conf['name'] = pair(server, args.nome or socket.gethostname(), show)
        save_conf(conf)
        print('Pareado!', flush=True)
    interactive = sys.stdin.isatty()

    def approve(cmd, cwd):
        if not interactive:
            return False
        return input(f'\nA IA quer executar em {cwd}:\n  {cmd}\nPermitir? [s/N] ').strip().lower() in ('s', 'sim', 'y')

    ws = Workspace(conf['workspace'], args.permitir_edicao, args.permitir_comandos and interactive, approve)
    q = queue.Queue()
    agent = Agent(server, conf['token'], ws, q)
    agent.start()
    print(f'Drippy {VERSION} · pasta: {ws.root} · edição: {"sim" if ws.allow_write else "não"} · comandos: {"sim" if ws.allow_commands else "não"}', flush=True)
    try:
        while agent.is_alive():
            try:
                kind, msg = q.get(timeout=1)
            except queue.Empty:
                continue
            print({'connected': '● Conectado', 'disconnected': '○ Desconectado: ', 'revoked': '✕ ', 'activity': '→ '}.get(kind, '') + msg, flush=True)
            if kind == 'revoked':
                conf.pop('token', None); save_conf(conf)
    except KeyboardInterrupt:
        agent.stop()


# ---------------- GUI ----------------
def gui():
    import tkinter as tk
    from tkinter import filedialog, messagebox

    BG, CARD, TXT, MUTED, ORANGE, GREEN, RED = '#121015', '#1b1820', '#f5ead8', '#a79fae', '#ff6a00', '#7ee26a', '#ff5b52'
    conf = load_conf()
    conf.setdefault('server', DEFAULT_SERVER)
    events = queue.Queue()
    state = {'agent': None, 'pairing': False}

    root = tk.Tk()
    root.title('Drippy')
    root.geometry('520x600')
    root.minsize(420, 540)
    root.configure(bg=BG)
    FONT = ('Segoe UI', 11) if sys.platform == 'win32' else ('Helvetica', 12)
    BOLD = (FONT[0], FONT[1], 'bold')

    frame = tk.Frame(root, bg=CARD, padx=22, pady=18)
    frame.pack(fill='both', expand=True, padx=10, pady=10)

    def lbl(text='', fg=TXT, font=FONT, **kw):
        return tk.Label(frame, text=text, bg=CARD, fg=fg, font=font, anchor='w', justify='left', **kw)

    lbl('drippy', ORANGE, ('Courier New', 26, 'bold')).pack(fill='x')
    lbl('Conecte este computador à sua IA', MUTED).pack(fill='x', pady=(0, 14))

    status = lbl('', font=BOLD)
    status.pack(fill='x')
    detail = lbl('', MUTED, wraplength=440)
    detail.pack(fill='x', pady=(2, 12))

    code_var = tk.StringVar()
    code_lbl = tk.Label(frame, textvariable=code_var, bg=BG, fg=ORANGE, font=('Courier New', 26, 'bold'), pady=10)

    pair_btn = tk.Button(frame, text='Parear com minha conta', bg=ORANGE, fg='#140f0a', font=BOLD, relief='flat', padx=14, pady=8, cursor='hand2')
    pair_btn.pack(fill='x', pady=(0, 14))

    lbl('Pasta que a IA pode acessar', font=BOLD).pack(fill='x')
    folder = tk.StringVar(value=conf.get('workspace', ''))
    row = tk.Frame(frame, bg=CARD)
    row.pack(fill='x', pady=(4, 12))
    tk.Entry(row, textvariable=folder, state='readonly', readonlybackground=BG, fg=TXT, relief='flat', font=FONT).pack(side='left', fill='x', expand=True, ipady=6)

    def choose():
        d = filedialog.askdirectory(title='Escolha a pasta que a IA pode acessar')
        if d:
            folder.set(d)
            conf['workspace'] = d
            save_conf(conf)
            restart_if_running()
    tk.Button(row, text='Escolher…', command=choose, relief='flat', bg='#24202a', fg=TXT, padx=10).pack(side='right', padx=(6, 0))

    allow_write = tk.BooleanVar(value=conf.get('allow_write', False))
    allow_cmd = tk.BooleanVar(value=conf.get('allow_commands', False))

    def on_toggle():
        conf['allow_write'], conf['allow_commands'] = allow_write.get(), allow_cmd.get()
        save_conf(conf)
        a = state['agent']
        if a:
            a.ws.allow_write, a.ws.allow_commands = allow_write.get(), allow_cmd.get()
    for var, text in ((allow_write, 'Permitir edição (criar, editar, mover; apagar vai para a lixeira)'),
                      (allow_cmd, 'Permitir comandos (cada um pede sua aprovação)')):
        tk.Checkbutton(frame, text=text, variable=var, command=on_toggle, bg=CARD, fg=TXT, selectcolor=BG, activebackground=CARD,
                       activeforeground=TXT, font=FONT, anchor='w', wraplength=440, justify='left').pack(fill='x')

    connect_btn = tk.Button(frame, text='Conectar', bg=ORANGE, fg='#140f0a', font=BOLD, relief='flat', pady=9, cursor='hand2')
    connect_btn.pack(fill='x', pady=(16, 6))
    log = lbl('', MUTED, wraplength=440)
    log.pack(fill='x', pady=(6, 0))
    foot = lbl('', MUTED, ('Helvetica', 9))
    foot.pack(side='bottom', fill='x')

    def set_status(text, color, sub=''):
        status.config(text=text, fg=color)
        detail.config(text=sub)

    def refresh():
        paired = bool(conf.get('token'))
        running = state['agent'] is not None
        pair_btn.config(text='Desparear este computador' if paired else 'Parear com minha conta',
                        bg='#24202a' if paired else ORANGE, fg=TXT if paired else '#140f0a', state='disabled' if state['pairing'] else 'normal')
        connect_btn.config(text='Desconectar' if running else 'Conectar', state='normal' if paired else 'disabled',
                           bg='#24202a' if running else ORANGE, fg=TXT if running else '#140f0a')
        foot.config(text=f'v{VERSION} · {conf["server"]}' + (f' · {conf.get("name")}' if paired else ''))
        if not paired and not state['pairing']:
            set_status('○ Não pareado', MUTED, 'Clique em "Parear com minha conta" para ligar este computador à sua conta Drippy.')
        elif paired and not running:
            set_status('○ Desconectado', MUTED, 'Escolha a pasta e clique em Conectar.')

    approvals = queue.Queue()

    def approve(cmd, cwd):  # called from worker thread
        done, answer = threading.Event(), {}
        approvals.put((cmd, cwd, done, answer))
        done.wait(110)
        return answer.get('ok', False)

    def start_agent():
        if not folder.get():
            messagebox.showwarning('Escolha a pasta', 'Escolha a pasta que a IA pode acessar.'); return
        try:
            ws = Workspace(folder.get(), allow_write.get(), allow_cmd.get(), approve, log=lambda m: events.put(('activity', m)))
        except Exception as e:
            messagebox.showerror('Pasta inválida', str(e)); return
        state['agent'] = Agent(conf['server'], conf['token'], ws, events)
        state['agent'].start()
        set_status('◌ Conectando…', ORANGE)
        refresh()

    def stop_agent():
        if state['agent']:
            state['agent'].stop()
        state['agent'] = None
        refresh()

    def restart_if_running():
        if state['agent']:
            stop_agent(); start_agent()

    connect_btn.config(command=lambda: stop_agent() if state['agent'] else start_agent())

    def do_pair():
        if conf.get('token'):
            if messagebox.askyesno('Desparear', 'Desconectar este computador da conta? Você pode parear de novo depois.'):
                stop_agent(); conf.pop('token', None); conf.pop('name', None); save_conf(conf); refresh()
            return
        state['pairing'] = True
        refresh()
        set_status('◌ Gerando código…', ORANGE)

        def worker():
            try:
                def show(code, url):
                    events.put(('code', (code, url)))
                    try:
                        webbrowser.open(url)
                    except Exception:
                        pass
                token, name = pair(conf['server'], socket.gethostname(), show, lambda: not state['pairing'])
                events.put(('paired', (token, name)))
            except Exception as e:
                events.put(('pair_failed', str(e) or type(e).__name__))
        threading.Thread(target=worker, daemon=True).start()
    pair_btn.config(command=do_pair)

    def tick():
        try:
            while True:
                cmd, cwd, done, answer = approvals.get_nowait()
                root.deiconify(); root.lift(); root.attributes('-topmost', True)
                answer['ok'] = messagebox.askyesno('A IA quer executar um comando',
                                                   f'Pasta: {cwd}\n\n{cmd}\n\nPermitir executar UMA vez?', icon='warning', default='no')
                root.attributes('-topmost', False)
                done.set()
        except queue.Empty:
            pass
        try:
            while True:
                kind, msg = events.get_nowait()
                if kind == 'code':
                    code_var.set(msg[0]); code_lbl.pack(fill='x', pady=(0, 10), before=pair_btn)
                    set_status('◌ Aprove no navegador', ORANGE, f'Abrimos o navegador. Entre na sua conta e confirme o código abaixo.\nSe não abriu: {msg[1]}')
                elif kind == 'paired':
                    state['pairing'] = False; code_lbl.pack_forget()
                    conf['token'], conf['name'] = msg; save_conf(conf); refresh()
                    if folder.get():
                        start_agent()
                    else:
                        set_status('✓ Pareado', GREEN, 'Agora escolha a pasta e clique em Conectar.')
                elif kind == 'pair_failed':
                    state['pairing'] = False; code_lbl.pack_forget(); refresh()
                    set_status('✕ Não foi possível parear', RED, msg)
                elif kind == 'connected':
                    set_status('● Conectado', GREEN, f'A IA pode acessar: {folder.get()}')
                elif kind == 'disconnected' and state['agent']:
                    set_status('○ Reconectando…', RED, msg)
                elif kind == 'revoked':
                    state['agent'] = None; conf.pop('token', None); save_conf(conf); refresh()
                    set_status('✕ Removido da conta', RED, msg)
                elif kind == 'activity':
                    log.config(text=f'{datetime.now():%H:%M:%S}  {msg}'[:200])
        except queue.Empty:
            pass
        root.after(150, tick)

    def on_close():
        if state['agent'] and not messagebox.askyesno('Fechar Drippy', 'Fechar desconecta este computador da IA. Fechar mesmo?'):
            return
        stop_agent(); root.destroy()
    root.protocol('WM_DELETE_WINDOW', on_close)
    refresh()
    if conf.get('token') and conf.get('workspace') and conf.get('auto_connect', True):
        root.after(300, start_agent)
    tick()
    root.mainloop()


def main():
    ap = argparse.ArgumentParser(description='Drippy: conecta uma pasta deste computador à sua IA.')
    ap.add_argument('--headless', action='store_true', help='sem janela (servidores, Linux)')
    ap.add_argument('--pasta', help='pasta compartilhada')
    ap.add_argument('--servidor', help='URL do servidor (padrão: %s)' % DEFAULT_SERVER)
    ap.add_argument('--nome', help='nome deste computador')
    ap.add_argument('--permitir-edicao', action='store_true')
    ap.add_argument('--permitir-comandos', action='store_true', help='só funciona em terminal interativo')
    args = ap.parse_args()
    if hasattr(os, 'geteuid') and os.geteuid() == 0:
        sys.exit('Não execute o Drippy como root/administrador.')
    if args.headless:
        return headless(args)
    try:
        import tkinter  # noqa: F401
    except ImportError:
        print('Interface gráfica indisponível (Tkinter não instalado). Usando modo terminal.\n')
        if not args.pasta and not load_conf().get('workspace'):
            sys.exit('Informe a pasta: python drippy.py --headless --pasta /caminho')
        return headless(args)
    gui()


if __name__ == '__main__':
    main()
