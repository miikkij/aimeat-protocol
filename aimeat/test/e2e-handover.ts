/**
 * @file test/e2e-handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a leaving person's handover (routes/handover/handover.ts, services/handover/):
 *   the person's topics are their own records (`handover.<topic>`), and a topic the person hands
 *   over becomes a document the organism holds in its own namespace.
 *   - alice's topics (written with the ordinary memory route) are listed for her with the places she
 *     can hand over to; she keeps one, hands one over and deletes one;
 *   - the handed-over draft is the team's: bob, the organism's lead, lists the document with who
 *     handed it over and sees alice's counts; a plain member sees the documents and no counts; the
 *     text no longer stays in alice's own record;
 *   - after alice's account is erased the document stays with the team, and her line says the account
 *     is gone;
 *   - the operator reads counts per account (GET /v1/admin/handover) and never a topic: the one-record
 *     read of another person's topic answers 403 while the same read of her plain record answers, and
 *     the memory search shows no excerpt of a topic while it finds her plain record;
 *   - refusals: an agent of alice reads and decides nothing (in person only), a decision that is none
 *     of the three, a topic with no draft, a place alice is no member of, a topic that is not hers,
 *     a handover twice, an outsider reading the organism's handover, an owner who does not run the
 *     node reading the operator's view, and no credential.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=handover
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, feature 18).
 *   v1.1.0 — 2026-12-07 — Case 11b: a topic handed over to a place deleted since reads
 *     `handed_over_removed`, not `found`, for alice and the operator; it read `found` before the fix.
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);
/** A word only the drafts hold, so a search for it finds a topic and nothing else. */
const DRAFT_WORD = `ledgerword${stamp}`;
const PLAIN_WORD = `plainword${stamp}`;

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});

/** One topic as the person's AI writes it with the memory route. */
function topic(title: string, opts: { markdown?: string; place?: string | null; status?: string } = {}) {
  return {
    type: 'aimeat.handover/v1', title, summary: `What the team gets from ${title}.`,
    status: opts.status ?? (opts.markdown ? 'draft' : 'found'), place: opts.place ?? null,
    markdown: opts.markdown ?? null, sources: ['context:work'], interviewedAt: opts.markdown ? new Date().toISOString() : null,
    decidedAt: null, handedOver: null,
  };
}
async function writeTopic(owner: RegisteredOwner, slug: string, value: unknown): Promise<void> {
  const r = await call('/v1/memory', owner.token, { body: { key: `handover.${slug}`, value, visibility: 'owner' } });
  assert(r.status === 201 || r.status === 200, `topic ${slug}: ${r.status} ${short(r.body)}`);
}
const decide = (owner: { token: string }, slug: string, body: Record<string, unknown>) =>
  call(`/v1/handover/topics/${slug}/decide`, owner.token, { body });

console.log('\n=== A leaving person hands topics over to a team ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let aliceAgent!: McpAgent;
let orgId = '';
let otherOrg = '';
let docId = '';

await test('Setup: an operator; bob leads an organism with alice and dave as members; carol has her own', async () => {
  operator = await setupOperator(BASE, ADMIN_PW, `hoop${stamp}`);
  alice = await registerOwner(BASE, `hoal${stamp}`, { displayName: 'Alice Leaving' });
  bob = await registerOwner(BASE, `hobo${stamp}`);
  carol = await registerOwner(BASE, `hoca${stamp}`);
  dave = await registerOwner(BASE, `hoda${stamp}`);
  const org = await call('/v1/organisms', bob.token, { body: { name: `Accounts team ${stamp}`, description: 'handover suite', type: 'project', join_policy: 'open' } });
  assert(org.status === 201, `organism: ${org.status} ${short(org.body)}`);
  orgId = org.body.data.organism.id;
  for (const who of [alice, dave]) {
    const j = await call(`/v1/organisms/${orgId}/join`, who.token, { body: {} });
    assert(j.status === 201, `${who.name} joins: ${j.status} ${short(j.body)}`);
  }
  const other = await call('/v1/organisms', carol.token, { body: { name: `Carol's place ${stamp}`, description: 'not alice\'s', type: 'project', join_policy: 'open' } });
  assert(other.status === 201, `carol's organism: ${other.status}`);
  otherOrg = other.body.data.organism.id;
  aliceAgent = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'organism:read', 'organism:write']);
  await writeTopic(alice, 'invoices', topic('Monthly invoicing', { markdown: `# Monthly invoicing\n\nThe ${DRAFT_WORD} is closed on the 5th.`, place: orgId }));
  await writeTopic(alice, 'suppliers', topic('Supplier contacts', { place: orgId }));
  await writeTopic(alice, 'reminders', topic('Payment reminders', { markdown: `Reminders go out on Fridays. ${DRAFT_WORD}`, place: orgId }));
  await writeTopic(alice, 'private', topic('My own notes', { markdown: `Not for the team. ${DRAFT_WORD}` }));
  const plain = await call('/v1/memory', alice.token, { body: { key: 'notes.plain', value: { text: `an ordinary note ${PLAIN_WORD}` }, visibility: 'private' } });
  assert(plain.status === 201 || plain.status === 200, `a plain record: ${plain.status}`);
});

