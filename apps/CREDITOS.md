# Créditos e licenças dos apps do Kukylink

O código próprio do Kukylink é MIT (Kuky Solutions). Os apps também usam trabalho de outras pessoas, listado
abaixo com a licença de cada parte e o que foi usado. A lista de cada biblioteca Rust, com versão e licença,
está em [TERCEIROS.md](TERCEIROS.md) (gerada por `apps/licencas.py`).

## Código incorporado

| Projeto | Autores | Licença | O que entra |
|---|---|---|---|
| [Open Skydive](https://github.com/Anil-matcha/open-skydive) | Open Skydive contributors; trabalho original [Freefall](https://github.com/walidboulanouar/freefall) contributors | MIT | Os clientes Rust para Windows e Linux (captura de tela, acessibilidade, teclado e mouse, regras de segurança e privacidade) e o protocolo, em `apps/controle/` (`core`, `windows`, `linux`, `protocol`). Desde a 0.5.0 o cliente Windows roda dentro do app Kukylink para Windows (controle de tela). Versão copiada em `apps/controle/UPSTREAM`; texto da licença em `apps/controle/LICENSE-open-skydive`. A ponte `kl-controle` é nossa. |
| EasyDex | Kuky Solutions | MIT | O app inteiro, em `apps/easydex/` (Rust) e `apps/android/.../easydex/` (Kotlin). Inspirado na ideia do [localdex](https://github.com/sam1am/localdex), sem código dele. |
| [scrcpy-server](https://github.com/Genymobile/scrcpy) 5.1 | Genymobile (2018); Romain Vimont (2018 a 2026) | Apache-2.0 | O servidor, sem modificação, dentro do APK e do EasyDex para Windows (portanto também do app Kukylink para Windows). Texto em `apps/easydex/third_party/scrcpy-server/LICENSE`. |
| [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) | Mathieu Triay | SIL OFL 1.1 | A fonte, sem modificação, no APK (EasyDex). Texto em `apps/easydex/third_party/bricolage/OFL.txt`. |
| [Anthropic SDK para Rust](https://github.com/anthropics/anthropic-sdk-rust) 0.3.0 | Anthropic | Apache-2.0 | Biblioteca do Assistente do app para falar com o Claude (Windows e Android). |
| AndroidX, Jetpack Compose, Kotlin | Google, JetBrains | Apache-2.0 | Bibliotecas do app Android. |
| [Slint](https://slint.dev) 1.19 | SixtyFPS GmbH | GPL-3.0 (opção usada) | Interface do app Windows e Linux. O app compilado é distribuído sob a GPLv3; o código-fonte completo está neste repositório público. |

## Ideias, sem código copiado

| Projeto | Licença | O que inspirou |
|---|---|---|
| [freedive](https://github.com/LarryWg/freedive) (LarryWg) | MIT | No Android: mostrar a ação antes de fazer, conferir o resultado depois, botão vermelho para parar, pedir aprovação antes de editar. |
| [droid](https://github.com/Zfinix/droid) (Zfinix) | Apache-2.0 | No Android: serviço de Acessibilidade ligado a ferramentas MCP, para qualquer IA usar o celular. |
| [Shizuku](https://github.com/RikkaApps/Shizuku) (Rikka) | Apache-2.0 | Ligar um processo com a permissão do ADB (`app_process`) e falar com ele por um canal local. Até a 0.4.1 o app usava a biblioteca Shizuku API (MIT); desde a 0.5.0 não usa mais. |
| [Shevery](https://github.com/HmnDev-Tech/shevery) (HmnDev-Tech) | Apache-2.0 | Fazer isso dentro do próprio app, pela Depuração sem fio, sem app separado. O ADB embutido do Kukylink reaproveita o cliente ADB em Rust do EasyDex (nosso). Não usamos o nome nem o código do Shevery. |

Se código desses projetos for incorporado no futuro, ele entra nesta tabela de cima, com a licença e o aviso
(NOTICE) que ela exigir.

## Avisos exigidos por licenças de bibliotecas

- **Independent JPEG Group:** o controle da tela no Linux usa o `jpeg-encoder`. *This software is based in part
  on the work of the Independent JPEG Group.*
- **webpki-roots** (certificados raiz da Mozilla): dados sob a CDLA-Permissive-2.0,
  <https://cdla.dev/permissive-2-0/>.
- **Unicode** (bibliotecas ICU4X e unicode-*): Unicode License v3, <https://www.unicode.org/license.txt>.
- **r-efi:** licença tripla; usamos a opção MIT.

## Ferramentas que não entram nos apps

- **AnTT, do projeto [Rattle](https://github.com/anthropics/rattle)** (prévia de pesquisa da Anthropic):
  verificador das provas em `guardian/`. Não entra em nenhum build.
- **MCP** (Model Context Protocol, da Anthropic): o protocolo pelo qual as IAs se conectam ao Kukylink.

Samsung e Samsung DeX são marcas da Samsung. O EasyDex é independente, sem ligação com a Samsung e sem
aprovação dela. WhatsApp, Claude, ChatGPT, Gemini e os demais nomes citados pertencem aos seus donos.
