/**
 * @file src/services/agent/face.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agent Face convention: a published app's markdown read-surface for agents.
 *   An app publishes ONE public memory record `apps.{filename}.agentface` (a markdown string,
 *   ≤ 256 KB) under the app owner's GHII — the same record family as the WebMCP tool manifest
 *   `apps.{filename}.tools` (models/app-tool-schemas.ts). When a request for an app root URL
 *   prefers text/markdown (Accept negotiation, or ?format=md), the node serves that record; when
 *   the app declares no face, the app HTML is converted via htmlToMarkdown as a fallback. BOTH
 *   variants get a node-generated "## Agent affordances" footer (WebMCP tools, bound skills,
 *   catalog, /auth.md) so an agent landing on any app can discover how to act and learn.
 *   SECURITY (Rule 10): these are ANONYMOUS reads — the face record is served ONLY when
 *   visibility === 'public'; any other visibility (or a non-string / oversize value) is treated
 *   exactly like an absent record (fallback conversion, no error, no existence disclosure).
 * @structure
 *   - agentFaceKey(filename)             — the convention memory key
 *   - AGENT_FACE_MAX_BYTES               — 256 KB cap on the served face
 *   - loadPublicAgentFace(storage, nodeId, ownerName, filename, access) — the record, or null (private =
 *     absent; on a closed node the signed-in copy is the face)
 *   - loadPublicAgentFaceRecord(…) — the same, with the face record's own provenance id
 *   - buildAgentAffordances(config, ownerName, filename) — the footer both variants carry
 *   - serveAppAgentFace(res, config, storage, app, opts) — negotiate + send; false = caller serves bytes
 * @usage
 *   import { serveAppAgentFace } from './face.js';
 *   if (req.query.format === 'md' || (req.query.format === undefined && prefersMarkdown(req))) {
 *     if (await serveAppAgentFace(res, config, storage, app, { lang: formatMdLang(req.query.lang) })) return;
 *   }
 * @version-history
 *   2026-12-25 — `opts.readerIp`: the app's own action runs on the reader's share of the run slots (Jouni, 2026-12-25).
 *   2026-12-07 — On a closed node the face stored at the signed-in level is served: a public write is
 *     stored there, and the address served only the converted page.
 *   2026-11-21 — A face stored as a JSON-encoded string is decoded once when read (faceText), so an
 *     agent reads the markdown and not its escaped form (appdev pitfall
 *     publish/agentface-value-must-be-plain-text).
 *   2026-11-04 — The cached face carries MEMORY_ANY_LEVEL_TAG (codebase analysis 2026-11-03, item C4).
 *   v1.7.0 — 2026-10-27 — Readers who miss one face entry at once share one build; when the owner's
 *     extension runs are all taken the reader gets the stored face or the converted page, uncached
 *     (secaudit2026oct26, extension-system-run:request-driven-runs-outside-run-slot-pool). The body
 *     moved unchanged into composeAppAgentFace.
 *   v1.6.0 — 2026-10-25 — `opts.lang` (the reader's `?lang=`) reaches the app's own format-md action,
 *     and an app that declares one is cached per language.
 *   v1.5.0 — 2026-10-08 — A stored face is served with its own record when it carries one; the app's
 *     record, which describes the app's bytes, only for the converted page, the app's extension
 *     output, or a face without one (aiprov D18).
 *   v1.4.0 — 2026-10-02 — An app that declares aimeat-format-md answers itself: the owner's extension
 *     action runs first (services/app-format-md.ts), the stored face and the converted page after it.
 *   v1.3.1 — 2026-09-29 — The app catalogue line points to /v1/appcat instead of /app-catalog.html (Jouni).
 *   v1.3.0 — 2026-08-01 — TARGET-058: the face carries AI provenance on both layers — YAML
 *     frontmatter with the whole record and the response headers on the served document, plus ONE
 *     human-readable line in the BODY so an agent that summarises the page carries the statement
 *     forward instead of dropping it with the metadata.
 *   v1.0.0 — 2026-07-14 — Initial: Agent Face convention serving (phase 1)
 *   v1.2.0 — 2026-07-28 — buildAppAgentFace() split out of serveAppAgentFace() so the per-origin
 *     llms.txt / AGENTS.md / sitemap.md builders can compose the same body instead of each pointing
 *     at this one document (agent-readability phase 12b)
 *   v1.1.0 — 2026-07-21 — Resolve the face across owner-scope (GHII + the owner's agents/eco apps) so an
 *     owner's AGENT can publish a face for the owner's app — memory is keyed by the writer, so an
 *     MCP-agent write lands under its GAII; the serve path now finds the first PUBLIC copy in the union.
 */
