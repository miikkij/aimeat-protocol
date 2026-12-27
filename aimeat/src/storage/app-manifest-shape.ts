/**
 * @file src/storage/app-manifest-shape.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of a stored app manifest, held where both storage providers read one. A
 *   manifest is a JSON document, so its type in types/apps.ts is a promise no column checks. The app
 *   list reads the manifests of many accounts in one answer, and one manifest with a legal page that is
 *   null, or tags that are not a list, made the whole list answer 500 for everybody. A field that is not
 *   in its shape is therefore left out of what a read returns, and the rest of the manifest stays.
 *
 *   The rule is about TYPES only: a field that is absent stays absent, an unknown field passes through,
 *   and no value is judged by its meaning. A manifest where everything has its shape comes back as the
 *   same object. The stored row is not changed: a restore checks what it writes
 *   (services/app/restored-manifest.ts), and a row stored earlier is read safely.
 * @structure appManifestShape(value) · storedAppManifest(value)
 * @usage manifest: storedAppManifest(JSON.parse(row.manifest))
 * @version-history
 *   v1.1.0 — 2026-12-27 — dataModelOwed.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63).
 */
import type { AppManifest } from './types/apps.js';
import { APP_LEGAL_KINDS } from './types/apps.js';
import { normalizeAppManifestPacing } from './app-manifest-pacing.js';

/** A value in its shape (the same reference when nothing was wrong), or undefined when it has none. */
type Shape = (v: unknown) => unknown;

const str: Shape = v => (typeof v === 'string' ? v : undefined);
const num: Shape = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const bool: Shape = v => (typeof v === 'boolean' ? v : undefined);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const object: Shape = v => (isObject(v) ? v : undefined);

/** A list, without the elements that are not in their shape. */
const listOf = (item: Shape): Shape => v => {
  if (!Array.isArray(v)) return undefined;
  const kept = v.map(item);
  return kept.every((k, i) => k === v[i] && k !== undefined) ? v : kept.filter(k => k !== undefined);
};

/** An object used as a map, without the entries that are not in their shape. */
const mapOf = (item: Shape, keys?: readonly string[]): Shape => v => {
  if (!isObject(v)) return undefined;
  const kept = Object.entries(v).map(([k, x]) => [k, !keys || keys.includes(k) ? item(x) : undefined] as const);
  return kept.every(([k, x]) => x !== undefined && x === v[k]) ? v : Object.fromEntries(kept.filter(([, x]) => x !== undefined));
};

/**
 * An object with named fields. A named field that is present and not in its shape is left out, or takes
 * the value `instead` names for it; a `required` field with no value leaves the whole object out.
 */
const fields = (shape: Record<string, Shape>, opts: { required?: readonly string[]; instead?: Record<string, () => unknown> } = {}): Shape => v => {
  if (!isObject(v)) return undefined;
  let out = v;
  for (const [key, of] of Object.entries(shape)) {
    if (!Object.hasOwn(v, key) || v[key] === undefined) continue;
    const kept = of(v[key]);
    if (kept === v[key]) continue;
    if (out === v) out = { ...v };
    const value = kept === undefined ? opts.instead?.[key]?.() : kept;
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return (opts.required ?? []).every(k => out[k] !== undefined) ? out : undefined;
};

const none = () => [];
const strings = listOf(str);
const legalFormat: Shape = v => (v === 'markdown' || v === 'html' || v === 'url' ? v : undefined);
const gap = fields({ code: str, message: str, at: str });

const legalDoc = fields({
  format: legalFormat, content: str, updatedAt: str, updatedBy: str, aiProvenanceId: str,
  statement: fields({
    conformance: str, standard: str, checked: str, method: str, limitations: strings, language: str, contact: str,
  }, { instead: { limitations: none } }),
}, { required: ['format', 'content'] });

const manifestShape = fields({
  name: str, description: str, version: str, category: str, icon: str, authorDisplay: str,
  publishedBy: str, publishedByApp: str, licenseType: str, track: str,
  tags: strings, usesCortex: strings, descriptions: mapOf(str),
  screenshotPublic: bool, tourInviteOff: bool, dataModelOwed: bool,
  tollMorsels: v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined),
  roadmap: fields({ at: str, version: num, done: num, wanted: num }, { required: ['at'] }),
  draftNotice: fields({ text: str, by: str, at: str }, { required: ['text'] }),
  designSpec: fields({ at: str, by: str, version: num, revision: num, bytes: num }, { required: ['at'] }),
  tour: fields({
    tours: listOf(fields({ id: str, version: num, steps: listOf(object) }, { required: ['id', 'steps'] })),
    languages: strings,
  }, { required: ['tours'], instead: { languages: none } }),
  about: fields({ text: str, lang: str }, { required: ['text'] }),
  cortex: fields({ agents: listOf(object) }),
  configSchema: object,
  workspaces: listOf(fields({ contract: str, name: str, manifest: object, schemas: object, readme: str }, { required: ['contract', 'name', 'manifest'] })),
  intake: listOf(fields({ org: str, ws: str, formId: str }, { required: ['org', 'ws', 'formId'] })),
  forkedFrom: fields({ owner: str, filename: str, version: num, node: str }, { required: ['owner', 'filename'] }),
  aiPosture: fields({
    generates: strings, discloses: bool, publicInterest: bool, source: str, disclosureCallFound: bool, usesAi: bool,
    gap, models: strings, prefer: mapOf(strings), local: strings,
    roles: listOf(fields({ name: str, capabilities: strings, purpose: str, local: bool, context: num, params: object }, { required: ['name', 'capabilities'] })),
  }, { instead: { generates: none } }),
  formatMd: fields({ extension: str, action: str }, { required: ['extension', 'action'] }),
  marks: fields({
    badge: bool, install: bool, aiUse: bool, info: bool, tucked: bool, feedback: str, errorReports: bool, analytics: bool,
  }),
  authorship: fields({ name: str, declaredBy: str, declaredAt: str }, { required: ['name'] }),
  authorshipLog: listOf(fields({ at: str, by: str, action: str, name: str })),
  legal: mapOf(legalDoc, APP_LEGAL_KINDS),
  dataMap: fields({ spec: str, form: str, summary: str, heldRows: num, rowsWithoutWhy: num, missing: bool, docKey: str, at: str, gap: object }),
  specCheck: fields({ status: str, at: str }, { required: ['status'] }),
  protection: fields({ obfuscate: bool, domainLock: bool, watermark: bool, noRawDownload: bool }),
  seo: fields({
    index: bool, requestedAt: str, approvedBy: str, approvedAt: str, title: str, description: str,
    keywords: strings, image: str, lang: str, announcedAt: str,
  }),
}, { instead: { tags: none, usesCortex: none } });

/**
 * The manifest with every field in its shape: a field with another type is left out (the lists `tags`
 * and `usesCortex` become empty, because their readers expect a list), and a value that is no object at
 * all is an empty manifest. The same object when nothing was wrong.
 */
export function appManifestShape(value: unknown): AppManifest {
  return (manifestShape(value) ?? {}) as unknown as AppManifest;
}

/** A manifest as a provider hands it out: in its shape, with the pacing amount under its current name. */
export function storedAppManifest(value: unknown): AppManifest {
  return normalizeAppManifestPacing(appManifestShape(value));
}
