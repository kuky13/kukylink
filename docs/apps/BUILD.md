# Apps nativos Kukylink: como compilar, instalar e o que falta

Primeira versão funcional (0.1.0, 19/12/2026, branch `apps-nativos`). Distribuição só pelo site, sem lojas
(ver a seção 0 de `windows-android-linux.md`).

## Estrutura

```
agent-rs/          agente Rust (o mesmo do terminal). Ganhou só Paths::at(dir) e daemon::apply_settings público.
apps/
  Cargo.toml       workspace: core, desktop, installer, ffi
  core/            kl-core: tudo que os apps fazem (sem interface)
    src/fsops.rs   listar, ordenar, renomear, nova pasta, copiar/mover com progresso, lixeira com origem, restaurar, abrir
    src/search.rs  índice de nomes em memória (varredura em segundo plano), busca a cada tecla, sem acento e sem caixa
    src/ops.rs     fila de operações (copiar, mover, lixeira) numa thread, com progresso e cancelamento
    src/agent.rs   agente Kukylink embutido: pareamento por código, long-poll, aprovação de comandos na tela,
                   "Pausar 1 hora", permissões sincronizadas com o site, histórico "O que a IA fez" com Desfazer
    src/lib.rs     App (junta tudo) e App::call(metodo, json), a entrada usada pelo Android
    tests/core.rs  testes do núcleo
    tests/e2e.mjs  teste ponta a ponta contra um servidor descartável (porta 18871)
  desktop/         app Windows e Linux (Rust + Slint, renderizador por software)
  installer/       instalador por usuário do Windows (Rust, sem NSIS)
  ffi/             biblioteca JNI do Android (libkukylink_core.so)
  android/         app Android (Kotlin + Jetpack Compose)
  build.sh         gera todos os artefatos em dist/apps/
```

Decisão de ponte no Android: JNI direto com duas funções (`init` e `call(metodo, json)`) em vez de UniFFI. Motivo: zero
código gerado, sem JNA no APK (o UniFFI para Kotlin depende de JNA, cerca de 1 MB a mais por ABI) e a mesma superfície JSON
que já é testada no núcleo (`App::call`). Se a API crescer muito, dá para gerar tipos com UniFFI depois sem mexer no núcleo.

## Toolchains (tudo no espaço do usuário)

| Ferramenta | Onde | Para quê |
|---|---|---|
| Rust 1.100 + alvos `x86_64-pc-windows-gnu`, `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android` | `~/.cargo` | tudo |
| zig 0.13.0 | `~/.local/opt/zig-linux-x86_64-0.13.0` | linker do build cruzado para Windows (`cargo zigbuild`) |
| cargo-zigbuild, cargo-ndk | `~/.cargo/bin` | build cruzado |
| JDK 17 (Temurin 17.0.21) | `~/.local/opt/jdk-17.0.21.1+2` | Gradle e assinatura |
| Gradle 8.11.1 | `~/.local/opt/gradle-8.11.1` | APK |
| Android SDK: platform 35, build-tools 35.0.0, platform-tools, NDK 27.2.12479018 | `~/android-sdk` | APK |
| pkg-config mínimo (só fontconfig) | `~/.local/opt/fakepc` | build Linux sem o pacote -dev do fontconfig |

Espaço usado: `~/android-sdk` 2,6 GB, `~/.cache/kl-gradle` 985 MB, `~/.cache/kl-apps-target` 3,4 GB, JDK + Gradle + zig cerca de 0,6 GB.

## Como gerar tudo de novo

```bash
cd <worktree>
KL_KEYSTORE=/home/kuky/kukylink-release-keys/android.jks \
KL_KEYSTORE_PASS_FILE=/home/kuky/kukylink-release-keys/android.pass \
bash apps/build.sh                 # ou só: linux | windows | android | tests
```

O script roda cada build com `systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=1G nice -n 19`, `CARGO_BUILD_JOBS=2`,
LTO desligado e Gradle com `-Xmx1536m` e 2 workers (o servidor de build também roda produção). Comandos equivalentes:

```bash
export PATH=$HOME/.cargo/bin:$HOME/.local/opt/zig-linux-x86_64-0.13.0:$PATH CARGO_TARGET_DIR=$HOME/.cache/kl-apps-target
cd apps
cargo build --release -p kl-desktop                                                   # Linux
cargo zigbuild --release --target x86_64-pc-windows-gnu -p kl-desktop                 # Windows (app)
KL_PAYLOAD=$CARGO_TARGET_DIR/x86_64-pc-windows-gnu/release/kukylink-app.exe \
  cargo zigbuild --release --target x86_64-pc-windows-gnu -p kl-installer             # Windows (instalador com o app dentro)
ANDROID_NDK_HOME=$HOME/android-sdk/ndk/27.2.12479018 \
  cargo ndk -t arm64-v8a -t armeabi-v7a -t x86_64 -P 26 -o android/app/src/main/jniLibs build --release -p kl-ffi
(cd android && gradle --no-daemon :app:assembleRelease)                               # APK assinado
```

