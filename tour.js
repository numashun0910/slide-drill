import { icon } from './icons.js';
import { currentLang, langChosen, setLang } from './i18n.js';
// First-visit tour: seven steps that light up the parts of the home screen a new visitor needs.
// It starts once on the first visit to the home screen, and again from the "?" button at any time.
// The texts are Japanese; i18n.js translates them like the rest of the page.

const DONE_KEY = 'mcq-tour-done';

const STEPS = [
  {
    title: 'Mr.MCQuuu へようこそ',
    body: '授業のスライドから、テスト対策の問題集を作るアプリです。使い方を7ステップで紹介します（1分ほど）。',
  },
  {
    target: '#drop',
    title: '授業のファイルをここに入れる',
    body: 'PDF・PowerPoint（.pptx / .ppt）・Word（.docx / .doc）・画像に対応しています。1つの授業や章のファイルをまとめて入れると、1つの問題集になります。',
    note: '古い .ppt / .doc は文字だけを読みます。図や写真も使いたいときと、Keynote・Pages のファイルは、PDF に書き出してから入れてください。',
  },
  {
    target: '#drop-past',
    title: '試験の情報があれば、こちらへ（任意）',
    body: '過去問や、試験範囲・形式がわかるもの（黒板の写真、シラバスなど）を入れると、範囲外の章を外し、形式と配点に合わせて問題を作ります。',
    note: '過去問の中身は古いこともあるので、「中身からも作る？」は「作らない」のままがおすすめです。',
  },
  {
    target: '#opts > summary',
    title: '作り方を選ぶ',
    body: '問題の種類（選択式・正誤・記述）とその割合、問題文の言語や訳を選べます。そのままでも作れます。',
  },
  {
    target: '#go',
    title: '「問題を作る」を押す',
    body: '資料が多いと数分かかります。待っている間は、ほかのことをしていて大丈夫です。',
    note: 'このタブは閉じず、ネットにつないだままにしてください。問題を作るにはログイン（無料）が必要です。',
  },
  {
    target: '.lib-head',
    title: '解いて、まちがえた所を復習',
    body: 'できた問題集はここに並びます。答えるとすぐに正誤と解説、スライドの該当箇所が出て、まちがえた問題は自動で復習に回ります。正解でもまぐれだと思ったら「自信がない」を押すと、復習に入ります。',
    note: '問題集はこのブラウザの中にだけ保存されます。別のスマホや PC には移りません。',
  },
  {
    target: '#tour-help',
    title: 'いつでもここから見返せます',
    body: '問題は AI が作るので、気になる問題は該当スライドで確かめてください。使い方を忘れたら、この ? ボタンを押してください。',
    last: true,
  },
];

let root = null, idx = 0, raf = 0, opener = null;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = () => window.innerWidth < 640;

function done() {
  try { return localStorage.getItem(DONE_KEY) === '1'; } catch (e) { return true; }
}
function markDone() {
  try { localStorage.setItem(DONE_KEY, '1'); } catch (e) { /* private mode: the tour may show again */ }
}

