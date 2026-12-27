/**
 * @file library-packs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Serves the library-pack registry — the per-library AI documentation surface
 *   of the Library Acceleration Program. GET /v1/library-packs returns the compact index
 *   (no aiDoc/changelog); GET /v1/library-packs/:id returns one pack WITH its full AI usage
 *   doc (ai_doc), changelog and rendered include lines. Public data (CORS *), no auth — this
 *   is what the build-app prompt tells AIs to fetch before using a capability pack.
 *
 *   Two pack sources merge into one index:
 *   - scope 'node': the static curated registry (src/data/library-packs.ts).
 *   - scope 'community': ACTIVE + PUBLIC user-installed cortex extensions that ship a lib
 *     component — the shape the profile→Extensions generator produces (type:prompt doc +
 *     type:lib api_surface + version). Their type:prompt content serves as the ai_doc, so a
 *     user-published library is discoverable/usable by build-time AIs exactly like node packs.
 * @structure libraryPacksRouter(config, storage) → Router · communityPackIndex() ·
 *   communityPackDetail() · libraryPackIds()
 * @usage app.use(libraryPacksRouter(config, storage)) from routes-loader.
 * @version-history
 *   2026-12-27 — A closed account's community pack is neither listed nor read (consumer accounts phase 5).
 *   2026-12-26 — The proofs are read by the keys of the listed packs, so other records under the same key
 *     prefix cannot fill the read (security review portion 63, F-f460fe92db).
 *   2026-12-19 — GET /v1/library-packs/:id: the guide starts with when to use the library, when not
 *     and its smallest example; ?view=core answers the core of a long guide with one line per part,
 *     ?part=<id> one part (an unknown part is 404 with the parts named); guide_parts lists them.
 *   2026-12-19 — GET /v1/library-packs?need= answers the libraries that do what the need says
 *     (services/appdev/library-need.ts), in place of the index.
 *   2026-12-19 — A library the node's operator added (a cortex whose manifest says `spec.shelf: node`,
 *     services/cortex-record/library.ts) is listed with scope `node` and `added: true`. Every cortex entry
 *     carries its files, its licence facts and `licence_status`; the detail carries `used_by` and the
 *     kept versions, which a community pack's detail did not have.
 *   2026-11-19 — A community pack carries no tierHint (the Classic tiers are retired).
 *   2026-10-25 — A community pack's url is built by cortexLibPath, so a cortex named `<owner>/<name>`
 *     is served from its two segments (owner namespaces wish, secaudit2026oct22).
 *   v1.3.1 — 2026-09-26 — The proof ledger's writer is named with localAccountName (utils/gaii.ts),
 *     which keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.3.0 — 2026-09-03 — Every pack carries `used_by` from the dependency map (apps that include
 *     it, read from their source), and the index carries supersededBy and showcaseUrl. For the
 *     Libraries page (design canvas "AIMEAT Kirjastot-sivu").
 *   v1.2.0 — 2026-08-15 — A community pack's proof ledger is read by KEY and by WRITER, not by the
 *     packId inside the value. `libpack.proofs.*` is an ordinary public memory prefix, so any owner
 *     could publish a record naming somebody else's pack and see their forged `proven_models`
 *     served on the landing page, the Libraries tab and llms.txt — and replace the real ledger
 *     outright when their record was scanned last. The write side had the owner gate from the
 *     start (contribution-proofs.ts:137); only the read trusted the value. E2E test-quality audit
 *     finding A32.
 *   2026-07-19 — Self-reported acceleration proofs (AppDev KB Phase 8): community-pack + template proofs; self_reported labeling
 *   v1.1.0 — 2026-07-17 — community packs: active+public user cortexes with a lib component
 *     appear in the index (scope 'community') and serve their type:prompt doc as ai_doc.
 *   v1.0.0 — 2026-07-16 — initial: index + by-id endpoints over the library-pack registry
 *     (Library Acceleration Program, Phase 1).
 */
