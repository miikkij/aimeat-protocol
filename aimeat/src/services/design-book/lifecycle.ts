/**
 * @file src/services/design-book/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Design Book's seeding and forgetting (TARGET-074 phase 5).
 *
 *   SEEDING: the six layout presets (app-ui/layouts.ts) become the Book's first PUBLISHED parts
 *   at boot, so a fresh node's Book is never an empty shelf — the first adopt has something
 *   proven to pick. Idempotent: a restart with the same registry writes nothing. A part the system
 *   seeded follows the registry when it changes (the leiskat were rewritten on 2026-09-05 and every
 *   node seeded before that kept the bare ones), with its status kept, so an operator who ages or
 *   retires a seeded part is never overruled by the next restart; a retired part is not touched at
 *   all. Every seed still passes the SAME bench a proposal passes; a preset the validator has
 *   stopped accepting is skipped with a log line, never stored on trust.
 *
 *   FORGETTING: the aging job answers "how does this go stale" for the Book itself — a published
 *   part nobody has adopted within the window is marked `aging` (still adoptable, visibly
 *   fading). Adoption is the heartbeat: DesignBookService.adopt() lifts an aging part straight
 *   back to published, so one real use un-fades it without an operator round. The same nightly
 *   round tells a proposer, once, that their stored component no longer passes the bench
 *   (component-notice.ts).
 * @structure seedDesignBook() · runDesignBookAgingJob() · AGING_AFTER_DAYS
 * @usage
 *   await seedDesignBook(storage, config);                    // server-bootstrap/service-init.ts
 *   scheduler.registerCoreHandler('designbook-aging', ...);   // services/core-jobs/core-jobs.ts
 * @version-history
 *   v1.8.2 — 2026-12-26 — The aging round ages only a part that is still published when it writes, and
 *     corrects the stored visibility of a part benched before the bench gave the right one (security
 *     review portion 84).
 *   v1.8.1 — 2026-10-30 — The aging round reads each part as the node itself, which reads a kit of any reach.
 *   v1.8.0 — 2026-10-30 — The eleven ornament sets are seeded published, one part each
 *     (data/atelier-ornament-sets.ts); a set's own figures are not seeded one by one.
 *   v1.7.0 — 2026-10-29 — The 23 ornament figures are seeded published (data/atelier-ornaments.ts).
 *   v1.6.0 — 2026-10-19 — The nine avatar templates are seeded published (data/agent-avatar-templates.ts).
 *   v1.5.0 — 2026-09-28 — The three spring hands (snappy, soft, heavy) are seeded published as
 *     `motion` parts from src/data/atelier-motions.ts.
 *   v1.4.0 — 2026-09-26 — The aging round reads the components that no longer pass the bench too, which
 *     every listing leaves out, so they fade like any part nobody takes; and it tells their proposers
 *     once (component-notice.ts).
 *   v1.3.0 — 2026-09-15 — A seeded part follows its registry entry when this build changes it, keeping
 *     its status; a retired part and a part someone else holds are left alone.
 *   v1.2.0 — 2026-09-05 — The nine EFFECTS are seeded published, each at its defaults where the
 *     registry says it lands (the hero band, the figure, the layer) on the first look it fits;
 *     the ambient seeds grow to nine with the generators, named
 *     (wish-atelier-post-process-effects, stages 3 and 5).
 *   v1.1.0 — 2026-09-05 — The six AMBIENTS are seeded published beside the six leiskat
 *     (ambient-<preset>, each on the first look it fits at its shelf alpha), through the same
 *     bench: a fresh node's AMBIENT shelf is never an empty wall, and prod gets them on the
 *     deploy restart with no publish round. The seed loop is one function now (pure
 *     extraction), so a third registry can join it (wish-atelier-ambient-visuals).
 *   v1.0.0 — 2026-08-28 — Initial (TARGET-074 phase 5, slice 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { UI_LAYOUT_PRESETS } from '../app-ui/layouts.js';
import { AMBIENTS, type AtelierAmbient } from '../../data/atelier-ambients.js';
import { EFFECTS, type AtelierEffect } from '../../data/atelier-effects.js';
import { MOTION_RECIPES } from '../../data/atelier-motions.js';
import { AVATAR_TEMPLATES } from '../../data/agent-avatar-templates.js';
import { ORNAMENTS } from '../../data/atelier-ornaments.js';
import { ORNAMENT_SETS } from '../../data/atelier-ornament-sets.js';
import { defaultEffectTarget } from './validate.js';
import { DesignBookService, PART_KEY_PREFIX, PART_KEY_RE, type DesignBookPart } from './service.js';
import { kitVisibility } from './kit.js';
import { DesignBookError, validatePartInput, type PartKind } from './validate.js';
import { stableStringify } from '../../utils/stable-json.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { noticeFailingComponents, valueOf } from './component-notice.js';

/** A published part with no adoption for this long fades to `aging`. One adopt un-fades it. */
export const AGING_AFTER_DAYS = 60;

