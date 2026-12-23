# Novidades do Kukylink

Cada versão tem um título, as novidades em linguagem simples e uma linha "Para quem usa".
Versões marcadas como **importante** (ou que mudam o primeiro ou o segundo número) ganham um card da Drippy no Discord.
Correções pequenas entram juntas no próximo card, em "Também corrigimos".

## 3.25.2 · 23/12/2026
### Chacoalhe para relatar (apps 0.6.4)
- No Android, chacoalhe o celular quando algo der errado: abre um relato com a tela daquele momento
- Dá para circular, riscar, pôr seta e texto na foto, juntar fotos da galeria ou da câmera, escolher a categoria e contar o que aconteceu
- O relato fica salvo no celular e vai para a equipe quando você toca em Enviar; também dá para compartilhar como .zip
- O app agora guarda um registro dos próprios erros, inclusive quando fecha sozinho, e avisa na próxima vez que abrir
- Corrigido: o app podia fechar ao tocar em Iniciar no acesso ADB ou durante o pareamento; agora o erro aparece em uma frase e fica registrado
Para quem usa: atualize o app Android para a 0.6.4. O chacoalhar pode ser desligado em Ajustes, Problemas e sugestões.

## 3.25.1 · 20/12/2026
### Assistente do app (apps 0.6.0)
- Os apps de Windows e Android ganharam o **Assistente do app**: você escreve ou fala o que quer e uma IA com a sua própria chave usa a tela para fazer
- Funciona com Claude, OpenAI, Gemini, OpenRouter e, no Windows, modelos locais no Ollama
- Os prints vão direto do aparelho para o provedor escolhido, sem passar pelo Kukylink; a chave fica cifrada no aparelho
- Mesmas proteções do controle de tela: aviso sempre visível, parar na hora, nada de campos de senha, e a IA pede confirmação antes de enviar, pagar ou apagar
Para quem usa: atualize os apps para a 0.6.0; o assistente fica em Ajustes, junto do Controle de tela.

Na 0.6.3 dos apps: o botão de confirmar o pareamento no Windows abria a pasta Documentos em vez do site (corrigido); os erros agora aparecem em frases curtas em português, sem códigos do sistema; um computador removido no site consegue parear de novo sem travar; visual novo nos dois apps, com textos mais diretos; e acessibilidade: Tab e Enter em todos os botões no Windows, nomes e estados lidos pelo leitor de tela nos dois apps, áreas de toque de 48 dp no Android.

Também na 0.6.1 do Android: o pareamento do acesso ADB virou um passo a passo ao vivo (mostra o que falta, abre a tela certa e só pede o código quando a janela do código está aberta; código errado pede de novo na hora), inicia sozinho depois de reiniciar o celular (na 0.6.2, corrigido o erro "Falha no pareamento" que fechava a janela do código), e explica como resolver o aviso "Acesso negado ao app" da Acessibilidade, com um botão que liga tudo num toque quando o acesso ADB está ativo.

## 3.25.0 · 20/12/2026 · **importante**
### Controle de tela pronto nos apps, e ADB sem Shizuku
- O app do Windows e o do Android (versão 0.5.0) agora fazem o controle de tela: a IA vê a tela e, se você deixar, clica e digita
- No Windows, uma faixa vermelha fica sempre por cima; aperte Esc duas vezes ou Parar para tudo na hora
- No Android, um aviso vermelho fica na tela o tempo todo; tocar nele para tudo na hora
- Parar no próprio aparelho encerra a sessão no painel também
- No painel, o botão **Ver e controlar a tela** deixa você mesmo usar o PC ou o celular pelo navegador, com ditado por voz para digitar
- O app do Android ganhou um ADB embutido pela Depuração sem fio: o terminal ADB e os arquivos protegidos não precisam mais do Shizuku
- O app do Windows ficou mais confortável: janela menor, telas que rolam, painel da IA recolhível e atalhos de teclado
Para quem usa: atualize os apps para a 0.5.0 e ligue o controle de tela em Ajustes, se quiser usar. Ele continua desligado até você ligar.

## 3.24.0 · 19/12/2026 · **importante**
### Primeira parte do controle de tela pela IA
- Novo pedido de **controle de tela**: a IA pode pedir para só ver a tela de um aparelho ou para ver, clicar e digitar
- Vem desligado; cada sessão precisa da sua aprovação no painel e dura no máximo 30 minutos
- O painel mostra quando a IA está vendo ou controlando a tela, com o botão **Encerrar controle de tela**
- Pausar o aparelho encerra a sessão na hora
- Os prints passam pelo servidor só para chegar à IA e não são gravados; a Política de privacidade explica tudo
- Regras conferidas com provas formais e com 1764 cenários rodados no código real
Para quem usa: nada muda por enquanto; o controle de tela só funciona quando os apps de Windows e Android ganharem essa parte, nas próximas versões.

