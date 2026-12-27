/**
 * @file src/mcp/portfolio.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat_portfolio_publish` — the person's own welcome page, written by their AI.
 *
 *   The moment this exists for: somebody says "make my welcome page better" in their chat, and the
 *   page changes. No copying, no pasting a blob back into a box. It is the first time the
 *   difference between a copy-prompt and a connected AI is something they can see rather than be
 *   told about, and until now there was no way for an agent to do it over MCP at all.
 *
 *   A separate tool from `aimeat_company_portfolio_publish` rather than a target parameter on it.
 *   The parameter version was considered and rejected: it would leave a tool whose name says
 *   `company` publishing a person's page, and renaming that tool breaks agents already connected.
 *   Two honest names cost less than one that lies. This is the exception the "no new MCP tools"
 *   rule allows, and this paragraph is the justification that rule requires.
 *
 *   Measured 2026-08-09 before writing this: an agent token already reaches the REST portfolio
 *   routes (`PUT /v1/portfolio/config` answered 200 and the owner read the change back). The gap
 *   was never permission, only that MCP had no door to it.
 * @structure registerPortfolioTools(mcp, storage, config, getAgentGaii, caller)
 * @usage registerPortfolioTools(mcp, storage, config, getAgentGaii, caller);
 * @version-history
 *   2026-12-26 — A session opened before the operator turned portfolios off is refused FEATURE_DISABLED.
 *   2026-12-26 — A page that does not fit in the account's file quota answers QUOTA_EXCEEDED.
 *   2026-12-26 — The note about the page's writer names the bytes this call wrote (security review U9).
 *   2026-12-14 — `published` is true only when the stored page is served at `url`; `stored` says the page
 *     was saved. A saved page that was not switched on answered published: true (third walk, 14.12).
 *   2026-10-31 — aimeat_portfolio_publish by a writer without memory:read files the owner's question whether
 *     the page may read their memory, and answers it as memory_read (services/portfolio-read-hold.ts; audit H-9).
 *   2026-10-24 — aimeat_portfolio_publish refuses the shared anonymous principal with AUTH_REQUIRED, as
 *     PUT /v1/portfolio/upload does (secaudit2026oct22, routes/auth.ts:anonymous-mint:writes-outside-anonymous-namespace).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — `access` (anyone, signed-in, organism:<id>) says who may open the page, and `html` may be
 *     left out to change only that; opening a page that is on to anyone passes the publish gate (V3.10).
 *   2026-10-18 — `enable: true` asks the publish gate (services/portfolio-publish-gate.ts): an agent without
 *     publish:public stores the page, leaves it off and answers with `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-08 — The page is written with the agent as its writer, so it carries an AI-provenance record.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.2.0 — 2026-10-03 — `enable: true` switches the page on, as the welcome-mat paste does, unless
 *     the person switched it off; the answer carries `served`. A card published here for a person who
 *     never pasted a mat was stored and answered 404 at the address the tool handed back.
 *   v1.1.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-09-03 — The answer names addresses this node serves. It used to hand back
 *     `/p/{owner}`, which no route has ever answered (404 on aimeat.io, measured 2026-09-03), so the
 *     one thing the person was told to look at was a dead link. Now `url` is the apex page and
 *     `standalone_url` the person's own origin when the node has one, the same two the Portfolio
 *     tab shows.
 *   v1.0.0 — 2026-08-09 — Initial (P23).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { parseGAII, localAccountName } from '../utils/gaii.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { annotationsFor } from './annotations.js';
import { portfolioWriteGaii, switchPortfolioOnUnlessTurnedOff } from '../services/portfolio-record/config.js';
import { writePortfolioHtml } from '../services/portfolio/page-write.js';
import { portfolioStandaloneUrl } from '../services/portfolio/standalone-url.js';
import { emitChange } from '../services/event-bus.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { portfolioRaiseAsk, filePortfolioAsk } from '../services/portfolio/publish-gate.js';
import { publishAskedFields } from '../services/app/publish-gate.js';
import { mergePortfolioConfig, portfolioSwitchState } from '../services/portfolio-record/config.js';
import { notePortfolioWriter } from '../services/portfolio/read-hold.js';
import { parsePageAccessInput, pageAccessOf } from '../services/page/access.js';
import { featureOff } from '../services/feature-switch/switch.js';
import { toolError } from './tool-error.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

const out = (payload: unknown, isError = false): TextResult => ({
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
});

export function registerPortfolioTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    /** The session's caller, for the publish gate switching the page on passes. */
    caller: () => CallerContext,
): void {
    // The operator's kill switch, honoured here too. server-bootstrap/routes-loader.ts mounts
    // the whole portfolio router only when config.portfolioEnabled is true, so on a node with the
    // feature off there is no upload route at all. This tool registered regardless, so an agent
    // could still write portfolio/index.html as a PUBLIC storage file under the owner's namespace
    // and be handed a /p/{owner} address the node does not serve.
    if (!config.portfolioEnabled) return;

    mcp.registerTool(
        'aimeat_portfolio_publish',
        {
            description: descriptionFor('aimeat_portfolio_publish'),
            inputSchema: zodShapeFor('aimeat_portfolio_publish'),
            annotations: annotationsFor('aimeat_portfolio_publish'),
        },
        async ({ html, enable, access: accessIn }): Promise<TextResult> => {
            // Asked at each call too: this session's tools were listed while the feature was on.
            const off = featureOff(config, 'portfolio');
            if (off) return toolError(off.code, off.message);
            // The page is a public page of the account, outside the anonymous/ namespace: the
            // shared anonymous principal does not write it (PUT /v1/portfolio/upload refuses it too).
            if (isAnonymousPrincipal({ sub: getAgentGaii() })) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const owner = parseGAII(getAgentGaii()) ? localAccountName(getAgentGaii()) : '';
            if (!owner) {
                return out({ error: 'NO_OWNER', message: 'Could not resolve the owner from this session' }, true);
            }
            if (html === undefined && accessIn === undefined) {
                return toolError('INVALID_INPUT', 'Send html (the page), access (who may open it), or both.');
            }

            const maxBytes = (config.portfolioMaxSizeKb ?? 512) * 1024;
            const data = html === undefined ? null : Buffer.from(html, 'utf8');
            if (data && data.length > maxBytes) {
                return out({
                    error: 'QUOTA_EXCEEDED',
                    message: `The page is ${Math.round(data.length / 1024)}KB and the limit is ${config.portfolioMaxSizeKb ?? 512}KB`,
                    size_kb: Math.round(data.length / 1024),
                }, true);
            }
            // Who may open the page (services/page/access.ts), checked for the agent's owner before any write.
            const access = accessIn === undefined ? null : await parsePageAccessInput(storage, accessIn, { identity: getAgentGaii() });
            if (access && 'refusal' in access) return toolError(access.refusal.code, access.refusal.message);

            // Same target the REST route writes, so the page an agent publishes is the same file the
            // browser reads. Resolving it anywhere else is how two "welcome pages" come to exist.
            const target = await portfolioWriteGaii(storage, owner, config.nodeId);
            // The publish gate, as PUT /v1/portfolio/upload asks it (services/portfolio/publish-gate.ts):
            // switching on a page never switched, or opening a page that is on to anyone, makes it public.
            // Asked before the page is written.
            const gate = enable === true || access
                ? await portfolioRaiseAsk({ storage, config }, caller(), undefined, owner,
                    { overridesOff: false, ...(enable === true ? { enabled: true } : {}), ...(access ? { access: access.store } : {}) })
                : { kind: 'go' as const };
            if (gate.kind === 'refused') return out({ error: gate.code, message: gate.message }, true);
            const held = gate.kind === 'ask' ? gate.change.field : null;
            if (data) {
                const stored = await writePortfolioHtml({ storage, config }, target, data, { principal: getAgentGaii(), pipeline: 'mcp.portfolio_publish' });
                if (!stored.ok) return out({ error: 'QUOTA_EXCEEDED', message: stored.reason }, true);
            }
            // A writer without memory:read: the page reads the owner's memory once the owner allows it (audit H-9).
            const readAsk = data ? await notePortfolioWriter({ storage, config }, owner, caller(), undefined, data) : undefined;
            if (access && held !== 'access') await mergePortfolioConfig(storage, target, { access: access.store });
            const served = await switchPortfolioOnUnlessTurnedOff(storage, config.nodeId, owner, target, enable === true && held !== 'enabled');
            const asked = gate.kind === 'ask' ? await filePortfolioAsk({ storage, config }, owner, gate) : undefined;
            emitChange('portfolio');
            // Both addresses the node actually serves, and none it does not: the person is told
            // to look, so the link has to open.
            // `published` is true only when the page this call stored is what the address shows now:
            // a stored page that is not switched on read as public to a chat (third walk, 14.12).
            return out({
                published: data !== null && served,
                stored: data !== null,
                served,
                access: pageAccessOf((await portfolioSwitchState(storage, owner, config.nodeId)).access),
                ...(data ? { size_kb: Math.round(data.length / 1024) } : {}),
                url: `${config.baseUrl.replace(/\/+$/, '')}/v1/portfolio/${encodeURIComponent(owner)}`,
                standalone_url: portfolioStandaloneUrl(config, owner),
                note: gate.kind === 'ask'
                    ? held === 'access'
                        ? 'The page is on, and opening it to anyone waits for the person\'s approval (publish_request says what to tell them). Until then it opens for whom it opened before.'
                        : 'The page is stored and not public yet: making it public waits for the person\'s approval (publish_request says what to tell them).'
                    : served
                        ? 'Tell the person the address and let them look. A page they have not seen is not finished.'
                        : enable === true
                        ? 'The page is stored, and the person switched their page off, so the address shows nothing yet. Tell them they switch it on themselves on the Portfolio page (/v1/profile?tab=portfolio).'
                        : 'The page is stored and not public yet. When the person approves it and wants it public, publish again with enable: true, or they switch it on on the Portfolio page (/v1/profile?tab=portfolio).',
                ...publishAskedFields(asked),
                ...(readAsk ? { memory_read: publishAskedFields(readAsk) } : {}),
            });
        },
    );
}
