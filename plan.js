// Exam dates, countdowns, how far along a deck is, and a day-by-day study plan up to the exam.
// The plan is worked out again from the current state every time it is shown, so it adapts to what was
// actually done: unanswered questions are spread over the first days (most important first), misses are
// reviewed the next day, the last days are for checks (a mixed test, a true/false quick quiz, all the
// key points), and the exam morning is a light warm-up.

const DAY = 864e5;

// A date as "YYYY-MM-DD" in local time.
export function dayKey(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(key, n) {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

// Whole days from today to the exam: 0 on the day itself, negative once it has passed.
export function daysUntil(examKey, now = new Date()) {
  if (!examKey) return null;
  return Math.round((fromKey(examKey) - fromKey(dayKey(now))) / DAY);
}

export function countdownLabel(n) {
  if (n == null) return '';
  return n > 0 ? `残り${n}日` : n === 0 ? '今日' : '終了';
}

// mastered: answered, and the latest answer was right without being a weak spot.
export function progressOf(questions, stats, isWeak, now = Date.now()) {
  const qs = questions.filter(q => !q.hidden);
  let answered = 0, mastered = 0, weak = 0, due = 0;
  for (const q of qs) {
    const s = stats[q.id];
    if (!s || !s.n) continue;
    answered++;
    if (isWeak(s)) weak++;
    else if (s.last === 'c') mastered++;
    if (s.due <= now) due++;
  }
  const total = qs.length;
  return { total, answered, mastered, weak, due, fresh: total - answered, pct: total ? Math.round(mastered / total * 100) : 0 };
}

/**
 * The plan from today to the exam: [{key, when, tasks: [{kind, n}]}], where when is 'day' or 'morning'.
 * kinds: new (unanswered, most important first), review (weak spots and questions due), mock (a mixed
 * test), tf (a true/false quick quiz; multiple-choice when the deck has none), core (all ★★★), morning.
 */
export function buildPlan(p, left, opts = {}) {
  if (left == null || left < 0) return [];
  const today = opts.today || dayKey();
  const total = p.total, tf = opts.tfCount || 0;
  const days = [];
  let fresh = p.fresh;
  // Days for learning the unanswered questions: about 60% of the time, at least one.
  const learn = !fresh ? 0 : left <= 2 ? Math.max(1, left) : Math.max(1, Math.round(left * 0.6));
  let reviewsLeft = p.weak + p.due; // known now; later days add the new misses
  for (let i = 0; i < left; i++) {
    const tasks = [];
    if (i < learn && fresh) {
      const n = Math.ceil(fresh / (learn - i));
      tasks.push({ kind: 'new', n });
      fresh -= n;
    }
    if (i === 0 ? reviewsLeft > 0 : true) tasks.push({ kind: 'review', n: i === 0 ? reviewsLeft : null });
    const last = i === left - 1;
    if (i >= learn && !last) tasks.push((i - learn) % 2 === 0 ? { kind: 'mock', n: Math.min(20, total) } : { kind: 'tf', n: Math.min(15, tf || total) });
    if (last && left >= 3) tasks.push({ kind: 'core', n: opts.coreCount || null });
    if (!tasks.length) tasks.push({ kind: 'mock', n: Math.min(20, total) });
    days.push({ key: addDays(today, i), when: 'day', tasks });
    reviewsLeft = 0;
  }
  days.push({ key: addDays(today, left), when: 'morning', tasks: [{ kind: 'morning', n: null }] });
  return days;
}

// Which questions a plan task asks for right now. pick(list) shuffles.
export function idsForTask(kind, n, questions, stats, isWeak, shuffle, now = Date.now()) {
  const qs = questions.filter(q => !q.hidden);
  const byPri = list => list.slice().sort((a, b) => b.p - a.p || a.src - b.src || (a.loc ?? 0) - (b.loc ?? 0));
  const st = q => stats[q.id];
  const weakOrDue = q => { const s = st(q); return !!s && s.n > 0 && (isWeak(s) || s.due <= now); };
  const quick = () => { const t = qs.filter(q => q.k === 'tf'); return shuffle(t.length ? t : qs.filter(q => q.k !== 'sa' && q.p >= 2)); };
  let list;
  switch (kind) {
    case 'new': list = byPri(qs.filter(q => !st(q) || !st(q).n)).slice(0, n || undefined); break;
    case 'review': list = byPri(qs.filter(weakOrDue)); break;
    case 'mock': list = shuffle(qs).slice(0, n || 20); break;
    case 'tf': list = quick().slice(0, n || 15); break;
    case 'core': { const c = qs.filter(q => q.p === 3); list = shuffle(c.length ? c : qs.filter(q => q.p >= 2)); break; }
    case 'morning': {
      const weak = byPri(qs.filter(q => isWeak(st(q) || {}) && q.p >= 2)).slice(0, 10);
      list = [...weak, ...quick().filter(q => !weak.includes(q)).slice(0, Math.max(5, 15 - weak.length))];
      break;
    }
    default: list = [];
  }
  return list.map(q => q.id);
}
