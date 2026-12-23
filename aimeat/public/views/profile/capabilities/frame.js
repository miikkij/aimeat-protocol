/**
 * @file public/views/profile/capabilities/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Capabilities page's views share: the words (x), how the flat registry is
 *   grouped by whoever provides a capability (an extension with its actions, an app with its tools,
 *   an agent with its offers, a hand-added one on its own), the words for who may call and what it
 *   costs, the text an agent gets, the crumb and the cross-page rail links.
 * @structure x · providerOf · groupCapabilities · shownName · shownSummary · authWord · costWord · agentRule · agentTextFor ·
 *   statusWord · typeWord · refusalText · crumb · pageLinks · openTab
 * @usage import { x, groupCapabilities, agentRule } from './frame.js';
 * @version-history
 *   v1.4.1 — 2026-12-23 — shownName and shownSummary: a shipped AI function in the page's language
 *     (js/services/seeded-text.js). The texts for an AI keep the stored name and summary.
 *   v1.4.0 — 2026-12-12 — An AI function has a shelf of its own ('fn'). functionNewPrompt and
 *     functionEditPrompt: the text a person copies to make a new AI function, or to change one of
 *     their own, with their AI (the chat is how a function is made and changed). shortText cuts a
 *     long summary for a closed row.
 *   v1.3.0 — 2026-11-27 — statusWord and typeWord fall back to the server's value for one the page has
 *     no word for (the key itself showed); refusalText says a refusal by its code in the page's words.
 *   v1.2.1 — 2026-11-15 — The prompt says "the contract MCP tools", not "the contract door".
 *   v1.2.0 — 2026-10-11 — costWord says the money price (or free) and the pacing amount (cost.morsels, the pacing per use); "priced" means a money price only (ruling "morseli on tahdistus, ei hinta").
 *   v1.1.0 — 2026-09-26 — crumb() and pageLinks() return data (the steps, the sibling pages) for the
 *     SettingsPage component; openTab is the rail's own (components/Rail.js) (page group G7).
 *   v1.0.0 — 2026-09-03 — Initial (design canvas "AIMEAT Kyvykkyydet-sivu", direction A, with the
 *     registry extended to app tools and agent offers; wish-kyvykkyydet-rekisteri-ja-sivu).
 */
import { t, tOr } from '/js/i18n.js';
import { openTab } from '/components/Rail.js';
import { functionText } from '/js/services/seeded-text.js';

export const x = (key, vars) => t('capspage.' + key, vars);

/** The shelf a capability sits on and the group it belongs to. Cortexes are the Libraries page's and are left out. */
export function providerOf(c) {
  const type = c.source?.type || 'manual';
  const parts = String(c.id).split(':');
  if (type === 'extension') return { shelf: 'ext', key: 'ext:' + parts[1], name: parts[1], member: parts.slice(2).join(':') };
  if (type === 'app-tool') return { shelf: 'app', key: 'app:' + parts[1], name: parts[1], member: parts.slice(2).join(':') };
  if (type === 'offering') return { shelf: 'agent', key: 'agent:' + parts[1], name: parts[1], member: parts.slice(2).join(':') };
  if (type === 'cortex') return { shelf: 'cortex', key: c.id, name: c.name, member: '' };
  if (type === 'ai-function') return { shelf: 'fn', key: c.id, name: c.name || c.id, member: '' };
  return { shelf: 'other', key: c.id, name: c.name || c.id, member: '' };
}

/** One group per provider: its members in registry order, with the sums the row shows. */
export function groupCapabilities(caps, ownerGhii) {
  const groups = new Map();
  for (const c of caps) {
    const p = providerOf(c);
    if (p.shelf === 'cortex') continue;
    let g = groups.get(p.key);
    if (!g) {
      g = { key: p.key, shelf: p.shelf, name: p.name, type: c.source?.type || 'manual', ownerGhii: c.ownerGhii, own: c.ownerGhii === ownerGhii, version: c.source?.version || '', members: [], calls: 0, errors: 0, vouches: 0, priced: false, callable: false, summary: c.summary || '', visibility: c.visibility, status: c.status };
      groups.set(p.key, g);
    }
    g.members.push({ ...c, member: p.member || c.name });
    g.calls += c.stats?.totalInvocations || 0;
    g.errors += c.stats?.errorCount || 0;
    g.vouches += c.trust?.vouchCount || 0;
    // Priced means a money price; `cost.morsels` is the pacing amount per use and never a price.
    if (c.cost && c.cost.amount > 0) g.priced = true;
    if (c.callable) g.callable = true;
    if (c.visibility !== 'public') g.visibility = c.visibility;
    if (c.status !== 'active') g.status = c.status;
    if (!g.summary && c.summary) g.summary = c.summary;
  }
  // The registry lists in update order, which moves a member every time it is called; by name it stays put.
  for (const g of groups.values()) g.members.sort((a, b) => String(a.member).localeCompare(String(b.member)));
  return [...groups.values()];
}

