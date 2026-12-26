/**
 * @file src/services/matters/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a shared matter is kept, and who may open it. The matter is ONE record in the
 *   service namespace of the person who started it (services/service-records.ts), so the two people
 *   never hold copies that drift apart, and no memory route writes it. Each person has a small record
 *   of their own beside it (`matters.mine.<id>`): whose namespace holds the matter, and their private
 *   note. A person finds their matters through those, and through nothing else.
 *
 *   WHO MAY OPEN ONE. The account must have its own record of the matter AND be named in the matter's
 *   `people`, still invited or in. Anybody else is answered NOT_FOUND, as if there were no such matter,
 *   and so is the other person while the matter is a `draft`: it names them, and they have no record of it.
 *
 *   TWO WRITERS AT ONCE. Every change goes through changeMatter, which applies it to the live value
 *   and runs again when the other person's AI wrote first.
 *
 *   A DRAFT NAMES SOMEBODY WHO DOES NOT KNOW OF IT. The erasure of that person has to find it, and their
 *   own data export must not show it, so the reference is the node's: `matters.unsent.<name>.<id>` in the
 *   service namespace of `system@<node>`. It ends when the draft is sent, removed or expired.
 * @structure mayWrite · mayAgree · byOf · personIn · otherOf · mineOf · openMatter · changeMatter ·
 *   tellPages · sameAccount · createMatter · sendDraft · removeDraft · setNote · listMine ·
 *   withinUnansweredBound · refuseUnansweredWith · startedBy · eraseFromMatters
 * @version-history
 *   v1.1.1 — 2026-12-26 — withinUnansweredBound: the count of unanswered matters and the write that makes one
 *     reach the other person are one step per starter and person (run lock), so starts or sends at the same
 *     moment stop at UNANSWERED_WITH_ONE (change-prover of security review portion 69, fix FC69).
 *   v1.1.0 — 2026-12-26 — refuseUnansweredWith: one starter holds at most UNANSWERED_WITH_ONE matters with one
 *     person that the person has not joined, so another member cannot grow a person's list without bound
 *     (security review portion 69, F-e95baaa12b).
 *   v1.0.1 — 2026-12-23 — An erasure finds the drafts that name the account, passes over a person erased
 *     before, and no write beside it puts a matter back (change-prover).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { RunLock } from '../workflow/engine-lock.js';
import { serviceNamespaceOf, serviceRecords } from '../service-records.js';
import { MATTERS_WRITE_SCOPE, MATTERS_AGREE_SCOPE } from '../../utils/scope-coverage.js';
import { localAccountName } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import {
  MatterRefusal, isMatterId, CLOSED_TTL_HOURS, DRAFT_TTL_HOURS, MAX_RECORD_CHARS, OPEN_TTL_HOURS, UNANSWERED_WITH_ONE,
  type Matter, type MatterBy, type MatterDeps, type MatterMine, type MatterPerson,
} from './types.js';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const RECORD = 'matters.record.';
const MINE = 'matters.mine.';
const matters = (storage: Storage) => serviceRecords<Matter>(storage, RECORD, {
  parse: v => (isObject(v) && Array.isArray(v.people) && Array.isArray(v.points) ? v as unknown as Matter : null),
});
const mine = (storage: Storage) => serviceRecords<MatterMine>(storage, MINE, {
  parse: v => (isObject(v) && typeof v.owner === 'string' ? { owner: v.owner, note: typeof v.note === 'string' ? v.note : '' } : null),
});
/** The drafts that name one person: the node's own list, by the account name (a name has no dot). */
const unsentPrefix = (ghii: string) => `matters.unsent.${localAccountName(ghii)}.`;
const systemOf = (ghii: string) => `system@${ghii.slice(ghii.lastIndexOf('@') + 1)}`;
const unsentTo = (storage: Storage, ghii: string) => serviceRecords<{ owner: string }>(storage, unsentPrefix(ghii));

