// Slide Drill generation endpoint.
// The browser's Anthropic SDK is pointed at this function instead of api.anthropic.com. The function
// checks who is asking, enforces the plan's limits, and forwards the request to Claude with the
// server's own key. Model, system prompt, reply format and output cap are always set here, so the
// endpoint can only be used to write Slide Drill questions.

import Anthropic from 'npm:@anthropic-ai/sdk@1.0.0';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { SYSTEM_PROMPT, TR_LANGS, buildSchema, EXAM_PROMPT, EXAM_SCHEMA } from '../_shared/prompt.js';

const MODEL = 'claude-sonnet-5-5';
const EFFORT = 'high';
// USD per million tokens, for the usage log and the Pro budget.
const PRICE = { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 };

const FREE = { callsPerDay: 3, questions: 5, maxTokens: 12000, maxBody: 12 * 1024 * 1024 };
// Pro allowance per calendar month, in questions (RM10/month). Sonnet 5.5 costs about RM0.043 a question,
// so 150 questions leave roughly a 30% margin. A call still in flight counts as perCall questions.
const PRO = { monthlyQuestions: 150, perCall: 12, maxTokens: 64000, maxBody: 30 * 1024 * 1024 };

// Reading the exam information (one short call before the questions) is free, but capped per day.
const EXAM = { perDay: 20, maxTokens: 8000, effort: 'medium' };

const ALLOWED_BLOCKS = new Set(['text', 'image', 'document']);