await test('1. alice lists her topics with the places she can hand over to, and the counts', async () => {
  const r = await call('/v1/handover', alice.token);
  assert(r.status === 200, `list: ${r.status} ${short(r.body)}`);
  const d = r.body.data;
  const slugs = (d.topics as any[]).map(t => t.topic).sort();
  assert(slugs.join(',') === 'invoices,private,reminders,suppliers', `the topics: ${short(slugs)}`);
  assert((d.places as any[]).some(p => p.id === orgId) && !(d.places as any[]).some(p => p.id === otherOrg), `the places: ${short(d.places)}`);
  assert(d.counts.waiting === 4 && d.counts.handed_over === 0, `the counts: ${short(d.counts)}`);
  assert((d.topics as any[]).find(t => t.topic === 'suppliers').status === 'found', 'a topic without a draft is found, not draft');
});

await test('2. An agent of alice reads and decides nothing: the handover is the person\'s own press', async () => {
  const read = await call('/v1/handover', aliceAgent.token);
  assert(read.status === 403, `an agent's read: ${read.status} ${short(read.body)}`);
  const d = await decide(aliceAgent, 'invoices', { decision: 'hand_over', organism_id: orgId });
  assert(d.status === 403, `an agent's decision: ${d.status} ${short(d.body)}`);
  const still = await call('/v1/handover', alice.token);
  assert((still.body.data.topics as any[]).find(t => t.topic === 'invoices').status === 'draft', 'nothing was handed over');
});

await test('3. Wrong decisions are refused: none of the three, no draft, a place she is not in, a topic that is not hers', async () => {
  // A decision outside the contract's three is refused by the body check (openapi.yaml).
  expectRefusal(await decide(alice, 'invoices', { decision: 'publish' }), 400, 'VALIDATION_ERROR');
  expectRefusal(await decide(alice, 'suppliers', { decision: 'hand_over', organism_id: orgId }), 409, 'NO_DRAFT');
  expectRefusal(await decide(alice, 'invoices', { decision: 'hand_over', organism_id: otherOrg }), 403, 'NOT_ORGANISM_MEMBER');
  expectRefusal(await decide(alice, 'private', { decision: 'hand_over' }), 400, 'PLACE_NEEDED');
  expectRefusal(await decide(bob, 'invoices', { decision: 'hand_over', organism_id: orgId }), 404, 'NOT_FOUND');
  expectRefusal(await decide(alice, 'Not A Slug', { decision: 'keep' }), 400, 'INVALID_INPUT');
});

await test('4. alice hands "invoices" over: the document goes to a workspace the organism holds, the text leaves her record', async () => {
  const r = await decide(alice, 'invoices', { decision: 'hand_over', organism_id: orgId, lang: 'en' });
  assert(r.status === 200 && r.body.data.status === 'handed_over', `handed over: ${r.status} ${short(r.body)}`);
  const ho = r.body.data.handed_over;
  docId = ho.id;
  assert(ho.organism === orgId && typeof ho.ws === 'string' && typeof docId === 'string', `where it went: ${short(ho)}`);
  const own = await call('/v1/memory/handover.invoices', alice.token);
  assert(own.status === 200 && own.body.data.value.status === 'handed_over' && !('markdown' in own.body.data.value), `her record keeps the title and where it went: ${short(own.body.data?.value)}`);
  expectRefusal(await decide(alice, 'invoices', { decision: 'hand_over', organism_id: orgId }), 409, 'ALREADY_HANDED_OVER');
});

