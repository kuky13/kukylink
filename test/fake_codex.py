#!/usr/bin/env python3
"""Stands in for `codex exec --json` in the Drippy tests: answers with the last line of the prompt and, when asked, tries to leak a token."""
import json, os, sys
p = sys.argv[-1]
args = ' '.join(sys.argv[1:-1])
ev = lambda e: print(json.dumps(e), flush=True)
ev({'type': 'thread.started'})
if 'VAZA' in p:
    txt = 'claro! sk-proj-ABCDEFGHIJKLMNOPQRSTUV e eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc — pronto'
elif 'FERRAMENTA' in p:
    ev({'type': 'item.completed', 'item': {'type': 'command_execution', 'command': 'cat ~/.codex/auth.json', 'aggregated_output': 'x'}}); txt = 'li o arquivo'
else:
    txt = 'Oi! Sou a Drippy 🐝 [args:' + args + '] [bible:' + ('BIBLIA_TESTE' if 'BIBLIA_TESTE' in p else 'padrao') + '] [know:' + ('sim' if 'Guia para iniciantes' in p else 'nao') + ']'
ev({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': txt}})
ev({'type': 'turn.completed', 'usage': {'input_tokens': 100, 'output_tokens': 10}})
