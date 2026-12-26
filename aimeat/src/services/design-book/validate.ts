/**
 * @file src/services/design-book/validate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a Design Book part must prove before it becomes a record (TARGET-074 phase 5).
 *
 *   THE BENCH RUNS AT PROPOSE TIME, NOT AT REVIEW TIME. The earned path is proposal → machine
 *   bench → human publish, and the bench is this file: a part whose body the node cannot prove
 *   valid never lands even as a proposal, and the refusal carries the validator's words so the
 *   proposer can act without a review round.
 *
 *   THE BOOK CARRIES ONLY KINDS THE NODE CAN PROVE. `layout` (a complete mosaic arrangement) and
 *   `fill` (a leiska — the same shape with <angle-bracket> placeholders) run the same validator
 *   every stored app layout passes. `look` (a signature token sheet + optional preset) and
 *   `motion` (the motion-token subset) run the signature-token bench, contrast-matrix pair proof
 *   included. `illustration` (art direction for the imagery pipeline) runs the imagery-style
 *   bench. `genre` names one of the node's served page templates. `ambient` (the one layer
 *   allowed to move at idle, with the look it was proven on) runs the ambient bench, which
 *   proves the preset on that look through the contrast matrix. A kind this file does not know
 *   is refused by name rather than stored on trust.
 * @structure DesignBookError · PART_KINDS · EFFECT_TARGETS · defaultEffectTarget() · MOTION_TOKENS ·
 *   PART_STATUSES · validatePartInput()
 * @usage
 *   const part = validatePartInput(raw);   // throws DesignBookError with worded refusals
 * @version-history
 *   v1.9.0 — 2026-10-30 — The KIT kind, the twelfth (kit.ts): a style kit with a reach, the whole look
 *     of an app a person, an organism or the whole node starts new apps from.
 *   v1.8.1 — 2026-10-30 — The ornament description names the sets ({ set }) beside the single figures.
 *   v1.8.0 — 2026-10-29 — The ORNAMENT kind, the eleventh (ornament.ts): one figure of the kit's
 *     ornaments with its knobs, proven against the ornaments registry.
 *   v1.7.0 — 2026-10-19 — The AVATAR kind, the tenth (avatar.ts): one SVG an agent starts its own
 *     picture from, benched by the reader its agent.avatar record is read with.
 *   v1.6.0 — 2026-09-28 — A motion recipe may carry the spring hand (--ak-spring-stiffness,
 *     -damping, -mass): the kit's live controls read it, so a recipe now says how things feel
 *     under the hand, not only how fast they enter.
 *   v1.5.0 — 2026-09-20 — A genre's body may name the proposer's own published app instead of a
 *     shipped template (grown-genre.ts), so the shelf of genres grows without a commit.
 *   v1.4.0 — 2026-09-20 — The COMPONENT kind, the ninth (component.ts): markup and a stylesheet an
 *     app made by hand, no script, every colour a page token. DesignBookError moved whole to
 *     errors.ts and is re-exported, because the component bench throws it and is called from here.
 *   v1.3.0 — 2026-09-05 — The EFFECT kind (wish-atelier-post-process-effects, stage 5): a body of
 *     { effect, params?, on?, look?, tokens? } through validateEffectSpec on the target it lands
 *     on (the hero band, a figure) or validatePostChain for the layer, the target defaulting from
 *     the registry (living to the layer, a band moment to the hero, a picture effect to the
 *     figure), the frame never a target.
 *   v1.2.0 — 2026-09-05 — The AMBIENT kind (wish-atelier-ambient-visuals): a body of
 *     { ambient, alpha?, speed?, look?, tokens? } through validateAmbientSpec on the part's look
 *     (or the first look the registry says the preset fits), "none" refused because a part that
 *     switches things off is an arrangement's choice; the look-name refusal is one helper now,
 *     shared by the look and ambient kinds; the unknown-kind sentence names genre and ambient.
 *   v1.1.0 — 2026-08-28 — THREE NEW KINDS, each with a bench that can prove it (TARGET-074):
 *     `look` (a signature token sheet + optional preset — the same token bench a layout's
 *     signature runs, contrast-matrix pair proof included), `motion` (the same sheet restricted
 *     to the motion tokens), and `illustration` (art direction as data, the imagery-style bench).
 *     The kind decides the body's shape and its bench in benchBodyFor().
 *   v1.0.0 — 2026-08-28 — Initial (TARGET-074 phase 5, slice 1).
 */
