# Modernização do Kukylink (dez/2026)

Ramo `modernizacao`, só commits locais. Nada foi publicado, enviado ao GitHub nem instalado em produção.
Todos os números abaixo foram medidos nesta VPS (Hostinger KVM2, 2 vCPU, 7,8 GB), com outros serviços rodando ao mesmo
tempo; por isso têm ruído. Os scripts estão em `bench/` e os resultados podem ser reproduzidos.

## 1. Arquitetura original

- Servidor Node 22 + express, sem build: `server.mjs`, `src/*.mjs`, SQLite (`node:sqlite`, WAL).
- MCP Streamable HTTP sem estado: um `McpServer` novo por requisição, esquemas zod, OAuth 2.1.
- Agente (`client-node/kukylink.mjs`, via `npx`): long-poll `POST /node/poll` (25 s), resposta em `/node/result`,
  pareamento estilo RFC 8628, permissões sincronizadas site e terminal, aprovações pelo painel.
- Aprovações, tarefas e liberações temporárias ficam em memória (`src/hub.mjs`).

## 2. Gargalos encontrados

| Onde | Problema | Medida |
|---|---|---|
| `src/mcp.mjs` | `.describe()` criado a cada requisição entra no registro global do zod 4 (Map forte) e nunca sai: vazamento de cerca de 14 KB por chamada | heap 68, 104, 139, 174 MB a cada 2000 chamadas (com GC forçado) |
| SQLite | escritas síncronas em toda chamada (último uso do token, presença do computador) com `fsync` completo | 61% do CPU do servidor em escrita |
| `src/db.mjs` | `db.prepare` refeito a cada chamada; faltavam índices em `audit`, `devices(user_id)`, `api_tokens`, `sessions` | |
| Agente Node | `read_file` com offset lê o arquivo inteiro na RAM; lixeira sobrescreve nomes iguais; `stdin` aberto nos comandos; reconexão sem jitter; atualização sem assinatura | pico de 1,1 GB lendo o fim de um log de 200 MB |
| Painel | consulta o servidor a cada 3 s mesmo com a aba escondida | |

## 3. Arquitetura modernizada

- Servidor: mesmo código e mesma API, com as correções acima (seção 9).
- Agente: binário nativo em Rust (`agent-rs/`), mesmo protocolo, mesma configuração (`~/.kukylink/config.json`),
  mesmos comandos e mesmos nomes de serviço. O servidor e o painel reconhecem a versão `X-rust`.
- Guardian: modelos formais das regras críticas em AnTT (`guardian/`), fora da produção.

## 4. Código

Commits do ramo, do mais antigo ao mais novo:

1. `68d4cc7` Servidor: vazamento do MCP corrigido, 2,5x mais vazão.
2. `61d21c7` Agente Rust nativo.
3. `d499008` Guardian (AnTT).
4. `fcf7bc7` Planos dos apps nativos (checados por pesquisa).
5. `9248fc8` Painel não consulta com a aba escondida.
6. `b49f841` Benchmark dos agentes.
7. `33d2091` Apps só por download direto, sem lojas.

## 5. Componentes em Rust

`agent-rs/`: crate `kukylink` 3.22.0. Dependências: `ureq` (rustls), `serde_json`, `regex`, `base64`, `sha2`,
`ed25519-dalek`, `libc`. Sem tokio: uma thread no long-poll e até 4 tarefas em paralelo.
Diferenças de comportamento (todas para mais segurança, nenhuma funcionalidade removida):
- leitura em streaming (RAM limitada para qualquer tamanho de arquivo);
- lixeira com " (2)" em nomes repetidos;
- comandos com `stdin` fechado e grupo de processos encerrado no tempo limite;
- mover entre discos: copia, confere o tamanho e só então apaga o original; mover para dentro de si mesmo é recusado;
- autoatualização só com manifesto assinado (Ed25519, chave embutida no build); sem chave, nunca se atualiza.

## 6. Componentes mantidos em Node, e por quê

- **Servidor**: o gargalo era vazamento e escrita no disco, não a linguagem. Corrigido, ele passou de 59 para 145
  chamadas/s e parou de crescer na memória. Reescrever em Rust arriscaria login, OAuth, planos e pagamentos sem ganho
  medido que justifique.
- **Agente Node**: continua disponível (`npx kukylink`) como caminho de volta e para quem já usa.

## 7. Experimentos com Rattle

O compilador completo do Rattle precisa de 4 a 6 h em 12 núcleos e 32 GB; não cabe nesta VPS. Foi compilado o
**AnTT**, o verificador de provas que o Rattle usa (32 min, sem LTO para caber na memória). O Guardian foi escrito
direto em AnTT. Nada do Rattle entra no build do servidor nem do agente.

## 8. Propriedades verificadas e limites

Lista completa em `guardian/README.md`. Resumo: tarefa cancelada nunca volta a ser autorizada; aprovação vale uma
vez; liberação vencida não autoriza; computador pausado não recebe tarefas; nenhum comando roda sem aprovação do dono;
outro usuário ou computador não aprova, não pega nem cancela; mover só apaga o original depois da cópia confirmada.
50 teoremas aceitos com `--no-cache`.

