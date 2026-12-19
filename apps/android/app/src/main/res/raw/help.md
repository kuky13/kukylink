# Como funciona
O EasyDex abre a área de trabalho do Samsung DeX na tela do próprio celular, sem monitor, cabo ou computador.
## O que acontece quando você abre
- O app liga a Depuração sem fio, se ela estiver desligada.
- Ele se conecta ao próprio celular, por um caminho interno.
- Ele pede ao Android uma segunda tela, que existe só na memória.
- O sistema da Samsung abre o DeX nessa segunda tela.
- O app mostra essa tela em tela cheia e leva seus toques para dentro dela.
Nada disso sai do aparelho. O som continua saindo pelo celular, como sempre.
## Por que precisa da Depuração sem fio
Um app comum não tem permissão para criar esse tipo de tela nem para tocar nos apps que estão nela. A Depuração sem fio é um recurso do Android, feito para desenvolvedores, que dá essa permissão.
## Por que precisa de Wi-Fi
O Android só mantém a Depuração sem fio ligada com o Wi-Fi conectado. A internet não é usada.
## Para que serve o código
O código de 6 números prova para o Android que foi você quem autorizou o app. Ele vale uma vez só e muda a cada tentativa. Depois disso, o celular reconhece o EasyDex por uma chave guardada no aparelho, e o código não é mais pedido.
Nunca passe esse código para outra pessoa.
## O que muda no celular e o que volta
- A Depuração sem fio volta a ficar desligada quando você para, se foi o app que ligou.
- Se o app for fechado à força ou o celular reiniciar no meio, ele desfaz isso na próxima vez que iniciar.
- As Opções do desenvolvedor, que você ligou na preparação, continuam ligadas. Você pode desligar depois, mas vai precisar delas para usar o app.
- Ao parar, o app também remove o desktop vazio que o One UI deixa para trás e fecha a tela de recentes, se ela ficou presa.
- Os apps que estavam abertos na área de trabalho podem fechar quando ela para. Salve seu trabalho antes.
## Gestos com toque direto
- Tocar: clica no lugar do dedo.
- Segurar: segura o item, como no celular.
- Arrastar com um dedo: move janelas, seleciona e desliza.
- Arrastar com dois dedos: rola a página.
- Tocar com dois dedos: clique com o botão direito.
- Abrir ou fechar dois dedos: zoom, nos apps que aceitam.
## Gestos com trackpad
- Arrastar com um dedo: move a seta.
- Tocar: clica onde a seta está.
- Segurar parado e depois arrastar: leva o item ou a janela.
- Dois dedos: rola a página. Um toque com os dois faz o clique com o botão direito.
Mouse e teclado ligados ao celular também funcionam.
## Como sair e como parar
- Toque na alça na beirada da tela para abrir o menu.
- Sair e deixar aberto: volta para o celular, e a área de trabalho continua ligada.
- Parar: fecha tudo. Também dá para parar pela notificação.
- O botão voltar do celular funciona como voltar dentro da área de trabalho.
## Problemas comuns
- Não achei a Depuração sem fio: abra as Opções do desenvolvedor e ligue. Se aparecer um aviso perguntando se pode usar nesta rede, permita só se a rede for de confiança.
- O código não dá certo: feche a janela do código, abra de novo e digite o novo.
- O celular não reconhece mais o app: pareie de novo. Acontece depois de restaurar o celular ou de remover o easydex da lista de aparelhos pareados.
- A tela de apps recentes não fecha: toque no Início da barra de baixo. O voltar não fecha essa tela. Se ela continuar, toque na alça e em Fechar recentes.
- Apareceu uma pergunta sobre qual tela inicial usar: escolha a opção da Samsung.
- Está travando ou esquentando: use o modo Performance.
- A tela ficou preta: toque na alça, saia e volte. Se continuar, pare e abra de novo.
- Ainda não resolveu: em Mais opções, abra Diagnóstico e compartilhe o texto com quem for ajudar.
## Como desfazer tudo
- Pare a área de trabalho.
- Em Mais opções, toque em Esquecer pareamento.
- Nas Opções do desenvolvedor, abra Depuração sem fio e remova easydex da lista.
- Desligue as Opções do desenvolvedor, se não usa para outra coisa.
- Desinstale o EasyDex. As configurações do app são apagadas junto.
