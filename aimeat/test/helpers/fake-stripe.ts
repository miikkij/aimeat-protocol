/**
 * @file test/helpers/fake-stripe.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A Stripe that keeps books in this process, for the unit tests of the commerce core. It
 *   answers the calls the node makes, in Stripe's own shapes: hosted card pages, PaymentIntents, the read
 *   of an intent, refunds and the search of intents by metadata. It keeps the two rules the money tests
 *   depend on: a repeated Idempotency-Key answers the first request's result, and a card page goes on
 *   saying `paid` after its charge was refunded.
 *
 *   A test makes it silent with `fail`: `lost` does the work and then answers nothing, as a request that
 *   reached Stripe and timed out; `down` answers 503 and does nothing.
 *   Nothing leaves the process. The test puts `stripe.fetch` in place of safeFetch.
 *
 *   Stripe reports what its own books say. A report that test/helpers/stripe-webhook.ts delivers is
 *   written here first (`sendsReport`), so a read of the payment answers the same.
 * @structure FakeStripe · fakeStripe · stripeSendsReport
 * @usage
 *   const stripe = fakeStripe();
 *   vi.mock('../../src/utils/url-validator.js', async orig => ({ ...(await orig<object>()), safeFetch: (u: string, i: RequestInit) => stripe.fetch(u, i) }));
 * @version-history
 *   v1.5.0 — 2026-12-29 — A refund or a lost chargeback that is reported is in the books (`sendsReport`), and
 *     a chargeback has an amount of its own.
 *   v1.4.0 — 2026-12-23 — A payment reserved first (capture_method manual), its capture and its release.
 *   v1.3.0 — 2026-12-22 — A page that keeps the card answers its customer; `testMode` gives card pages the
 *     id of Stripe's test mode; the lines of a sale on the seller's own Stripe (`lines`).
 *   v1.2.0 — 2026-12-22 — A dispute of a payment, its state, and the refund Stripe refuses for one.
 *   v1.1.0 — 2026-12-22 — A known key with other parameters is refused 400 idempotency_error, as Stripe does.
 *   v1.0.1 — 2026-12-22 — A repeated key answers with the header Idempotent-Replayed, as Stripe does.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
type Obj = Record<string, unknown>;

export interface Charge { id: string; amount: number; amount_refunded: number; refunded: boolean; disputed?: boolean }
export interface Intent { id: string; status: string; amount: number; currency: string; metadata: Record<string, string>; description: string; charge: Charge }
export interface Page { id: string; amount: number; currency: string; metadata: Record<string, string>; paid: boolean; intent: Intent | null; customer?: string }
/** One call the fake answers in another way: `lost` does the work and never answers, `down` is a 503. */
export interface Failure { match: RegExp; how: 'lost' | 'down' | 'refuse'; times: number; /** Only for this card token. */ card?: string }

export interface FakeStripe {
  fetch(url: string, init: RequestInit): Promise<Response>;
  intents: Map<string, Intent>;
  pages: Map<string, Page>;
  /** Every request, in order: the method, the path and the form. */
  calls: Array<{ method: string; path: string; form: Record<string, string>; key: string | null }>;
  failures: Failure[];
  /** The Price ids a checkout of the seller's own Stripe sold, by its id. */
  lines: Map<string, string[]>;
  /** Card pages opened from now on carry the id of Stripe's test mode (`cs_test_…`). */
  testMode: boolean;
  /** Pay a page the node opened, as a person does on Stripe. */
  payPage(id: string): Page;
  /** Refund a payment in the seller's own Stripe. */
  refundByHand(intent: string, amount?: number): void;
  /** The buyer's bank asks for the whole payment back; `status` is what it says of it now. */
  dispute(intent: string, status: 'needs_response' | 'won' | 'lost'): void;
  /** Write into the books what a webhook report of this Stripe says (`charge.refunded`, a lost `charge.dispute.closed`). */
  sendsReport(type: string, object: Obj, event: string): void;
  /** What the cards paid and did not get back by a refund or a lost dispute, in minor units. */
  held(): number;
  reset(): void;
}

/** The stand-in of this test file: a file makes one. */
let ofThisFile: FakeStripe | null = null;

/** `sendsReport` of the test file's stand-in; nothing in a file that has none. */
export function stripeSendsReport(type: string, object: Obj, event: string): void {
  ofThisFile?.sendsReport(type, object, event);
}

