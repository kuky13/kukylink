<div align="center">

<img src="public/static/icon.svg" width="88" alt="Kukylink">

# Kukylink

**Sua IA (Claude, ChatGPT, Codex, Muse...) mexendo nos arquivos do seu computador e do seu celular, só onde você deixar.**

Grátis · Código aberto (MIT) · Sem instalar nada pesado · Windows, macOS, Linux e Android

[**Usar agora (grátis)**](https://mcp.kuky.solutions) · [Começar como programador](#-para-programadores-rodar-tudo-na-sua-máquina) · [Como funciona](#-como-funciona) · [Segurança](#-segurança) · [Contribuir](CONTRIBUTING.md)

</div>

---

## O que é

Você conversa com uma IA no navegador ou no celular, mas os seus arquivos estão no computador. Hoje você fica baixando, anexando e copiando de um lado para o outro.

O **Kukylink** liga as duas pontas. Ele é um conector [MCP](https://modelcontextprotocol.io), o padrão que Claude, ChatGPT e outras IAs usam para acessar ferramentas. Com ele a IA consegue:

- **achar e ler** arquivos ("onde está o contrato que eu baixei semana passada?");
- **criar, editar, mover e organizar** ("organize minha pasta Downloads por tipo");
- **rodar comandos** no terminal, cada um aprovado por você (ou sempre liberado, se você quiser);
- usar **vários computadores e o celular** na mesma conta.

Tudo isso **só na pasta que você liberar** e só com as permissões que você ligar.

## 🚀 Comece em 3 passos (usuário)

1. **Crie sua conta** em https://mcp.kuky.solutions (só para maiores de 18 anos)
2. **Conecte o computador.** Abra o terminal e rode (precisa do [Node.js 18+](https://nodejs.org)):
   ```bash
   npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz
   ```
   Ele mostra um código, você aprova no site e pronto: fica rodando em segundo plano e liga sozinho com o computador.
3. **Conecte sua IA.** No Claude ou no ChatGPT, adicione um conector com o endereço abaixo e faça login:
   ```
   https://mcp.kuky.solutions/mcp
   ```
   O painel do site tem um prompt pronto para cada IA (Claude, ChatGPT, Gemini, Muse, Claude Code, Codex e outras): copie, cole no chat dela e ela te guia.

Depois peça, por exemplo: *"liste os arquivos da minha pasta Kukylink"*.

Nunca usou algo assim? O **[Guia para iniciantes](https://mcp.kuky.solutions/guia)** explica cada parte com palavras simples, e os botões **?** do painel mostram uma dica rápida a qualquer hora.

**No celular (Android):** instale o [Termux](https://f-droid.org/packages/com.termux/), rode `pkg install nodejs` e depois o mesmo comando do passo 2.

### O painel no terminal

Depois de instalado, digite só isto em qualquer terminal:

```bash
kukylink
```

Abre um painel com o status, as permissões e atalhos de uma tecla: iniciar ou parar, reconectar, desconectar, abrir o painel web, ligar ou desligar cada permissão, ver os logs e atualizar. Se o Kukylink estiver parado, o painel pergunta se você quer iniciar.

<details>
<summary><b>Todos os comandos do terminal</b></summary>

| Comando | O que faz |
|---|---|
| `kukylink` | abre o painel (na primeira vez, instala e pareia) |
| `kukylink status` | só o quadro de status |
| `kukylink start` / `stop` | inicia / para |
| `kukylink logs` | últimos registros |
| `kukylink pasta CAMINHO` | troca a pasta que a IA enxerga |
| `kukylink edicao on\|off` | deixa a IA criar e mudar arquivos |
| `kukylink comandos on\|off` | deixa a IA rodar comandos |
| `kukylink aprovacao pedir\|sempre` | cada comando pede aprovação no painel, ou sempre liberado |
| `kukylink admin on\|sempre\|off` | computador inteiro: com aprovação, sempre, ou nunca |
| `kukylink liberar-tudo` / `padrao` | libera tudo / volta ao padrão seguro |
| `kukylink site on\|off` | deixa ou não o site mudar estas permissões |
| `kukylink atualizar` | instala a versão mais nova agora (ela também se atualiza sozinha) |
| `kukylink desinstalar` | remove do computador (seus arquivos ficam) |
| `kukylink ajuda` | lista tudo |

No Windows, o comando `kukylink` funciona num terminal aberto depois da instalação. Antes disso, use o comando completo do `npx` seguido do subcomando.

</details>

## 🧠 Como funciona

```
┌──────────────┐   MCP + OAuth    ┌──────────────────┐   long-poll (HTTPS)   ┌────────────────────┐
│ Claude       │ ───────────────> │ servidor         │ <──────────────────── │ agente no seu      │
│ ChatGPT      │                  │ Kukylink         │                       │ computador/celular │
│ Codex, Muse  │ <─────────────── │ (este repo)      │ ────── tarefa ──────> │ (client-node)      │
└──────────────┘    resultado     └──────────────────┘                       └────────────────────┘
```

1. A **IA** chama uma ferramenta MCP (por exemplo `read_file`) no servidor, autenticada por OAuth.
2. O **servidor** confere a conta e as permissões do computador e, se for um comando, pede sua aprovação no painel.
3. O **agente** no seu computador mantém uma conexão de saída (long-poll), então **não precisa abrir porta nem mexer no roteador**. Ele recebe a tarefa, executa dentro da pasta liberada e devolve o resultado.

Pareamento, fila de tarefas, aprovações, modo admin e sincronização de permissões estão explicados em [docs/arquitetura.md](docs/arquitetura.md).

## 🔒 Segurança

- **Uma pasta só.** Por padrão a IA enxerga apenas `~/Kukylink`. O resto do computador só com o **modo admin**, que pede sua aprovação a cada sessão de 30 minutos (ou fica sempre ligado, se você escolher).
- **Segredos nunca saem.** `.env`, chaves SSH, `.pem`, cookies e senhas de navegador são bloqueados para leitura, escrita e busca, até no modo admin.
- **Nada se perde.** O que a IA apaga vai para uma lixeira (`.kukylink-lixeira`).
- **Você aprova.** Comandos pedem aprovação no painel. Dá para aprovar um, aprovar os próximos por um tempo (de 1 hora a 1 ano) ou liberar sempre.
- **Você vê tudo.** O painel mostra a atividade e você recebe avisos (e-mail, WhatsApp ou Discord) quando algo sensível acontece.
- **Conta protegida.** Verificação em 2 etapas, códigos de recuperação, login com Google, Discord ou código.
- **Sem privilégios.** O agente roda com o seu usuário, nunca como root ou administrador.
- **Só para adultos.** O cadastro pede a data de nascimento e recusa quem tem menos de 18 anos. Contas antigas confirmam uma vez. Seguindo o ECA Digital (Lei 15.211/2025), a data é usada só nessa conferência e descartada: guardamos apenas que a pessoa confirmou ter 18 ou mais. Conta que informar idade menor fica bloqueada (site, IAs conectadas e tokens).

Achou uma falha? Veja [SECURITY.md](SECURITY.md).

## 👩‍💻 Para programadores: rodar tudo na sua máquina

Você precisa de **Node.js 22.5+** (usa o SQLite nativo do Node) e, para os testes, **Python 3.10+**. Nenhum banco externo.

```bash
git clone https://github.com/kuky13/kukylink.git
cd kukylink
npm ci

# 1. crie seu usuário admin (a senha gerada aparece na tela)
npm run admin -- create-admin voce@exemplo.com "Seu Nome"

# 2. suba o servidor em http://127.0.0.1:18771 (reinicia sozinho quando você salva um arquivo)
npm run dev
```

Abra http://127.0.0.1:18771 e entre com o e-mail e a senha do passo 1. Porta ocupada? Use outra nos dois terminais: `PORT=18781 npm run dev` e `PORT=18781 npm run agente`. Tudo do ambiente local fica na pasta `.dev/` (banco, chave e agente de teste); apague para começar do zero.

Agora conecte um "computador": o próprio agente, apontando para o seu servidor local.

```bash
# em outro terminal, na pasta do repo
npm run agente
```

Aprove o código no navegador. Para testar as ferramentas sem uma IA, crie um token em **Painel → Tokens de API** e chame o MCP direto:

```bash
curl -s http://127.0.0.1:18771/mcp -H "Authorization: Bearer SEU_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_directory","arguments":{"path":"."}}}'
```

Ou ligue no Claude Code: `claude mcp add --transport http kukylink-dev http://127.0.0.1:18771/mcp/avancado`.

### Por onde começar a ler o código

| Quero entender... | Comece por |
|---|---|
| as ferramentas que a IA vê | [`src/mcp.mjs`](src/mcp.mjs) |
| como o pedido chega no computador | [`src/hub.mjs`](src/hub.mjs) (presença, fila, aprovações, modo admin) |
| o agente que roda no computador | [`client-node/kukylink.mjs`](client-node/kukylink.mjs) (um arquivo, sem dependências) |
| o login das IAs (OAuth 2.1) | [`src/oauth.mjs`](src/oauth.mjs) |
| as páginas do site | [`src/views.mjs`](src/views.mjs), [`public/static`](public/static) |
| rotas e painel | [`server.mjs`](server.mjs) |

<details>
<summary><b>Mapa completo do repositório</b></summary>

| Caminho | O que é |
|---|---|
| `server.mjs` | app web (Express 5, Node 22.5+, SQLite nativo `node:sqlite`) |
| `src/oauth.mjs` | OAuth 2.1: registro dinâmico, PKCE S256, refresh com rotação, metadados RFC 8414 e 9728 |
| `src/mcp.mjs` | ferramentas MCP (listar, ler, buscar, escrever, mover, apagar, comandos, modo admin) |
| `src/hub.mjs` | presença dos computadores, fila de tarefas, aprovações, modo admin, permissões |
| `src/db.mjs` | esquema SQLite e migrações |
| `src/security.mjs`, `src/account.mjs` | 2 etapas (TOTP), recuperação, troca de senha, avisos de segurança por canal |
| `src/social.mjs` | entrar com Google e Discord e com código pelo WhatsApp ou Discord |
| `src/traffic.mjs` | monitor de tráfego, franquias e limite de velocidade |
| `src/views*.mjs`, `public/static` | páginas, estilo e o JavaScript do site |
| `client-node/kukylink.mjs` | agente do computador e painel do terminal (Node, sem dependências) |
| `client/drippy.py` | agente antigo em Python (só biblioteca padrão) |
| `whatsapp/`, `discord/` | serviços opcionais que mandam códigos e avisos |
| `claude-marketplace/` | plugin para o Claude Code |
| `deploy/` | deploy, atualização automática, versão e serviços systemd |
| `admin.mjs` | CLI de administração (`create-admin`, `invite`, `set-password`, `list`) |
| `test/` | testes de ponta a ponta em Python |

</details>

### Testes

```bash
npm run dev    # num terminal, com um .dev/ novo
python3 test/e2e.py http://127.0.0.1:18771 voce@exemplo.com SENHA       # site, OAuth e ferramentas
python3 test/e2e_npx.py http://127.0.0.1:18771 voce@exemplo.com SENHA   # agente real: pareamento, aprovações, permissões
```

Cada teste imprime `PASS` ou `FAIL` por item e termina com `TUDO OK`. Os testes criam computadores e tokens, então rode cada um com um banco novo (apague `.dev/` e crie o admin de novo). `test/e2e_social.py`, `test/e2e_security.py`, `test/e2e_idade.py` e `test/e2e_privacidade.py` (termos, cookies, aparelhos conectados, Seus dados e backups) e `test/e2e_planos.py` (planos, Pix, limite do Free, Infinito) explicam no topo o que precisam.

## 🏠 Rodar o seu próprio servidor (produção)

```bash
npm ci
DRIPPY_DB=/var/lib/kukylink/db.sqlite node admin.mjs create-admin voce@exemplo.com "Seu Nome"
DRIPPY_BASE_URL=https://seu.dominio DRIPPY_SIGNUP=open DRIPPY_DB=/var/lib/kukylink/db.sqlite PORT=18771 node server.mjs
```

Coloque um proxy HTTPS na frente (Caddy ou nginx). O servidor escuta só em `127.0.0.1`.

| Variável | Padrão | Para quê |
|---|---|---|
| `DRIPPY_BASE_URL` | | URL pública do servidor |
| `DRIPPY_DB` | `/var/lib/drippy-mcp/v2.sqlite` | banco SQLite |
| `DRIPPY_SIGNUP` | `invite` | `open` libera o cadastro |
| `PORT` | `18771` | porta HTTP |
| `KUKYLINK_KEY_FILE` | ao lado do banco | chave que criptografa os segredos de 2 etapas (**faça backup**) |

E-mail (SMTP), WhatsApp, bot do Discord e login com Google e Discord são configurados no próprio site, em `/admin/canais`, com o passo a passo de cada um. Os botões de login só aparecem depois de configurados.

Para o agente usar o seu servidor, gere o pacote com `deploy/build-agent.sh` e instale com `npx -y --allow-remote=all https://seu.dominio/kukylink.tgz`.

<details>
<summary><b>Versões e atualização automática</b></summary>

- `deploy/versao.sh X.Y.Z` troca a versão em todos os lugares (site, agente, plugins).
- No servidor oficial, um timer do systemd (`kukylink-update.timer`) busca o `main` do GitHub a cada 5 minutos, testa a versão nova numa porta separada e só então troca. Se falhar, volta para a anterior (`deploy/atualizar-servidor.sh`).
- Os agentes recebem a versão mais nova em toda resposta do servidor e se atualizam em segundos.

</details>

## 🤝 Contribua

Ideias, bugs e pull requests são bem-vindos. O [CONTRIBUTING.md](CONTRIBUTING.md) tem o passo a passo, as regras de estilo e boas primeiras tarefas.

## ☕ Apoie

O Kukylink é grátis. Se ele te ajudou, que tal agradecer com um cafezinho? Pix: **kuky.editor@gmail.com** (André Ribeiro Lima) ou pelo QR em https://mcp.kuky.solutions/cafe

## English summary

Kukylink is a free, open source (MIT) MCP gateway that lets Claude, ChatGPT and other AI clients work with files on your own computers and Android phone. A tiny agent (`npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz`) keeps an outbound long-poll connection, so no ports are opened. Access is limited to one shared folder, secrets are always blocked, deletions go to a trash folder, terminal commands need your approval, and a whole-computer "admin mode" is opt-in. To hack on it: `npm ci`, `npm run admin -- create-admin you@example.com "You"`, `npm run dev`, then open http://127.0.0.1:18771. The UI and docs are in Brazilian Portuguese; issues and PRs in English are welcome.

## Licença

[MIT](LICENSE). Use, copie, modifique e distribua à vontade.
