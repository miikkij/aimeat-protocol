/**
 * @file sdk-tour.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-tour.js: the Atelier kit's guided tour served alone, for
 *   a page that does not load the whole kit. Its own file because library-packs/sdk.ts is near the
 *   line ceiling.
 * @structure TOUR_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.0.0 - 2026-12-29 - Initial (wish-opastuksen-nelj-korjausta-kielen-vaihto-hidas-lataus-turhat-).
 */
import type { LibraryPack } from './types.js';

export const TOUR_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-tour',
    kind: 'sdk',
    category: 'ui',
    title: 'Guided tour, on its own',
    description: 'Walk a person through a page one place at a time: a spotlight on a dimmed page that stays usable, a card that says what the place is for, Back and "Step 2 of 5", and on a phone a sheet at the bottom that never covers the place. The same tour as the Atelier kit\'s, served alone for a page that does not load the kit.',
    url: '/v1/libs/aimeat-tour.js',
    include: [
      '<link rel="stylesheet" href="{{BASE_URL}}/lib/aimeat-atelier/tour.css">',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-tour.js"></script>',
    ],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.tour',
    status: 'preview',
    modelTier: 'needs-doc',
    interviewTriggers: ['tour', 'walkthrough', 'onboarding', 'show around', 'opastus', 'recorrido'],
    sizeEstimate: '~17KB',
    promptGroup: 'core',
    promptLine: '- aimeat-tour.js: a guided tour of a page that is not on the Atelier kit, one place at a time (`AIMEAT.tour.tour({ steps }).start()`); an Atelier app uses AIMEAT.atelier.tour instead.',
    aiDoc: 'AIMEAT.tour is the Atelier kit\'s guided tour served alone: the same code as AIMEAT.atelier.tour, so everything said of that tour holds here. Link /lib/aimeat-atelier/tour.css for its look.\n'
      + 'THE CALLS: tour({ steps?, tours?, invite?, labels?: { next, done, skip, back }, onStep?(step, index, place), onDone?(tourId, finished) }) → { start(which?, { at? }), end, next, back, point(place, { title, text, actions }), invite(), button(), list(), places(), set({ tours | steps }), isRunning(), destroy() }. A step is { target?: a selector, an element or a function that answers one, help?: a data-ak-help id, title?, text?, do?: "click" | "input" | "change" }; a step without a place is a card in the middle of the screen, and a step whose place is not on the screen is passed. title and text are a string or one per language ({ en, fi, es }). start(which, { at }) starts at that step, counted from 0. readTourBlock(document) reads the page\'s own <script type="application/json" id="aimeat-tour"> block. i18n.lang() and i18n.setLang(lang) say and set the language of the tour\'s own words (Next, Step n of m); i18n.onChange(fn) follows it.\n'
      + 'THE FLOW: const tr = AIMEAT.tour.tour({ steps: [{ title: \'What this is\', text: \'Keeps your errands.\' }, { target: \'#add\', text: \'Add one here.\', do: \'click\' }] }); helpButton.onclick = () => tr.start();\n'
      + 'NOT THIS LIBRARY: an app on the Atelier kit already has the tour as AIMEAT.atelier.tour, with the header\'s button and the owner\'s switch for the invitation; loading this file beside the kit adds nothing.',
    changelog: [{ version: '1.0.0', date: '2026-12-29', summary: 'The Atelier kit\'s guided tour served alone, for a page that does not load the kit.' }],
  },
];
