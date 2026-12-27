/**
 * @file src/config/visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's switches for visibility and visitors: one switch per layer, so that
 *   which tier carries which layer can be decided later without touching the code that counts.
 *
 *   Its own file because config.ts is at the line ceiling, and these switches answer one question:
 *   what this node may measure about the people and the AIs that reach the places it serves.
 * @structure VisibilityConfig · visibilityDefaults()
 * @usage
 *   import { visibilityDefaults } from './visibility.js';
 *   const config = { ...visibilityDefaults(), ... };
 * @version-history
 *   2026-12-26 — appDefaultAccess takes `owner` (consumer accounts phase 4).
 *   v1.11.0 — 2026-11-24 — appOwedOnPublish (AIMEAT_APP_OWED_ON_PUBLISH): an update of an app that
 *     lacks what it owes is refused (services/app/internal/owed-gate.ts).
 *   v1.10.0 — 2026-11-07 — receiversMode (AIMEAT_RECEIVERS_MODE): who may make a receiver.
 *   v1.9.0 — 2026-10-25 — appInternetOpening and appInternetOpeningMaxDays: how one app is opened to
 *     the internet on a closed node (services/internet-opening/).
 *   v1.8.1 — 2026-10-18 — Comment: contentAccess 'signed-in' stores a new public write at the signed-in level (V1.6).
 *   v1.8.0 — 2026-10-18 — The content starting levels (config-content-defaults.ts, plan V5) ride along: VisibilityConfig extends ContentDefaultsConfig.
 *   v1.7.0 — 2026-10-18 — publishGate: who asks the owner before making something public (V4).
 *   v1.6.0 — 2026-10-17 — appDefaultListing, appDefaultAccess, appDefaultAccessCode: how a new app starts.
 *   v1.5.0 — 2026-10-17 — contentAccess: 'signed-in' serves the node's content to its own accounts only.
 *   2026-12-20 — appErrorsEnabled (AIMEAT_APP_ERRORS): the error reporter on every owner's apps.
 *   v1.4.0 — 2026-10-08 — behaviourEnabled (layer D).
 *   v1.3.0 — 2026-10-08 — agentExperienceEnabled (layer C).
 *   v1.2.0 — 2026-10-08 — merchantFeedEnabled (layer E).
 *   v1.1.0 — 2026-10-08 — analyticsTagsEnabled (layer B).
 *   v1.0.0 — 2026-10-08 — Initial: aiVisibilityEnabled (layer A).
 */

import { contentDefaults, type ContentDefaultsConfig } from './content-defaults.js';

/**
 * Declared here, not picked from AimeatConfig, so this file imports nothing but
 * config/content-defaults.ts, which imports nothing either (config/decide.ts gives the reason).
 */
export interface VisibilityConfig extends ContentDefaultsConfig {
  /**
   * Layer A: count page loads by channel, AI fetches by family and target, discovery-file fetches and
   * purchases by channel, for every owner on this node unless the owner switches it off. On by
   * default: the record holds counts only (models/visibility-schemas.ts).
   */
  aiVisibilityEnabled: boolean;
  /**
   * Layer B: an owner may add their own Microsoft Clarity or Google Analytics 4 to the pages and
   * apps of their place. On by default; the tags wait for consent when the cookie banner is on.
   */
  analyticsTagsEnabled: boolean;
  /**
   * Layer E: an owner may publish their products as a Merchant Center feed and push them into their
   * own Stripe for agent checkout (Copilot Checkout). On by default; each owner switches their own on.
   */
  merchantFeedEnabled: boolean;
  /**
   * Layer C: count, for the owner, outside agents' calls to their tools by outcome and agents'
   * checkouts by stage, and say where they stop. On by default: counts per AI family, no agent named.
   */
  agentExperienceEnabled: boolean;
  /**
   * Layer D: a script on every owner's apps counts clicks on a coarse grid, scroll depth, dead and
   * rage clicks and the screen size, and the owner's opt-in fixing agent writes a corrected draft.
   * On by default: aggregates only, no identifier, keystroke, page text or recording.
   */
  behaviourEnabled: boolean;
  /**
   * The error reporter on every owner's apps (services/app-record/error-report-script.ts): an uncaught page
   * error goes to POST /v1/signals/errors and into the app owner's error record. On by default; each
   * owner switches it off per app (marks.errorReports), and false here removes it for everybody.
   */
  appErrorsEnabled: boolean;
  /**
   * The answer test: an owner may have the node ask AI answer services about their company once a
   * month and compare the answers with the company's public facts, paid from the owner's own AI
   * balance. Off by default, because it makes outbound AI calls; read only while aiVisibilityEnabled.
   */
  answerTestEnabled: boolean;
  /**
   * Who this node shows its content to. 'open' (the default) serves public content to anyone.
   * 'signed-in' serves nothing to a caller who is not an account of this node: every route outside
   * the short list sign-in and machine connections need answers 401, the app, portfolio and company
   * origins ask for a sign-in (middleware/content-access-gate.ts, plan doc-mvcn6c7e4e5q V1), and a
   * new write asking for public is stored at the kind's signed-in level with a warning
   * (services/closed-node-level.ts, V1.6). Values stored before are untouched, so switching back
   * restores them.
   */
  contentAccess: ContentAccess;
  /**
   * How a NEW app starts, the first time it is published (plan doc-mvcn6c7e4e5q V2.4). A later
   * publish keeps whatever the owner chose. Listing: listed (default), community or unlisted.
   */
  appDefaultListing: 'listed' | 'community' | 'unlisted';
  /** Who may open a new app: anyone (default), signed-in (accounts of this node) or owner (nobody else). */
  appDefaultAccess: 'anyone' | 'signed-in' | 'owner';
  /** A new app gets an access code of its own (generated, returned to the publisher). Off by default. */
  appDefaultAccessCode: boolean;
  /**
   * What a publish of an app that already has a version does while the app lacks what it owes: its
   * design spec, its data map when it keeps data, its bound skill and agent face (not on a quick
   * prototype or a presentation), and the roadmap line of the update. refuse (default) or warn.
   */
  appOwedOnPublish: 'refuse' | 'warn';
  /**
   * Who may make something public without the owner answering a request first (plan
   * doc-mvcn6c7e4e5q, V4; services/publishing/publish-gate.ts). 'off' (the code default, so a running node does
   * not change under its apps): anyone who may write it. 'agents': an agent needs publish:public,
   * otherwise its attempt becomes a request the owner approves. 'agents-and-apps': an app grant
   * needs the word too. The owner in person is never asked.
   */
  publishGate: PublishGate;
  /**
   * How an app is opened to the internet on a node with signed-in content access
   * (services/internet-opening/): 'off' (nobody opens one), 'operator' (the default: the owner asks
   * and an operator approves, except owners the operator trusts to open on their own) or 'self' (the
   * owner opens it and the operators are told). Read only while `contentAccess` is 'signed-in'.
   */
  appInternetOpening: AppInternetOpening;
  /** The longest an opening lasts before it closes itself, in days (default 90). */
  appInternetOpeningMaxDays: number;
  /**
   * Who may make a receiver (services/receivers/internal/policy.ts): 'off' (nobody, and every receiver answers
   * 503), 'operator' (a new receiver waits for an operator) or 'self' (the owner decides). 'auto', the
   * default, follows the node's content access as it is now: a node with signed-in content access asks
   * the operator, any other node lets the owner decide.
   */
  receiversMode: 'auto' | 'off' | 'operator' | 'self';
}

