# Apps nativos Kukylink: Windows, Android e Linux

Status: proposta de arquitetura (branch `modernizacao`). Escopo: Windows, Android e Linux. Os sistemas da Apple ficam com outro documento.
Premissa: o protocolo atual (`/api/pair/*`, `/node/poll`, `/node/result`, permissões `write/commands/approval/admin`, `settings/settings_at/settings_dirty`) continua valendo. O agente em Rust (outra frente) é a base do "Kukylink agente" deste documento.

Observação de método: a primeira versão foi escrita sem pesquisa na web. Em dez/2026 as afirmações de maior peso foram conferidas em fontes oficiais (ver a seção "Verificação (dez/2026)" no fim). Duas correções mudaram decisões: a assinatura de código no Windows (o serviço gerenciado da Microsoft NÃO atende pessoas e empresas do Brasil) e o modo "Econômico" do Android (o push de alta prioridade precisa gerar notificação visível). Números de RAM e tamanho continuam sendo estimativas de ordem de grandeza e DEVEM ser confirmados com um protótipo medido (ver Fase 0).

---

## 0. Decisão do dono (19/12/2026): sem lojas, download direto do site

Esta decisão vale acima do resto do documento. Nada de Play Store, Microsoft Store, Flathub ou App Store. O usuário baixa
o APK, o .exe e o AppImage direto de mcp.kuky.solutions/baixar. O que muda:

| Tema | Como fica |
|---|---|
| Android: arquivos | `MANAGE_EXTERNAL_STORAGE` sem declaração ao Google: o app abre a tela "Acesso a todos os arquivos" e o usuário liga. SAF continua como alternativa para quem prefere dar só uma pasta. |
| Android: comandos | `run_command` pode existir no app (sem a política da Play), mas fica desligado por padrão e só roda dentro da pasta, como no desktop. |
| Android: instalação | O navegador pede "permitir apps desta fonte" na primeira vez. APK assinado com chave própria (esquemas v2 e v3), a mesma em todas as versões; perder a chave impede atualizar. |
| Android: atualização | O app lê o manifesto assinado (Ed25519, o mesmo esquema do agente Rust), baixa o APK novo, confere SHA-256 e assinatura e chama o `PackageInstaller` (permissão `REQUEST_INSTALL_PACKAGES`); o Android pede a confirmação do usuário. |
| Android: verificação de desenvolvedor do Google | Desde 30/09/2026, no Brasil, Indonésia, Singapura e Tailândia, vale para apps de lojas participantes; a FAQ oficial diz que APK instalado direto ainda não entra nesta fase. Em 2027 passa a valer para todos os apps em aparelhos certificados. Recomendação: abrir agora a conta "Full distribution" no Android Developer Console (taxa única de US$ 25, verificação de identidade) e registrar o nome do pacote com a impressão SHA-256 da chave. Assim o APK do site continua instalando normalmente em 2027. Sem registro, só instala pelo "fluxo avançado" (modo desenvolvedor, espera de um dia) ou por ADB. |
| Android: push | FCM não depende de distribuir pela Play, só do Google Play Services no aparelho; continua opcional. UnifiedPush e o modo "Sempre ligado" cobrem quem não tem. |
| Windows | Instalador `.exe` por usuário (sem pedir administrador), x64 e ARM64. Sem assinatura o Windows mostra "O Windows protegeu o computador" (SmartScreen) até o arquivo ganhar reputação. Para reduzir isso: SignPath Foundation (grátis para projeto open source, assina no CI a partir do repositório público) ou certificado OV de uma CA. Azure Artifact Signing não atende o Brasil. Atualização pelo próprio app, com o mesmo manifesto assinado. |
| Linux | AppImage (roda em qualquer distribuição) e `.deb`; mesmo atualizador assinado no AppImage. |
| Apple | Mac: `.dmg` do site precisa de Developer ID e notarização (US$ 99/ano) para abrir sem alerta; sem isso o usuário tem que liberar em Ajustes. iPhone: fora da União Europeia não existe instalação fora da App Store; fica para depois. |
| Página de download | Um cartão por sistema com botão, versão, tamanho e SHA-256; instruções curtas de instalação. Prévia: artefato "Kukylink apps: prévia". |

Fontes: developer.android.com/developer-verification e a FAQ do mesmo guia (lidas em 19/12/2026).

## 1. Resumo das decisões

| Tema | Decisão |
|---|---|
| Núcleo | Workspace Cargo único, crates pequenos, sem UI. Todo comportamento (arquivos, fila, política, protocolo) vive no núcleo. |
| UI Windows e Linux | Slint (um código, renderer nativo, sem webview). |
| UI Android | Jetpack Compose (Kotlin) com núcleo Rust via UniFFI. |
| Tauri 2 | Não usar. Webview no Linux (WebKitGTK) é o pior caso para listas grandes, e o mobile do Tauri ainda exige plugins Kotlin para tudo que importa aqui. |
| egui, Iced, Dioxus, Freya | Não usar na UI principal (acessibilidade e maturidade). |
| gtk-rs/relm4 | Não no início. Candidato a "casca GNOME nativa" na Fase 5 se o Linux for prioridade. |
| WinUI 3 via windows-rs | Não. XAML não é autorável em Rust de forma suportada. Usar APIs Windows (toast, Credential Manager, Shell) via `windows-rs` dentro do app Slint. |
| Protocolo | Compatível com v1. Adicionar v2 negociado: WebSocket (com queda para long-poll), job com id idempotente, progresso, cancelamento e transferência em blocos. |
| Android em segundo plano | Dois modos: "Econômico" (FCM de alta prioridade acorda o app, padrão) e "Sempre ligado" (serviço em primeiro plano com WebSocket). UnifiedPush no build F-Droid. |
| Windows | (Ver seção 0: sem lojas, só .exe do site.) App na bandeja (sem serviço do Windows). MSIX na Microsoft Store (a Store assina) e instalador .exe assinado para download direto, com certificado OV/EV de uma CA ou, por ser open source, SignPath Foundation (ver 7.2). Azure Artifact Signing (ex-Trusted Signing) NÃO está disponível para o Brasil. x64 e ARM64 nativos. |
| Linux | (Ver seção 0: AppImage e .deb do site.) Flatpak como canal principal, AppImage e .deb/.rpm como complementos. systemd `--user` para o modo sem interface. |
| Segredos | Credential Manager (Windows), Secret Service (Linux), Android Keystore. Nunca o `config.json` em texto claro. |

---

## 2. O que o produto é

Um único app por plataforma com duas faces que compartilham o mesmo processo e o mesmo núcleo:

1. Gerenciador de arquivos completo (valor por si só, mesmo sem conta).
2. Kukylink: o agente que expõe pastas escolhidas à conta e às IAs, com painel, aprovações, histórico e lixeira da IA.

Regra de produto que orienta tudo: o gerenciador funciona sem conta, o agente liga um clique depois. Isso torna o app útil para quem nunca usou IA e dá ao usuário de IA uma interface onde ele VÊ e DESFAZ o que a IA fez.

Diferencial a explorar (nenhum gerenciador concorrente tem): a IA é um "usuário" dentro do gerenciador. Arquivos tocados pela IA ganham selo, existe uma aba "Atividade da IA" com desfazer por operação, e a lixeira da IA (`.kukylink-lixeira`) é uma lixeira de primeira classe com restauração.

---

## 3. Arquitetura

### 3.1 Camadas

