/**
 * @file src/config/types-connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description OUTBOUND connections (TARGET-057, aimeat-connect): the applications this node is
 *   registered as at each service a person can connect their own account at. Mixed into
 *   AimeatConfig, which had crossed the 800-line ceiling again; the fields moved here verbatim and
 *   nothing else changed.
 *
 *   NOTE THE DIRECTION, which is the whole reason this is separate from config/types-social-login.ts
 *   sitting beside it. Those blocks decide who may sign IN here. These decide which application this
 *   node presents when a person connects their own account THERE. Signing in with Google and reading
 *   someone's Gmail are different consent, granted separately and revocable separately, so they are
 *   different registrations and different credentials — never the same client id in two places.
 * @structure ConnectionsConfig — the master switch, then one credential pair per fixed-endpoint
 *   provider, then the callback and the test-only stand-in.
 * @usage export interface AimeatConfig extends ConnectionsConfig { … }
 * @version-history
 *   v1.4.0 — 2026-12-11 — connectPublishHistoryRetentionDays: how long a finished publish attempt is
 *     kept.
 *   v1.3.0 — 2026-12-05 — connectMicrosoftCalendar: which calendar services the node's Microsoft app
 *     offers; connectGoogleServices may name google-calendar-write.
 *   v1.2.0 — 2026-11-30 — connectGoogleServices: which services the node's own Google app offers.
 *   v1.1.0 — 2026-11-02 — connectMicrosoftFilesSites: which SharePoint sites the files pair reaches.
 *   v1.0.0 — 2026-08-26 — Extracted from config-types.ts (max-file-lines), with the Microsoft mail
 *     registration as the block that pushed it over.
 */

export interface ConnectionsConfig {
  /**
   * The capability master switch. Off means NOTHING is offered, whoever brought what — which is the
   * safe public value for a node whose operator has not thought about it yet.
   */
  connectionsEnabled: boolean;

  // Fixed-endpoint provider credentials. Identify the APPLICATION, one per node, the same for every
  // user. The USER's tokens never come near config: they live encrypted in Connection.credential.
  // An instance-scoped provider (Mastodon) has nothing here at all — its client credentials are
  // per instance and acquired at runtime (storage ProviderClient).

  /**
   * One Google application, shared by YouTube and by both halves of Gmail. They are one registration
   * at Google; what differs is the scopes each provider asks for, and the consent screen names them.
   * Deliberately NOT the sign-in client.
   */
  connectGoogleClientId: string;
  connectGoogleClientSecret: string;
  /**
   * Which services the node's OWN Google app offers: provider ids out of GOOGLE_CONNECT_SERVICES
   * (config/load-connections.ts). A Google app is verified at Google for the scopes its consent
   * screen declares, and asking for a scope it does not declare shows the person an "unverified
   * app" warning. So an operator whose app declares only the calendar lists only `google-calendar`
   * here. Unset or empty offers no Google service. A service left out stays available to a person who brings their own Google app, and a
   * connection already made with the node's app keeps renewing; only a new connection through the
   * node's app is refused.
   */
  connectGoogleServices: string[];

  /**
   * Microsoft (Entra) application, for reading and sending a person's own Outlook / Microsoft 365
   * mail. A SEPARATE registration from the Entra SIGN-IN app (`entra*`), for the same reason Google
   * has two.
   */
  connectMicrosoftClientId: string;
  connectMicrosoftClientSecret: string;
  /**
   * Which directory the node's own app is registered in: 'common' (work, school and personal
   * accounts), 'organizations' (work and school), or a tenant GUID. It goes into the authorize and
   * token URL PATHS, so getting it wrong fails at Microsoft with a message about the application
   * rather than about the tenant. A principal who brings their own single-tenant app supplies its
   * tenant alongside the client credentials; this is only the node's own.
   */
  connectMicrosoftTenant: string;
  /**
   * Which calendar services the node's OWN Microsoft app offers: `microsoft-calendar` (reading) and
   * `microsoft-calendar-write` (adding events), out of MICROSOFT_CALENDAR_SERVICES
   * (services/connections/internal/providers-calendar.ts). Unset or empty offers neither: the mail and files
   * pairs came on with the client credentials, and a calendar is a new permission the app asks people
   * for, so the operator names it. A service left out still works with a person's own Entra app.
   */
  connectMicrosoftCalendar: string[];
  /**
   * Which SharePoint sites the SharePoint and OneDrive connections may reach. 'all' asks Microsoft for
   * Files and Sites .Read.All / .ReadWrite.All: a person reaches what they reach in SharePoint
   * themselves. 'selected' asks for Sites.Selected: the consent grants nothing by itself, and a
   * SharePoint administrator grants the app access site by site.
   */
  connectMicrosoftFilesSites: 'all' | 'selected';

  /** LinkedIn app client id. Consumer tier, self-serve: no product review to wait on. */
  connectLinkedinClientId: string;
  connectLinkedinClientSecret: string;

  /** X app client id. Pay-per-use: every post is a charge, capped by a spend limit set at X. */
  connectXClientId: string;
  connectXClientSecret: string;

  /**
   * Meta app for publishing to a Facebook PAGE (Facebook Login for Business). Free; serves the pages
   * of people who hold a role on the app without App Review.
   */
  connectFacebookClientId: string;
  connectFacebookClientSecret: string;
  /** Facebook Login for Business configuration id; empty sends the scopes alone. */
  connectFacebookConfigId: string;

  /**
   * The INSTAGRAM app id and secret of the same or another Meta app (Instagram API with Instagram
   * Login). They are NOT the Meta app id: the dashboard shows a separate pair under Instagram, and
   * the Meta one answers "Invalid platform app" at Instagram's consent screen.
   */
  connectInstagramClientId: string;
  connectInstagramClientSecret: string;

  /** Reddit "web app" client, for posting to a subreddit and reading its comments. */
  connectRedditClientId: string;
  connectRedditClientSecret: string;

  /** Empty = derive from baseUrl. It must match every provider registration byte for byte. */
  connectRedirectUri: string;

  /**
   * Days a finished publish attempt (a post, a video, a calendar event an AI wrote) and its metric
   * samples are kept. A nightly job deletes older ones whose status is done, failed or rejected;
   * one still held or queued stays until it finishes. The row holds the event's title and time, so
   * it does not stay for ever.
   */
  connectPublishHistoryRetentionDays: number;

  /**
   * TEST ONLY, empty everywhere else. Base URL of a local stand-in provider, so the E2E can drive
   * the REAL authorization round — state, PKCE, exchange, identity, rotating refresh, revoke —
   * against a server it controls. Mocking the service layer instead would test the mock.
   */
  connectFakeBaseUrl: string;
}
