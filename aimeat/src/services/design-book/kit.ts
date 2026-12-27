/**
 * @file src/services/design-book/kit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The KIT kind of the Design Book: a style kit (tyylipohja), the whole look of an app
 *   in one part, so a person's next app, or every new app of a company's members, starts in their
 *   own style (wish-omat-tyylipohjat-yrityksen-ja-k-ytt-j-n-jaettavissa).
 *
 *   THE BODY IS DATA: { reach, organism?, look, brand?, tokens?, genre?, ornament?, logo?, from_app? }. A
 *   look this node ships, the signature tokens on top of it (colours, faces, corners, motion; the
 *   same bench a look part runs, contrast-matrix pair proof included), the genre a new app forks
 *   from, the ornament set it wears, and its logo. Nothing in it is markup or script.
 *
 *   A KIT HAS A REACH, and it is the one part kind that does. `own`: only its proposer reads and
 *   takes it. `organism`: its proposer and the active members of one organism. `node`: everyone,
 *   once it is published, through the same earned path as a component. A kit inside a reach is
 *   published at once for that reach, because nobody else sees it; a kit for the whole node starts
 *   as proposed, unless it comes from an app its owner said turned out well. The record stays under
 *   the node's own system identity like every part (service.ts), stored `private` while its reach
 *   is narrower than the node, and the generic memory doors never serve a part (own-door-keys.ts),
 *   so the Design Book's reads are the one way in, and they ask kitReadable() here.
 *
 *   TAKEN LIKE A COMPONENT. A kit lives in the app's own code, so taking one writes nothing and
 *   answers what to build with: the genre to fork, the head stylesheet with the tokens, the app()
 *   line with the look and the logo, and the ornamentSet() line.
 * @structure KIT_PROMPT_PARAGRAPH · KIT_REACHES · KitBody · isKitPart · kitReach · validateKitBody · kitReadable · isActiveMember · assertAgentAdmitted · kitVisibility · kitStatusOnPropose · kitPreviewHtml · kitSnippet
 * @usage
 *   const body = validateKitBody({ reach: 'own', look: 'editorial', tokens: { '--ak-accent': '#1d4ed8/#93c5fd' } });
 *   if (!(await kitReadable(storage, nodeId, part, readerOwnerGhii))) throw notFound;
 * @version-history
 *   2026-12-27 — kitReadable: a closed account's node-wide part is kept from everybody else (consumer
 *     accounts phase 5).
 *   2026-12-25 — assertAgentAdmitted names an organism only to an account that has a relation to it
 *     (place/known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-15 — An agent an organism does not admit (agentAccess 'listed') reads no kit for that
 *     organism: kitReadable and isActiveMember take the principal, and assertAgentAdmitted refuses it
 *     with AGENT_NOT_ADMITTED (security review M15, F-eb86ccc3b2).
 *   v1.3.1 — 2026-11-20 — The from_app refusal names the app without `.html` (services/app-record/app-ref.ts).
 *   v1.3.0 — 2026-11-04 — A kit with no ornament set previews as a working screen in the real app shell,
 *     because what makes the office looks theirs (the tabs, the numbered contents, the bar in the
 *     company's colour) is the shell's, and the five-figure screen has none of it.
 *   v1.2.0 — 2026-11-04 — `brand`: one colour, from which kit-brand.ts works out the accent, the words on
 *     it and the accent as text per mode, proven on the kit's look. The head stylesheet carries those
 *     pairs on the look's element too, where a look re-declares the accent as text.
 *   v1.1.0 — 2026-10-30 — kitPreviewHtml: a kit previews as a page of its own (its bar and logo, and the
 *     five-figure screen in its look, tokens and ornament set). The generic look page made two kits on
 *     one look read as the same kit (Jouni, 2026-10-30).
 *   v1.0.0 — 2026-10-30 — Initial (wish-omat-tyylipohjat-yrityksen-ja-k-ytt-j-n-jaettavissa).
 */
