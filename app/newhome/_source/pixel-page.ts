import { dispatchGames } from '@/lib/dispatch-draft';
import type { HtmlDocumentSource } from '@/lib/render-html-document';

const assets = '/pixel-guild/';
const icon = (name: string) => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="${assets}icons.svg#${name}"></use></svg>`;

const destinations = [
  ['street', '街区', '#street'], ['members', '公会成员', '/peiwanList'],
  ['plaza', '社区广场', '#plaza'], ['shop', '商城', '/profile/point-shop'],
  ['orders', '订单', '/console?tab=orders'], ['messages', '消息', '/console?tab=messages'],
  ['profile', '个人主页', '/profile'],
] as const;

function navLinks(position: 'header' | 'dock') {
  return destinations.filter(([id]) => position === 'header' || (id !== 'orders' && id !== 'messages')).map(
    ([id, label, url]) => `<a href="${url}" class="nav-${id}" ${id === 'street' ? 'aria-current="location"' : ''}>${icon(id)}<span>${label}</span></a>`,
  ).join('');
}

function board(kind: 'boss' | 'companion', label: string) {
  const mark = kind === 'boss' ? 'icon-crown' : 'icon-pad';
  const slots = [1, 2, 3].map(rank => `<li class="rank rank-${rank}">
    <div class="portrait"><img src="${assets}${kind}-${rank}.webp" alt="" decoding="async"></div>
    <img class="medal" src="${assets}medal-${rank}.webp" alt="第${rank}名">
    <button type="button" class="nameplate" data-name disabled>—</button>
  </li>`).join('');
  return `<section class="board ${kind}" data-board="${kind}" aria-labelledby="${kind}-title">
    <h2 id="${kind}-title"><img src="${assets}${mark}.webp" alt="">${label}</h2>
    <ol class="podium">${slots}</ol><small class="availability" hidden>榜单更新中</small>
  </section>`;
}

const orderCard = `<form id="order" class="order-card" action="/newhome/order" method="post">
  <h2><img src="${assets}icon-pad.webp" alt="">点单</h2>
  <select name="game" aria-label="选择游戏" required><option value="">选择游戏</option>
    ${dispatchGames.map(game => `<option>${game}</option>`).join('')}</select>
  <textarea name="requirement" rows="2" maxlength="500" required aria-label="填写需求" placeholder="填写需求"></textarea>
  <button class="gold" type="submit">进入点单确认</button>
  <a class="support" href="/console?tab=messages">${icon('support')}联系客服</a>
</form>`;

const gallery = [
  ['plaza-game', '像素游戏地图'], ['plaza-desk', '游戏桌面'], ['plaza-lounge', '游戏休息室'],
].map(([name, alt]) => `<a class="print" data-art href="${assets}${name}.webp"><img src="${assets}${name}.webp" alt="${alt}" decoding="async"></a>`).join('');

export const pixelPage: HtmlDocumentSource = {
  htmlAttributes: { lang: 'zh-CN' },
  headHtml: `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <meta name="robots" content="noindex,nofollow"><meta name="theme-color" content="#fff3e8">
    <title>点了么娱乐公会</title><link rel="icon" href="/favicon.ico">
    <link rel="stylesheet" href="/pixel-guild/guild.css"><script src="/pixel-guild/guild.js" defer></script>`,
  bodyHtml: `<main class="story"><div class="stage">
    <header class="topbar"><a class="brand" href="#street"><img src="/DLMLOGO.png" alt=""><b>DLMCLUB</b></a>
      <nav>${navLinks('header')}</nav></header>
    <div class="window"><div class="track">
      <section id="street" class="scene street" aria-labelledby="guild-title"><div class="street-content">
        <div class="intro"><div class="title"><h1 id="guild-title">点了么娱乐公会</h1><p>欧服陪玩社区</p></div>
        <div class="periods" role="group" aria-label="日榜、周榜、月榜">
          ${(['日榜', '周榜', '月榜'] as const).map((p, i) => `<button type="button" data-period="${['day','week','month'][i]}" aria-pressed="${i === 0}">${p}</button>`).join('')}
        </div></div>
        <div class="exhibits">${board('boss', '老板榜')}${board('companion', '陪玩榜')}${orderCard}</div>
      </div><img class="promenade" src="${assets}promenade.webp" alt=""></section>
      <section id="plaza" class="scene plaza" aria-labelledby="plaza-title"><div class="plaza-content">
        <h2 id="plaza-title">社区广场 ${icon('plaza')}</h2><div class="gallery">${gallery}</div>
      </div><img class="promenade" src="${assets}promenade.webp" alt=""></section>
    </div></div>
    <nav class="dock">${navLinks('dock')}</nav>
  </div></main>
  <dialog id="art-view"><button type="button" aria-label="关闭">${icon('close')}</button><img alt=""><strong hidden></strong></dialog>`,
};