import type { Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { ContentAccess } from '../../config/visibility.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { sendMarkdown, htmlToMarkdown } from '../markdown-negotiation.js';
import { cached, MEMORY_ANY_LEVEL_TAG, TTL } from '../cache.js';
import { getOwnerScopePublicMemory } from '../owner/memory.js';
import { renderAppMarkdown, FORMAT_MD_BUSY } from '../app/format-md.js';
import { logger } from '../../utils/logger.js';
import {
  loadServedProvenance, provenanceFrontmatter, provenanceMarkdownNote, setProvenanceHeaders,
} from '../ai/provenance-marks.js';

/** The memory key an app's agent face lives under (PUBLIC record, app owner's GHII) —
 *  same identifier family as the WebMCP tool manifest `apps.{filename}.tools`. */
export const agentFaceKey = (filename: string): string => `apps.${filename}.agentface`;

/** Hard cap on a served face. An oversize value is treated like an absent record (fallback). */
export const AGENT_FACE_MAX_BYTES = 256 * 1024;

/**
 * Load the app's PUBLIC agent-face markdown, or null. Anything short of a public record with a
 * markdown string body ≤ 256 KB — missing key, any non-public visibility, a non-string value,
 * oversize — returns null identically, so an anonymous reader cannot distinguish "no face" from
 * "private face" (Rule 10: no existence disclosure on anonymous reads).
 *
 * The record is resolved across the app owner's OWNER-SCOPE union (the owner's GHII + all the owner's
 * agents + eco apps), first PUBLIC copy GHII-first — memory is keyed by the writer, so an owner's agent
 * that publishes the face via MCP `memory_write` lands it under its own GAII; without the union the
 * owner-GHII-only lookup would miss it. A private copy on the same key never shadows a public one.
 */
export async function loadPublicAgentFace(
  storage: Storage,
  nodeId: string,
  ownerName: string,
  filename: string,
  access: { contentAccess?: ContentAccess },
): Promise<string | null> {
  return (await loadPublicAgentFaceRecord(storage, nodeId, ownerName, filename, access))?.text ?? null;
}

/**
 * The same face, with the face record's own provenance id when it carries one (aiprov D18). On a
 * closed node (`access`) the signed-in copy is the face, as getOwnerScopePublicMemory says.
 */
export async function loadPublicAgentFaceRecord(
  storage: Storage, nodeId: string, ownerName: string, filename: string, access: { contentAccess?: ContentAccess },
): Promise<{ text: string; aiProvenanceId?: string } | null> {
  const rec = await getOwnerScopePublicMemory(storage, nodeId, ownerName, agentFaceKey(filename), access);
  if (!rec) return null;
  if (typeof rec.value !== 'string' || rec.value.length === 0) return null;
  if (Buffer.byteLength(rec.value, 'utf-8') > AGENT_FACE_MAX_BYTES) return null;
  const text = faceText(rec.value);
  if (!text) return null;
  return { text, ...(rec.aiProvenanceId ? { aiProvenanceId: rec.aiProvenanceId } : {}) };
}

/**
 * The face's markdown. A writer that JSON-encoded the markdown before storing it (a quoted string
 * with literal \n) was served that literal text, quotes and backslashes included, to every agent
 * (appdev pitfall publish/agentface-value-must-be-plain-text). Such a value is decoded once; any
 * other value is served as it is.
 */
export function faceText(value: string): string {
  const v = value.trim();
  if (v.length < 2 || v[0] !== '"' || v[v.length - 1] !== '"') return value;
  try {
    const decoded: unknown = JSON.parse(v);
    return typeof decoded === 'string' ? decoded : value;
  } catch (err) {
    logger.debug('agent face: a quoted face is not a JSON string, served as written', { error: String(err) });
    return value;
  }
}

/**
 * The node-generated "## Agent affordances" footer appended to EVERY markdown variant of an app
 * (declared face and converted fallback alike): where to act (WebMCP tools), what to learn
 * (bound skills), where the app lives in the catalog, and how an agent registers on this node.
 */
export function buildAgentAffordances(config: AimeatConfig, ownerName: string, filename: string): string {
  const b = config.baseUrl;
  const o = encodeURIComponent(ownerName);
  const f = encodeURIComponent(filename);
  return `

## Agent affordances

- Act — WebMCP tool listing for this app: ${b}/v1/apps/${o}/${f}/webmcp
- Learn — skills bound to this app: ${b}/v1/apps/${o}/${f}/skills
- App catalog on this node (this app: ${ownerName}/${filename}): ${b}/v1/appcat
- Register an agent on this node (RFC 8628 device flow): ${b}/auth.md
`;
}

/** Decode app body bytes (Buffer / Uint8Array / string) to a UTF-8 string. */
function appHtml(app: AppRecord): string {
  const data = app.data as Buffer | Uint8Array | string;
  return typeof data === 'string' ? data : Buffer.from(data).toString('utf-8');
}

/**
 * Serve the app's markdown read-surface: the public agent-face record when one exists, else the
 * app HTML converted via htmlToMarkdown — both with the affordances footer, sent through
 * sendMarkdown (text/markdown; charset=utf-8, Vary: Accept, x-markdown-tokens; the fallback also
 * carries x-original-tokens). Returns false WITHOUT responding when the app is not HTML and
 * declares no face (nothing sensible to convert) — the caller then serves the bytes as usual.
 *
 * The built markdown is cached per app version (services/cache.ts): invalidated by the
 * `domain:memory` tag (REST memory writes) and `domain:apps` (republish); the short public TTL
 * is the backstop for write paths that don't emit (e.g. MCP memory_write).
 */
export async function buildAppAgentFace(
  config: AimeatConfig,
  storage: Storage,
  app: AppRecord,
  opts: { lang?: string; readerIp?: string } = {},
): Promise<{ markdown: string; fromFace: boolean; provenanceId?: string } | null> {
  // The reader's language (formatMdLang, already shaped by the caller) only reaches the app's own
  // action, so only an app that declares one gets a cache entry per language.
  const lang = app.manifest?.formatMd ? opts.lang : undefined;
  const key = `agentface:${app.ownerName}/${app.filename}:v${app.versionNumber}${lang ? `:lang=${lang}` : ''}`;
  // Readers who miss the same entry at once share one build, so one key starts one run of the app's
  // action (secaudit2026oct26, request-driven-runs-outside-run-slot-pool).
  const running = facesInFlight.get(key);
  if (running) return running;
  const building = (async () => {
    try {
      return await cached(key, TTL.public, async () => {
        // The app's own answer comes first (services/app/format-md.ts): an action of the owner's
        // extension, declared with aimeat-format-md. Null when the app declares none or the run
        // gave nothing, and then the stored face or the converted page answers as before.
        const rendered = await renderAppMarkdown({ storage, config }, app, { lang, readerIp: opts.readerIp });
        if (rendered === FORMAT_MD_BUSY) throw new FormatMdBusy();
        return composeAppAgentFace(config, storage, app, rendered);
        // The owner's extension action can read the owner's records of any level, so every memory
        // change drops the face.
      }, ['domain:memory', MEMORY_ANY_LEVEL_TAG, 'domain:apps']);
    } catch (err) {
      // No extension run is free for this reader: they get the stored face or the converted
      // page, and nothing is cached, so the next reader asks the action again.
      if (err instanceof FormatMdBusy) return composeAppAgentFace(config, storage, app, null);
      throw err;
    }
  })();
  facesInFlight.set(key, building);
  try {
    return await building;
  } finally {
    facesInFlight.delete(key);
  }
}

type AgentFace = { markdown: string; fromFace: boolean; provenanceId?: string };

/** Builds of a face entry in progress, by cache key. */
const facesInFlight = new Map<string, Promise<AgentFace | null>>();

/** Thrown inside the cached build so that a busy answer is never cached. */
class FormatMdBusy extends Error {}

/** The face from the app's own markdown (`rendered`), else the stored face, else the converted page. */
async function composeAppAgentFace(
  config: AimeatConfig, storage: Storage, app: AppRecord, rendered: string | null,
): Promise<AgentFace | null> {
  const isHtml = /html/i.test(app.mimeType);
  const stored = rendered === null
    ? await loadPublicAgentFaceRecord(storage, config.nodeId, app.ownerName, app.filename, config) : null;
  const face = rendered ?? stored?.text ?? null;
  // WHICH RECORD (aiprov D18): a stored face is its own text, written by whoever wrote that
  // record, so its own record comes first; the app's record describes the app's bytes, and is
  // the statement for the page converted from them, for the app's own extension output, and for
  // a stored face that carries no record of its own.
  const provenanceId = stored?.aiProvenanceId ?? app.aiProvenanceId;
  if (face === null && !isHtml) return null;
  const footer = buildAgentAffordances(config, app.ownerName, app.filename);
  const body = face ?? htmlToMarkdown(appHtml(app)).trimEnd();
  // TARGET-058: ONE human-readable provenance line, IN THE BODY. Frontmatter alone is not
  // enough — an agent asked to summarise this page carries the body forward and routinely drops
  // the metadata, so a statement that lives only in frontmatter stops existing the moment the
  // page is retold. It goes in here rather than in serveAppAgentFace() so the per-origin
  // llms.txt / AGENTS.md documents, which compose this same body, carry it too.
  const prov = await loadServedProvenance(storage, config, provenanceId);
  const note = provenanceMarkdownNote(prov);
  const noteBlock = note ? ['', '', note, ''].join('\n') : '';
  return { markdown: body + noteBlock + footer, fromFace: face !== null, ...(provenanceId ? { provenanceId } : {}) };
}

export async function serveAppAgentFace(
  res: Response,
  config: AimeatConfig,
  storage: Storage,
  app: AppRecord,
  opts: { lang?: string; readerIp?: string } = {},
): Promise<boolean> {
  const built = await buildAppAgentFace(config, storage, app, opts);
  if (built === null) return false;
  // The machine-readable half of the same statement: YAML frontmatter carrying the whole record, and
  // the AI-Disclosure / Link headers. Two layers on purpose — strip the frontmatter and the record
  // is still addressable; take the record offline and the frontmatter still says what was claimed.
  const prov = await loadServedProvenance(storage, config, built.provenanceId);
  setProvenanceHeaders(res, prov);
  const frontmatter = provenanceFrontmatter(prov);
  const doc = frontmatter.length
    ? ['---', ...frontmatter, '---', '', built.markdown].join('\n')
    : built.markdown;
  sendMarkdown(res, doc, built.fromFace ? undefined : appHtml(app));
  return true;
}

/** The app body as a string — exported so the per-origin document builders can reuse it. */
export function appHtmlText(app: AppRecord): string { return appHtml(app); }