/** Written in the place of a person whose account was erased. */
const GONE = 'removed-account';
/** Delete one record for good: the ordinary delete keeps it in the bin, where it would still name an erased account. */
const drop = (storage: Storage, ghii: string, key: string) => storage.deleteMemorySubtree(serviceNamespaceOf(ghii), key);
/** What leads one person to a matter: their own record of it, or the node's reference to a draft that names them. */
async function dropReferences(storage: Storage, ghii: string, id: string): Promise<void> {
  if (ghii === GONE) return;
  await drop(storage, ghii, `${MINE}${id}`);
  await drop(storage, systemOf(ghii), `${unsentPrefix(ghii)}${id}`);
}
/** The matter and every record that leads to it. */
async function dropMatter(storage: Storage, m: Matter): Promise<void> {
  await drop(storage, m.people[0].ghii, `${RECORD}${m.id}`);
  for (const p of m.people) await dropReferences(storage, p.ghii, m.id);
}

const notFound = () => new MatterRefusal(404, 'NOT_FOUND', 'There is no such matter, or you are not in it.');

/** An account of this node, in person or through something holding the word. */
export function mayWrite(caller: CallerContext): void {
  if (caller.anonymous || caller.visitor) throw new MatterRefusal(403, 'ACCOUNT_REQUIRED', 'A shared matter is between two people who have an account on this node.');
  if (!caller.has(MATTERS_WRITE_SCOPE)) throw new MatterRefusal(403, 'SCOPE_DENIED', `Working on a shared matter in the owner's name needs the permission ${MATTERS_WRITE_SCOPE}.`);
}

/** Agreeing binds the person, so it has a word of its own. */
export function mayAgree(caller: CallerContext): void {
  mayWrite(caller);
  if (!caller.has(MATTERS_AGREE_SCOPE)) throw new MatterRefusal(403, 'SCOPE_DENIED', `Agreeing in the owner's name needs the permission ${MATTERS_AGREE_SCOPE}.`);
}

export const byOf = (caller: CallerContext, at: string): MatterBy =>
  ({ person: caller.ownerGhii, via: caller.principal, ai: !caller.inPerson, at });

/** Whether a matter is still only its starter's. */
const hiddenFrom = (m: Matter, ghii: string): boolean => m.state === 'draft' && m.people[0].ghii !== ghii;

export function personIn(m: Matter, ghii: string): MatterPerson {
  const p = m.people.find(x => x.ghii === ghii);
  if (!p || p.state === 'declined' || p.state === 'left' || hiddenFrom(m, ghii)) throw notFound();
  return p;
}
export const otherOf = (m: Matter, ghii: string): MatterPerson => m.people.find(p => p.ghii !== ghii)!;

export async function mineOf(storage: Storage, ghii: string, id: string): Promise<MatterMine> {
  const own = isMatterId(id) ? await mine(storage).get(ghii, id) : null;
  if (!own) throw notFound();
  return own;
}

export async function openMatter(storage: Storage, ghii: string, id: string): Promise<{ matter: Matter; note: string }> {
  const own = await mineOf(storage, ghii, id);
  const matter = await matters(storage).get(own.owner, id);
  if (!matter) throw notFound();
  personIn(matter, ghii);
  return { matter, note: own.note };
}

/** A record's hours are counted from its creation (storage), so the age is added to the time it is kept after this write. */
const ttlOf = (m: Matter): number =>
  Math.ceil(Math.max(0, Date.now() - Date.parse(m.created_at)) / 3_600_000)
  + (m.state === 'draft' ? DRAFT_TTL_HOURS : m.state === 'done' || m.state === 'ended' ? CLOSED_TTL_HOURS : OPEN_TTL_HOURS);

/**
 * Change the live matter in one conditional write. `change` edits the copy it is given and may run
 * again on a newer value, so it reads nothing but its argument; a refusal it throws writes nothing.
 */