import { Router } from 'express';
import { cortexLibPath } from '../services/component-address/address.js';
import type { AimeatConfig } from '../config.js';
import type { Storage, CortexExtensionRecord, MemoryRecord } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { getLibraryPacks, getLibraryPackIndex, getLibraryPack, renderPackText } from '../data/library-packs.js';
import { localAccountName } from '../utils/gaii.js';
import { dependencyIndex, visibleAppRefs, usedBySummary, byHandSummary } from '../services/dependency-map.js';
import { libraryFactsOf, licenceStatusOf, nodeShelfNames, mainLibOf, libraryFilesOf } from '../services/cortex-record/library.js';
import { listVersions } from '../services/component-address/versions.js';
import { librariesForNeed } from '../services/appdev/library-need.js';
import { renderGuide, guideParts } from '../data/library-packs/guide.js';
import { logger } from '../utils/logger.js';
import { contentWithheld } from '../storage/withheld.js';

/** The public memory prefix the proof ledger lives under — packProofsKey() in
 *  services/component/contribution-proofs.ts builds the same string on the write side. */
const PACK_PROOFS_PREFIX = 'libpack.proofs.';

/** Known index categories a community pack may declare via labels.domain / tags. */
const KNOWN_CATEGORIES = new Set(['core', 'ai', 'ui', 'visualization', 'diagrams', 'canvas', 'game', '3d', 'realtime', 'economy', 'media']);

function communityCategory(ext: CortexExtensionRecord): string {
  const domain = (ext.labels && ext.labels.domain) || '';
  if (KNOWN_CATEGORIES.has(domain)) return domain;
  const tagHit = (ext.tags || []).find(t => KNOWN_CATEGORIES.has(t));
  return tagHit || 'ui';
}

/** ACTIVE + PUBLIC user cortexes with a lib component, minus the node-curated registry ids. */
async function communityExtensions(storage: Storage): Promise<CortexExtensionRecord[]> {
  const staticIds = new Set(getLibraryPacks().map(p => p.id));
  const all = await storage.listCortexExtensions({ status: 'active' });
  return all.filter(ext =>
    ext.visibility === 'public'
    && !contentWithheld(ext.installedBy, 'cortex', ext.name)
    && !staticIds.has(ext.name)
    && ext.components.some(c => c.type === 'lib'),
  );
}

/**
 * Compact index entry for a cortex library that is not in the registry: a community pack, or
 * (`nodeShelf`) a library the node's operator added to the node's own shelf. Same field shape as
 * the static index.
 */
function communityIndexEntry(ext: CortexExtensionRecord, baseUrl: string, nodeShelf: boolean = false) {
  const files = libraryFilesOf(ext);
  const lib = mainLibOf(ext) ?? (ext.components.find(c => c.type === 'lib') as unknown as { filename: string });
  const url = cortexLibPath(ext.name, lib.filename);
  const base = baseUrl.replace(/\/+$/, '');
  const facts = libraryFactsOf(ext);
  // A stylesheet the library brings is linked before its script; a worker or a .wasm is fetched by
  // the library itself from the address in `files`.
  const sheets = files.filter(f => f.asset && f.content_type.startsWith('text/css'))
    .map(f => `<link rel="stylesheet" href="${base}${cortexLibPath(ext.name, f.filename)}">`);
  return {
    id: ext.name,
    kind: 'cortex' as const,
    scope: nodeShelf ? 'node' as const : 'community' as const,
    // Always said of a library the operator added, never of what the node ships.
    ...(nodeShelf ? { added: true } : {}),
    category: communityCategory(ext),
    title: ext.shortName || ext.name,
    description: ext.description,
    url,
    include: [...sheets, `<script src="${base}${url}"></script>`],
    requires: [] as string[],
    version: ext.version,
    license: facts.licence || ext.license || 'unspecified',
    ...(facts.copyright ? { copyright: facts.copyright } : {}),
    ...(facts.source ? { source_url: facts.source } : {}),
    // What the installer said about the licence: 'unknown' without a licence or a holder.
    licence_status: licenceStatusOf(facts),
    files: files.map(f => ({ ...f, url: cortexLibPath(ext.name, f.filename) })),
    // The names the entry script adds to the page, as its manifest declares them.
    exports: mainLibOf(ext)?.exports ?? [],
    // What the library adds to the page, as its entry script declares it; else the script's name.
    apiSurface: nodeShelf
      ? (mainLibOf(ext)?.exports.join(', ') || lib.filename)
      : `AIMEAT (see ai_doc — community lib by ${ext.author || ext.installedBy})`,
    interviewTriggers: ext.tags || [],
    sizeEstimate: '?',
    // No AEB gate ran on a library installed on the running node, the operator's included — always preview.
    status: 'preview' as const,
  };
}

