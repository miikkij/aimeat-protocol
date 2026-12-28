/**
 * @file src/services/app/internal/data-model-owed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new Atelier 2 app that keeps data declares its data model (the `aimeat-model` block) and uses
 *   it. Every publish without one is refused, the first one too (publish.ts, and owed-gate.ts item
 *   `data_model`), and nothing is stored.
 *
 *   ONLY AN ATELIER 2 APP IS ASKED (Jouni, 2026-12-28). A page of Atelier 1 is published without a model and is
 *   told nothing about one: its guide has no data model (services/app-record/atelier-version.ts).
 *
 *   NO WRITTEN REASON LETS AN APP THROUGH (Jouni, 2026-12-27). For its first hours the rule took a
 *   sentence in the build notes (`no_model`), and the first app built under it wrote the one reason
 *   the specification rules out: that an extension of its own keeps the records. What decides now is
 *   what the page and its extension do. An extension that stores nothing is no store, and that is read
 *   from its code. A sentence an older version carries is still shown to the owner.
 *
 *   WHY. The specification puts the data model first, and the bound components, the data map, the
 *   forms and the app tools come from it. On 2026-12-27 a build read that rule three times, lost it
 *   when its conversation was summarised, and published an app that reads, stores and draws every
 *   record with code of its own. Nothing in the publish answers named the missing model. The items
 *   the next publish refuses for (design spec, data map, skill) were all written.
 *
 *   A MODEL THAT IS ONLY READ IS NOT IN USE (since 2026-12-28). An app met the rule with a model whose
 *   every field was `readonly` and with no steps or actions, and wrote each form, button and save
 *   itself: 75 kB of page and 60 kB of extension. The model has to say what is written, or the ready
 *   parts have nothing to draw a form or a button from. An app published that way before is not refused.
 *
 *   AN APP FROM BEFORE THE RULE IS NEVER REFUSED FOR IT: it is updated as before and its answer has a
 *   note. Which app is which is on the manifest (`dataModelOwed`, set at the first publish and
 *   carried forward), and not a date, because each node takes the rule on the day it is updated. An
 *   app installed from a package is not marked, and a fork is what its source was (Jouni, 2026-12-27).
 * @structure DATA_WRITE_WORDS · mayKeepData(html) · modelGap(storage, html) · onlyRead(model) · DATA_MODEL_HOW · DATA_MODEL_WRITTEN_HOW · dataModelFindings(input)
 * @usage const gap = await modelGap(storage, html); if (gap) …
 * @version-history
 *   v3.0.1 — 2026-12-28 — An extension's code is read in time that grows with its length alone.
 *   v3.0.0 — 2026-12-28 — The rule holds for Atelier 2 alone.
 *   v2.1.0 — 2026-12-28 — A model that is only read, on a page that saves, is a gap (`idle`), and
 *     AIMEAT.atelier.modelApp() takes the model into use (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 *   v2.0.0 — 2026-12-27 — No reason is accepted, the first publish is refused too, a block the page never
 *     uses is no model, and an extension that stores nothing asks for none
 *     (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 *   v1.0.0 — 2026-12-27 — Initial (wish-uusi-atelier-sovellus-tarvitsee-tietomallin-tai-kirjoitetun-).
 */
import { isAtelier2 } from '../../app-record/atelier-version.js';
import type { AppArtifactFinding } from '../../app-record/artifact-finding.js';
import { parseAppModel, type AppModel } from '../../app-model/data-model.js';
import { buildNotesDeclared } from '../../design-book-record/build-notes.js';
import { parseAppScopes } from '../../subdomain/protected-resource.js';
import type { Storage } from '../../../storage/interface.js';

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

