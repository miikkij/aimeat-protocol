/**
 * @file src/services/app/new-app-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name rule for a NEW HTML app. The filename without `.html` becomes the app's
 *   own address, `<name>.<appHost>` (services/subdomain/names.ts ensureAppSubdomain), and it is also
 *   the prefix of the app's memory keys, so it cannot change after the first publish. A new app's
 *   name is therefore a valid subdomain label as it is: lowercase a-z, 0-9 and hyphens, 2 to 63
 *   characters, no hyphen at either end, and not a draft label. Before this rule the node turned any
 *   filename into a label by itself (autoLabelCandidates), so `Uusi Sovellus.html` was published and
 *   answered at `uusi-sovellus` without the builder learning that the two differ.
 *
 *   The rule refuses; it does not rewrite. The refusal carries `suggested`, a name that passes, so the
 *   caller can publish again in one step. That the words are English, clear and descriptive is the
 *   builder's guidance (NEW_APP_NAME_GUIDANCE); no code can judge it.
 *
 *   Only a new app is held to it. An app already published keeps its filename, its address and its
 *   data, whatever the name looks like, and a package install keeps the names its author shipped.
 * @structure
 *   - DISPLAY_NAME_GUIDANCE — how a name shown to people is chosen (app, filename, package)
 *   - NEW_APP_NAME_GUIDANCE — the rule in one sentence, for prompts, skills and refusals
 *   - suggestAppName(filename) — a name that passes, made from the one given
 *   - newAppNameRefusal(filename) — the 400 APP_NAME_INVALID refusal, or null
 * @usage
 *   const bad = isUpdate ? null : newAppNameRefusal(filename);
 *   if (bad) return bad;
 * @version-history
 *   v1.1.0 — 2026-12-20 — DISPLAY_NAME_GUIDANCE: the display name says what the app does in plain words,
 *     never a coined brand word, a picture, a trademark or all capitals; NEW_APP_NAME_GUIDANCE ends with it.
 *   v1.0.1 — 2026-12-17 — The linear trim is subdomain/site-origin.ts trimDashes; this file held a copy
 *     of it (security review portion 24, remark 1). No change in behaviour.
 *   v1.0.0 — 2026-12-03 — Created (wish-appin-nimi-selke-kuvaava-englanninkielinen-ja-aliverkkotunnu).
 */
import { SUBDOMAIN_RE, draftBaseLabel } from '../subdomain/names.js';
import { trimDashes } from '../subdomain/site-origin.js';
import { appDisplayName, isHtmlAppFile } from '../app-record/app-ref.js';
import type { PublishAppRefusal } from './internal/publish-types.js';

/**
 * How anything shown to people by name is named: an app's display name, its filename, a package. One
 * wording, used by the refusal, the tool descriptions, the skills and the handbook (2026-12-20: names
 * like a coined word in capitals or a brand word in front of "CRM" told a first-time user nothing).
 */
export const DISPLAY_NAME_GUIDANCE =
  'The display name says what the app does, in plain words a first-time user understands: "Competitor Watch", '
  + '"Customer Register", "Sales Pipeline", "AI Spreadsheet". Never a coined brand word, alone or in front of a '
  + 'descriptive word ("ZENTRIX", "Nova CRM", "Orbit Sales Pipeline"); never a picture that needs explaining '
  + '("Cockpit", "Cloudcity"); never another company\'s trademark; never all capitals; never a word in another '
  + 'language than the text around it. The test: someone who sees only the name can say what the app does. '
  + 'In another language it is the same plain description in that language ("Kilpailijaseuranta", '
  + '"Asiakasrekisteri"). The same holds for a package\'s name.';

/** The rule as a builder reads it. One wording, used by the refusal and by the guidance. */
export const NEW_APP_NAME_GUIDANCE =
  'A new app\'s filename without .html becomes its address (<name>.apps.<host>) and cannot change later, '
  + 'so choose it once: plain English words that say what the app does, never a coined brand word, lowercase, '
  + 'joined by hyphens (a-z, 0-9 and -, 2 to 63 characters, no hyphen at either end), for example '
  + '"team-calendar" or "competitor-watch", never "app1", "test" or "new-app". ' + DISPLAY_NAME_GUIDANCE;

/**
 * A name that passes the rule, made from the one given: accents dropped (ä → a), lowercase, every
 * run of other characters one hyphen, cut to 63. `.html` is not part of it.
 */
export function suggestAppName(filename: string): string {
  const base = appDisplayName(filename)
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const name = trimDashes(trimDashes(base).slice(0, 63));
  return name.length >= 2 ? name : trimDashes(`app-${name}`) || 'app-name';
}

/**
 * The refusal for a new HTML app whose name cannot be its address, or null when it can. A name with
 * no extension at all is an HTML app's (the node stores `notes` as `notes.html`); a file of another
 * kind gets no address and is not held to the rule.
 */
export function newAppNameRefusal(filename: string): PublishAppRefusal | null {
  if (!isHtmlAppFile(filename) && filename.includes('.')) return null;
  const name = appDisplayName(filename);
  if (SUBDOMAIN_RE.test(name) && draftBaseLabel(name) === null) return null;
  const suggested = suggestAppName(filename);
  return {
    refusal: {
      status: 400, code: 'APP_NAME_INVALID',
      message: `"${name}" cannot be this app's name. ${NEW_APP_NAME_GUIDANCE} `
        + `Publish it again as "${suggested}" if that says what the app does, or choose a better English name.`,
      // The curated pitfall that explains the rule (data/appdev-pitfalls.ts).
      details: { name, suggested, rule: NEW_APP_NAME_GUIDANCE, pitfall: 'app-name-is-its-address' },
    },
  };
}
