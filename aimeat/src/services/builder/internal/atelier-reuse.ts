/**
 * @file src/services/builder/internal/atelier-reuse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a part of an app is made reusable, and as what: the build specification's
 *   platform section `reuse`, the line the proposal owes about it, and the offer made when the
 *   owner says the app turned out well.
 *
 *   WHY. An owner asked how parts of an app become reusable without a mess: when an app should be
 *   a genre others fork, when its code should be a cortex library others load, and how a library
 *   with a look keeps the look of the app that loads it. Builders had no rule, so code was shared
 *   too early (a library one app used), with a look of its own (hex colours a genre could not
 *   change), and loaded unpinned, so one change broke every app. The plan of 2026-12-04 is the
 *   rule; this file is its text for the builder.
 *
 *   THE RULE, short: share nothing by default. A genre is a copy of a page and never updates the
 *   forks. A cortex library is behaviour, made when a second app needs it now (or the owner names
 *   one), with a small interface and stable code, never for a look alone and never for one app. A
 *   component (no script) is as before. Apps load a library by its pinned version; a breaking
 *   change is a new major version and the old one stays.
 * @structure REUSE_SECTION · ATELIER_REUSE_PROPOSAL_LINE · ATELIER_REUSE_KEEP_OFFER
 * @usage import { REUSE_SECTION } from './atelier-reuse.js';  // atelier-platform.ts section `reuse`
 * @version-history
 *   2026-12-25 — The search before a library names the one over every kind of part.
 *   v1.0.0 — 2026-12-20 — Initial (wish-uudelleenk-ytt-oikein-milloin-sovelluksesta-tehd-n-cortex-ki).
 */

/** The platform section `reuse`: read before any part of an app is made reusable. */
export const REUSE_SECTION = '## Reuse: when a part of an app becomes a genre, a library or a component\n\n'
  + 'SHARE NOTHING BY DEFAULT. An app is built whole, in its own file, and nothing in it is made reusable while it is being built. '
  + 'A part is made reusable later, for a reason you can name, and as one of three things. Choose by what is shared, never by what is easiest to type.\n\n'
  + '- **A genre (the whole page, copied).** The app becomes a starting point others fork from the Design Book. A fork is a COPY: it never receives a later change of the genre, so a genre is for a look and a frame people adapt, not for code that must stay the same. Keep the app as it is and let it be forked; the owner says so when they keep it.\n'
  + '- **A cortex library (behaviour, loaded).** Code other apps LOAD from the node and that changes for all of them at once. Make one only when (1) a second app needs it now, or the owner names one; (2) its interface fits in a few lines (a handful of calls with plain arguments); and (3) the code has settled. Never for one app, never for a look alone. Browser and server parity (the same rule checked in the page and in an extension) is the one exception to the second-app rule. '
  + 'When three owners\' apps load the same library, it is a candidate for a library of the platform: say so to the owner.\n'
  + '- **A component (markup, no script).** A piece of page with no behaviour of its own, kept in the Design Book as now.\n\n'
  + 'AN ENGINE STAYS INLINE until a second app needs it. A game\'s physics or a simulation\'s model stays in the code of the app; it becomes a library on the day another app would copy it, not before.\n\n'
  + 'THE LOOK CONTRACT OF A LIBRARY THAT DRAWS. A cortex library with a user interface wears the look of the app that loads it, never one of its own:\n'
  + '- colours only from the kit\'s `--ak-*` tokens (the genre\'s look reaches them through the bridge, and light and dark follow), and its own sizes as `--<prefix>-*` tokens that default to `--ak-*` values; no hex values, and no `--p-`, `--ag-` or `--color-` systems of its own;\n'
  + '- its parts marked `data-<prefix>-part="<name>"`, its shapes picked with `variant`, its behaviour set with options, so an app changes it without copying it;\n'
  + '- a canvas or WebGL drawing reads the tokens when it mounts and again when the theme changes, and takes a `palette` option;\n'
  + '- `describe()` answers its parts, variants, tokens and options in the shape of the kit\'s `AIMEAT.atelier.describe(name)`.\n'
  + 'Copying the library into the app is the last resort, and the build notes say why.\n\n'
  + 'VERSIONS. An app loads a library by its PINNED address, relative to the node: `/v1/cortex/<name>@<x.y.z>/libs/<file>.js` (with the owner when two accounts hold the name: `/v1/cortex/<owner>/<name>@<x.y.z>/libs/<file>.js`). '
  + 'A change that keeps every call working is a new minor or patch version. A change that breaks a call is a NEW MAJOR version, and the old version stays on the node, so an app pinned to it keeps working; move each app to the new major on purpose. '
  + 'The node refuses to delete a library that published apps still load (409 `CORTEX_IN_USE`, naming them).\n\n'
  + 'BEFORE YOU WRITE A LIBRARY, LOOK FOR ONE: `aimeat_appdev_overview { needs: "<what it does>", sections: ["parts"] }` searches the kit, the Design Book, Cultivar and the libraries at once; and the node\'s libraries and the community\'s (`GET /v1/library-packs?need=<what it does>` and `GET /v1/library-packs?scope=community`). A library someone already keeps is better than a second one.\n\n'
  + 'HOW TO SAY IT TO THE OWNER, in their words and with the consequence, never in these terms:\n'
  + '- a genre: "Others can start their own app from this one. Their copies are theirs: a later change of yours does not reach them."\n'
  + '- a library: "Your other apps, or other people\'s, can use this part. When you improve it, every app that uses it gets the improvement, and a change that would break them comes as a new version they move to when they choose."\n'
  + '- nothing: "It stays inside this app. Nothing else depends on it, so you can change it freely."\n';

/** The line the proposal owes (atelier-people.ts ATELIER_PROPOSAL_SECTION). */
export const ATELIER_REUSE_PROPOSAL_LINE = '- **Will you give this app to others?** Ask it once, in the person\'s words: will they hand the app on (as a package, to another node, for sale), or would they want one of its parts in their other apps? '
  + 'The answer changes nothing in this build (nothing is made reusable while it is built), but it decides what you offer when they keep the app (platform section `reuse`).\n';

/** The offer made when the owner says the app turned out well (atelier-people.ts, after the keep line). */
export const ATELIER_REUSE_KEEP_OFFER = 'WHEN THEY KEEP IT, OFFER WHAT IT CAN BECOME, in their words and with the consequence (platform section `reuse`): '
  + 'that others may start their own app from it (a genre, whose copies never update), or that a part other apps need now becomes a library they load (whose improvements reach every app that uses it). '
  + 'Offer the library only when a second app needs the part now or they name one; otherwise say it stays inside this app.\n\n';
