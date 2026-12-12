// Beginner's guide (/guia): plain words, short sentences, one idea per paragraph. The "?" buttons link to its sections.
import {layout, LOGO, HELP_ICON} from './views.mjs';

const S = (id, emoji, title, body) => `<section id="${id}" class="gsec"><h2><span class="gemoji" aria-hidden="true">${emoji}</span>${title}</h2>${body}</section>`;
const tip = t => `<p class="gtip"><b>Dica:</b> ${t}</p>`;
const warn = t => `<p class="gwarn"><b>Cuidado:</b> ${t}</p>`;

const sections = () => [
  ['comeco', '👋', 'O que é o Kukylink', `
<p>Imagine que a sua IA (o ChatGPT, o Claude, o Gemini ou o Muse) mora na internet. Os seus arquivos moram no seu computador. Os dois não se encontram.</p>
<p>O <b>Kukylink é uma ponte</b> entre eles. Com ela, você pode pedir para a IA: "acha aquele PDF do contrato", "organiza minha pasta de Downloads" ou "renomeia essas fotos". E ela faz, direto no seu computador.</p>
<p>Você é quem manda: escolhe a pasta que a IA pode ver, o que ela pode mudar, e pode desligar tudo quando quiser.</p>
${tip('O Kukylink é grátis e de código aberto. Qualquer pessoa pode ver como ele funciona por dentro.')}`],
  ['palavras', '📖', 'Palavras que vão aparecer', `
<dl class="gdl">
<dt>IA</dt><dd>Um programa que conversa com você e faz tarefas, como o ChatGPT.</dd>
<dt>App do Kukylink</dt><dd>Um programinha que fica ligado no seu computador e faz o que a IA pedir, dentro das regras que você escolheu.</dd>
<dt>Pasta liberada</dt><dd>A única pasta que a IA consegue ver. O resto do computador fica fechado.</dd>
<dt>Conector (ou MCP)</dt><dd>O "plugue" que liga a IA ao Kukylink. MCP é só o nome técnico desse plugue.</dd>
<dt>Prompt</dt><dd>Uma mensagem pronta que você copia e cola no chat da IA.</dd>
<dt>Terminal</dt><dd>Uma janela onde se digita comandos em vez de clicar. Você só usa para instalar o app.</dd>
</dl>`],
  ['conta', '🪪', 'Passo 1: criar a sua conta', `
<ol class="gsteps"><li>Clique em <a href="/criar-conta">Criar conta</a>.</li><li>Entre com Google, Discord, ou preencha nome, e-mail e senha.</li><li>Informe a sua data de nascimento.</li></ol>
<p>Pronto! Você vai cair no seu <b>painel</b>, que é a página de controle de tudo.</p>`],
  ['idade', '🔞', 'Por que precisa ter 18 anos', `
<p>Uma IA conectada ao Kukylink pode ler, mudar e apagar arquivos e rodar programas. Isso é coisa séria, então o Kukylink é <b>só para maiores de 18 anos</b>.</p>
<p>A gente pede a data de nascimento uma vez. Ela serve só para essa conferência e é jogada fora: guardamos apenas que você confirmou ter 18 ou mais. É o que pede o ECA Digital (Lei 15.211/2025).</p>
<p>Se alguém com menos de 18 tentar criar conta, a conta não é criada. Se uma conta antiga informar idade menor, ela é bloqueada.</p>
${tip('Tem menos de 18 e quer aprender? Peça para um adulto responsável usar com você.')}`],
  ['instalar', '💻', 'Passo 2: instalar no computador', `
<ol class="gsteps"><li>Abra <a href="/baixar">Baixar app</a> e escolha o seu sistema (Windows, Mac, Linux ou Android).</li>
<li>Copie o comando que aparece e cole no terminal do computador. No Windows, é o PowerShell.</li>
<li>O terminal mostra um <b>código de 8 letras</b> e abre o site.</li>
<li>No site, confira se o código é igual e aperte <b>Aprovar</b>.</li></ol>
<p>Pronto! O computador aparece em <b>Computadores</b>, no painel, com uma bolinha verde.</p>
${warn('só aprove se o código for igual ao que está no computador na sua frente. Se alguém te mandar um código por mensagem, não aprove.')}`],
  ['computadores', '🟢', 'Computadores', `
<p>No painel, a parte <b>Computadores</b> mostra todos os seus aparelhos com o app instalado.</p>
<ul><li><b>Bolinha verde:</b> ligado, a IA pode usar.</li><li><b>Bolinha cinza:</b> desligado ou sem internet.</li></ul>
<p>Em <b>Gerenciar</b> você troca o nome do computador ou remove ele da conta.</p>`],
  ['conectar', '🔌', 'Passo 3: conectar a sua IA', `
<ol class="gsteps"><li>No painel, vá em <b>Conectar sua IA</b>.</li>
<li>Clique no logo da sua IA: ${LOGO.claude} Claude, ${LOGO.openai} ChatGPT, ${LOGO.gemini} Gemini, ${LOGO.meta} Muse ou ${LOGO.terminal} Terminal.</li>
<li>Aperte <b>Copiar prompt</b> e cole no chat da IA.</li>
<li>A IA te guia. No fim, ela abre uma página do Kukylink: entre com a sua conta e aperte <b>Permitir</b>.</li></ol>
<p>Para conferir, a IA lista os seus computadores. Se aparecerem, deu certo!</p>
${tip('Prefere fazer sozinho, sem a IA guiar? Abra "Prefiro fazer à mão" embaixo do prompt.')}`],
  ['pedir', '💬', 'Passo 4: pedir coisas', `
<p>Agora é só conversar. Alguns exemplos:</p>
<ul class="gex"><li>"Liste os arquivos da minha pasta do Kukylink."</li><li>"Procura um PDF com a palavra contrato."</li><li>"Separa minhas fotos em pastas por mês."</li><li>"Lê esse documento e me faz um resumo."</li></ul>
${tip('Fale como falaria com uma pessoa. Se a IA não achar algo, diga o nome do computador ("no meu notebook").')}`],
  ['permissoes', '🎛️', 'Permissões: o que a IA pode fazer', `
<p>Em cada computador, abra <b>Permissões</b>. São quatro chaves:</p>
<dl class="gdl">
<dt>Edição de arquivos</dt><dd><b>Ligada:</b> a IA cria, muda e move arquivos. <b>Só leitura:</b> ela só olha.</dd>
<dt>Comandos</dt><dd>Se a IA pode rodar programas no terminal, como converter um vídeo.</dd>
<dt>Aprovação de comandos</dt><dd>Se cada comando espera você apertar <b>Aprovar</b> no site antes de rodar.</dd>
<dt>Admin</dt><dd>Se a IA pode sair da pasta liberada e mexer no computador inteiro. Use só quando precisar.</dd>
</dl>
<p>O botão <b>Voltar ao padrão</b> deixa tudo no jeito mais seguro. <b>Sempre permitir tudo</b> libera tudo de uma vez.</p>
${warn('"Sempre permitir tudo" deixa qualquer IA da sua conta mexer no computador inteiro sem perguntar. Só use em computador seu e se souber o que está fazendo.')}`],
  ['aprovar', '✅', 'Aprovar pedidos da IA', `
<p>Quando a IA quer rodar um comando, aparece um cartão no topo do painel: "a IA quer executar um comando em...". Você pode:</p>
<ul><li><b>Aprovar uma vez:</b> só esse comando.</li><li><b>Aprovar este e os próximos:</b> libera por um tempo que você escolhe (de 1 hora até 1 ano).</li><li><b>Recusar:</b> o comando não roda.</li></ul>
${tip('Leia o comando antes de aprovar. Se não entender, recuse e pergunte para a IA o que ele faz.')}`],
  ['atividade', '📜', 'Atividade recente', `
<p>É um diário do que aconteceu: a IA leu um arquivo, rodou um comando, alguém entrou na conta. Aparecem as 5 últimas; aperte <b>Exibir mais</b> para ver o resto.</p>
<p>Não guardamos o nome dos arquivos, os comandos nem o que tem dentro dos arquivos. E tudo some depois de 30 dias.</p>`],
  ['conexoes', '🔗', 'Conexões e tokens', `
<p><b>Conexões de IA autorizadas</b> mostra as IAs que você deixou entrar. Aperte <b>Revogar</b> para tirar o acesso de uma.</p>
<p id="tokens"><b>Tokens de API</b> são senhas compridas para programas que não têm botão de login. Só crie se alguma IA pedir uma "chave". Trate como senha: não mande para ninguém.</p>`],
  ['terminal', '⌨️', 'O painel no terminal', `
<p>No computador, digite <code>kukylink</code> no terminal. Abre um painel com o estado do app e opções para:</p>
<ul><li><b>Iniciar</b> ou <b>parar</b> o app.</li><li><b>Desconectar</b> ou <b>reconectar</b> da conta.</li><li><b>Abrir o painel web</b> no navegador.</li></ul>
${tip('Se o app estiver desligado, o painel pergunta se você quer ligar.')}`],
  ['entrar', '🔑', 'Formas de entrar e recuperar a conta', `
<p>Na página <a href="/painel/seguranca">Segurança</a> você liga mais jeitos de entrar: Google, Discord, código no WhatsApp ou e-mail e senha.</p>
<p>Cadastre também um <b>e-mail ou telefone de recuperação</b>. Se esquecer a senha, é por ele que você volta.</p>
<p>Em <b>Sessões</b> aparecem os navegadores em que você entrou. Viu um estranho? Encerre e troque a senha.</p>`],
  ['2etapas', '🛡️', 'Verificação em 2 etapas', `
<p>É uma segunda tranca. Além da senha, a conta pede um número de 6 dígitos que muda a cada 30 segundos num app do celular (como o Google Authenticator).</p>
<ol class="gsteps"><li>Em Segurança, clique para ligar a verificação em 2 etapas.</li><li>Abra o app autenticador e leia o QR code da tela.</li><li>Digite o número que aparecer.</li><li>Guarde os <b>códigos de recuperação</b> num lugar seguro.</li></ol>
${tip('Os códigos de recuperação salvam você se perder o celular. Cada um funciona uma vez só.')}`],
  ['avisos', '🔔', 'Avisos de segurança', `
<p>Quando algo importante acontece (alguém entrou, um computador novo foi aprovado, a senha mudou), o Kukylink te avisa por e-mail, WhatsApp ou Discord. Você escolhe os canais em Segurança.</p>
${warn('recebeu um aviso de algo que você não fez? Troque a senha e encerre as sessões na hora.')}`],
  ['seguranca', '🔒', 'Regras de ouro da segurança', `
<ul class="gex"><li>Libere só a pasta que a IA precisa.</li><li>Deixe as permissões no padrão quando não souber.</li><li>Leia antes de aprovar um comando.</li><li>Ligue a verificação em 2 etapas.</li><li>Nunca passe sua senha, códigos ou tokens para ninguém, nem para a IA.</li><li>Faça backup do que é importante.</li></ul>`],
  ['apagar', '🗑️', 'Desligar, remover e apagar', `
<ul><li><b>Pausar:</b> pare o app no painel do terminal. A IA perde o acesso até você ligar de novo.</li>
<li><b>Remover um computador:</b> no painel, em Gerenciar, aperte <b>Remover computador</b>.</li>
<li><b>Tirar o acesso de uma IA:</b> em Conexões, aperte <b>Revogar</b>.</li>
<li><b>Apagar a conta:</b> no fim do painel, em <b>Apagar minha conta</b>. Seus arquivos continuam no computador.</li></ul>`],
  ['problemas', '🧰', 'Deu problema?', `
<dl class="gdl">
<dt>A IA diz que não acha meus computadores</dt><dd>Confira se a bolinha está verde. Se estiver cinza, ligue o app digitando <code>kukylink</code> no terminal.</dd>
<dt>A IA diz que não tem permissão</dt><dd>Veja as Permissões do computador. Talvez a edição esteja em "só leitura" ou os comandos estejam desligados.</dd>
<dt>O comando ficou esperando</dt><dd>Olhe o topo do painel: deve ter um cartão pedindo a sua aprovação.</dd>
<dt>A IA não tem a opção de conector</dt><dd>Alguns planos ou países ainda não têm. Tente outra IA ou fale com o <a href="/suporte">suporte</a>.</dd>
</dl>`],
];

export function guidePage(user) {
  const SECTIONS = sections();
  return layout({title: 'Guia para iniciantes', user, wide: true, body: `<div class="guide">
<details class="gtoc" data-open-wide><summary class="eyebrow">Neste guia</summary><ol>${SECTIONS.map(([id, e, t]) => `<li><a href="#${id}">${e} ${t}</a></li>`).join('')}</ol></details>
<article class="card gbody"><p class="eyebrow">Guia para iniciantes</p><h1>Como usar o Kukylink</h1>
<p class="lead">Tudo explicado do jeito mais simples possível. Leia na ordem ou pule para a parte que quiser. Viu um <span class="help static">${HELP_ICON}</span> no site? Clique nele para ver uma dica rápida.</p>
${SECTIONS.map(([id, e, t, b]) => S(id, e, t, b)).join('')}
<p class="muted">Ainda com dúvida? Fale com a gente no <a href="/suporte">suporte</a>.</p></article></div>`});
}
