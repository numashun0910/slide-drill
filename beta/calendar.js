// A small month calendar that opens under a button, for picking an exam date.
// openCalendar(anchor, {value, lang, onPick}) — onPick receives "YYYY-MM-DD", or null for "clear".

import { dayKey, fromKey } from './plan.js';
import { icon } from './icons.js';

let open = null;

export function closeCalendar() {
  if (!open) return;
  document.removeEventListener('pointerdown', open.outside, true);
  document.removeEventListener('keydown', open.key, true);
  window.removeEventListener('resize', open.place);
  open.el.remove();
  open.anchor.setAttribute('aria-expanded', 'false');
  open.anchor.focus({ preventScroll: true });
  open = null;
}

export function openCalendar(anchor, { value, lang = 'ja', onPick }) {
  if (open) { const same = open.anchor === anchor; closeCalendar(); if (same) return; }
  const today = dayKey();
  const start = value || today;
  let month = fromKey(start); month.setDate(1);
  let focus = start;
  const el = document.createElement('div');
  el.className = 'cal';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', '試験日を選ぶ');
  el.dataset.noi18n = '';
  document.body.appendChild(el);

  const loc = { ja: 'ja-JP', en: 'en-GB', ms: 'ms-MY', zh: 'zh-CN' }[lang] || 'ja-JP';
  const title = new Intl.DateTimeFormat(loc, { year: 'numeric', month: 'long' });
  const wd = new Intl.DateTimeFormat(loc, { weekday: 'narrow' });
  const full = new Intl.DateTimeFormat(loc, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  const T = {
    ja: ['前の月', '次の月', '外す', '今日'], en: ['Previous month', 'Next month', 'Clear', 'Today'],
    ms: ['Bulan sebelum', 'Bulan seterusnya', 'Buang', 'Hari ini'], zh: ['上个月', '下个月', '清除', '今天'],
  }[lang] || ['前の月', '次の月', '外す', '今日'];

  const draw = () => {
    const y = month.getFullYear(), m = month.getMonth();
    const first = new Date(y, m, 1).getDay();
    const count = new Date(y, m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push('<span></span>');
    for (let d = 1; d <= count; d++) {
      const k = dayKey(new Date(y, m, d));
      const past = k < today;
      cells.push(`<button type="button" class="cal-d${k === today ? ' is-today' : ''}${k === value ? ' is-sel' : ''}" data-k="${k}" ${past ? 'disabled' : ''} tabindex="${k === focus ? 0 : -1}" aria-label="${full.format(new Date(y, m, d))}"${k === value ? ' aria-pressed="true"' : ''}>${d}</button>`);
    }
    const prevOff = new Date(y, m, 0) < fromKey(today); // no going back before this month
    el.innerHTML = `
      <div class="cal-head">
        <button type="button" class="cal-nav" data-nav="-1" aria-label="${T[0]}" ${prevOff ? 'disabled' : ''}>${icon('chevLeft')}</button>
        <b>${title.format(month)}</b>
        <button type="button" class="cal-nav" data-nav="1" aria-label="${T[1]}">${icon('chevRight')}</button>
      </div>
      <div class="cal-grid" role="grid">${[0, 1, 2, 3, 4, 5, 6].map(i => `<span class="cal-wd">${wd.format(new Date(2026, 10, 29 + i))}</span>`).join('')}${cells.join('')}</div>
      <div class="cal-foot">${value ? `<button type="button" class="link" data-clear>${T[2]}</button>` : '<span></span>'}<button type="button" class="link" data-today>${T[3]}</button></div>`;
  };
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    let top = r.bottom + 6 + scrollY;
    if (r.bottom + 6 + h > innerHeight && r.top - 6 - h > 0) top = r.top - 6 - h + scrollY;
    el.style.top = `${top}px`;
    el.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, r.left)) + scrollX}px`;
  };
  const focusDay = k => {
    const d = fromKey(k);
    if (d.getMonth() !== month.getMonth() || d.getFullYear() !== month.getFullYear()) { month = new Date(d.getFullYear(), d.getMonth(), 1); }
    focus = k; draw(); place();
    const b = el.querySelector(`[data-k="${k}"]`); b && b.focus();
  };
  el.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.nav) { month = new Date(month.getFullYear(), month.getMonth() + Number(b.dataset.nav), 1); draw(); place(); return; }
    if ('today' in b.dataset) { focusDay(today); return; }
    if ('clear' in b.dataset) { closeCalendar(); onPick(null); return; }
    if (b.dataset.k) { closeCalendar(); onPick(b.dataset.k); }
  });
  const key = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCalendar(); return; }
    const b = document.activeElement && document.activeElement.closest && document.activeElement.closest('.cal-d');
    if (!b || !el.contains(b)) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) {
      e.preventDefault(); e.stopPropagation();
      const d = fromKey(b.dataset.k); d.setDate(d.getDate() + step);
      const k = dayKey(d);
      if (k >= today) focusDay(k);
    }
  };
  const outside = e => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeCalendar(); };
  open = { el, anchor, outside, key, place };
  anchor.setAttribute('aria-expanded', 'true');
  draw(); place();
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', key, true);
  window.addEventListener('resize', place);
  const b = el.querySelector(`[data-k="${focus}"]`) || el.querySelector('.cal-d:not([disabled])');
  b && b.focus({ preventScroll: true });
}
