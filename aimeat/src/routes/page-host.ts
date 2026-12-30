/**
 * @file src/routes/page-host.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page frame: serves the HTML pages of workspaces on the page host
 *   (`config.pageHost`, e.g. pages.aimeat.io), at `/p/<frame token>/` and the page's own files beside
 *   it. It serves STORED content, the bytes a member wrote, the way an app origin serves an app's
 *   file; it builds no page of its own.
 *
 *   WHY IT CANNOT BE AN ATTACK. Two locks, each enough on its own for what it guards.
 *     1. The CSP `sandbox` directive (services/page/html-page.ts pageFrameCsp): the page runs in an opaque
 *        origin, so it has no cookie, no storage and no session, reads nothing of the node or of
 *        another page, and nothing it sends leaves (connect-src, form-action and frame-src 'none';
 *        images and media only from its own files). It cannot see who opens it.
 *     2. A host of its own. Should one response ever lose the sandbox, the page still runs on an
 *        origin that holds no session and is not the node's: H-2 moved apps off the apex in June
 *        2026 for exactly this.
 *   It is served ONLY into a frame (`Sec-Fetch-Dest: iframe`); a top-level open goes to the page's
 *   viewer, so the page never fills a tab of its own and never shows under its own address with
 *   nothing around it. Only the node's own pages and this node's apps (`*.<appHost>`, not a custom
 *   app domain) may frame it (frame-ancestors; services/page/html-page.ts pageAppAncestor says why an app may).
 *
 *   THE HOLDER. The viewer frames `/p/<token>/`, a fixed document of this host
 *   (src/static/page-frame-holder.html), and the holder frames `index.html`, the page. A frame
 *   navigates only where its parent's frame-src allows, and the holder's allows this host alone, so a
 *   page that sends its frame to another site, or to an app that would read from the address what was
 *   typed into the page, is refused by the browser. Framed straight by the node's own page, the page
 *   could go wherever that page may frame, the app hosts included.
 *
 *   The token (services/page/frame-token.ts) names the one record to serve; the node minted it after
 *   the caller passed the page's gate. A public page's share is read again here on every load, so a
 *   page whose share ended or was turned off stops loading at once.
 * @structure pageHostRouter(config, storage) — GET /p/_/holder.js · GET/HEAD /p/:token/{*path} (the holder, index.html, the page's files)
 * @usage app.use(pageHostRouter(config, storage)); // only answers on the page host
 * @version-history
 *   2026-12-30 — In a frame an AI asked for, a file whose personal details an AI gets only replaced or removed
 *     is not served (security review portion 98).
 *   2026-12-28 — A picture of an app that does not open for the page's readers is shown on a page of the
 *     app's owner only (security review portion 87).
 *   2026-12-28 — A page shared to the public shows no file of a closed account, and no page shows a file a
 *     moderator decided against. A member's frame keeps the closed account's files (security review
 *     portion 85, B-4).
 *   2026-12-27 —The frame of a shared page ends when its organism or its author is kept from the public,
 *     or a moderator decided against the page (consumer accounts phase 5).
 *   v1.2.1 — 2026-12-22 — A refusal is readable in the frame that asked: it kept the node-wide
 *     X-Frame-Options, so the browser showed "refused to connect" and the reason was never seen.
 *   v1.2.0 - 2026-12-11 - An app of this node may frame the holder and the page: both policies name
 *     `*.<appHost>` in frame-ancestors beside the apex. An app showed a page's raw fields instead.
 *   v1.1.2 — 2026-10-27 — A file only the page owner's family may open is served for the published page
 *     only when that family put the name in the map (mappedByFamily, from the kept versions): a
 *     contributor who published a new version mapped the owner's other private files and was served
 *     them under the owner's name (secaudit2026oct26, page-host.ts:pageFile:files-resolved-against-latest-owner).
 *   v1.1.1 — 2026-10-17 — A page's own files carry CORP cross-origin and ACAO *: the sandboxed page has
 *     an opaque origin, and with CORP same-origin the browser refused every file of every page.
 *   v1.1.0 — 2026-10-16 — The page and each of its files carry their provenance (the AI-Disclosure and
 *     Link headers; in the page, the machine-readable marks), decided as public while an open share
 *     serves the page. They carried none.
 *   v1.0.0 — 2026-10-16 — Initial (HTML pages in workspaces).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, StorageFileRecord } from '../storage/interface.js';
import { verifyPageFrameToken, PageFrameTokenError, type PageFrameClaims } from '../services/page/frame-token.js';
import { findWorkspaceRecord } from '../services/place/find-record.js';
import { listVersionRefs } from '../services/workspace/versions.js';
import { readShareMetaOf, isDocPublicAt, publicViewerPath, shareIsOpen } from '../services/workspace/share.js';
import { loadServedProvenance, setProvenanceHeaders } from '../services/ai/provenance-marks.js';
import { applyServeMarks } from '../services/app/serve-marks.js';
import {
    isHtmlPageValue, pageHostPolicies, pageFileNameOk, isServablePageFileType, PAGE_PERMISSIONS_POLICY,
} from '../services/page/html-page.js';
import { withPageFrameShim, pageFrameHolderHtml, pageFrameHolderScript } from '../utils/app-frame-assets.js';
import { localAccountName } from '../utils/gaii.js';
import { decodeUriSegment } from '../utils/uri-decode.js';
import { readerFor } from '../services/classification/reader.js';
import { fileTarget } from '../services/classification/labels.js';
import { memoryTarget } from '../services/classification/label-rows.js';
import { decidedRecordOwner } from '../services/classification/decided.js';
import { organismForPublicRead } from '../services/place/withheld.js';
import { ownerWithheld } from '../storage/withheld.js';
import { guardTierOf, readTierOf, visibilityNow } from '../services/stored-files/withheld-file.js';
import { logger } from '../utils/logger.js';

/** Plain words for a refusal: the frame shows them in place of the page. */
function sendText(res: Response, status: number, words: string): void {
    res.status(status).type('text/plain; charset=utf-8').send(words);
}