Tempos medidos neste servidor (2 vCPU, nice 19, outra compilação rodando junto): primeiro build do app desktop Linux cerca
de 20 min (Slint e dependências), Windows 8 min, núcleo Android nas 3 ABIs cerca de 4 min, Gradle 4 min 21 s. Builds seguintes
levam segundos a 1 minuto.

## Artefatos (dist/apps/, fora do git)

| Arquivo | Tamanho | SHA-256 |
|---|---|---|
| `kukylink-setup-0.1.0.exe` (instalador Windows x64, por usuário) | 23 313 920 bytes (22,2 MB) | `7afde9eac3baad6d7c1569ce1f143b8a50e9188c8310bf0ea706cc00c48279ca` |
| `kukylink-windows-portatil-0.1.0.zip` (Windows x64 sem instalar) | 10 373 252 bytes (9,9 MB) | `067406011cc745119daac7886568f4acb833ea834052e5d09952f7178b1ce912` |
| `kukylink-android-0.1.0.apk` (arm64-v8a, armeabi-v7a, x86_64; Android 8+) | 10 792 813 bytes (10,3 MB) | `f570a882a94243d9f94f93e4cd3c957896b32faf997ec42cff670515d48bf053` |
| `kukylink-linux-x86_64-0.1.0` (binário Linux) | 21 001 680 bytes (20,0 MB) | `210f0bfbe68ade4d45a50876a2f99c3e4f5de36e417f3409ca2373501e785cdf` |

A lista também fica em `dist/apps/SHA256SUMS.txt`. Capturas das telas (renderizadas sem monitor pelo próprio app):
`dist/apps/capturas/{arquivos,busca,ia,lixeira}.png`.

Biblioteca nativa dentro do APK: `libkukylink_core.so` 3,6 MB (arm64-v8a), 2,2 MB (armeabi-v7a), 4,0 MB (x86_64).
O executável Windows (`kukylink.exe`, 22 408 192 bytes, 21,4 MB) só depende de DLLs do próprio Windows 10/11 (UCRT, user32, dwrite...).
Memória do app desktop no Linux ao desenhar a tela inicial: pico de 27 MB (medido com `/usr/bin/time`).

## Chave de assinatura do Android

- Arquivo: `/home/kuky/kukylink-release-keys/android.jks` (PKCS12, RSA 4096, alias `kukylink`, válida até 2126), modo 600.
- Senha: `/home/kuky/kukylink-release-keys/android.pass`, modo 600, mesma senha para o arquivo e para a chave. Nunca vai para o git.
- Impressão digital SHA-256 do certificado (pública, é a que se registra no Android Developer Console):
  `0B:43:05:92:69:FF:1F:97:AB:2A:4D:BA:AE:EE:D5:5B:56:32:31:BE:61:FC:9F:D5:7F:46:C5:03:ED:B4:C8:9A`
- O APK sai assinado nos esquemas v2 e v3 (`apksigner verify` confirmou). FAÇA BACKUP desta chave fora do servidor: sem ela
  não dá para publicar atualizações do mesmo app; o Android recusa instalar por cima com outra chave.

## Como instalar

Windows (10 e 11, x64):
1. Baixe `kukylink-setup-0.1.0.exe` e abra.
2. Como ainda não é assinado, o Windows mostra "O Windows protegeu o computador" (SmartScreen). Clique em "Mais informações"
   e depois em "Executar assim mesmo". O aviso some quando o arquivo for assinado (SignPath Foundation ou certificado OV,
   ver `windows-android-linux.md`) ou ganhar reputação.
3. Confirme "Instalar". Não pede administrador: copia para `%LOCALAPPDATA%\Kukylink`, cria o atalho no menu Iniciar,
   liga ao iniciar o Windows e aparece em Configurações > Apps para desinstalar (`uninstall.exe /desinstalar`).
   As configurações do app ficam em `%APPDATA%\Kukylink\app`; seus arquivos e a lixeira da IA nunca são apagados.
4. Sem instalar: extraia `kukylink-windows-portatil-0.1.0.zip` e abra `Kukylink\kukylink.exe`.

Android (8 ou mais novo):
1. Baixe `kukylink-android-0.1.0.apk` no celular e abra. Na primeira vez o Android pede para permitir instalar apps do
   navegador ("Instalar apps desconhecidos"); permita e volte.
2. No app, toque em "Abrir configuração" e ligue "Acesso a todos os arquivos" para o Kukylink. Quem preferir pode escolher só
   uma pasta (modo limitado: navegar e abrir, sem busca e sem IA).
3. Aba IA: "Gerar código", confirme no site. Para a IA alcançar o celular com a tela desligada, ligue "Sempre ligado"
   (notificação fixa). Pedidos de comando chegam como notificação com Aprovar e Recusar. No celular, "Rodar comandos" começa
   desligado.

Linux (x86_64): `chmod +x kukylink-linux-x86_64-0.1.0 && ./kukylink-linux-x86_64-0.1.0` (precisa de X11 ou Wayland e da
`libfontconfig.so.1`, presente em qualquer desktop). AppImage e .deb ainda não foram gerados.

## Testes (o que foi rodado)