export function fakeStripe(): FakeStripe {
  let n = 0;
  const intents = new Map<string, Intent>();
  const pages = new Map<string, Page>();
  /** The disputes of a payment, by an id of their own. */
  const disputes = new Map<string, Map<string, { status: string; amount: number }>>();
  const disputesOf = (intent: string): Array<{ status: string; amount: number }> => [...disputes.get(intent)?.values() ?? []];
  const setDispute = (intent: Intent, id: string, d: { status: string; amount: number }): void => {
    intent.charge.disputed = true;
    disputes.set(intent.id, (disputes.get(intent.id) ?? new Map<string, { status: string; amount: number }>()).set(id, d));
  };
  const lostOf = (intent: string): number => disputesOf(intent).reduce((sum, d) => sum + (d.status === 'lost' ? d.amount : 0), 0);
  const answered = new Map<string, { status: number; body: unknown; params: string }>();
  const calls: FakeStripe['calls'] = [];
  const failures: Failure[] = [];
  const lines = new Map<string, string[]>();
  const mode = { test: false };

  const metadataOf = (form: Record<string, string>): Record<string, string> => Object.fromEntries(
    Object.entries(form).flatMap(([k, v]) => { const m = /^metadata\[(.+)\]$/.exec(k); return m ? [[m[1]!, v]] : []; }));
  const newIntent = (amount: number, currency: string, metadata: Record<string, string>, description: string): Intent => {
    n++;
    const intent: Intent = { id: `pi_${n}`, status: 'succeeded', amount, currency, metadata, description, charge: { id: `ch_${n}`, amount, amount_refunded: 0, refunded: false } };
    intents.set(intent.id, intent);
    return intent;
  };
  const shown = (i: Intent): Obj => ({ id: i.id, status: i.status, amount: i.amount, currency: i.currency, metadata: i.metadata, description: i.description, payment_method: 'pm_1', latest_charge: { ...i.charge, payment_method_details: { card: { funding: 'debit' } } } });
  const giveBack = (i: Intent, amount: number): void => {
    i.charge.amount_refunded += amount;
    i.charge.refunded = i.charge.amount_refunded >= i.charge.amount;
  };

  const act = (method: string, path: string, form: Record<string, string>): { status: number; body: unknown } => {
    if (method === 'POST' && path === 'checkout/sessions') {
      n++;
      const page: Page = { id: `cs_${mode.test ? 'test_' : ''}page_${n}`, amount: Number(form['line_items[0][price_data][unit_amount]']), currency: form['line_items[0][price_data][currency]']!, metadata: metadataOf(form), paid: false, intent: null, ...(form.customer_creation === 'always' ? { customer: `cus_page_${n}` } : {}) };
      pages.set(page.id, page);
      return { status: 200, body: { id: page.id, url: `https://checkout.stripe.test/${page.id}` } };
    }
    const sold = /^checkout\/sessions\/([^/?]+)\/line_items/.exec(path);
    if (method === 'GET' && sold) {
      return { status: 200, body: { data: (lines.get(decodeURIComponent(sold[1]!)) ?? []).map(price => ({ price: { id: price } })) } };
    }
    const read = /^checkout\/sessions\/([^/?]+)/.exec(path);
    if (method === 'GET' && read) {
      const page = pages.get(decodeURIComponent(read[1]!));
      if (!page) return { status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such checkout.session' } } };
      return { status: 200, body: { id: page.id, payment_status: page.paid ? 'paid' : 'unpaid', amount_total: page.amount, currency: page.currency, metadata: page.metadata, payment_intent: page.intent ? shown(page.intent) : null, ...(page.customer ? { customer: page.customer } : {}) } };
    }
    if (method === 'GET' && path.startsWith('payment_intents/search')) {
      const query = new URLSearchParams(path.split('?')[1]).get('query') ?? '';
      const wanted = /^metadata\['aimeat_renewal'\]:'(.*)'$/.exec(query)?.[1]?.replace(/\\(.)/g, '$1');
      return { status: 200, body: { data: [...intents.values()].filter(i => i.metadata.aimeat_renewal === wanted).map(shown) } };
    }
    const one = /^payment_intents\/([^/?]+)(\?.*)?$/.exec(path);
    if (method === 'GET' && one) {
      const intent = intents.get(decodeURIComponent(one[1]!));
      return intent ? { status: 200, body: shown(intent) } : { status: 404, body: { error: { type: 'invalid_request_error' } } };
    }
    if (method === 'GET' && path.startsWith('disputes?')) {
      const id = new URLSearchParams(path.split('?')[1]).get('payment_intent') ?? '';
      return { status: 200, body: { data: disputesOf(id).map((d, i) => ({ id: `dp_${id}_${i}`, payment_intent: id, ...d })) } };
    }
    if (method === 'POST' && path === 'customers') { n++; return { status: 200, body: { id: `cus_${n}` } }; }
    if (method === 'POST' && path === 'payment_intents') {
      if (form.payment_method === 'pm_declined') return { status: 402, body: { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } } };
      const made = newIntent(Number(form.amount), form.currency!, metadataOf(form), form.description ?? '');
      if (form.capture_method === 'manual') { made.status = 'requires_capture'; made.charge.amount = 0; }
      return { status: 200, body: shown(made) };
    }
    const settled = /^payment_intents\/([^/?]+)\/(capture|cancel)$/.exec(path);
    if (method === 'POST' && settled) {
      const intent = intents.get(decodeURIComponent(settled[1]!));
      if (intent?.status !== 'requires_capture') return { status: 400, body: { error: { type: 'invalid_request_error', code: 'payment_intent_unexpected_state', message: 'The PaymentIntent is not waiting for a capture.' } } };
      if (settled[2] === 'cancel') { intent.status = 'canceled'; return { status: 200, body: shown(intent) }; }
      const taken = Number(form.amount_to_capture);
      if (!(taken > 0 && taken <= intent.amount)) return { status: 400, body: { error: { type: 'invalid_request_error', code: 'amount_too_large', message: 'The amount to capture is over the reserved amount.' } } };
      intent.status = 'succeeded';
      intent.charge.amount = taken;
      return { status: 200, body: shown(intent) };
    }
    if (method === 'POST' && path === 'refunds') {
      const intent = intents.get(form.payment_intent!);
      const amount = Number(form.amount);
      if (intent?.charge.disputed && disputesOf(intent.id).some(d => d.status !== 'won')) return { status: 400, body: { error: { type: 'invalid_request_error', code: 'charge_disputed', message: 'Charge has been charged back.' } } };
      if (!intent || intent.charge.amount_refunded + amount > intent.charge.amount) return { status: 400, body: { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'Charge has already been refunded.' } } };
      giveBack(intent, amount);
      return { status: 200, body: { id: `re_${++n}`, status: 'succeeded' } };
    }
    return { status: 404, body: { error: { type: 'invalid_request_error', message: `the fake Stripe has no ${method} ${path}` } } };
  };

  const made: FakeStripe = {
    intents, pages, calls, failures, lines,
    get testMode() { return mode.test; },
    set testMode(on) { mode.test = on; },
    async fetch(url, init) {
      const path = url.replace('https://api.stripe.com/v1/', '');
      const method = String(init.method ?? 'GET');
      const form = Object.fromEntries(new URLSearchParams(String(init.body ?? '')));
      const key = (init.headers as Record<string, string> | undefined)?.['Idempotency-Key'] ?? null;
      calls.push({ method, path, form, key });
      const failure = failures.find(f => f.times > 0 && f.match.test(`${method} ${path}`) && (!f.card || f.card === form.payment_method));
      if (failure) failure.times--;
      if (failure?.how === 'down') return new Response('<html>503</html>', { status: 503 });
      if (failure?.how === 'refuse') return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'refused' } }), { status: 400 });
      const before = key ? answered.get(key) : undefined;
      if (before && before.params !== `${method} ${path} ${String(init.body ?? '')}`) {
        return new Response(JSON.stringify({ error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' } }), { status: 400 });
      }
      const answer = before ?? act(method, path, form);
      if (key) answered.set(key, { ...answer, params: `${method} ${path} ${String(init.body ?? '')}` });
      if (failure?.how === 'lost') throw new Error('The operation was aborted due to timeout');
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: before ? { 'Idempotent-Replayed': 'true' } : {} });
    },
    payPage(id) {
      const page = pages.get(id);
      if (!page) throw new Error(`no card page ${id}`);
      page.paid = true;
      page.intent ??= newIntent(page.amount, page.currency, { ...page.metadata }, 'card page');
      return page;
    },
    refundByHand(id, amount) {
      const intent = intents.get(id);
      if (!intent) throw new Error(`no payment ${id}`);
      giveBack(intent, amount ?? intent.charge.amount - intent.charge.amount_refunded);
    },
    dispute(id, status) {
      const intent = intents.get(id);
      if (!intent) throw new Error(`no payment ${id}`);
      setDispute(intent, 'bank', { status, amount: intent.charge.amount });
    },
    sendsReport(type, object, event) {
      const intent = intents.get(String(object.payment_intent));
      if (!intent) return;
      if (type === 'charge.refunded') {
        intent.charge.amount_refunded = Math.max(intent.charge.amount_refunded, Number(object.amount_refunded) || 0);
        intent.charge.refunded ||= object.refunded === true || intent.charge.amount_refunded >= intent.charge.amount;
      } else if (type === 'charge.dispute.closed' && object.status === 'lost') {
        setDispute(intent, event, { status: 'lost', amount: Number(object.amount) || 0 });
      }
    },
    held: () => [...intents.values()].reduce((sum, i) => sum + Math.max(0, i.charge.amount - i.charge.amount_refunded - lostOf(i.id)), 0),
    reset() { intents.clear(); pages.clear(); disputes.clear(); answered.clear(); lines.clear(); mode.test = false; calls.length = 0; failures.length = 0; },
  };
  ofThisFile = made;
  return made;
}