Ligação com o código real: `guardian/diff.mjs` roda o `src/hub.mjs` verdadeiro em 1511 sequências de eventos e o AnTT
confirma que o modelo prevê todas (1511 de 1511). Com um erro proposital no modelo, 165 cenários e 3 provas falham.

**Limite**: as provas valem para os modelos. A implementação é coberta por teste diferencial (amostragem) e leitura,
não por prova. Concorrência, reinício do servidor, relógio, rede e autenticação estão fora do modelo.

## 9. Antes e depois

### Servidor (`bench/server-bench.mjs`)

| Medida | Antes | Depois |
|---|---|---|
| RAM parado | 109 MB | 108 MB |
| tools/call p50 / p95 / p99 | 13,1 / 35,3 / 81 ms | 5,8 / 19,5 / 46 ms |
| tools/list p50 | 5,65 ms | 4,0 ms |
| Vazão (32 em paralelo) | 59,1 chamadas/s | 144,8 chamadas/s |
| CPU por chamada | 9,0 ms | 5,4 ms |
| RAM depois da carga | 746 MB | 230 MB |
| 1000 computadores parados: RAM | 745 MB | 231 MB |
| 1000 computadores parados: CPU | 5,2% | 5,7% |
| 1000 computadores parados: p50 / p99 | 52 / 150 ms | 27 / 64 ms |

### Agente (`bench/agent-bench.mjs`, mesma carga: 2000 arquivos e um log de 200 MB)

| Medida | Node | Rust | Meta |
|---|---|---|---|
| Da partida até online | 428 ms | 78 ms | < 500 ms |
| RAM parado | 67,5 MB | 4,1 MB | < 10 MB |
| CPU parado (60 s) | 0,3% | 0,0% | < 0,1% |
| Ler arquivo pequeno p50 | 13,0 ms | 9,3 ms | |
| grep em 2000 arquivos p50 | 32,1 ms | 15,8 ms | |
| search_files p50 | 42,7 ms | 16,6 ms | |
| Ler o fim de 200 MB p50 | 2345 ms | 142 ms | |
| Pico de RAM | 1,17 GB | 5,3 MB | |
| Tamanho instalado | 72 KB + Node.js | 2,8 MB, nada mais | < 10 MB |

As quatro metas do agente foram atingidas. As latências incluem a ida e volta pelo servidor e pelo MCP.

## 10. Testes

- Suíte completa (`verificar.sh`: sintaxe, HTML, e2e, planos, drippy, oficina, nível, billing, skills, kapcut,
  entrega, segurança) contra o ramo: tudo ok, exceto uma falha intermitente em `kapcut` que também aparece no `main`
  (seção 12).
- `test/e2e_npx.py` contra o binário Rust (`KUKYLINK_AGENT_BIN=...`): TUDO OK.
- `cargo test --release`: 13 de 13 (regras de segredo idênticas às do Node, assinatura, utilitários, ferramentas,
  leitura de arquivo grande).
- Guardian: `bash guardian/check.sh` sai com 0 (1562 declarações aceitas).

## 11. Redução de recursos (a partir das medidas)

- Em cada computador do usuário: cerca de 63 MB de RAM a menos parado (67,5 para 4,1 MB) e sem precisar do Node.
  Nesta VPS rodam hoje dois agentes Node (cerca de 92 MB cada pelo `ps`).
- No servidor: a memória para de crescer com o uso (746 para 230 MB depois da mesma carga) e cabe 2,5x mais chamadas
  no mesmo CPU. A mesma VPS aguenta mais clientes antes de precisar de plano maior.

## 12. Pendências

- Compilação cruzada para Windows, macOS e ARM (o `ring` precisa de compilador C cruzado; caminho provável:
  `cargo-zigbuild` em CI).
- Servir o manifesto assinado e os binários Rust no servidor (`/kukylink/rs/manifest.json` e `.sig`) e gerar a chave
  de assinatura (fica com o dono, fora do repositório).
- Workflow de release com build e assinatura (não testável aqui sem push).
- Teste diferencial para `Trust`, `Admin`, `Transfer` e `Dispatch` do Guardian.
- `kapcut`: upload recusado às vezes fecha a conexão antes da resposta (já acontece no `main`).
- `bench/agent-bench.mjs` mostra o tamanho errado do executável do Node (lê um atalho).
- Apps nativos: só planejamento e prévia visual; nada implementado ainda.

## 13. Como compilar, instalar, migrar e voltar

```bash
# compilar o agente
cd agent-rs
KUKYLINK_UPDATE_PUBKEY=<chave pública hex> cargo build --release   # sem a chave: nunca se autoatualiza
# instalar num computador que já usa o agente Node (mesma config, mesmo pareamento)
./target/release/kukylink stop
./target/release/kukylink instalar      # copia para ~/.kukylink/bin, cria o serviço com o mesmo nome
./target/release/kukylink status
# voltar para o Node
kukylink stop && npx kukylink@latest instalar

# testes
DRIPPY_DB=/tmp/teste.sqlite node bench/server-bench.mjs
BENCH_TMP=/tmp/kl node bench/agent-bench.mjs --rust agent-rs/target/release/kukylink
KUKYLINK_AGENT_BIN=agent-rs/target/release/kukylink python3 test/e2e_npx.py <url> <email> <senha>
ANTT_DIR=/caminho/rattle/antt bash guardian/check.sh
```
