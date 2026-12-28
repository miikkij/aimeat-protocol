/**
 * @file src/data/library-packs/sdk-atelier-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-atelier-2.js: the kit of Atelier with the app made from its data model.
 *   It says what this generation adds; every component it shares is described by the first kit's entry (sdk-ui.ts).
 * @structure ATELIER_2_PACKS: LibraryPack[]
 * @usage Spread into SDK_PACKS by ./sdk.ts. Do not import directly.
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import type { LibraryPack } from './types.js';

export const ATELIER_2_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-atelier-2',
    kind: 'sdk',
    category: 'ui',
    title: 'Atelier 2: the app from its data model',
    description: 'A new app that keeps records is a data model and one call. The model in the page says what the app keeps, who sees it and the steps of the work; the library makes the whole app from it: sign-in, projects that each have their own people, a page for each kind of record, steps two cannot take at once, what waits and what has happened, invitations, a start text for an AI, an introduction, a tour, and the tools the person\'s own AI uses. It holds every component of the first Atelier kit as well.',
    url: '/v1/libs/aimeat-atelier-2.js',
    include: [
      '<link rel="stylesheet" href="{{BASE_URL}}/lib/aimeat-atelier-2.css">',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-auth.js"></script>',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-data.js"></script>',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-live.js"></script>',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-organism.js"></script>',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-atelier-2.js"></script>',
    ],
    requires: ['aimeat-auth', 'aimeat-data', 'aimeat-live', 'aimeat-organism'],
    license: 'MIT',
    apiSurface: 'AIMEAT.atelier',
    aiDoc: [
      'LOAD IT IN PLACE OF aimeat-atelier.js, never beside it, with its own stylesheet. It is AIMEAT.atelier with every',
      'component of the first kit (each is described by GET /v1/library-packs/aimeat-atelier and in the section kit-<name>)',
      'and the calls below. AIMEAT.atelier.generation is 2.',
      '',
      'START FROM THE TEMPLATE shell-records, a whole working app, and read the build specification\'s one text:',
      'aimeat_handbook_get { tier: "build-app-atelier-2" }, or GET /v1/prompts/build-app-atelier-2?format=txt.',
      '',
      'THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS:',
      '  modelApp({ title, motto?, mark?, look?, projects?, pages?, introduction?, tour?, signInWhy? }) → { app, model,',
      '    open(page, id?), page(), destroy() } makes the whole app from the page\'s aimeat-model block. projects: \'project\'',
      '    names the kind that has one record in each project; without it the group has one shared place. pages changes a',
      '    page ({ board, list, filters, above, below }), leaves one out (false) or adds your own ({ label, icon, draw(host,',
      '    ctx) }). ctx is { model, app, open(page, id), page, id }.',
      '  activity({ target, model, kinds?, title?, onPick?(kind, id) }) → { el, destroy() }: what has happened in the',
      '    records since the person was last here, newest first, with who did it.',
      '  eventsOf([model.task, model.rule]) → the same as a list of { id, ts, title, sub, tone, who, col, rec }.',
      '  projectHub(spec) and aiStartText(spec) are what modelApp() draws the projects page and the AI\'s start page with.',
      '',
      'Your own button takes a step of the work with ctx.model.<kind>.step(id, \'take\', values), which checks what the ready',
      'button checks; never write the state yourself. Every text is one string or one per language, { en, fi }.',
    ].join('\n'),
    changelog: [
      { version: '2.0.0', date: '2026-12-28', summary: 'First version: modelApp() with projects, what waits and what has happened, an AI\'s start page, invitations and a tour made from the data model. An app made with aimeat-atelier.js keeps loading that file; the two change apart.' },
    ],
    interviewTriggers: [],
    sizeEstimate: '~1MB with the whole kit',
    status: 'preview',
    modelTier: 'needs-doc',
  },
];