/** Full detail for a community cortex: ai_doc = its type:prompt content ({{node_url}} rendered). */
function communityPackDetail(ext: CortexExtensionRecord, baseUrl: string, nodeShelf: boolean = false) {
  const entry = communityIndexEntry(ext, baseUrl, nodeShelf);
  const prompt = ext.components.find(c => c.type === 'prompt') as { content?: string } | undefined;
  const lib = mainLibOf(ext);
  const doc = (prompt && prompt.content) || (lib && lib.api_surface) || ext.description;
  const base = baseUrl.replace(/\/+$/, '');
  if (nodeShelf) {
    return {
      ...entry,
      ai_doc: String(doc).replaceAll('{{node_url}}', base).replaceAll('{{BASE_URL}}', base),
      changelog: [
        { version: ext.version, date: (ext.activatedAt || ext.installedAt || '').slice(0, 10), summary: `Third-party library added to this node by its operator (${ext.installedBy}). Every version is kept: the address with @<version> after the name serves that version for good.` },
      ],
    };
  }
  return {
    ...entry,
    ai_doc: String(doc).replaceAll('{{node_url}}', base).replaceAll('{{BASE_URL}}', base),
    changelog: [
      { version: ext.version, date: (ext.activatedAt || ext.installedAt || '').slice(0, 10), summary: `Community cortex library published on this node by ${ext.installedBy}. Unvetted by the node operator — read the ai_doc and prefer node-scope packs when one covers the same need.` },
    ],
  };
}

/** Self-reported per-model proofs for community packs, keyed by pack id — one read of the public
 *  `libpack.proofs.{packId}` records of these packs (attached via aimeat_appdev_proof_attach).
 *
 *  The ledger belongs to the pack's owner: attachContributionProof writes it under that owner's
 *  GHII and refuses anybody else (services/component/contribution-proofs.ts:137). This read has to ask the
 *  same question, because `libpack.proofs.*` is an ordinary public memory prefix any owner may
 *  write. Two things decide a record here, and neither is the value: the KEY names the pack, and
 *  the WRITER must be that pack's owner. Keying off `value.packId` let a stranger's record claim
 *  another pack and — depending on scan order — replace the genuine ledger in this map. */
async function loadCommunityProofs(storage: Storage, exts: CortexExtensionRecord[]): Promise<Map<string, unknown[]>> {
  const out = new Map<string, unknown[]>();
  const ownerByPack = new Map(exts.map(e => [e.name, e.installedBy]));
  try {
    const items: MemoryRecord[] = [];
    const keys = [...ownerByPack.keys()].map(id => `${PACK_PROOFS_PREFIX}${id}`);
    for (let i = 0; i < keys.length; i += 1000) items.push(...await storage.getMemoryByKeysAnyOwner(keys.slice(i, i + 1000)));
    for (const rec of items) {
      const packId = rec.key.slice(PACK_PROOFS_PREFIX.length);
      const packOwner = ownerByPack.get(packId);
      if (rec.visibility !== 'public' || rec.archived || !packOwner || localAccountName(rec.ownerGaii) !== packOwner) continue;
      const v = rec.value as { proofs?: unknown[] } | null;
      // The ledger is the owner's own record; one an agent of theirs holds counts when there is no other.
      if (Array.isArray(v?.proofs) && (!out.has(packId) || !rec.ownerGaii.includes('#'))) out.set(packId, v.proofs);
    }
  } catch (err) { logger.warn('loadCommunityProofs: best-effort — packs serve without proofs', { error: String(err) }); }
  return out;
}

