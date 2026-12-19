# Kukylink para macOS e iOS/iPadOS

Documento de arquitetura e roteiro. Status: proposta (prioridade menor que Windows, Android e Linux).

Aviso de método: a primeira versão foi escrita a partir do código do repositório (`docs/arquitetura.md`, `src/hub.mjs`, `src/mcp.mjs`, `client-node/kukylink.mjs`) sem pesquisa web. Em dez/2026 os pontos de maior peso foram conferidos em fontes oficiais (ver a seção "Verificação (dez/2026)" no fim). O que continua marcado com **[verificar]** não pôde ser confirmado e deve ser testado com protótipo ou conferido antes de virar tarefa. A única correção que mexe numa decisão é a de pagamentos (seção 6: a regra 3.1.3(a) não cobre este produto); o resto do desenho se mantém.

## 0. Plano concreto a partir do MVP de 19/12/2026 (só plano, nada de Apple foi construído)

Em 19/12/2026 ficou pronto, no branch `apps-nativos`, o núcleo compartilhado `apps/core` (crate `kl-core`): listagem e ordenação,
busca instantânea por nome, fila de copiar/mover/lixeira com progresso, lixeira `.kukylink-lixeira` com restauração, e o agente
Kukylink embutido (pareamento por código, long-poll, aprovação de comandos na tela, histórico com desfazer, pausa, permissões
sincronizadas com o site). Windows, Linux e Android já usam esse núcleo (ver `docs/apps/BUILD.md`). Mac e iPhone devem usar o
MESMO crate, sem cópia. Este é o plano para isso; as seções 1 a 10 abaixo continuam valendo como referência de arquitetura.

### 0.1 Ponte: UniFFI por cima do que já existe

- Hoje o Android fala com o núcleo por duas funções JNI (`init` e `call(metodo, json)`, ver `apps/ffi`). Para Apple, criar
  `apps/ffi-apple` (staticlib) com UniFFI 0.29+ (proc-macros, sem UDL), exportando um objeto `KukylinkApp` com métodos tipados
  (`list`, `search`, `submit_op`, `ops`, `trash_list`, `restore`, `status`, `pair_start`, `approvals`, `decide`, `activity`, `undo`,
  `pause`, `set_permission`) e, desde o primeiro dia, também o `call(metodo, json)` genérico. Assim a primeira tela em SwiftUI
  funciona no dia 1 com o `call`, e cada tela migra para os tipos gerados quando estabilizar.
- Eventos (nova aprovação, conexão, atividade): o núcleo já tem `Agent::on_change`. No UniFFI vira uma callback interface
  implementada em Swift, que alimenta um `AsyncStream` para a UI e as notificações.
- Empacotamento: `cargo build` para `aarch64-apple-darwin`, `x86_64-apple-darwin` (lipo em binário universal), `aarch64-apple-ios`
  e `aarch64-apple-ios-sim`, depois `xcodebuild -create-xcframework` e um Swift Package local `KukylinkCore`.

### 0.2 Fases

| Fase | Entrega | Precisa de Mac | Precisa de conta Apple | Estimativa (1 pessoa) |
|---|---|---|---|---|
| A. Ponte | `apps/ffi-apple` com UniFFI, XCFramework, Swift Package, app de linha de comando Swift que lista uma pasta e pareia com o servidor de teste | Sim (Xcode só roda no macOS) | Não (roda local sem assinatura) | 1 a 2 semanas |
| B. Mac na barra de menu | `MenuBarExtra` com status, código de pareamento, aprovações (notificação com Aprovar/Recusar via `UNNotificationAction`), "Pausar 1 hora", permissões, "O que a IA fez" com Desfazer; login item (`SMAppService.mainApp`); escolha da pasta da IA | Sim | Para distribuir, sim | 3 a 4 semanas |
| C. Janela de arquivos no Mac | Mesmo desenho do Windows: barra lateral, busca grande (Cmd K), lista com selo "editado pela IA", lixeira com restaurar, Quick Look | Sim | Não para testar | 3 a 5 semanas |
| D. Distribuição do Mac | Hardened runtime, assinatura Developer ID, notarização (`notarytool`), `.dmg` assinado no site com SHA-256, atualização pelo manifesto Ed25519 já usado pelo agente | Sim (ou CI `macos-15`) | Sim: Apple Developer Program, US$ 99/ano, certificado "Developer ID Application" | 1 a 2 semanas |
| E. iPhone e iPad | App SwiftUI com pasta própria "Kukylink" (visível no app Arquivos), pastas extras por seletor com bookmark, sem comandos e sem admin; conexão viva com o app aberto; com o app fechado depende do transporte `push` da seção 5.5 (APNs) | Sim | Sim (TestFlight e App Store) | 6 a 9 semanas, mais o servidor (2 a 3) |
| F. Publicação iOS | TestFlight interno, depois externo (revisão beta), depois App Store; política de privacidade, notas para o revisor | Sim | Sim | 2 a 3 semanas de calendário |

Total até o Mac no site: cerca de 8 a 13 semanas. Até o iPhone na App Store: mais 10 a 15 semanas. Margem de erro de +/- 40%.

### 0.3 O que exige Mac e conta Apple (e o que não)

- Xcode, o SDK da Apple, o simulador do iPhone e o `notarytool` só existem no macOS. Sem um Mac (comprado, alugado em nuvem
  ou o runner `macos-15` do GitHub Actions para builds automáticos) nada das fases A a F sai. O servidor Linux atual NÃO serve
  para isso: o `rustup` aqui até tem os alvos `aarch64-apple-darwin` e `x86_64-apple-darwin` instalados, mas falta o SDK para linkar.