import {
  validateUiLayout, validateSignatureTokens, validateImageryStyle, validateAmbientSpec, validateEffectSpec,
  validatePostChain, AppUiError,
} from '../app-ui/validate.js';
import { LOOKS } from '../app-ui/registry.js';
import { getAppTemplates } from '../../data/app-templates.js';
import { AMBIENT_IDS, ambientById } from '../../data/atelier-ambients.js';
import { EFFECT_IDS, effectById } from '../../data/atelier-effects.js';
import { ORNAMENTS } from '../../data/atelier-ornaments.js';
import { ORNAMENT_SET_IDS } from '../../data/atelier-ornament-sets.js';
import { validateOrnamentBody } from './internal/ornament.js';
import { validateKitBody } from './kit.js';

import { DesignBookError } from './internal/errors.js';
import { validateComponentBody } from './component.js';
import { validateAvatarBody } from './internal/avatar.js';
import { isGrownGenreBody, validateGrownGenreBody } from './grown-genre.js';

export { DesignBookError } from './internal/errors.js';

/** The kinds the node can PROVE. Growing this list means growing the bench first. */
export const PART_KINDS = ['layout', 'fill', 'look', 'motion', 'illustration', 'genre', 'ambient', 'effect', 'component', 'avatar', 'ornament', 'kit'] as const;
export type PartKind = (typeof PART_KINDS)[number];

/** Where an effect part lands: a moment on the hero band, a picture effect on one figure, or a
 *  living pass over the ambient layer. Never the app frame: a filter on the frame makes it the
 *  containing block of every fixed control. */
export const EFFECT_TARGETS = ['hero', 'figure', 'layer'] as const;
export type EffectTarget = (typeof EFFECT_TARGETS)[number];

/** The target an effect lands on when the part names none: living motion goes to the layer, a
 *  band effect (a zone moment, or a pass that also plays a moment) to the hero, and everything
 *  that may sit on a picture to the figure. An unknown id says figure, so the bench words the
 *  refusal with the nearest name. */
export function defaultEffectTarget(id: string): EffectTarget {
  const e = effectById(id);
  if (!e) return 'figure';
  if (!e.motion.includes('still') && !e.motion.includes('moment')) return 'layer';
  if (e.volume.includes('zone') && !e.volume.includes('ground')) return e.post && e.motion.includes('living') ? 'layer' : 'hero';
  return 'figure';
}

/** The motion recipe's vocabulary: the signature tokens that ARE motion. */
export const MOTION_TOKENS = [
  '--ak-motion', '--ak-ease', '--ak-enter-distance', '--ak-enter-stagger', '--ak-tilt', '--ak-kinetic',
  '--ak-spring-stiffness', '--ak-spring-damping', '--ak-spring-mass',
] as const;

export const PART_STATUSES = ['proposed', 'published', 'aging', 'retired'] as const;
export type PartStatus = (typeof PART_STATUSES)[number];

/** A part id is an address other records hold forever: short, lowercase, hyphenated. */
const ID_RE = /^[a-z0-9][a-z0-9-]{2,60}$/;

export interface PartInput {
  id: string;
  kind: PartKind;
  title: string;
  summary: string;
  /** The kind decides the shape: a whole layout (layout/fill), a token sheet with an optional
   *  preset (look), a motion-token sheet (motion), or art direction (illustration). */
  body: Record<string, unknown>;
  tags: string[];
}