## 3.23.0 · 19/12/2026 · **importante**
### App nativo, mais leve e sem Node.js
- Novo app nativo do Kukylink para Linux, macOS e Windows: instala com uma linha, sem precisar do Node.js
- Usa cerca de 4 MB de memória parado (antes, uns 67 MB), liga em menos de 0,1 s e lê arquivos grandes até 16 vezes mais rápido
- Atualizações do app nativo só são aceitas com assinatura digital da Kukylink
- Mover arquivos entre discos só apaga o original depois que a cópia está conferida
- O site responde mais rápido e aguenta mais de duas vezes mais pedidos ao mesmo tempo
- O painel para de consultar o servidor enquanto a aba está escondida
Para quem usa: o app antigo (npx) continua funcionando e se atualiza normalmente; trocar para o nativo é opcional.

## 3.22.0 · 14/12/2026 · **importante**
### Site mais vivo e mais claro
- Ao aprovar ou recusar um comando no painel, o aviso vira um check e diz o que aconteceu; se o envio falhar, você fica sabendo
- Janelas de confirmação abrem a partir do botão que você tocou e fecham suavemente
- Trocar de sistema na página de instalação mostra a seleção andando até o novo; no Guia, o índice marca onde você está
- Pagamento confirmado termina com um check, e o botão de copiar o Pix ficou grande
- Nos planos, só o mais popular chama atenção, e a lista longa do Free abre em **Ver tudo**
- Botões de salvar confirmam com "Salvo"
Para quem usa: nada muda no app nem no funcionamento; quem prefere menos movimento no aparelho continua sem animações.

## 3.21.0 · 14/12/2026 · **importante**
### Pausar computadores e painel em órbita
- Novo botão **Pausar**: o computador continua conectado à conta, mas nenhuma IA consegue usar até você religar. Religar leva um clique
- **Pausar todos** de uma vez, para quando bater a dúvida, e **Religar todos** para voltar
- **Configurar todos**: Padrão, Só leitura ou Tudo liberado em todos os computadores de uma vez
- O painel virou uma órbita: seus computadores giram em volta da logo, presos por correntes. Arraste um para a linha de baixo para pausar e para o centro para religar
- Cada aparelho tem o ícone do que ele é (notebook, PC de mesa, celular, servidor ou nuvem), e dá para trocar em Gerenciar
- Toques e animações mais suaves no site todo, e o fim do pareamento já leva você para ver o computador chegando
Para quem usa: nada muda no app; no painel, o botão Pausar é o jeito rápido de cortar o acesso das IAs sem precisar parear de novo.

## 3.20.4 · 13/12/2026
### Melhor no iPhone e no Mac
- No iPhone, digitar no chat da Drippy ou nos formulários não dá mais zoom na página, e o chat acompanha o teclado
- No iPhone ou iPad, a página Baixar explica que a instalação é no computador, em vez de sugerir o Mac
- No Mac, se o macOS bloquear uma pasta, o app explica como liberar o acesso
Para quem usa: nada muda; quem usa Apple vai notar menos tropeços.

## 3.20.3 · 13/12/2026
### Site mais claro
- Criar conta sem palavra repetida nos botões, e o plano escolhido continua marcado depois do cadastro
- Passos de instalação na mesma ordem na página inicial, em Baixar e no Guia, com o tempo real que leva
- Planos: preço por mês em cada período, limites do Free completos e o que é uma chamada de ferramenta
- Home: lista das IAs e dos sistemas que funcionam, e o que a IA acessa por padrão
Para quem usa: tudo mais fácil de entender antes de criar a conta.

## 3.20.2 · 13/12/2026
### Mais segurança nas áreas de administração
- As áreas de administração agora exigem verificação em 2 etapas
- Exportações em excesso geram um alerta, e os registros internos não guardam mais e-mails
Para quem usa: nada muda para você.

## 3.20.1 · 13/12/2026
### Pagamentos pelo Mercado Pago
- A cobrança agora usa o Mercado Pago: assinatura no cartão, que renova sozinha, e Pix com lembrete da Drippy antes de vencer
- Quem prefere Pix paga cada período por Pix e a Drippy avisa antes de vencer
Para quem usa: nada muda se você paga por Pix; a assinatura no cartão está disponível no Mensal, Semestral e Anual.

