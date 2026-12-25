/**
 * @file src/tool-catalog/definitions/ui-library.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two tools that read the component catalogue of this node's own interface: the
 *   list, and one component whole. An AI asked to change a page reads which component draws what,
 *   what data it takes and which theme tokens it follows, before it writes a line.
 * @structure uiLibraryTools
 * @usage import { uiLibraryTools } from './ui-library.js';
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-15 — aimeat_ui_component_list says an app is built with the Atelier kit and names `app_kit`
 *     (ninth walk, 15.12: an AI building an app looked here for AIMEAT.atelier.i18n).
 *   2026-11-24 — Both tools on the `appdev` surface too: a v2 surface is a task, and building an app
 *     reads the component catalogue (decision of 2026-11-24, wish-v2-surfaces-kuntoon).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.2.0 — 2026-09-24 — "component" for every catalogue entry, as the lab and the language
 *     context say it (Jouni's ruling); a shape is a component drawn by a class in poster.css.
 *   v1.1.0 — 2026-09-24 — aimeat_ui_component_get names the themes that carry CSS for the component.
 *   v1.0.0 — 2026-09-23 — Initial (UI consolidation phase 1).
 */
import { z } from 'zod';
import type { AimeatToolDefinition } from './types.js';

export const uiLibraryTools = [
    {
        name: 'aimeat_ui_component_list',
        description: "List the components this node's own web interface is built from: each one with a module (in /components/ with its own stylesheet, kind 'component') and each shape of the design language (a class in poster.css, kind 'shape'). Every row says what the component is, how it is called, and which pages draw it. `kind` narrows to 'component' or 'shape', `status` to 'active' or 'unused' (a component no page draws today), and `q` finds words in the name, summary, use or classes. Read one component whole with aimeat_ui_component_get before you change a page of this node or build a new one: reuse the component that exists rather than writing a second copy. An app does not load these parts: it is built with the Atelier kit (AIMEAT.atelier, its words through AIMEAT.atelier.i18n), and `app_kit` in the answer says where the kit is described.",
        caller: 'agent', othersText: 'none',
        visibility: { publicMcp: true, connectorMcp: true, cliFallback: true },
        annotations: { title: 'Interface parts: list', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // On `admin`: ...and the parts those pages are drawn from, and the themes they wear.
        // On `agent`: The parts this node's own interface is built from, read before a page is changed.
        // On `appdev`: building an app reads which component exists before it writes a second copy.
        surfaces: ['agent', 'admin', 'appdev'],
        input: {
            kind: { type: 'string', description: "'component' or 'shape'.", zod: z.enum(['component', 'shape']) },
            status: { type: 'string', description: "'active' or 'unused'.", zod: z.enum(['active', 'unused']) },
            q: { type: 'string', description: 'Words to find; every word must match.', zod: z.string().max(200) },
        },
    },
    {
        name: 'aimeat_ui_component_get',
        description: "Read one component of this node's own web interface whole: its data shape and every field, when to use it, its variants and the class or prop that selects each, one example data set, the theme tokens its stylesheet reads, the names its module exports, the files and pages that use it, and the themes of this node that have CSS for it (with whether that CSS is served; aimeat_theme_component_css_set changes it). `id` is the id from aimeat_ui_component_list (for example 'step-card' or 'slab') or the module's name ('StepCard').",
        caller: 'agent', othersText: 'none',
        visibility: { publicMcp: true, connectorMcp: true, cliFallback: true },
        annotations: { title: 'Interface parts: one, whole', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        surfaces: ['agent', 'admin', 'appdev'],
        input: {
            id: { type: 'string', required: true, description: "The component's id or name, from aimeat_ui_component_list.", zod: z.string().min(1).max(80) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
