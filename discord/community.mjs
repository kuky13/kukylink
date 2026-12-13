// Drippy in the Kukylink Discord server: talks with the AI brain (drippy/brain.mjs), builds the server (channels, roles,
// rules, AutoMod), runs support (AI questions in private threads, tickets with a human handoff), moderation commands,
// update cards and Pro/Infinito roles. Never deletes anything it did not create.
import fs from 'node:fs';
import path from 'node:path';
import {
  ChannelType, PermissionFlagsBits as PF, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, SlashCommandBuilder, AutoModerationRuleEventType,
  AutoModerationRuleTriggerType, AutoModerationActionType, GuildVerificationLevel, GuildExplicitContentFilter, GuildDefaultMessageNotifications
} from 'discord.js';

const ORANGE = 0xff6a00, GOLD = 0xffb020, GREEN = 0x7ee26a, RED = 0xe5484d;
const EPH = {flags: MessageFlags.Ephemeral};

export function community({dir, getClient, getGuild, base}) {
  const STATE = path.join(dir, 'server.json');
  const BRAIN = process.env.DRIPPY_URL || 'http://127.0.0.1:18792';
  const BRAIN_TOKEN = process.env.DRIPPY_TOKEN_FILE || '/var/lib/drippybot/token';
  let st = (() => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } })();
  st.roles ||= {}; st.channels ||= {}; st.messages ||= {}; st.tickets ||= {}; st.threads ||= {}; st.ticketSeq ||= 0;
  const save = () => { const t = STATE + '.tmp'; fs.writeFileSync(t, JSON.stringify(st, null, 1), {mode: 0o600}); fs.renameSync(t, STATE); };
  const site = () => base() || 'https://mcp.kuky.solutions';

  // ---------- brain ----------
  let brainConf = {t: 0, channel: 'fale-com-a-drippy', paused: false};
  async function brain(p, b) {
    const tok = fs.readFileSync(BRAIN_TOKEN, 'utf8').trim();
    const r = await fetch(BRAIN + p, {method: b ? 'POST' : 'GET', headers: {Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json'},
      body: b ? JSON.stringify(b) : undefined, signal: AbortSignal.timeout(150e3)});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
  async function aiChannel() {
    if (Date.now() - brainConf.t > 60e3) { try { const s = await brain('/status'); brainConf = {t: Date.now(), channel: s.conf.channel, paused: s.conf.paused}; } catch { brainConf.t = Date.now(); } }
    return brainConf.channel;
  }
  const split = t => { const out = []; let s = String(t); while (s.length > 1990) { let i = s.lastIndexOf('\n', 1990); if (i < 500) i = 1990; out.push(s.slice(0, i)); s = s.slice(i); } out.push(s); return out.filter(x => x.trim()); };

  async function answer(msg, kind) {
    const c = getClient();
    const hist = [...(await msg.channel.messages.fetch({limit: 13, before: msg.id}).catch(() => new Map())).values()].reverse()
      .filter(m => m.content).map(m => ({author: m.member?.displayName || m.author.username, text: m.content.replace(/<@!?\d+>/g, '@'), bot: m.author.id === c.user.id}));
    await msg.channel.sendTyping().catch(() => {});
    const typing = setInterval(() => msg.channel.sendTyping().catch(() => {}), 8000);
    try {
      const r = await brain('/chat', {kind, user: {id: msg.author.id, name: msg.member?.displayName || msg.author.username}, history: hist,
        text: msg.content.replace(new RegExp(`<@!?${c.user.id}>`, 'g'), '').trim() || 'oi'});
      if (!r.reply) return;
      const parts = split(r.reply);
      await msg.reply({content: parts[0], allowedMentions: {repliedUser: false, parse: []}});
      for (const p of parts.slice(1)) await msg.channel.send({content: p, allowedMentions: {parse: []}});
    } catch (e) {
      console.error('drippy brain', e.message);
      await msg.reply({content: 'Ops, minha cabecinha travou agora. Tenta de novo daqui a pouco. Se for urgente, abre um ticket em #suporte.', allowedMentions: {repliedUser: false}}).catch(() => {});
    } finally { clearInterval(typing); }
  }

  async function onMessage(msg) {
    const c = getClient();
    if (msg.author.bot || !msg.guild || msg.guild.id !== getGuild()?.id || msg.system) return;
    const t = st.tickets[msg.channel.id], th = st.threads[msg.channel.id];
    if (t) { t.msgs = (t.msgs || 0) + 1; save(); if (t.status === 'ai') return answer(msg, 'ticket'); return; }
    if (th) return answer(msg, 'duvida');
    if (msg.mentions.users.has(c.user.id) || msg.channel.name === await aiChannel()) return answer(msg, 'chat');
  }

  // ---------- building the server ----------
  const ROLES = [
    ['Equipe', 0xff6a00, true, [PF.Administrator]],
    ['Moderador', 0x5ff3ff, true, [PF.ModerateMembers, PF.ManageMessages, PF.KickMembers, PF.ManageThreads, PF.ViewAuditLog]],
    ['Infinito', GOLD, true, []],
    ['Pro', 0xff8a33, true, []],
    ['Membro', 0xa79fae, false, []],
    ['Avisos de atualização', 0x7ee26a, false, []]
  ];
  const READ_ONLY = {deny: [PF.SendMessages, PF.CreatePublicThreads, PF.CreatePrivateThreads, PF.AddReactions], allow: [PF.ViewChannel, PF.ReadMessageHistory]};
  // [category, channels: [name, topic, kind]] kind: open | readonly | members | staff | members-readonly
  const LAYOUT = [
    ['📢 INFO', 'open', [['boas-vindas', 'Chegou agora? Comece por aqui. 🧡', 'readonly'], ['regras', 'Leia e aceite para liberar o servidor.', 'readonly'],
      ['anúncios', 'Novidades importantes do Kukylink.', 'readonly'], ['atualizações', 'Cards de cada atualização importante, postados pela Drippy.', 'readonly']]],
    ['💬 COMUNIDADE', 'members', [['geral', 'Papo livre sobre IA, automação e o Kukylink.'], ['fale-com-a-drippy', 'Converse com a Drippy: ela responde tudo aqui.'],
      ['mostre-seu-setup', 'Mostre o que você automatizou com o Kukylink.'], ['ideias', 'Sugestões de recursos e melhorias.']]],
    ['🛟 SUPORTE', 'members', [['suporte', 'Tire dúvidas com a Drippy ou abra um ticket com a equipe.', 'support'], ['bugs', 'Achou um erro? Conte como aconteceu, em qual sistema e versão.']]],
    ['🎫 TICKETS', 'staff', [['tickets-log', 'Resumo dos tickets fechados (só a equipe vê).']]],
    ['🛡️ EQUIPE', 'staff', [['equipe', 'Conversa da equipe.'], ['logs-moderação', 'Alertas do AutoMod e ações de moderação.']]]
  ];

  // Discord flags bursts of server changes as suspicious: setup runs one at a time, at most every 10 minutes,
  // and waits a little between each change.
  const gap = (ms = 1500) => new Promise(r => setTimeout(r, ms));
  let setupBusy = false, lastSetup = 0;
  async function setup() {
    if (setupBusy) throw Object.assign(new Error('Já estou montando o servidor, espere terminar.'), {status: 409});
    if (Date.now() - lastSetup < 600e3) throw Object.assign(new Error(`Montei há pouco. Para não parecer spam para o Discord, tente de novo em ${Math.ceil((600e3 - (Date.now() - lastSetup)) / 60e3)} min.`), {status: 429});
    setupBusy = true;
    try { return await setupRun(); } finally { setupBusy = false; lastSetup = Date.now(); }
  }
  async function setupRun() {
    const g = getGuild(); if (!g) throw new Error('O bot não está no servidor configurado.');
    const log = [];
    await g.roles.fetch(); await g.channels.fetch();
    for (const [name, color, hoist, perms] of ROLES) {
      let r = g.roles.cache.get(st.roles[name]) || g.roles.cache.find(x => x.name === name);
      if (!r) { await gap(); r = await g.roles.create({name, color, hoist, permissions: perms, mentionable: name === 'Avisos de atualização' || name === 'Equipe', reason: 'Drippy: montar servidor'}); log.push('cargo ' + name); }
      st.roles[name] = r.id;
    }
    const R = n => st.roles[n], every = g.roles.everyone.id, me = getClient().user.id;
    const over = kind => {
      const staff = [{id: R('Equipe'), allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory]}, {id: R('Moderador'), allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory, PF.ManageMessages]},
        {id: me, allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory, PF.ManageChannels, PF.ManageMessages, PF.EmbedLinks, PF.ManageThreads, PF.CreatePrivateThreads, PF.SendMessagesInThreads]}];
      if (kind === 'staff') return [{id: every, deny: [PF.ViewChannel]}, ...staff];
      if (kind === 'members') return [{id: every, deny: [PF.ViewChannel]}, {id: R('Membro'), allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory]}, ...staff];
      if (kind === 'readonly') return [{id: every, ...READ_ONLY}, ...staff];
      if (kind === 'support') return [{id: every, deny: [PF.ViewChannel]}, {id: R('Membro'), allow: [PF.ViewChannel, PF.ReadMessageHistory, PF.SendMessagesInThreads], deny: [PF.SendMessages, PF.CreatePublicThreads, PF.CreatePrivateThreads]}, ...staff];
      return [{id: every, allow: [PF.ViewChannel, PF.ReadMessageHistory]}, ...staff];
    };
    for (const [cat, ckind, chans] of LAYOUT) {
      let c = g.channels.cache.get(st.channels[cat]) || g.channels.cache.find(x => x.type === ChannelType.GuildCategory && x.name === cat);
      if (!c) { await gap(); c = await g.channels.create({name: cat, type: ChannelType.GuildCategory, permissionOverwrites: over(ckind)}); log.push('categoria ' + cat); }
      st.channels[cat] = c.id;
      for (const [name, topic, kind] of chans) {
        let ch = g.channels.cache.get(st.channels[name]) || g.channels.cache.find(x => [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(x.type) && x.name === name);
        const k = kind || ckind;
        if (!ch) { await gap(); ch = await g.channels.create({name, type: ChannelType.GuildText, topic, parent: c.id, permissionOverwrites: over(k)}); log.push('#' + name); }
        else if (ch.parentId !== c.id || !st.channels[name]) { await gap(); await ch.edit({parent: c.id, topic, permissionOverwrites: over(k)}); log.push('#' + name + ' organizado'); }
        st.channels[name] = ch.id;
      }
    }
    save();
    const ch = n => g.channels.cache.get(st.channels[n]);
    // pinned messages
    const post = async (key, chan, payload) => {
      const old = st.messages[key] && await chan.messages.fetch(st.messages[key]).catch(() => null);
      if (old) { await old.edit(payload); await gap(800); return; }
      await gap(); const m = await chan.send(payload); await m.pin().catch(() => {}); st.messages[key] = m.id; log.push('mensagem ' + key);
    };
    await post('welcome', ch('boas-vindas'), welcomeMsg());
    await post('rules', ch('regras'), rulesMsg());
    await post('support', ch('suporte'), supportMsg());
    await post('updates', ch('atualizações'), updatesRoleMsg());
    save();
    // AutoMod
    const have = await g.autoModerationRules.fetch().catch(() => new Map());
    const has = n => [...have.values()].some(r => r.name === n);
    const alert = {type: AutoModerationActionType.SendAlertMessage, metadata: {channel: st.channels['logs-moderação']}};
    const rules = [
      ['Drippy: chaves e tokens', AutoModerationRuleTriggerType.Keyword, {regexPatterns: ['\\b(sk|rk)-[A-Za-z0-9_-]{16,}', '\\b(ghp|gho|github_pat|drp|dka|drd)_[A-Za-z0-9_]{12,}', 'eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}', '[MN][A-Za-z0-9]{23,25}\\.[A-Za-z0-9_-]{6}\\.[A-Za-z0-9_-]{27,}'] },
        'A Drippy bloqueou: parece uma senha, chave ou token. Nunca compartilhe isso, nem com a equipe. Se já mandou em algum lugar, troque agora.'],
      ['Drippy: convites de outros servidores', AutoModerationRuleTriggerType.Keyword, {regexPatterns: ['discord(\\.gg|(app)?\\.com/invite)/[A-Za-z0-9-]+'], allowList: []}, 'Convites de outros servidores não são permitidos aqui.'],
      ['Drippy: palavras ofensivas', AutoModerationRuleTriggerType.KeywordPreset, {presets: [1, 2, 3]}, 'Mensagem bloqueada: vamos manter o respeito por aqui. 🧡'],
      ['Drippy: spam de menções', AutoModerationRuleTriggerType.MentionSpam, {mentionTotalLimit: 5, mentionRaidProtectionEnabled: true}, 'Muitas menções de uma vez.'],
      ['Drippy: spam', AutoModerationRuleTriggerType.Spam, {}, null]
    ];
    for (const [name, triggerType, triggerMetadata, custom] of rules) {
      if (has(name)) continue;
      try {
        await gap();
        await g.autoModerationRules.create({name, eventType: AutoModerationRuleEventType.MessageSend, triggerType, triggerMetadata, enabled: true,
          exemptRoles: [R('Equipe'), R('Moderador')], actions: [{type: AutoModerationActionType.BlockMessage, metadata: custom ? {customMessage: custom} : {}}, alert]});
        log.push('AutoMod ' + name.replace('Drippy: ', ''));
      } catch (e) { log.push('AutoMod ' + name + ' falhou: ' + e.message); }
    }
    // guild settings (Community turns on the rules and updates screens)
    try {
      await gap();
      await g.edit({verificationLevel: GuildVerificationLevel.Medium, explicitContentFilter: GuildExplicitContentFilter.AllMembers,
        defaultMessageNotifications: GuildDefaultMessageNotifications.OnlyMentions, systemChannel: st.channels['boas-vindas'],
        features: [...new Set([...g.features, 'COMMUNITY'])], rulesChannel: st.channels['regras'], publicUpdatesChannel: st.channels['logs-moderação'],
        preferredLocale: 'pt-BR', description: 'Comunidade oficial do Kukylink: sua IA nos seus arquivos. Novidades, suporte e a Drippy.'});
      log.push('ajustes do servidor (verificação, filtro, comunidade)');
    } catch (e) { log.push('ajustes do servidor falharam: ' + e.message); }
    if (!st.invite) {
      const inv = await ch('boas-vindas').createInvite({maxAge: 0, maxUses: 0, unique: false, reason: 'Convite do site'}).catch(() => null);
      if (inv) { st.invite = inv.url; log.push('convite ' + inv.url); }
    }
    await registerCommands(g); log.push('comandos /ticket /aviso /silenciar /limpar');
    save();
    return {log, invite: st.invite};
  }

  // ---------- texts (Drippy's voice; no dashes) ----------
  const btn = (id, label, style = ButtonStyle.Secondary, emoji) => { const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style); if (emoji) b.setEmoji(emoji); return b; };
  const linkBtn = (label, url, emoji) => { const b = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url); if (emoji) b.setEmoji(emoji); return b; };
  const author = () => ({name: 'Drippy · Kukylink', iconURL: getClient().user.displayAvatarURL()});
  const welcomeMsg = () => ({embeds: [new EmbedBuilder().setColor(ORANGE).setAuthor(author()).setTitle('Oi! Que bom ter você no Kukylink 🧡')
    .setDescription(`Eu sou a **Drippy**, a assistente que cuida daqui.\n\nO **Kukylink** conecta o ChatGPT, o Claude e outras IAs aos arquivos do seu computador e do seu celular, só nas pastas que você liberar.\n\n**Por onde começar**\n1. Leia e aceite as regras em <#${st.channels['regras']}>\n2. Fale comigo em <#${st.channels['fale-com-a-drippy']}>\n3. Precisa de ajuda? Vá em <#${st.channels['suporte']}>\n4. Novidades chegam em <#${st.channels['atualizações']}>`)
    .setFooter({text: 'Grátis e de código aberto'})], components: [new ActionRowBuilder().addComponents(linkBtn('Abrir o site', site(), '🔗'), linkBtn('Planos', site() + '/planos', '⭐'), linkBtn('Guia para iniciantes', site() + '/guia', '📘'))]});
  const RULES_TXT = [
    ['🤝 Respeito sempre', 'Nada de ódio, preconceito, assédio ou ataques pessoais. Discordar pode, ofender não.'],
    ['🚫 Sem spam', 'Sem flood, correntes, propaganda ou divulgação de outros servidores e produtos sem permissão da equipe.'],
    ['🔐 Segredo é segredo', '**Nunca** mande senha, código de login, código de verificação, chave de API ou token. Ninguém da equipe pede isso, nem eu. Mensagens assim são apagadas sozinhas.'],
    ['🔞 Conteúdo proibido', 'Nada de conteúdo adulto, violento, pirataria, malware ou golpes.'],
    ['🛟 Canal certo', `Dúvidas em <#${st.channels['suporte'] || '0'}>, erros em <#${st.channels['bugs'] || '0'}>, papo em <#${st.channels['geral'] || '0'}>.`],
    ['🤖 Use a IA com responsabilidade', 'Não use o Kukylink nem a Drippy para acessar o que não é seu ou para prejudicar alguém.'],
    ['📜 Termos', `Valem os [Termos do Kukylink](${site()}/termos) e os Termos do Discord.`],
    ['🛡️ A moderação decide', 'Quem quebrar as regras pode receber aviso, silêncio ou banimento.']
  ];
  const rulesMsg = () => ({embeds: [new EmbedBuilder().setColor(ORANGE).setAuthor(author()).setTitle('📜 Regras do servidor')
    .setDescription('Pra todo mundo se sentir em casa, combinamos assim:\n\n' + RULES_TXT.map(([t, d], i) => `**${i + 1}. ${t}**\n${d}`).join('\n\n') + '\n\nToque no botão abaixo para dizer que leu e liberar o resto do servidor.')],
    components: [new ActionRowBuilder().addComponents(btn('dr:verify', 'Li e aceito as regras', ButtonStyle.Success, '✅'))]});
  const supportMsg = () => ({embeds: [new EmbedBuilder().setColor(ORANGE).setAuthor(author()).setTitle('🛟 Suporte do Kukylink')
    .setDescription('**💬 Tirar dúvida**: abre uma conversa privada comigo. Eu respondo na hora usando o guia do Kukylink.\n\n**🎫 Abrir ticket**: para conta, pagamento, planos ou um erro que eu não resolvi. Abre um canal privado com a equipe (eu tento ajudar primeiro, e você pode chamar um humano quando quiser).\n\n🔐 Nunca mande senha, código ou chave, nem aqui, nem no ticket.')],
    components: [new ActionRowBuilder().addComponents(btn('dr:duvida', 'Tirar dúvida', ButtonStyle.Primary, '💬'), btn('dr:ticket', 'Abrir ticket', ButtonStyle.Secondary, '🎫'), linkBtn('Guia', site() + '/guia', '📘'))]});
  const updatesRoleMsg = () => ({embeds: [new EmbedBuilder().setColor(GREEN).setAuthor(author()).setTitle('🔔 Avisos de atualização')
    .setDescription('Toda atualização importante do Kukylink ganha um card aqui. Quer ser marcado quando sair uma? Toque no botão (toque de novo para sair).')],
    components: [new ActionRowBuilder().addComponents(btn('dr:updrole', 'Quero ser avisado', ButtonStyle.Secondary, '🔔'))]});

  // ---------- slash commands ----------
  async function registerCommands(g) {
    await g.commands.set([
      new SlashCommandBuilder().setName('ticket').setDescription('Abrir um ticket de atendimento com a equipe'),
      new SlashCommandBuilder().setName('duvida').setDescription('Tirar uma dúvida com a Drippy em particular'),
      new SlashCommandBuilder().setName('aviso').setDescription('Dar um aviso a alguém (moderação)').setDefaultMemberPermissions(PF.ModerateMembers)
        .addUserOption(o => o.setName('pessoa').setDescription('Quem').setRequired(true)).addStringOption(o => o.setName('motivo').setDescription('Por quê').setRequired(true).setMaxLength(300)),
      new SlashCommandBuilder().setName('silenciar').setDescription('Silenciar alguém por um tempo (moderação)').setDefaultMemberPermissions(PF.ModerateMembers)
        .addUserOption(o => o.setName('pessoa').setDescription('Quem').setRequired(true)).addIntegerOption(o => o.setName('minutos').setDescription('Por quantos minutos').setRequired(true).setMinValue(1).setMaxValue(40320))
        .addStringOption(o => o.setName('motivo').setDescription('Por quê').setMaxLength(300)),
      new SlashCommandBuilder().setName('limpar').setDescription('Apagar as últimas mensagens deste canal (moderação)').setDefaultMemberPermissions(PF.ManageMessages)
        .addIntegerOption(o => o.setName('quantidade').setDescription('Quantas (até 100)').setRequired(true).setMinValue(1).setMaxValue(100))
    ].map(c => c.toJSON()));
  }
  const modLog = async (text) => { const ch = getGuild()?.channels.cache.get(st.channels['logs-moderação']); if (ch) await ch.send({embeds: [new EmbedBuilder().setColor(0x5ff3ff).setDescription(text).setTimestamp()], allowedMentions: {parse: []}}).catch(() => {}); };

  // ---------- support ----------
  const SUBJECTS = [['conta', 'Conta e login', '🔑'], ['pagamento', 'Pagamento e planos', '💳'], ['bug', 'Bug ou erro', '🐞'], ['conectar', 'Computador não conecta', '💻'], ['outro', 'Outro assunto', '💬']];
  async function openThread(i) {
    const ch = getGuild().channels.cache.get(st.channels['suporte']);
    const th = await ch.threads.create({name: `dúvida de ${i.member.displayName}`.slice(0, 90), type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 1440});
    await th.members.add(i.user.id);
    st.threads[th.id] = {user: i.user.id, at: Date.now()}; save();
    await th.send({content: `<@${i.user.id}>`, embeds: [new EmbedBuilder().setColor(ORANGE).setAuthor(author()).setDescription('Oi! Me conta sua dúvida aqui que eu te ajudo.\n\n🔐 Lembrete: nunca mande senha, código ou chave. Se eu não conseguir resolver, é só abrir um ticket em #suporte.')]});
    return th;
  }
  async function openTicket(i, subject, desc, email) {
    const g = getGuild(), R = n => st.roles[n];
    const n = ++st.ticketSeq, name = `ticket-${String(n).padStart(4, '0')}`;
    const ch = await g.channels.create({name, type: ChannelType.GuildText, parent: st.channels['🎫 TICKETS'], topic: `${SUBJECTS.find(s => s[0] === subject)?.[1] || subject} · aberto por ${i.user.username}`,
      permissionOverwrites: [{id: g.roles.everyone.id, deny: [PF.ViewChannel]}, {id: i.user.id, allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory, PF.AttachFiles]},
        {id: R('Equipe'), allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory]}, {id: R('Moderador'), allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory]},
        {id: getClient().user.id, allow: [PF.ViewChannel, PF.SendMessages, PF.ReadMessageHistory, PF.ManageChannels, PF.EmbedLinks]}]});
    const human = subject === 'pagamento';
    st.tickets[ch.id] = {n, user: i.user.id, userName: i.user.username, subject, desc: String(desc).slice(0, 1000), email: String(email || '').slice(0, 120), status: human ? 'human' : 'ai', at: Date.now(), msgs: 0};
    save();
    const S = SUBJECTS.find(s => s[0] === subject) || SUBJECTS[4];
    await ch.send({content: `<@${i.user.id}>${human ? ` <@&${R('Equipe')}>` : ''}`, allowedMentions: {users: [i.user.id], roles: human ? [R('Equipe')] : []},
      embeds: [new EmbedBuilder().setColor(human ? GOLD : ORANGE).setAuthor(author()).setTitle(`${S[2]} Ticket #${n}: ${S[1]}`).setDescription(String(desc).slice(0, 1500) || '(sem descrição)')
        .addFields({name: 'Como funciona', value: human ? 'Assunto de pagamento vai direto para a equipe. Se tiver, mande o **número do pedido** (começa com KL). Nunca mande dados de cartão ou senha.' : 'Eu tento resolver primeiro. Se precisar, toque em **Falar com humano** e alguém da equipe aparece aqui.'})
        .setFooter({text: 'Nunca mande senha, código ou chave aqui'})],
      components: [ticketButtons(human)]});
    if (!human) {
      try {
        const r = await brain('/chat', {kind: 'ticket', user: {id: i.user.id, name: i.member.displayName}, text: `Assunto: ${S[1]}\n${desc}`});
        if (r.reply) for (const p of split(r.reply)) await ch.send({content: p, allowedMentions: {parse: []}});
      } catch {}
    }
    return ch;
  }
  const ticketButtons = human => new ActionRowBuilder().addComponents(btn('dr:t-ok', 'Resolveu', ButtonStyle.Success, '👍'),
    ...(human ? [] : [btn('dr:t-human', 'Falar com humano', ButtonStyle.Primary, '🙋')]), btn('dr:t-close', 'Fechar', ButtonStyle.Danger, '🔒'));

  async function closeTicket(ch, by, how) {
    const t = st.tickets[ch.id]; if (!t || t.status === 'closed') return;
    t.status = 'closed'; t.closedAt = Date.now(); t.deleteAt = Date.now() + 24 * 3600e3; t.closedBy = by; t.how = how; save();
    await ch.permissionOverwrites.edit(t.user, {SendMessages: false}).catch(() => {});
    await ch.send({embeds: [new EmbedBuilder().setColor(GREEN).setAuthor(author()).setDescription(`🔒 Ticket fechado ${how === 'ok' ? 'como resolvido 👍' : ''}. Obrigada! Este canal some em 24 horas.\nPrecisou de novo? Abra outro em #suporte.`)]}).catch(() => {});
    let summary = '';
    try {
      const msgs = [...(await ch.messages.fetch({limit: 60})).values()].reverse().filter(m => m.content).map(m => `${m.author.bot ? 'Drippy' : m.author.username}: ${m.content.slice(0, 300)}`).join('\n');
      summary = (await brain('/chat', {kind: 'summary', user: {id: 'sys', name: 'sistema'}, text: msgs.slice(-6000) || t.desc})).reply || '';
    } catch {}
    t.summary = summary.slice(0, 600); save();
    const S = SUBJECTS.find(s => s[0] === t.subject) || SUBJECTS[4];
    const log = getGuild().channels.cache.get(st.channels['tickets-log']);
    await log?.send({embeds: [new EmbedBuilder().setColor(how === 'ok' ? GREEN : 0xa79fae).setTitle(`${S[2]} Ticket #${t.n} fechado`).setDescription(t.summary || t.desc || '(sem resumo)')
      .addFields({name: 'Pessoa', value: `<@${t.user}>`, inline: true}, {name: 'Assunto', value: S[1], inline: true}, {name: 'Resultado', value: how === 'ok' ? 'Resolvido' : 'Fechado', inline: true},
        {name: 'Duração', value: `${Math.max(1, Math.round((t.closedAt - t.at) / 60e3))} min · ${t.msgs || 0} mensagens`, inline: true}, {name: 'Atendido por', value: t.humanAt ? 'Equipe' : 'Drippy (IA)', inline: true}).setTimestamp()], allowedMentions: {parse: []}}).catch(() => {});
  }
  setInterval(async () => {
    const g = getGuild(); if (!g) return;
    for (const [id, t] of Object.entries(st.tickets)) if (t.deleteAt && t.deleteAt < Date.now()) { await g.channels.cache.get(id)?.delete('Ticket fechado há 24h').catch(() => {}); delete st.tickets[id]; save(); }
    for (const [id, t] of Object.entries(st.threads)) if (t.at < Date.now() - 7 * 864e5) { delete st.threads[id]; save(); }
  }, 600e3).unref();

  // ---------- interactions ----------
  async function onInteraction(i) {
    if (!i.guild || i.guild.id !== getGuild()?.id) return;
    try {
      if (i.isChatInputCommand()) {
        if (i.commandName === 'ticket') return i.reply({...EPH, content: 'Sobre o que é o ticket?', components: [subjectMenu()]});
        if (i.commandName === 'duvida') { const th = await openThread(i); return i.reply({...EPH, content: `Pronto! Te espero em <#${th.id}>`}); }
        if (i.commandName === 'aviso') {
          const u = i.options.getUser('pessoa'), why = i.options.getString('motivo');
          await u.send({embeds: [new EmbedBuilder().setColor(GOLD).setTitle('⚠️ Aviso da moderação do Kukylink').setDescription(why)]}).catch(() => {});
          await modLog(`⚠️ <@${i.user.id}> deu um aviso para <@${u.id}>: ${why}`);
          return i.reply({...EPH, content: `Aviso enviado para ${u.username}.`});
        }
        if (i.commandName === 'silenciar') {
          const u = i.options.getMember('pessoa'), min = i.options.getInteger('minutos'), why = i.options.getString('motivo') || 'sem motivo';
          await u.timeout(min * 60e3, why);
          await modLog(`🔇 <@${i.user.id}> silenciou <@${u.id}> por ${min} min: ${why}`);
          return i.reply({...EPH, content: `${u.displayName} silenciado por ${min} minutos.`});
        }
        if (i.commandName === 'limpar') {
          const n = i.options.getInteger('quantidade'); const del = await i.channel.bulkDelete(n, true);
          await modLog(`🧹 <@${i.user.id}> apagou ${del.size} mensagens em <#${i.channel.id}>`);
          return i.reply({...EPH, content: `Apaguei ${del.size} mensagens.`});
        }
      }
      if (i.isButton()) {
        const id = i.customId;
        if (id === 'dr:verify') {
          const has = i.member.roles.cache.has(st.roles.Membro);
          if (!has) await i.member.roles.add(st.roles.Membro, 'Aceitou as regras');
          return i.reply({...EPH, content: has ? 'Você já tinha aceitado. Tudo liberado! 🧡' : `Obrigada! O servidor está liberado. Vem falar comigo em <#${st.channels['fale-com-a-drippy']}>`});
        }
        if (id === 'dr:updrole') {
          const r = st.roles['Avisos de atualização'], has = i.member.roles.cache.has(r);
          await (has ? i.member.roles.remove(r) : i.member.roles.add(r));
          return i.reply({...EPH, content: has ? 'Pronto, não vou mais te marcar nas atualizações.' : 'Combinado! Te marco sempre que sair uma atualização importante. 🔔'});
        }
        if (id === 'dr:duvida') { const th = await openThread(i); return i.reply({...EPH, content: `Pronto! Te espero em <#${th.id}>`}); }
        if (id === 'dr:ticket') {
          const open = Object.entries(st.tickets).find(([, t]) => t.user === i.user.id && t.status !== 'closed');
          if (open) return i.reply({...EPH, content: `Você já tem um ticket aberto: <#${open[0]}>`});
          return i.reply({...EPH, content: 'Sobre o que é o ticket?', components: [subjectMenu()]});
        }
        const t = st.tickets[i.channel.id];
        if (t && id === 'dr:t-human') {
          if (t.status === 'human') return i.reply({...EPH, content: 'A equipe já foi chamada. Já já alguém aparece! 🙋'});
          t.status = 'human'; t.humanAt = Date.now(); save();
          await i.reply({content: `🙋 Chamei a equipe: <@&${st.roles.Equipe}>. Enquanto isso, eu fico quietinha aqui.`, allowedMentions: {roles: [st.roles.Equipe]}});
          return i.message.edit({components: [ticketButtons(true)]}).catch(() => {});
        }
        if (t && (id === 'dr:t-close' || id === 'dr:t-ok')) {
          const staff = i.member.roles.cache.has(st.roles.Equipe) || i.member.roles.cache.has(st.roles.Moderador);
          if (i.user.id !== t.user && !staff) return i.reply({...EPH, content: 'Só quem abriu o ticket ou a equipe pode fechar.'});
          await i.deferUpdate(); return closeTicket(i.channel, i.user.id, id === 'dr:t-ok' ? 'ok' : 'close');
        }
      }
      if (i.isStringSelectMenu() && i.customId === 'dr:subject') {
        const s = i.values[0];
        const modal = new ModalBuilder().setCustomId('dr:tmodal:' + s).setTitle('Abrir ticket').addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('desc').setLabel('O que está acontecendo?').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
            .setPlaceholder(s === 'pagamento' ? 'Plano, valor e o número do pedido (KL...). Nunca dados de cartão.' : 'Conte com detalhes. Nunca mande senha ou código.')),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('email').setLabel('E-mail da sua conta Kukylink (opcional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(120)));
        return i.showModal(modal);
      }
      if (i.isModalSubmit() && i.customId.startsWith('dr:tmodal:')) {
        await i.deferReply(EPH);
        const ch = await openTicket(i, i.customId.split(':')[2], i.fields.getTextInputValue('desc'), i.fields.getTextInputValue('email'));
        return i.editReply({content: `Ticket aberto: <#${ch.id}> 🎫`});
      }
    } catch (e) {
      console.error('interaction', e.message);
      const r = {...EPH, content: 'Algo deu errado aqui. Tenta de novo, ou chama a equipe.'};
      (i.deferred || i.replied ? i.followUp(r) : i.reply(r)).catch(() => {});
    }
  }
  const subjectMenu = () => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('dr:subject').setPlaceholder('Escolha o assunto')
    .addOptions(SUBJECTS.map(([value, label, emoji]) => ({value, label, emoji}))));

  async function onMemberAdd(m) {
    if (m.guild.id !== getGuild()?.id) return;
    const ch = m.guild.channels.cache.get(st.channels['boas-vindas']);
    await ch?.send({content: `<@${m.id}>`, embeds: [new EmbedBuilder().setColor(ORANGE).setAuthor(author()).setDescription(`Que bom te ver por aqui, **${m.displayName}**! 🧡\nLeia as regras em <#${st.channels['regras']}> e toque em **Li e aceito** para liberar tudo. Depois vem dar um oi em <#${st.channels['fale-com-a-drippy']}>`)]}).catch(() => {});
  }

  // ---------- update cards ----------
  async function announce(b) {
    const g = getGuild(), ch = g?.channels.cache.get(st.channels['atualizações']);
    if (!ch) throw Object.assign(new Error('Canal de atualizações não existe: monte o servidor primeiro.'), {status: 409});
    if (st.announced === b.version) return {skipped: true};
    const items = (b.items || []).slice(0, 8).map(x => `• ${String(x).slice(0, 200)}`).join('\n');
    const fixes = (b.fixes || []).slice(0, 8).map(x => `• ${String(x).slice(0, 160)}`).join('\n');
    const e = new EmbedBuilder().setColor(ORANGE).setAuthor(author()).setTitle(`🚀 Kukylink v${b.version}: ${String(b.title || 'Atualização').slice(0, 180)}`)
      .setDescription(`${b.phrase ? `*${String(b.phrase).slice(0, 300)}*\n\n` : ''}${items || ''}`.slice(0, 3900)).setTimestamp().setFooter({text: 'Atualizou sozinho: o app dos computadores se atualiza em poucos minutos'});
    if (b.forWho) e.addFields({name: '👤 Para quem usa', value: String(b.forWho).slice(0, 1000)});
    if (fixes) e.addFields({name: '🔧 Também corrigimos', value: fixes.slice(0, 1000)});
    const row = new ActionRowBuilder().addComponents(linkBtn('Ver no site', site() + '/novidades#v' + b.version, '📰'));
    if (/^https:\/\/github\.com\//.test(String(b.url || ''))) row.addComponents(linkBtn('Código', b.url, '💻'));
    const role = st.roles['Avisos de atualização'];
    await ch.send({content: role ? `<@&${role}>` : undefined, embeds: [e], components: [row], allowedMentions: {roles: role ? [role] : []}});
    st.announced = b.version; save();
    return {ok: true};
  }

  // ---------- version in the updates channel name ----------
  // Discord allows 2 renames per channel every 10 minutes: one rename per version, never retried in a loop.
  let lastRename = 0;
  async function versionChannel(v) {
    if (!/^\d+\.\d+\.\d+$/.test(String(v))) throw Object.assign(new Error('Versão inválida.'), {status: 400});
    const ch = getGuild()?.channels.cache.get(st.channels['atualizações']);
    if (!ch) throw Object.assign(new Error('Canal de atualizações não existe: monte o servidor primeiro.'), {status: 409});
    // Discord drops dots from channel names (3.17.0 would become v3170), so the version uses hyphens
    const name = `atualizações-v${String(v).replace(/\./g, '-')}`;
    if (ch.name === name) return {ok: true, name: ch.name, same: true};
    if (Date.now() - lastRename < 330e3) return {wait: true};
    lastRename = Date.now();
    await ch.setName(name, 'Drippy: nova versão do Kukylink');
    return {ok: true, name: ch.name};
  }

  // ---------- plan roles ----------
  async function roles(b) {
    const g = getGuild(); if (!g || !st.roles.Pro) return {skipped: true};
    const m = await g.members.fetch(String(b.user)).catch(() => null); if (!m) return {skipped: true};
    for (const [name, on] of [['Pro', !!b.pro && !b.infinito], ['Infinito', !!b.infinito]]) {
      const r = st.roles[name]; if (!r) continue;
      if (on && !m.roles.cache.has(r)) await m.roles.add(r, 'Plano no Kukylink'); else if (!on && m.roles.cache.has(r)) await m.roles.remove(r, 'Plano no Kukylink');
    }
    return {ok: true};
  }

  // ---------- staff replies from the site ----------
  const tickets = () => Object.entries(st.tickets).map(([id, t]) => ({id, ...t})).sort((a, b) => b.at - a.at);
  async function reply(id, b) {
    const t = st.tickets[id]; const ch = getGuild()?.channels.cache.get(id);
    if (!t || !ch) throw Object.assign(new Error('Ticket não encontrado.'), {status: 404});
    if (b.action === 'close') { await closeTicket(ch, 'site', 'close'); return {ok: true}; }
    if (b.action === 'ai' || b.action === 'human') { t.status = b.action; save(); await ch.send({embeds: [new EmbedBuilder().setColor(0xa79fae).setDescription(b.action === 'ai' ? ' A Drippy voltou a responder neste ticket.' : '🙋 A equipe assumiu este ticket.')]}); return {ok: true}; }
    const text = String(b.text || '').trim().slice(0, 1800); if (!text) throw Object.assign(new Error('Mensagem vazia.'), {status: 400});
    if (t.status === 'ai') { t.status = 'human'; t.humanAt = Date.now(); }
    save();
    await ch.send({content: `<@${t.user}>`, embeds: [new EmbedBuilder().setColor(0x5ff3ff).setAuthor({name: 'Equipe Kukylink'}).setDescription(text)], allowedMentions: {users: [t.user]}});
    return {ok: true};
  }

  const info = () => ({channels: Object.keys(st.channels).length, invite: st.invite || null, announced: st.announced || null, openTickets: Object.values(st.tickets).filter(t => t.status !== 'closed').length, ready: !!st.channels['regras']});
  return {onMessage, onInteraction, onMemberAdd, setup, announce, versionChannel, roles, tickets, reply, info};
}