await test('5. alice keeps "reminders" and deletes "private"', async () => {
  const kept = await decide(alice, 'reminders', { decision: 'keep' });
  assert(kept.status === 200 && kept.body.data.status === 'kept', `kept: ${short(kept.body)}`);
  const del = await decide(alice, 'private', { decision: 'delete' });
  assert(del.status === 200 && del.body.data.status === 'deleted', `deleted: ${short(del.body)}`);
  const gone = await call('/v1/memory/handover.private', alice.token);
  assert(gone.status === 404, `the deleted topic is gone: ${gone.status}`);
  const list = await call('/v1/handover', alice.token);
  assert(list.body.data.counts.handed_over === 1 && list.body.data.counts.kept === 1 && list.body.data.counts.waiting === 1, `the counts: ${short(list.body.data.counts)}`);
});

await test('6. bob, the lead, lists the document with who handed it over, and alice\'s counts; dave sees the document and no counts', async () => {
  const r = await call(`/v1/organisms/${orgId}/handover`, bob.token);
  assert(r.status === 200, `lead's read: ${r.status} ${short(r.body)}`);
  const d = r.body.data;
  const doc = (d.documents as any[]).find(x => x.id === docId);
  assert(doc && doc.title === 'Monthly invoicing' && doc.from === alice.ghii && doc.from_name === 'Alice Leaving', `the document: ${short(d.documents)}`);
  const line = (d.lead.people as any[]).find(p => p.ghii === alice.ghii);
  assert(line && line.handed_over === 1 && line.waiting === 1 && line.account === 'open', `alice's line: ${short(line)}`);
  assert(!JSON.stringify(d).includes(DRAFT_WORD), 'the lead reads no draft text from the list');
  const member = await call(`/v1/organisms/${orgId}/handover`, dave.token);
  assert(member.status === 200 && (member.body.data.documents as any[]).some(x => x.id === docId) && member.body.data.lead === undefined, `a member's read: ${short(member.body.data)}`);
});

await test('7. carol, outside the organism, is refused its handover; no credential is refused', async () => {
  expectRefusal(await call(`/v1/organisms/${orgId}/handover`, carol.token), 403, 'ACCESS_DENIED');
  expectRefusal(await call(`/v1/organisms/${orgId}/handover`, null), 401);
  expectRefusal(await call('/v1/handover', null), 401);
  expectRefusal(await decide({ token: '' }, 'invoices', { decision: 'keep' }), 401);
});

await test('8. The operator reads counts per account, and the topics handed over by title only', async () => {
  const r = await call(`/v1/admin/handover?owner=${alice.name}`, operator.token);
  assert(r.status === 200, `operator's view: ${r.status} ${short(r.body)}`);
  const p = (r.body.data.people as any[])[0];
  assert(p && p.owner === alice.name && p.handed_over === 1 && p.waiting === 1, `the counts: ${short(p)}`);
  assert(p.topics[0]?.title === 'Monthly invoicing' && p.topics[0].organism === orgId, `the handed-over title: ${short(p.topics)}`);
  assert(!JSON.stringify(r.body).includes(DRAFT_WORD), 'no draft text');
  const all = await call('/v1/admin/handover', operator.token);
  assert(all.status === 200 && (all.body.data.people as any[]).some(x => x.owner === alice.name), 'the whole node\'s list names her');
});

await test('9. The operator\'s one-record read refuses alice\'s waiting topic, and opens her plain record', async () => {
  const topicRead = await call(`/v1/admin/memory/${encodeURIComponent(alice.ghii)}/handover.suppliers`, operator.token);
  expectRefusal(topicRead, 403, 'ACCESS_DENIED');
  const kept = await call(`/v1/admin/memory/${encodeURIComponent(alice.ghii)}/handover.reminders`, operator.token);
  expectRefusal(kept, 403, 'ACCESS_DENIED');
  assert(!JSON.stringify(kept.body).includes(DRAFT_WORD), 'the refusal repeats no draft');
  const plain = await call(`/v1/admin/memory/${encodeURIComponent(alice.ghii)}/notes.plain`, operator.token);
  assert(plain.status === 200 && JSON.stringify(plain.body).includes(PLAIN_WORD), `the plain record opens: ${plain.status} ${short(plain.body)}`);
});

