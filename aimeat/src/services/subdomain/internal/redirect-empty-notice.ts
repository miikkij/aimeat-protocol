/**
 * @file src/services/subdomain/internal/redirect-empty-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operators are told, once, that a redirect of theirs leads to an app that was deleted
 *   (./app-redirects.ts says what happens to the redirect). The words are the notification's locale keys
 *   `notiftext.subdomain_redirect_empty.*`; the English here is the fallback. They name the redirect
 *   and where it leads, and not the app's owner, who may have erased the account.
 * @structure markRedirectsEmpty(deps, redirects, now?)
 * @usage await markRedirectsEmpty({ storage, config }, redirectsTo(sites, new Set(['calendar']), config));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (Jouni, 2026-12-22).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SubdomainSiteRecord } from '../../../storage/interface.js';
import { notifyOperators } from '../../internet-opening/opening-notify.js';

/** The operators' page of addresses (public/views/admin/subdomains-tab.js). */
const SUBDOMAINS_PAGE = '/v1/admin?tab=subdomains';

/**
 * The app these redirects lead to is gone: each that does not carry the mark takes it, and the
 * operators get one notice for it. The mark is what keeps the notice to one, whoever finds the
 * redirect first, the delete or the daily sweep.
 */
export async function markRedirectsEmpty(
  deps: { storage: Storage; config: AimeatConfig }, redirects: SubdomainSiteRecord[], now: string = new Date().toISOString(),
): Promise<void> {
  for (const s of redirects) {
    if (s.heldSince) continue;
    await deps.storage.updateSubdomainSite(s.subdomain, { heldSince: now, updatedAt: s.updatedAt });
    await notifyOperators(deps, {
      type: 'subdomain_redirect_empty',
      title: `The redirect "${s.subdomain}" leads to a deleted app`,
      body: `It sends people to ${s.target}, and nothing answers there now. The redirect stays as you set it. `
        + 'On the Subdomains page you can delete it or add the address again with another target. '
        + 'If the app is published again, the redirect works as before.',
      link: SUBDOMAINS_PAGE,
      i18n: { key: 'subdomain_redirect_empty', vars: { address: s.subdomain, target: s.target } },
    });
  }
}
