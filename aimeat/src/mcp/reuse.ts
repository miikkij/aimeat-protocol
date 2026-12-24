/**
 * @file src/mcp/reuse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_reuse on the node MCP. Every action calls the function of services/reuse/service.ts
 *   that /v1/reuse calls, with the session's caller; a refusal for a missing permission word names the word
 *   and where the owner grants it.
 * @structure registerReuseTool(mcp, config, storage, caller)
 * @usage registerReuseTool(mcp, config, storage, caller);   // from registerCoreDataPackageTools
 * @version-history
 *   v1.3.0 — 2026-12-24 — Saved searches and the person's own folders.
 *   v1.2.0 — 2026-12-24 — The actions `look` and `untake`, and `filter` and `columns` for import.
 *   v1.1.0 — 2026-12-24 — The action `import`.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import type { ReuseResult } from '../services/reuse/contract.js';
import {
    reuseFind, reuseImport, reuseLook, reuseRuleAsk, reuseRuleRead, reuseShare, reuseTake, reuseUntake, reuseUpdate, reuseUnwatch, reuseUsers, reuseUses, reuseWant, reuseWatch, reuseWatches,
    reuseFolder, reuseFolders,
} from '../services/reuse/service.js';
import { REUSE_ACTIONS } from '../tool-catalog/definitions/reuse.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { annotationsFor } from './annotations.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { toolError } from './tool-error.js';

export function registerReuseTool(mcp: McpServer, config: AimeatConfig, storage: Storage, caller: () => CallerContext): void {
    const answer = (out: ReuseResult<unknown>) => {
        if (out.ok) return { content: [{ type: 'text' as const, text: JSON.stringify(out.data) }] };
        const words = out.code === 'SCOPE_DENIED' ? [...out.message.matchAll(/"([a-z]+:[a-z-]+)"/g)].map(m => m[1]!) : [];
        if (words.length) return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_reuse', words, { baseUrl: config.baseUrl, agentGaii: caller().principal }) }], isError: true as const };
        return toolError(out.code, out.message);
    };
    mcp.registerTool('aimeat_reuse', {
        description: descriptionFor('aimeat_reuse'), inputSchema: zodShapeFor('aimeat_reuse'), annotations: annotationsFor('aimeat_reuse'),
    }, async (a) => {
        const deps = { storage, config };
        const who = caller();
        const action = String(a.action);
        const spec = REUSE_ACTIONS[action];
        if (!spec) return toolError('INVALID_INPUT', `action is one of ${Object.keys(REUSE_ACTIONS).join(', ')}.`);
        const missing = spec.required.filter(f => a[f as keyof typeof a] === undefined || a[f as keyof typeof a] === '');
        if (missing.length) return toolError('INVALID_INPUT', `action "${action}" needs ${missing.join(' and ')}.`);
        const known = new Set(['action', ...spec.required, ...spec.optional]);
        const unread = Object.keys(a).filter(f => a[f as keyof typeof a] !== undefined && !known.has(f));
        if (unread.length) return toolError('INVALID_INPUT', `action "${action}" does not read ${unread.join(', ')}. It reads ${[...known].slice(1).join(', ') || 'nothing more'}.`);
        switch (action) {
            case 'find': return answer(await reuseFind(deps, who, { q: a.q, uses: a.uses, free: a.free, importable: a.importable, country: a.country, maker: a.maker, where: a.where, limit: a.limit }));
            case 'watch': return answer(await reuseWatch(deps, who, { q: a.q!, uses: a.uses, free: a.free, country: a.country, where: a.where }));
            case 'watches': return answer(await reuseWatches(deps, who));
            case 'unwatch': return answer(await reuseUnwatch(deps, who, { watch: a.watch! }));
            case 'folders': return answer(await reuseFolders(deps, who, { folder: a.folder, q: a.q, from: a.from }));
            case 'folder': return answer(await reuseFolder(deps, who, {
                folder: a.folder!, title: a.title, description: a.description, license: a.license, attribution: a.attribution, visibility: a.visibility,
                share: a.share, keep: a.keep, release: a.release, stop: a.stop,
            }));
            case 'look': return answer(await reuseLook(deps, who, { id: a.id!, file: a.file, sheet: a.sheet, q: a.q, from: a.from }));
            case 'untake': return answer(await reuseUntake(deps, who, { receipt: a.receipt! }));
            case 'update': return answer(await reuseUpdate(deps, who, { receipt: a.receipt!, auto: a.auto, accept_licence: a.accept_licence }));
            case 'take': return answer(await reuseTake(deps, who, {
                id: a.id!, file: a.file, purpose: a.purpose!, work: a.work, uses: a.uses, name_visible: a.name_visible, stated: { price: a.accept_price, currency: a.accept_currency },
            }));
            case 'import': return answer(await reuseImport(deps, who, {
                id: a.id!, organism_id: a.organism_id!, ws: a.ws!, purpose: a.purpose!, work: a.work, uses: a.uses, file: a.file, sheet: a.sheet, filter: a.filter, columns: a.columns,
                space: a.space, language: a.language as 'en' | 'fi' | 'es' | undefined, name_visible: a.name_visible,
            }));
            case 'uses': return answer(await reuseUses(deps, who, { work: a.work, limit: a.limit }));
            case 'users': return answer(await reuseUsers(deps, who, { material: a.material, limit: a.limit }));
            case 'want': return answer(await reuseWant(deps, who, { q: a.q!, purpose: a.purpose, uses: a.uses, max_month: a.max_month }));
            case 'share': return answer(await reuseShare(deps, who, {
                name: a.name!, title: a.title, description: a.description, license: a.license, attribution: a.attribution,
                keywords: a.keywords, visibility: a.visibility, works: a.works, remove: a.remove,
            }));
            default:
                return a.why === undefined && a.uses === undefined && a.max_month === undefined && a.currency === undefined
                    ? answer(await reuseRuleRead(deps, who))
                    : answer(await reuseRuleAsk(deps, who, { uses: a.uses ?? [], max_month: a.max_month, currency: a.currency, why: a.why ?? '' }));
        }
    });
}
