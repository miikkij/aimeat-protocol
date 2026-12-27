/**
 * @file sdk-globals.d.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ambient declarations for the browser globals the served SDK libraries touch that
 *   are not on TypeScript's stock lib.dom `Window` — the webkit-prefixed / non-standard APIs
 *   (webkitAudioContext, SpeechRecognition, webkitSpeechRecognition) plus the serve-time config
 *   prelude (window.__AIMEAT_SDK_CFG__) and the window.AIMEAT namespace. Declaring them here keeps
 *   checkJs honest at those exact call sites instead of erasing type-safety with per-site `any`
 *   casts, and is shared by every lib (e.g. audio also needs webkitAudioContext).
 * @usage Picked up by tsconfig.sdk.json (its include globs the sdk-libs .d.ts files). No runtime effect.
 * @version-history
 *   v1.8.0 — 2026-12-21 — __AIMEAT_AUTH_CFG__.appSignInRefused: the node refuses sign-in from an app's own address.
 *   v1.7.0 — 2026-12-14 — __AIMEAT_SDK_CFG__.signedInOnly: the node shows its content to its own accounts only.
 *   v1.6.1 — 2026-12-11 — The Atelier parts lazy-load Motion 15 and anime 5 (comment only).
 *   v1.6.0 — 2026-11-14 — __AIMEAT_HEADER_CFG__: what the served header needs from the node for its bar.
 *   v1.6.0 — 2026-11-28 — __AIMEAT_AUTH_CFG__.operatorContact: the address the password reset step names.
 *   v1.5.0 — 2026-11-11 — __AIMEAT_AUTH_CFG__.signInTexts: the operator's sign-in dialog texts per language.
 *   v1.4.0 — 2026-11-02 — __AIMEAT_AUTH_CFG__.passwordSignIn and twoStepRequired: the sign-in policy.
 *   v1.3.0 — 2026-10-31 — __AIMEAT_SDK_CFG__.defaultLocale: the node's own language (site.default_locale).
 *   v1.2.0 — 2026-10-31 — __AIMEAT_AUTH_CFG__.linkFirst (v28 #7).
 *   v1.1.0 — 2026-09-02 — Motion, anime and Lenis globals, the three vendored animation packs
 *     the Atelier parts lazy-load (wish-atelier-motion-libraries-and-parts).
 *   v1.0.0 — 2026-07-19 — Initial: webkit audio/speech globals + SDK config prelude + AIMEAT namespace.
 */

interface Window {
  // The AIMEAT namespace is assembled dynamically across ~21 libs (each attaches its own surface);
  // there is no single static shape, so `any` is the honest type for cross-lib member access.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  AIMEAT?: Record<string, any>;
  /** aimeat-agentface also exposes its surface under the convention's spec name. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  AIMEATAgentFace?: Record<string, any>;
  /** Serve-time config prelude prepended to each bundle (see _core/config.js + libs/sdk-serve.ts). */
  __AIMEAT_SDK_CFG__?: { nodeId: string; baseUrl: string; heartbeatMs?: number; defaultLocale?: string; signedInOnly?: boolean };
  /** aimeat-header's extra serve-time prelude (routes/libs/sdk-serve.ts headerPrelude): the node's
   *  Learn address, whether it is a customer's node, and whether it is signed-in only. */
  __AIMEAT_HEADER_CFG__?: { learn?: string; customerNode?: boolean; signedInOnly?: boolean };
  /** aimeat-auth's extra serve-time prelude (server-computed, see routes/libs.ts): the OIDC providers
   *  enabled on the node, and whether the node's registration gate demands an email. */
  __AIMEAT_AUTH_CFG__?: {
    providers: Array<{ id: string; label: string; i18nKey: string }>;
    emailRequired?: boolean;
    /** Whether the node sends mail, so an emailed sign-in link can arrive. */
    emailLogin?: boolean;
    /** Whether the sign-in dialog opens on the emailed link: a node bought from the store (v28 #7). */
    linkFirst?: boolean;
    /** The node's password sign-in policy: 'on', 'operators' or 'off' (services/sign-in/sign-in-policy.ts). */
    passwordSignIn?: string;
    /** Whose sign-in must be two-step: 'off', 'operators' or 'everyone'. */
    twoStepRequired?: string;
    /** The operator's sign-in dialog headline and line per language (auth.sign_in_title_*, auth.sign_in_line_*). */
    signInTexts?: { title?: Record<string, string>; line?: Record<string, string> };
    /** The band beside the sign-in dialog that names this server (auth.sign_in_band*), or null. */
    signInBand?: { text: string; background?: string; color?: string; image?: string } | null;
    /** The node's public contact address (the first site.contacts email), or '' when it publishes none. */
    operatorContact?: string;
    /** Whether the node runs the usage watch (usage_watch.mode shadow or live). */
    usageWatch?: boolean;
    /** The node refuses sign-in from an app's own address (auth.app_origin_sign_in_refuse; auth/app-sign-in.js). */
    appSignInRefused?: boolean;
  };
  /** aimeat-header's idempotency guard (mounts the canonical nav at most once). */
  __AIMEAT_HEADER_MOUNTED__?: boolean;
  /** aimeat-auth version marker exposed globally. */
  version?: string;
  /** aimeat-auth password-reset flow: the username carried from step 1 to step 2. */
  __aimeatResetUser?: string;
  // Rich-renderer CDN globals loaded on demand by aimeat-markdown (markdown-it + plugins, DOMPurify,
  // highlight.js, mermaid) — untyped external libraries, hence `any`.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  /** three-world@1 vendored bundle, lazy-loaded by atelier/scene3d.js — untyped external lib. */
  THREE?: any;
  /** The vendored animation packs, when a part has lazy-loaded them: /lib/motion@15, anime@5, lenis@1. */
  Motion?: any;
  anime?: any;
  Lenis?: any;
  /** leaflet@1 vendored pack, lazy-loaded by atelier/map.js — untyped external lib. */
  L?: any;
  markdownit?: any;
  markdownitTaskLists?: any;
  markdownitFootnote?: any;
  DOMPurify?: any;
  hljs?: any;
  mermaid?: any;
  /* eslint-enable @typescript-eslint/no-explicit-any */
  /** Safari's prefixed AudioContext. */
  webkitAudioContext?: typeof AudioContext;
  // SpeechRecognition / webkitSpeechRecognition have no lib.dom type; the instance API is accessed
  // dynamically (lang/continuous/onresult/…), so the constructed value is intentionally `any`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  SpeechRecognition?: new () => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  webkitSpeechRecognition?: new () => any;
}