```
 UI Windows/Linux (Slint)        UI Android (Compose)
        |   chamadas diretas           |   UniFFI (Kotlin)
        v                              v
 +-----------------------------------------------------+
 | kukylink-app  (view-model: abas, painéis, seleção,   |
 |  fila de operações observável, estado do agente)     |
 +-----------------------------------------------------+
   |        |          |           |            |
 kl-fs   kl-search   kl-archive  kl-ops     kl-agent --- kl-proto
 (VFS)   (índice)    (zip/7z..)  (fila,     (laço,       (tipos v1/v2,
   |                              transfer.)  política,    transporte)
 backends: local, SAF(Android),               aprovação)
 SFTP, SMB, WebDAV, nuvem                          |
                                              kl-policy (SECRET, caminhos,
                                              permissões, sandbox)
 kl-platform (trait): cofre de segredos, notificações,
   seletor de pasta, abrir com, lixeira do SO, autostart
```

Princípio: `kl-app` não sabe nada de Slint nem de Compose. Ele expõe estado imutável por "snapshot" e comandos. Slint liga direto (mesmo processo, sem serialização). Compose usa UniFFI (records e objetos) e recebe atualizações por `Flow`/callback. Assim há UMA implementação da lógica de abas, seleção, ordenação, fila e histórico, e DUAS peles finas.

### 3.2 Estrutura do workspace Cargo

```
kukylink/
  Cargo.toml                 (workspace, resolver 2, lints comuns)
  crates/
    kl-proto/                tipos serde do protocolo v1 e v2, versões, golden tests JSON
    kl-policy/               lista SECRET, normalização e confinamento de caminhos,
                             regras de permissão (write, commands, approval, admin)
    kl-fs/                   trait Vfs + backend local (cap-std, openat2/handle-based),
                             lixeira (.kukylink-lixeira e lixeira do SO), metadados
    kl-fs-saf/               backend Android SAF (ponte JNI/UniFFI para DocumentsContract)
    kl-fs-remote/            SFTP (russh), SMB (smb-rs), WebDAV; OpenDAL para nuvens
    kl-search/               índice de nomes (SQLite FTS5 trigram), watcher (notify),
                             grep (grep-searcher/ripgrep libs), conteúdo opcional (tantivy)
    kl-archive/              zip, 7z (sevenz-rust2), tar.gz/xz/zst, extrair e criar, com limites
    kl-ops/                  fila de operações: copiar, mover, apagar, compactar; pausa,
                             retomada, verificação, conflito, progresso, cancelamento
    kl-preview/              miniaturas e prévias: imagem, SVG (resvg), PDF (pdfium-render),
                             texto com realce (syntect); vídeo via camada de plataforma
    kl-transport/            HTTP (reqwest + rustls), long-poll v1, WebSocket v2, reconexão,
                             backoff com jitter, verificador de certificados da plataforma
    kl-agent/                laço do agente: pareamento, poll, despacho de jobs, aprovação,
                             histórico local, sincronização de settings (settings_at)
    kl-platform/             traits (SecretStore, Notifier, FolderPicker, Autostart, OsTrash)
    kl-platform-win/         implementações Windows (windows-rs): Credential Manager/DPAPI,
                             toast, Shell, Run/StartupTask, IExplorerCommand
    kl-platform-linux/       Secret Service, portais XDG (ashpd), libnotify/portal, autostart
    kl-platform-android/     ponte UniFFI: Keystore, notificações, SAF, serviço, FCM
    kl-app/                  view-model compartilhado (abas, painéis, seleção, ordenação)
    kl-ffi/                  UniFFI (cdylib) para Android: expõe kl-app e kl-agent
  apps/
    desktop/                 binário "kukylink" (Slint): UI, bandeja, instalação
    agentd/                  binário "kukylink-agent" sem UI (servidor, Termux, systemd)
    android/                 projeto Gradle/Compose (consome libkl_ffi.so por ABI)
  tools/
    conformance/             suíte que fala com um servidor de teste e valida v1 e v2
    xtask/                   empacotamento (msix, flatpak, appimage, aab)
```

Notas:
- `kl-proto`, `kl-policy` e `kl-fs` são o coração de segurança: pequenos, sem dependência pesada, com cobertura alta e fuzzing (cargo-fuzz) nos normalizadores de caminho.
- `agentd` é o mesmo `kl-agent` sem UI: é o produto da frente "agente em Rust" e o que roda em servidores, VMs e Termux. O app com UI apenas embute o mesmo crate. Não existem dois agentes.
- Recurso por cargo features: `saf`, `smb`, `pdf`, `cloud`. Android sem SMB nativo no MVP, desktop sem SAF.

### 3.3 Runtime e concorrência

- tokio multi-thread no desktop (2 a 4 workers); no Android, runtime criado pelo `kl-ffi`, com threads limitadas a 2 quando em segundo plano.
- E/S de arquivo bloqueante em `spawn_blocking`/pool dedicado; listagem de diretório em streaming (iterador assíncrono) para a UI mostrar os primeiros itens em milissegundos.
- UI nunca bloqueia: toda leitura passa por `kl-app`, que entrega diffs em lote (a cada 16 a 50 ms) para evitar tempestade de eventos em pastas com 100 mil itens.

---

## 4. Frameworks de UI: comparação opinativa

Critérios: tamanho, RAM, aparência nativa, acessibilidade, maturidade em 2026, toque, lista com 100 mil arquivos. Notas de RAM e tamanho são estimativas a validar.

| Opção | Tamanho típico | RAM ociosa | Aparência | Acessibilidade | Maturidade | Toque | Lista 100 mil | Veredito |
|---|---|---|---|---|---|---|---|---|
| Slint | 5 a 12 MB (renderer femtovg/skia) | 40 a 90 MB | Estilos Fluent/Material/Cupertino, não é nativo, mas é coerente | AccessKit no desktop, em evolução; leitor de tela com lacunas (INCERTO, sem fonte atual que descreva o estado com Narrator e Orca; medir) | 1.x estável (1.17 em jun/2026, com bandeja do sistema e arrastar e soltar); Android e iOS recebem melhorias a cada versão, mas seguem como segunda classe | Sim | Excelente: `ListView` virtualizado e `Model` customizável | ESCOLHIDO no desktop |
| Tauri 2 | 3 a 10 MB + webview | 150 a 400 MB (processos do webview) | Web, estilizável | Boa (DOM) | Estável no desktop; mobile existe e plugins nativos são escritos em Kotlin e Swift (confirmado); nem todo plugin oficial é estável no mobile | Sim | Exige virtualização manual em JS; WebKitGTK engasga | Rejeitado |
| Dioxus | 5 a 20 MB | variável | Web (desktop) ou Blitz/Dioxus Native (ainda rotulado experimental na linha 0.7, em jun/2026) | Depende | Evoluindo rápido (0.7.x, rumo ao 0.8), ainda instável para app grande | parcial | Idem Tauri | Rejeitado |
| egui | 4 a 8 MB | 30 a 80 MB (redesenha) | Própria, "de ferramenta" | Fraca (AccessKit parcial) | Madura para ferramentas | Ruim | Bom em listas, mas sem IME/a11y confiáveis | Rejeitado |
| Iced | 5 a 10 MB | 40 a 80 MB | Própria | Sem acessibilidade utilizável | Pré 1.0 | Fraco | Bom, mas sem a11y | Rejeitado |
| Freya | pequeno | baixo | Própria (Skia) | Incipiente | Jovem | parcial | Promissor | Observar |
| gtk-rs + relm4 + libadwaita | usa libs do sistema | 50 a 100 MB | Nativa GNOME, perfeita no Linux | Ótima (ATK/AT-SPI) | Madura no Linux; no Windows é dolorosa | parcial | Ótima (GtkListView) | Opção futura só Linux |
| Compose + UniFFI | APK 20 a 35 MB com .so | 100 a 200 MB (JVM) | Material 3 nativo | Ótima (TalkBack) | Padrão da plataforma | Nativo | Excelente (LazyColumn + Paging) | ESCOLHIDO no Android |
| WinUI 3 via windows-rs | 10 a 30 MB (runtime do Windows App SDK) | 80 a 150 MB | Nativa Windows 11 | Ótima | Rust não tem caminho suportado para XAML | sim | boa | Rejeitado |