export async function changeMatter(deps: MatterDeps, ghii: string, id: string, change: (m: Matter, at: string) => void): Promise<Matter> {
  const own = await mineOf(deps.storage, ghii, id);
  const current = await matters(deps.storage).get(own.owner, id);
  if (!current) throw notFound();
  const opts = { ttlHours: ttlOf(current) };
  const next = await matters(deps.storage).update(own.owner, id, live => {
    if (!live) throw notFound();
    const m = structuredClone(live);
    personIn(m, ghii);
    const at = new Date().toISOString();
    change(m, at);
    // One memory value has a limit (memoryMaxValueSizeKb), and both AIs read the matter whole.
    if (JSON.stringify(m).length > MAX_RECORD_CHARS) throw new MatterRefusal(409, 'MATTER_FULL', 'This matter is full. Propose an agreement on what is settled and start another matter for the rest.');
    m.updated_at = at;
    opts.ttlHours = ttlOf(m);
    return m;
  }, opts);
  if (next.state === 'draft') await keepUnsent(deps.storage, next);
  tellPages(next);
  return next;
}

/** The node's reference to a draft ends with the draft, so a change that keeps the draft longer keeps it too. */
async function keepUnsent(storage: Storage, m: Matter): Promise<void> {
  const other = m.people[1].ghii;
  if (other === GONE) return;
  try {
    // Only a reference that is still there: one that is gone was taken away by an erasure or a send.
    await unsentTo(storage, other).update(systemOf(other), m.id, live => { if (!live) throw notFound(); return live; }, { ttlHours: ttlOf(m) });
  } catch (err) {
    if (!(err instanceof MatterRefusal)) throw err;
  }
}

/** Both people's open pages read the matter again over the existing live stream; a draft is told to its starter only. */
export function tellPages(m: Matter): void {
  for (const p of m.people) if (!hiddenFrom(m, p.ghii)) emitChange('matters', p.ghii);
}

/** Whether the account is the one the matter was made with: an erased name can have a new holder. */
export async function sameAccount(storage: Storage, ghii: string, m: Matter): Promise<boolean> {
  const now = await storage.getGHII(ghii);
  return !!now && now.createdAt <= m.created_at;
}
const samePeople = (storage: Storage, m: Matter): Promise<boolean[]> => Promise.all(m.people.map(p => sameAccount(storage, p.ghii, m)));

export async function createMatter(deps: MatterDeps, m: Matter, note: string): Promise<void> {
  const [starter, other] = m.people;
  await matters(deps.storage).put(starter.ghii, m.id, m, { ttlHours: ttlOf(m) });
  await mine(deps.storage).put(starter.ghii, m.id, { owner: starter.ghii, note });
  if (m.state === 'draft') await unsentTo(deps.storage, other.ghii).put(systemOf(other.ghii), m.id, { owner: starter.ghii }, { ttlHours: ttlOf(m) });
  else await mine(deps.storage).put(other.ghii, m.id, { owner: starter.ghii, note: '' });
  // An account can be erased while this runs, and the next holder of its name must not find the matter.
  if ((await samePeople(deps.storage, m)).includes(false)) {
    await dropMatter(deps.storage, m);
    throw new MatterRefusal(404, 'NO_SUCH_PERSON', 'The other person\'s account was removed. The matter was not started.');
  }
  tellPages(m);
}

/**
 * Give a draft to the other person. Their own record of it is written first: until `open` has made it
 * an open matter that record opens nothing (personIn), and afterwards no failure can leave work that
 * reads as sent and that they cannot find. When their account went meanwhile, it is a draft again,
 * without their name. When the sender's account went, nothing of the matter stays.
 */
export async function sendDraft(deps: MatterDeps, m: Matter, open: () => Promise<Matter>): Promise<Matter> {
  const [starter, other] = m.people;
  const { storage } = deps;
  const gone = () => new MatterRefusal(404, 'NO_SUCH_PERSON', 'The other person\'s account was removed. The work was not sent.');
  if ((await samePeople(storage, m)).includes(false)) throw gone();
  await mine(storage).update(other.ghii, m.id, live => live ?? { owner: starter.ghii, note: '' });
  let sent: Matter;
  try {
    sent = await open();
  } catch (err) {
    // The matter went with the sender's account: the record just written leads nowhere and names them.
    if (!await matters(storage).get(starter.ghii, m.id)) await dropReferences(storage, other.ghii, m.id);
    throw err;
  }
  const [senderHere, receiverHere] = await samePeople(storage, m);
  if (senderHere && receiverHere) {
    await drop(storage, systemOf(other.ghii), `${unsentPrefix(other.ghii)}${m.id}`);
    return sent;
  }
  if (!senderHere) {
    await dropMatter(storage, m);
  } else {
    const at = new Date().toISOString();
    await changeLive(storage, starter.ghii, m.id, live =>
      (live.state === 'ended' ? live : withoutPerson({ ...live, state: 'draft', sent_at: undefined }, other.ghii, at)));
    await dropReferences(storage, other.ghii, m.id);
  }
  throw gone();
}