- Conta paga Apple Developer Program (US$ 99/ano): obrigatória para Developer ID (o `.dmg` abrir sem o alerta "não é possível
  verificar o desenvolvedor"), para notarização, para TestFlight e para a App Store. Sem a conta, o Mac ainda roda o app
  local para desenvolvimento, mas o usuário final teria que liberar manualmente em Ajustes do Sistema.
- iPhone: fora da União Europeia não existe instalação fora da App Store ou do TestFlight (o TestFlight também exige a conta e
  cada build expira em 90 dias). Distribuir o app iOS pelo site, como o APK do Android, não é possível no Brasil.
- Não precisa de Mac: todo o núcleo (`apps/core`), os testes dele e o servidor continuam sendo desenvolvidos e testados no Linux.

### 0.4 Riscos específicos do MVP

- O núcleo usa threads e `ureq` bloqueante (sem tokio). Para Mac isso é ótimo (pouca memória). No iOS, conexões em segundo plano
  não sobrevivem; por isso o iOS depende do transporte `push` (seção 5.5), que ainda não existe no servidor.
- `run_command` e o modo admin não existem no iOS (o sistema não permite processos filhos); o núcleo já recusa ações por
  permissão, basta o app iOS fixar `allow_commands=false` e `admin=off`, como o Android faz com comandos por padrão.

## 1. Resumo das decisões

| Tema | Decisão |
|---|---|
| Linguagem | Núcleo em Rust (o mesmo das outras plataformas), interface 100% Swift/SwiftUI, com AppKit onde SwiftUI não aguenta (listas grandes, painel duplo, Quick Look) |
| Ponte | **UniFFI** (proc-macros, sem UDL) gerando bindings Swift, empacotado em **XCFramework** estático dentro de um Swift Package local |
| Async | Rust é dono do runtime **tokio**; Swift chama funções `async` geradas pelo UniFFI (Swift concurrency). Eventos sobem por interface de callback convertida em `AsyncStream` |
| Mac, distribuição | **Developer ID notarizado, fora da loja**, sem sandbox, com Sparkle para atualizar. É a única forma de ter `run_command`, modo admin e acesso amplo |
| Mac, App Store | Opcional e só na fase 4: edição "somente arquivos" sandboxed, sem comandos e sem admin, mesma base de código por feature flag |
| Mac, execução | Um app só: janela do gerenciador + ícone na barra de menu (`MenuBarExtra`) + login item por `SMAppService.mainApp`. O mesmo núcleo também sai como binário `kukylink` sem interface (para o LaunchAgent de quem não quer o app) |
| iOS, modelo | **Sob demanda, não permanente.** Foreground: conexão viva. Background: **APNs** (notificação visível com ação) acorda o app, o job é buscado por id e respondido. Sem long-poll em segundo plano |
| iOS, acesso a arquivos | Pasta própria "Kukylink" (visível no app Arquivos) como padrão + pastas escolhidas por `UIDocumentPickerViewController` guardadas como **bookmarks**. Sem `run_command` e sem admin, por limitação do sistema |
| Servidor | Novo tipo de transporte `push` por dispositivo, endpoint de registro de token APNs, `GET /node/job/:id`, upload de resultado grande, resposta "pendente" para jobs que demoram |
| Segredos | Tokens só no **Keychain** (Swift cuida; o núcleo recebe por callback e nunca grava em disco) |
| Build | Mac físico (ou Mac em nuvem) para desenvolver; CI em GitHub Actions `macos-15` para XCFramework, testes, assinatura, notarização e TestFlight |

Posição opinativa: o Mac é o produto de verdade (equivale ao agente Node de hoje, só que leve e nativo). O iPhone é um complemento: "a IA lê e escreve nos meus arquivos do celular quando eu deixo", com expectativa honesta de latência de segundos a minutos e às vezes um toque do usuário.

## 2. Alinhamento com o núcleo Rust compartilhado

Premissa: existe (ou existirá) um workspace Rust com o agente reescrito (tokio, rustls), compartilhado por Windows, Android e Linux. As apps Apple **consomem esse núcleo; não o bifurcam**. Se `docs/apps/windows-android-linux.md` definir nomes diferentes, vale o dele; abaixo está o que as apps Apple exigem do núcleo.

Crates (propostos):

```
crates/
  kukylink-proto     tipos do protocolo (pair, poll, job, result, caps, perms), serde, versão do protocolo
  kukylink-core      motor do agente: laço de poll, executor das 12 ações, permissões, bloqueio de segredos,
                     lixeira .kukylink-lixeira, limites (256 KB de texto, 500 resultados), reconexão com backoff
  kukylink-vfs       trait Vfs + Local, Sftp (russh), WebDav, S3/nuvem (opendal) para o gerenciador de arquivos
  kukylink-archive   zip, tar.gz, tar.zst, 7z (extrair e criar), com progresso e cancelamento
  kukylink-index     varredura (crate ignore) + busca difusa (nucleo/fuzzy) + grep (grep-searcher)
  kukylink-ops       fila de operações em segundo plano (copiar, mover, compactar...) persistida em SQLite (rusqlite)
  kukylink-ffi       fachada UniFFI (staticlib), só para Apple; Android usa JNI/UniFFI Kotlin, Windows usa a sua
  kukylink-cli       binário sem interface (Linux, macOS headless)
```

Traits de plataforma que o núcleo precisa expor (e que cada app implementa; no UniFFI viram "callback interfaces" implementadas em Swift):

- `SecretStore`: ler/gravar o token do dispositivo (Apple: Keychain; Linux: Secret Service; Windows: Credential Manager).
- `Notifier`: avisar o usuário (aprovação pendente, erro) com ações.
- `ScopeProvider` (só iOS e Mac sandboxed): `open_scope(path) -> ScopeGuard`. Swift chama `startAccessingSecurityScopedResource()` e devolve um guard que chama `stop...` ao ser solto. O executor envolve cada job nesse guard.
- `PlatformInfo`: nome, SO, versão, `caps` suportadas.
- `Capabilities`: `commands`, `admin`, `background_poll`, `transport` (`poll` ou `push`). No iOS: `commands=false`, `admin='off'`, `transport='push'`. O executor recusa `run_command`, `system_info` parcial etc. de acordo com isso, **além** de o servidor já filtrar.

Regra de ouro: as 12 ações (`list_directory`, `read_file`, `file_info`, `search_files`, `grep`, `write_file`, `edit_file`, `create_directory`, `move_path`, `delete_path`, `run_command`, `system_info`) e o bloqueio de arquivos de credenciais (`.env`, `.ssh`, `.aws`, `Login Data`, `Cookies`...) têm **uma única implementação**, no `kukylink-core`, com os mesmos testes de conformidade que o agente Node usa hoje (reaproveitar a suíte `test/` como testes de contrato contra o servidor de teste).

## 3. Ponte Rust e Swift

### 3.1 Comparação

| Critério | UniFFI | swift-bridge | cbindgen + Swift manual |
|---|---|---|---|
| Geração de bindings | Automática via proc-macros (`#[uniffi::export]`), Swift e Kotlin do mesmo código | Automática, só Swift/Rust, módulo `#[swift_bridge::bridge]` | Só cabeçalho C; todo o wrapper Swift é à mão |
| Async | Funções `async` do Rust viram `async` do Swift; `async_runtime = "tokio"` cuida do runtime | Suporta async com limitações; menos maduro | Você escreve o mecanismo de callbacks e continuations |
| Callbacks / traits do Swift para o Rust | Sim (`callback_interface`, `with_foreign`) | Sim, mais restrito | À mão, propenso a erro de memória |
| Erros | Enums de erro viram `throws` | Result vira throws | À mão |
| Reuso com Android | **Sim** (mesmo `kukylink-ffi` gera Kotlin) | Não | Parcial |
| Maturidade em produção | Mozilla (Firefox iOS/Android), Element, Bitwarden | Menor adoção | Máxima, mas custosa |
| Custo de manutenção | Baixo | Médio | Alto |

**Decisão: UniFFI.** O argumento decisivo é o outro agente estar desenhando Android com núcleo compartilhado: UniFFI gera Kotlin e Swift da mesma fachada, e a fachada é onde mora a maior parte do risco de divergência. swift-bridge só ganharia em ergonomia de tipos Swift muito específicos, que não precisamos. cbindgen manual só se justifica se a superfície for minúscula, o que não é o caso (eventos, fila de operações, vfs, callbacks).

Regras para a fachada `kukylink-ffi`:

- Superfície pequena e estável: `Agent` (start, stop, pause, status, eventos), `Pairing` (start, poll, cancel), `Files` (list, stat, search, ops), `Ops` (fila e progresso), `Archive`. Tipos de dados simples (records, enums), nada de generics.
- Versionar a fachada junto com `kukylink-proto`.
- Panics: manter `panic = "unwind"` e deixar o UniFFI converter panics em erro Swift; panic abortando o app inteiro por um bug de arquivo é inaceitável num app de arquivos.

### 3.2 XCFramework e tamanho

- Alvos: `aarch64-apple-darwin`, `x86_64-apple-darwin` (juntos por `lipo` em uma fatia macOS universal), `aarch64-apple-ios`, `aarch64-apple-ios-sim`, `x86_64-apple-ios` (simulador em Mac Intel, opcional).
- Saída: `KukylinkFFI.xcframework` com `libkukylink_ffi.a` estática + módulo Clang, dentro de um **Swift Package local** (`Packages/KukylinkCore`) com `binaryTarget` e os `.swift` gerados pelo UniFFI. Não há dylib embutida: sem problema de assinatura de framework e sem custo de carregamento dinâmico.
- Perfil release: `opt-level = "z"` (ou `"s"` no núcleo de arquivos se a velocidade do índice sofrer), `lto = "fat"`, `codegen-units = 1`, `strip = "symbols"`. TLS por **rustls com provedor `ring`** (menor que `aws-lc-rs`; sem OpenSSL). Evitar `reqwest` com features desnecessárias (sem `cookies`, `json` só se preciso).
- Estimativa de tamanho do `.a` linkado no app: **4 a 8 MB** por arquitetura com rustls, hyper, russh, zip/7z, sqlite embutido **[verificar medindo]**. Orçamento: app iOS final < 25 MB, app macOS universal < 40 MB. Se estourar, 7z e nuvem (opendal) viram features opcionais do crate.
- Memória: meta de **menos de 25 MB residentes parado** no Mac (hoje o agente Node usa ~92 MB). iOS na extensão de notificação: núcleo mínimo (sem vfs/archive/index), por causa do limite de memória de extensões (a Apple não publica o número; o valor citado pela comunidade é na casa de 24 MB, **[verificar medindo no aparelho]**). Isso pede features Cargo: `core-min` (proto + poll + executor básico) e `full`.

### 3.3 Async: tokio no app ou Swift concurrency

**Decisão: o tokio vive dentro do Rust, em um runtime único criado na primeira chamada; o Swift só usa `async/await` por cima.**

- O laço do agente (conexão, reconexão, backoff, jobs) é Rust puro: roda igual em todas as plataformas e é testado uma vez.
- Swift não dirige o laço; ele só observa eventos e responde a perguntas (`ScopeProvider`, `SecretStore`).
- Runtime: `multi_thread` com 2 workers no Mac, 1 no iOS. Trabalho bloqueante de disco sempre em `spawn_blocking`.
- Cancelamento: `Task.cancel()` do Swift descarta o future no Rust (modelo do UniFFI); operações longas expõem também `cancel(op_id)` explícito porque sobrevivem à tela.
- Eventos para a UI: `EventSink` (callback interface) que o Swift adapta para `AsyncStream<AgentEvent>`; a UI consome em `@MainActor` com `@Observable`. Progresso de operações em lote é agregado no Rust a no máximo 10 atualizações por segundo para não afogar a main thread.

## 4. macOS

### 4.1 Distribuição: Developer ID vs Mac App Store

O produto atual é um agente que lê/escreve onde o usuário liberou e, nos modos avançados, **roda comandos** (`run_command`) e abre **o computador inteiro** (modo admin, `~`, qualquer caminho). Isso é incompatível com o sandbox obrigatório da Mac App Store:

| Capacidade | Developer ID (sem sandbox) | Mac App Store (sandbox obrigatório) |
|---|---|---|
| Ler/escrever em qualquer pasta que o usuário permitir (TCC) | Sim | Só pastas escolhidas pelo usuário (`NSOpenPanel` + bookmark com escopo de app) |
| Modo admin (computador inteiro) | Sim, com Full Disk Access | **Não** |
| `run_command` (shell arbitrário) | Sim | Processo filho herda o sandbox: na prática inútil, e arrisca rejeição (2.4.5, 2.5.2). **Não oferecer** |
| Full Disk Access | Usuário concede em Ajustes | Não aplicável ao sandbox |
| Login item | `SMAppService` | `SMAppService` (funciona também) |
| Atualização | Sparkle (nosso controle, ritmo do agente Node) | Pela loja (revisão a cada versão) |
| Entitlements especiais | Hardened runtime, sem sandbox | `app-sandbox`, `network.client`, `files.user-selected.read-write`, `files.bookmarks.app-scope` |

**Decisão:**

1. **Fase 1 a 3: só Developer ID**, notarizado, baixado de `kuky.solutions` / releases do GitHub / Homebrew cask. Paridade total com o agente Node (pasta, escrita, comandos, aprovação, admin).
2. **Fase 4 (opcional, só se houver demanda): edição Mac App Store "somente arquivos"** compilada com `--features sandboxed`: sem `run_command`, sem admin, caps declaradas ao servidor como `commands=false`. Nome e ícone distintos o bastante para não confundir (ex.: "Kukylink Arquivos"). O que a App Store **permite** de verdade: o gerenciador de arquivos completo dentro do sandbox, o agente nas pastas escolhidas pelo usuário (bookmarks persistem entre execuções), notificações, login item, menu bar.
3. A licença é MIT, sem conflito com os termos da loja.

### 4.2 Barra de menu, login item e ciclo de vida

- App SwiftUI com `MenuBarExtra` (estilo `.window`) para: estado (online, pausado), computadores/pastas ligadas, aprovações pendentes (com botões Aprovar, Sempre por X, Recusar), últimas atividades, Pausar tudo, Abrir gerenciador.
- Janelas do gerenciador abertas sob demanda; fechar a janela **não** encerra o app. `NSApp.setActivationPolicy(.accessory)` quando só a barra de menu está ativa, `.regular` quando há janela (Dock aparece), decidido por preferência.
- **Login item:** `SMAppService.mainApp.register()` (macOS 13+). Sem helper separado, sem LaunchAgent solto, o usuário vê e desliga em Ajustes > Geral > Itens de Início. É a opção moderna e também aceita na loja.
- **LaunchAgent opcional (`SMAppService.agent(plistName:)`)** só para a variante headless (`kukylink` CLI, usuários avançados/servidores Mac), sem janela. Sai do mesmo `kukylink-core`; mesmas regras de permissão.
- **App Nap / suspensão:** enquanto estiver online, `ProcessInfo.processInfo.beginActivity(options: .userInitiated, reason:)` evita o App Nap matar o poll. Opção "Manter o Mac acordado enquanto há IA conectada" cria uma `IOPMAssertion` (desligada por padrão).
- **Sleep/rede:** observar `NSWorkspace.didWakeNotification` e `NWPathMonitor` para reconectar na hora (o laço Rust também tem backoff com jitter). Presença no painel cai para offline em ~40 s (`ONLINE_MS` do hub), então reconectar rápido importa.
- **Atualização:** Sparkle 2 (chave EdDSA própria, appcast em `mcp.kuky.solutions`). O campo `latest` que o servidor já devolve em todo poll serve de aviso extra ("há versão nova").

### 4.3 TCC, Full Disk Access e pastas

- Pastas protegidas (Desktop, Documentos, Downloads, volumes removíveis e de rede, iCloud Drive) disparam o prompt do TCC no primeiro acesso do **processo responsável**. Desenhar o onboarding para provocar o prompt com contexto ("Vamos abrir Documentos para você escolher...") em vez de a IA tropeçar nele no meio de um job.
- **Full Disk Access (FDA)** não pode ser solicitado por API. O app: (1) detecta ausência tentando ler algo protegido e inofensivo (ex.: `~/Library/Safari`), (2) mostra tela explicando o porquê, (3) abre `x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles`, (4) revalida ao voltar. FDA só é pedido para quem liga o **modo admin**; o modo normal (pasta escolhida) funciona sem.
- Processos filhos de `run_command` rodam sob o "processo responsável" que é o app, então herdam o FDA concedido ao Kukylink **[verificar na prática; comportamento de responsible process do TCC]**. Se não herdarem, `run_command` roda por um helper assinado com a mesma identidade.
- Caminho de trabalho padrão: uma pasta "Kukylink" em `~/Kukylink`, para o primeiro contato funcionar sem nenhum prompt.
- Segurança preservada do agente Node: lista de bloqueio de segredos (também `~/Library/Keychains`, `~/Library/Cookies`, perfis de navegadores), lixeira `.kukylink-lixeira` dentro da pasta liberada (ou, opção nova no Mac, a Lixeira do sistema via `NSWorkspace.recycle`), e a raiz do disco e `~` nunca apagáveis.
- Armazenamento: token do dispositivo no Keychain; configuração em `~/Library/Application Support/Kukylink/`. O CLI headless lê o mesmo Keychain via grupo de acesso. Migração: se existir `~/.kukylink/config.json` do agente Node, oferecer importar e desligar o antigo (para não terem dois agentes no mesmo computador).

### 4.4 File Provider e universal binary

- **File Provider no Mac:** não é necessário para o agente. Para o gerenciador, é fase 4 opcional (ver 7): expor "Kukylink: meus computadores" no Finder como volume sob demanda. `NSFileProviderReplicatedExtension` é caro e frágil; só vale depois que o resto estiver redondo.
- **Universal binary (Intel + Apple Silicon):** compilar o núcleo para os dois alvos, `lipo -create`; app Xcode com `ARCHS = arm64 x86_64`, `ONLY_ACTIVE_ARCH = NO` em release. Deployment target **macOS 13** (SMAppService, MenuBarExtra, NavigationSplitView estável). Intel pode ser descontinuado do build quando a base de usuários Intel cair (decisão por telemetria opcional de versão do SO no poll, que já envia `version`).

### 4.5 O gerenciador de arquivos no Mac

Referências: Finder, Path Finder, ForkLift, Commander One. O diferencial do Kukylink: o mesmo app é gerenciador **e** mostra "o que a IA tocou" (atividade por pasta, desfazer pela lixeira do agente), algo que os concorrentes não têm.

Escolhas técnicas:

- **Lista de arquivos:** `NSTableView`/`NSOutlineView` embrulhados em `NSViewRepresentable`. O `Table` do SwiftUI engasga com dezenas de milhares de linhas e tem pouco controle de seleção, arrastar e teclado. Dados vêm do Rust em páginas (diretório lido por stream, ordenação no Rust).
- **Abas:** `NSWindow.tabbingMode` nativo (Cmd+T) para janelas, mais abas internas por painel no modo duplo.
- **Painel duplo:** `NSSplitViewController` com dois navegadores independentes, Tab alterna painel, F5 copia, F6 move (atalhos estilo Commander One opcionais), "destino = outro painel" no menu de contexto.
- **Quick Look:** `QLPreviewPanel` (barra de espaço), mais miniaturas por `QLThumbnailGenerator`.
- **Busca rápida:** duas camadas. (1) Spotlight (`NSMetadataQuery`) para o índice do sistema em volumes locais, instantâneo. (2) `kukylink-index` (Rust) para volumes que o Spotlight não indexa (rede, SFTP, externos) e para nome difuso e `grep` dentro de pastas, o mesmo motor que atende as ferramentas `search_files` e `grep` da IA.
- **Compactar/extrair:** `kukylink-archive` (zip, tar.gz, tar.zst, 7z); `.rar` somente extração e só via biblioteca com licença compatível **[verificar]**; senão delegar a `bsdtar`/`unar` do sistema quando presentes. Compactar via menu de contexto, arrastar e Quick Action.
- **Tags:** tags do Finder por `URLResourceValues.tagNames` (lê e grava) e barra lateral de tags; compatíveis com Finder.
- **Rede:** SMB e AFP/NFS **montados pelo sistema** (`NetFS`/`mount_smbfs` ou `NSWorkspace.open(smb://...)`), então ganhamos SMB de graça no Mac. SFTP, WebDAV e nuvem (S3, Google Drive, OneDrive, Dropbox) pelo `kukylink-vfs` (russh, opendal), tratados como "locais" montáveis dentro do app (não aparecem no Finder, a não ser pela fase 4). Credenciais no Keychain, chaves SSH lidas do `~/.ssh` **apenas pelo gerenciador do usuário**, nunca expostas à IA (o bloqueio de segredos continua valendo para o agente).
- **Operações em segundo plano:** fila persistida (`kukylink-ops`, SQLite): copiar/mover/compactar/extrair/sincronizar com progresso, velocidade, pausa, retomada após reabrir o app, resolução de conflitos (substituir, manter ambos, pular, aplicar a todos). Uma operação da IA (ex.: `move_path`) e uma do usuário passam pela **mesma** fila e aparecem juntas, com a origem etiquetada ("pedido pela IA").
- **Extras de poder** (fases 2 e 3): renomear em lote com regex, comparar pastas, sincronizar pastas, visão de uso de disco, duplicados, terminal na pasta atual, "abrir com", ações rápidas do Finder.

## 5. iOS e iPadOS

### 5.1 O que o sistema proíbe (e o desenho que sobra)

Fatos que o desenho aceita:

- Ao sair do primeiro plano o app é **suspenso** em segundos (pode ganhar ~30 s com `beginBackgroundTask`). Não há processo residente. O long-poll de 25 s do agente Node **não pode** existir em segundo plano.
- Modos de background legítimos para este caso: notificação push (APNs), `BGTaskScheduler` (execução oportunista, **sem hora garantida**), `URLSession` em background (transferência continua mesmo com o app suspenso). Áudio, localização e VoIP falsos para manter o app vivo **são motivo de rejeição** e não serão usados.
- Sem `run_command`, sem shell, sem processos filhos, sem modo admin, sem acesso a fora da área do app além do que o usuário entregou.
- Acesso a arquivos fora do sandbox só por escolha explícita do usuário (picker) ou pasta do próprio app.
- Push **silencioso** (`content-available`, `apns-push-type: background`, prioridade 5) é limitado pelo sistema (cota e heurísticas de energia, na casa de poucos por hora, nada de entrega garantida, cerca de 30 s de execução) e **não é entregue** se o usuário encerrou o app pelo seletor de apps (confirmado na documentação da Apple). Portanto não pode ser o mecanismo principal.

### 5.2 Modelo de acordar: três camadas de latência

```
IA chama read_file no iPhone
        │
        ▼
servidor: dispositivo.transport = 'push'
        │
        ├─ app em primeiro plano (conexão viva)?  ──> entrega na hora (como o poll de hoje)  [~1 s]
        │
        ├─ senão: envia APNs (alert + mutable-content + categoria com ações)
        │        │
        │        ├─ Notification Service Extension roda (~30 s): busca o job por id,
        │        │   se permitido "sem toque" e o job é leve, executa e responde  [~2 a 10 s]
        │        │
        │        └─ senão: usuário vê "Claude quer ler 1 arquivo em Projetos. Permitir?"
        │            toca => app abre, processa em primeiro plano e responde      [segundos a minutos]
        │
        └─ sem resposta no prazo: tool MCP devolve "pendente" com job_id; IA pode consultar depois
```

Camada 1, **primeiro plano**: o app mantém a conexão com o servidor enquanto está ativo (reaproveita `/node/poll` com `wait: 25` no começo; um endpoint de stream/WebSocket é melhoria da fase 3). Tela pode ser mantida acesa com opção explícita "Modo conversa" (`isIdleTimerDisabled`).

Camada 2, **push visível com extensão de serviço**: o push é um alerta de verdade (`apns-push-type: alert`, prioridade 10, `mutable-content: 1`), então chega mesmo com o app encerrado. A `UNNotificationServiceExtension` ganha cerca de 30 s de execução (a Apple só diz "tempo limitado" e chama `serviceExtensionTimeWillExpire()` antes do fim; os 30 s e o teto de memória na casa de 24 MB vêm de relatos da comunidade, incertos; se o tempo acabar, a notificação original é mostrada) e não pode abrir interface: usa o núcleo `core-min` para buscar `GET /node/job/:id` e, se o job for leve (listar, ler < 1 MB, info) e a preferência do usuário permitir, executa e envia o resultado. Ponto **[verificar com protótipo]**: a extensão precisa resolver o bookmark da pasta; bookmarks criados no app e guardados no **App Group** nem sempre resolvem em extensão. Plano B: se não resolver, o alerta vira "toque para abrir" (camada 3). Por isso o MVP do iOS não depende da camada 2.

Camada 3, **toque do usuário**: a notificação traz ações (`UNNotificationAction` "Permitir" e "Recusar", com `authenticationRequired`). Permitir abre o app, que executa o job em primeiro plano. Para o usuário isso é natural: é a **aprovação** (no iOS, a aprovação por job substitui o `approval: ask` do computador, ver 5.4).

`BGTaskScheduler`:
- `BGAppRefreshTask`: só para manter metadados frescos (reenviar token APNs, sincronizar permissões, atualizar lista de pastas). **Não** serve para entregar jobs.
- `BGProcessingTask` (com carregador e rede): operações demoradas do gerenciador e do usuário, como reindexar, compactar pastas grandes, backup para destino SFTP.

`URLSession` em background:
- **Resultados grandes** (ler arquivo de vários MB, listagens enormes): em vez de devolver tudo no corpo de `POST /node/result`, o app grava o resultado em arquivo temporário e envia por `URLSession` em background para `PUT /node/upload/:jobId`. O sistema conclui o envio mesmo com o app suspenso e reabre o app (ou a extensão) ao terminar. O servidor entrega à IA quando o upload fecha.
- Idem para `write_file` com conteúdo grande vindo do servidor: baixar por `URLSession` em background e então gravar.

### 5.3 Acesso a arquivos

- **Pasta própria "Kukylink"**: `UIFileSharingEnabled` + `LSSupportsOpeningDocumentsInPlace` fazem a pasta Documents do app aparecer em "No meu iPhone > Kukylink" no app Arquivos. É o padrão do MVP: zero permissões, funciona em segundos.
- **Pastas do usuário** (iCloud Drive, outros provedores, SMB montado pelo app Arquivos, cartão): `UIDocumentPickerViewController(forOpeningContentTypes: [.folder])`. Guardar `bookmarkData()` (no iOS o bookmark de escopo de segurança é o padrão, sem a opção `.withSecurityScope` do macOS) no banco do App Group; ao usar, resolver, checar `isStale` (e re-solicitar se estiver), chamar `startAccessingSecurityScopedResource()` e sempre pareá-lo com `stop...` (o `ScopeGuard` do núcleo garante isso por job; vazamento de escopo é um bug clássico).
- **Arquivos em nuvem não baixados** (iCloud "dataless"): usar `NSFileCoordinator` e `startDownloadingUbiquitousItem`; o job devolve estado "baixando" e continua; o núcleo recebe um `ScopeProvider` que sabe disso. Nunca assumir que `std::fs::read` funciona direto em itens ubíquos.
- **O que a IA enxerga:** exatamente as pastas escolhidas, listadas no `list_devices` (campo `workspace`, já existente no poll) como "iPhone de Fulano: Kukylink, Projetos". Segredos bloqueados como no agente Node.
- **File Provider extension** (fase 3, opcional): invertida em relação ao que parece. Não é necessária para ler pastas de outros provedores (o picker resolve). Serve para **expor o Kukylink no app Arquivos**: "Meus computadores" navegável (usando `list_directory`/`read_file` do hub com a sessão do usuário, não da IA). Custo alto, limite de memória apertado na extensão, então só depois do MVP e com `core-min`.
- Proibido/ausente no iOS: `run_command` e `system_info` completo (devolve só modelo, SO, espaço livre); o servidor e o núcleo recusam. Mover/apagar fora das pastas liberadas não existe. `delete_path` usa `.kukylink-lixeira` dentro da pasta liberada, como hoje.

### 5.4 Permissões no iOS

| Permissão (hoje) | No iOS |
|---|---|
| `write` | Mantida. Padrão **desligada** em pastas escolhidas, **ligada** na pasta própria |
| `commands` | Não existe; sempre falso |
| `approval` (ask/always) | Reinterpretada: `ask` = cada **escrita** (e opcionalmente cada leitura de pasta sensível) chega como notificação com Permitir/Recusar; `always` = sem pedir |
| `admin` | Não existe; sempre `off` |

Isso exige um novo tipo de aprovação no servidor (`kind: 'write'`), hoje só existem `command` e `admin`.

### 5.5 Contrato novo do servidor (mudanças necessárias)

Todas aditivas, no estilo das migrações atuais (`addCols`), sem quebrar agentes Node.

**Banco (`devices`):** `platform` (`macos|ios|ipados|windows|android|linux|node`), `transport` (`poll` padrão | `push`), `push_token`, `push_env` (`production|sandbox`), `bundle_id`, `os_version`, `push_ok_at`, `push_fail` (contador). Pastas liberadas do iPhone vão em `workspace` (já existe).

**Registro do token APNs** (autenticado com o token do dispositivo):

```
PUT /node/push-token
{ "token": "<hex APNs>", "env": "production", "bundle_id": "solutions.kuky.kukylink",
  "app_version": "0.3.0", "os_version": "26.1", "locale": "pt-BR" }
=> { "ok": true }
```

O token pode mudar a qualquer momento; o app reenvia em cada abertura e no `didRegisterForRemoteNotifications`.

**Pareamento** (mantém o RFC 8628 do `docs/arquitetura.md`): `POST /api/pair/start` ganha `{platform, transport, caps}`. Duas formas no app:
1. **Entrar com a conta** no próprio app e registrar (`POST /api/pair/self` com a sessão), o caminho natural no celular.
2. **Código ou QR**: o site mostra QR com o link universal `https://mcp.kuky.solutions/parear?codigo=ABCD-1234`; o app abre pelo Universal Link (associated domains) ou escaneia, e aprova. No Mac, o inverso comum: o app mostra o código e o usuário aprova no navegador logado.

**Despacho (`hub.dispatch`) para `transport = 'push'`:**

1. Se há `waiter` (app em primeiro plano), entrega como hoje.
2. Senão: enfileira o job e chama `apns.send`:

```
POST https://api.push.apple.com/3/device/<token>
apns-push-type: alert
apns-topic: solutions.kuky.kukylink
apns-priority: 10
apns-expiration: <deadline do job, em epoch>
apns-collapse-id: <job id>
{ "aps": { "alert": { "title": "Kukylink",
                      "body": "Uma IA quer ler 1 arquivo no seu iPhone" },
           "mutable-content": 1, "category": "KL_JOB", "thread-id": "<deviceId>",
           "interruption-level": "time-sensitive" },
  "kl": { "job": "<id>", "action": "read_file" } }
```

Privacidade: a notificação **não** leva caminhos nem conteúdo (passa pela Apple); só tipo de ação e contagem. Detalhes saem de `GET /node/job/:id` autenticado, chamado pela extensão ou pelo app.
   Autenticação com a Apple por chave `.p8` (JWT ES256, renovado a cada < 60 min), via `node:http2`, sem dependência nova. Sandbox e produção separados por `push_env`.
3. Resposta APNs `410 Unregistered` ou `400 BadDeviceToken`: marcar `push_token = NULL` e presença "offline, precisa reabrir o app".

**Endpoints novos do nó:**

```
GET  /node/job/:id        busca um job entregue por push (mesmo formato do job do poll)
POST /node/result         já existe; vale para resultado pequeno
PUT  /node/upload/:jobId  resultado grande (corpo binário ou multipart), aceito também por URLSession em background
```

**Presença no hub:** três estados em vez de dois. `online` (conexão viva), `acordavel` (token APNs válido, `transport = push`), `offline` (sem token ou rejeitado). `list_devices` expõe `platform`, `transport`, `caps` e `workspace`, para a IA saber que o iPhone não tem `run_command`.

**Prazos e "pendente":** hoje `dispatch` usa `timeout = 30_000`. Para dispositivos `push`, o prazo vai a ~90 s. Se estourar, a ferramenta MCP responde `{status: "pendente", job_id, mensagem: "Pedi ao iPhone para acordar. Peça ao usuário para tocar na notificação."}` e passa a existir uma ferramenta `get_job_result(job_id)` para a IA consultar. O job só expira de verdade em `deadline` (ex.: 10 min). `apns-expiration` acompanha esse valor.

**Aprovação de escrita (`kind: 'write'`):** vira notificação com ações; a decisão volta por `POST /node/approve/:id`, e o painel web também continua podendo decidir (primeiro que responder vence).

**Pausar:** `setPaused` já descarta fila e aprovações; para `push` também deve enviar um push de cancelamento (`apns-collapse-id` igual) ou apenas ignorar resultados, como já faz com jobs entregues.

### 5.6 O gerenciador de arquivos no iOS e iPadOS

Referências: app Arquivos, Documents by Readdle.

- MVP: navegar pasta própria e pastas escolhidas, visualizar (`QLPreviewController`), compartilhar, copiar/mover/renomear/apagar, criar pasta, busca por nome e por conteúdo nas pastas liberadas, compactar/extrair zip, abrir em outros apps, "Salvar no Kukylink" por extensão de compartilhamento.
- iPad: `NavigationSplitView`, **painel duplo** com arrastar e soltar entre painéis, múltiplas janelas (`UISceneSession`), atalhos de teclado, barra lateral de tags e favoritos.
- Rede: o app Arquivos já cobre SMB e nuvens; no nosso app o picker traz o que o usuário já conectou lá. SFTP e WebDAV via `kukylink-vfs` (Rust, russh) na fase 3. **SMB próprio** só na fase 4 e só se houver implementação com licença compatível com a loja **[verificar; bibliotecas SMB maduras costumam ser LGPL/GPL]**.
- Operações em segundo plano: no iOS só duram o que o sistema deixar. Copiar entre locais dentro do app usa `beginBackgroundTask` (~30 s); transferências de rede grandes usam `URLSession` em background; o resto fica na fila e retoma ao abrir.
- Tags do Finder: leitura quando o provedor expõe; edição best effort **[verificar]**.

### 5.7 Keychain e privacidade

- Token do dispositivo: Keychain, classe `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (a extensão precisa lê-lo com o aparelho bloqueado após o primeiro desbloqueio; `ThisDeviceOnly` impede ir para backup e outro aparelho), em **grupo de acesso** compartilhado entre app e extensões. O núcleo Rust **nunca** persiste segredo: pede por `SecretStore`.
- Credenciais de SFTP/nuvem do gerenciador: também Keychain, por conexão, `WhenUnlocked`.
- Dados do App Group (bookmarks, fila): `NSFileProtectionCompleteUntilFirstUserAuthentication`.
- Sem analytics de terceiros. Telemetria só de falhas, opt-in.

## 6. Regras da App Store e privacidade

Resumo do que importa (textos conferidos em dez/2026; reler as Review Guidelines antes de enviar, pois mudam várias vezes ao ano):

- **2.5.2 / 2.4.5 e execução de código:** o app é autossuficiente, não baixa nem executa código que altere funcionalidades. O núcleo Rust é compilado e embutido. **Não existe `run_command` no iOS**, nem interpretador, nem plugins. Na edição MAS do Mac também não.
- **Acesso remoto a arquivos:** não há regra que proíba expor arquivos do usuário a um serviço que ele próprio ligou; a revisão pergunta como o consentimento funciona. Notas para o revisor: fluxo de pareamento, conta demo, explicação de MCP em duas frases, vídeo curto.
- **5.1.1 e 5.1.2 (privacidade):** política de privacidade pública; rótulos de privacidade declarando "Conteúdo do usuário: arquivos e documentos" e "Identificadores" como coletados **para funcionalidade do app**, vinculados ao usuário, sem rastreamento. A 5.1.2(i) (confirmada) exige divulgar claramente quando dados pessoais serão compartilhados com terceiros, **incluindo IA de terceiros**, e obter permissão explícita: a primeira tela de ligar uma pasta diz quais IAs (Claude, ChatGPT, Codex) poderão ler o quê, e o usuário confirma. A mesma regra diz que o app não pode exigir que o usuário ative funções do sistema (como notificações push) para acessar funcionalidade: o app precisa continuar útil em primeiro plano e como gerenciador de arquivos mesmo com push desligado, e o texto do pedido de permissão não pode condicionar o uso.
- **Exclusão de conta no app** (5.1.1(v)): botão "Excluir minha conta" que chama o servidor (apaga conta, dispositivos e tokens).
- **Manifesto de privacidade (`PrivacyInfo.xcprivacy`)**: o código Rust chama `stat`, `fstat`, listagem de diretório e espaço em disco, que caem nas categorias de **APIs de motivo obrigatório** (timestamps de arquivo, espaço em disco, `UserDefaults` se usado). Declarar motivos (ex.: acessar arquivos que o usuário escolheu) tanto no app quanto nas extensões. Frameworks estáticos incorporados herdam a declaração do app.
- **Login:** conta própria (e-mail) não aciona a regra de Sign in with Apple; se oferecer "Entrar com Google", a 4.8 (confirmada) exige oferecer também outro serviço de login equivalente, que limite a coleta a nome e e-mail, permita ocultar o e-mail e não rastreie para publicidade (Sign in with Apple cumpre; a regra dispensa quem usa só o login próprio).
- **Criptografia (exportação):** só TLS padrão (rustls); declarar `ITSAppUsesNonExemptEncryption = NO` se não houver criptografia própria além de HTTPS/SSH padrão **[verificar com o questionário; SFTP e arquivos 7z/zip com senha podem exigir marcar uso de criptografia isenta]**.
- **Mínimo de funcionalidade (4.2):** o gerenciador de arquivos completo cobre; o app não pode ser "só um login de um serviço web".
- **Pagamentos (3.1.1):** se houver plano pago dentro do iOS, usa StoreKit. CORRIGIDO: a 3.1.3(a) ("Reader apps") só cobre acesso a conteúdo ou assinaturas de revistas, jornais, livros, áudio, música e vídeo, então NÃO enquadra o Kukylink. Sem cobrança no app, o app não deve ter botão ou texto que leve a pagar fora (risco de rejeição pela 3.1.1); enquanto o plano pago for do site, o app iOS deve só exibir o estado da conta já existente (sem preços nem link de compra), ou oferecer o plano por StoreKit. Qual exceção se aplica (por exemplo 3.1.3(b), serviços multiplataforma, que exige o item também à venda por compra no app) e o regime de links externos fora dos EUA estão **[incertos, validar com a revisão da Apple]**.
- **Notificações:** pedir permissão com contexto (no pareamento), nunca no primeiro lançamento a seco; push só para eventos do próprio usuário (nada de marketing).

## 7. Estrutura de projeto

```
kukylink/                          (monorepo atual; apps Apple em apps/apple)
  crates/                          (seção 2)
  apps/apple/
    project.yml                    XcodeGen (ou Tuist): o .xcodeproj é gerado e ignorado no git
    Packages/
      KukylinkCore/                Swift Package: binaryTarget XCFramework + Swift gerado (UniFFI)
      KukylinkUI/                  SwiftUI compartilhado: pareamento, permissões, atividade, aprovação, ícones
      KukylinkFiles/               modelo e views do gerenciador (comum), com especializações por plataforma
    macOS/                         app, MenuBarExtra, janelas AppKit, Sparkle, entitlements Developer ID
    macOS-AppStore/                (fase 4) target sandboxed, entitlements e flags próprios
    iOS/                           app, extensões:
      NotificationService/         UNNotificationServiceExtension (usa core-min)
      FileProvider/                (fase 3, opcional)
      ShareExtension/              "Salvar no Kukylink"
    Tests/                         XCTest + testes de UI (XCUITest) + testes de contrato contra o servidor de teste
  scripts/
    build-xcframework.sh           cargo build por alvo, lipo (mac), xcodebuild -create-xcframework
    release-macos.sh               archive, assinar, notarizar, grampear, DMG, appcast Sparkle
```

Notas:
- O XCFramework **não** entra no git; é gerado (cache por hash dos `Cargo.lock` e fontes do núcleo). Para dev local: `scripts/build-xcframework.sh --dev` só do alvo atual.
- Gerar o `.xcodeproj` com XcodeGen evita conflito de merge e deixa o projeto revisável.
- Targets de extensão usam feature `core-min` do núcleo para ficar dentro do limite de memória.
- Código de UI compartilhado entre Mac e iOS fica em pacotes; só o que for AppKit ou UIKit específico fica nos alvos.

### CI (GitHub Actions)

- Runners: `macos-15` (Apple Silicon). Repositório público, então minutos de macOS não cobram. Cache com `Swatinem/rust-cache` e cache do `~/Library/Developer/Xcode/DerivedData`.
- Jobs:
  1. **rust**: `cargo fmt`, `clippy`, `cargo test` em Linux (rápido, barato) para tudo que não é FFI.
  2. **xcframework** (mac): instala alvos Rust, roda `build-xcframework.sh`, guarda como artefato.
  3. **apple-test** (mac): `xcodebuild test` do macOS e de iOS no simulador, mais testes de contrato contra um servidor local de teste (`DRIPPY_DB` de teste, nunca o de produção).
  4. **release-macos** (tag `apple-mac-vX.Y.Z`): importar certificado **Developer ID Application** para um keychain temporário a partir de secrets, `xcodebuild archive`, assinar com hardened runtime, `xcrun notarytool submit --wait` (com chave da API do App Store Connect), `xcrun stapler staple`, criar DMG, assinar o appcast do Sparkle (EdDSA), publicar no GitHub Releases e no servidor (`sudo systemctl start kukylink-update` equivalente).
  5. **release-ios** (tag `apple-ios-vX.Y.Z`): perfis e certificados por `fastlane match` (repositório privado criptografado) ou profile manual, `xcodebuild archive`, export, upload para **TestFlight** (`fastlane pilot` ou `xcrun altool`/API do App Store Connect). Envio para revisão é manual no início.
- Segredos: certificados `.p12`, senha do keychain, chave `.p8` de notarização e do App Store Connect, chave `.p8` do APNs (esta fica **no servidor**, não no CI), chave privada do Sparkle. Nada disso no repositório.
- Requisito inevitável: **Apple Developer Program (US$ 99 por ano)**, necessário para Developer ID, APNs, TestFlight e loja.

## 8. Roteiro em fases (esforço estimado)

Esforço em semanas de uma pessoa focada, **depois** que o núcleo Rust compartilhado e o servidor estiverem estáveis. Premissa: a pessoa conhece Swift e Rust. Estimativas têm margem de erro de +/- 40%.

### Fase 0: Fundamentos (3 a 4 semanas)
- Mac disponível (ver riscos), conta de desenvolvedor, certificados, repositório de CI.
- `kukylink-ffi` com UniFFI, `build-xcframework.sh`, Swift Package, "hello world" chamando Rust async dos dois SOs.
- Protótipos descartáveis que **resolvem riscos**: (a) bookmark em extensão de notificação no iOS; (b) herança de FDA por `run_command`; (c) medir tamanho do binário e memória.

### Fase 1: Kukylink no Mac, MVP do agente (4 a 6 semanas)
- Menu bar, pareamento por código, login item, escolha de pasta, permissões (write/commands/approval/admin), aprovação de comando com notificação nativa e botões, histórico, pausar, reconexão em wake e rede, Keychain, onboarding de TCC e FDA.
- Paridade com as 12 ações; Developer ID + notarização; Sparkle; DMG.
- Gerenciador mínimo: janela com navegação, abas, Quick Look, copiar/mover/lixeira, busca por nome.
- Critério de saída: substitui o agente Node em um Mac real por 2 semanas, idle < 25 MB.

### Fase 2: Gerenciador de arquivos forte no Mac (6 a 8 semanas)
- Painel duplo, fila de operações em segundo plano persistida, compactar/extrair, tags, busca rápida (Spotlight + índice Rust), renomear em lote, SMB via NetFS, "atividade da IA" por pasta com desfazer.
- Homebrew cask, site de download, documentação.

### Fase 3: iOS e iPadOS (7 a 10 semanas, em paralelo com o servidor)
- Servidor: transporte `push`, APNs, `/node/push-token`, `/node/job/:id`, upload, estado `acordavel`, "pendente", aprovação de escrita. (2 a 3 semanas, incluídas)
- App: pareamento (conta e QR), pasta própria, pastas via picker, camadas 1 e 3 de acordar, notificações com ações, histórico, pausar, gerenciador básico (iPhone e iPad com painel duplo), Quick Look, zip.
- Camada 2 (extensão de serviço) se o protótipo da fase 0 confirmar.
- TestFlight, depois revisão. Esperar pelo menos uma rejeição e um ciclo de ajuste de privacidade (reservar 1 a 2 semanas de calendário).

### Fase 4: Extras (cada item 3 a 6 semanas, por demanda)
- SFTP/WebDAV/nuvem no gerenciador (Mac e iOS) com `kukylink-vfs`.
- File Provider (Mac e iOS) para "Meus computadores" no Finder e no app Arquivos.
- Edição Mac App Store "somente arquivos".
- SMB próprio no iOS, stream/WebSocket em vez de long-poll, Live Activities para aprovações pendentes, Atalhos (App Intents) e widgets.

Total até o iOS na TestFlight: aproximadamente 20 a 28 semanas de uma pessoa. Se for cortar, corte o gerenciador da fase 2 antes de cortar o iOS, pois o iOS é parte do valor "liga o celular à IA".

## 9. Riscos e mitigação

| Risco | Impacto | Mitigação |
|---|---|---|
| **Falta de hardware Apple**: o desenvolvimento diário hoje é num servidor Linux; Xcode só roda em macOS | Alto | Comprar Mac mini M-series usado ou alugar Mac em nuvem (ex.: serviços de Mac remoto) para a fase 0; CI em `macos-15` não substitui o ciclo de desenvolvimento interativo |
| Latência e confiabilidade do acordar no iOS (usuário precisa tocar; push não é garantido) | Alto | Expectativa clara no produto e na resposta da IA ("pendente"); preferir push visível; ferramenta `get_job_result`; não prometer "sempre online" |
| Bookmark não resolve na extensão de notificação | Médio | Protótipo na fase 0; plano B é a camada 3 (toque); MVP não depende da camada 2 |
| Rejeição na App Store (privacidade, IA de terceiros, acesso remoto) | Médio | Consentimento explícito na primeira ligação, notas para o revisor, política de privacidade, sem `run_command`, sem código baixado |
| Mac sem sandbox depende de TCC/FDA e muda a cada versão do macOS | Médio | Onboarding guiado, detecção de falta de permissão com mensagem clara ao usuário e à IA, testar em betas |
| Dois agentes no mesmo Mac (Node antigo e app novo) | Baixo | Detectar `~/.kukylink/config.json`, oferecer migrar e desligar o antigo |
| Tamanho e memória do núcleo (rustls, russh, opendal, sqlite) | Médio | Features Cargo (`core-min`, `full`), `opt-level=z`, medir no CI com orçamento que falha o build |
| Notarização e assinatura quebram por mudança de política | Médio | Pipeline automatizado e testado a cada tag; hardened runtime desde o primeiro dia; manter `notarytool` atualizado |
| Gerenciador de arquivos é um produto inteiro e engole o cronograma | Alto | MVP e fases curtas; só o que dá diferencial (atividade da IA, painel duplo, fila); não competir com Path Finder em recursos periféricos |
| Divergência do núcleo entre plataformas | Alto | Núcleo único com testes de contrato; fachada UniFFI versionada; mudanças de protocolo só em `kukylink-proto` |
| Segurança: IA lendo arquivos sensíveis do celular ou Mac | Alto | Bloqueio de segredos no núcleo (não na UI), pasta própria como padrão, escrita desligada por padrão no iOS, histórico visível, pausa global, aprovações por notificação |

## 10. Decisões em aberto (precisam de resposta do dono)

1. Comprar ou alugar um Mac? Sem isso, nada acima começa.
2. Nome dos apps: "Kukylink" para Mac e iOS, e como chamar uma futura edição Mac App Store.
3. Preço: o gerenciador de arquivos será gratuito? Cobrar recursos avançados (painel duplo, nuvem) no site ou na loja muda as regras de pagamento.
4. Mantém-se o bundle id `solutions.kuky.kukylink` e o domínio `mcp.kuky.solutions` para Universal Links e associated domains?
5. Aceitar a expectativa de latência do iOS (segundos a minutos, às vezes com toque) como produto, ou adiar o iOS até existir demanda comprovada.

---

## Verificação (dez/2026)

Mudanças de decisão: nenhuma troca de tecnologia. Correção de produto: a regra 3.1.3(a) (leitores) NÃO se aplica ao Kukylink, então o app iOS não deve induzir ao pagamento externo nem trazer preços sem decidir entre StoreKit e exibir só o estado da conta. Acréscimo: a 5.1.2(i) proíbe exigir push para usar o app, então o iOS precisa funcionar em primeiro plano sem push. Continuam incertos (precisam de protótipo): bookmark na extensão de notificação, tempo e memória exatos da extensão, herança de FDA por `run_command`.

| Afirmação | Veredito | Fonte |
|---|---|---|
| 2.5.2: app autossuficiente, sem baixar ou executar código que mude funcionalidades | Confirmado | https://developer.apple.com/app-store/review/guidelines/ |
| 2.4.5(i): apps da Mac App Store precisam de sandbox | Confirmado (nomes exatos dos entitlements não reconferidos) | https://developer.apple.com/app-store/review/guidelines/ |
| 4.8: login de terceiros exige outro login equivalente (privacidade); dispensado para login próprio | Confirmado (texto atual não nomeia só Sign in with Apple, descreve requisitos) | https://developer.apple.com/app-store/review/guidelines/ |
| 5.1.2(i): divulgar e obter permissão explícita ao compartilhar dados com IA de terceiros | Confirmado (texto atual cita "third-party AI" e proíbe exigir push para usar o app) | https://developer.apple.com/app-store/review/guidelines/ |
| 5.1.1(v): exclusão de conta dentro do app | Confirmado | https://developer.apple.com/app-store/review/guidelines/ |
| 3.1.3(a) cobre o plano pago do site | Corrigido (só vale para conteúdo tipo revistas, livros, áudio, música e vídeo; enquadramento do Kukylink incerto) | https://developer.apple.com/app-store/review/guidelines/ |
| Push silencioso é limitado e não chega se o app foi encerrado pelo usuário | Confirmado (prioridade 5, poucos por hora, cerca de 30 s) | https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app |
| Notification Service Extension: cerca de 30 s e baixo limite de memória | Incerto (Apple não publica números; valores de relatos da comunidade; medir) | https://developer.apple.com/documentation/usernotifications/modifying-content-in-newly-delivered-notifications |
| Extensão resolve security-scoped bookmark guardado no App Group | Incerto (não documentado; protótipo da Fase 0 decide, plano B mantido) | (sem fonte oficial encontrada) |
| SMAppService.mainApp e agent(plistName:) existem a partir do macOS 13, gerenciados em Ajustes > Itens de Início | Confirmado | https://developer.apple.com/documentation/servicemanagement/smappservice |
| Apple Developer Program custa US$ 99 por ano | Confirmado em USD (valor em BRL não localizado; isenção só para ONGs, educação e governo) | https://developer.apple.com/br/help/account/membership/fee-waivers/ |
| UniFFI gera Swift com async e callbacks; maduro | Confirmado (0.32.0 em jun/2026, correções de vazamento em async Swift na 0.31.1) | https://raw.githubusercontent.com/mozilla/uniffi-rs/main/CHANGELOG.md |