### Por que Slint no desktop (e a ressalva)

- Uma base de código para Windows e Linux, sem webview, sem runtime externo (alinhado ao objetivo de "binário único sem Node"). 
- Virtualização de listas é o requisito duro. Em Slint o `ListView` só instancia linhas visíveis, e implementamos `slint::Model` sobre um "visor" do núcleo (janela de N linhas, ordenação feita em Rust), então 100 mil arquivos custam alguns MB e rolam a 60 fps. Isso decide a escolha mais que a estética.
- Acessibilidade é o ponto fraco. Mitigação: aceitar a lacuna no MVP, mas planejar teclado completo (um gerenciador de arquivos vive de atalhos) e contribuir/acompanhar o AccessKit; medir com Narrator e Orca na Fase 3. Se a acessibilidade ficar abaixo do aceitável no Linux, relm4 vira a casca Linux (o `kl-app` já permite isso).
- Aparência: não será "nativa" no sentido estrito. Usar o estilo Fluent no Windows e um tema próprio escuro/claro no Linux, respeitando a preferência de tema do sistema (portal `color-scheme`). Fontes e escala HiDPI do sistema.
- Licença (verificada em dez/2026): Slint tem três opções. (1) GPLv3, grátis, cobre desktop, mobile, web e embarcado, sem exigir crédito. (2) Royalty-free 2.0, grátis, só para aplicativos Desktop, Mobile ou Web (embarcado excluído), exige atribuição (widget `AboutSlint` numa tela "Sobre", ou o selo na página pública de download) e é destinada a quem NÃO quer componentes copyleft, isto é, a apps proprietários. (3) Comercial. Para o Kukylink (open source, MIT, grátis, com planos pagos que são do SERVIÇO e não do binário), o caminho seguro é a opção 1: o código próprio pode continuar MIT, mas o binário distribuído que linka o Slint é, na prática, GPLv3, então o repositório deve publicar o código-fonte completo e avisar isso no README e na tela "Sobre". Os planos pagos não conflitam, porque a GPLv3 permite cobrar por serviço e por distribuição. O texto da royalty-free não proíbe expressamente apps open source, mas o foco é proprietário; se se quiser usá-la, pedir confirmação por escrito à Slint. Pendências: (a) a GPLv3 é considerada incompatível com os termos da App Store da Apple (irrelevante aqui, pois o Android usa Compose e a Apple usa SwiftUI); (b) distribuir binário GPLv3 pela Microsoft Store tem zona cinzenta de termos (INCERTO, validar antes de publicar na Store ou aceitar a royalty-free). Não é mais um bloqueio de decisão, só uma revisão jurídica rápida na Fase 0.

### Por que Compose no Android (e não Slint/Tauri/Rust puro)

- 80% do trabalho Android é a plataforma: SAF, permissões, serviço em primeiro plano, notificações com ação, FCM, Keystore, biometria, compartilhar/abrir com, TalkBack, IME, tema dinâmico Material You. Tudo isso é Kotlin de primeira classe. Escrever em Slint exigiria uma ponte JNI para cada item e entregaria um app que "parece estranho" no Android.
- O núcleo Rust fica intacto: `libkl_ffi.so` por ABI (arm64-v8a e x86_64; armeabi-v7a só se a telemetria justificar), bindings Kotlin gerados pelo UniFFI.
- Custo aceito: segunda UI. Mitigado porque o view-model é compartilhado em `kl-app`.

### Por que não WinUI 3

Seria o "mais nativo", mas exige C#/C++ para o XAML. Isso quebra a ideia de um núcleo único com uma pele fina em Rust e dobra a infraestrutura de build. As APIs que realmente diferenciam o Windows (toast com botões, Credential Manager, miniaturas do Shell, menu de contexto do Explorer, StartupTask) são acessíveis por `windows-rs` sem WinUI.

---

## 5. O gerenciador de arquivos

### 5.1 MVP (Fase 2), em ordem de prioridade

Essencial (sem isso não é gerenciador):
1. Navegar (lista, detalhes, grade, miniaturas), ordenar, filtrar, mostrar ocultos, caminho editável e migalhas.
2. Abas e painel duplo (desktop); no celular, abas por gaveta e "painel de destino" ao copiar/mover.
3. Seleção múltipla (toque longo, Ctrl/Shift, retângulo), copiar, mover, colar, apagar para a lixeira, renomear, nova pasta/arquivo.
4. Fila de operações em segundo plano, com progresso, velocidade, pausar/retomar/cancelar, tratamento de conflito (substituir, pular, manter os dois, aplicar a todos) e verificação opcional por hash.
5. Lixeira unificada: lixeira do SO para o gerenciador, `.kukylink-lixeira` para a IA, com restauração e esvaziamento por idade.
6. Favoritos e recentes; locais (discos, pastas do celular, unidades removíveis).
7. Busca rápida: por nome indexada (instantânea) e por conteúdo sob demanda (grep).
8. Prévia rápida (barra de espaço no desktop): imagem, texto/código com realce, Markdown, PDF, áudio e vídeo (reprodutor da plataforma).
9. Compactar e extrair: zip, tar.gz, 7z (extração de .rar apenas se a licença permitir; ver riscos).
10. Propriedades e permissões (Unix mode no Linux/Android; atributos e ACL básica no Windows), abrir com, copiar caminho.
11. Temas claro/escuro/seguir sistema, ocultar/mostrar extensões, idioma pt-BR e en.
12. Aba "IA" (liga o produto): painel de status do agente, atividade recente, desfazer, lixeira da IA.

Fase 3 em diante:
- Renomear em lote (padrões, contador, regex, prévia do resultado, desfazer).
- Análise de espaço (treemap/sunburst; no Windows leitura da MFT quando elevado, senão varredura paralela).
- Rede e nuvem: SFTP, SMB, WebDAV; Google Drive, OneDrive, Dropbox, S3 via OpenDAL, todos como "pontos de montagem" do mesmo `Vfs`.
- Localizar duplicados (tamanho, depois hash parcial, depois hash completo).
- Etiquetas/cores, painéis de pré-visualização lateral, comparar pastas e sincronizar (estilo Total Commander).
- Visualizador de imagens com navegação, rotação sem perda; leitor de EPUB/CSV simples.
- Cofre criptografado (pasta protegida por chave; cuidar de não prometer segurança forte sem revisão externa).
- Integração com Explorer/Dolphin/Nautilus (enviar para, abrir aqui, compartilhar com a IA).
- Transferência Wi-Fi local (servidor FTP/HTTP temporário no Android, como o MiXplorer).
- Operações elevadas (Windows UAC, Linux polkit) apenas por helper separado e minimalista, nunca o app inteiro elevado.

### 5.2 Decisões técnicas do gerenciador

- Trait `Vfs` assíncrona única: `list`, `stat`, `open_read`, `open_write`, `rename`, `remove`, `mkdir`, `copy_native?`, `watch`. Backends local, SAF, SFTP, SMB, WebDAV e nuvem implementam o mesmo trait, então copiar de SFTP para SAF usa o mesmo motor em `kl-ops`.
- Cópia local otimizada: reflink/`copy_file_range` no Linux, `CopyFileEx2` com progresso e `COPY_FILE_*` no Windows (suporta cancelamento e ReFS block cloning), cópia em blocos de 1 a 4 MiB no resto. Mover no mesmo volume é `rename`.
- Índice: SQLite com FTS5 `trigram` para nomes (busca por substring em milissegundos). Atualizações por `notify` (inotify, ReadDirectoryChangesW, FileObserver/poll no Android). No Windows, modo opcional "instantâneo" lendo o USN Journal/MFT (precisa elevação, por isso opcional). Indexar só pastas escolhidas por padrão, não o disco inteiro, para não drenar bateria nem disco.
- Listas grandes: o núcleo mantém o resultado já ordenado e filtrado e devolve janelas `[offset, limit]` à UI. A ordenação de 100 mil itens usa chaves pré-computadas (nome em minúsculas normalizado, extensão) para ficar abaixo de 50 ms.
- Miniaturas: cache em disco (padrão freedesktop `~/.cache/thumbnails` no Linux, cache próprio nos demais), geradas em pool de baixa prioridade. Windows usa `IShellItemImageFactory` (miniaturas de qualquer formato que o Explorer entende, inclusive vídeo). Android usa `ThumbnailUtils`/`MediaMetadataRetriever`. Linux usa `image`/`resvg` e `ffmpegthumbnailer` se existir. Evita embutir FFmpeg (tamanho e licença).
- PDF: `pdfium-render` com a biblioteca PDFium empacotada (5 a 10 MB) ou, no Android, `PdfRenderer` nativo. Não usar MuPDF (AGPL).
- Compactação com limites contra "zip bomb" e "zip slip": razão máxima de expansão, número máximo de arquivos, rejeitar `..` e caminhos absolutos, não seguir links simbólicos para fora do destino.

