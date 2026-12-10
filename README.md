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

### Modo admin (computador inteiro)

Vem ligado com aprovação: a IA pede e você libera cada sessão. Quem decide o modo é o próprio computador:

```
npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz admin on      # padrão: a IA pede, você aprova no painel (vale 30 min)
npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz admin sempre  # a IA usa sem pedir
npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz admin off     # só a pasta compartilhada
```

Em qualquer conector (`/mcp` ou `/mcp/avancado`) a IA chama `start_admin_mode` com o motivo. Você recebe o aviso (e-mail, WhatsApp ou Discord, como escolheu) e libera ou recusa no painel. Com a sessão aberta, as ferramentas aceitam `admin=true`: caminhos absolutos em qualquer lugar e comandos sem aprovar um por um. A sessão acaba em 30 minutos, com `end_admin_mode` ou no botão "Encerrar modo admin" do painel. Mesmo no modo admin, arquivos de senhas e chaves continuam bloqueados, a raiz do disco e a pasta pessoal não são apagadas, e o que for apagado vai para `~/.kukylink-lixeira`. A IA que roda num computador pareado (chave de acesso total) usa o modo admin sem pedir. O agente roda com o seu usuário, nunca como root.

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
| `src/security.mjs`, `src/account.mjs` | 2 etapas (TOTP), códigos de recuperação, e-mail e WhatsApp de recuperação, troca de senha, avisos de segurança por canal |
| `src/social.mjs` | entrar com Google e Discord (OAuth 2.0) e com código pelo WhatsApp ou Discord |
| `src/traffic.mjs` | monitor de tráfego, franquias e limite de velocidade |
| `src/views*.mjs`, `public/static` | páginas e estilo |
| `client-node/kukylink.mjs` | agente do computador (Node, sem dependências) |
| `client/drippy.py` | agente antigo em Python (só biblioteca padrão) |
| `whatsapp/` | serviço opcional que envia códigos e avisos pelo WhatsApp (Baileys) |
| `discord/` | bot opcional do Discord que envia códigos e avisos por mensagem direta (discord.js) |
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

O envio de e-mail (SMTP), o WhatsApp, o bot do Discord e o login com Google e Discord são configurados pelo painel em `/admin/canais`, que mostra o passo a passo de cada um. Os botões de login só aparecem depois de configurados.

### Login fácil e avisos de segurança

- **Entrar com Google:** crie um ID do cliente OAuth (Aplicativo da Web) no Google Cloud com o redirect `https://seu.dominio/entrar/google/retorno`.
- **Entrar com Discord e bot:** crie um app em discord.com/developers com o redirect `https://seu.dominio/entrar/discord/retorno`, gere o token do bot, crie um servidor no Discord e convide o bot. O Discord só deixa bots mandarem mensagem para quem está num servidor em comum; quem liga o Discord entra nesse servidor sozinho. O bot roda como serviço (`deploy/kukylink-discord.service`), igual ao do WhatsApp.
- **Entrar só com código:** sem senha, com um código enviado por e-mail, WhatsApp ou Discord, ou só com o código do app autenticador (para quem ativou a verificação em 2 etapas) ou um código de recuperação. Quem perdeu a senha entra assim e cria outra na hora (`/painel/nova-senha`, liberado por 15 minutos depois do login).
- Todos os jeitos de entrar continuam pedindo a verificação em 2 etapas, se ela estiver ligada.
- **Avisos:** login, chave de acesso criada, computador ou IA conectados, senha e 2 etapas alteradas geram aviso. Cada pessoa escolhe em Segurança onde receber (e-mail, WhatsApp, Discord, qualquer combinação). O padrão é e-mail e WhatsApp.

Para o agente apontar para o seu servidor, gere o pacote com `deploy/build-agent.sh` e use `npx -y --allow-remote=all https://seu.dominio/kukylink.tgz`.

## Versões e atualizações

- **Versão:** `deploy/versao.sh` mostra a atual; `deploy/versao.sh 3.3.0` troca em todos os arquivos (site, app dos computadores, plugins). A versão aparece no rodapé do site, no painel (cada computador), no admin, nos e-mails, no WhatsApp, em `/health` e no `kukylink status`.
- **Servidor:** o `kukylink-update.timer` procura commits novos no `main` do GitHub a cada 5 minutos (`deploy/atualizar-servidor.sh`). A versão nova só entra no ar se subir num teste rápido; se o servidor não voltar, ele restaura a anterior.
- **Computadores:** cada resposta do servidor diz qual é o app mais novo, então os computadores conectados se atualizam em segundos depois que a versão nova entra no ar. Qualquer comando (`kukylink status`, `start`...) também confere antes de rodar, e `kukylink atualizar` força. Se o servidor estiver fora do ar, o app busca a atualização direto no GitHub.

Para lançar: `deploy/versao.sh X.Y.Z`, commit e push. O resto é automático.

## Testes

```bash
node server.mjs &   # com DRIPPY_DB apontando para um banco de teste
python3 test/e2e.py http://127.0.0.1:18771 admin@exemplo.com SENHA
```

`test/e2e_social.py` testa o login com Google, Discord e código usando provedores falsos (`test/mock_providers.py`); as instruções estão no topo do arquivo.

## Apoie

O Kukylink é grátis. Se ele te ajudou, que tal agradecer a equipe com um cafezinho? Pix: **kuky.editor@gmail.com** (André Ribeiro Lima) ou pelo QR em https://mcp.kuky.solutions/cafe

## Licença

MIT. Veja `LICENSE`.
