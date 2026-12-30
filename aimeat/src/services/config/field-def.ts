/**
 * @file src/services/config/field-def.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of one tunable config row: what src/services/config/schema.ts lists for
 *   every field. Moved out of config-schema.ts when that file reached the 800-line ceiling. It
 *   imports nothing: the key's type is a parameter, and config-schema.ts, which already reads the
 *   config types, names it (`ConfigFieldDef`), so this file adds no import cycle.
 * @structure ConfigFieldShape<K> · waitsForRestart(field, value, running)
 * @usage import type { ConfigFieldDef } from './schema.js';
 * @version-history
 *   2026-12-30 — `refusedAs`: the value the start runs on in place of a refused one (security review portion 97).
 *   2026-12-26 — `applies: 'restart-to-enable'` and waitsForRestart(): turning a feature off is in use at
 *     once, and turning it on waits for the next start (security review portion U8, F-1effbe60ec).
 *   2026-12-24 — `aiMayOnlyTighten` is removed: every setting follows the one permission of settings, for an
 *     agent that holds it and for a person (security review, item 50.5a; Jouni, 2026-12-24).
 *   2026-12-23 — `writeRefusalFor`: a reason only a write is refused with; a stored value still loads at
 *     the start (security review portion 49, F-2c8241e70d).
 *   2026-12-22 — `keepValid` and `defaultMeans`: the start keeps the valid part of a list that limits
 *     something, and says what its default means (security review portion 31, F-03a779accd).
 *   2026-11-26 — `jsonList`: a list of JSON objects, which the Config tab edits as JSON.
 *   2026-11-26 — `refusalFor`: the reason a structured setting's check refuses a value, naming the field.
 *   2026-11-21 — TightenOnly.loosens: a row judges a change itself (a list of per-entry orders).
 *   2026-11-04 — `aiMayOnlyTighten`: an AI credential may only make the setting stricter, judged by the
 *     order of its values on every write and reset path (services/config-strictness.ts; codebase
 *     analysis 2026-11-03, item B4).
 *   2026-10-25 — `applies: 'restart'`: a row stored in the database that takes effect at the next start.
 *   2026-10-16 — `refusal`: the reason a row's check gives for a value it refuses on principle (QA audit D6-01).
 *   v1.2.0 — 2026-10-11 — `list`: a setting whose running value is a list of strings.
 *   v1.1.0 — 2026-09-29 — `choices`: the fixed values of a string setting, for the Config tab's pick.
 *   v1.0.0 — 2026-09-24 — Moved from config-schema.ts; the key's type became a parameter.
 */

export interface ConfigFieldShape<K extends string> {
  /** AimeatConfig property name (e.g. 'welcomeBonus'), or a site link as 'siteLinks.<name>'. */
  key: K;
  /** Dot-path notation for admin API (e.g. 'morsel_policy.welcome_bonus') */
  dotPath: string;
  /** AIMEAT_* environment variable name */
  envVar: string;
  /** Value type for raw-string parsing */
  type: 'number' | 'boolean' | 'string' | 'float' | 'object';
  /** Validation function */
  validate: (v: unknown) => boolean;
  /**
   * What the operator is told when `validate` refuses a value for a reason other than its type or
   * range, in place of "Invalid value". A switch that a release does not allow on says why here.
   */
  refusal?: string;
  /**
   * The reason `validate` refuses this value, naming the field it is in, for a structured setting
   * (a list of entries) where one fixed sentence cannot say which entry is wrong. Read before
   * `refusal`; null or absent falls back to it.
   */
  refusalFor?: (v: unknown) => string | null;
  /**
   * For a list the start reads from the environment: the part of a refused value that is valid, as the
   * text to use in its place, or null when nothing in it is. The start then runs on that part instead
   * of the default (config/start-check.ts), and still names the value as one to correct. For a list that
   * limits something, where the default would take the whole limit away over one mistyped entry.
   */
  keepValid?: (raw: string) => string | null;
  /**
   * The value the start runs on in place of one it does not accept, with the reason, for a setting whose
   * default does more than an operator who wrote something else may have meant (what the node tells others).
   */
  refusedAs?: { value: string; why: string };
  /** What the default means in practice, said beside it when the start falls back to it. */
  defaultMeans?: string;
  /**
   * Why a value that passes `validate` is not WRITTEN on a running node (acceptsWrite), or null. The
   * start does not ask it: a stored value it would refuse goes on to the code that reads the setting,
   * which decides safely, where a value skipped at the start would leave the setting at its default.
   */
  writeRefusalFor?: (v: unknown) => string | null;
  /**
   * The value is a list of JSON objects (entries), not of words: the admin view marks the row
   * `json: true`, and the Config tab edits it as JSON rather than one item per line.
   */
  jsonList?: true;
  /** true = cannot be changed after startup */
  immutable: boolean;
  /**
   * When a saved value takes effect, for a row that is not immutable. Absent: at once, because the
   * code that uses the setting reads the config on every use. 'restart': the code reads it once when
   * the node starts, so a save is stored in the database and takes effect at the next start
   * (config/overrides.ts applies it before anything reads it). The Config tab and the admin API say
   * so, and until then the running value is the old one (ConfigProvenance.awaitsRestart).
   * 'restart-to-enable': a feature's switch. The routes, tools and services ask it on every use, so
   * false is written to the running config at once. True is stored and waits for the next start,
   * because what the feature needs is built when the node starts (server-bootstrap/flagged-mount.ts).
   */
  applies?: 'restart' | 'restart-to-enable';
  /** Human-readable description */
  description: string;
  /** Valid range hint for numbers (e.g. '0-10000') */
  range?: string;
  /**
   * The only values a string setting takes, when `validate` accepts a fixed set. Served with the
   * schema (GET /v1/admin/config), so the Config tab offers a pick instead of a free text field.
   * The stored value stays the raw string; `validate` still decides what is accepted.
   */
  choices?: readonly string[];
  /**
   * The setting is a list of strings (CORS origins, scopes, STUN servers). Its running value is
   * string[] and its `type` is 'object'. Wherever the value is raw text (an environment variable, a
   * config file, Consul, a stored row, a request that sends text) it is comma-separated, and
   * parseConfigValue / serializeFieldValue convert in both directions. Until 2026-10-11 such a row
   * was typed 'string', so a save wrote the text into a field the code reads as an array, and every
   * `.includes(x)` on it became a substring test.
   */
  list?: boolean;
  /**
   * Admin API display mode:
   * - undefined / 'visible': shown with actual value
   * - 'configured': shown as dotPath_configured boolean (for secrets)
   * - 'hidden': omitted entirely (internal bootstrap fields)
   */
  adminDisplay?: 'visible' | 'configured' | 'hidden';
}

/**
 * Does this new value wait for the next start, on a node that runs with `running`? A 'restart' row
 * always does. A feature's switch ('restart-to-enable') does only when it turns the feature on.
 */
export function waitsForRestart(field: Pick<ConfigFieldShape<string>, 'applies'>, value: unknown, running: unknown): boolean {
  return field.applies === 'restart' || (field.applies === 'restart-to-enable' && value === true && running !== true);
}