// Called after the home screen is drawn: starts the tour on the first visit only.
let offered = false;
export function maybeStartTour() {
  if (offered || root || done()) return;
  offered = true;
  setTimeout(async () => {
    if ((location.hash || '#/').replace(/^#\/?/, '') !== '') { offered = false; return; }
    // A first visitor picks the language first, so the tour is in a language they can read.
    if (!langChosen()) { await pickLanguage(); await new Promise(r => setTimeout(r, 300)); }
    startTour();
  }, 700);
}

// The first screen: choose the main language. Each choice is written in its own language.
const LANG_CHOICES = [
  ['ja', '日本語', 'Japanese'], ['en', 'English', 'English'], ['ms', 'Bahasa Melayu', 'Malay'], ['zh', '中文（简体）', 'Chinese (Simplified)'],
];
function pickLanguage() {
  return new Promise(resolve => {
    const guess = currentLang();
    const box = document.createElement('div');
    box.className = 'tour on centered lang-pick';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'lang-pick-h');
    box.dataset.noi18n = '';
    box.innerHTML = `<div class="tour-spot" aria-hidden="true"></div>
      <div class="tour-card enter">
        <p class="tour-step">Mr.MCQuuu</p>
        <h2 id="lang-pick-h">言語を選んでください<br>Choose your language</h2>
        <p class="tour-body lang-sub">Pilih bahasa · 选择语言</p>
        <div class="lang-list">${LANG_CHOICES.map(([k, name, en]) => `<button type="button" class="lang-opt${k === guess ? ' is-guess' : ''}" data-pick="${k}" lang="${k === 'zh' ? 'zh-Hans' : k}"><b>${name}</b>${name !== en ? `<span lang="en">${en}</span>` : ''}${icon('chevRight')}</button>`).join('')}</div>
        <p class="hint lang-later"><span>あとで右上から変えられます · You can change it later at the top right.</span></p>
      </div>`;
    const spot = box.querySelector('.tour-spot');
    Object.assign(spot.style, { top: '50%', left: '50%', width: '0px', height: '0px' });
    document.body.appendChild(box);
    document.body.classList.add('touring');
    const btns = [...box.querySelectorAll('.lang-opt')];
    const keep = e => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const i = btns.indexOf(document.activeElement);
        btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const i = btns.indexOf(document.activeElement);
        btns[(i + (e.key === 'ArrowUp' ? -1 : 1) + btns.length) % btns.length].focus();
      }
      e.stopPropagation();
    };
    document.addEventListener('keydown', keep, true);
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      document.removeEventListener('keydown', keep, true);
      document.body.classList.remove('touring');
      box.remove();
      setLang(b.dataset.pick);
      resolve();
    });
    (box.querySelector('.is-guess') || btns[0]).focus({ preventScroll: true });
  });
}

export async function startTour() {
  if (root) return;
  opener = document.activeElement;
  if ((location.hash || '#/').replace(/^#\/?/, '') !== '') location.hash = '#/';
  // Wait for the home screen.
  for (let t = 0; t < 40 && !document.querySelector('.hero'); t++) await new Promise(r => setTimeout(r, 50));
  root = document.createElement('div');
  root.className = 'tour';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'tour-h');
  root.innerHTML = `<div class="tour-spot" aria-hidden="true"></div><div class="tour-card" tabindex="-1"></div>`;
  document.body.appendChild(root);
  document.body.classList.add('touring');
  root.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', follow);
  window.addEventListener('scroll', follow, { passive: true });
  requestAnimationFrame(() => root && root.classList.add('on'));
  show(0);
}

function close() {
  if (!root) return;
  markDone();
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', follow);
  window.removeEventListener('scroll', follow);
  cancelAnimationFrame(raf);
  const r = root;
  root = null;
  r.classList.remove('on');
  document.body.classList.remove('touring', 'tour-at-help');
  setTimeout(() => r.remove(), reduced() ? 0 : 250);
  const back = document.getElementById('tour-help') || opener;
  back && back.focus && back.focus({ preventScroll: true });
}

function targetOf(step) {
  if (!step.target) return null;
  const el = document.querySelector(step.target);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width && r.height ? el : null;
}

function show(k) {
  idx = Math.max(0, Math.min(STEPS.length - 1, k));
  const step = STEPS[idx];
  const card = root.querySelector('.tour-card');
  const n = STEPS.length;
  card.innerHTML = `
    <div class="tour-prog" aria-hidden="true">${STEPS.map((_, i) => `<i class="${i <= idx ? 'on' : ''}"></i>`).join('')}</div>
    <p class="tour-step" data-noi18n>STEP ${idx + 1} / ${n}</p>
    <h2 id="tour-h">${esc(step.title)}</h2>
    <p class="tour-body">${esc(step.body)}</p>
    ${step.note ? `<p class="tour-note">${icon('alert')}<span>${esc(step.note)}</span></p>` : ''}
    <div class="tour-btns">
      ${step.last ? '' : '<button type="button" class="link tour-skip" data-tour="skip">スキップ</button>'}
      <span class="tour-gap"></span>
      ${idx > 0 ? '<button type="button" class="btn ghost" data-tour="back">戻る</button>' : ''}
      <button type="button" class="btn" data-tour="next">${step.last ? 'はじめる' : '次へ'}</button>
    </div>`;
  card.classList.remove('enter');
  void card.offsetWidth;
  card.classList.add('enter');
  const el = targetOf(step);
  root.classList.toggle('centered', !el);
  document.body.classList.toggle('tour-at-help', step.target === '#tour-help');
  root.classList.add('moving');
  setTimeout(() => root && root.classList.remove('moving'), 450);
  if (el) {
    const r = el.getBoundingClientRect();
    const bar = document.querySelector('.topbar');
    const head = (bar && getComputedStyle(bar).position !== 'static' ? bar.offsetHeight : 0) + 20;
    // Near the top, so that the card fits below it.
    const y = r.top + scrollY - head;
    if (Math.abs(y - scrollY) > 4 && el.id !== 'tour-help') scrollTo({ top: Math.max(0, y), behavior: reduced() ? 'auto' : 'smooth' });
  }
  place();
  card.querySelector('[data-tour="next"]').focus({ preventScroll: true });
}

function follow() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(place);
}

