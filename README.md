# Kukylink

Conecte o Claude, o ChatGPT e outros clientes MCP aos arquivos do seu computador, só na pasta que você liberar e só com as permissões que você ativar.

Versão hospedada (grátis): **https://mcp.kuky.solutions**

## Como funciona

```
Claude / ChatGPT  ──MCP + OAuth──>  servidor Kukylink  <──long-poll──  agente no seu computador
```

1. Você cria uma conta e roda no computador:
   `npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz`
2. O agente mostra um código, você aprova no painel e ele fica rodando em segundo plano.
3. No Claude ou no ChatGPT, adicione o conector `https://mcp.kuky.solutions/mcp` e faça login.

**IA que roda no próprio computador (Muse, Codex, agente numa VM):** ao aprovar o código, o computador também recebe uma chave com acesso total à conta. A IA dali usa direto pelo terminal:

```
kukylink computadores
kukylink rodar NOME-DO-PC "comando"
kukylink chamar read_file '{"device":"NOME-DO-PC","path":"nota.txt"}'
kukylink ferramentas
kukylink mcp        # servidor MCP local (stdio)
```

Comandos por essa chave rodam sem aprovação. Remover o computador no painel apaga a chave junto.

O agente só enxerga uma pasta (por padrão `~/Kukylink`), nunca lê arquivos de senhas e chaves, manda o que for apagado para uma lixeira recuperável e registra tudo que a IA fez. Comandos de terminal só existem no endereço `/mcp/avancado` e cada um precisa ser aprovado no painel.

## Plugin do Claude Code

```
/plugin marketplace add kuky13/kukylink
/plugin install kukylink@kukylink
```

## Estrutura

| Caminho | O que é |
|---|---|
| `server.mjs` | app web (Express 5, Node 22.5+, SQLite nativo `node:sqlite`) |
| `src/oauth.mjs` | OAuth 2.1: registro dinâmico, PKCE S256, refresh com rotação, metadados RFC 8414 e 9728 |
| `src/mcp.mjs` | ferramentas MCP (listar, ler, buscar, escrever, mover, apagar, comandos aprovados) |
| `src/hub.mjs` | presença dos computadores e fila de tarefas |
| `src/security.mjs`, `src/account.mjs` | 2 etapas (TOTP), códigos de recuperação, e-mail e WhatsApp de recuperação, troca de senha |
| `src/traffic.mjs` | monitor de tráfego, franquias e limite de velocidade |
| `src/views*.mjs`, `public/static` | páginas e estilo |
| `client-node/kukylink.mjs` | agente do computador (Node, sem dependências) |
| `client/drippy.py` | agente antigo em Python (só biblioteca padrão) |
| `whatsapp/` | serviço opcional que envia códigos pelo WhatsApp (Baileys) |
| `claude-marketplace/` | plugin para o Claude Code |
| `deploy/openai-plugin/` | pacote do app para o ChatGPT |
| `admin.mjs` | CLI de administração (`create-admin`, `invite`, `set-password`, `list`) |
| `test/` | testes de ponta a ponta em Python |

## Rodar o seu próprio servidor

```bash
npm ci
DRIPPY_DB=./kukylink.sqlite node admin.mjs create-admin voce@exemplo.com "Seu Nome"   # mostra a senha gerada
DRIPPY_BASE_URL=https://seu.dominio DRIPPY_SIGNUP=open DRIPPY_DB=./kukylink.sqlite PORT=18771 node server.mjs
```

Coloque um proxy HTTPS na frente (Caddy, nginx). Variáveis úteis:

| Variável | Padrão | Para quê |
|---|---|---|
| `DRIPPY_BASE_URL` | | URL pública do servidor |
| `DRIPPY_DB` | `/var/lib/drippy-mcp/v2.sqlite` | banco SQLite |
| `DRIPPY_SIGNUP` | `invite` | `open` libera o cadastro |
| `PORT` | `18771` | porta HTTP (escuta só em 127.0.0.1) |
| `KUKYLINK_KEY_FILE` | ao lado do banco | chave que criptografa os segredos de 2 etapas (guarde um backup) |

O envio de e-mail (SMTP) e o WhatsApp são configurados pelo painel em `/admin/canais`.

Para o agente apontar para o seu servidor, gere o pacote com `deploy/build-agent.sh` e use `npx -y --allow-remote=all https://seu.dominio/kukylink.tgz`.

## Testes

```bash
node server.mjs &   # com DRIPPY_DB apontando para um banco de teste
python3 test/e2e.py http://127.0.0.1:18771 admin@exemplo.com SENHA
```

## Apoie

O Kukylink é grátis. Se ele te ajudou, que tal agradecer a equipe com um cafezinho? Pix: **kuky.editor@gmail.com** (André Ribeiro Lima) ou pelo QR em https://mcp.kuky.solutions/cafe

## Licença

MIT. Veja `LICENSE`.