/** Where a page opens for a person: the public viewer for a shared page, the member's own view otherwise. */
function viewerOf(config: AimeatConfig, c: PageFrameClaims): string {
    return c.k === 'pub'
        ? `${config.baseUrl}${publicViewerPath(c.org, c.ws, c.sp, c.id)}`
        : `${config.baseUrl}/v1/profile?tab=organisms`;
}

/** `/v1/pub/<owner>/<key>` (an upload's embed_url) or a bare storage key: the owner when it names one, and the key. */
function parseFileRef(ref: string): { owner?: string; key: string } | null {
    const path = ref.split(/[?#]/)[0];
    const m = path.match(/^(?:https?:\/\/[^/]+)?\/v1\/pub\/([^/]+)\/(.+)$/);
    if (m) {
        const owner = decodeUriSegment(m[1]);
        const segs = m[2].split('/').map(decodeUriSegment);
        if (owner === null || segs.some(s => s === null)) return null;
        return { owner, key: segs.join('/') };
    }
    if (/^\/?v1\//.test(path)) return null;
    return { key: path.replace(/^\/+/, '') };
}

/**
 * The stored file a page maps under `name`, or null. A file of the page's owner or one of their
 * agents is served; a file of anybody else only when its own visibility already lets this page's
 * readers see it: public, or bound to this workspace. A page never opens a file further than its
 * owner had.
 *
 * `toPublic` says the frame is a page shared outside its organism. Such a frame shows no file of a closed
 * account; a member's frame does, because what an organism shows stays with its members while the
 * account is closed (Jouni, 2026-12-28). A file a moderator decided against is shown in neither.
 */
async function pageFile(
    deps: { storage: Storage; config: AimeatConfig }, pageOwner: string, ref: string, c: PageFrameClaims, name: string, toPublic: boolean,
): Promise<StorageFileRecord | null> {
    const { storage } = deps;
    const parsed = parseFileRef(ref);
    if (!parsed || !parsed.key) return null;
    const account = localAccountName(pageOwner);
    const agents = await storage.getAgentsByOwner(account).catch(err => { logger.warn('page host: the owner\'s agents could not be listed', { error: String(err) }); return []; });
    const family = [pageOwner, ...agents.map(a => a.gaii)];
    const owners = parsed.owner ? [parsed.owner] : family;
    for (const owner of owners) {
        const file = await storage.getStorageFile(owner, parsed.key).catch(err => { logger.warn('page host: a page file could not be read', { error: String(err) }); return null; });
        if (!file) continue;
        // A picture of an app that does not open for the page's readers is a private file here: on a page of its
        // owner's only.
        const { visibility: now } = await visibilityNow(deps, owner, parsed.key, file.visibility, toPublic ? null : { pageOf: c.org });
        const tier = (toPublic ? readTierOf : guardTierOf)(owner, parsed.key, now, null);
        if (tier !== now || (toPublic && ownerWithheld(owner))) return null;
        const refs = (file.workspaceRef ?? '').split(/\s+/).filter(Boolean);
        const openToReaders = now === 'public' || (file.visibility === 'workspace' && refs.includes(`${c.org}/${c.ws}`));
        // A file only the page's owner family may open is opened for the page when that family put the
        // name in the map: a contributor's new version of the page is served under the owner's name.
        const mayOpen = openToReaders
            || (family.includes(owner) && (c.r !== 'latest' || await mappedByFamily(storage, c, name, ref, family)));
        return mayOpen ? passesClassification(deps, file, owner, parsed.key, c) : null;
    }
    return null;
}

/**
 * Whether the page's owner family put `name` → `ref` in the published page's file map (secaudit2026oct26,
 * page-host.ts:pageFile:files-resolved-against-latest-owner). Publishing keeps the first publisher as
 * the owner of `.latest` and writes each version under its publisher, so the kept versions say who
 * wrote the map: walking back from the newest, the mapping counts when a version that holds it was
 * published by the family before any version without it. A newest version without the mapping means
 * `.latest` was written another way, which is served as before; a page with no versions likewise.
 */
async function mappedByFamily(storage: Storage, c: PageFrameClaims, name: string, ref: string, family: readonly string[]): Promise<boolean> {
    const base = `organism.${c.org}.w.${c.ws}.${c.ns}.${c.id}`;
    const versions = (await listVersionRefs(storage, base)).sort((a, b) => b.n - a.n);
    for (let i = 0; i < versions.length; i++) {
        const v = versions[i]!;
        const rec = await storage.getMemory(v.ownerGaii, v.key);
        const files = (rec?.value as { files?: Record<string, unknown> } | undefined)?.files;
        if (!files || files[name] !== ref) return i === 0;
        if (family.includes(v.ownerGaii)) return true;
    }
    return versions.length === 0;
}

/**
 * The classification reader on a page's file (TARGET-082): the page host holds no session, so the
 * reader is the anonymous one, and a shared page's file must also be allowed to leave the organism,
 * as the share's own content is (services/workspace/operations/public-collectors.ts). A file it keeps back answers as
 * absent.
 *
 * The bytes go as they are stored. In a frame an AI asked for (the token's `ai`), a file of a regulated data
 * domain whose details an AI gets only replaced or removed is therefore kept back; a member's own frame
 * shows it as before.
 */
async function passesClassification(
    deps: { storage: Storage; config: AimeatConfig }, file: StorageFileRecord, owner: string, key: string, c: PageFrameClaims,
): Promise<StorageFileRecord | null> {
    const reader = readerFor(deps, null);
    const target = () => fileTarget(owner, key, file.workspaceRef);
    const shown = await reader.show([file], target, { whole: !!c.ai });
    if (!shown.length) return null;
    if (c.k !== 'pub') return file;
    const { kept } = await reader.leave(shown, target, { kind: 'share', organismId: c.org, ws: c.ws });
    return kept.length ? file : null;
}

export function pageHostRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    // Framed by the node's own page or by an app of this node (services/page/html-page.ts pageAppAncestor
    // says why an app may). An unparseable baseUrl has no apex to name, and leaves the page host inert.
    const { page: csp, holder: holderCsp } = pageHostPolicies(config);

    /** The headers every response of the page host carries: no Referer may carry a token to a library host. */
    const common = (res: Response, policy: string): void => {
        res.removeHeader('X-Frame-Options');
        res.setHeader('Content-Security-Policy', policy);
        res.setHeader('Permissions-Policy', PAGE_PERMISSIONS_POLICY);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    };

    const serve = async (req: Request, res: Response): Promise<void> => {
        if (!req.pageOrigin || !csp) { sendText(res, 404, 'Not found'); return; }
        // Set before the first refusal: with the node-wide X-Frame-Options left on it, the browser
        // showed "refused to connect" in place of the words. The page's policy names both frames a
        // refusal is read in, the viewer's and the holder's; an answer that serves something sets its own.
        common(res, csp);
        let claims: PageFrameClaims;
        try {
            claims = await verifyPageFrameToken(String(req.params.token ?? ''));
        } catch (err) {
            if (!(err instanceof PageFrameTokenError)) throw err;
            sendText(res, 404, 'This page address has expired. Open the page again from the place it was shared in.');
            return;
        }
        const raw = req.params.path;
        const path = Array.isArray(raw) ? raw.join('/') : (typeof raw === 'string' ? raw : '');
        // `/p/<token>/` is the holder the viewer frames; `index.html` beside it is the page itself.
        const isHolder = path === '';
        const isPage = path === 'index.html';
        // Into a frame only. A browser that opens the address in a tab of its own is sent to the
        // page's viewer; one that says nothing about where the response goes is told so, because the
        // frame is the one place this page is allowed to run.
        const dest = req.get('sec-fetch-dest');
        if (dest === 'document' || ((isHolder || isPage) && dest && dest !== 'iframe')) { res.redirect(302, viewerOf(config, claims)); return; }
        if (!dest) { sendText(res, 403, `This page opens inside its viewer: ${viewerOf(config, claims)}`); return; }

        const key = `organism.${claims.org}.w.${claims.ws}.${claims.ns}.${claims.id}.${claims.r}`;
        const rec = await findWorkspaceRecord(storage, key);
        if (!rec || !isHtmlPageValue(rec.value)) { sendText(res, 404, 'This page is no longer here.'); return; }
        const share = await readShareMetaOf(storage, config, claims.org, claims.ws);
        const sharedNow = isDocPublicAt(share, claims.sp, claims.id);
        // The token names no reader, so a shared frame asks as a visitor does. A member's frame was made for
        // somebody the reader let in (routes/organisms/workspace-pages.ts) and ends within the hour.
        const keptFromPublic = async (): Promise<boolean> => (share.access !== 'organism' && ownerWithheld(rec.ownerGaii))
            || decidedRecordOwner(memoryTarget(rec.ownerGaii, rec.key)) !== null || !(await organismForPublicRead(storage, claims.org));
        if (claims.k === 'pub' && (!sharedNow || await keptFromPublic())) {
            sendText(res, 404, 'This page is no longer shared.');
            return;
        }
        // The AI label of the page and of its files is decided for the page as it stands: public while
        // an open share serves it to anyone (services/workspace/share.ts shareIsOpen), as the viewer's
        // own answer decides it. The member's frame and the public one say the same.
        const openNow = sharedNow && shareIsOpen(share);
        const served = (provenanceId: string | null | undefined) => loadServedProvenance(storage, config, provenanceId,
            openNow && provenanceId ? { alsoPublic: new Set([provenanceId]) } : undefined);

        if (isHolder) {
            const holder = pageFrameHolderHtml();
            if (!holder) { sendText(res, 500, 'This page could not be loaded.'); return; }
            common(res, holderCsp);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            if (req.method === 'HEAD') { res.end(); return; }
            res.send(holder);
            return;
        }
        // The page and every file of it keep the page's policy set above: a file the frame navigates
        // to is as sandboxed as the page.
        if (isPage) {
            // The machine-readable marks ride on the page (the AI-Disclosure and Link headers, and in
            // the document its meta, link and JSON-LD), as on an app; the visible label is the strip
            // around the frame (components/HtmlPageFrame.js), which the page cannot draw over.
            const prov = await served(rec.aiProvenanceId);
            setProvenanceHeaders(res, prov);
            const buf = withPageFrameShim(prov ? applyServeMarks(rec.value.html, { provenance: prov, isDocument: true }).toString('utf-8') : rec.value.html);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'private, no-store');
            res.setHeader('Content-Length', String(buf.length));
            if (req.method === 'HEAD') { res.end(); return; }
            res.send(buf);
            return;
        }
        const files = rec.value.files && typeof rec.value.files === 'object' ? rec.value.files : {};
        const ref = pageFileNameOk(path) ? files[path] : undefined;
        const toPublic = claims.k === 'pub' && share.access !== 'organism';
        const file = typeof ref === 'string' ? await pageFile({ storage, config }, rec.ownerGaii, ref, claims, path, toPublic) : null;
        if (!file || !isServablePageFileType(file.mimeType)) { sendText(res, 404, 'Not found'); return; }
        // The page asks for its own files from an opaque origin (the sandbox), so no file can be
        // same-origin to it: with CORP same-origin the browser refused every picture, stylesheet and
        // script of every page, while a status check from a server saw 200 (aimeat.io, 2026-10-17).
        // cross-origin lets the page load them; ACAO * lets a font, which loads in cors mode, and the
        // request carries no credentials. Neither opens anything new: the address is the frame token,
        // which only a reader who passed the page's gate was given, and it ends with that token.
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Access-Control-Allow-Origin', '*');
        // A picture's own record, decided like the page: a generated image owes its label where the page is public.
        setProvenanceHeaders(res, await loadServedProvenance(storage, config, file.aiProvenanceId,
            openNow && file.aiProvenanceId ? { alsoPublic: new Set([file.aiProvenanceId]) } : undefined));
        res.setHeader('Content-Type', file.mimeType);
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.setHeader('Content-Length', String(file.data.length));
        if (req.method === 'HEAD') { res.end(); return; }
        res.send(file.data);
    };

    const guarded = (req: Request, res: Response): void => {
        serve(req, res).catch(err => {
            logger.warn('page host: a page could not be served', { error: String(err), path: req.path });
            if (!res.headersSent) sendText(res, 500, 'This page could not be loaded.');
        });
    };
    // The holder's script: the same for every page, so it carries no token and may be cached.
    router.get('/p/_/holder.js', (req, res, next) => {
        if (!req.pageOrigin) { next(); return; }
        const script = pageFrameHolderScript();
        if (!script) { sendText(res, 404, 'Not found'); return; }
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.send(script);
    });
    // The address of the page without its slash: the page's relative file names would resolve one
    // level up, so it moves to the address that ends in one.
    // Express matches `/p/:token` with a trailing slash too (non-strict routing), so the address
    // that already ends in one goes on to the route below.
    router.get('/p/:token', (req, res, next) => {
        if (!req.pageOrigin || req.path.endsWith('/')) { next(); return; }
        res.redirect(301, `/p/${encodeURIComponent(String(req.params.token))}/`);
    });
    router.get('/p/:token/{*path}', (req, res, next) => { if (!req.pageOrigin) { next(); return; } guarded(req, res); });
    router.head('/p/:token/{*path}', (req, res, next) => { if (!req.pageOrigin) { next(); return; } guarded(req, res); });
    return router;
}
