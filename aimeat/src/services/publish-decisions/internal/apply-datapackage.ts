/**
 * @file src/services/publish-decisions/internal/apply-datapackage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved publish request for a data package: the version the request names gets
 *   the audience 'public', its files, its `latest.json` pointer and its catalogue entry, as the
 *   owner, through setVersionAudience (services/datapackage/version-audience.ts), the function a
 *   publish of the same bytes as public calls (plan doc-mvcn6c7e4e5q, V4).
 *
 *   THE OWNER APPROVED WHAT THEY SAW. The request names the content hash the pointer had when it was
 *   asked. A package that has a newer version since, or another audience, is not made public. The
 *   version and the audience are the ones the service recorded (trustedAudienceOf), not the pointer's.
 * @structure applyDatapackagePublish(ctx, ownerGhii, request)
 * @usage PUBLISH_APPLIERS.datapackage (appliers.ts)
 * @version-history
 *   v1.2.1 — 2026-12-15 — The version the approval checked is asked again inside the record's
 *     compare-and-swap (`expectCurrent`): an owner's version published during the approval stays
 *     `latest`, and the approval answers that the package got a new version (change-prover, secaudit m13).
 *   v1.2.0 — 2026-12-15 — An approved request for a package made from personal data (`personal_data`)
 *     records the owner's confirmation (personalPublicConfirmed) on the service's record with the
 *     version it makes public, so the package's later public versions are not asked again (finding
 *     F-13af3a5d43, the developer's decision of 2026-12-15, portion 10 decision 1). A request whose
 *     version was stored only beside a public one (`previous`) points `latest` at that version when
 *     the package still stands on `previous` and is still public.
 *   v1.1.0 — 2026-11-01 — The version, the audience and the answered address come from the record the
 *     service wrote: an app that rewrote `latest.json` to say public made an approval answer success
 *     with the pointer's address and leave the version closed (secaudit2026oct31w2, after round 10).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4: data packages).
 */
import type { PublishApplyResult, PublishDecidedBy, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';
import { readPointer, setVersionAudience } from '../../datapackage/version-audience.js';
import { bare, descriptorKey, publicUrl } from '../../datapackage-record/contract.js';
import { trustedAudienceOf } from '../../datapackage-record/audience-record.js';

export async function applyDatapackagePublish(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest, decided?: PublishDecidedBy): Promise<PublishApplyResult> {
  const name = String(request.target.name ?? '');
  if (!name || String(request.target.owner ?? '') !== ownerGhii) return { ok: false, reason: 'the data package is not on this account' };
  const pointer = await readPointer(ctx, ownerGhii, name);
  if (!pointer?.contentHash) return { ok: false, reason: 'the data package was deleted' };
  // The version and the audience are the ones the service recorded (../datapackage/audience-record.ts);
  // the pointer is a storage file an app can rewrite, so its word decides nothing here.
  const trusted = await trustedAudienceOf(ctx.storage, ctx.config.nodeId, ownerGhii, name, pointer);
  const current = trusted.pointer?.contentHash;
  if (!current) return { ok: false, reason: 'the data package has no version this node published' };
  // A version stored only beside a public one (`previous`, ../datapackage/personal-guard.ts): the
  // package must still stand on that public version, and the approval moves it to the asked one.
  const previous = typeof request.target.previous === 'string' ? request.target.previous : '';
  const asked = String(request.target.version ?? '');
  if (bare(current) !== bare(previous || asked)) {
    return { ok: false, reason: 'the data package got a new version after the request was made' };
  }
  const now = trusted.visibility ?? 'public';
  if (!previous && now === 'public') return { ok: true, url: publicUrl(ctx.config.baseUrl, ownerGhii, descriptorKey(name, current)) };
  if (now !== (previous ? 'public' : request.change.from)) return { ok: false, reason: 'who may read the data package changed after the request was made' };
  // The owner in person: they approved it. A request for a package made from personal data
  // (`personal_data`, ../datapackage/publish-ask.ts) was the question whether it may go public: the
  // approval is the owner's confirmation, recorded on the service's record, so the package's later
  // public versions are not asked again (../datapackage/personal-guard.ts, F-13af3a5d43).
  const confirmed = request.target.personal_data === 'yes'
    ? { at: new Date().toISOString(), by: decided?.by ?? ownerGhii }
    : undefined;
  // `expectCurrent`: the version checked above is asked again inside the record's compare-and-swap, so a
  // version the owner publishes while the files are re-tiered stays the current one (change-prover m13).
  const out = await setVersionAudience(ctx, ownerGhii, name, previous ? asked : current, 'public', { catalogue: true, expectCurrent: current, ...(confirmed ? { personalPublicConfirmed: confirmed } : {}) });
  if (!out.ok) return { ok: false, reason: out.message };
  return { ok: true, url: out.descriptorUrl };
}
