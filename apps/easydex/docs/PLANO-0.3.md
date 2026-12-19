# EasyDex 0.3.1.0: celular e PC, nos dois sentidos

Plano. Do item 1 da ordem, já existe a janela no PC com mouse, teclado e pareamento, ainda em teste. O resto não existe.

## O que a versão entrega

1. **DeX do celular no PC.** Um app para Windows acha o celular no Wi-Fi, conecta e mostra o DeX em janela ou tela cheia, com mouse, teclado e som.
2. **PC no celular.** O EasyDex mostra a tela do PC e controla com toque, trackpad e teclado.

## 1. DeX no PC

| Parte | Como |
|---|---|
| Conexão | A mesma base em Rust do app, `rust/adb` e `rust/core`, que já roda no PC |
| Primeira vez | Parear uma vez, com o código da Depuração sem fio |
| Depois | Procura o celular na rede e conecta sozinho |
| Imagem | Decodificador do próprio Windows (Media Foundation), com placa de vídeo |
| Som, copiar e colar | Já previstos pelo servidor do scrcpy |
| Arquivos | Arrastar para a janela envia para o celular |
| Janela | Mudar o tamanho da janela muda o tamanho da área de trabalho |

Limite do Android: a Depuração sem fio desliga ao reiniciar o celular e pode desligar ao trocar de rede. Nesses casos o EasyDex do celular precisa ligá-la de novo, por exemplo por um botão "Permitir PC" ou ao entrar num Wi-Fi escolhido por você.

## 2. PC no celular

| Parte | Como |
|---|---|
| Captura | Recurso de captura do próprio Windows |
| Vídeo | Codificador da placa de vídeo, pelo Media Foundation |
| Controle | Toques viram mouse e teclado no PC |
| Conexão | Canal cifrado próprio, só na rede local |

Segurança, porque isto dá controle total do PC:

- Desligado até você ligar no PC.
- Pareamento por código, e cada celular tem sua chave, que dá para remover.
- Aviso sempre visível enquanto alguém está conectado, com um botão para cortar.
- Sem acesso pela internet nesta versão.

Limite do Windows: a tela de bloqueio e as janelas que pedem administrador não aparecem para um app comum. Para isso seria preciso um serviço com permissão de administrador, que fica para depois.

## Ordem

1. Janela no PC com o DeX, mouse e teclado. **Só continua se a imagem e o atraso ficarem bons no S23.**
2. Conexão automática, som, copiar e colar, arquivos, ícone perto do relógio e instalador.
3. PC no celular, só imagem.
4. PC no celular, com controle e pareamento.
5. Ajuda, privacidade e termos revistos: o app deixa de falar só com o próprio celular.

## Regras que continuam

- Nada de código GPL ou LGPL. Isso exclui copiar do RustDesk e usar o FFmpeg comum.
- Nada de `localdex`.
- Sem marca, logotipo ou arte da Samsung.

## Ainda sem resposta

- Sem certificado pago, o Windows mostra um aviso ao instalar.
- O atraso real pelo Wi-Fi, que só dá para saber medindo.
- O DeX no PC e o DeX no celular ao mesmo tempo: começar permitindo só um.