function cors(req: Request) {
  return {
    'Access-Control-Allow-Origin': req.headers.get('origin') || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') || 'authorization, content-type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// Same shape as an Anthropic API error, so the SDK in the browser raises a normal APIError.
function fail(req: Request, status: number, type: string, message: string) {
  return new Response(JSON.stringify({ type: 'error', error: { type, message } }), {
    status,
    headers: { ...cors(req), 'Content-Type': 'application/json', 'x-should-retry': 'false' },
  });
}

const costOf = (u: Record<string, number>) =>
  ((u.input_tokens || 0) * PRICE.in + (u.output_tokens || 0) * PRICE.out +
    (u.cache_read_input_tokens || 0) * PRICE.cacheRead + (u.cache_creation_input_tokens || 0) * PRICE.cacheWrite) / 1e6;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST' || !new URL(req.url).pathname.endsWith('/v1/messages')) return fail(req, 404, 'not_found_error', 'Not found');

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: auth } = token ? await admin.auth.getUser(token) : { data: { user: null } };
  const user = auth && auth.user;
  if (!user) return fail(req, 401, 'sd_sign_in', 'Sign in to create questions.');

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) return fail(req, 503, 'sd_not_configured', 'The server has no Claude API key yet.');

  const { data: profile } = await admin.from('profiles').select('plan, pro_until').eq('id', user.id).maybeSingle();
  const pro = !!profile && profile.plan === 'pro' && (!profile.pro_until || new Date(profile.pro_until) > new Date());
  const lim = pro ? PRO : FREE;

  if (Number(req.headers.get('content-length') || 0) > lim.maxBody) return fail(req, 413, 'sd_too_large', 'The file is too large for this plan.');
  let body: any;
  try { body = await req.json(); } catch { return fail(req, 400, 'invalid_request_error', 'Bad JSON'); }

  const content = body && Array.isArray(body.messages) && body.messages.length === 1 && body.messages[0].role === 'user' ? body.messages[0].content : null;
  if (!Array.isArray(content) || !content.length || !content.every((b: any) => b && ALLOWED_BLOCKS.has(b.type))) {
    return fail(req, 400, 'invalid_request_error', 'Unexpected request shape.');
  }

  // Limits.
  const exam = body.sd_task === 'exam';
  if (exam) {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { count } = await admin.from('usage').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('task', 'exam').gte('created_at', since);
    if ((count || 0) >= EXAM.perDay) return fail(req, 429, 'sd_exam_limit', 'Too many exam readings today.');
  } else if (pro) {
    const start = new Date(); start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
    const { data: rows } = await admin.from('usage').select('questions, status, created_at').eq('user_id', user.id).eq('plan', 'pro').neq('task', 'exam').gte('created_at', start.toISOString());
    // Calls still in flight have not reported their questions yet; count each as a full call so parallel calls cannot overshoot.
    const recent = Date.now() - 5 * 60 * 1000;
    const used = (rows || []).reduce((n: number, r: any) =>
      n + (r.status === 'started' && new Date(r.created_at).getTime() > recent ? PRO.perCall : Number(r.questions || 0)), 0);
    const left = PRO.monthlyQuestions - used;
    if (left <= 0) return fail(req, 402, 'sd_quota_pro', 'This month\'s Pro allowance is used up.');
    if (left < PRO.perCall) content.push({ type: 'text', text: `Plan limit: write at most ${left} questions in total, whatever was asked above.` });
  } else {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { count } = await admin.from('usage').select('id', { count: 'exact', head: true }).eq('user_id', user.id).neq('task', 'exam').gte('created_at', since);
    if ((count || 0) >= FREE.callsPerDay) return fail(req, 402, 'sd_quota_free', 'The free plan\'s daily limit is reached.');
    content.push({ type: 'text', text: `Plan limit: write at most ${FREE.questions} questions in total, whatever was asked above.` });
  }

  // The translation languages are the only part of the reply format the browser may choose.
  const asked = body.output_config?.format?.schema?.properties?.questions?.items?.properties?.translations?.required;
  const trLangs = Array.isArray(asked) ? TR_LANGS.filter((l: string) => asked.includes(l)) : [];

  const { data: row, error: rowErr } = await admin.from('usage').insert({ user_id: user.id, plan: pro ? 'pro' : 'free', model: MODEL, task: exam ? 'exam' : 'questions' }).select('id').single();
  if (rowErr) { console.error('usage insert', rowErr); return fail(req, 500, 'sd_database', 'Could not record usage.'); }

  const usage: Record<string, number> = {};
  let text = '';
  const questionsOf = () => (text.match(/"type"\s*:\s*"(mcq|tf|short)"/g) || []).length;
  let settled = false;
  const settle = (status: string) => {
    if (settled) return Promise.resolve();
    settled = true;
    return admin.from('usage').update({
      status,
      input_tokens: usage.input_tokens || 0,
      output_tokens: usage.output_tokens || 0,
      cache_read_tokens: usage.cache_read_input_tokens || 0,
      cache_write_tokens: usage.cache_creation_input_tokens || 0,
      cost_usd: costOf(usage),
      questions: questionsOf(),
    }).eq('id', row.id).then(() => {});
  };

  const abort = new AbortController();
  let upstream: Response;
  try {
    const anthropic = new Anthropic({ apiKey, maxRetries: 1 });
    upstream = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: exam ? EXAM.maxTokens : lim.maxTokens,
      thinking: { type: 'adaptive' },
      output_config: exam
        ? { effort: EXAM.effort, format: { type: 'json_schema', schema: EXAM_SCHEMA } }
        : { effort: EFFORT, format: { type: 'json_schema', schema: buildSchema({ trLangs }) } },
      system: [{ type: 'text', text: exam ? EXAM_PROMPT : SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content }],
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      stream: true,
    } as any, { signal: abort.signal }).asResponse();
  } catch (err) {
    await settle('failed');
    if (err instanceof Anthropic.APIError && err.status) {
      console.error('claude api', err.status, err.message);
      // The browser must not see details about the server's own account (key, balance).
      const own = err.status === 401 || err.status === 403;
      return fail(req, own ? 503 : err.status, own ? 'sd_not_configured' : 'api_error', own ? 'The server could not reach Claude.' : err.message);
    }
    console.error('claude call', err);
    return fail(req, 502, 'sd_upstream', 'Could not reach Claude.');
  }

  // Pass the event stream through unchanged, reading the token counts on the way.
  const reader = upstream.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const note = (chunk: Uint8Array) => {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      try {
        const ev = JSON.parse(line.slice(5));
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; continue; }
        const u = ev.type === 'message_start' ? ev.message.usage : ev.type === 'message_delta' ? ev.usage : null;
        if (u) for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) if (typeof u[k] === 'number') usage[k] = u[k];
      } catch { /* not a complete JSON line */ }
    }
  };
  const out = new ReadableStream({
    async pull(ctrl) {
      try {
        const { done, value } = await reader.read();
        if (done) { await settle('done'); ctrl.close(); return; }
        note(value);
        ctrl.enqueue(value);
      } catch (err) {
        await settle('failed');
        ctrl.error(err);
      }
    },
    cancel() {
      abort.abort();
      // @ts-ignore EdgeRuntime exists on Supabase
      (globalThis.EdgeRuntime?.waitUntil ?? ((p: Promise<void>) => p))(settle('cancelled'));
    },
  });
  return new Response(out, { status: 200, headers: { ...cors(req), 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
});