/**
 * The six leiskat become the Book's first published parts. Runs at boot, creates only what is
 * missing, and every body goes through the bench — the seed has no side door either.
 */
export async function seedDesignBook(storage: Storage, config: AimeatConfig): Promise<void> {
  const book = new DesignBookService(storage, config);
  const system = systemGhiiFor(config.nodeId);
  await seedParts(book, system, UI_LAYOUT_PRESETS.map((preset) => ({
    id: `leiska-${preset.id}`,
    kind: 'fill',
    title: presetTitle(preset.id),
    summary: `${preset.summary} ${preset.fill}`.slice(0, 240),
    body: preset.layout as unknown as Record<string, unknown>,
    tags: ['leiska', 'seed'],
  })));
  // The six ambients, each on the first look it fits at its shelf alpha — the propose bench
  // proves the combination on that look, so a registry entry the matrix refuses is logged
  // here and never lands, which doubles as a drift check.
  await seedParts(book, system, AMBIENTS.map(ambientSeed));
  // The nine effects, each at its defaults where the registry says it lands (the hero band, the
  // figure, or the layer) on the first look it fits: the bench proves the target and the knobs.
  await seedParts(book, system, EFFECTS.map(effectSeed));
  // The three spring hands: how the kit's live controls feel, one adopt away.
  await seedParts(book, system, MOTION_RECIPES.map((m) => ({
    id: m.id, kind: 'motion', title: m.title, summary: m.summary,
    body: { tokens: { ...m.tokens } }, tags: ['motion', 'spring', 'seed'],
  })));
  // The avatar templates an agent starts its own picture from (data/agent-avatar-templates.ts).
  await seedParts(book, system, AVATAR_TEMPLATES.map((a) => ({
    id: a.id, kind: 'avatar', title: a.title, summary: a.summary, body: { svg: a.svg }, tags: [...a.tags],
  })));
  // The single ornament figures the kit draws, each previewed on the first look it was drawn for.
  // A set's five figures are not seeded one by one: the set is one part, shown whole.
  await seedParts(book, system, ORNAMENTS.filter((o) => !o.set).map((o) => ({
    id: `ornament-${o.id}`, kind: 'ornament', title: o.title, summary: o.summary,
    body: { ornament: o.id }, tags: ['ornament', o.wraps, 'seed'],
  })));
  // The ornament sets, each previewed as a whole screen: card, rule, bar, list and foot strip.
  await seedParts(book, system, ORNAMENT_SETS.map((s) => ({
    id: `ornament-set-${s.id}`, kind: 'ornament', title: `${s.title} ornament set`,
    summary: `${s.summary} Five figures: a frame, a rule, a bar, list bullets and a foot strip.`,
    body: { set: s.id }, tags: ['ornament', 'set', s.id, 'seed'],
  })));
}

/** A part the node seeds: the same shape a proposal carries. */
interface SeedPart {
  id: string;
  kind: PartKind;
  title: string;
  summary: string;
  body: Record<string, unknown>;
  tags: string[];
}

/** The parts of a part that a seed decides, normalised so a jsonb round trip is not a change. */
function seedShape(p: Pick<DesignBookPart, 'kind' | 'title' | 'summary' | 'body' | 'tags'>): string {
  return stableStringify({ kind: p.kind, title: p.title, summary: p.summary, body: p.body, tags: p.tags });
}

/**
 * Propose and publish each seed whose address is still free, and bring a seeded part the system
 * still holds up to this build's registry. A refusal is logged, never thrown.
 *
 * A part at a seed's address is updated only when the SYSTEM proposed it and it is not retired.
 * Nobody else can write a system part (propose refuses another owner's id), so the seed is its only
 * author; its status is the operator's and propose keeps it, so an aging part stays aging.
 */
async function seedParts(book: DesignBookService, system: string, seeds: SeedPart[]): Promise<void> {
  for (const seed of seeds) {
    try {
      const existing = await book.getRecordVersion(seed.id);
      if (existing === null) {
        await book.propose(system, seed, { principal: system });
        await book.setStatus(system, true, seed.id, 'published');
        continue;
      }
      const { part, owner } = await book.get(seed.id);
      if (owner !== system || part.status === 'retired') continue;
      if (seedShape(part) === seedShape(validatePartInput(seed))) continue;
      await book.propose(system, seed, { principal: system });
      logger.info(`design-book seed: "${seed.id}" changed in this build — updated, status ${part.status} kept`);
    } catch (err) {
      if (err instanceof DesignBookError) {
        // A seed the bench refuses is a REGISTRY drift, not a seeding problem: say so and move on.
        logger.warn(`design-book seed: "${seed.id}" refused by the bench — ${err.code}: ${err.message}`);
        continue;
      }
      throw err;
    }
  }
}

