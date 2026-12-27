/**
 * @file src/services/handover/internal/place.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team's side of a handover: the three things an organism holds itself
 *   (services/place/own-namespace.ts).
 *
 *   1. THE WORKSPACE. One workspace per organism for handed-over knowledge, provisioned the first
 *      time somebody hands a topic over, registered and held under `organism:<id>`. A workspace's
 *      manifest and registry entry are held by whoever registered it, and a workspace whose holder
 *      is erased has no manifest left, so nobody reads it. A handed-over document therefore does not
 *      go into a member's workspace: its container must outlive every account, the author's included.
 *      The manifest is visible to the organism (`organism:<id>`), so every active member reads the
 *      workspace; its one document space takes writes from the organism's owners and admins.
 *   2. THE DOCUMENT. `organism.<id>.w.<ws>.shared.handover.<doc>.latest`, held by the organism,
 *      visible to the organism. The value is an ordinary document (`id`, `title`, `markdown`) plus a
 *      `handover` field: from whom (GHII and the display name at that moment), when, and the topic.
 *      The first line of the Markdown says the same in the author's language, for a reader that
 *      shows only the text.
 *   3. THE STATE. `organism.<id>.meta.handover`, held by the organism, private: which workspace it
 *      is, and per person the topics they handed over and how many of their topics waited when they
 *      last acted. It never holds a draft, a title of a waiting topic or anything a person kept.
 *
 *   WHO CALLS THIS. services/handover/topics.ts, from the person's own act. Nothing here asks who
 *   the caller is; the caller of these functions has decided that.
 * @structure stateKey · readPlaceState · ensureHandoverWorkspace · writeHandedOverDocument · recordPerson
 * @usage const { ws, wsName } = await ensureHandoverWorkspace(deps, organism, 'fi');
 * @version-history
 *   v1.0.1 — 2026-12-26 — The document carries the classification of its draft. A person's line is matched by
 *     the account, so the next holder of a name gets a line of their own.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */
import { randomInt } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, OrganismRecord, MemoryRecord } from '../../../storage/interface.js';
import { createT, type Locale } from '../../../i18n.js';
import { organismNamespace } from '../../place/own-namespace.js';
import { provisionWorkspace } from '../../workspace/provision.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { emitChange } from '../../event-bus.js';
import { displayPrefsFor, formatForPerson } from '../../display-prefs.js';
import { carryLabelToCopy, CopyLabelError } from '../../classification-answer/exits.js';
import { memoryTarget } from '../../classification/labels.js';
import { HANDOVER_SPACE, HandoverError, isLineOf, parsePlaceState, topicKey, type PlaceState, type PlacePerson } from '../contract.js';

export interface HandoverDeps { storage: Storage; config: AimeatConfig }

/** The key of an organism's handover state record. */
export function stateKey(organismId: string): string {
  return `organism.${organismId}.meta.handover`;
}

/** The organism's handover state; an empty one when nobody has handed anything over. */
export async function readPlaceState(storage: Storage, organismId: string): Promise<PlaceState> {
  const rec = await storage.getMemory(organismNamespace(organismId), stateKey(organismId));
  return parsePlaceState(rec?.value);
}

/** Give one of the organism's own meta records the organism's visibility, so its members read it. */
async function showToOrganism(storage: Storage, owner: string, key: string, organismId: string): Promise<void> {
  const rec = await storage.getMemory(owner, key);
  if (!rec || rec.visibility === `organism:${organismId}`) return;
  await storage.setMemoryIfVersion({ ...rec, visibility: `organism:${organismId}`, version: rec.version + 1, updatedAt: new Date().toISOString() }, rec.version);
}

/**
 * The organism's workspace for handed-over knowledge: the one its state names, or a new one. The
 * name and the readme are written once, in the language of the person who caused it.
 */
export async function ensureHandoverWorkspace(
  deps: HandoverDeps, organism: OrganismRecord, lang: Locale,
): Promise<{ ws: string; wsName: string }> {
  const { storage, config } = deps;
  const owner = organismNamespace(organism.id);
  const state = await readPlaceState(storage, organism.id);
  if (state.ws) {
    const manifest = await storage.getMemory(owner, `organism.${organism.id}.w.${state.ws}.meta.manifest`);
    if (manifest) return { ws: state.ws, wsName: state.wsName ?? state.ws };
  }
  const t = createT(lang);
  const name = t('handover.workspace.name');
  // The space's name is what a page heads the documents with and what an API call names: the
  // language's own words, in the characters a space name takes.
  const space = t('handover.workspace.space').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'handed-over';
  const made = await provisionWorkspace(storage, config, {
    orgId: organism.id, ownerName: owner, ownerGhii: owner, name,
    manifest: {
      name, kind: 'project', status: 'active', summary: t('handover.workspace.summary'),
      objectTypes: [{
        name: space, description: t('handover.workspace.space'), namespace: HANDOVER_SPACE,
        writeRole: 'admin', backing: 'memory', mode: 'document',
      }],
    },
    readme: `# ${name}\n\n${t('handover.workspace.readme')}`,
  });
  const root = `organism.${organism.id}.w.${made.ws}`;
  await showToOrganism(storage, owner, `${root}.meta.manifest`, organism.id);
  await showToOrganism(storage, owner, `${root}.meta.readme`, organism.id);
  await updateRecord(storage, owner, stateKey(organism.id), parsePlaceState,
    (cur) => ({ ...cur, ws: made.ws, wsName: name }), { tag: 'handover' });
  emitChange('organisms');
  return { ws: made.ws, wsName: name };
}

