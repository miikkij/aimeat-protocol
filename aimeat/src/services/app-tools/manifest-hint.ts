/**
 * @file src/services/app-tools/manifest-hint.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app ids an owner publishes a tool manifest for: the signpost an APP_TOOLS_NOT_FOUND
 *   answer carries, for aimeat_app_tools_get (services/app-tools/read.ts) and aimeat_app_tool_invoke
 *   (mcp/exchange-run.ts). A file of its own because it asks who an app opens for
 *   (services/app-rights/tools-manifest-reach.ts), which reads organisms and workspaces, and manifest-read.ts is
 *   imported by the write path those import (check:import-cycles).
 * @structure appToolManifestIds
 * @usage const near = await appToolManifestIds(storage, ownerGhii, includePrivate, config);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved out of manifest-read.ts, whose history holds its own.
 */
import type { Storage } from '../../storage/interface.js';
import type { ContentAccess } from '../../config/visibility.js';
import { servedAsPublic } from '../closed-node-level.js';
import { withoutHiddenToolManifests } from '../app-rights/tools-manifest-reach.js';
import { appIdFromToolsKey } from '../../models/app-tool-schemas.js';
import { logger } from '../../utils/logger.js';
import { appDisplayName, splitAppRef } from '../app-record/app-ref.js';

/**
 * The app ids this owner publishes a tool manifest for — the signpost on an APP_TOOLS_NOT_FOUND.
 * A cross-owner caller sees only the public ones, matching the read gate itself, so the hint can
 * never reveal that a private manifest exists.
 */
export async function appToolManifestIds(
    storage: Storage, ownerGhii: string, includePrivate: boolean, access: { contentAccess?: ContentAccess }, asked?: string,
): Promise<string[]> {
    try {
        const all = await storage.listMemory(ownerGhii, { prefix: 'apps.' });
        // Another account's hint names no manifest of an app the operator hid (services/app-rights/tools-manifest-reach.ts).
        // Only the manifests go through it: the hint names nothing else, and the rule reads an app for
        // each workspace-links record it is handed.
        const recs = includePrivate ? all : await withoutHiddenToolManifests(storage, all.filter(r => appIdFromToolsKey(r.key) !== null), null);
        // Shown as a caller may send them, without `.html` (services/app-record/app-ref.ts). The twelve are the
        // ones nearest the name asked, not the first twelve in the alphabet: an owner with more
        // manifests than that never saw the right one named (2026-11-20, `lifecycle-central`).
        const want = asked ? appDisplayName(splitAppRef(asked).name).toLowerCase() : '';
        const nearness = (id: string): number => {
            if (!want) return 2;
            const n = id.toLowerCase();
            if (n.includes(want) || want.includes(n)) return 0;
            return want.split(/[-_.]/).some(part => part.length > 2 && n.includes(part)) ? 1 : 2;
        };
        return [...new Set(recs
            .filter(r => includePrivate || servedAsPublic(access, r.visibility))
            .map(r => appIdFromToolsKey(r.key))
            .filter((id): id is string => !!id)
            .map(appDisplayName))]
            .sort((a, b) => nearness(a) - nearness(b) || a.localeCompare(b))
            .slice(0, 12);
    } catch (err) {
        // The hint is a courtesy on a path that has already failed; never turn it into a second
        // failure — but say so, or a broken listing looks like an owner with no manifests.
        logger.warn('app-tool manifest hint could not be built', { ownerGhii, error: String(err) });
        return [];
    }
}
