/**
 * @file atelier-2/index.js
 * @description Atelier 2, served as /v1/libs/aimeat-atelier-2.js: the app comes from its data model. It holds the
 *   whole kit of Atelier (AIMEAT.atelier) and puts over it modelApp() with the parts it is made of. An app loads
 *   this file in place of aimeat-atelier.js, never beside it, and the stylesheet /lib/aimeat-atelier-2.css.
 *
 *   TWO GENERATIONS. aimeat-atelier.js stays as it is for the apps that load it. What is new in how an app is made
 *   comes here, so an app is of the generation whose library it loads, and nothing else says it.
 * @structure Imports atelier/index.js, which attaches AIMEAT.atelier; adds modelApp, projectHub, activity, eventsOf,
 *   aiStartText and `generation: 2`.
 * @usage
 *   <link rel="stylesheet" href="/lib/aimeat-atelier-2.css">
 *   <script src="/v1/libs/aimeat-atelier-2.js"></script>
 *   AIMEAT.atelier.modelApp({ title: 'Team Tasks', mark: 'people', projects: 'project' });
 * @version-history
 *   v2.1.0 — 2026-12-28 — A person field of a form offers the members of the open project.
 *   v2.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import '../atelier/index.js';
import { modelApp } from './model-app.js';
import { projectHub } from './projects.js';
import { activity, eventsOf } from './activity.js';
import { startText } from './ai-start.js';
import { tellWhatChanged, offerMembers } from '../atelier/model-form.js';

tellWhatChanged(true);
offerMembers(true);

/** @type {any} */ (window).AIMEAT.atelier = Object.assign(/** @type {any} */ (window).AIMEAT.atelier, {
  version: '2.1.0',
  generation: 2,
  modelApp, projectHub, activity, eventsOf, aiStartText: startText,
});
