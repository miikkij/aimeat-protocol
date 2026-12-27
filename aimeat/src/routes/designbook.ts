/**
 * @file src/routes/designbook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Design Book over REST (TARGET-074 phase 5): browse the shared part library,
 *   read one part whole, propose one (the bench runs before anything lands), adopt one into your
 *   own app, and — for the node operator — move a part through its lifecycle. Every handler calls
 *   the one DesignBookService; the node MCP calls the same class, and the connector and CLI doors
 *   proxy these routes.
 *
 *   AUTHORITY IS DECIDED IN THE SERVICE against the resolved caller; these handlers only carry
 *   the operator bit in (asked with isOperatorCaller on the normalized req.auth, never read from the
 *   request body).
 * @structure designbookRouter(config, storage): Router
 * @usage mounted by server-bootstrap/routes-loader.ts
 * @version-history
 *   2026-12-27 — The preview gives nothing of a closed account's part (consumer accounts phase 5).
 *   2026-12-26 — The part read and the preview give a part the reader may not see the one answer a
 *     missing id gets: a part in proposal to a caller signed out, a kit outside its reach, and a genre
 *     grown out of an app that does not admit the reader (consumer accounts phase 3).
 *   2026-12-24 — GET /v1/designbook answers a repeated `q` with 400 and names it; it answered 500 (Jouni, 2026-12-24).
 *   2026-11-20 — keep, adopt and propose take an app named without `.html` (services/app/app-ref-inputs.ts).
 *   2026-11-19 — The map, the listing, the part read and the preview offer a genre grown out of an app
 *     only to the readers the app's audience admits; a genre's preview_url carries the preview token,
 *     so a member's frame opens it without a session (feature audit 2026-11-19, 1.2).
 *   2026-11-08 — GET /v1/designbook/:id/preview shows the node's genre template when a part by that
 *     id exists but the reader may not see it (unpublished, or a narrower kit), instead of 404: the
 *     spec's "See it" link for genre-receipt answered 404 on production.
 *   2026-10-30 — The node's default kit: PUT /v1/designbook/kits/default takes `node: true` (the
 *     operator), and GET /v1/designbook/kits/defaults answers every default the caller sees or chooses.
 *     A preview built without the nonce still gives it to the node's own AI-label script.
 *   2026-10-30 — Style kits (services/design-book/kit.ts, kit-defaults.ts): GET /v1/designbook/kits/in-force
 *     and PUT /v1/designbook/kits/default. The list names its reader, a kit's preview address always
 *     carries the token, and the preview shows a kit narrower than the node only inside its reach.
 *   2026-10-24 — Every write route (keep, propose, adopt, bench, status, delete) refuses the shared
 *     anonymous principal with refuseAnonymousPrincipal: the Design Book is node-wide and written
 *     under the node's identity, outside the anonymous.* namespace (secaudit2026oct22,
 *     routes/auth.ts:anonymous-mint:writes-outside-anonymous-namespace).
 *   v1.9.0 — 2026-10-24 — The preview of a grown genre INSIDE A FRAME (Sec-Fetch-Dest iframe/frame,
 *     or ?view=frame) is the node's own script-free card of the app (grownGenreFramePage): the
 *     redirect to the app left the gallery tile empty, since the app refuses another origin's frame.
 *     A top-level open still goes to the app.
 *   2026-10-21 — isSignedIn asks isAnonymousPrincipal, so the minted anonymous token sees no part in
 *     proposal (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.8.0 — 2026-10-17 — SECURITY: a part in proposal is not previewed for the anonymous internet.
 *     The preview opens it for a signed-in caller or a frame holding the token the list and the
 *     detail read hand out as `preview_url` (an hour, one part); every part in those reads carries
 *     `preview_url` (plan doc-mvcn6c7e4e5q, V0.4).
 *   v1.7.0 — 2026-10-16 — The two read routes carry each part's provenance (`ai_provenance` per part;
 *     for one part also the AI-Disclosure and Link headers and `meta.provenance`), so a gallery shows
 *     the AI label a part an AI wrote owes (services/design-book/part-provenance.ts). The preview
 *     carries the record's marks and the visible label, as a published app does.
 *   2026-10-16 — DELETE /v1/designbook/:id asks memory:purge: it removes the part for good, and
 *     memory:delete, a default agent scope, now means only a delete that goes to the bin (invariant 8
 *     as ruled by the developer on 2026-10-16).
 *   v1.6.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.5.0 — 2026-09-26 — GET /v1/designbook/:id names its reader to the service, which answers a
 *     component's `bench` and gives the markup and stylesheet of one that no longer passes only to
 *     its proposer. The preview reads the part as stored (storedPart) and benches it itself.
 *   v1.4.2 — 2026-09-24 — A component's preview is served without the CSP nonce (1a0a15eb7b20):
 *     the nonce was stamped on every <script> in the page, the one a component body smuggled in
 *     included, and a component page has no script of its own that needs it.
 *   v1.4.1 — 2026-09-20 — The preview takes ?theme=dark|light for a component part: a reader in
 *     the dark saw every component on a light ground.
 *   v1.4.0 — 2026-09-19 — GET /v1/designbook?view=map: the whole published shelf as one page of
 *     text, which is what the search tools answer when they are given no word. And the preview
 *     answers a served genre the shelf does not hold yet, where it answered 404.
 *   v1.3.1 — 2026-09-02 — The preview's img-src is the app policy (* data: blob:). Framed from
 *     design-book.apps.aimeat.io, 'self' meant the subdomain and every illustration on the apex
 *     was blocked — found on prod the day the gallery front shipped.
 *   v1.3.0 — 2026-08-30 — GET /v1/designbook/:id/preview: the part rendered as the page the
 *     bench measures, sessionless, for the browsable gallery (wish-designbook-graafinen-selailu).
 *   v1.2.0 — 2026-08-29 — DELETE /v1/designbook/:id: real cleanup for junk with zero
 *     adoptions (memory:delete; the service decides who and refuses adopted parts with
 *     PART_IN_USE → retire). A system that can be littered but never cleaned drifts to a
 *     graveyard nobody can read — the developer's words.
 *   v1.1.0 — 2026-08-29 — The published shelf is PUBLIC: the two GET routes read without a
 *     session (a visitor browses the finished Book instead of a blank wall — the sessionless
 *     /ui layout read's reasoning), while unpublished parts stay signed-in-only. The check
 *     reads the normalized req.auth the global optionalAuth() resolved, never a raw header.
 *   v1.0.0 — 2026-08-28 — Initial (TARGET-074 phase 5, slice 1).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { isAnonymousPrincipal, refuseAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { resolveIdentity } from '../utils/gaii.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import type { WriteProvenance } from '../services/app-ui-service/ui-service.js';
import { DesignBookService, noSuchPart } from '../services/design-book/service.js';
import { partProvenanceIds } from '../services/design-book/part-provenance.js';
import { applyServeMarks } from '../services/app/serve-marks.js';
import { detectLocale } from '../i18n.js';
import { loadServedProvenance, loadServedProvenanceMany, provenanceItemBlock, setProvenanceHeaders, envelopeMeta } from '../services/ai/provenance-marks.js';
import { DesignBookError } from '../services/design-book/validate.js';
import { MAP_NOTE, REASONS_NOTE } from '../services/design-book/map.js';
import { getAppTemplates } from '../data/app-templates.js';
import { genreReaderOf, grownGenreAdmits, grownGenreFramePage, grownGenrePage, isGrownGenreBody } from '../services/design-book/grown-genre.js';
import { resolveAppUrls } from './apps/helpers.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { designBookPreviewToken, designBookPreviewTokenOpens } from '../services/design-book/preview-token.js';
import { DesignBookKits } from '../services/design-book/kit-defaults.js';
import { kitReach, kitReadable } from '../services/design-book/kit.js';
import { callerOf } from '../middleware/caller.js';
import { z } from 'zod';
import { validateBody } from '../models/schemas.js';
import { appRefCtxFor, normalizeAppRefInput } from '../services/app/app-ref-inputs.js';
import { INPUT_LIMITS } from '../models/input-limits.js';
import { ownerWithheld } from '../storage/withheld.js';

/** PUT /v1/designbook/kits/default: the kit id, or null to clear; the organism for an organism's default. */
const KitDefaultSchema = z.object({
  kit: z.string().trim().min(1).max(INPUT_LIMITS.id).nullable(),
  organism: z.string().trim().min(1).max(INPUT_LIMITS.id).optional(),
  node: z.boolean().optional(),
}).strict();