---

## 6. O agente Kukylink dentro do app

### 6.1 Funcionalidades de produto

- Painel de status: conectado/offline/pausado, nome do computador, pasta compartilhada, latência, versão, IA conectada.
- Pareamento: mostra código (`ABCD-1234`) e QR para `/parear?codigo=...`. No celular, abre o link direto no navegador e volta ao app por deep link `kukylink://pareado`. Mantém o fluxo RFC 8628 existente.
- Pasta compartilhada: seletor de pasta nativo (portal no Linux, `IFileOpenDialog` no Windows, SAF `ACTION_OPEN_DOCUMENT_TREE` ou All files access no Android). Várias pastas no futuro (o protocolo hoje fala "workspace" único, ver 8.4).
- Permissões: interruptores de edição, comandos, aprovação (perguntar/sempre) e modo admin (off/ask/always), sincronizados com o site pela lógica `settings_at`. O app é "o terminal" do ponto de vista do servidor: ao mudar localmente marca `settings_dirty`.
- Aprovação de comandos: notificação nativa com o comando completo, o computador e botões Aprovar/Recusar; no Android com autenticação biométrica opcional. A decisão vai pelo mesmo caminho do painel web (o servidor aceita a primeira).
- Histórico: lista local (SQLite) de cada job: hora, ferramenta, caminho, resultado, e para escrita/remoção, ponteiro para a cópia na lixeira da IA. Botão "Desfazer" quando possível.
- Pausar: um interruptor que para de buscar jobs (o computador fica "offline" para o servidor) sem fechar o app. Pausas temporárias (15 min, 1 h, até amanhã).
- Lixeira da IA: `.kukylink-lixeira` visível, com restauração, esvaziamento e retenção configurável.
- Mudança de comportamento importante: tudo que a IA apagar vai para a lixeira, nunca definitivo (já é regra do agente atual; manter).

### 6.2 Núcleo do agente (`kl-agent`)

Responsabilidades: pareamento, laço de poll/WS, despacho dos 12 jobs, política, aprovação local, histórico, sincronização de settings. Os jobs chamam `kl-fs`/`kl-search`/`kl-policy`, os MESMOS crates do gerenciador. A IA e o usuário passam pelo mesmo `Vfs`, mas o agente usa um `Vfs` "confinado" (ver 9.1).

`system_info` e `run_command`:
- `run_command` existe só onde faz sentido: desktop e Termux. No app Android da Play Store, desligado por padrão e sem shell do sistema (o app não tem como executar binários fora de seu sandbox de forma útil; ver 7.5).
- Execução com Job Object (Windows), cgroup/`setsid` + limites (Linux), tempo máximo, saída truncada, diretório de trabalho dentro da pasta compartilhada.

---

## 7. Plataformas

### 7.1 Android

Acesso a arquivos (a decisão mais difícil do projeto):

| Mecanismo | O que dá | Custo |
|---|---|---|
| SAF (`ACTION_OPEN_DOCUMENT_TREE`) | Acesso por pasta escolhida, aceito pela Play Store sem declaração | Lento (cada operação passa pelo `ContentResolver`/binder), sem caminho real, sem `std::fs`, listagem de 100 mil itens é sofrida; bloqueia `Android/data` e `Android/obb` |
| `MANAGE_EXTERNAL_STORAGE` (All files access) | Caminhos reais, `std::fs` direto, velocidade nativa, núcleo Rust sem ponte | Exige declaração na Play; só permitido quando o app é core file manager/backup/antivírus |
| Shizuku/root | `Android/data` e outros | Opcional, nicho, nunca no caminho principal |

Decisão: suportar os dois, atrás da trait `Vfs`.
- O app é, de fato, um gerenciador de arquivos, o que a política de "All files access" da Play lista como caso de uso permitido (gerenciadores de arquivos, backup e restauração, antivírus, gerenciamento de documentos, busca no aparelho, criptografia de pastas, migração de aparelho). Confirmado em dez/2026. Condições: a função central do app deve exigir a permissão e estar destacada na descrição da loja; a declaração (Permissions Declaration Form no Play Console) deve explicar por que SAF e MediaStore não bastam; seleção manual de arquivos e acesso a mídia são usos proibidos. Para não parecer "só um agente de IA", a ficha da Play deve apresentar o gerenciador de arquivos como função central. A aprovação não é garantida (a Google pode também conceder exceção temporária), então o plano B precisa existir desde o início.
- Plano B (e padrão para quem não concede All files access): SAF via `kl-fs-saf`, que chama `DocumentsContract` e `ContentResolver` pela ponte. Para performance, usar `DocumentsContract.buildChildDocumentsUriUsingTree` com consultas em colunas mínimas (nome, tamanho, data, mime) em vez de `DocumentFile`, que é muito mais lento.
- Para a IA, o agente compartilha UMA pasta. Mesmo com All files access, o agente confina à pasta escolhida (não ao armazenamento inteiro), preservando a promessa de privacidade. Modo admin no Android abre o armazenamento compartilhado (não o `/data` de outros apps, que é inacessível por desenho).
- Distribuição: Play Store (AAB), F-Droid/APK direto (mesma base, sem FCM, com UnifiedPush), e Termux (agente `agentd` compilado para `aarch64-linux-android`/bionic, continua suportado e documentado).

Segundo plano, bateria e Doze:

- Long-poll contínuo em celular é a pior opção: mantém a rádio acordada, não sobrevive ao Doze (rede é suspensa) e consome bateria. O app em primeiro plano com notificação persistente contorna, mas é invasivo.
- Modo Econômico (padrão):
  - O servidor guarda o token FCM do dispositivo. Quando a IA enfileira um job para um celular offline/"dormindo", o servidor envia uma mensagem FCM de alta prioridade (sem conteúdo sensível: só `{"t":"wake"}`). CORREÇÃO (dez/2026): a Google só mantém a prioridade alta se a mensagem resultar em notificação visível; mensagens "silenciosas" podem ser rebaixadas a prioridade normal (avaliação em 7 dias, por instância do app), e então o app perde a isenção para iniciar serviço em primeiro plano e recebe `ForegroundServiceStartNotAllowedException`. Portanto cada wake deve mostrar uma notificação curta ("Uma IA está acessando seus arquivos", com Pausar), e o código deve checar `RemoteMessage.getPriority()` antes de iniciar o serviço, caindo para WorkManager se vier rebaixada. Latência no modo normal pode chegar a minutos; o produto não pode prometer tempo real nesse modo.
  - O app, ao receber, tem uma janela curta para iniciar um serviço em primeiro plano ou um trabalho "expedited" do WorkManager, abrir a conexão (WS ou um poll), pegar o job, executar, responder e dormir de novo. Latência típica de 1 a 5 s.
  - Entre chamadas o app não mantém conexão: custo de bateria desprezível.
  - Prioridade alta do FCM é rebaixada se as mensagens não geram notificação visível ao usuário (confirmado, ver correção acima), inclusive se o usuário desligou as notificações do app. Por isso a notificação por wake é requisito de projeto, não opcional, e a tela de onboarding deve pedir a permissão de notificações. Medir a taxa de entrega em aparelhos Xiaomi/Samsung/Huawei (otimizadores agressivos matam o app; incluir tela guiada "Permitir execução em segundo plano" e link para dontkillmyapp).
