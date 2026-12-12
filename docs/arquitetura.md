# Arquitetura do Kukylink

Este documento explica como as peças conversam. Para rodar localmente, veja o [README](../README.md#-para-programadores-rodar-tudo-na-sua-máquina).

## As três peças

| Peça | Onde | Faz o quê |
|---|---|---|
| **Cliente de IA** | Claude, ChatGPT, Claude Code, Codex... | fala MCP (Streamable HTTP) com o servidor, autenticado por OAuth 2.1 ou token |
| **Servidor** | `server.mjs` + `src/` | contas, painel web, OAuth, ferramentas MCP, fila de tarefas, aprovações |
| **Agente** | `client-node/kukylink.mjs` | roda no computador ou celular, busca tarefas e executa dentro da pasta liberada |

O agente **só faz conexões de saída** (HTTPS para o servidor). Por isso funciona atrás de qualquer roteador, sem abrir portas.

## 1. Pareamento (ligar um computador à conta)

Segue a ideia do *device authorization grant* (RFC 8628):

```
agente                         servidor                         você (navegador)
  │ POST /api/pair/start  ───────>│ cria código ABCD-1234            │
  │<── device_code, user_code ────│                                  │
  │ mostra o código e abre ───────────────────────────────────────> /parear?codigo=ABCD-1234
  │ POST /api/pair/poll (a cada 3 s) │<──── você aprova logado ───────│
  │<── token do computador + chave da IA local ───                   │
```

- O **token do computador** autentica o agente em `/node/*`.
- A **chave da IA local** (`api_tokens.full = 1`) deixa uma IA que roda naquele computador (Codex, Muse, uma VM) usar a conta pelo comando `kukylink` sem aprovação. Remover o computador apaga as duas.
- Tudo fica em `~/.kukylink/config.json` com permissão `600`.

## 2. Presença e tarefas (long-poll)

O agente chama `POST /node/poll` em laço, com `wait: 25`. O servidor segura a resposta por até 25 segundos:

- se chegar uma tarefa, responde na hora com `{job}`;
- se não, responde `{job: null}` e o agente chama de novo.

Junto, o agente manda o que permite (`caps`: edição, comandos, aprovação, modo admin) e a versão. Toda resposta traz `latest`, a versão mais nova do agente, que se atualiza sozinho quando ela muda.

Quando a IA chama uma ferramenta, `src/hub.mjs` (`dispatch`):

1. confere se o computador é da conta e está online;
2. confere se ele permite a ação (`caps.write`, `caps.commands`, modo admin);
3. se for comando e precisar de aprovação, guarda em `approvals` e espera o dono no painel;
4. senão, põe na fila do computador e entrega no próximo poll;
5. o agente executa e devolve em `POST /node/result`; o resultado volta para a IA.

O estado de presença e a fila ficam **em memória** (um processo só). O banco SQLite guarda contas, computadores, tokens, atividade e permissões.

## 3. Aprovações

Comandos (`run_command`, só em `/mcp/avancado`) pedem aprovação, a menos que:

- a conexão seja a chave da IA local do computador (`full`);
- o computador esteja com **aprovação "sempre"** (`caps.approval = 'none'`);
- o dono tenha aprovado **"este e os próximos"** por um prazo (1 hora a 1 ano), guardado em `devices.trust_until`;
- seja uma chamada no modo admin já liberado.

O painel busca `/painel/aprovacoes.json` a cada 3 segundos e decide em `POST /painel/aprovacoes/:id` (`aprovar`, `sempre` com `prazo`, `recusar`).

## 4. Modo admin

Por padrão a IA só enxerga a pasta compartilhada. O modo admin abre o computador inteiro:

| Modo no computador | Comportamento |
|---|---|
| `off` | não existe |
| `ask` (padrão) | a IA chama `start_admin_mode`, o dono aprova no painel e a sessão vale 30 minutos |
| `always` | sem pedir |

Mesmo no modo admin, arquivos secretos seguem bloqueados e a raiz do disco e a pasta pessoal nunca são apagadas.

## 5. Permissões pelo site e pelo terminal

As permissões de um computador (edição, comandos, aprovação, admin) podem mudar dos dois lados. Quem decidiu por último vence, usando o relógio do servidor:

- **Mudou no site:** o servidor grava `devices.settings` e `settings_at` e acorda o poll do agente, que recebe `{settings, settings_at}`, aplica e salva.
- **Mudou no terminal:** o agente marca `settings_dirty`; no próximo poll o servidor grava o estado do computador e devolve `settings_ack`.
- `kukylink site off` faz o agente recusar mudanças vindas do site.

## 6. OAuth para as IAs

`src/oauth.mjs` implementa o que os clientes MCP esperam:

- metadados em `/.well-known/oauth-authorization-server` (RFC 8414) e `/.well-known/oauth-protected-resource/...` (RFC 9728);
- registro dinâmico de clientes (`/oauth/register`);
- autorização com PKCE S256 (`/oauth/authorize`), troca e refresh com rotação (`/oauth/token`), revogação (`/oauth/revoke`).

Tokens são guardados só como hash. Também dá para usar um token de API criado no painel (`Authorization: Bearer ...`).

## 7. Endereços MCP

| Endereço | Ferramentas |
|---|---|
| `/mcp` | arquivos: `list_devices`, `list_directory`, `read_file`, `file_info`, `search_files`, `grep`, `write_file`, `edit_file`, `create_directory`, `move_path`, `delete_path`, mais `start_admin_mode` e `end_admin_mode` |
| `/mcp/avancado` | as mesmas e `run_command` |

`/mcp` é o que vai para diretórios públicos de apps (que não aceitam executores genéricos). `/mcp/avancado` é para uso pessoal.

## 8. Banco de dados

SQLite nativo do Node (`node:sqlite`), arquivo único. Tabelas principais em `src/db.mjs`:

| Tabela | Guarda |
|---|---|
| `users`, `sessions`, `invites` | contas e sessões do site |
| `devices`, `pairings` | computadores, pareamentos, permissões salvas e liberações de comandos |
| `api_tokens`, `oauth_clients`, `oauth_codes`, `oauth_tokens` | acesso das IAs |
| `audit` | atividade (só o tipo de ação e o computador, 30 dias) |
| `support` | mensagens de suporte |

Migrações são aditivas (`addCols`): colunas novas são criadas na inicialização, nada é apagado.
