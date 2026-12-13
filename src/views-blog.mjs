// Oficina pages: list, post (full for Pro/Infinito/admin, preview for the rest) and the admin editor.
import {layout, esc, csrfField, adminTabs} from './views.mjs';
import * as B from './blog.mjs';

const LOCK = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const day = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d.split('-').reverse().join('/') : '';
const fileUrl = slug => name => `/oficina/arquivo/${slug}/${encodeURIComponent(name)}`;
const tags = p => p.tags.length ? `<span class="otags">${p.tags.map(t => `<span>${esc(t)}</span>`).join('')}</span>` : '';
const STATUS_LABEL = {rascunho: 'Rascunho', aprovado: 'Aprovado', publicado: 'Publicado', recusado: 'Recusado'};

const invite = user => user
  ? `<section class="card ofinvite">${LOCK}<div><h2>Exclusivo para Pro</h2><p>A Oficina é para quem é Pro ou Infinito: posts completos, arquivos para baixar e um canal só nosso no Discord. Bora editar junto?</p><a class="btn" href="/planos">Ver planos</a></div></section>`
  : `<section class="card ofinvite">${LOCK}<div><h2>Exclusivo para Pro</h2><p>Entre na sua conta para ler. A Oficina é para quem é Pro ou Infinito: posts completos, arquivos e um canal exclusivo no Discord.</p><div class="row"><a class="btn" href="/entrar?voltar=/oficina">Entrar</a><a class="btn ghost" href="/planos">Ver planos</a></div></div></section>`;

export function blogList({user, posts, canRead}) {
  const card = p => `<article class="ocard${canRead ? '' : ' locked'}"><a href="/oficina/${p.slug}">
${p.capa ? `<img class="ocover" src="${esc(fileUrl(p.slug)(p.capa))}" alt="" loading="lazy">` : '<span class="ocover none" aria-hidden="true">✂</span>'}
<span class="obody"><span class="ometa">${day(p.data)}${canRead ? '' : ` <span class="olock">${LOCK} Pro</span>`}</span><b>${esc(p.titulo || p.slug)}</b><span class="osum">${esc(p.resumo || '')}</span>${tags(p)}</span></a></article>`;
  return layout({title: 'Oficina', user, body: `<header class="ohead"><h1>Oficina</h1><p class="muted">Dicas de edição de vídeo, atalhos, fluxos com IA e arquivos para baixar. Feito com carinho para quem é Pro e Infinito.</p></header>
${canRead ? '' : invite(user)}
${posts.length ? `<div class="ogrid">${posts.map(card).join('')}</div>` : '<section class="card"><p class="muted">Ainda não tem post publicado. Volta logo que a gente está editando!</p></section>'}`});
}

export function blogPost({user, p, canRead}) {
  const ctx = {fileUrl: fileUrl(p.slug)};
  return layout({title: p.titulo || 'Oficina', user, body: `<article class="opost">
<p class="oback"><a href="/oficina">← Oficina</a></p>
<h1>${esc(p.titulo || p.slug)}</h1>
<p class="ometa">${day(p.data)} ${tags(p)}</p>
${p.capa ? `<img class="ocoverbig" src="${esc(ctx.fileUrl(p.capa))}" alt="">` : ''}
${canRead ? `<div class="oprose">${B.render(p.body, ctx)}</div>`
    : `<div class="oprose">${p.resumo ? `<p class="olead">${esc(p.resumo)}</p>` : ''}${B.firstParagraph(p.body, ctx)}</div><div class="ofade" aria-hidden="true"></div>${invite(user)}`}
</article>`});
}