// Puts the light on the current part and the card next to it.
function place() {
  if (!root) return;
  const step = STEPS[idx];
  const spot = root.querySelector('.tour-spot');
  const card = root.querySelector('.tour-card');
  const el = targetOf(step);
  const W = innerWidth, H = innerHeight, pad = 8, gap = 14, m = 16;
  if (!el) {
    Object.assign(spot.style, { top: `${H / 2}px`, left: `${W / 2}px`, width: '0px', height: '0px' });
    Object.assign(card.style, { top: '', left: '', bottom: '' });
    return;
  }
  const r = el.getBoundingClientRect();
  const box = { top: r.top - pad, left: r.left - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
  Object.assign(spot.style, { top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, height: `${box.height}px` });
  if (narrow()) {
    // A sheet at the bottom of the screen, or at the top when the part is low on the screen.
    Object.assign(card.style, { top: '', left: '', bottom: '' });
    root.classList.toggle('sheet-top', box.top + box.height > H - card.offsetHeight - 24);
    return;
  }
  root.classList.remove('sheet-top');
  const cw = card.offsetWidth, ch = card.offsetHeight;
  let top = box.top + box.height + gap;
  if (top + ch > H - m) top = box.top - gap - ch; // above
  if (top < m) top = Math.min(H - ch - m, Math.max(m, box.top + box.height / 2 - ch / 2)); // beside, centred
  let left = Math.min(W - cw - m, Math.max(m, box.left));
  // When the card would cover the part, move it to the side with more room.
  if (top < box.top + box.height && top + ch > box.top) {
    left = box.left + box.width + gap + cw < W - m ? box.left + box.width + gap : Math.max(m, box.left - gap - cw);
  }
  Object.assign(card.style, { top: `${Math.round(top)}px`, left: `${Math.round(left)}px`, bottom: 'auto' });
}

function onClick(e) {
  const b = e.target.closest('[data-tour]');
  if (!b) return;
  const a = b.dataset.tour;
  if (a === 'skip') close();
  else if (a === 'back') show(idx - 1);
  else if (a === 'next') idx === STEPS.length - 1 ? close() : show(idx + 1);
}

function onKey(e) {
  if (!root) return;
  const k = e.key;
  if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
  if (k === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); idx === STEPS.length - 1 ? close() : show(idx + 1); return; }
  if (k === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); if (idx > 0) show(idx - 1); return; }
  if (k === 'Tab') {
    // Keep the focus inside the card.
    const f = [...root.querySelectorAll('button')];
    if (!f.length) return;
    const i = f.indexOf(document.activeElement);
    e.preventDefault();
    f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    return;
  }
  // Other keys must not reach the page behind (study shortcuts).
  if (!['Enter', ' '].includes(k)) e.stopPropagation();
}

// The "?" button in the corner: hidden while answering questions, where it could cover the buttons.
export function initHelpButton() {
  const b = document.getElementById('tour-help');
  if (!b) return;
  b.addEventListener('click', () => startTour());
  const sync = () => { b.hidden = /^#\/play/.test(location.hash); };
  window.addEventListener('hashchange', sync);
  sync();
}
