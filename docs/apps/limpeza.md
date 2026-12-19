# Kukylink 0.2.0 para testes

## Limpeza inteligente

No Android, abra **Limpar** e permita o acesso aos arquivos para analisar o armazenamento compartilhado. No Windows, abra **Limpeza inteligente** para analisar a pasta pessoal. A opção **Tudo** considera arquivos de todos os tipos. Use **Fotos**, **Vídeos** ou **Documentos** para reduzir o escopo. A escolha vale para a próxima análise e fica salva em **Configurações**.

1. Toque em **Analisar**. A análise local funciona sem internet. O cancelamento aguarda a leitura em andamento.
2. Confira a cópia e o arquivo que ficará guardado. Para fotos compatíveis, confira a prévia. O app prioriza manter arquivos fora de Downloads. Use **Trocar cópia** se preferir outro caminho. A troca desmarca aquele item.
3. Selecione cópias individuais ou use **Selecionar tudo**. Uma cópia de cada grupo fica protegida. Confira as pastas, porque uma cópia pode fazer parte de outro projeto ou de uma pasta sincronizada.
4. Abra **Revisar**. Confira os caminhos, o número de arquivos e o tamanho. Use **Voltar** para mudar a escolha. Somente **Mover para a lixeira** confirma a operação.
5. Para desfazer, abra **Lixeira** e restaure o item. A lixeira também ocupa espaço. A estimativa não desconta links físicos ou compactação do sistema de arquivos.

## Drippy

A consulta usa o serviço online de conversa do Kukylink. O scanner envia apenas a pergunta digitada e totais por tipo, tamanho e quantidade quando você escolhe enviar. Evite escrever dados privados na pergunta. O serviço recebe o IP da conexão. Nenhuma resposta da Drippy é executada como comando. O agente pareado na aba IA funciona separadamente e tem suas próprias permissões.

## Alcance da análise

O núcleo agrupa os arquivos por tamanho e compara SHA-256 para detectar conteúdo idêntico com nomes diferentes. Fotos editadas ou recomprimidas podem parecer idênticas e continuar fora do resultado. Arquivos vazios, links simbólicos, nomes iniciados por ponto, algumas pastas técnicas e arquivos inacessíveis ficam fora da análise. No Windows, o scanner também ignora pontos de nova análise e arquivos marcados como offline ou de sistema.

O app verifica novamente os dois caminhos e o conteúdo de ambos antes de mover a cópia. Se houver alteração ou falha, o item entra na contagem de ignorados. Evite editar, sincronizar ou mover os arquivos durante a limpeza.

## Roteiro para testar sem arriscar arquivos pessoais

Use uma foto de teste e duas cópias em pastas diferentes. Escolha **Fotos** e confira os caminhos das três. Marque uma cópia, revise e volte. Troque a cópia protegida, selecione apenas uma cópia de teste e confirme. Confira que as outras duas continuam acessíveis e restaure a cópia na lixeira do Kukylink. Em seguida, alterne o tema, feche e abra o aplicativo para conferir a preferência.

O instalador do Windows é para x64, instala por usuário e configura o início automático. A versão portátil dispensa instalação. O executável ainda não tem assinatura de código do Windows. O APK usa a chave de lançamento do projeto.