/** A group's name and summary as the page shows them; `g.name` and `g.summary` are the stored ones, for an AI. */
export const shownName = (g) => functionText(g.key, 'title', g.name);
export const shownSummary = (g) => functionText(g.key, 'summary', g.summary);

export const ownerName = (ghii) => String(ghii || '').split('@')[0];
export const authWord = (c) => (c.authRequired === 'none' ? x('auth.none') : c.authRequired === 'anonymous' ? x('auth.anonymous') : x('auth.registered'));
/** "free · pacing 3 morsels" or "0.02 EUR · pacing 3 morsels": the money price (or free) and the pacing amount. */
export function costWord(c) {
  if (!c.cost) return x('cost.free');
  const head = c.cost.amount > 0 ? `${c.cost.amount} ${c.cost.currency || ''}`.trim() : x('cost.free');
  const toll = Number(c.cost.tollMorsels ?? c.cost.toll_morsels ?? c.cost.morsels) || 0;
  return toll > 0 ? `${head} · ${x('cost.morsels', { n: toll })}` : head;
}
/** Words that only differ per member when they differ: an action's own summary is shown only when it is not the group's. */
export const memberSummary = (g, c) => (c.summary && c.summary !== g.summary ? c.summary : '');

/** The rule an agent gets with the page's slab. English, since it is for the model. */
export function agentRule(nodeUrl) {
  return [
    `Capabilities on this AIMEAT: find first with aimeat_capabilities_list (search by word; callable=true for what runs here), read one with aimeat_capabilities_get (input and output shape), then call with aimeat_capabilities_invoke by id, e.g. "ext:tinki:listings".`,
    `Without MCP: GET ${nodeUrl}/v1/capabilities and POST ${nodeUrl}/v1/capabilities/<id>/invoke.`,
    'source app-tool and offering entries are discovery only: their usage names the contract MCP tools (aimeat_exchange_offerings → aimeat_exchange_accept, then aimeat_app_tool_invoke or aimeat_exchange_work). A cortex is a browser library the app loads; it is on the Libraries page, not callable here.',
    `AIMEAT's own tools (memory, apps, organisms, ...) are a different catalogue: aimeat_discover.`,
  ].join('\n');
}

/**
 * The text a person copies to make a new AI function with their own AI. English, since it is for
 * the model; the chat is where a function is made, and this page shows what was made.
 */
export function functionNewPrompt() {
  return [
    'Help me make an AI function on my AIMEAT. An AI function is a named piece of AI work that always runs the same way: instructions, an input JSON Schema and an output JSON Schema.',
    'First read the AI functions part of the node handbook (aimeat_handbook_get).',
    'Then ask me what the function should do, what I give it and what it should answer. Before you save, show me in plain words the name, the instructions and what goes in and comes out, and wait for my yes.',
    'Give every input and output field a short description in plain words (the schema\'s `description`), and fill in its data map (`dataMap`: what data, what it is used for, where the data may go, which personal data it may hold, how long it is kept): my Capabilities page shows both.',
    'Save it with aimeat_capabilities_create and `function`. It starts private: only I can use it until I share it.',
    'Then run it once with aimeat_capabilities_invoke on an example I give you, and show me the answer.',
  ].join('\n');
}

/** The text a person copies to change one of their own AI functions with their AI. English, for the model. */
export function functionEditPrompt(g) {
  const id = g.members[0]?.id || g.key;
  return [
    `Help me change my AI function "${g.name}" (${id}) on my AIMEAT.`,
    `First read it with aimeat_capabilities_get { id: "${id}" } and tell me in plain words what it does now: its instructions, what goes in and comes out, who pays for a run, and who it is shared with.`,
    'Ask me what I want to change. Show me the change in plain words before you save, and wait for my yes.',
    'Save it with aimeat_capabilities_update and `function` (a new, higher version; a change that breaks its callers needs a new major number). Sharing and visibility change in the same call.',
    'Then run it once with aimeat_capabilities_invoke on an example I give you, and show me the answer.',
  ].join('\n');
}

