/**
 * @file src/services/app-domains/internal/notify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who hears what about an app's own address. The rule (decided 2026-11-15): whoever's turn
 *   begins is told. The operators hear of an address added on their node, a request waiting for them,
 *   and a certificate the task could not get; the owner hears that their records were found, the
 *   decision, that the address is live, that its DNS stopped pointing here, that it was suspended,
 *   ended or removed. The texts are English fallbacks with a `notiftext.<type>` locale key, so the bell
 *   says them in the reader's language. Best-effort: notify() never throws.
 * @structure DOMAINS_PAGE · tellOperators · tellOwner
 * @usage await tellOwner(ctx, record, 'app_domain_live', {});
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.0.1 — 2026-12-22 — The Approve action names the request the notice describes (F-bea5fe2e01).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { notify, type NotifAction } from '../../notify.js';
import { notifyOperators } from '../../internet-opening/opening-notify.js';
import { emitChange } from '../../event-bus.js';
import { opsEvent } from '../../node-admin/ops-events.js';
import { raiseOperatorAlert } from '../../notifications/operator-alerts.js';
import type { DomainCtx } from '../../app-domains-record/store.js';
import { requestIdOf, type AppDomainRecord } from '../../app-domains-record/contract.js';

/** The operators' page of app addresses (public/views/admin/app-domains-tab.js). */
export const DOMAINS_PAGE = '/v1/admin?tab=app-domains';

const decisionPath = (r: AppDomainRecord) => `/v1/admin/app-domains/${encodeURIComponent(r.domain)}/decision`;

type OperatorNotice = 'app_domain_added' | 'app_domain_requested' | 'app_domain_certificate_failed';

export async function tellOperators(ctx: DomainCtx, type: OperatorNotice, r: AppDomainRecord, vars: Record<string, string | number> = {}): Promise<void> {
  const app = `${r.owner}/${r.filename}`;
  const all: Record<string, string | number> = {
    app, owner: r.owner, domain: r.display, reason: r.approval.reason ?? '', until: (r.approval.until ?? '').slice(0, 10), ...vars,
  };
  const decide: NotifAction[] = [
    { id: 'approve', label: 'Approve', kind: 'api', method: 'POST', endpoint: decisionPath(r), body: { decision: 'approve', request_id: requestIdOf(r) }, style: 'primary' },
    { id: 'decline', label: 'Decline', kind: 'navigate', link: DOMAINS_PAGE },
  ];
  const texts: Record<OperatorNotice, { title: string; body: string; actions?: NotifAction[] }> = {
    app_domain_added: {
      title: `${r.owner} gave ${app} the own domain ${r.display}`,
      body: 'It opens once its DNS records point here and the certificate is fetched. You can suspend it on the Own domains page.',
    },
    app_domain_requested: {
      title: `${r.owner} asks for the own domain ${r.display} for ${app}`,
      body: `Reason: ${all.reason}. ${all.until ? `Until ${all.until}.` : 'No end date.'} It opens only after an operator approves.`,
      actions: decide,
    },
    app_domain_certificate_failed: {
      title: `No certificate for ${r.display}`,
      body: `The server's certificate task could not get one: ${String(vars.error ?? '')}. It tries again later.`,
    },
  };
  const t = texts[type];
  const notice = { type, title: t.title, body: t.body, link: DOMAINS_PAGE, ...(t.actions ? { actions: t.actions } : {}), i18n: { key: type, vars: all } };
  // A failed certificate is an operator alert, on the channel the operators chose (the bell by default,
  // as before), and an operations event for a monitoring that takes the kind `ops`.
  if (type === 'app_domain_certificate_failed') {
    opsEvent('certificate_failed', 'failed', r.domain, { app, attempts: r.cert.attempts });
    await raiseOperatorAlert(ctx, 'certificate_failed', notice);
  } else {
    await notifyOperators(ctx, notice);
  }
  emitChange('app-domains');
}

type OwnerNotice = 'app_domain_dns_ok' | 'app_domain_approved' | 'app_domain_declined' | 'app_domain_live'
  | 'app_domain_failing' | 'app_domain_suspended' | 'app_domain_resumed' | 'app_domain_ended' | 'app_domain_removed';

export async function tellOwner(ctx: DomainCtx, r: AppDomainRecord, type: OwnerNotice, vars: Record<string, string | number> = {}): Promise<void> {
  const app = `${r.owner}/${r.filename}`;
  const all: Record<string, string | number> = { app, domain: r.display, ...vars };
  const v = (k: string) => String(all[k] ?? '');
  const texts: Record<OwnerNotice, { title: string; body: string }> = {
    app_domain_dns_ok: { title: `The records of ${v('domain')} were found`, body: 'Next the server fetches the certificate. Where an operator approves own domains, the operator approves it first.' },
    app_domain_approved: { title: `${v('domain')} was approved`, body: `${v('by')} approved it.` },
    app_domain_declined: { title: `${v('domain')} was declined`, body: `${v('by')}: ${v('note')}` },
    app_domain_live: { title: `${v('app')} opens at ${v('domain')}`, body: `https://${r.domain}/ is live.` },
    app_domain_failing: { title: `${v('domain')} no longer points to this server`, body: 'Fix its DNS records. The domain is suspended in 7 days and removed in 30 if they stay wrong. The App Catalog shows what the server saw.' },
    app_domain_suspended: { title: `${v('domain')} was suspended`, body: v('reason') },
    app_domain_resumed: { title: `${v('domain')} is served again`, body: `${v('by')} resumed it.` },
    app_domain_ended: { title: `${v('domain')} reached its end date`, body: 'Ask again with a new reason if the app still needs it.' },
    app_domain_removed: { title: `${v('domain')} was removed`, body: v('reason') },
  };
  const t = texts[type];
  await notify(ctx.storage, `${r.owner}@${ctx.config.nodeId}`, {
    type, wordsBy: null, title: t.title, body: t.body, link: `/v1/appcat?app=${encodeURIComponent(app)}`, i18n: { key: type, vars: all },
  });
}
