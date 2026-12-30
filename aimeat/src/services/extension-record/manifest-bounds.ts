/**
 * @file src/services/extension-record/manifest-bounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one extension manifest may make the node store and run: how many actions, how
 *   much code the stored actions hold together, and which schedules it may register. Asked by the
 *   manifest builder (manifest.ts buildExtensionRecordFromManifest), which every install path calls:
 *   POST and PUT /v1/extensions, the ZIP upload, the MCP install tool, a package install, the
 *   bundled and seeded extensions.
 *
 *   ACTIONS. Every action stores its own copy of its script (`scriptContent`), so a manifest whose many
 *   actions name one script stored that script once per action: 1500 actions on one 256 kB script, a
 *   request of half a megabyte, stored about 375 MB that every read and call of the extension loaded
 *   (F-fe6c3338f1). A manifest holds at most EXT_MAX_ACTIONS actions, no two with one id, and the code
 *   its actions store together is at most EXT_MAX_STORED_CODE_FACTOR times the per-script limit
 *   (extensions.max_code_size_kb: 32 MB at the default 256 kB). The largest real extension measured on
 *   2026-12-18 has 72 actions holding 16.5 MB, each its own script.
 *
 *   SCHEDULES. The `schedules` list was stored as given and registered at activation with no check, so
 *   one manifest could register thousands of once-a-second jobs past the limits every other schedule
 *   meets (F-e713dd366c). Each entry now needs an action this manifest declares and a cron
 *   the scheduler reads, an id it gives is a string no other entry gives, and it meets the same two operator limits a schedule made on
 *   POST /v1/schedules meets (services/schedule-record/load-limits.ts): schedules.min_interval_seconds for its
 *   cron, and schedules.max_per_owner for the number in one manifest. Registration asks the owner's
 *   count again (schedules.ts), because that count includes the owner's other schedules.
 * @structure EXT_MAX_ACTIONS · EXT_MAX_STORED_CODE_FACTOR · EXT_VERSION_MAX_LENGTH · actionsBoundRefusal(actions, scripts, config) ·
 *   storedCodeRefusal(actions, config) · manifestSchedulesRefusal(schedules, actionIds, config)
 * @usage const bad = actionsBoundRefusal(actions, scripts, config) ?? manifestSchedulesRefusal(manifest.schedules, ids, config);
 * @version-history
 *   2026-12-30 — A schedule whose action or cron is a map is refused by name, whatever the map holds
 *     (security review portion 98).
 *   2026-12-23 — A manifest schedule's cron meets the length and search limits of every schedule
 *     (schedule-record/cron-check.ts), its refusal says why, and its input meets schedules.max_input_kb
 *     (security review portion 40, F-bfb4acaaf2, F-5ec6a6c37e).
 *   2026-12-21 — EXT_VERSION_MAX_LENGTH: an extension's version is at most 256 characters, asked by
 *     the manifest builder and the action PATCH (security review portion 29, F-9bccd9df15).
 *   2026-12-18 — Initial (security review portion 26: F-fe6c3338f1, F-e713dd366c).
 */
import type { AimeatConfig } from '../../config.js';
import { CRON_MAX_LENGTH, cronProblem } from '../schedule-record/cron-check.js';
import { scheduleIntervalRefusal, scheduleSizeRefusal } from '../schedule-record/load-limits.js';

/** The most actions one manifest declares. */
export const EXT_MAX_ACTIONS = 200;

/** The code a manifest's actions store together, in multiples of the per-script limit. */
export const EXT_MAX_STORED_CODE_FACTOR = 128;

/**
 * The longest version an extension carries, from its manifest or from an action PATCH: the limit
 * node-semver puts on a version (256). An unbounded version was stored as given, and the next
 * PATCH without a version raised its last number with a backtracking pattern (F-9bccd9df15).
 */
export const EXT_VERSION_MAX_LENGTH = 256;

/** A manifest value for a message. A map may hold a `toString` of its own, which String() then calls. */
const shown = (v: unknown): string => typeof v === 'object' && v !== null ? (Array.isArray(v) ? 'a list' : 'a map') : String(v);

export interface ManifestBoundRefusal { ok: false; status: number; code: string; message: string }

/**
 * The refusal for code the stored actions would hold together past the ceiling, or null. Asked on the
 * built actions, so it also serves a write that changes one action's script.
 */