/** A draft its starter does not want any more, with every record of it. */
export async function removeDraft(deps: MatterDeps, m: Matter): Promise<void> {
  await dropMatter(deps.storage, m);
  tellPages(m);
}

/** Change a matter only while it exists: a matter deleted meanwhile is never written again. Null when it is gone. */
async function changeLive(storage: Storage, owner: string, id: string, change: (live: Matter) => Matter): Promise<Matter | null> {
  const opts = { ttlHours: OPEN_TTL_HOURS };
  try {
    return await matters(storage).update(owner, id, live => {
      if (!live) throw notFound();
      const next = change(live);
      opts.ttlHours = ttlOf(next);
      return next;
    }, opts);
  } catch (err) {
    if (err instanceof MatterRefusal) return null;
    throw err;
  }
}

export async function setNote(deps: MatterDeps, ghii: string, id: string, note: string): Promise<void> {
  await mine(deps.storage).update(ghii, id, live => {
    if (!live) throw notFound();
    return { ...live, note };
  });
  emitChange('matters', ghii);
}

/** Every matter the person is in. A record whose matter has ended its time is removed on the way. */
export async function listMine(storage: Storage, ghii: string): Promise<Array<{ matter: Matter; note: string }>> {
  const records = await mine(storage).list(ghii);
  if (!records.length) return [];
  // The ones this person started are in their own namespace and come in one read.
  const started = new Map((await matters(storage).list(ghii)).map(r => [r.key, r.value]));
  const found = await Promise.all(records.map(async ({ key, value }) => {
    const matter = value.owner === ghii ? started.get(key) ?? null : await matters(storage).get(value.owner, key);
    if (!matter) await dropReferences(storage, ghii, key);
    return matter ? { matter, note: value.note } : null;
  }));
  return found.filter((x): x is { matter: Matter; note: string } => {
    const me = x?.matter.people.find(p => p.ghii === ghii);
    return !!x && !!me && me.state !== 'declined' && me.state !== 'left' && !hiddenFrom(x.matter, ghii);
  });
}

const unansweredLocks = new WeakMap<Storage, RunLock>();

/**
 * Run `reach`, the write that makes a matter reach `other` (a start, or a draft sent), only while
 * `starter` holds fewer than UNANSWERED_WITH_ONE matters with them that they have not joined. The count
 * and the write are one step for each starter and person: the run lock of services/workflow/engine-lock.ts
 * in this process and its lease across processes, named by a hash of the two names, as
 * services/moderation-flags.ts takes it. Without it, starts sent at the same moment each read the count
 * before any of them wrote, and together passed the bound (change-prover of security review portion 69).
 * The lock is not re-entrant: `reach` must not take it again.
 *
 * `sending`: the draft `reach` sends is not counted, so the same send again (a retry after a lost
 * answer) finds the work it sent even when that send filled the last place.
 */
export async function withinUnansweredBound<T>(deps: MatterDeps, starter: string, other: Pick<MatterPerson, 'ghii' | 'name'>, reach: () => Promise<T>, sending?: string): Promise<T> {
  let lock = unansweredLocks.get(deps.storage);
  if (!lock) {
    lock = new RunLock(deps.storage, deps.config);
    unansweredLocks.set(deps.storage, lock);
  }
  const name = createHash('sha256').update(`${starter}\n${other.ghii}`).digest('hex').slice(0, 32);
  return lock.run(`matters-unanswered.${name}`, async () => {
    await refuseUnansweredWith(deps.storage, starter, other, sending);
    return reach();
  });
}

/**
 * Refuse a new matter that would reach `other` when `starter` already holds UNANSWERED_WITH_ONE with
 * them that they have not joined: still invited, or said no to. Each such matter is one read of the
 * other person's list and home page until its time ends, so one member could otherwise grow another's
 * list by 20 a day for a year (security review portion 69, F-e95baaa12b). A draft reaches nobody and
 * is not counted. It reads the starter's own matters, one list read.
 */