/** The page takes its model into use: `AIMEAT.data.model(…)` or `AIMEAT.atelier.modelApp(…)`, under any name the page gives the library. */
const USES_MODEL = /\.\s*model(?:App)?\s*\(/;

/** Whether nothing of the model can be written through it: no field a form asks, no step and no action with a button. */
export function onlyRead(model: AppModel): boolean {
  return !Object.values(model.kinds).some((kind) => (kind.actions ?? []).some((a) => a.label)
    || Object.values(kind.fields).some((f) => !f.readonly || !!f.moves?.length));
}

/** An extension's code that stores: a write on its memory, a workspace or files, or one of these under another name. */
const EXTENSION_STORES = /\b(?:memory|workspace|files)\s*\??\.\s*(?:set|write|writeDoc|publish|publishRecords|appendRows|createWorkspace)\b|=\s*ctx\s*\.\s*(?:memory|workspace|files)\b(?!\s*\??\.)/;

/** What an extension's code takes out of `ctx` in one line: `const { memory: m } = ctx`. */
const TAKEN_FROM_CTX = /\{([^{}]*)\}\s*=\s*ctx\b/g;
const A_STORE = /\b(?:memory|workspace|files)\b/;

/** Whether an extension's code stores. The two steps of the second question keep it fast on a script of any length. */
const codeStores = (code: string): boolean => EXTENSION_STORES.test(code) || [...code.matchAll(TAKEN_FROM_CTX)].some((m) => A_STORE.test(m[1]!));

/**
 * Whether an extension the page names stores anything. An extension the page names in a way this
 * cannot read counts as one that stores: the rule is never lost to a name built in code.
 */
async function extensionStores(storage: Storage, html: string): Promise<boolean> {
  const named = (await storage.listExtensions({ lean: true })).map((e) => e.name).filter((name) => {
    const short = name.slice(name.lastIndexOf('/') + 1);
    return ['\'', '"', '`'].some((q) => html.includes(q + short + q) || html.includes(`/${short}${q}`)) || html.includes(`/${short}/`);
  });
  if (!named.length) return true;
  const found = await Promise.all(named.map((name) => storage.getExtension(name)));
  return found.some((e) => !e || e.actions.some((a) => codeStores(a.scriptContent)));
}

/**
 * What a page that keeps data lacks. `unused`: it has the block and never reads it. `idle`: the page
 * saves, and its model says of no record what a person or an agent writes in it. `reason`: what an older version said.
 */
export interface ModelGap { reason: string | null; unused: boolean; idle?: true }

/** An Atelier 2 page that keeps data without a data model in use, or null when there is nothing to put right. */
export async function modelGap(storage: Storage, html: string): Promise<ModelGap | null> {
  if (!isAtelier2(html)) return null;
  const declared = parseAppModel(html);
  // A block that cannot be read is refused by the publish itself, with what is wrong in it.
  if (declared && 'error' in declared) return null;
  if (declared && USES_MODEL.test(html)) return onlyRead(declared.model) && mayKeepData(html) ? { reason: null, unused: false, idle: true } : null;
  if (!declared) {
    if (!mayKeepData(html)) return null;
    const onlyExtension = parseAppScopes(html).length > 0 && !parseAppScopes(html).some((s) => DATA_WRITE_WORDS.includes(s));
    if (onlyExtension && !(await extensionStores(storage, html))) return null;
  }
  return { reason: buildNotesDeclared(html)?.notes.noModel ?? null, unused: !!declared };
}

/** How the missing model is put right, in the refusal and in the warning. */
export const DATA_MODEL_HOW = 'declare the records the app keeps in the `aimeat-model` block '
  + '(`aimeat_handbook_get { tier: "build-app-atelier-2" }`, "The data model"; the template `shell-records` is a whole app with one) and '
  + 'let `AIMEAT.atelier.modelApp({ title })` make the pages, or take it into use with `AIMEAT.data.model()` and let `records`, `form` and `detail` draw them. Records the app\'s own extension saves are declared too: '
  + '`"store": "app"`, or `"store": "team"` when they are in a workspace, with '
  + '`AIMEAT.data.model({ stores: { task: { list: () => rows, save: (rec, isNew, about) => call(…), remove: (rec) => call(…) } } })`. '
  + 'One saved value is a kind with one record. A written reason (`no_model`) is not accepted. An app that only reads data declares only '
  + 'read permissions in `aimeat-scopes`, and is not asked for a model';

/** How a model that is only read is put right. */
export const DATA_MODEL_WRITTEN_HOW = 'the page saves data, and every field of its model is `readonly` with no `moves` and no action with a `label`, so no ready part '
  + 'can draw a form or a button and each one is written by hand. Say in the model what is written: take `readonly` off each field a person fills in, write each step of the '
  + 'work as a `moves` entry of its `choice` (`"set": { "maker": "me" }` for who takes it; two people cannot take the same step), and name an action of your own extension in '
  + '`tools` with a `label`, which makes its button and its form. Then `AIMEAT.atelier.modelApp({ title })` draws the whole app from the model '
  + '(`aimeat_handbook_get { tier: "build-app-atelier-2" }`), and your own code is for what is special in this app';

const PITFALL = 'data-model-missing';
const finding = (message: string): AppArtifactFinding => ({ pitfall: PITFALL, severity: 'warn', message, url: `/v1/appdev/pitfalls/${PITFALL}` });

/** What the publish answer says about a missing data model. `owed`: the app is held to the rule. */
export function dataModelFindings(input: { gap: ModelGap | null; owed: boolean }): AppArtifactFinding[] {
  if (!input.gap) return [];
  if (input.gap.idle) return [finding(`This app's data model is only read: ${DATA_MODEL_WRITTEN_HOW}.`)];
  const lacks = input.gap.unused ? 'has a data model block and never uses it' : 'declares no data model';
  if (!input.owed) {
    return [finding(`This app keeps data and ${lacks}. It was made before new apps were asked for one, so it is updated as before. `
      + `When you change what it stores, a model saves the hand-written reading, saving, lists and forms: ${DATA_MODEL_HOW}.`)];
  }
  // Reached only where the node warns: with `refuse` such a publish has already been refused.
  return [finding(`This app keeps data and ${lacks}, so its lists, forms, record views and data map are written by hand. `
    + `Put this right before you deliver it: ${DATA_MODEL_HOW}.`)];
}
