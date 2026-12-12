# Segurança

O Kukylink dá a uma IA acesso a arquivos de computadores reais, então levamos falhas de segurança muito a sério.

## Como avisar de uma falha

**Não abra uma issue pública.** Use o [aviso privado de vulnerabilidade do GitHub](https://github.com/kuky13/kukylink/security/advisories/new) e conte:

- o que dá para fazer (por exemplo: ler arquivo fora da pasta liberada, rodar comando sem aprovação, entrar na conta de outra pessoa);
- o passo a passo para reproduzir;
- a versão (aparece no rodapé do site e em `kukylink status`).

Respondemos assim que possível e avisamos quando a correção estiver no ar. Se quiser, damos o crédito no registro da correção.

Por favor, teste só com a sua própria conta e os seus computadores, ou num servidor seu (veja o README). Não acesse dados de outras pessoas e não faça ataques de negação de serviço.

## O que o Kukylink garante

| Proteção | Onde está no código |
|---|---|
| A IA só enxerga a pasta compartilhada (fora dela, só no modo admin aprovado) | `client-node/kukylink.mjs` (`Workspace`) |
| Arquivos de senhas e chaves (`.env`, `~/.ssh`, `.pem`, cookies...) nunca são lidos, escritos nem buscados, nem no modo admin | `client-node/kukylink.mjs` (`SECRET`) |
| Apagar manda para a lixeira; a raiz do disco e a pasta pessoal nunca são apagadas | `client-node/kukylink.mjs` |
| Comandos precisam de aprovação no painel, salvo se o dono liberar | `src/hub.mjs` (`dispatch`, `decide`) |
| Modo admin só com aprovação do dono, por 30 minutos, a menos que o computador esteja em "sempre" | `src/hub.mjs` (`requestAdmin`) |
| O computador decide o que permite; o site só muda se o computador deixar (`kukylink site off` bloqueia) | `client-node/kukylink.mjs` (`applySettings`) |
| OAuth 2.1 com PKCE S256, tokens com hash no banco, refresh com rotação | `src/oauth.mjs` |
| Verificação em 2 etapas, códigos de recuperação, avisos de segurança por canal | `src/security.mjs`, `src/account.mjs` |
| O agente roda com o usuário comum, nunca como root ou administrador | `client-node/kukylink.mjs` (`setup`) |

## Limites conhecidos

- Quem tem acesso à sua conta Kukylink tem acesso aos seus computadores dentro das permissões que você deu. Ative a verificação em 2 etapas.
- Com "Sempre permitir tudo" ligado, qualquer IA conectada à sua conta pode mexer no computador inteiro sem pedir. Use só se entende o risco.
- O servidor vê o conteúdo que passa por ele (é ele que entrega a tarefa ao agente). Se isso for um problema, rode o seu próprio servidor.