- Modo Sempre ligado (opção): serviço em primeiro plano com WebSocket, para quem quer resposta instantânea ou usa o celular como "servidor". Tipo de serviço: `dataSync` (confirmado) tem limite de 6 h somadas a cada 24 h para apps com target Android 15+, contado só em segundo plano e zerado quando o usuário abre o app; ao estourar, o sistema chama `Service.onTimeout()` e o serviço tem poucos segundos para chamar `stopSelf()`, senão ocorre falha; além disso o `dataSync` não pode ser iniciado a partir de `BOOT_COMPLETED` no Android 15. É inadequado para uma ponte permanente. Usar `specialUse`: a documentação lista timeout só para `dataSync`, `mediaProcessing` e `shortService`, então `specialUse` não tem esse limite; exige a permissão `FOREGROUND_SERVICE_SPECIAL_USE`, a `<property android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE>` em texto livre no manifesto e declaração em Play Console > Conteúdo do app, e o texto é revisado manualmente na publicação. Não encontrei mudança de timeout específica do Android 16 (INCERTO; reverificar a página de timeouts antes de publicar). Mostrar notificação persistente com o botão Pausar.
- Android 14+ exige declarar o tipo do serviço e a permissão correspondente; Android 15 proíbe iniciar certos tipos (dataSync, mediaPlayback, camera, microphone, phoneCall, mediaProjection) a partir de `BOOT_COMPLETED`. O `specialUse` não está nessa lista, mas por prudência o reinício após o boot deve agendar um trabalho (WorkManager) que inicia o serviço quando o app estiver elegível, em vez de depender da isenção.
- Dependência do Google: FCM requer Google Play Services. No build F-Droid usar UnifiedPush (o servidor Kukylink envia para um distribuidor, ex. ntfy). O servidor precisa de um campo `push: {kind: fcm|unifiedpush|none, token|endpoint}` por dispositivo. Sem push, cair no modo Sempre ligado.
- TLS no Android: usar `rustls-platform-verifier` para respeitar a loja de certificados do sistema (incluindo AC corporativa).

### 7.2 Windows

- Forma: app na bandeja (ícone, menu: Abrir, Pausar, Sair) iniciado no logon. NÃO usar serviço do Windows por padrão: o agente precisa da sessão do usuário (pastas do perfil, OneDrive, unidades de rede mapeadas, notificações com botões de aprovação). Serviço não consegue mostrar interface na sessão 0. Para servidores sem login, oferecer `agentd` como tarefa agendada "ao iniciar" (headless), documentado como modo avançado.
- Autostart: `StartupTask` (MSIX) ou chave `HKCU\...\Run`; o usuário controla em Configurações. Sem tarefa elevada.
- Notificações: toast com botões Aprovar/Recusar (`windows-rs`/WinRT `ToastNotification` com AUMID registrado; no MSIX a identidade vem do pacote, no instalador clássico registrar atalho com AUMID). A ativação do toast reabre o app e roteia a decisão.
- Instalador (duas vias):
  1. MSIX publicado na Microsoft Store (a Store também aceita EXE/MSI sem empacotar desde 2021, mas nesse caso o desenvolvedor assina o instalador, a Store não reassina; a conta individual é gratuita pelo novo fluxo de cadastro, com taxa antiga de US$ 19 em alguns caminhos, e a de empresa cerca de US$ 99, valores a conferir no Partner Center). Vantagem: assinatura da Store sem comprar certificado, atualização automática, instalação e remoção limpas, identidade de pacote (toast, StartupTask, menu de contexto moderno). Cuidado: apps empacotados com `runFullTrust` não têm virtualização de arquivos do usuário, mas escritas em AppData e registro são virtualizadas; guardar dados do app apenas em `LocalAppData` por API e nunca depender de caminho literal.
  2. Instalador `.exe` assinado fora da Store (Inno Setup ou WiX/cargo-packager) para quem baixa do site, incluindo instalação por usuário sem UAC. Atualizador próprio (como o agente atual faz com `latest`), com assinatura da atualização verificada (minisign/Ed25519) ANTES de trocar o binário. Isso resolve também um risco do agente atual: hoje a atualização baixa código sem assinatura; no Rust, verificar assinatura sempre.
  - MSI só se um cliente corporativo pedir implantação por GPO; não é prioridade.
- Assinatura de código (CORRIGIDO em dez/2026): o Azure Trusted Signing foi renomeado para Artifact Signing. A região Brazil South existe, mas os certificados de confiança pública só são emitidos para ORGANIZAÇÕES nos EUA, Canadá, UE, Reino Unido, Austrália, Nova Zelândia, Japão, Coreia do Sul, Singapura, Suíça, Noruega e Israel, e para DESENVOLVEDORES INDIVIDUAIS apenas nos EUA e Canadá. Brasil não está na lista, então NÃO dá para contar com ele (a menos que haja uma empresa aberta num país elegível). O preço atual não aparece na página da Microsoft (mostra "$-"); o histórico era cerca de US$ 9,99 por mês (Basic, 5 mil assinaturas) e US$ 99,99 (Premium), INCERTO. Plano revisado: (1) MSIX na Microsoft Store, que o próprio Store assina, sem comprar certificado; (2) para o download direto, o projeto é open source, então pedir certificado gratuito à SignPath Foundation (exige licença OSI, repositório público, build automatizado, MFA e o selo "Free code signing provided by SignPath.io"; o editor que aparece é a SignPath Foundation, não o Kukylink; condições parcialmente verificadas, INCERTO se a licença efetiva GPLv3 do binário é aceita sem ressalvas), ou (3) comprar certificado OV/EV de uma CA (chave em HSM/token). Sem assinatura, o SmartScreen assusta o usuário, o que é fatal para um produto de confiança. Assinar o exe, o instalador e o MSIX.
- Arquiteturas: x64 e ARM64 nativos (`x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`), pacote MSIX bundle com ambos. Slint e as dependências escolhidas compilam em ARM64; confirmar `pdfium` ARM64 e `ring/aws-lc` (usar `rustls` com `ring` para simplificar a toolchain no Windows).
- Integração com o Explorer:
  - Menu de contexto: comando "Compartilhar com a IA (Kukylink)" via `IExplorerCommand` (menu moderno do Windows 11, exige pacote com identidade, sparse package serve para o instalador clássico) e verbos no registro para o menu clássico.
  - "Enviar para" e arrastar para a bandeja.
  - Substituir o Explorer como gerenciador padrão: não é suportado oficialmente; NÃO prometer. Registrar o app como visualizador possível e "Abrir no Kukylink" para pastas.
  - Ícones de sobreposição (selo "IA") exigem DLL de shell extension (COM), risco de travar o Explorer. Adiar para depois da Fase 4.