/** The element id of a provider's row, for scrolling to it: its key with every character an id may not hold replaced. */
export const rowAnchor = (key) => 'cap-' + String(key).replace(/[^A-Za-z0-9_-]/g, '-');

/** A long summary cut for a closed row, at a word, with … ; the opened row shows all of it. */
export function shortText(s, max = 180) {
  const text = String(s || '');
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trimEnd() + '…';
}

/** What one provider hands an agent: every member's id, summary, auth, cost and input shape. */
export function agentTextFor(g, details) {
  const lines = [`${g.name} (${g.type}): ${g.summary || ''}`.trim(), ''];
  for (const c of g.members) {
    const d = details[c.id] || c;
    lines.push(`- ${c.id}${c.callable ? '' : ' (discovery only)'}: ${c.summary || ''}`.trimEnd());
    if (d.usage) lines.push(`  usage: ${d.usage}`);
    if (d.inputSchema && Object.keys(d.inputSchema).length) lines.push(`  input: ${JSON.stringify(d.inputSchema)}`);
    if (c.cost) lines.push(`  cost: ${JSON.stringify(c.cost)}`);
  }
  return lines.join('\n');
}

/**
 * A schema's properties, whether it is JSON Schema ({ properties, required }) or the flat map an
 * extension manifest uses ({ name: { type, required, description } }).
 */
export function schemaProps(schema) {
  if (!schema || typeof schema !== 'object') return { props: {}, required: new Set() };
  if (schema.properties && typeof schema.properties === 'object') return { props: schema.properties, required: new Set(schema.required || []) };
  const props = {};
  const required = new Set();
  for (const [k, v] of Object.entries(schema)) {
    if (!v || typeof v !== 'object' || !('type' in v || 'description' in v)) continue;
    props[k] = v;
    if (v.required === true) required.add(k);
  }
  return { props, required };
}

/** The properties of an input schema as words: "q*: string, limit: number". */
export function schemaWords(schema) {
  const { props, required } = schemaProps(schema);
  return Object.entries(props).map(([k, v]) => `${k}${required.has(k) ? '*' : ''}: ${v.type || '?'}`).join(', ');
}

/** A status or a source type in the page's words; a value the page has no word for, as the server named it. */
export const statusWord = (status) => tOr('capspage.status.' + status, String(status || ''));
export const typeWord = (type) => tOr('capspage.type.' + type, String(type || ''));

/** The refusals the page says in its own words; any other code shows the server's sentence. */
const REFUSALS = new Set(['PUBLISHING_DISABLED', 'PUBLIC_DISABLED', 'WEBHOOKS_DISABLED', 'INVALID_WEBHOOK_URL',
  'WEBHOOK_DOMAIN_NOT_ALLOWED', 'CAPABILITY_EXISTS', 'NOT_FOUND', 'FORBIDDEN', 'CANNOT_DELETE', 'CANNOT_VOUCH_OWN', 'NETWORK_ERROR']);

/**
 * A refusal in the reader's words, chosen by its code: the server's sentences are written for an AI
 * ("Use visibility: private") and in English. INVALID_INPUT keeps the server's sentence, which names
 * the field to fix.
 */
export function refusalText(e, fallback) {
  const err = e?.error || e?.response?.error || e || {};
  const code = err.code || e?.code || '';
  if (REFUSALS.has(code)) return x('refusal.' + code);
  return err.message || e?.message || fallback || t('profile.error');
}

export const callsWord = (n) => (n === 1 ? x('callsOne') : x('callsN', { n }));
export const vouchesWord = (n) => (n === 1 ? x('vouchesOne') : x('vouchesN', { n }));

/** The crumb's steps (components/Crumb.js): Settings / Build and share / Capabilities, the last one here. */
export const crumb = () => [t('nav.profile'), t('profile.landing.menuBuildShare'), t('capabilities.tabLabel')];

export { openTab };
/** The sibling pages in the rail (components/Rail.js): each opens a Settings tab (→ … →). */
export const pageLinks = () => [
  { tab: 'extensions', label: t('profile.tabs.extensions') },
  { tab: 'libraries', label: t('librariesTab.tabLabel') },
  { tab: 'offers', label: t('profile.tabs.offers') },
  { tab: 'agents', label: t('profile.tabs.agents') },
];