/**
 * The whole propose-time bench. Field checks first (cheap, worded), then the body through the
 * app-ui validator — the same code every adopt will run, so passing here IS the guarantee.
 */
export function validatePartInput(raw: unknown): PartInput {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DesignBookError('INVALID_PART', 'A part is an object: { id, kind, title, summary, body, tags? }.');
  }
  const p = raw as Record<string, unknown>;

  const id = typeof p.id === 'string' ? p.id.trim() : '';
  if (!ID_RE.test(id)) {
    throw new DesignBookError('INVALID_ID',
      'The part id is its permanent address: 3-61 characters, lowercase letters, digits and hyphens, starting with a letter or digit — like "cover-figure-wire".');
  }

  const kind = typeof p.kind === 'string' ? p.kind : '';
  if (!(PART_KINDS as readonly string[]).includes(kind)) {
    throw new DesignBookError('UNKNOWN_KIND',
      `"${kind}" is not a part kind this node can prove. It proves: ${PART_KINDS.join(', ')}. ` +
      '(layout = a complete mosaic arrangement; fill = the same shape with <placeholder> slots to fill; ' +
      'look = a signature token sheet with an optional preset; motion = a motion-token recipe; ' +
      'illustration = art direction for the imagery pipeline; genre = one of the node\'s served page ' +
      'templates, shown and forked rather than adopted; ambient = the animated layer behind an app, ' +
      'proven on a look; effect = a post-process filter on the hero band, a figure or the ambient ' +
      'layer, proven where it applies; component = markup and a stylesheet an app made by hand ' +
      'because the Book had nothing for it, every colour a page token and no script; ornament = an animated ' +
      'figure or a set of five the kit grows round elements; kit = a style kit, the whole look of an app ' +
      'that a person, an organism or the whole node starts new apps from.)');
  }

  const title = typeof p.title === 'string' ? p.title.trim() : '';
  if (!title || title.length > 80) {
    throw new DesignBookError('INVALID_TITLE', 'A part has a title of 1-80 characters — the name the gallery shows.');
  }
  const summary = typeof p.summary === 'string' ? p.summary.trim() : '';
  if (!summary || summary.length > 240) {
    throw new DesignBookError('INVALID_SUMMARY',
      'A part has a summary of 1-240 characters: what this arrangement is FOR, so a picker can choose without rendering it.');
  }

  const tags = Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === 'string').slice(0, 12) : [];

  const body = benchBodyFor(kind as PartKind, p.body);
  return { id, kind: kind as PartKind, title, summary, body, tags };
}