export function storedCodeRefusal(
    actions: ReadonlyArray<{ scriptContent: string }>, config: Pick<AimeatConfig, 'extensionMaxCodeSizeKb'>,
): ManifestBoundRefusal | null {
    // Without a per-script limit (a partial test config) there is no ceiling, as the per-script check has none.
    if (!(config.extensionMaxCodeSizeKb > 0)) return null;
    const ceilingKb = config.extensionMaxCodeSizeKb * EXT_MAX_STORED_CODE_FACTOR;
    const totalKb = actions.reduce((sum, a) => sum + Buffer.byteLength(a.scriptContent ?? '', 'utf8'), 0) / 1024;
    if (totalKb <= ceilingKb) return null;
    return {
        ok: false, status: 400, code: 'CODE_TOO_LARGE',
        message: `The actions of this extension would store ${(totalKb / 1024).toFixed(1)} MB of code together, and one extension `
            + `stores at most ${(ceilingKb / 1024).toFixed(0)} MB (${EXT_MAX_STORED_CODE_FACTOR} times the ${config.extensionMaxCodeSizeKb} kB a script may have). `
            + 'Every action stores its own copy of its script, so several actions naming one large script count it once each: '
            + 'give one action an `op` field in its input instead of one action per operation, or split the extension.',
    };
}

/** The refusal for too many actions, a repeated action id, or stored code past the ceiling; null when the actions fit. */
export function actionsBoundRefusal(
    actions: ReadonlyArray<Record<string, unknown>>, scripts: Record<string, string>,
    config: Pick<AimeatConfig, 'extensionMaxCodeSizeKb'>,
): ManifestBoundRefusal | null {
    if (actions.length > EXT_MAX_ACTIONS) {
        return {
            ok: false, status: 400, code: 'TOO_MANY_ACTIONS',
            message: `This manifest declares ${actions.length} actions, and an extension has at most ${EXT_MAX_ACTIONS}. `
                + 'Give one action an `op` field in its input instead of one action per operation, or split the extension.',
        };
    }
    const seen = new Set<string>();
    for (const a of actions) {
        const id = String(a.id);
        if (seen.has(id)) {
            return { ok: false, status: 400, code: 'INVALID_MANIFEST', message: `Action id "${id}" is declared twice; every action needs an id of its own.` };
        }
        seen.add(id);
    }
    return storedCodeRefusal(actions.map(a => ({ scriptContent: scripts[a.script as string] ?? '' })), config);
}

/**
 * The refusal for the manifest's `schedules`, or null. Absent is no schedules. The interval limit is
 * the one POST /v1/schedules asks; the count is asked of this manifest alone here.
 */
export function manifestSchedulesRefusal(
    schedules: unknown, actionIds: ReadonlySet<string>,
    config: Pick<AimeatConfig, 'scheduleMinIntervalSeconds' | 'scheduleMaxPerOwner' | 'scheduleMaxInputKb'>,
): ManifestBoundRefusal | null {
    if (schedules === undefined || schedules === null) return null;
    const bad = (message: string): ManifestBoundRefusal => ({ ok: false, status: 400, code: 'INVALID_MANIFEST', message });
    if (!Array.isArray(schedules)) return bad('schedules must be a list of { id, action, cron }');
    const max = config.scheduleMaxPerOwner;
    if (max && schedules.length > max) {
        return {
            ok: false, status: 400, code: 'SCHEDULE_LIMIT',
            message: `This manifest declares ${schedules.length} schedules, and one owner may keep ${max} on this node. `
                + 'The operator sets this limit (schedules.max_per_owner).',
        };
    }
    const ids = new Set<string>();
    for (const [i, raw] of schedules.entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad(`schedules[${i}] must be a map with id, action and cron`);
        const s = raw as Record<string, unknown>;
        // The id is optional, as it always was (the job is then named by `undefined`); one given is a
        // string, and two given ids differ.
        if (s.id !== undefined && (typeof s.id !== 'string' || !s.id)) return bad(`schedules[${i}]: id must be a non-empty string`);
        const name = typeof s.id === 'string' ? `Schedule "${s.id}"` : `schedules[${i}]`;
        if (typeof s.id === 'string') {
            if (ids.has(s.id)) return bad(`Schedule id "${s.id}" is declared twice; every schedule needs an id of its own.`);
            ids.add(s.id);
        }
        if (typeof s.action !== 'string' || !actionIds.has(s.action)) {
            return bad(`${name} names the action "${shown(s.action)}", which this manifest does not declare.`);
        }
        if (s.timezone !== undefined && typeof s.timezone !== 'string') return bad(`${name}: timezone must be a string such as "Europe/Helsinki"`);
        const tz = typeof s.timezone === 'string' && s.timezone ? s.timezone : undefined;
        const why = typeof s.cron === 'string' ? cronProblem(s.cron, tz) : 'it is missing';
        if (typeof s.cron !== 'string' || why) {
            return { ok: false, status: 400, code: 'INVALID_CRON', message: `${name}: cron "${shown(s.cron).slice(0, CRON_MAX_LENGTH)}" is missing or invalid${tz ? ` in the time zone ${tz.slice(0, 60)}` : ''}: ${why}.` };
        }
        const over = scheduleIntervalRefusal(s.cron, tz, config) ?? scheduleSizeRefusal({ input: s.input as Record<string, unknown> | undefined }, config);
        if (over) return { ok: false, status: over.status, code: over.code, message: `${name}: ${over.message}` };
    }
    return null;
}
