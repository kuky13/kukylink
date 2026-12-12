# Como contribuir com o Kukylink

Obrigado por querer ajudar! Qualquer contribuição conta: avisar de um bug, sugerir uma ideia, melhorar um texto ou mandar código.

## Jeitos de ajudar (do mais fácil ao mais técnico)

1. **Use e conte o que achou.** Abra uma [issue](https://github.com/kuky13/kukylink/issues) com o que confundiu, travou ou faltou.
2. **Melhore textos.** Páginas do site (`src/views*.mjs`), mensagens do agente (`client-node/kukylink.mjs`) e esta documentação.
3. **Teste em outro sistema.** Windows, macOS, distros Linux e Android (Termux) diferentes sempre revelam coisas.
4. **Mande código.** Correções, novas ferramentas MCP, melhorias no painel.

## Preparar o ambiente (5 minutos)

Precisa de Node.js 22.5+ e Python 3.10+ (só para os testes).

```bash
git clone https://github.com/kuky13/kukylink.git && cd kukylink
npm ci
npm run admin -- create-admin voce@exemplo.com "Seu Nome"   # mostra a senha
npm run dev                                                 # http://127.0.0.1:18771
npm run agente                                              # noutro terminal: um "computador" de teste
```

Tudo do ambiente local fica em `.dev/`. Apague a pasta para começar do zero. Nada disso mexe num Kukylink instalado de verdade na sua máquina.

## Fluxo de um pull request

1. Faça um fork e crie um branch: `git checkout -b corrige-busca-no-windows`.
2. Faça a mudança pequena e focada. Uma coisa por PR.
3. Rode os testes que tocam no que você mudou (veja abaixo).
4. Abra o PR explicando **o problema**, **o que mudou** e **como testou**. Prints ajudam muito em mudanças de tela.

## Testes

São testes de ponta a ponta em Python que sobem o fluxo real: site, OAuth, agente, aprovações.

```bash
rm -rf .dev && npm run admin -- create-admin voce@exemplo.com "Seu Nome"
npm run dev &
python3 test/e2e.py http://127.0.0.1:18771 voce@exemplo.com SENHA       # site, OAuth, ferramentas
python3 test/e2e_npx.py http://127.0.0.1:18771 voce@exemplo.com SENHA   # agente real
```

Cada um termina com `TUDO OK`. Use um banco novo por rodada. Se adicionar um recurso, adicione um `check(...)` que prove que ele funciona.

## Estilo do código

- **Simples primeiro.** Menos dependências, menos arquivos, menos abstração. O agente (`client-node/kukylink.mjs`) não tem nenhuma dependência e deve continuar assim.
- **JavaScript moderno** com módulos ES (`.mjs`), sem etapa de build e sem TypeScript.
- **Comentários curtos** explicando o *porquê*, não o *o quê*.
- **Textos para o usuário em português do Brasil**, claros e sem jargão. Não use travessão nem meia-risca em textos; prefira vírgula, dois-pontos ou ponto.
- **Segurança não regride.** Nunca afrouxe o bloqueio de arquivos secretos, a pasta compartilhada ou as aprovações sem discutir numa issue antes.
- **Sem dados reais** em testes, prints ou issues (tokens, senhas, e-mails de outras pessoas).

## Boas primeiras tarefas

Procure issues com a etiqueta `boa primeira tarefa`. Algumas ideias sempre úteis:

- traduzir as mensagens do agente para inglês (com detecção do idioma do sistema);
- testar e documentar a instalação em macOS e em distros Linux sem systemd;
- novas ferramentas MCP úteis e seguras (por exemplo, comparar duas versões de um arquivo);
- acessibilidade do site (leitores de tela, contraste, navegação por teclado).

## Versões

Quem mantém o projeto cuida das versões (`deploy/versao.sh`). No seu PR, não precisa mudar o número da versão.

## Conduta

Seja gentil e paciente. Critique ideias, nunca pessoas. Comportamento abusivo leva a bloqueio.