export interface HandedOverDocument {
  /** The author's GHII. */
  from: string;
  /** The author's display name now; it is what a reader sees after the account is gone. */
  fromName: string;
  topic: string;
  title: string;
  markdown: string;
  /** The provenance record of the draft, when the person's AI declared one. */
  aiProvenanceId?: string;
}

/**
 * Store one handed-over document under the organism. Answers the document's id and the moment.
 * The first line of the text names the author and the day, in `lang`.
 */
export async function writeHandedOverDocument(
  deps: HandoverDeps, organism: OrganismRecord, ws: string, doc: HandedOverDocument, lang: Locale,
): Promise<{ id: string; at: string; key: string }> {
  const { storage } = deps;
  const owner = organismNamespace(organism.id);
  const at = new Date().toISOString();
  const id = 'ho-' + Date.now().toString(36) + randomInt(36 ** 3).toString(36).padStart(3, '0');
  const key = `organism.${organism.id}.w.${ws}.${HANDOVER_SPACE}.${id}.latest`;
  // The day as the author writes days; with no regional format of their own, as the line's language does.
  const prefs = await displayPrefsFor(storage, doc.from);
  const day = formatForPerson({ ...prefs, region: prefs.region ?? (lang === 'en' ? 'en-GB' : lang) }, at, { dateStyle: 'short' });
  // The page reads the same string with its own `{name}` placeholders, so they are filled in here.
  const line = createT(lang)('handover.document.from').replace('{name}', () => doc.fromName).replace('{date}', () => day);
  const record: MemoryRecord = {
    key, ownerGaii: owner,
    value: {
      id, title: doc.title, markdown: `*${line}*\n\n${doc.markdown.trim()}\n`,
      handover: { from: doc.from, fromName: doc.fromName, at, topic: doc.topic },
    },
    visibility: `organism:${organism.id}`, tags: ['handover'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    ...(doc.aiProvenanceId ? { aiProvenanceId: doc.aiProvenanceId } : {}),
  };
  // The label of the draft goes on the document before its text is there, as every other copy does
  // (routes/memory/copy.ts): the team never reads the text under a lower one.
  try {
    await carryLabelToCopy(deps, memoryTarget(doc.from, topicKey(doc.topic)), memoryTarget(owner, key));
  } catch (err) {
    if (err instanceof CopyLabelError) throw new HandoverError(403, err.code, err.message);
    throw err;
  }
  if (!(await storage.createMemoryIfAbsent(record))) throw new Error(`The handed-over document ${id} exists already; try again.`);
  emitChange('memory');
  emitChange('organisms');
  return { id, at, key };
}

/**
 * Write one person's line in the organism's state: a newly handed-over topic when there is one, and
 * how many of their topics naming this organism still wait. `since` is when their account was registered.
 */
export async function recordPerson(
  storage: Storage, organismId: string,
  person: { ghii: string; since: string | null; name: string; waiting: number; added?: { topic: string; title: string; id: string; at: string } },
): Promise<void> {
  const now = new Date().toISOString();
  await updateRecord(storage, organismNamespace(organismId), stateKey(organismId), parsePlaceState, (cur) => {
    const existing = cur.people.find(p => isLineOf(p, person.ghii, person.since));
    // Nothing to say about a person who handed nothing over here and has nothing waiting.
    if (!existing && !person.added && person.waiting === 0) return UNCHANGED;
    if (existing && !person.added && existing.waiting === person.waiting && existing.name === person.name) return UNCHANGED;
    const topics = [...(existing?.topics ?? []).filter(t => t.topic !== person.added?.topic), ...(person.added ? [person.added] : [])];
    const next: PlacePerson = { ghii: person.ghii, name: person.name, topics, waiting: person.waiting, updatedAt: now };
    return { ...cur, people: [...cur.people.filter(p => p !== existing), next] };
  }, { tag: 'handover' });
}