/** Each kind's own propose-time bench, every refusal in the underlying validator's words. */
function benchBodyFor(kind: PartKind, raw: unknown): Record<string, unknown> {
  try {
    if (kind === 'layout' || kind === 'fill') {
      return validateUiLayout(raw) as unknown as Record<string, unknown>;
    }
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new DesignBookError('BODY_INVALID', bodyShapeHint(kind), 422);
    }
    const o = raw as Record<string, unknown>;
    if (kind === 'illustration') {
      return validateImageryStyle(o) as unknown as Record<string, unknown>;
    }
    // A COMPONENT is markup and a stylesheet, no script, every colour a page token (component.ts).
    if (kind === 'component') {
      return validateComponentBody(o) as unknown as Record<string, unknown>;
    }
    // An AVATAR is one SVG an agent starts its own picture from, read as agent.avatar is (avatar.ts).
    if (kind === 'avatar') {
      return validateAvatarBody(o) as unknown as Record<string, unknown>;
    }
    // An ORNAMENT names one figure the kit draws, with its knobs inside their bounds (ornament.ts).
    if (kind === 'ornament') {
      return validateOrnamentBody(o) as unknown as Record<string, unknown>;
    }
    // A KIT is a whole style: a look, its tokens, the genre, the ornament set and the logo, with a reach (kit.ts).
    if (kind === 'kit') {
      return validateKitBody(o) as unknown as Record<string, unknown>;
    }
    // A GENRE points at one of the registry's genre templates — a complete committed page.
    // The Book PROVES and SHOWS it; taking one home is a FORK of the template, never a merge,
    // so adopt refuses this kind with the address (service.ts).
    if (kind === 'genre') {
      // OR IT GREW OUT OF AN APP: the body names the proposer's own published page, whose look is
      // its own (grown-genre.ts). Whose app it is and whether it earned the shelf needs the store,
      // so the service asks; this is the shape.
      if (isGrownGenreBody(o)) return validateGrownGenreBody(o) as unknown as Record<string, unknown>;
      const id = typeof o.template === 'string' ? o.template : '';
      const known = getAppTemplates().filter((t) => t.kind === 'genre').map((t) => t.id);
      if (!known.includes(id)) {
        throw new DesignBookError('BODY_INVALID',
          `A genre part's body is { "template": "<id>" } naming a genre template this node serves, or { "app": { "owner", "filename" }, "judgement": { "reach", "why" } } naming your own published page whose look is its own (its head says aimeat-register "custom:<name>"). It serves: ${known.join(', ')}.`, 422);
      }
      return { template: id };
    }
    // An AMBIENT carries one of the presets, the numbers, and the look it was proven on (the
    // first look the registry says it fits, when the part names none — the same look the
    // preview shows it on). "none" is an arrangement's choice and never a part.
    if (kind === 'ambient') {
      if (o.ambient === 'none') {
        throw new DesignBookError('BODY_INVALID',
          'An ambient part has one of the presets. "none" is an arrangement\'s choice, not a part: to switch a look\'s ambient off, store { "ambient": { "preset": "none" } } on the app\'s arrangement.', 422);
      }
      if (typeof o.ambient !== 'string') throw new DesignBookError('BODY_INVALID', bodyShapeHint(kind), 422);
      const look = o.look === undefined ? undefined : lookNameOrRefuse(o.look);
      const provenOn = look ?? ambientById(o.ambient)?.fitsLooks[0];
      const spec = validateAmbientSpec({ preset: o.ambient, alpha: o.alpha, speed: o.speed }, provenOn);
      const out: Record<string, unknown> = { ambient: spec.preset };
      if (spec.alpha !== undefined) out.alpha = spec.alpha;
      if (spec.speed !== undefined) out.speed = spec.speed;
      if (o.tokens !== undefined) {
        const tokens = validateSignatureTokens(o.tokens, look);
        if (Object.keys(tokens).length > 0) out.tokens = tokens;
      }
      if (look !== undefined) out.look = look;
      return out;
    }
    // An EFFECT lands on one of three targets and is proven where it lands, through the same
    // bench a stored layout's block passes: a moment on the hero band (the demo hero carries no
    // picture, so a picture effect refuses there and says so), a picture effect on the figure,
    // or a living pass over the ambient layer. The stored body keeps only the knobs that differ
    // from the defaults, the way a layout does.
    if (kind === 'effect') {
      if (typeof o.effect !== 'string') throw new DesignBookError('BODY_INVALID', bodyShapeHint(kind), 422);
      const look = o.look === undefined ? undefined : lookNameOrRefuse(o.look);
      const on = o.on === undefined ? defaultEffectTarget(o.effect) : o.on;
      if (!(EFFECT_TARGETS as readonly unknown[]).includes(on)) {
        throw new DesignBookError('BODY_INVALID',
          `An effect part applies to one of ${EFFECT_TARGETS.join(', ')} ("on"); "${String(on)}" is none of them. The app frame is never a target: a filter on the frame makes it the containing block of every fixed control.`, 422);
      }
      const spec = { id: o.effect, ...(o.params !== undefined ? { params: o.params } : {}) };
      const provenOn = look ?? effectById(o.effect)?.fitsLooks[0];
      let params: Record<string, number | string> | undefined;
      if (on === 'layer') {
        const first = validatePostChain([spec])[0]!;
        params = typeof first === 'string' ? undefined : first.params;
      } else {
        params = validateEffectSpec(spec, { component: on as string, look: provenOn, hasImage: false, at: 'effect' }).params;
      }
      const out: Record<string, unknown> = { effect: o.effect, on };
      if (params) out.params = params;
      if (o.tokens !== undefined) {
        const tokens = validateSignatureTokens(o.tokens, look);
        if (Object.keys(tokens).length > 0) out.tokens = tokens;
      }
      if (look !== undefined) out.look = look;
      return out;
    }
    // look and motion: a token sheet — the same bench a layout's signature runs, including the
    // contrast-matrix proof of an `--ak-accent` pair.
    const tokens = validateSignatureTokens(o.tokens, typeof o.look === 'string' ? o.look : undefined);
    if (Object.keys(tokens).length === 0) {
      throw new DesignBookError('BODY_INVALID',
        `A ${kind} part has at least one token — an empty sheet changes nothing and proves nothing.`, 422);
    }
    if (kind === 'motion') {
      for (const name of Object.keys(tokens)) {
        if (!(MOTION_TOKENS as readonly string[]).includes(name)) {
          throw new DesignBookError('BODY_INVALID',
            `"${name}" is not a motion token. A motion recipe covers exactly: ${MOTION_TOKENS.join(', ')} — anything more belongs in a look part.`, 422);
        }
      }
      return { tokens };
    }
    const out: Record<string, unknown> = { tokens };
    if (o.look !== undefined) out.look = lookNameOrRefuse(o.look);
    return out;
  } catch (err) {
    if (err instanceof AppUiError) {
      throw new DesignBookError('BODY_INVALID',
        `The part body did not pass the bench — ${err.message}`, 422);
    }
    throw err;
  }
}