export function adminBlog({user, csrf, posts, msg}) {
  const order = {rascunho: 0, aprovado: 1, recusado: 2, publicado: 3};
  const sorted = [...posts].sort((a, b) => order[a.status] - order[b.status]);
  return layout({title: 'Oficina', user: {...user, csrf}, wide: true, body: `${adminTabs('oficina')}<h1 class="pagetitle">Oficina</h1>
${msg ? `<p class="flash">${esc(msg)}</p>` : ''}
<p class="muted small">Posts em <code>${esc(B.BLOG_DIR)}</code>, anexos em <code>files/</code>. Envio de anexos pelo site ainda não existe: coloque os arquivos na pasta e cite como <code>![legenda](files/nome.jpg)</code> ou <code>[baixar](files/nome.zip)</code>.</p>
<section class="card"><h2>Novo post</h2><form method="post" action="/admin/oficina/novo" class="row">${csrfField(csrf)}<input name="titulo" placeholder="Título" maxlength="140" required><button class="btn sm">Criar rascunho</button></form></section>
<section class="card"><h2>Todos os posts</h2>${sorted.length ? `<table><tr><th>Título</th><th>Situação</th><th>Data</th><th></th></tr>${sorted.map(p => `<tr><td><b>${esc(p.titulo || p.slug)}</b><br><span class="muted small">${esc(p.slug)}</span></td><td><span class="badge ${p.status === 'publicado' ? 'yes' : p.status === 'recusado' ? 'err' : ''}">${STATUS_LABEL[p.status]}</span>${p.motivo && p.status === 'recusado' ? `<br><span class="muted small">${esc(p.motivo)}</span>` : ''}</td><td>${day(p.data)}</td><td><a class="btn sm ghost" href="/admin/oficina/${p.slug}">Abrir</a></td></tr>`).join('')}</table>` : '<p class="muted">Nenhum post ainda.</p>'}</section>`});
}

export function adminBlogEdit({user, csrf, p, msg}) {
  const ctx = {fileUrl: fileUrl(p.slug)}, a = path => `/admin/oficina/${p.slug}/${path}`;
  return layout({title: 'Oficina: ' + (p.titulo || p.slug), user: {...user, csrf}, wide: true, body: `${adminTabs('oficina')}
<p class="oback"><a href="/admin/oficina">← Todos os posts</a></p>
<h1 class="pagetitle">${esc(p.titulo || p.slug)} <span class="badge ${p.status === 'publicado' ? 'yes' : p.status === 'recusado' ? 'err' : ''}">${STATUS_LABEL[p.status]}</span></h1>
${msg ? `<p class="flash">${esc(msg)}</p>` : ''}
${p.status === 'recusado' && p.motivo ? `<p class="muted">Motivo da recusa: ${esc(p.motivo)}</p>` : ''}
<div class="oadmin"><section class="card"><h2>Editar</h2><form method="post" action="${a('salvar')}" class="form">${csrfField(csrf)}
<label>Título<input name="titulo" value="${esc(p.titulo || '')}" maxlength="140" required></label>
<label>Resumo<input name="resumo" value="${esc(p.resumo || '')}" maxlength="300"></label>
<label>Tags <small>separadas por vírgula</small><input name="tags" value="${esc(p.tags.join(', '))}" maxlength="200"></label>
<label>Capa <small>nome do arquivo em files/ (opcional)</small><input name="capa" value="${esc(p.capa || '')}" maxlength="120"></label>
<label>Texto <small>## título, - lista, **negrito**, *itálico*, \`código\`, [link](https://...), ![imagem](files/x.jpg)</small><textarea name="corpo" rows="18">${esc(p.body)}</textarea></label>
<button class="btn">Salvar</button></form>
<div class="row oacts">${p.status !== 'publicado' ? `<form method="post" action="${a('publicar')}">${csrfField(csrf)}<button class="btn">Aprovar e publicar</button></form>` : `<form method="post" action="${a('rascunho')}">${csrfField(csrf)}<button class="btn ghost">Tirar do ar (voltar a rascunho)</button></form>`}
${p.status !== 'recusado' ? `<form method="post" action="${a('recusar')}" class="row">${csrfField(csrf)}<input name="motivo" placeholder="Motivo da recusa" maxlength="200" required><button class="btn danger">Recusar</button></form>` : ''}</div></section>
<section class="card"><h2>Prévia</h2><article class="opost"><h1>${esc(p.titulo || '')}</h1>${p.resumo ? `<p class="olead">${esc(p.resumo)}</p>` : ''}<div class="oprose">${B.render(p.body, ctx)}</div></article></section></div>`});
}
