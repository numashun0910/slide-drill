// Slide Drill billing: starts a Stripe Checkout for the Pro subscription, opens Stripe's customer portal
// (cancel, change card), and receives Stripe's webhooks to switch accounts between Pro and Free.
// Card details never touch this server; Stripe's own pages collect them.
//
// Secrets: STRIPE_SECRET_KEY, STRIPE_PRICE_ID (the monthly Pro price), STRIPE_WEBHOOK_SECRET.

import Stripe from 'npm:stripe@17';
import { createClient } from 'npm:@supabase/supabase-js@2';

const SITES = ['https://numashun0910.github.io/slide-drill/', 'http://localhost:8766/'];

function cors(req: Request) {
  return {
    'Access-Control-Allow-Origin': req.headers.get('origin') || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') || 'authorization, content-type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });

// Where Stripe sends the visitor back to: the page they came from, if it is one of ours.
function siteOf(req: Request) {
  const origin = req.headers.get('origin') || '';
  return SITES.find(s => s.startsWith(origin + '/')) || SITES[0];
}

// The end of the paid period. Newer Stripe API versions keep it on the subscription item.
function periodEnd(sub: any): string | null {
  const t = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return t ? new Date(t * 1000).toISOString() : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST') return json(req, 404, { error: 'not_found' });
  const route = new URL(req.url).pathname.split('/').pop();

  const key = Deno.env.get('STRIPE_SECRET_KEY');
  const priceId = Deno.env.get('STRIPE_PRICE_ID');
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  /* ----- Stripe → us ----- */
  if (route === 'webhook') {
    const secret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
    if (!key || !secret) return json(req, 503, { error: 'not_configured' });
    const stripe = new Stripe(key);
    let event: any;
    try {
      event = await stripe.webhooks.constructEventAsync(await req.text(), req.headers.get('stripe-signature') || '', secret, undefined, Stripe.createSubtleCryptoProvider());
    } catch (err) {
      console.error('webhook signature', err);
      return json(req, 400, { error: 'bad_signature' });
    }

    const apply = async (sub: any, userId?: string) => {
      const active = sub.status === 'active' || sub.status === 'trialing' || sub.status === 'past_due';
      const patch = {
        plan: active ? 'pro' : 'free',
        pro_until: active ? periodEnd(sub) : null,
        stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
        stripe_subscription_id: sub.id,
      };
      const q = admin.from('profiles').update(patch);
      const { error } = userId ? await q.eq('id', userId) : await q.eq('stripe_customer_id', patch.stripe_customer_id);
      if (error) throw error;
    };

    try {
      if (event.type === 'checkout.session.completed') {
        const s = event.data.object;
        if (s.mode === 'subscription' && s.subscription && s.client_reference_id) {
          await apply(await stripe.subscriptions.retrieve(s.subscription as string), s.client_reference_id);
        }
      } else if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
        await apply(event.data.object, event.data.object.metadata?.user_id || undefined);
      }
    } catch (err) {
      console.error('webhook apply', event.type, err);
      return json(req, 500, { error: 'apply_failed' }); // Stripe will send it again
    }
    return json(req, 200, { received: true });
  }

  /* ----- signed-in visitor → Stripe ----- */
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: auth } = token ? await admin.auth.getUser(token) : { data: { user: null } };
  const user = auth && auth.user;
  if (!user) return json(req, 401, { error: 'sign_in' });
  // An invite code (from INVITE_CODES, comma-separated) gives Pro for INVITE_DAYS days, without Stripe.
  if (route === 'redeem') {
    const codes = (Deno.env.get('INVITE_CODES') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const body = await req.json().catch(() => ({}));
    const code = String(body.code || '').trim();
    if (!code || !codes.includes(code)) return json(req, 400, { error: 'bad_code' });
    const { data: p } = await admin.from('profiles').select('plan, pro_until, stripe_subscription_id').eq('id', user.id).maybeSingle();
    if (p?.stripe_subscription_id && p.plan === 'pro') return json(req, 200, { ok: true, already: true });
    const until = new Date(Date.now() + Number(Deno.env.get('INVITE_DAYS') || 30) * 864e5);
    const keep = p?.plan === 'pro' && p.pro_until && new Date(p.pro_until) > until;
    if (!keep) {
      const { error } = await admin.from('profiles').update({ plan: 'pro', pro_until: until.toISOString() }).eq('id', user.id);
      if (error) return json(req, 500, { error: 'database' });
    }
    return json(req, 200, { ok: true });
  }
  if (!key || !priceId) return json(req, 503, { error: 'not_configured' });
  const stripe = new Stripe(key);
  const site = siteOf(req);
  const { data: profile } = await admin.from('profiles').select('plan, stripe_customer_id').eq('id', user.id).maybeSingle();

  try {
    if (route === 'checkout') {
      // STRIPE_PRICE_ID may hold a product ID (prod_...) instead: use that product's monthly price.
      let price = priceId;
      if (priceId.startsWith('prod_')) {
        const list = await stripe.prices.list({ product: priceId, active: true, type: 'recurring', limit: 1 });
        if (!list.data.length) return json(req, 502, { error: 'stripe_failed', detail: 'The product has no active recurring price.' });
        price = list.data[0].id;
      }
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [{ price, quantity: 1 }],
        client_reference_id: user.id,
        ...(profile?.stripe_customer_id ? { customer: profile.stripe_customer_id } : { customer_email: user.email }),
        subscription_data: { metadata: { user_id: user.id } },
        success_url: `${site}#/account`,
        cancel_url: `${site}#/plan`,
      });
      return json(req, 200, { url: session.url });
    }
    if (route === 'portal') {
      if (!profile?.stripe_customer_id) return json(req, 400, { error: 'no_subscription' });
      const session = await stripe.billingPortal.sessions.create({ customer: profile.stripe_customer_id, return_url: `${site}#/account` });
      return json(req, 200, { url: session.url });
    }
  } catch (err) {
    console.error('stripe', route, err);
    // Stripe's own message says what is wrong with the setup (wrong price, wrong mode); it holds no secrets.
    return json(req, 502, { error: 'stripe_failed', detail: String((err as any)?.message || err).slice(0, 300) });
  }
  return json(req, 404, { error: 'not_found' });
});
