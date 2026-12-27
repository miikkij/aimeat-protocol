/**
 * @file src/services/config/internal/schema-connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The outbound connection client settings on the admin Config tab: the applications
 *   this node registers AS at Google, Microsoft, LinkedIn, X, Meta (Facebook, Instagram) and Reddit,
 *   and the callback address every one of them must name. A pure move out of config-schema.ts
 *   (max-file-lines): CONFIG_FIELDS spreads these rows where they stood, so the Config tab lists
 *   them in the same order.
 * @structure isGoogleServiceList · isMicrosoftCalendarList · CONNECT_CLIENT_CONFIG_FIELDS
 * @version-history
 *   v1.3.0 — 2026-12-05 — connectMicrosoftCalendar (connections.microsoft_calendar); the Google
 *     services list names google-calendar-write.
 *   v1.2.0 — 2026-11-30 — connectGoogleServices (connections.google_services).
 *   v1.1.0 — 2026-11-02 — connectMicrosoftFilesSites (connections.microsoft_files_sites).
 *   v1.0.0 — 2026-10-15 — Moved from config-schema.ts when Facebook, Instagram and Reddit took it
 *     past 800 lines; the three new providers' rows arrived in the same change.
 */
import type { ConnectionsConfig } from '../../../config/types-connections.js';
import { GOOGLE_CONNECT_SERVICES, MICROSOFT_CALENDAR_SERVICES, PUBLISH_HISTORY_RETENTION } from '../../../config/load-connections.js';
import type { ConfigFieldShape } from '../field-def.js';

/**
 * Every entry a Google service the node knows. An empty list is valid: the node's app then offers
 * nothing new, and connections made with it keep renewing.
 */
function isGoogleServiceList(v: unknown): boolean {
  const known: readonly string[] = GOOGLE_CONNECT_SERVICES;
  return Array.isArray(v) && v.every((s) => typeof s === 'string' && known.includes(s));
}

/** Every entry a Microsoft calendar service the node knows. An empty list is valid and offers neither. */
function isMicrosoftCalendarList(v: unknown): boolean {
  const known: readonly string[] = MICROSOFT_CALENDAR_SERVICES;
  return Array.isArray(v) && v.every((s) => typeof s === 'string' && known.includes(s));
}

