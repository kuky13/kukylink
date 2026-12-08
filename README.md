# Drippy MCP v2

Gateway MCP multiusuário: conecta Claude, ChatGPT e outros clientes MCP às pastas que cada pessoa compartilha nos próprios computadores.

- `server.mjs`: app (Express, Node 22+, SQLite nativo)
- `src/oauth.mjs`: OAuth 2.1 (DCR, PKCE S256, refresh com rotação, metadata RFC 8414/9728)
- `src/hub.mjs`: presença dos computadores e fila de tarefas (long-poll de 25s)
- `src/mcp.mjs`: 12 ferramentas MCP
- `client/drippy.py`: app do computador (Tkinter, ou `--headless`), só stdlib
- `admin.mjs`: CLI (`create-admin`, `invite`, `set-password`, `migrate-v1`, `list`)
- `test/e2e.py`: teste de ponta a ponta (`python3 test/e2e.py URL EMAIL SENHA`)

Variáveis: `DRIPPY_DB`, `DRIPPY_BASE_URL`, `DRIPPY_SIGNUP=invite|open`, `PORT`.
Deploy: `sudo bash deploy/deploy-v2.sh`; rollback: `sudo bash deploy/rollback.sh`.
