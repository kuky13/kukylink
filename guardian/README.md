# Kukylink Guardian (experimental)

Modelos formais das regras críticas do Kukylink, verificados com o **AnTT**, o verificador de provas do projeto
[Rattle](https://github.com/anthropics/rattle) (prévia de pesquisa da Anthropic). Nada aqui roda em produção:
o servidor e o agente não importam esta pasta, e o Rattle não entra em nenhum build.

## O que foi provado (sobre o MODELO)

| Arquivo | Propriedade | Teorema |
|---|---|---|
| `Job.antt` | Tarefa terminada (concluída, recusada, expirada ou cancelada por pausa) nunca volta a ser autorizada, qualquer que seja a sequência de eventos depois | `finished_stays`, `run_finished` |
| `Job.antt` | Uma aprovação ou recusa só vale uma vez: depois que a tarefa saiu de "aguardando", decidir de novo não muda nada | `approve_used_once`, `refuse_used_once` |
| `Job.antt` | Nenhum comando chega ao computador sem a aprovação do dono em algum ponto da sequência, por mais que outros usuários, outros computadores, recusas e pausas se misturem | `no_run_without_owner_approval` |
| `Job.antt` | Isolamento: outro usuário não aprova nem recusa; outro computador não pega, não responde e não cancela a tarefa | `other_user_cannot_*`, `other_device_cannot_*` |
| `Job.antt` | Pausar o computador encerra a tarefa e nada depois a entrega | `pause_ends` |
| `Trust.antt` | Liberação temporária ("aprovar esta e as próximas") vencida não autoriza; liberação de um usuário não vale para outro; vencida, o comando volta a pedir aprovação | `expired_denies`, `other_user_denies`, `trusted_means`, `expired_asks_again` |
| `Admin.antt` | Modo admin desligado no servidor nunca libera; desligado no computador vence o servidor; no modo "perguntar" exige sessão aprovada, viva e do mesmo usuário | `off_never`, `computer_off_never`, `ask_needs_session`, `session_expires`, `session_is_personal` |
| `Tela.antt` | Controle de tela: desligado no aparelho não vê nem age; outra conta nunca vê, aprova ou encerra; sessão "ver" nunca clica nem digita; pausar encerra; partindo sem sessão, a IA só vê a tela se o dono aprovou em algum ponto da sequência; sessão vence e é pessoal; chave de acesso total não pula a aprovação | `off_*`, `other_*`, `ver_never_acts`, `pause_ends`, `no_screen_without_owner_approval`, `session_expires`, `session_is_personal` |
| `Transfer.antt` | Mover entre discos só apaga o original depois da cópia confirmada; se a cópia falha, o original fica | `original_removed_only_after_confirmed_copy`, `failed_copy_keeps_original` |
| `Dispatch.antt` | Tarefa aceita foi para computador da própria conta, não pausado, online e com fila < 10; computador pausado ou de outra conta não recebe nada | `accepted_means`, `paused_gets_nothing`, `other_account_gets_nothing` |

## Ligação com o código real: teste diferencial

`diff.mjs` roda o **`src/hub.mjs` real** (banco temporário, nunca o de produção) com todas as sequências de até 3
eventos entre 2 usuários e 2 computadores, mais 400 sequências aleatórias de 4 a 8 eventos (1511 no total), e gera
`src/Diff.antt` com um teorema por sequência dizendo "o modelo termina onde o código real terminou". O AnTT confere
os 1511. Resultado da última execução: 1511 de 1511 iguais (403 aguardando, 211 na fila, 42 entregues, 855 terminadas; os números mudam um pouco entre execuções por causa do tempo).

Teste de mutação: tirando do modelo a checagem de dono na aprovação, o verificador recusa 3 provas e 165 cenários
diferenciais. Ou seja, o teste diferencial pega divergências desse tipo.

`diff-tela.mjs` faz o mesmo para o controle de tela: roda o `src/hub.mjs` real (pedir ver/controlar, aprovar e recusar
pelo dono e por outra conta, o dono iniciar pelo painel, pausar, encerrar, parar no próprio aparelho, ligar e desligar
no aparelho) com todas as sequências de até 3 eventos mais aleatórias (3255 no total), pergunta ao `dispatch` real o
que a IA pode fazer e gera `src/DiffTela.antt`. Resultado: 3255 de 3255 iguais (2338 nada, 405 só ver, 512 ver e
agir); o verificador admitiu as 3256 declarações. Em todas, o código real também confirmou que outra conta não vê nem
age. Mutação (versão anterior, com 1764 cenários): tirando do modelo a checagem de dono no encerrar, 6 cenários são
recusados. Provas novas: `device_stop_ends` (parar no aparelho encerra a sessão) e `own_needs_device` (o painel só
inicia se o aparelho tiver o controle ligado).
A expiração de 30 minutos não entra no diferencial (sem relógio); está só no modelo (`session_expires`).

## Limites (leia antes de citar)

- **Uma prova do modelo não é uma prova da implementação.** As provas valem para os arquivos `.antt`. A ligação com o
  JavaScript e o Rust vem só dos testes diferenciais (amostragem, não prova) e de leitura de código.
- `Trust`, `Admin`, `Transfer` e `Dispatch` ainda não têm teste diferencial; foram escritos lendo `src/hub.mjs`,
  `client-node/kukylink.mjs` e `agent-rs/src/workspace.rs`.
- O modelo de tarefa cobre uma tarefa por vez. Não modela concorrência entre threads, reinício do servidor (as
  aprovações ficam em memória e somem), relógio, rede, nem o banco SQLite.
- Usuários e computadores são números; a autenticação (tokens, OAuth, sessões) é assumida correta, não provada.
- O AnTT é prévia de pesquisa. O veredito confia no núcleo do AnTT e no seu cache; para um veredito limpo rode com
  `--no-cache`.

## Como rodar

```bash
git clone https://github.com/anthropics/rattle && cd rattle/antt
cargo build --release -p antt          # cerca de 30 min e 4 GB de RAM; sem LTO cabe em máquinas menores:
# CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo build --release -p antt
export ANTT_DIR=$PWD
cd /caminho/do/kukylink
bash guardian/check.sh                                   # confere todas as provas (saída 0 = tudo aceito)
DRIPPY_DB=/tmp/guardian.sqlite node guardian/diff.mjs    # regenera os cenários a partir do hub.mjs real
bash guardian/check.sh                                   # e confere de novo
```