/** Attach self-reported proofs (+ passing-model summary) to a community entry. Proofs never
 *  upgrade the vetting status — a community pack stays `preview`; self_reported labels the trust. */
function withCommunityProofs<T extends { id: string }>(entry: T, proofsByPack: Map<string, unknown[]>): T & Record<string, unknown> {
  const proofs = proofsByPack.get(entry.id);
  if (!proofs || proofs.length === 0) return entry;
  const proven = proofs
    .filter((p): p is { model: string; verdict: string } => !!p && typeof p === 'object' && (p as { verdict?: string }).verdict === 'pass')
    .map(p => p.model);
  return { ...entry, proofs, self_reported: true, proven_models: [...new Set(proven)] };
}

export function libraryPacksRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // GET /v1/library-packs[?kind=&category=&status=&scope=] — compact index (node + community).
  router.get('/v1/library-packs', async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    const kind = typeof req.query.kind === 'string' ? req.query.kind : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
    const lang = typeof req.query.lang === 'string' ? req.query.lang : undefined;
    // ?need=<what the app must do>: the libraries that do it, each with its include lines and its
    // smallest example (services/appdev/library-need.ts), in place of the whole index.
    if (typeof req.query.need === 'string' && req.query.need.trim()) {
      res.json(success(config.nodeId, librariesForNeed(req.query.need, config.baseUrl), [
        { description: 'One library with its whole guide', method: 'GET', url: '/v1/library-packs/{id}' },
        { description: 'Every library', method: 'GET', url: '/v1/library-packs' },
      ]));
      return;
    }

    const staticIndex = getLibraryPackIndex(lang).map(p => ({
      ...p,
      scope: 'node' as const,
      include: p.include.map(l => renderPackText(l, config.baseUrl)),
    }));
    let community: Array<Record<string, unknown>> = [];
    try {
      const exts = await communityExtensions(storage);
      const proofsByPack = await loadCommunityProofs(storage, exts);
      const onShelf = await nodeShelfNames(storage, exts);
      community = exts.map(e => withCommunityProofs(communityIndexEntry(e, config.baseUrl, onShelf.has(e.name)), proofsByPack));
    } catch (err) { logger.warn('GET /v1/library-packs: community listing is best-effort — the curated index always serves', { error: String(err) }); }

    // Who uses each pack, from the dependency map: cortex-kind packs (node and community) are
    // reached through the cortex address, every other kind through its include path. Counts cover
    // everyone; names only what is listed to the public, since this door has no viewer.
    const [idx, { visible }] = await Promise.all([dependencyIndex(storage), visibleAppRefs(storage)]);
    const usedBy = (p: { id: string; kind: string }) => usedBySummary(p.kind === 'cortex' ? idx.byCortex.get(p.id) : idx.byPack.get(p.id), visible);
    // by_hand: the apps that do by hand what the library does, as the publish check read them: they
    // do not load it, or load it and do not use the call made for the job (services/app/
    // hand-rolled-more.ts). Beside used_by it says whether a builder finds the library.
    let packs: Array<Record<string, unknown>> = [...staticIndex, ...community].map(p => ({
      ...p, used_by: usedBy(p as { id: string; kind: string }), by_hand: byHandSummary(idx.byHand.get(String(p.id)), visible),
    }));
    if (kind) packs = packs.filter(p => p.kind === kind);
    if (category) packs = packs.filter(p => p.category === category);
    if (status) packs = packs.filter(p => p.status === status);
    if (scope) packs = packs.filter(p => p.scope === scope);
    res.json(success(config.nodeId, { packs }, [
      { description: 'One pack with its full AI usage doc + changelog', method: 'GET', url: '/v1/library-packs/{id}' },
    ]));
  });

  // GET /v1/library-packs/:id — one pack WITH ai_doc + changelog (the doc an AI reads before use).
  router.get('/v1/library-packs/:id', async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    const id = req.params.id as string;
    const pack = getLibraryPack(id);
    if (!pack) {
      // Community fallback: an active+public user cortex with a lib component.
      try {
        const exts = await communityExtensions(storage);
        const ext = exts.find(e => e.name === id);
        if (ext) {
          const proofsByPack = await loadCommunityProofs(storage, exts);
          const onShelf = await nodeShelfNames(storage, [ext]);
          const [idx, { visible }, versions] = await Promise.all([dependencyIndex(storage), visibleAppRefs(storage), listVersions(storage, 'cortex', ext.name)]);
          res.json(success(config.nodeId, {
            pack: {
              ...withCommunityProofs(communityPackDetail(ext, config.baseUrl, onShelf.has(ext.name)), proofsByPack),
              used_by: usedBySummary(idx.byCortex.get(ext.name), visible),
              // The kept versions, newest first: `<name>@<version>` in the address serves that one for good.
              versions: versions.map(v => ({ version: v.version, created_at: v.createdAt })),
            },
          }));
          return;
        }
      } catch (err) { logger.warn('ext: fall through to 404', { error: String(err) }); }
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No library pack "${id}"`));
      return;
    }
    // The guide starts with when to use the library, when not, and its smallest example. A long
    // guide is also read as its core (?view=core) or one part (?part=<id>); with neither, the whole.
    const partAsked = typeof req.query.part === 'string' ? req.query.part : undefined;
    const requires = pack.requires.map(r => getLibraryPack(r)).filter((p): p is NonNullable<typeof p> => !!p);
    const guide = renderGuide(pack, config.baseUrl, { view: req.query.view === 'core' ? 'core' : undefined, part: partAsked }, requires);
    if (!guide) {
      const parts = guideParts(pack).parts.map(p => p.id);
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', parts.length
        ? `The guide of "${id}" has no part "${partAsked}". Its parts: ${parts.join(', ')}.`
        : `The guide of "${id}" has no parts: read it whole with GET /v1/library-packs/${id}.`));
      return;
    }
    // Strip the prompt-rendering fields (promptLine/promptGroup) — they are build-prompt
    // internals, not part of the pack contract.
    const rest: Record<string, unknown> = { ...pack };
    delete rest.promptLine;
    delete rest.promptGroup;
    delete rest.aiDoc;
    const [idx, { visible }] = await Promise.all([dependencyIndex(storage), visibleAppRefs(storage)]);
    res.json(success(config.nodeId, {
      pack: {
        ...rest,
        scope: 'node',
        include: pack.include.map(l => renderPackText(l, config.baseUrl)),
        ai_doc: guide.text,
        // The parts of a long guide, each read alone with ?part=<id>; empty for a guide served whole.
        guide_parts: guide.parts.map(p => ({ id: p.id, title: p.title, what: p.what, chars: p.text.length })),
        used_by: usedBySummary(pack.kind === 'cortex' ? idx.byCortex.get(pack.id) : idx.byPack.get(pack.id), visible),
        by_hand: byHandSummary(idx.byHand.get(pack.id), visible),
      },
    }));
  });

  return router;
}

/** Names of all registered packs — for E2E/consistency checks. */
export function libraryPackIds(): string[] {
  return getLibraryPacks().map(p => p.id);
}