/** How an app is opened to the internet on a closed node. */
export type AppInternetOpening = 'off' | 'operator' | 'self';
export const APP_INTERNET_OPENING_VALUES: readonly AppInternetOpening[] = ['off', 'operator', 'self'];

/** Who must ask the owner before making something public. */
export type PublishGate = 'off' | 'agents' | 'agents-and-apps';
export const PUBLISH_GATE_VALUES: readonly PublishGate[] = ['off', 'agents', 'agents-and-apps'];

/** Who a node shows its content to: anyone, or its own signed-in accounts only. */
export type ContentAccess = 'open' | 'signed-in';
export const CONTENT_ACCESS_VALUES: readonly ContentAccess[] = ['open', 'signed-in'];

/** True when this node serves content to its own signed-in accounts only. */
export function signedInOnly(config: { contentAccess?: ContentAccess }): boolean {
  return config.contentAccess === 'signed-in';
}

/** The longest opening in days: a whole number from 1 to 365, else 90. */
function internetOpeningMaxDays(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : 90;
}

export function visibilityDefaults(env: NodeJS.ProcessEnv = process.env): VisibilityConfig {
  return {
    aiVisibilityEnabled: env.AIMEAT_AI_VISIBILITY !== 'false',
    analyticsTagsEnabled: env.AIMEAT_ANALYTICS_TAGS !== 'false',
    merchantFeedEnabled: env.AIMEAT_MERCHANT_FEED !== 'false',
    agentExperienceEnabled: env.AIMEAT_AGENT_EXPERIENCE !== 'false',
    behaviourEnabled: env.AIMEAT_BEHAVIOUR !== 'false',
    appErrorsEnabled: env.AIMEAT_APP_ERRORS !== 'false',
    answerTestEnabled: env.AIMEAT_VISIBILITY_ANSWER_TEST === 'true',
    contentAccess: env.AIMEAT_CONTENT_ACCESS === 'signed-in' ? 'signed-in' : 'open',
    appDefaultListing: env.AIMEAT_APP_DEFAULT_LISTING === 'community' || env.AIMEAT_APP_DEFAULT_LISTING === 'unlisted'
      ? env.AIMEAT_APP_DEFAULT_LISTING : 'listed',
    appDefaultAccess: env.AIMEAT_APP_DEFAULT_ACCESS === 'signed-in' || env.AIMEAT_APP_DEFAULT_ACCESS === 'owner'
      ? env.AIMEAT_APP_DEFAULT_ACCESS : 'anyone',
    appDefaultAccessCode: env.AIMEAT_APP_DEFAULT_ACCESS_CODE === 'true',
    appOwedOnPublish: env.AIMEAT_APP_OWED_ON_PUBLISH === 'warn' ? 'warn' : 'refuse',
    publishGate: env.AIMEAT_PUBLISH_GATE === 'agents' || env.AIMEAT_PUBLISH_GATE === 'agents-and-apps'
      ? env.AIMEAT_PUBLISH_GATE : 'off',
    appInternetOpening: env.AIMEAT_APP_INTERNET_OPENING === 'off' || env.AIMEAT_APP_INTERNET_OPENING === 'self'
      ? env.AIMEAT_APP_INTERNET_OPENING : 'operator',
    appInternetOpeningMaxDays: internetOpeningMaxDays(env.AIMEAT_APP_INTERNET_OPENING_MAX_DAYS),
    receiversMode: env.AIMEAT_RECEIVERS_MODE === 'off' || env.AIMEAT_RECEIVERS_MODE === 'operator' || env.AIMEAT_RECEIVERS_MODE === 'self'
      ? env.AIMEAT_RECEIVERS_MODE : 'auto',
    ...contentDefaults(env),
  };
}