/** One ambient preset as a seeded part: the demo arrangement will wear it on its first fit. */
function ambientSeed(a: AtelierAmbient): SeedPart {
  return {
    id: `ambient-${a.id}`,
    kind: 'ambient',
    title: ambientTitle(a.id),
    summary: a.feel.slice(0, 240),
    body: { ambient: a.id, alpha: a.shelfAlpha, speed: a.defaultSpeed, look: a.fitsLooks[0] },
    tags: ['ambient', 'seed'],
  };
}

/** One seeded effect: the effect at its defaults, where it lands, on the first look it fits. */
function effectSeed(e: AtelierEffect): SeedPart {
  return {
    id: `effect-${e.id}`,
    kind: 'effect',
    title: effectTitle(e.id),
    summary: e.feel.slice(0, 240),
    body: { effect: e.id, on: defaultEffectTarget(e.id), look: e.fitsLooks[0] },
    tags: ['effect', 'seed'],
  };
}

/** The gallery card name for a seeded effect — the effect, spoken. */
function effectTitle(id: string): string {
  const names: Record<string, string> = {
    'scanlines': 'Scanlines',
    'vignette': 'The vignette',
    'duotone': 'Duotone',
    'recolour': 'Recolour',
    'distort': 'Rippled glass',
    'glitch': 'The glitch',
    'vhs': 'Worn tape',
    'ripple': 'The ripple',
    'kaleidoscope': 'The kaleidoscope',
  };
  return names[id] ?? id;
}

/** The gallery card name for a seeded ambient — the preset, spoken. */
function ambientTitle(presetId: string): string {
  const names: Record<string, string> = {
    'waves': 'The wave',
    'aurora': 'The aurora drift',
    'dust': 'Dust in the light',
    'grid': 'The floor grid',
    'static': 'Static',
    'ink': 'Ink wash',
    'plasma': 'Plasma',
    'lava': 'The lava lamp',
    'tunnel': 'The tunnel',
  };
  return names[presetId] ?? presetId;
}

/** The gallery card name for a seeded preset — the preset id, spoken. */
function presetTitle(presetId: string): string {
  const names: Record<string, string> = {
    'cover': 'Cover page',
    'dashboard': 'Dashboard',
    'browse': 'Browse grid',
    'work-queue': 'Work queue',
    'story-deck': 'Story deck',
    'guided-flow': 'Guided flow',
  };
  return names[presetId] ?? presetId;
}

/**
 * Store every part with the visibility its reach and status give (kit.ts kitVisibility). A part benched
 * before 2026-12-26 was stored `public` whatever it was. Only the visibility changes, decided again on
 * the record that is written; a part that has the right one is not written.
 */
async function correctPartVisibility(storage: Storage, config: AimeatConfig): Promise<void> {
  const system = systemGhiiFor(config.nodeId);
  const rightFor = (value: unknown) => {
    const part = valueOf<DesignBookPart>(value);
    return part ? kitVisibility(part) : null;
  };
  let corrected = 0;
  for (const { key, value, visibility } of await storage.listMemory(system, { prefix: PART_KEY_PREFIX, tags: ['designbook'] })) {
    if (!PART_KEY_RE.test(key) || [null, visibility].includes(rightFor(value))) continue;
    const written = await updateMemoryRecord(storage, system, key, (rec) => {
      const right = rec ? rightFor(rec.value) : null;
      return right === null || right === rec?.visibility ? UNCHANGED : { visibility: right };
    });
    if (written) corrected++;
  }
  if (corrected > 0) logger.info(`design-book: the stored visibility of ${corrected} part(s) corrected`);
}

/**
 * The nightly round. First the stored visibility of every part is set right where it differs. Then the
 * fade: published parts with zero adoptions past the window turn `aging`.
 * Operator-published parts fade exactly like seeded ones — the Book forgets by USE, not by rank.
 * A component that no longer passes the bench fades too, and its proposer is told once.
 */
export async function runDesignBookAgingJob(storage: Storage, config: AimeatConfig): Promise<void> {
  const book = new DesignBookService(storage, config);
  const system = systemGhiiFor(config.nodeId);
  await correctPartVisibility(storage, config);
  const cutoff = Date.now() - AGING_AFTER_DAYS * 24 * 60 * 60 * 1000;
  const rows = await book.list({ status: 'published', limit: 200 }, { withFailing: true });
  let faded = 0;
  for (const row of rows) {
    if (row.usage > 0) continue;
    // Read as the node itself, which reads a kit of any reach (kit.ts).
    const { part }: { part: DesignBookPart } = await book.get(row.id, system);
    const publishedAt = Date.parse(part.published_at ?? part.created_at);
    if (Number.isNaN(publishedAt) || publishedAt > cutoff) continue;
    // Only a part still published ages: one retired or demoted since it was read keeps that.
    if ((await book.setStatus(system, true, row.id, 'aging', 'published')).status === 'aging') faded++;
  }
  if (faded > 0) logger.info(`design-book aging: ${faded} unadopted part(s) faded to aging`);
  await noticeFailingComponents(storage, config);
}