export function designbookRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const book = new DesignBookService(storage, config);
  const kits = new DesignBookKits(storage, config);

  const caller = (req: Request) => resolveIdentity(req.auth!, config.nodeId);

  const refuse = (res: Response, err: unknown) => {
    if (err instanceof DesignBookError) {
      return res.status(err.status).json(error(config.nodeId, err.code, err.message));
    }
    throw err;
  };

  /** The declared-provenance block, parsed once per writing route; a bad block answers 422. */
  function provenanceOf(req: Request, res: Response): WriteProvenance | null {
    const parsed = parseDeclaredProvenanceInput((req.body as Record<string, unknown> | undefined)?.ai_provenance);
    if (!parsed.ok) {
      res.status(422).json(error(config.nodeId, 'INVALID_INPUT',
        `The ai_provenance block does not parse: ${parsed.violations.map((v) => `${v.path}: ${v.message}`).join('; ')}`));
      return null;
    }
    return {
      principal: caller(req),
      declaredId: typeof (req.body as Record<string, unknown> | undefined)?.ai_provenance_id === 'string'
        ? (req.body as Record<string, string>).ai_provenance_id : undefined,
      declared: parsed.declared,
    };
  }

  /** Whether this request carries a REAL authenticated principal (the global optionalAuth()
   *  already validated any presented token, so this reads the normalized value, never a raw
   *  header). Anonymous-mode sessions count as signed out here. */
  const isSignedIn = (req: Request) => !!req.auth && !isAnonymousPrincipal(req.auth);

  /** Where a frame shows each part. A published part's address is public; a part in proposal only
   *  reaches a signed-in reader's list, and its address carries a token naming it, because the
   *  frame that loads it carries no session. */
  async function previewUrls(rows: Array<{ id: string; status: string; kind: string }>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const r of rows) {
      const base = `/v1/designbook/${encodeURIComponent(r.id)}/preview`;
      // A kit may be narrower than the node, and its frame carries no session either: always the token.
      // So may a genre grown out of an app opened to some people only (grown-genre.ts): a genre's
      // preview carries the token too, which opens only that part's preview.
      out.set(r.id, r.status === 'published' && r.kind !== 'kit' && r.kind !== 'genre' ? base : `${base}?t=${encodeURIComponent(await designBookPreviewToken(r.id))}`);
    }
    return out;
  }

  // The catalogue view — PUBLIC for the published shelf, the way an app's stored layout is
  // (the sessionless /ui read set the precedent): a visitor who has not signed in browses the
  // finished Book read-only instead of meeting a blank wall. A signed-in caller also sees the
  // parts still in proposal.
  router.get('/v1/designbook', singleQuery(config.nodeId, 'q'), async (req: Request, res: Response) => {
    try {
      // The whole published shelf as one page of text, for a reader that does not know yet what
      // to search for. Public, as the listing is.
      if (req.query.view === 'map') {
        const out = await book.map(isSignedIn(req) ? caller(req) : null);
        res.json(success(config.nodeId, { ...out, note: MAP_NOTE }, [
          { description: 'Read one part whole', method: 'GET', url: '/v1/designbook/{id}' },
          { description: 'Search by word or kind', method: 'GET', url: '/v1/designbook?q={word}' },
        ]));
        return;
      }
      // What builders wrote down about the Book, as the list of what it should become next: the
      // things made by hand because it had nothing, and the parts most often looked at and left.
      // Public, like the parts: it holds only what apps anybody may open said about them.
      if (req.query.view === 'reasons') {
        res.json(success(config.nodeId, { ...(await book.reasonsQueue()), note: REASONS_NOTE }, [
          { description: 'One part, with the reasons given for taking it and for passing it over', method: 'GET', url: '/v1/designbook/{id}' },
        ]));
        return;
      }
      const rows = await book.list({
        kind: req.query.kind as string | undefined,
        status: isSignedIn(req) ? (req.query.status as string | undefined) : 'published',
        q: req.query.q as string | undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
      }, { reader: isSignedIn(req) ? caller(req) : null });
      // Each part carries its own record, `ai_provenance`: a gallery labels the parts an AI wrote.
      const recordOf = await partProvenanceIds(storage, config, rows.map(r => r.id));
      const served = await loadServedProvenanceMany(storage, config, [...recordOf.values()]);
      const previews = await previewUrls(rows);
      const parts = rows.map(r => ({ ...r, preview_url: previews.get(r.id), ...provenanceItemBlock(served.get(recordOf.get(r.id) ?? '')) }));
      res.json(success(config.nodeId, { parts, count: rows.length }, [
        { description: 'Read one part whole', method: 'GET', url: '/v1/designbook/{id}' },
        { description: 'Propose a part (the bench runs first)', method: 'POST', url: '/v1/designbook' },
      ]));
    } catch (err) { refuse(res, err); }
  });

  // THE KIT A NEW APP STARTS FROM (kit-defaults.ts): the organism's when the builder names one they
  // are an active member of, else the person's own, else none. Registered before /v1/designbook/:id.
  router.get('/v1/designbook/kits/in-force', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:read'), async (req: Request, res: Response) => {
    try {
      const organism = typeof req.query.organism === 'string' && req.query.organism ? req.query.organism : undefined;
      res.json(success(config.nodeId, await kits.inForce(caller(req), organism), [
        { description: 'Take the kit once the app has a file name (counts the use)', method: 'POST', url: '/v1/designbook/{id}/adopt' },
        { description: 'Choose the default kit', method: 'PUT', url: '/v1/designbook/kits/default' },
      ]));
    } catch (err) { refuse(res, err); }
  });

  // Every default the caller sees or chooses: their own, the node's, and each organism's they administer.
  router.get('/v1/designbook/kits/defaults', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:read'), async (req: Request, res: Response) => {
    try {
      res.json(success(config.nodeId, await kits.defaults(caller(req), await isOperatorCaller(storage, req.auth)), [
        { description: 'Choose the default kit', method: 'PUT', url: '/v1/designbook/kits/default' },
        { description: 'The kits you can read', method: 'GET', url: '/v1/designbook?kind=kit' },
      ]));
    } catch (err) { refuse(res, err); }
  });

  // Choose the default kit, or clear it with "kit": null: the node's (its operator), the organism's
  // (its owners and admins) or your own.
  router.put('/v1/designbook/kits/default', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), validateBody(KitDefaultSchema, config.nodeId), async (req: Request, res: Response) => {
    try {
      const body = req.body as z.infer<typeof KitDefaultSchema>;
      const isOperator = body.node === true ? await isOperatorCaller(storage, req.auth) : false;
      res.json(success(config.nodeId, await kits.setDefault(caller(req), isOperator, {
        ...(body.organism ? { organism: body.organism } : {}),
        ...(body.node === true ? { node: true } : {}),
        kit: body.kit,
      })));
    } catch (err) { refuse(res, err); }
  });

  // THE OWNER SAYS AN APP TURNED OUT WELL. The one moment anything counts as kept (reasons.ts).
  // Registered before /v1/designbook/:id/... so "keep" is never read as a part id.
  router.post('/v1/designbook/keep', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { filename?: unknown; kept?: unknown };
      // `habits` names `habits.html` (services/app/app-ref-inputs.ts), as on the MCP tool.
      await normalizeAppRefInput('aimeat_designbook_keep', body, appRefCtxFor(storage, config.nodeId, req.auth?.owner));
      if (typeof body.filename !== 'string' || !body.filename.trim()) {
        return res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Name the app: { "filename": "habits" }. Add "kept": false to take it back.'));
      }
      res.json(success(config.nodeId, await book.keep(caller(req), body.filename.trim(), body.kept !== false)));
    } catch (err) { refuse(res, err); }
  });

  // One part, whole — the body is what an adopt writes. Public for published parts, on the
  // same reasoning as the listing; a part still in proposal needs a signed-in reader. The reader is
  // named to the service: a component that no longer passes the bench shows its markup and
  // stylesheet only to its proposer.
  router.get('/v1/designbook/:id', async (req: Request, res: Response) => {
    try {
      const out = await book.get(req.params.id as string, isSignedIn(req) ? caller(req) : null);
      if (out.part.status !== 'published' && !isSignedIn(req)) throw noSuchPart(req.params.id as string);
      // One part is one piece of content: its record rides the AI-Disclosure and Link headers,
      // `meta.provenance` and the part's own `ai_provenance`.
      const prov = await loadServedProvenance(storage, config, (await partProvenanceIds(storage, config, [out.part.id])).get(out.part.id));
      setProvenanceHeaders(res, prov);
      const preview_url = (await previewUrls([out.part])).get(out.part.id);
      res.json(success(config.nodeId, { ...out, part: { ...out.part, preview_url, ...provenanceItemBlock(prov) } }, [
        { description: 'Adopt into one of your apps', method: 'POST', url: `/v1/designbook/${encodeURIComponent(out.part.id)}/adopt` },
      ], envelopeMeta(prov)));
    } catch (err) { refuse(res, err); }
  });

  // The GRAPHICAL preview: one part rendered as the real page the bench measures — the kit, the
  // part's body, demo rows — for the gallery's iframes and anyone who wants to SEE a part
  // instead of reading its JSON. Sessionless for a published part. A part in proposal is stored for
  // the node's signed-in members (service.ts) and shown here to a signed-in caller or a frame holding
  // the token the list hands out (services/design-book/preview-token.ts). Served HTML from a
  // route is the bench-page exception, not a per-service UI: the builder lives in the service
  // (preview.ts), the bench renders the identical page, and any client may embed it.
  router.get('/v1/designbook/:id/preview', async (req: Request, res: Response) => {
    try {
      const { partPreviewHtml } = await import('../services/design-book/preview.js');
      const id = req.params.id as string;
      // A GENRE THE SHELF DOES NOT HOLD YET is still a page this node serves: the specification
      // and the map give every genre this address to look at, and the shelf lags the templates
      // (production held 19 of 23 on 2026-09-19, a fresh node holds none). The template is the
      // node's own HTML, the same a genre part would have pointed at.
      // The part as stored: a component is benched again as the page is built (component.ts), and
      // one that no longer passes is shown as the bench's reason, none of its markup.
      let part: Awaited<ReturnType<typeof book.storedPart>> | null = null;
      try {
        part = await book.storedPart(id);
      } catch (err) {
        if (!(err instanceof DesignBookError) || err.status !== 404) throw err;
      }
      // A part still in proposal is shown to signed-in readers only, as the list and the detail
      // read do. A frame carries no session, so it shows one with the token those reads hand out
      // in `preview_url`; without either it answers like a part that does not exist.
      // A part this reader may not see is set aside rather than answered 404 at once: when the node
      // serves a genre by the same id, that template is what the reader gets, as for a genre the
      // shelf does not hold. Production held genre-receipt as a part nobody had published, and the
      // spec's "See it" link for it answered 404 to every owner it was sent to (2026-11-08).
      let hidden = false;
      if (part && part.status !== 'published' && !isSignedIn(req) && !(await designBookPreviewTokenOpens(req.query.t, id))) hidden = true;
      // A kit narrower than the node: a reader inside its reach, or the token the list handed to one.
      if (part && !hidden && kitReach(part) !== 'node' && !(await designBookPreviewTokenOpens(req.query.t, id))
        && !(isSignedIn(req) && await kitReadable(storage, config.nodeId, part, callerOf(req, config.nodeId, storage).ownerGhii))) hidden = true;
      // A genre grown out of an app that does not admit this reader: missing to them, as its read says.
      if (part && !hidden && part.kind === 'genre' && isGrownGenreBody(part.body) && !(await designBookPreviewTokenOpens(req.query.t, id))
        && !(await grownGenreAdmits(storage, config, part.proposed_by_owner, part.body, await genreReaderOf(storage, config, isSignedIn(req) ? caller(req) : null)))) hidden = true;
      // A closed account's part, also with the token a list handed out before the closing.
      if (part && !hidden && ownerWithheld(part.proposed_by_owner)
        && !(isSignedIn(req) && callerOf(req, config.nodeId, storage).ownerGhii === part.proposed_by_owner)
        && !(kitReach(part) !== 'node' && isSignedIn(req) && await kitReadable(storage, config.nodeId, part, callerOf(req, config.nodeId, storage).ownerGhii))) hidden = true;
      if (hidden) part = null;
      const served = part ? null : getAppTemplates().find(t => t.kind === 'genre' && t.id === id);
      if (!part && !served) {
        return res.status(404).json(error(config.nodeId, 'NOT_FOUND', `The Design Book holds no part "${id}", and this node serves no genre by that name.`));
      }
      // A GENRE THAT GREW OUT OF AN APP is shown at the app's own address, never here: it is a
      // stranger's page with script in it, and this origin is the node's. It answers only while
      // the app stands (kept by its owner, open for forking, not parked or hidden).
      // INSIDE A FRAME the app's address refuses to stand (an app answers another origin's frame
      // with SAMEORIGIN and frame-ancestors), and the gallery's tile stayed empty. A frame
      // (Sec-Fetch-Dest, or ?view=frame for a client that sends no fetch metadata) gets the node's
      // own card of the app instead: its screenshot, its name, a link out, and no script at all.
      let grownHtml: string | undefined;
      if (part && part.kind === 'genre' && isGrownGenreBody(part.body)) {
        // Only for a reader the app's audience admits: the signed-in caller, or a frame holding the
        // token a listing handed to such a reader (grown-genre.ts genreAudienceAdmits).
        const reader = await designBookPreviewTokenOpens(req.query.t, id) ? 'admitted' as const
          : await genreReaderOf(storage, config, isSignedIn(req) ? caller(req) : null);
        const page = await grownGenrePage(storage, config, part.proposed_by_owner, part.body, reader);
        const url = page ? (await resolveAppUrls(config, storage, [{ owner: page.owner, filename: page.filename }]))[`${page.owner}/${page.filename}`] : undefined;
        if (!page || !url) {
          return res.status(404).json(error(config.nodeId, 'NOT_RENDERABLE', `"${id}" grew out of an app that is no longer offered, so there is nothing to show.`));
        }
        res.setHeader('Vary', 'Sec-Fetch-Dest');
        const dest = String(req.get('sec-fetch-dest') ?? '');
        if (dest !== 'iframe' && dest !== 'frame' && req.query.view !== 'frame') {
          res.setHeader('Cache-Control', 'no-store');
          return res.redirect(302, url);
        }
        grownHtml = grownGenreFramePage({
          title: part.title, summary: part.summary, appUrl: url,
          screenshotUrl: `/v1/apps/${encodeURIComponent(page.owner)}/${encodeURIComponent(page.filename)}/screenshot`,
        });
      }
      // ?theme=dark|light: the ground a COMPONENT is shown on. Anything else is the light page.
      const theme = req.query.theme === 'dark' ? 'dark' as const : req.query.theme === 'light' ? 'light' as const : undefined;
      const html = grownHtml ?? (part ? partPreviewHtml(part, { theme }) : served!.content);
      if (html === null) {
        return res.status(404).json(error(config.nodeId, 'NOT_RENDERABLE',
          `"${id}" points at a template this node no longer has, so there is nothing to render.`));
      }
      // A preview is a rendering of the part's current version, not a page of its own: no store,
      // no index — the gallery at /v1/design-book is the address a person keeps. The page's
      // inline script needs the request's CSP nonce; the part's body cannot mint a script tag of
      // its own (the builder escapes `</` and the genre pages are the node's own templates).
      const { injectCspNonce, addedScriptHashes, withScriptHashes } = await import('../utils/csp-nonce.js');
      // The page is a rendering of an app part, so its PICTURES follow the app policy (img-src *,
      // the same a published app runs under): a part's illustration lives on the apex (/v1/pub)
      // and a map part draws tiles, while the gallery frames this page from the app origin, where
      // 'self' is the subdomain and every apex picture was blocked. Scripts keep the nonce rule.
      const csp = String(res.getHeader('Content-Security-Policy') ?? '');
      res.setHeader('Content-Security-Policy', csp.replace(/img-src [^;]*/, 'img-src * data: blob:'));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex');
      // A COMPONENT'S PAGE GETS NO NONCE. It is the one page here built from a stranger's markup,
      // and it carries no script of its own (component.ts), so nothing on it needs the nonce, and
      // withholding it means a <script> that ever got past the bench is still refused by the CSP.
      // Its <style> blocks need none: style-src allows inline styles without one.
      // The grown genre's frame card carries no script either, so it gets none.
      const nonce = part?.kind === 'component' || grownHtml ? undefined : res.locals.cspNonce as string | undefined;
      // A part an AI wrote is shown with its marks and the visible AI label, as a published app is
      // (services/app/serve-marks.ts); the gallery frames this page, so the label sits on it.
      const prov = part ? await loadServedProvenance(storage, config, (await partProvenanceIds(storage, config, [part.id])).get(part.id)) : undefined;
      setProvenanceHeaders(res, prov);
      const marked = prov
        ? applyServeMarks(html, { provenance: prov, visibleLabel: { config, locale: detectLocale(req.headers['accept-language']) }, isDocument: true }).toString('utf-8')
        : html;
      // Without the nonce, the label's own script is allowed by its hash: the scripts the marks
      // added, and only those, so a script the page itself carried is still refused.
      if (!nonce && marked !== html) {
        res.setHeader('Content-Security-Policy', withScriptHashes(String(res.getHeader('Content-Security-Policy') ?? ''), addedScriptHashes(html, marked)));
      }
      res.type('html').send(injectCspNonce(marked, nonce));
    } catch (err) { refuse(res, err); }
  });

  // Propose (or update your own). The bench refusal carries the validator's words.
  router.post('/v1/designbook', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req: Request, res: Response) => {
    try {
      const provenance = provenanceOf(req, res);
      if (!provenance) return;
      const body = req.body as Record<string, unknown>;
      await normalizeAppRefInput('aimeat_designbook_propose', { part: body.part ?? body }, appRefCtxFor(storage, config.nodeId, req.auth?.owner));
      const out = await book.propose(caller(req), body.part ?? body, provenance);
      res.status(out.replaced_version === null ? 201 : 200).json(success(config.nodeId, out, [
        { description: 'Read it back', method: 'GET', url: `/v1/designbook/${encodeURIComponent(out.id)}` },
      ]));
    } catch (err) { refuse(res, err); }
  });

  // Adopt: the part's body becomes the named app's stored layout, through the app-ui write path.
  router.post('/v1/designbook/:id/adopt', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      await normalizeAppRefInput('aimeat_designbook_adopt', body, appRefCtxFor(storage, config.nodeId, req.auth?.owner));
      const filename = typeof body.filename === 'string' ? body.filename : '';
      if (!filename) {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'Pass { filename } — the published app the part is adopted into.'));
      }
      const provenance = provenanceOf(req, res);
      if (!provenance) return;
      const out = await book.adopt(caller(req), req.params.id as string, filename, provenance);
      res.json(success(config.nodeId, out, [
        { description: 'The app renders the adopted layout on its next open', method: 'GET', url: `/v1/apps/{owner}/${encodeURIComponent(filename)}?mode=inline` },
      ]));
    } catch (err) { refuse(res, err); }
  });

  // The guarantee bench, run on demand: the part rendered headless at three viewports, the
  // guarantees MEASURED (overflow, painted units, touch minimums) and stamped onto the record.
  // The operator's and the proposer's call — running a browser is work, and the result changes
  // what the gallery says about the part.
  router.post('/v1/designbook/:id/bench', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req: Request, res: Response) => {
    try {
      const { benchAndStamp } = await import('../services/design-book/bench.js');
      const id = req.params.id as string;
      const { part } = await book.get(id, caller(req));
      const who = caller(req);
      const ownerGhii = who.includes('#') ? who.slice(who.indexOf('#') + 1) : who;
      if (part.proposed_by_owner !== ownerGhii && !(await isOperatorCaller(storage, req.auth))) {
        return res.status(403).json(error(config.nodeId, 'NOT_ALLOWED',
          'The bench is run by the node operator or the part\'s own proposer — its result changes what the gallery says about the part.'));
      }
      const result = await benchAndStamp(storage, config, id);
      res.json(success(config.nodeId, result));
    } catch (err) { refuse(res, err); }
  });

  // Lifecycle: the operator's door, plus a proposer retiring their own.
  // memory:write is the door's scope; WHO may move WHAT is the service's decision (operator, or
  // the proposer retiring their own) — a scope word cannot express that split, so it lives there.
  router.post('/v1/designbook/:id/status', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req: Request, res: Response) => {
    try {
      const status = typeof (req.body as Record<string, unknown>).status === 'string'
        ? (req.body as Record<string, string>).status : '';
      const isOperator = await isOperatorCaller(storage, req.auth);
      const out = await book.setStatus(caller(req), isOperator, req.params.id as string, status);
      res.json(success(config.nodeId, out));
    } catch (err) { refuse(res, err); }
  });

  // DELETE outright — the cleanup retire cannot be: junk with zero adoptions is removed whole,
  // history included; an adopted part answers PART_IN_USE and points at retire instead.
  // `memory:purge`, not `memory:delete`: the part and its history are removed for good, not moved
  // to the deleted-memory bin, and the rows belong to the Book's own identity, so the proposer has
  // no bin to restore them from. memory:delete is in every agent's default scopes because what it
  // removes comes back for the grace period; a removal that cannot come back takes the separate
  // word (security-development-dna.md, invariant 8).
  router.delete('/v1/designbook/:id', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:purge'), async (req: Request, res: Response) => {
    try {
      const isOperator = await isOperatorCaller(storage, req.auth);
      const out = await book.delete(caller(req), isOperator, req.params.id as string);
      res.json(success(config.nodeId, out));
    } catch (err) { refuse(res, err); }
  });

  return router;
}