import type { Storage } from '../../storage/interface.js';
import { LOOKS } from '../../data/atelier-looks.js';
import { ORNAMENT_SET_IDS } from '../../data/atelier-ornament-sets.js';
import { getAppTemplateIndex } from '../../data/app-templates.js';
import { validateSignatureTokens, AppUiError } from '../app-ui/validate.js';
import { localAccountName } from '../../utils/gaii.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { agentBarredMessage, barredAgentFor } from '../place/agent-access.js';
import { barredKnownAgent } from '../place/known-to.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { DesignBookError } from './internal/errors.js';
import { escapeHtml } from '../../utils/html-escape.js';
import { SET_STAGE, STAGE_CSS } from './internal/ornament.js';
import { BRAND_TOKENS, deriveBrandTokens, type BrandProof } from './internal/kit-brand.js';

/** Who reads a kit: its proposer alone, one organism's members, or everyone once it is published. */
export const KIT_REACHES = ['own', 'organism', 'node'] as const;
export type KitReach = (typeof KIT_REACHES)[number];

export interface KitBody {
  reach: KitReach;
  /** The organism whose members read it; only with reach "organism". */
  organism?: string;
  /** A look this node ships: the base every token below changes. */
  look: string;
  /** One brand colour as #rrggbb: the accent pairs below are worked out from it and proven (kit-brand.ts). */
  brand?: string;
  /** What the node worked out from `brand`, never taken from the caller. */
  brand_proof?: BrandProof;
  /** Signature token overrides on top of the look, benched as a look part's are. */
  tokens?: Record<string, string>;
  /** The genre a new app forks from. */
  genre?: string;
  /** The ornament set the app wears, in the set's own colours or the look's. */
  ornament?: { set: string; palette?: 'set' | 'look' };
  /** The app's square mark: an https or storage address, or a data:image of at most 8192 characters. */
  logo?: string;
  /** The app this kit was taken from, which is what a kit for the whole node earns publishing from. */
  from_app?: string;
}

/** The build specification's paragraph (build-atelier-prompt.ts, part `book`): the kit comes before the genre. */
export const KIT_PROMPT_PARAGRAPH = 'THE STYLE KIT COMES BEFORE THE GENRE. A new app asks `aimeat_designbook_kit` first '
  + '(GET /v1/designbook/kits/in-force), naming the `organism` when the app is built for one: the '
  + 'kit the person or their organism chose answers with what to fork, the head stylesheet, the '
  + 'app() line and the ornament line. Build in it unless the person asks otherwise; with no kit, '
  + 'pick a genre as below. A company with one brand colour makes its kit with `brand: "#rrggbb"` on the look `konserni`: '
  + 'the node works out the accent, the words on it and the accent as text, and proves them.\n\n';

/** The fields of a stored part the reach rules read. */
interface KitPart { kind: string; body: unknown; proposed_by_owner: string; status: string }

const SHAPE = 'A kit part\'s body is { reach: "own" | "organism" | "node", organism?, look, brand?, tokens?, genre?, ornament?: { set, palette?: "set" | "look" }, logo?, from_app? }';
const ORG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/;
const GENRE_RE = /^genre-[a-z0-9][a-z0-9-]{1,60}$/;
const FILENAME_RE = /^[a-z0-9][a-z0-9._-]{0,120}\.html$/i;
const LOGO_DATA_RE = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const LOGO_DATA_MAX = 8192;

export function isKitPart(part: Pick<KitPart, 'kind'>): boolean {
  return part.kind === 'kit';
}

/** A part's reach: a kit's own, and "node" for every other kind, which the whole node reads. */
export function kitReach(part: Pick<KitPart, 'kind' | 'body'>): KitReach {
  if (!isKitPart(part)) return 'node';
  const r = (part.body as { reach?: unknown } | null)?.reach;
  return (KIT_REACHES as readonly unknown[]).includes(r) ? r as KitReach : 'own';
}