- `cargo test -p kl-core`: 7 testes (listagem e ordenação, busca sem acento e com várias palavras, copiar/mover/lixeira pela
  fila com progresso e restaurar no lugar original, confinamento de caminho e bloqueio de `.env`/chaves vindo da política do
  `agent-rs`, desfazer de escrita/edição/mover/apagar, aprovação local de comando e pausa, API JSON).
- `cargo test --release` em `agent-rs`: 13 testes passando depois das mudanças.
- Ponta a ponta: `node apps/core/tests/e2e.mjs --port 18871 --bin $CARGO_TARGET_DIR/debug/examples/e2e_agent` (antes:
  `cargo build -p kl-core --example e2e_agent`). Sobe um servidor descartável (banco temporário), pareia o agente do app com
  código, e pela conta (MCP) chama `list_directory`, `read_file`, `write_file` e `run_command`; confere arquivo de segredo
  recusado, comando aprovado e recusado na tela do app, permissão mudada no app chegando ao site e mudada no site chegando ao
  app. Resultado: 13 verificações OK.
- Ponte JNI no host: uma classe Java com o mesmo nome e assinaturas da `object Core` do Kotlin carregou a biblioteca e chamou
  `init`, `set_workspace`, `list`, `status`, `tool read_file` e um método inexistente (erro tratado).
- Desktop Linux: o binário abre e desenha as quatro telas sem monitor (`--captura arquivo.png --tela arquivos|busca|ia|lixeira`).

## Limites conhecidos e pendências

- Nada foi testado em um Windows ou celular de verdade (o servidor não tem Wine, emulador nem KVM). O .exe é um PE32+ GUI
  válido e o APK passa no `apksigner verify`, mas o primeiro teste manual em aparelho é obrigatório antes de publicar.
- Sem assinatura de código no Windows (SmartScreen avisa). Sem ARM64 no Windows ainda.
- Atualização automática dos apps ainda não está ligada (o agente do terminal já tem o manifesto Ed25519; falta o app baixar o
  novo .exe/.apk e chamar o instalador ou o `PackageInstaller`).
- O token fica em `config.json` (modo 600 no Linux, pasta do app no Android) como no agente do terminal; falta mover para
  Credential Manager, Secret Service e Android Keystore.
- Desktop: sem ícone na bandeja e sem instância única (abrir duas janelas roda dois agentes com o mesmo token). A inicialização
  com o Windows abre a janela.
- Busca: índice só de nomes, refeito ao abrir o app; sem monitorar mudanças (o botão de atualizar ainda não existe na tela) e
  sem busca no conteúdo. No Windows indexa a pasta do usuário e os outros discos.
- Android: a busca e a IA precisam do "Acesso a todos os arquivos"; o modo de uma pasta só (SAF) navega e abre, mas não busca
  nem expõe a pasta à IA. Modo "Econômico" com push (FCM/UnifiedPush) não existe ainda: sem "Sempre ligado", a IA só alcança o
  celular com o app aberto.
- Linux: falta AppImage e .deb; o binário depende da `libfontconfig.so.1` do sistema.
- Fila de operações: sem pausar/retomar e sem perguntar em conflito de nome (cria "nome (2)").
- Aprovação local: comandos esperam até 100 s pela resposta na tela; o servidor desiste antes se o tempo da ferramenta for menor.

## Canal de atualização dos aplicativos 0.3.0

O núcleo em Rust e o Gradle devem indicar a mesma versão. Incremente também o versionCode para cada lançamento Android. O arquivo apps/assets/update.pub contém somente os 32 bytes da chave pública de verificação. O app verifica a assinatura Ed25519 do campo payload de channel.json antes de avaliar a versão do produto kukylink-gui. A URL é fixa e o nome do arquivo deriva da versão numérica. O cliente limita o download a 100 MiB e confere comprimento e SHA-256. Não publique dois binários diferentes com a mesma versão.

Para o Windows, disponibilize x86_64-w64-mingw32-windres e cpp no PATH para incorporar apps/assets/kukylink.ico. A imagem de origem é public/static/icon.svg. Os sete tamanhos do ICO são 16, 24, 32, 48, 64, 128 e 256 px. O Android usa o mesmo desenho em forma de vetor adaptativo.

- Compile com as credenciais locais de assinatura do APK e o comando `bash apps/build.sh tests windows android`. A primeira configuração do Android precisa baixar os artefatos públicos dev.rikka.shizuku 13.1.5.
- Valide a assinatura do APK e compare o certificado à versão anterior. Confira se o executável do ZIP é idêntico ao incluído no instalador.
- `node apps/channel.mjs` prepara dist/app-channel sem publicar. A chave privada de assinatura fica fora do Git. A assinatura não substitui Authenticode.
- No servidor de distribuição, `bash deploy/publicar-apps.sh` publica o APK, o instalador, o ZIP e por último o índice assinado. As duas árvores do servidor usam links para o mesmo diretório público dedicado, sem chaves e sem arquivos de configuração.
- Teste com `cd apps && cargo run -p kl-core --example check_channel --release`. O exemplo simula uma instalação antiga e verifica o instalador sem executá-lo. Para uma nova chave pública, planeje primeiro a migração dos clientes anteriores.
