/**
 * @file src/services/publish-requests/internal/opens.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What else becomes public with the target of a publish request. A cortex library opens the
 *   boards it made, posts included, so its request names each of them and the number of its posts, to who
 *   asks and to who approves (Jouni, 2026-12-28; services/cortex/visibility.ts fileCortexAsk).
 * @structure PublishOpens · opensWords(opens) · otherOpens(a, b) · OPENS_NOTIF_KEY
 * @usage body: `These boards open with it: ${opensWords(request.opens)}`
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87, C-1).
 */

/** One board that becomes public with the target, and how many posts it had when it was asked. */
export interface PublishOpens { kind: 'board'; id: string; name: string; posts: number }

/** The notification text of a request that opens boards (locales: notiftext.publish_request_with_boards.*). */
export const OPENS_NOTIF_KEY = 'publish_request_with_boards';

/** The boards and the number of posts in each, for a sentence: "Talk (3), News (0)". */
export const opensWords = (opens: readonly PublishOpens[]): string => opens.map(o => `${o.name} (${o.posts})`).join(', ');

/** Do the two lists name other boards? Another number of posts in the same boards is the same list. */
export function otherOpens(a: readonly PublishOpens[] | undefined, b: readonly PublishOpens[] | undefined): boolean {
  const ids = (list: readonly PublishOpens[] | undefined) => (list ?? []).map(o => o.id).sort().join('\n');
  return ids(a) !== ids(b);
}