/** The propose-time bench for a kit. Whether the proposer is a member of the organism and whether a grown genre stands need the store, so the service asks those. */
export function validateKitBody(o: Record<string, unknown>): KitBody {
  const reach = o.reach;
  if (!(KIT_REACHES as readonly unknown[]).includes(reach)) {
    throw new DesignBookError('BODY_INVALID', `${SHAPE}. "reach" says who reads it: "own" (you alone), "organism" (the members of one organism, named in "organism"), or "node" (everyone, once it is published).`, 422);
  }
  const out: KitBody = { reach: reach as KitReach, look: '' };
  if (reach === 'organism') {
    if (typeof o.organism !== 'string' || !ORG_RE.test(o.organism)) {
      throw new DesignBookError('BODY_INVALID', 'A kit for an organism names it: "organism": "<the organism id>". You must be an active member of it.', 422);
    }
    out.organism = o.organism;
  } else if (o.organism !== undefined) {
    throw new DesignBookError('BODY_INVALID', `"organism" goes with reach "organism" only. This kit's reach is "${String(reach)}".`, 422);
  }
  if (typeof o.look !== 'string' || !LOOKS.some((l) => l.id === o.look)) {
    throw new DesignBookError('BODY_INVALID', `A kit starts from a look this node ships ("look"). The looks it has: ${LOOKS.map((l) => l.id).join(', ')}.`, 422);
  }
  out.look = o.look;
  if (o.tokens !== undefined) {
    try {
      const tokens = validateSignatureTokens(o.tokens, o.look);
      if (Object.keys(tokens).length) out.tokens = tokens;
    } catch (err) {
      if (err instanceof AppUiError) throw new DesignBookError('BODY_INVALID', `The kit's tokens did not pass the bench — ${err.message}`, 422);
      throw err;
    }
  }
  if (o.brand !== undefined) {
    if (out.tokens?.['--ak-accent']) {
      throw new DesignBookError('BODY_INVALID', 'A kit takes "brand" or an --ak-accent pair in "tokens", not both: "brand" works the accent out for you.', 422);
    }
    const { tokens, proof } = deriveBrandTokens(String(o.brand), o.look);
    out.brand = proof.brand;
    out.brand_proof = proof;
    out.tokens = { ...(out.tokens ?? {}), ...tokens };
  }
  if (o.genre !== undefined) {
    if (typeof o.genre !== 'string' || !GENRE_RE.test(o.genre)) {
      throw new DesignBookError('BODY_INVALID', `"genre" names the genre a new app forks from, e.g. "${getAppTemplateIndex().find(t => t.kind === 'genre')?.id ?? 'genre-…'}". The Design Book lists them under kind genre.`, 422);
    }
    out.genre = o.genre;
  }
  if (o.ornament !== undefined) {
    const orn = o.ornament as { set?: unknown; palette?: unknown } | null;
    if (!orn || typeof orn !== 'object' || typeof orn.set !== 'string' || !ORNAMENT_SET_IDS.includes(orn.set)) {
      throw new DesignBookError('BODY_INVALID', `"ornament" is { set, palette? } with set one of ${ORNAMENT_SET_IDS.join(', ')}.`, 422);
    }
    if (orn.palette !== undefined && orn.palette !== 'set' && orn.palette !== 'look') {
      throw new DesignBookError('BODY_INVALID', '"ornament.palette" is "set" (the set\'s own colours, the default) or "look" (the kit\'s accent and spectrum).', 422);
    }
    out.ornament = { set: orn.set, ...(orn.palette ? { palette: orn.palette as 'set' | 'look' } : {}) };
  }
  if (o.logo !== undefined) {
    const logo = typeof o.logo === 'string' ? o.logo.trim() : '';
    const ok = (/^https:\/\/[^\s"'<>]{4,2000}$/.test(logo)) || (/^\/v1\/(pub|storage)\/[^\s"'<>]{1,1000}$/.test(logo))
      || (logo.length <= LOGO_DATA_MAX && LOGO_DATA_RE.test(logo));
    if (!ok) {
      throw new DesignBookError('BODY_INVALID', `"logo" is the app's square mark: an https address, a stored file (/v1/pub/…), or a data:image (png, jpeg, webp or svg+xml, base64) of at most ${LOGO_DATA_MAX} characters.`, 422);
    }
    out.logo = logo;
  }
  if (o.from_app !== undefined) {
    if (typeof o.from_app !== 'string' || !FILENAME_RE.test(o.from_app)) {
      throw new DesignBookError('BODY_INVALID', '"from_app" names your own published app the kit was taken from, e.g. "habits".', 422);
    }
    out.from_app = o.from_app;
  }
  return out;
}

/**
 * Whether this reader may see this part at all. Every kind but a kit, and a kit for the whole node,
 * answers true here (its status rules apply on top), unless its proposer's account is closed: then only
 * the proposer and the node's own identity read it. A narrower kit: its proposer, or for an
 * organism kit an active member of that organism; the node's own identity reads every part, for
 * the aging round. A reader with no session is null and reads no narrower kit.
 */
export async function kitReadable(
  storage: Storage, nodeId: string, part: KitPart, readerOwnerGhii: string | null, principal?: string | null,
): Promise<boolean> {
  const reach = kitReach(part);
  if (reach === 'node') {
    return !ownerWithheld(part.proposed_by_owner)
      || (readerOwnerGhii !== null && (readerOwnerGhii === part.proposed_by_owner || readerOwnerGhii === systemGhiiFor(nodeId)));
  }
  if (!readerOwnerGhii) return false;
  if (readerOwnerGhii === systemGhiiFor(nodeId) || readerOwnerGhii === part.proposed_by_owner) return true;
  if (reach !== 'organism') return false;
  const org = (part.body as KitBody).organism;
  return !!org && await isActiveMember(storage, org, readerOwnerGhii, principal);
}

/**
 * Whether this owner is an active member of this organism. With `principal`, an agent acting for the
 * owner counts only when the organism admits it (agentAccess 'listed', services/place/agent-access.ts).
 */
export async function isActiveMember(storage: Storage, organismId: string, ownerGhii: string, principal?: string | null): Promise<boolean> {
  if (principal && await barredAgentFor(storage, organismId, principal)) return false;
  const m = await storage.getMembership(organismId, localAccountName(ownerGhii));
  return !!m && m.status === 'active';
}

/**
 * Refuse an agent the organism does not admit, with the code /v1/organisms/:id answers. An agent whose
 * account has no relation to the organism passes here and meets the membership check, which answers
 * alike for a private organism and a missing one.
 */
export async function assertAgentAdmitted(storage: Storage, organismId: string, principal: string): Promise<void> {
  const barred = await barredKnownAgent(storage, organismId, { principal, owner: localAccountName(principal) });
  if (barred) throw new DesignBookError('AGENT_NOT_ADMITTED', agentBarredMessage(barred, principal), 403);
}

/** How the record is stored: a kit narrower than the node stays private; every other part is public once published. */
export function kitVisibility(part: KitPart): 'public' | 'members' | 'private' {
  if (kitReach(part) !== 'node') return 'private';
  return part.status === 'published' ? 'public' : 'members';
}

/**
 * The status a kit lands in. Inside its reach it is published at once: nobody else sees it, so
 * there is nobody to ask. For the whole node it keeps a status it already earned there, and is
 * otherwise published only when it earned it (from an app its owner kept), else proposed. A kit
 * that widens its reach from narrower to the node does not carry its narrower "published" along.
 */
export function kitStatusOnPropose(
  body: KitBody, prev: { status: string; body: unknown; kind: string } | null, earned: boolean,
): 'proposed' | 'published' | 'aging' {
  if (body.reach !== 'node') return 'published';
  const wasNode = prev && prev.kind === 'kit' && kitReach(prev) === 'node';
  if (wasNode && (prev.status === 'published' || prev.status === 'aging')) return prev.status as 'published' | 'aging';
  return earned ? 'published' : 'proposed';
}

/** The head stylesheet that puts a kit's tokens on a page: the accent pair per mode, every other token at :root. */
function kitCss(tokens: Record<string, string>): string {
  const plain: string[] = [];
  let pair = '';
  for (const [name, value] of Object.entries(tokens)) {
    if (isDerivedPair(name)) continue;
    if (name === '--ak-accent' && value.includes('/')) {
      const [light, dark] = value.split('/').map(s => s.trim());
      pair = `:root[data-theme="dark"] { --ak-accent: ${dark || light}; }`;
      plain.push(`--ak-accent: ${light};`);
    } else {
      plain.push(`${name}: ${value};`);
    }
  }
  return [`:root { ${plain.join(' ')} }`, pair, derivedPairsCss(tokens)].filter(Boolean).join('\n');
}

/** The two tokens only a brand colour sets, always a light/dark pair. */
function isDerivedPair(name: string): boolean {
  return name !== '--ak-accent' && (BRAND_TOKENS as readonly string[]).includes(name);
}

/**
 * The words on the accent and the accent as text. A look may re-declare these on its own element,
 * where a value at :root alone would lose, so they stand on the look's element as well.
 */
function derivedPairsCss(tokens: Record<string, string>): string {
  const names = Object.keys(tokens).filter(isDerivedPair);
  if (!names.length) return '';
  const half = (i: number): string => names.map((n) => {
    const parts = tokens[n]!.split('/').map((p) => p.trim());
    return `${n}: ${parts[i] || parts[0]};`;
  }).join(' ');
  return `:root, [data-ak-look] { ${half(0)} }\n:root[data-theme="dark"], :root[data-theme="dark"] [data-ak-look] { ${half(1)} }`;
}

/**
 * The kit's own values for its preview page, on the root and on the body that wears the look: a
 * look's sheet is `[data-ak-look='…']` on the body, so `body[data-ak-look]` outranks it there.
 */
function kitPreviewCss(tokens: Record<string, string>): string {
  const plain: string[] = [];
  let dark = '';
  for (const [name, value] of Object.entries(tokens)) {
    if (isDerivedPair(name)) continue;
    if (name === '--ak-accent' && value.includes('/')) {
      const [l, d] = value.split('/').map(s => s.trim());
      plain.push(`--ak-accent: ${l};`);
      dark = `:root[data-theme="dark"], :root[data-theme="dark"] .ak-app[data-ak-look], :root[data-theme="dark"] body[data-ak-look] { --ak-accent: ${d || l}; }`;
    } else {
      plain.push(`${name}: ${value};`);
    }
  }
  return [`:root, .ak-app[data-ak-look], body[data-ak-look] { ${plain.join(' ')} }`, dark, derivedPairsCss(tokens)].filter(Boolean).join('\n');
}

/**
 * The preview page for one kit: what makes it this kit, on one screen. Its look, with its own
 * colours, faces and corners on top; its logo and name in a bar; and the five-figure screen (a
 * card, a heading with its rule, a bar, a list, a foot strip) wearing its ornament set. Two kits
 * on the same look still differ here by everything they set, which a generic demo page hid.
 */
export function kitPreviewHtml(part: { title: string; summary: string; body: unknown }, theme: 'light' | 'dark' = 'light'): string {
  const body = part.body as KitBody;
  const css = body.tokens && Object.keys(body.tokens).length ? kitPreviewCss(body.tokens) : '';
  const set = body.ornament?.set;
  if (!set) return kitWorkingScreen(part.title, body, css, theme);
  const spec = JSON.stringify({ set: set ?? null, palette: body.ornament?.palette ?? 'set' }).replace(/</g, '\\u003c');
  const facts = [`look ${body.look}`, body.brand ? `brand ${body.brand}` : '', body.genre ? `starts from ${body.genre}` : '', set ? `ornaments ${set}` : ''].filter(Boolean).join(' · ');
  return [
    `<!DOCTYPE html><html lang="en" data-theme="${theme === 'dark' ? 'dark' : 'light'}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<link rel="stylesheet" href="/lib/aimeat-atelier.css">',
    `<style>${STAGE_CSS}\n${KIT_STAGE_CSS}\n${css}</style></head><body data-ak-look="${escapeHtml(body.look)}">`,
    '<main>',
    '<header class="kit-bar">',
    body.logo ? `<img class="kit-bar__logo" src="${escapeHtml(body.logo)}" alt="">` : `<span class="kit-bar__logo kit-bar__logo--none" aria-hidden="true">${escapeHtml(part.title.slice(0, 1).toUpperCase())}</span>`,
    `<span class="kit-bar__name">${escapeHtml(part.title)}</span>`,
    '</header>',
    `<header class="orn-head"><h1>${escapeHtml(part.title)}</h1><p>${escapeHtml(part.summary)}</p><p class="kit-facts">${escapeHtml(facts)}</p></header>`,
    `<section class="orn-stage">${SET_STAGE}</section>`,
    '</main>',
    '<script src="/v1/libs/aimeat-atelier.js"></scr' + 'ipt>',
    '<script>',
    `var SPEC = ${spec};`,
    'if (SPEC.set && window.AIMEAT && AIMEAT.atelier && AIMEAT.atelier.ornamentSet) {',
    '  var targets = {};',
    '  ["frame", "rule", "bar", "bullets", "strip"].forEach(function (r) { targets[r] = document.querySelector("[data-orn-role=" + r + "]"); });',
    '  AIMEAT.atelier.ornamentSet(SPEC.set, targets, SPEC.palette === "look" ? { palette: "look" } : {});',
    '}',
    '</scr' + 'ipt></body></html>',
  ].join('\n');
}

/**
 * The preview of a kit that wears no ornaments: one working screen in the real app shell, with its
 * side column, a heading, a marked proposal, a table, figures and actions. The words are the page's
 * own constants; only the kit's title and logo come from the part, as JSON with "<" escaped.
 */
function kitWorkingScreen(title: string, body: KitBody, css: string, theme: 'light' | 'dark'): string {
  const spec = JSON.stringify({ title, look: body.look, logo: body.logo ?? null }).replace(/</g, '\\u003c');
  return [
    `<!DOCTYPE html><html lang="en" data-theme="${theme === 'dark' ? 'dark' : 'light'}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<link rel="stylesheet" href="/lib/aimeat-atelier.css">',
    `<style>${css}</style></head><body>`,
    '<script src="/v1/libs/aimeat-atelier.js"></scr' + 'ipt>',
    '<script>',
    `var SPEC = ${spec};`,
    KIT_WORKING_SCREEN_JS,
    '</scr' + 'ipt></body></html>',
  ].join('\n');
}

const KIT_WORKING_SCREEN_JS = [
  'var K = AIMEAT.atelier; var none = function () {};',
  'var item = function (id, label, group, extra) { var o = { id: id, label: label, onPick: none }; if (group) o.group = group; for (var k in extra || {}) o[k] = extra[k]; return o; };',
  'var a = K.app({ title: SPEC.title, look: SPEC.look, logo: SPEC.logo || undefined, nav: "side", navLabel: "Pages", requireLogin: false, navItems: [',
  '  item("now", "Where you stand"), item("cal", "Calendar"), item("msg", "Messages", null, { count: 2 }), item("money", "Money"),',
  '  item("cust", "Customers", "More"), item("ai", "AI help", "More"), item("set", "Settings", "More") ],',
  '  onReady: function () {',
  '    if (a.nav) a.nav.set({ value: "ai" });',
  '    K.hero({ target: a.main, title: "AI help", sub: "The AI suggests and you decide. Nothing is recorded before you have looked at the rows.", parts: SPEC.look === "vuosikertomus" ? { before: "06" } : {} });',
  '    K.callout({ target: a.main, tone: "warn", text: "Remove health details before you paste text. The text goes to an AI model." });',
  '    var s = K.section({ target: a.main, title: "Check the suggestions" });',
  '    var p = document.createElement("p"); p.append("15 Dec at 12, "); var m = document.createElement("mark"); m.textContent = "a time with the harbour office"; p.append(m); p.append(", 200 €"); s.body.appendChild(p);',
  '    K.table({ target: s.body, columns: [{ key: "d", label: "Day" }, { key: "t", label: "Entry" }, { key: "n", label: "Sum", align: "right" }], rows: [{ id: 1, d: "15 Dec", t: "Harbour office", n: "200 €" }, { id: 2, d: "20 Nov", t: "Order the receipt rolls", n: "" }, { id: 3, d: "3 Nov", t: "Sale at the trade fair", n: "120 €" }] });',
  '    K.statRow({ target: a.main, tiles: [{ id: "a", label: "Suggested", value: 3 }, { id: "b", label: "Recorded", value: 0 }, { id: "c", label: "Together", value: 320, unit: "€" }] });',
  '    var bar = document.createElement("div"); bar.style.cssText = "display:flex;gap:8px;flex-wrap:wrap"; a.main.appendChild(bar);',
  '    [["ak-btn ak-btn--primary", "Add the chosen"], ["ak-btn", "Tell me where I stand"]].forEach(function (x) { var b = document.createElement("button"); b.className = x[0]; b.textContent = x[1]; bar.appendChild(b); });',
  '  } });',
].join('\n');

/** The kit page's own pieces: the bar with the logo, and the line of what the kit carries. */
const KIT_STAGE_CSS = [
  // The ground carries the kit's accent, so a shelf of kits on one look still reads as different kits.
  'body { background: color-mix(in srgb, var(--ak-accent) 10%, var(--ak-bg)); font-family: var(--ak-font, system-ui, sans-serif); }',
  'main { max-width: 1080px; padding-top: 24px; }',
  '.kit-bar { display: flex; align-items: center; gap: 14px; padding: 14px 20px; background: var(--ak-accent); border-radius: var(--ak-radius, 12px); }',
  '.kit-bar__logo { width: 44px; height: 44px; border-radius: var(--ak-radius-sm, 8px); object-fit: cover; }',
  '.kit-bar__logo--none { display: grid; place-items: center; background: var(--ak-surface); color: var(--ak-accent); font: var(--ak-weight-display, 700) 22px/1 var(--ak-font-display, Georgia, serif); }',
  '.kit-bar__name { font: var(--ak-weight-display, 600) 1.5rem/1.2 var(--ak-font-display, Georgia, serif); color: var(--ak-accent-ink); }',
  '.orn-head h1 { font-size: clamp(2rem, 5vw, 3.2rem) !important; color: var(--ak-accent-text); }',
  '.orn-head p { font-size: 1.15rem !important; }',
  '.kit-facts { margin-top: 10px !important; font-family: var(--ak-font-mono, monospace); font-size: 0.9rem !important; }',
  '.orn-set .orn-card, .kit-bar { border-radius: var(--ak-radius, 4px); }',
  '.orn-set .orn-card h2, .orn-set__title { font-size: 1.8rem; color: var(--ak-accent-text); }',
  '.orn-set p, .orn-set ul { font-size: 1.15rem; }',
].join('\n');

/** What taking a kit answers: what to fork, what to put in the head, and the two lines to call. */
export function kitSnippet(body: KitBody, title: string): {
  look: string; genre?: string; fork?: string; css?: string; app: string; ornament?: string; use: string;
} {
  const appOpts = [`title: '<your app\\'s name>'`, `look: '${body.look}'`, ...(body.logo ? [`logo: ${JSON.stringify(body.logo)}`] : [])];
  const orn = body.ornament
    ? `AIMEAT.atelier.ornamentSet('${body.ornament.set}', { frame: card, rule: hr, bar: meter, bullets: list, strip: foot }${body.ornament.palette === 'look' ? ", { palette: 'look' }" : ''});`
    : undefined;
  const css = body.tokens && Object.keys(body.tokens).length ? kitCss(body.tokens) : undefined;
  const steps = [
    `This is the style kit "${title}". Build the new app in it unless the person asks for something else.`,
    body.genre ? `Start from the genre ${body.genre}: fork it (aimeat_app_template_get, or GET /v1/app-templates/${body.genre}) and put the app's own words and sources in.` : 'Start from the Atelier shell or the genre that fits the app best.',
    css ? 'Put `css` in a <style> in the head, after the kit stylesheet: it sets the kit\'s colours, faces, corners and motion on the whole page. In a genre, its bridge rule reads the same tokens.' : '',
    `Open the app with \`app\` (the kit's look${body.logo ? ' and its logo' : ''}).`,
    orn ? 'Call `ornament` with your page\'s elements; leave out a role you do not want.' : '',
    'Name the kit in your page\'s build notes (`took`), and take it with aimeat_designbook_adopt once the app has a file name: that counts the use, which keeps the kit from aging.',
  ].filter(Boolean);
  return {
    look: body.look,
    ...(body.genre ? { genre: body.genre, fork: `/v1/app-templates/${body.genre}` } : {}),
    ...(css ? { css } : {}),
    app: `AIMEAT.atelier.app({ ${appOpts.join(', ')} });`,
    ...(orn ? { ornament: orn } : {}),
    use: steps.join(' '),
  };
}