export const CONNECT_CLIENT_CONFIG_FIELDS: ConfigFieldShape<keyof ConnectionsConfig>[] = [
  { key: 'connectGoogleClientId', dotPath: 'connections.google_client_id', envVar: 'AIMEAT_CONNECT_GOOGLE_CLIENT_ID', type: 'string', validate: () => true, immutable: false, description: 'Google app for YouTube, Gmail and Google Calendar (NOT the sign-in client)' },
  { key: 'connectGoogleClientSecret', dotPath: 'connections.google_client_secret', envVar: 'AIMEAT_CONNECT_GOOGLE_CLIENT_SECRET', type: 'string', validate: () => true, immutable: true, description: 'Google app secret (secret)', adminDisplay: 'configured' },
  // The providers are built once when the node starts (routes/connections.ts), so a save waits for
  // the next start.
  { key: 'connectGoogleServices', dotPath: 'connections.google_services', envVar: 'AIMEAT_CONNECT_GOOGLE_SERVICES', type: 'object', list: true, applies: 'restart', validate: isGoogleServiceList, refusal: `Name only these services: ${GOOGLE_CONNECT_SERVICES.join(', ')}.`, immutable: false, description: `What the node's own Google app offers: ${GOOGLE_CONNECT_SERVICES.join(', ')}. Empty offers none. List only what the app's consent screen at Google declares, or people see an unverified-app warning. A service left out still works with a person's own Google app, and an existing connection keeps working` },
  { key: 'connectMicrosoftClientId', dotPath: 'connections.microsoft_client_id', envVar: 'AIMEAT_CONNECT_MICROSOFT_CLIENT_ID', type: 'string', validate: () => true, immutable: false, description: 'Microsoft (Entra) app for reading and sending Outlook mail (NOT the sign-in app)' },
  { key: 'connectMicrosoftClientSecret', dotPath: 'connections.microsoft_client_secret', envVar: 'AIMEAT_CONNECT_MICROSOFT_CLIENT_SECRET', type: 'string', validate: () => true, immutable: true, description: 'Microsoft app secret (secret)', adminDisplay: 'configured' },
  // Goes into the authorize and token URL PATHS, so a wrong value fails at Microsoft rather than
  // here. Validated to the same shape the route accepts from a user.
  { key: 'connectMicrosoftTenant', dotPath: 'connections.microsoft_tenant', envVar: 'AIMEAT_CONNECT_MICROSOFT_TENANT', type: 'string', validate: v => typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v), immutable: false, description: 'Entra directory: common | organizations | consumers | a directory id' },
  { key: 'connectMicrosoftCalendar', dotPath: 'connections.microsoft_calendar', envVar: 'AIMEAT_CONNECT_MICROSOFT_CALENDAR', type: 'object', list: true, applies: 'restart', validate: isMicrosoftCalendarList, refusal: `Name only these services: ${MICROSOFT_CALENDAR_SERVICES.join(', ')}.`, immutable: false, description: `Which calendar services the node's own Microsoft app offers: ${MICROSOFT_CALENDAR_SERVICES.join(' (reading), ')} (adding events). Empty offers neither. Add the delegated Graph permission Calendars.ReadBasic for reading and Calendars.ReadWrite for writing to the app registration first. A service left out still works with a person's own Entra app, and an existing connection keeps working` },
  { key: 'connectMicrosoftFilesSites', dotPath: 'connections.microsoft_files_sites', envVar: 'AIMEAT_CONNECT_MICROSOFT_FILES_SITES', type: 'string', validate: v => v === 'all' || v === 'selected', immutable: false, description: 'SharePoint sites the files connections reach: all (what each person reaches) | selected (only sites an administrator granted)' },
  { key: 'connectLinkedinClientId', dotPath: 'connections.linkedin_client_id', envVar: 'AIMEAT_CONNECT_LINKEDIN_CLIENT_ID', type: 'string', validate: () => true, immutable: false, description: 'LinkedIn app client id' },
  { key: 'connectLinkedinClientSecret', dotPath: 'connections.linkedin_client_secret', envVar: 'AIMEAT_CONNECT_LINKEDIN_CLIENT_SECRET', type: 'string', validate: () => true, immutable: true, description: 'LinkedIn app secret (secret)', adminDisplay: 'configured' },
  { key: 'connectXClientId', dotPath: 'connections.x_client_id', envVar: 'AIMEAT_CONNECT_X_CLIENT_ID', type: 'string', validate: () => true, immutable: false, description: 'X app client id (pay-per-use: every post is a charge)' },
  { key: 'connectXClientSecret', dotPath: 'connections.x_client_secret', envVar: 'AIMEAT_CONNECT_X_CLIENT_SECRET', type: 'string', validate: () => true, immutable: true, description: 'X app secret (secret)', adminDisplay: 'configured' },
  { key: 'connectFacebookClientId', dotPath: 'connections.facebook_client_id', envVar: 'AIMEAT_CONNECT_FACEBOOK_CLIENT_ID', type: 'string', validate: () => true, immutable: false, description: 'Meta app id for publishing to a Facebook Page' },
  { key: 'connectFacebookClientSecret', dotPath: 'connections.facebook_client_secret', envVar: 'AIMEAT_CONNECT_FACEBOOK_CLIENT_SECRET', type: 'string', validate: () => true, immutable: true, description: 'Meta app secret (secret)', adminDisplay: 'configured' },
  { key: 'connectFacebookConfigId', dotPath: 'connections.facebook_config_id', envVar: 'AIMEAT_CONNECT_FACEBOOK_CONFIG_ID', type: 'string', validate: v => typeof v === 'string' && /^\d{0,32}$/.test(v), immutable: false, description: 'Facebook Login for Business configuration id (empty: scopes only)' },
  { key: 'connectInstagramClientId', dotPath: 'connections.instagram_client_id', envVar: 'AIMEAT_CONNECT_INSTAGRAM_CLIENT_ID', type: 'string', validate: () => true, immutable: false, description: 'Instagram app id (Instagram Login; not the Meta app id)' },
  { key: 'connectInstagramClientSecret', dotPath: 'connections.instagram_client_secret', envVar: 'AIMEAT_CONNECT_INSTAGRAM_CLIENT_SECRET', type: 'string', validate: () => true, immutable: true, description: 'Instagram app secret (secret)', adminDisplay: 'configured' },
  { key: 'connectRedditClientId', dotPath: 'connections.reddit_client_id', envVar: 'AIMEAT_CONNECT_REDDIT_CLIENT_ID', type: 'string', validate: () => true, immutable: false, description: 'Reddit web app client id' },
  { key: 'connectRedditClientSecret', dotPath: 'connections.reddit_client_secret', envVar: 'AIMEAT_CONNECT_REDDIT_CLIENT_SECRET', type: 'string', validate: () => true, immutable: true, description: 'Reddit app secret (secret)', adminDisplay: 'configured' },
  // Must match every provider registration byte for byte. A mismatch surfaces only at the
  // provider's own consent screen, as redirect_uri_mismatch, so it is worth being able to read.
  { key: 'connectRedirectUri', dotPath: 'connections.redirect_uri', envVar: 'AIMEAT_CONNECT_REDIRECT_URI', type: 'string', validate: () => true, immutable: false, description: 'OAuth callback URL; empty derives it from baseUrl' },
  // Read by the nightly publish-history-prune job at each run, so a save applies to the next run.
  { key: 'connectPublishHistoryRetentionDays', dotPath: 'connections.publish_history_retention_days', envVar: 'AIMEAT_CONNECT_PUBLISH_HISTORY_RETENTION_DAYS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= PUBLISH_HISTORY_RETENTION.min && v <= PUBLISH_HISTORY_RETENTION.max, immutable: false, description: `Days a finished publish (a post, a video, a calendar event an AI wrote) stays in the connection history before the nightly cleanup removes it (default ${PUBLISH_HISTORY_RETENTION.default})`, range: `${PUBLISH_HISTORY_RETENTION.min}-${PUBLISH_HISTORY_RETENTION.max}` },
];