/** A look this node ships, or the refusal that names them — the look and ambient kinds share it. */
function lookNameOrRefuse(value: unknown): string {
  if (typeof value !== 'string' || !(LOOKS as readonly string[]).includes(value)) {
    throw new DesignBookError('BODY_INVALID',
      `"${String(value)}" is not a look this node ships. The looks it has: ${LOOKS.join(', ')}.`, 422);
  }
  return value;
}

function bodyShapeHint(kind: PartKind): string {
  if (kind === 'illustration') return 'An illustration part\'s body is { style, palette_words? } — art direction as data.';
  if (kind === 'ambient') {
    return `An ambient part's body is { ambient: one of ${AMBIENT_IDS.join(', ')}, alpha?, speed?, look?, tokens? } — the layer behind the app, proven on the look.`;
  }
  if (kind === 'effect') {
    return `An effect part's body is { effect: one of ${EFFECT_IDS.join(', ')}, params?, on?: ${EFFECT_TARGETS.join(' | ')}, look?, tokens? } — a post-process filter, proven where it applies.`;
  }
  if (kind === 'avatar') return 'An avatar part\'s body is { svg: "<svg…>…</svg>" }: one SVG element, at most 256 kB, no DOCTYPE.';
  if (kind === 'ornament') return `An ornament part's body is { ornament: one of ${ORNAMENTS.filter((o) => !o.set).map((o) => o.id).join(', ')} or a set's figure such as art-deco-frame, params?, look? }: a figure the Atelier kit draws round an element; or { set: one of ${ORNAMENT_SET_IDS.join(', ')}, params?, look? }: five figures in one style.`;
  if (kind === 'kit') return 'A kit part\'s body is { reach: "own" | "organism" | "node", organism?, look, brand?, tokens?, genre?, ornament?: { set, palette? }, logo?, from_app? }: the whole look of an app, and who reads it.';
  if (kind === 'component') {
    return 'A component part\'s body is { prefix, html, css, use, judgement: { reach: "general" | "special", why }, from_app? }: markup and a stylesheet under one class prefix, every colour a var(--ak-…) token, no script.';
  }
  return `A ${kind} part's body is { tokens: { "--ak-…": "value" }${kind === 'look' ? ', look?' : ''} }.`;
}