- Detalhes de segurança de caminho no Windows (críticos para `kl-policy`): nomes reservados (CON, NUL, COM1), fluxos alternativos (`arquivo.txt:stream`), nomes 8.3 (`PROGRA~1`), prefixos `\\?\`, UNC, junctions e links simbólicos, maiúsculas/minúsculas e normalização Unicode. Resolver sempre pelo identificador final do arquivo aberto (`GetFinalPathNameByHandle`) e comparar com a raiz.

### 7.3 Linux

- Canais: Flatpak (Flathub) como principal, AppImage (rápido para testar e para distros sem Flatpak), `.deb` e `.rpm` (cargo-deb, cargo-generate-rpm) para quem quer integração total. Snap não é prioridade.
- Flatpak e sandbox: um gerenciador de arquivos precisa de acesso amplo. Pedir `--filesystem=host` (ou `home`) justificado no metadata do Flathub, como fazem outros gerenciadores; ainda assim usar portais para o seletor de pasta, notificações, `OpenURI`, `Background` (autostart) e `Secret`. O agente confinado à pasta escolhida continua valendo por cima.
- Portais XDG via `ashpd`: FileChooser, Notification, Background (pedir execução em segundo plano e autostart), OpenURI, Trash (`org.freedesktop.portal.Trash`), Secret, Settings (tema).
- Segredos: Secret Service (libsecret) pela crate `keyring`/`oo7`; funciona também dentro do Flatpak pelo portal. Sem keyring (servidores, WMs mínimos): arquivo `600` cifrado com chave derivada do `machine-id` somado a uma senha opcional, e aviso claro de que o nível de proteção é menor.
- Modo sem interface: unidade `systemd --user` (`kukylink.service`, `Restart=on-failure`, `loginctl enable-linger` opcional) rodando `kukylink-agent`. É o que o agente atual já instala; manter o mesmo nome de serviço para migração suave.
- Lixeira: spec freedesktop.org Trash (`trash` crate) para o gerenciador; `.kukylink-lixeira` para a IA.
- Bandeja: StatusNotifierItem (KDE, GNOME precisa da extensão AppIndicator). Como não é garantido no GNOME, o app deve funcionar bem sem ícone de bandeja (notificação + janela).
- Wayland: Slint/winit funcionam em Wayland e X11; testar arrastar e soltar e a área de transferência (formato `text/uri-list`) em ambos.
- Dolphin/Nautilus: ações de serviço (`.desktop` com `Actions`, `.service` do KDE, script do Nautilus) para "Compartilhar com a IA", sem extensão compilada.

### 7.4 Matriz de capacidades por plataforma

| Item | Windows | Linux | Android |
|---|---|---|---|
| Acesso a arquivos | total, confinado à pasta | total, confinado à pasta | All files access (Play sob declaração) ou SAF; confinado à pasta |
| Execução de comandos | sim (opt-in) | sim (opt-in) | só Termux; desligado no app da Play |
| Segundo plano | bandeja + autostart | systemd user / Background portal | FCM + WorkManager, ou serviço em primeiro plano |
| Segredo | Credential Manager | Secret Service | Keystore |
| Aprovação | toast com botões | notificação portal | notificação com ação + biometria opcional |
| Atualização | Store ou atualizador assinado | Flatpak/pacote ou atualizador (AppImage) | Play ou F-Droid |

### 7.5 Termux

O agente `kukylink-agent` (mesmo crate `kl-agent`, sem UI) é compilado para `aarch64-linux-android` e publicado como binário estático. Fica documentado como alternativa: dá `run_command` real e acesso ao `~/storage` sem passar pela política da Play. O app Android e o Termux NÃO devem competir pelo mesmo computador: o pareamento é por dispositivo e cada um aparece com nome diferente no painel.

---

## 8. Protocolo

### 8.1 Compatibilidade (obrigatória)

O app fala v1 sem mudança: `POST /api/pair/start`, `POST /api/pair/poll`, `POST /node/poll` (`wait: 25`, `caps`, `version`, `settings_dirty`...), `POST /node/result`, atualização por `latest`. Garantias:
- Suíte `tools/conformance` com respostas congeladas (golden files) de v1, executada em CI contra o servidor Node real.
- O campo de versão enviado passa a ser `kukylink-rs/<ver>-<plataforma>`; o servidor não deve depender dele para comportamento.
- O app com UI NÃO se auto-atualiza trocando binários (Store e gerenciadores de pacote cuidam disso); apenas avisa quando `latest` é maior. O `agentd` mantém autoatualização opcional, com assinatura verificada.

### 8.2 Propostas v2 (aditivas, negociadas)

1. Negociação: o agente envia `proto: [1,2]` no `/node/poll`; o servidor responde `proto: 2` e `ws: "wss://.../node/ws"`. Servidor antigo ignora, e tudo segue em long-poll. Zero quebra.
2. WebSocket em `/node/ws` (autenticado com o token do computador no cabeçalho), quadros JSON com os MESMOS corpos de job/result de hoje, mais:
   - `hello` com versão, capacidades e `settings_at`;
   - `ping`/`pong` aplicativo (a cada 25 a 55 s no Wi-Fi; no celular mais longo, pois NAT de operadora derruba ociosos em 2 a 5 min, por isso o modo Econômico no Android usa FCM e não WS contínuo);
   - `settings` empurrado do servidor (hoje isso "acorda o poll", vira evento direto);
   - `cancel {id}`: o servidor cancela job em andamento (hoje não há como);
   - `progress {id, pct, msg}`: para buscas longas, cópias e comandos, melhorando a experiência na IA e no painel.
3. HTTP/2 SSE como queda intermediária onde proxies bloqueiam WebSocket: `GET /node/events` (servidor para agente) e `POST /node/result` como hoje. Ordem de fallback: WS, SSE, long-poll.
4. Ganho esperado: o long-poll de 25 s faz cerca de 3.450 requisições por dia por computador mesmo sem uso (cada uma com cabeçalhos e, se a conexão cair, handshake TLS). Com WS ocioso são alguns milhares de quadros pequenos de ping e uma única conexão; no celular com FCM, zero tráfego ocioso. Também reduz o custo de CPU do servidor (menos handlers por segundo) e a latência de entrega do job (de "até 25 s no pior caso do ciclo" para dezenas de ms).
5. Jobs idempotentes: `id` já existe; o agente deve lembrar os últimos N ids e reenviar o resultado em vez de reexecutar se o servidor reentregar após queda (importante para `write_file`/`delete_path`).
6. Transferência de blobs: resultados grandes hoje vão inline no JSON. Propor `PUT/GET /node/blob/:id` (URL curta, uma vez) com `Range` e retomada, e o resultado carrega só uma referência. Habilita ler/escrever arquivos de centenas de MB e enviar para a IA imagens e PDFs sem inflar a fila em memória do servidor.
7. Lote: `read_file` de vários arquivos e `list_directory` com paginação por cursor (hoje 100 mil itens num JSON só é impraticável).
8. Múltiplas raízes: `workspaces: [{id, name, path_label}]` no `caps`, e jobs com `workspace`. Mantém compatibilidade com um único `workspace` (nome base) como hoje.
9. Push: `POST /api/device/push` registra `{kind, token|endpoint}`; o servidor dispara `wake` quando enfileira job para dispositivo com push registrado e sem conexão aberta.
10. Hash e assinatura da atualização: `latest` passa a incluir `sha256` e `sig` (Ed25519).
11. Fora do escopo agora, mas registrado: criptografia ponta a ponta dos conteúdos entre agente e IA (o servidor hoje enxerga os dados em trânsito). É diferencial de confiança, mas muda o modelo MCP; discutir em outro documento.

### 8.3 Reconexão

Backoff exponencial com jitter total (1 s até 60 s no desktop, até 5 min no celular), reinício imediato ao voltar a rede (`NetworkCallback` no Android, `NotifyAddrChange` no Windows, netlink no Linux), e sem tempestade de conexões após queda do servidor.

### 8.4 Pontos que dependem do servidor (fora do escopo deste repositório de apps)

Itens 2, 3, 6, 7, 8 e 9 exigem mudanças em `src/hub.mjs`/`server.mjs`. Todos são aditivos. Priorizar: 5 (idempotência), 2 (WS) e 9 (push) antes do Android; 6 e 7 junto do gerenciador de arquivos remoto.

---

## 9. Segurança

### 9.1 Confinamento e bloqueio de credenciais

- `kl-policy` é a única fonte da lista SECRET (portada do agente atual e ampliada: `.env*`, `id_rsa*`, `*.pem`, `*.key`, `.aws/credentials`, `.ssh/`, `.git-credentials`, `.npmrc`, `.netrc`, cofres de senha, perfis de navegador (Cookies, Login Data), `kukylink` `config.json`, `.kube/config`, `*.kdbx`, chaves de carteira). Aplicada em listagem (ocultar), leitura, escrita, busca e grep, e também na ordenação por caminho final (depois de resolver links).
- Confinamento sem corrida (TOCTOU): usar `cap-std`/`openat2` com `RESOLVE_BENEATH` no Linux, abertura por handle e verificação do caminho final no Windows, `O_NOFOLLOW` onde cabível. Nunca confiar em "canonicalizar e depois abrir".
- O gerenciador (usuário) pode ver os segredos do próprio usuário (é o computador dele), mas qualquer operação originada do agente passa pelo `Vfs` confinado + SECRET. O código deve tornar impossível por tipos "esquecer" a política: `AgentVfs` é um tipo diferente de `UserVfs`.
- Raiz do disco e pasta pessoal nunca são apagáveis pela IA (regra existente, manter), e `delete_path` sempre move para `.kukylink-lixeira`.
- Limites: tamanho máximo de leitura por job, número de resultados, profundidade de grep, tempo de execução, para evitar que uma IA esgote RAM/bateria.

### 9.2 Aprovação local e injeção de prompt

- A aprovação SEMPRE mostra o comando literal, o diretório e o computador; nunca um resumo gerado pela IA.
- Padrão seguro: comandos desligados; "aprovação sempre" exige confirmação extra com texto explicando o risco. "Este e os próximos por prazo" mostra o prazo restante no painel e tem botão de revogar.
- Conteúdo de arquivo lido pela IA pode conter instruções maliciosas (injeção de prompt). Defesa do lado do app: escritas e comandos disparados logo após leituras de arquivos "externos" (downloads, anexos) ganham destaque no histórico; e a política de aprovação continua dependendo do dono, não da IA.
- A chave da IA local (`full`) é a mais poderosa; tratá-la como segredo de primeira classe (cofre do SO, nunca exibida em log).

### 9.3 Armazenamento de token e dados locais

- Token do computador e chave da IA local no cofre do sistema: Windows Credential Manager/DPAPI (`windows-rs`/`keyring`), Secret Service no Linux, Android Keystore (chave AES-GCM não exportável, preferindo StrongBox; token cifrado em arquivo privado do app, sem `allowBackup`).
- `config.json` com permissão 600 passa a guardar só dados não sensíveis (servidor, nome, pasta, `settings_at`); migração automática do token do `~/.kukylink/config.json` do agente Node para o cofre, apagando o texto claro depois.
- Histórico local em SQLite contém caminhos (não conteúdo). Opção de limpar e de retenção.
- Logs nunca imprimem tokens nem conteúdo de arquivo; redaction centralizada.

### 9.4 Sandbox do que a IA executa

- Desktop: `run_command` com Job Object e token restrito (Windows), `bubblewrap`/Landlock quando disponível (Linux), limites de tempo, memória e processos; sem herança de variáveis de ambiente sensíveis (limpar `*_TOKEN`, `AWS_*` etc.).
- Android: o próprio sandbox do app é o limite; sem shell.
- Supply chain: `cargo-deny`, `cargo-audit`, builds reproduzíveis quando possível, SBOM, assinatura dos artefatos, travar versões com `Cargo.lock`, revisar dependências de nuvem (OpenDAL é grande: ativar apenas features usadas).
- TLS: `rustls` (sem OpenSSL), HSTS do servidor, opcionalmente fixar a chave pública do `mcp.kuky.solutions` com margem de rotação (apenas se houver processo de rotação seguro, senão pode travar todos os clientes).

---

## 10. Roteiro por fases (estimativa de esforço)

Premissas: equipe de 2 a 3 pessoas (1 núcleo Rust, 1 UI desktop, 1 Android/Kotlin em tempo parcial), em pessoa-semana (p-sem). Estimativas com margem de erro de 30 a 50%.

### Fase 0: Fundação e riscos (3 a 4 semanas, ~8 p-sem)
- Workspace, CI (Windows x64/ARM64, Linux x64/ARM64, Android), lints, `cargo-deny`.
- `kl-proto` com golden tests do v1 e suíte `conformance` contra o servidor Node.
- `kl-policy` + `kl-fs` local com fuzz nos caminhos; teste de TOCTOU e links.
- Protótipos medidos: (a) Slint com 100 mil itens, (b) Compose + UniFFI listando via `libkl_ffi.so`, (c) FCM wake em 3 aparelhos de marcas diferentes, (d) listagem SAF de 50 mil itens. Os números decidem se Slint e SAF são viáveis; é a fase que reduz mais risco.
- Verificar licença Slint x licença do Kukylink; abrir a conta de desenvolvedor Play e iniciar a declaração de All files access (o prazo da Google é incerto).
- Entrega: esqueleto compilando em 3 plataformas e relatório de medidas.

### Fase 1: Kukylink agente com painel (8 a 10 semanas, ~22 p-sem)
- Agente completo em `kl-agent` falando v1 (junto com a frente do agente Rust).
- Desktop (Slint): bandeja, pareamento por código e QR, escolha da pasta, permissões, status, aprovação por toast/notificação, histórico, pausar, lixeira da IA.
- Android (Compose): mesmo painel, FCM + modo Econômico (precisa do passo 9 do servidor) e modo Sempre ligado, tela guiada de bateria.
- Instaladores: MSIX + exe assinado, Flatpak + AppImage + .deb, AAB + APK.
- Cofre de segredos nas 3 plataformas e migração do agente Node.
- Valor: já substitui o agente Node em RAM e instalação, com interface. Publicar como "Kukylink 1.0" (agente primeiro).

### Fase 2: Gerenciador de arquivos MVP (10 a 14 semanas, ~30 p-sem)
- `kl-fs`, `kl-ops`, `kl-search`, `kl-archive`, `kl-preview` completos para a lista da seção 5.1.
- UIs: abas, painel duplo, seleção, fila de operações, lixeira, favoritos, busca, prévia, temas.
- Android: SAF e All files access com a mesma interface; Play em revisão.
- Entrega: "Kukylink Arquivos" como parte do mesmo app; testes de desempenho com 100 mil e 1 milhão de arquivos.

### Fase 3: Produtividade e rede (8 a 10 semanas, ~20 p-sem)
- Renomear em lote, análise de espaço, duplicados, comparar e sincronizar.
- SFTP, SMB, WebDAV, nuvens via OpenDAL; WS/SSE do protocolo v2 e blobs.
- Acessibilidade: auditoria com Narrator, Orca e TalkBack, correções.

### Fase 4: Integração com o sistema (6 a 8 semanas, ~14 p-sem)
- Menu de contexto do Explorer e ações Dolphin/Nautilus, "Enviar para", transferência Wi-Fi local no Android, índice instantâneo por USN (opcional) e polimento de ARM64.
- Várias pastas compartilhadas (v2 `workspaces`), sandbox de comandos (Landlock, Job Object).

### Fase 5: Opcional
- Casca GNOME nativa (relm4) para o Linux, cofre criptografado, E2E entre agente e IA, overlays do Explorer.

Total até a Fase 3 (produto completo "muito bom"): cerca de 30 a 38 semanas calendário com a equipe acima (~80 a 90 p-sem). A Fase 1 sozinha entrega valor em 2 a 3 meses.

---

## 11. Riscos e mitigações

| Risco | Impacto | Mitigação |
|---|---|---|
| Play Store negar `MANAGE_EXTERNAL_STORAGE` | Android lento via SAF | SAF como padrão desde o início; All files access só no build direto/F-Droid se negado; medir SAF na Fase 0 |
| Play exigir justificativa para serviço em primeiro plano `specialUse` | Modo Sempre ligado pode ser recusado | Modo Econômico (FCM) como padrão; modo Sempre ligado só no build direto se preciso |
| Otimizadores de bateria de fabricantes matam o app | Jobs perdidos, IA acha o celular offline | Tela de orientação, FCM de alta prioridade, painel mostra "último contato"; documentar |
| Dependência do Google (FCM) | Usuários sem Play Services | UnifiedPush e modo Sempre ligado |
| Acessibilidade do Slint insuficiente | Exclusão de usuários, requisito de lojas corporativas | Medir na Fase 0 e 3; plano relm4 no Linux; teclado completo desde o MVP |
| Licença do Slint (GPLv3/royalty-free) | Binário passa a ser GPLv3; termos da Microsoft Store incertos | Verificado: usar GPLv3 e publicar o código; revisão jurídica rápida antes da Store; alternativas: royalty-free com atribuição ou comercial |
| Segurança de caminhos (links, ADS, 8.3, TOCTOU) | Vazamento de segredos ou escape da pasta | `kl-policy` isolado, fuzz, `cap-std`, testes específicos por SO, revisão externa antes da 1.0 |
| IA apaga/altera arquivos | Perda de dados | Lixeira da IA sempre; desfazer no histórico; limites de operações em massa com confirmação |
| Escopo enorme (gerenciador + agente + 3 SOs) | Atraso, produto raso | Lançar o agente primeiro (Fase 1), gerenciador por incrementos; cortar nuvem e SMB antes de cortar qualidade da base |
| Tamanho/licença de dependências (FFmpeg, PDFium, UnRAR) | Binário grande, licenças incompatíveis | Usar APIs do SO para vídeo, PDFium sob BSD empacotado, não incluir UnRAR (extração de RAR só via 7z/ferramenta externa se existir) |
| SMB em Rust ainda jovem | Bugs de compatibilidade | Fase 3, atrás de feature flag, fallback para montagem do SO |
| Assinatura de código e reputação SmartScreen | Instalação assustadora no Windows | MSIX na Store (assinado pela Store) desde o primeiro release; SignPath Foundation ou certificado OV/EV para o .exe (Azure Artifact Signing não atende o Brasil) |
| Servidor precisa evoluir junto (WS, push, blobs) | Dependência entre repositórios | Tudo aditivo e negociado; v1 permanece suportado por, no mínimo, 12 meses depois da v2 |
| Atualização automática como vetor de ataque | Execução remota se o canal for comprometido | Verificação de assinatura Ed25519 obrigatória, chave pública embutida, rollback |
| Divergência entre agente Rust (outra frente) e este app | Retrabalho | `kl-agent` é o MESMO crate; combinar interfaces (`Transport`, `Notifier`, `SecretStore`) antes da Fase 1 |

---

## 12. Perguntas em aberto para o dono

1. A licença do repositório (resolvido: MIT para o código próprio, binário desktop distribuído sob GPLv3 por causa do Slint; confirmar que o dono aceita isso).
2. Aceita FCM (Google) no app da Play, com UnifiedPush no F-Droid?
3. Quer o lançamento "agente primeiro" (Fase 1) ou só publicar quando houver gerenciador?
4. Preço e plano: o gerenciador será gratuito e o Kukylink cobrado pela conta, ou tudo junto? Isso afeta o desenho do "funciona sem conta".

---

## Verificação (dez/2026)

Mudanças de decisão: (1) assinatura de código no Windows: Azure Artifact Signing (ex-Trusted Signing) não emite certificado público para pessoa ou empresa no Brasil, então o plano passa a ser MSIX na Store + SignPath Foundation ou certificado OV/EV; (2) Android modo Econômico: cada wake FCM de alta prioridade precisa mostrar notificação visível, senão é rebaixado e perde a isenção de iniciar serviço em primeiro plano; (3) Slint continua escolhido, mas com licença GPLv3 (binário), não mais um bloqueio. Nenhuma troca de framework de UI.

| Afirmação | Veredito | Fonte |
|---|---|---|
| Slint tem GPLv3, royalty-free e comercial; GPLv3 grátis cobre desktop, mobile, web e embarcado | Confirmado | https://slint.dev/pricing , https://github.com/slint-ui/slint/blob/master/LICENSE.md |
| Royalty-free exige atribuição (AboutSlint ou selo), exclui embarcado, destinada a quem não quer copyleft | Corrigido (acrescentadas as condições exatas) | https://slint.dev/legal/royalty-free/ |
| Slint GPLv3 é compatível com app MIT grátis e planos pagos de serviço | Confirmado com ressalva (código próprio fica MIT, binário é GPLv3; Store da Microsoft incerta) | https://github.com/slint-ui/slint/blob/master/LICENSE.md |
| Acessibilidade do Slint no desktop (Narrator, Orca) | Incerto (sem fonte atual; medir na Fase 0 e 3) | https://github.com/slint-ui/slint/issues/32 |
| Slint no Android é cidadão de segunda classe, mas evolui | Confirmado em parte (1.15 melhorou Android e iOS; 1.17 de jun/2026 trouxe suporte a C++ no Android) | https://slint.dev/blog/slint-1.15-released , https://slint.dev/blog/slint-1.17-released |
| Tauri 2 mobile exige plugins Kotlin e Swift para recursos nativos | Confirmado (maturidade em 2026 não verificada, incerta) | https://v2.tauri.app/develop/plugins/develop-mobile/ |
| Dioxus Native/Blitz não está maduro | Confirmado (rotulado experimental na 0.7.x) | https://github.com/DioxusLabs/dioxus/releases |
| UniFFI gera Kotlin e Swift com async | Confirmado (0.32.0 em jun/2026, correções de async em Kotlin e Swift nas 0.31.x) | https://raw.githubusercontent.com/mozilla/uniffi-rs/main/CHANGELOG.md |
| MANAGE_EXTERNAL_STORAGE é permitido para gerenciadores de arquivos com declaração | Confirmado (função central, justificar SAF insuficiente, descrição da loja) | https://support.google.com/googleplay/android-developer/answer/10467955 |
| dataSync tem limite de 6 h por 24 h no Android 15 | Confirmado | https://developer.android.com/develop/background-work/services/fgs/timeout |
| specialUse é adequado ao modo Sempre ligado, sem timeout, com justificativa revisada | Confirmado (timeout documentado só para dataSync, mediaProcessing, shortService; Android 16 não verificado) | https://developer.android.com/develop/background-work/services/fgs/service-types |
| FCM de alta prioridade acorda o app sem notificação | Corrigido (precisa gerar notificação visível, senão é rebaixado) | https://firebase.google.com/docs/cloud-messaging/android/message-priority |
| FCM de alta prioridade isenta de restrição para iniciar serviço em primeiro plano | Confirmado (exceto se rebaixado) | https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start |
| Azure Trusted Signing serve ao Brasil, a baixo custo | Corrigido (renomeado Artifact Signing; só organizações em EUA, Canadá, UE, UK, AU, NZ, JP, KR, SG, CH, NO, IL e indivíduos em EUA e Canadá; preço atual não publicado na página) | https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart , https://azure.microsoft.com/en-us/pricing/details/artifact-signing/ |
| Alternativa gratuita para open source: SignPath Foundation | Incerto (exige licença OSI, build automatizado, MFA; condições vistas só em fontes secundárias) | https://signpath.org/ |
| Microsoft Store aceita EXE/MSI sem MSIX e não reassina; MSIX é assinado pela Store | Confirmado (taxa de conta divergente entre páginas: grátis no novo fluxo, US$ 19 no antigo, empresa cerca de US$ 99; incerto) | https://learn.microsoft.com/en-us/windows/apps/publish/faq/submit-your-app , https://learn.microsoft.com/en-us/windows/apps/publish/get-started |
