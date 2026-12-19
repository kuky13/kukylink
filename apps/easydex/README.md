# EasyDex

A área de trabalho do Samsung DeX na tela do próprio celular, sem monitor, sem cabo e sem computador.

App independente, sem ligação com a Samsung e sem aprovação dela. Samsung e Samsung DeX são marcas da Samsung. Até a versão 0.1, o app se chamava Kukydesk.

> **Em desenvolvimento.** Feito para o Galaxy S23 com Android 17 (One UI 9). Outros modelos podem não funcionar: veja [aparelhos compatíveis](android/app/src/main/res/raw/phones.md).

## Como funciona

O app pareia com o próprio celular pela Depuração sem fio, cria uma segunda tela invisível e mostra essa tela em tela cheia. Seus toques vão para dentro dela. Nada sai do aparelho.

- **Passo a passo na primeira vez.** O app abre cada tela das configurações e percebe quando o passo ficou pronto. O código de pareamento é digitado na notificação.
- **Quatro modos prontos:** Celular, Equilibrado, Monitor e Performance. Também dá para escolher resolução, dpi, quadros e qualidade.
- **Trackpad ou toque direto**, com velocidade e sentido da rolagem à sua escolha.
- **Seus próprios modos**, salvos com nome.
- **Botão nas configurações rápidas** para abrir com um toque.
- **Reconecta sozinho** se a conexão cair.
- **Cuida da temperatura:** avisa quando esquenta e para antes de passar do limite.
- **Devolve tudo como estava** ao parar, mesmo que o app tenha sido fechado à força.

## Como usar

1. Instale o APK da página de Releases e abra o app.
2. Siga os passos: notificações, Opções do desenvolvedor, Wi-Fi, Depuração sem fio e pareamento.
3. Escolha um modo e toque em **Abrir área de trabalho**.

Na área de trabalho:

| Gesto | O que faz |
|---|---|
| Toque | Clica |
| Segurar | Segura o item |
| Toque com dois dedos | Clique com o botão direito |
| Arrastar com dois dedos | Rola a página |
| Alça na beirada da tela | Abre o menu para sair ou parar |

Use apenas em um Wi-Fi de confiança. Veja [SECURITY.md](SECURITY.md), a [Política de Privacidade](android/app/src/main/res/raw/privacy.md) e os [Termos de Uso](android/app/src/main/res/raw/terms.md). Os mesmos textos estão no app, e são rascunhos até a primeira publicação.

## EasyDex para Windows (em teste)

Um programa à parte mostra o DeX do celular no PC, em janela ou tela cheia, com mouse e teclado. Pareia por QR code ou pelos seis números da Depuração sem fio, e os dois precisam estar no mesmo Wi-Fi. `F11` liga a tela cheia e `F2` pareia outro celular.

Ainda não tem som, copiar e colar nem envio de arquivos. Abriu a área de trabalho de um S23 uma vez, por 12 segundos, até a conexão cair. Para compilar no Windows, rode `scripts/build-pc.sh` no Git Bash. Próximos passos: [docs/PLANO-0.3.md](docs/PLANO-0.3.md).

## Compilar e contribuir

[docs/BUILD.md](docs/BUILD.md) e [CONTRIBUTING.md](CONTRIBUTING.md).

---

## English

Samsung DeX on the phone's own screen: no monitor, no cable, no computer.

An independent app, not affiliated with or endorsed by Samsung. Samsung and Samsung DeX are trademarks of Samsung. Called Kukydesk until 0.1.

> **In development.** Made for the Galaxy S23 on Android 17 (One UI 9). Other models may not work.

EasyDex pairs with the phone's own wireless debugging, starts an unmodified scrcpy server on a new virtual display, and shows that display full screen, turning touches into input. Everything stays on the phone.

The interface is in Brazilian Portuguese. To translate it, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and licence

Inspired by the idea behind sam1am/localdex. This is an independent implementation written in Kotlin and Rust. It contains no localdex code and is not affiliated with or endorsed by its author or by Samsung.

[MIT](LICENSE). Third-party components: [NOTICE.md](NOTICE.md) and [CREDITS.md](CREDITS.md).