async function refuseUnansweredWith(storage: Storage, starter: string, other: Pick<MatterPerson, 'ghii' | 'name'>, sending?: string): Promise<void> {
  const held = (await matters(storage).list(starter)).filter(({ key, value: m }) => key !== sending && m.state !== 'draft'
    && m.people[0]?.ghii === starter && m.people[1]?.ghii === other.ghii
    && (m.people[1].state === 'invited' || m.people[1].state === 'declined')).length;
  if (held >= UNANSWERED_WITH_ONE) {
    throw new MatterRefusal(429, 'TOO_MANY_UNANSWERED', `${other.name} has not joined ${held} of the matters you started with them, or said no to them. Wait until they answer one, or settle what you need in a matter they are in.`);
  }
}

/** The matters one person started, for the counts of a team (work.ts teamWorkDigest). */
export async function startedBy(storage: Storage, ghii: string): Promise<Matter[]> {
  return (await matters(storage).list(ghii)).map(r => r.value);
}

/**
 * The account is erased (services/owner/erasure.ts). What it started goes with it; in a matter another
 * person started, its words, its name and its account name are taken out and the matter ends. An
 * agreement both made stays in the other person's own memory: it is that person's record of what they
 * agreed, as a message they received is. Its own records are in the account's service namespace, which
 * the erasure removes as a whole. It runs inside the erasure's transaction, so the people whose matters
 * changed are returned and told by the caller after the commit.
 *
 * `startedBefore`: the run after the commit (erasure-sweeps.ts), for a matter another person started
 * while the transaction was open. Only matters made before that time: the later ones are the next holder's.
 */
export async function eraseFromMatters(storage: Storage, ghii: string, startedBefore?: string): Promise<string[]> {
  const at = new Date().toISOString();
  const changed: string[] = [];
  const found = [...await mine(storage).list(ghii), ...await unsentTo(storage, ghii).list(systemOf(ghii))];
  for (const { key, value } of found) {
    const m = await matters(storage).get(value.owner, key);
    if (startedBefore && (!m || m.created_at >= startedBefore)) continue;
    if (m && value.owner === ghii) {
      // The other person can have been erased before this one.
      const other = m.people.find(p => p.ghii !== ghii && p.ghii !== GONE);
      await dropMatter(storage, m);
      if (other && m.state !== 'draft') changed.push(other.ghii);
    } else if (m && await changeLive(storage, value.owner, key, live => withoutPerson(live, ghii, at))) {
      changed.push(value.owner);
    }
    await dropReferences(storage, ghii, key);
  }
  return changed;
}

function withoutPerson(live: Matter, ghii: string, at: string): Matter {
  const gone: MatterBy = { person: GONE, via: GONE, ai: false, at };
  const by = (b: MatterBy): MatterBy => (b.person === ghii ? gone : b);
  if (!live.people.some(p => p.ghii === ghii)) return live;
  // A draft is the sender's own work, which the other person never saw: it stays, and names nobody.
  if (live.state === 'draft') {
    return {
      ...live, people: live.people.map(p => (p.ghii === ghii ? { ghii: GONE, name: '', state: 'left' as const, at } : p)),
      proposal: live.proposal && { ...live.proposal, tasks: live.proposal.tasks.map(t => (t.who === ghii ? { ...t, who: GONE } : t)) },
    };
  }
  return {
    ...live, state: 'ended', updated_at: at, proposal: null, agreement: null,
    ended: { reason: 'account-removed', by: gone },
    people: live.people.map(p => (p.ghii === ghii ? { ghii: GONE, name: '', state: 'left' as const, at } : p)),
    points: live.points.map(p => ({
      ...p, ...(p.by.person === ghii ? { text: '', basis: undefined, withdrawn: true, by: gone } : {}),
      ...(p.answer ? { answer: p.answer.by.person === ghii ? { text: '', by: gone } : { ...p.answer, by: by(p.answer.by) } } : {}),
    })),
  };
}
