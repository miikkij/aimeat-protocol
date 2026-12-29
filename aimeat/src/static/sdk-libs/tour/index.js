/**
 * @file tour/index.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.tour: the Atelier kit's guided tour served alone, for a page that does not load
 *   the whole kit. The walk is the same code as AIMEAT.atelier.tour (atelier/tour.js, bundled from the
 *   same source, never a copy): the spotlight on a dimmed page that stays usable, the card beside its
 *   place, the phone's bottom sheet, Back, "Step n of m", Escape, do-steps, the one-time invitation
 *   and point(). As a browser receives them, this is 17 kB and the kit's whole bundle 511 kB
 *   (2026-12-29): a person on a slow phone waited over four seconds with nothing on the screen for a
 *   tour that needs a small part of the kit. Served as /v1/libs/aimeat-tour.js; the look is /lib/aimeat-atelier/tour.css,
 *   which the page links. A page that already loads aimeat-atelier.js uses AIMEAT.atelier.tour.
 * @structure tour(spec) · i18n (lang, setLang, onChange) · readTourBlock(doc) · version
 * @usage
 *   <link rel="stylesheet" href="/lib/aimeat-atelier/tour.css"><script src="/v1/libs/aimeat-tour.js"></script>
 *   AIMEAT.tour.tour({ steps: [{ title: 'What this is', text: 'Keeps your errands.' }, { target: '#save', text: 'Save it.' }] }).start();
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (wish-opastuksen-nelj-korjausta-kielen-vaihto-hidas-lataus-turhat-).
 */
import { attach } from '../_core/namespace.js';
import { tour, readTourBlock } from '../atelier/tour.js';
import { i18n } from '../atelier/i18n.js';

/** This library's version. */
export const TOUR_VERSION = '1.0.0';

const api = {
  /** The library's version. */
  version: TOUR_VERSION,
  /** The tour: the same function as AIMEAT.atelier.tour. */
  tour,
  /** The page's own `#aimeat-tour` block, read: the tours an app declares. */
  readTourBlock,
  /** The language the tour's own words (Next, Step n of m) follow: lang(), setLang(lang), onChange(fn). */
  i18n: { lang: () => i18n.lang(), setLang: (lang) => i18n.setLang(lang), onChange: (fn) => i18n.onChange(fn) },
};

attach('tour', api);

export { api as tourLib };