## 3.20.0 · importante · 13/12/2026
### Oficina, seu plano à vista e pagamento automático
- Oficina: dicas de edição de vídeo, atalhos e arquivos para baixar, só para quem é Pro ou Infinito, no site e num canal exclusivo do Discord
- Seu plano aparece no topo do site, com a data de vencimento e o histórico de pagamentos no painel
- Pagamento pelo Pix com confirmação automática e renovação automática
- A Drippy agora manda os avisos de plano e pagamento com a cara dela, por e-mail, WhatsApp e Discord
- Site mais confortável no celular: botões maiores, menu numa linha só e textos sem quebras estranhas
- O plano Semanal passa a custar R$ 9,90
Para quem usa: veja seu plano no topo do site e, se for Pro, abra a Oficina.

## 3.19.0 · importante · 13/12/2026
### Pergunte à Drippy, no site e no Discord
- Chat novo no site: toque na Drippy no canto da tela e tire suas dúvidas na hora
- Novo canal #tire-dúvidas-com-ia no Discord: abra uma conversa privada, só sua, com a IA
- Planos: a explicação do "?" do Pro abre inteira no celular
- Os dias grátis de cada plano agora vêm com a conta explicada
- Perguntas rápidas mais limpas: toque na pergunta para ver a resposta
Para quem usa: tem dúvida? Toque na Drippy no canto do site.

## 3.18.1 · 13/12/2026
### Cafezinho de volta, com a Drippy pedindo
- Página do cafezinho nova: escolha R$ 1, 5, 10, 25, 50 ou digite qualquer valor, até centavos
- O Pix já sai com o valor escolhido
- Uma xícara animada e a Drippy pedindo pro pão de amanhã e pro upgrade da memória RAM dela
Para quem usa: mcp.kuky.solutions/cafe, se quiser ajudar.

## 3.18.0 · importante · 13/12/2026
### Discord oficial e planos mais claros
- O Discord virou o canal oficial de atendimento: bugs em #bugs, dúvidas com a Drippy em #suporte e papo com a comunidade
- Links novos e fáceis: mcp.kuky.solutions/discord e mcp.kuky.solutions/bugs
- A Drippy agora entra nas calls de voz com /join e conversa com todo mundo
- Planos: cada plano pago mostra quantos dias de graça você ganha comparado ao Semanal
- O Pro ganhou um "?" que explica exatamente o que fica ilimitado em relação ao Free
- O Infinito ficou em destaque, com cargo exclusivo e suporte com prioridade máxima
Para quem usa: achou um bug? Entre no Discord e conte para a gente em #bugs.

## 3.17.0 · importante · 13/12/2026
### A Drippy de visual novo
- A Drippy ganhou 10 expressões novas, do aceno à gargalhada, e cenários espaciais
- A foto e o banner dela no Discord mudam sozinhos de tempos em tempos
- O canal #atualizações agora mostra no nome a versão atual do Kukylink
- A Drippy faz as mudanças no servidor com mais calma, para o Discord não confundir com spam
Para quem usa: nada muda no app. É só passar no Discord e dar um oi para ela.

## 3.16.0 · importante · 13/12/2026
### A Drippy chegou no Discord
- O Kukylink agora tem um servidor oficial no Discord, com a Drippy de plantão
- Converse com a Drippy em #fale-com-a-drippy: ela tira dúvidas sobre o Kukylink na hora
- Suporte novo: tire dúvidas com a Drippy em particular ou abra um ticket com a equipe
- Cards como este a cada atualização importante, com o que mudou
- Quem tem Pro ou Infinito e liga o Discord na conta ganha o cargo no servidor
Para quem usa: entre pelo link em mcp.kuky.solutions/comunidade e toque em "Li e aceito as regras".

## 3.15.0 · importante · 13/12/2026
### Planos: Free, Pro e Infinito
- Plano Free com 5.000 chamadas de ferramentas por mês e aviso no chat ao chegar em 80%
- Pro sem limite de chamadas para uso normal: semanal, mensal (56% OFF), semestral (66% OFF) e anual (70% OFF)
- Infinito: pagamento único, só 5 licenças para sempre
- Pagamento por Pix com o valor certinho, sem cobrança automática
Para quem usa: veja seu uso do mês no painel e os planos em mcp.kuky.solutions/planos.

## 3.14.0 · 12/12/2026
### Privacidade de verdade
- Aparelhos conectados com a cidade aproximada e botão para remover
- Aviso de cookies que funciona: dá para recusar e apagar tudo
- Página "Seus dados" para ver, baixar e apagar tudo
- Cópias de segurança criptografadas que somem de vez depois de 30 dias
Para quem usa: confira seus aparelhos em Segurança e seus dados no rodapé.