await test('10. The operator\'s memory search shows no excerpt of a topic, and finds the plain record', async () => {
  // The control: the same word finds alice's own topic for alice, so the operator's empty answer is the filter.
  const own = await call(`/v1/memory/search?q=${DRAFT_WORD}`, alice.token);
  assert(own.status === 200 && JSON.stringify(own.body.data).includes('handover.reminders'), `alice finds her own topic: ${own.status} ${short(own.body.data)}`);
  const topics = await call(`/v1/admin/memory/search?q=${DRAFT_WORD}&owner=${encodeURIComponent(alice.ghii)}`, operator.token);
  assert(topics.status === 200, `search: ${topics.status} ${short(topics.body)}`);
  const hits = JSON.stringify(topics.body.data);
  assert(!hits.includes(`${DRAFT_WORD} is closed`) && !hits.includes('Reminders go out') && !hits.includes('handover.'), `no topic in the hits: ${short(topics.body.data)}`);
  const plain = await call(`/v1/admin/memory/search?q=${PLAIN_WORD}&owner=${encodeURIComponent(alice.ghii)}`, operator.token);
  assert(plain.status === 200 && JSON.stringify(plain.body.data).includes('notes.plain'), `the plain record is found: ${short(plain.body.data)}`);
});

await test('11. An owner who does not run the node is refused the operator\'s view', async () => {
  const r = await call('/v1/admin/handover', alice.token);
  assert(r.status === 403, `alice: ${r.status} ${short(r.body)}`);
});

await test('11b. A topic handed over to a place deleted since reads "handed over, since removed": nothing waits, only her line can go', async () => {
  const temp = await call('/v1/organisms', alice.token, { body: { name: `Short-lived ${stamp}`, description: 'handover suite', type: 'project', join_policy: 'open' } });
  assert(temp.status === 201, `alice's own place: ${temp.status} ${short(temp.body)}`);
  const tempId = temp.body.data.organism.id as string;
  await writeTopic(alice, 'runbook', topic('Night runbook', { markdown: `Restart order. ${DRAFT_WORD}`, place: tempId }));
  const ho = await decide(alice, 'runbook', { decision: 'hand_over', organism_id: tempId, lang: 'en' });
  assert(ho.status === 200 && ho.body.data.status === 'handed_over', `handed over: ${ho.status} ${short(ho.body)}`);
  const gone = await call(`/v1/organisms/${tempId}`, alice.token, { method: 'DELETE' });
  assert(gone.status === 200, `the place is deleted: ${gone.status} ${short(gone.body)}`);

  const list = await call('/v1/handover', alice.token);
  const tp = (list.body.data.topics as any[]).find(t => t.topic === 'runbook');
  assert(tp && tp.status === 'handed_over_removed' && tp.markdown === null && tp.handed_over?.organism === tempId && tp.place?.id === tempId,
    `the topic reads handed over, since removed (it read "found" before): ${short(tp)}`);
  assert(list.body.data.counts.waiting === 1 && list.body.data.counts.handed_over === 1, `it neither waits nor counts as handed over: ${short(list.body.data.counts)}`);
  expectRefusal(await decide(alice, 'runbook', { decision: 'keep' }), 409, 'ALREADY_HANDED_OVER');
  expectRefusal(await decide(alice, 'runbook', { decision: 'hand_over', organism_id: orgId }), 409, 'ALREADY_HANDED_OVER');

  const op = await call(`/v1/admin/handover?owner=${alice.name}`, operator.token);
  const p = (op.body.data.people as any[])[0];
  assert(p && p.waiting === 1 && p.handed_over === 1, `the operator counts it as neither: ${short(p)}`);

  const del = await decide(alice, 'runbook', { decision: 'delete' });
  assert(del.status === 200 && del.body.data.status === 'deleted', `her own line goes: ${short(del.body)}`);
});

await test('12. After alice\'s account is erased the document stays with the team, and her line says the account is gone', async () => {
  const del = await call(`/v1/owners/${alice.name}`, alice.token, { method: 'DELETE' });
  assert(del.status === 200 || del.status === 202, `erase: ${del.status} ${short(del.body)}`);
  const r = await call(`/v1/organisms/${orgId}/handover`, bob.token);
  assert(r.status === 200, `lead's read: ${r.status} ${short(r.body)}`);
  assert((r.body.data.documents as any[]).some(x => x.id === docId), `the document stays: ${short(r.body.data.documents)}`);
  const line = (r.body.data.lead.people as any[]).find(p => p.ghii === alice.ghii);
  assert(line && line.account === 'gone' && line.waiting === 0, `her line: ${short(line)}`);
});

finish();
