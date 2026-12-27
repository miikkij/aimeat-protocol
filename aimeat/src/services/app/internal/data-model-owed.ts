/**
 * @file src/services/app/internal/data-model-owed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new app that keeps data declares its data model (the `aimeat-model` block) or says
 *   in its build notes why it has none (`no_model`). The first publish warns, the next one is refused
 *   (owed-gate.ts, item `data_model`), and the reason is shown on the app's structure page.
 *
 *   WHY. The specification puts the data model first, and the bound components, the data map, the
 *   forms and the app tools come from it. On 2026-12-27 a build read that rule three times, lost it
 *   when its conversation was summarised, and published an app that reads, stores and draws every
 *   record with code of its own. Nothing in the publish answers named the missing model. The items
 *   the next publish refuses for (design spec, data map, skill) were all written.
 *
 *   AN APP FROM BEFORE THE RULE IS NEVER REFUSED FOR IT: it is updated as before and its answer has a
 *   note. Which app is which is on the manifest (`dataModelOwed`, set at the first publish and
 *   carried forward), and not a date, because each node takes the rule on the day it is updated. An
 *   app installed from a package is not marked, and a fork is what its source was (Jouni, 2026-12-27).
 * @structure DATA_WRITE_WORDS · mayKeepData(html) · modelAbsence(html) · DATA_MODEL_HOW · dataModelFindings(input)
 * @usage const gap = modelAbsence(html); if (gap && !gap.reason) …
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (wish-uusi-atelier-sovellus-tarvitsee-tietomallin-tai-kirjoitetun-).
 */
import type { AppArtifactFinding } from '../../app-record/artifact-finding.js';
import { parseAppModel } from '../../app-model/data-model.js';
import { buildNotesDeclared } from '../../design-book-record/build-notes.js';
import { parseAppScopes } from '../../subdomain/protected-resource.js';

/** The permission words that mean the app writes data somewhere. */
export const DATA_WRITE_WORDS = ['memory:write', 'organism:write', 'organism:rows', 'storage:write', 'files:write'];

/** An extension may store what it is given, and only its own code says whether it does. */
const EXTENSION_WORD = 'ext:invoke';

/** The libraries and addresses a page that declares no permissions stores data through. */
const STORES_IN_CODE = /AIMEAT\.(?:data|storage|organism|files|ext)\b|\/v1\/(?:memory|storage|organisms|ext)\//;

/**
 * Whether the page may keep data: by the permissions it declares, or by its code when it declares
 * none (it then gets the default ones, so the words alone would call every such page a store).
 */
export function mayKeepData(html: string): boolean {
  const scopes = parseAppScopes(html);
  return scopes.length
    ? scopes.some((s) => s === EXTENSION_WORD || DATA_WRITE_WORDS.includes(s))
    : STORES_IN_CODE.test(html);
}

/**
 * A page that keeps data and declares no data model: the reason its builder wrote, or null when
 * there is none. Null for a page with a model, and for one that keeps no data and says nothing.
 */
export function modelAbsence(html: string): { reason: string | null } | null {
  if (parseAppModel(html)) return null;
  const reason = buildNotesDeclared(html)?.notes.noModel ?? null;
  return reason || mayKeepData(html) ? { reason } : null;
}

/** How the missing model is put right, in the refusal and in the warning. */
export const DATA_MODEL_HOW = 'declare the records the app keeps in the `aimeat-model` block '
  + '(`aimeat_handbook_get { tier: "build-app-atelier/patterns" }`, "The data model comes before the code"; records an extension of the '
  + 'app stores are declared too, with `"store": "app"`), and let `records`, `form` and `detail` draw them. When the model '
  + 'cannot describe this app, write the true reason in the page\'s build notes, '
  + '`<script type="application/json" id="aimeat-build-notes">{ "no_model": "<one sentence in the owner\'s language: what the model cannot say here>" }</script>`: '
  + 'the owner reads it on the app\'s structure page';

const PITFALL = 'data-model-missing';
const finding = (message: string): AppArtifactFinding => ({ pitfall: PITFALL, severity: 'warn', message, url: `/v1/appdev/pitfalls/${PITFALL}` });

/** What the publish answer says about a missing data model. `owed`: the app is held to the rule. */
export function dataModelFindings(input: { html: string; owed: boolean; refuses: boolean }): AppArtifactFinding[] {
  const gap = modelAbsence(input.html);
  if (!gap || gap.reason) return [];
  if (!input.owed) {
    return [finding('This app keeps data and declares no data model. It was made before new apps were asked for one, so it is updated as before. '
      + `When you change what it stores, a model saves the hand-written reading, saving, lists and forms: ${DATA_MODEL_HOW}.`)];
  }
  return [finding('This app keeps data and declares no data model, so its lists, forms, record views and data map are written by hand. '
    + `${input.refuses ? 'THE NEXT PUBLISH IS REFUSED until this is put right' : 'Put this right before you deliver it'}: ${DATA_MODEL_HOW}.`)];
}
