/**
 * @file test/helpers/patient-waits-load.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Loaded with `--import` in front of every E2E suite on a developer's machine
 *   (run-e2e-lane.ts): raises the wait limits of the suite and its helpers as their files are loaded.
 *   What is raised, and why, is in patient-waits.ts.
 *
 *   ITS PLACE IS BEFORE tsx, AND ITS NAME ENDS IN .mjs. Node asks the loader registered last first, and
 *   tsx then asks this one for the source, so the limits are raised in the TypeScript text and a stack
 *   trace still names the suite's own lines. When a .ts file is preloaded before tsx, tsx registers in
 *   another way and this loader gets its compiled output, where every line is line 1.
 * @structure registerHooks load · globalThis.__patientWaits
 * @usage node --import ./test/helpers/patient-waits-load.mjs --import tsx test/e2e-x.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import { makeRuntime, patientWaits, RUNTIME } from './patient-waits.ts';

globalThis[RUNTIME] = makeRuntime();

/** A suite, or a helper beside this file. The runtime itself is loaded before the hook exists. */
const OF_A_SUITE = /\/test\/(?:e2e-[^/]+|helpers\/[^/]+)\.ts(?:\?|$)/;

registerHooks({
    load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (!url.startsWith('file:') || !OF_A_SUITE.test(url) || loaded.source === null || loaded.source === undefined) return loaded;
        const code = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
        const path = fileURLToPath(url.split('?')[0]).replaceAll('\\', '/');
        return { ...loaded, source: patientWaits(code, path.slice(path.lastIndexOf('/test/') + 1)) };
    },
});
