/**
 * @file src/services/secret-shares/internal/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notifications a secret share sends: to the people named on it ("a secret waits for
 *   you"), to the people asked to fill a request, and to the maker when a request is filled or a
 *   share is picked up. Each names the secret and the person, never the content, and links to the
 *   page where it is picked up or filled. The words are under notiftext.<type>.* in the locales.
 *
 *   ONE MAKER, A BOUNDED NUMBER OF NOTICES A DAY. Any account may name any other account on a share,
 *   so the notices to other people that one maker's shares and requests send are counted per maker:
 *   NOTICES_PER_DAY in 24 hours. Past it the share is still made and still listed for the people it
 *   names (GET /v1/secret-shares, "waits for me"); only the notice is not sent, and the maker's
 *   answer says how many were held back. The maker's own notices are not counted.
 * @structure NOTICES_PER_DAY · tellRecipients · tellDepositors · tellMaker
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.1.0 — 2026-12-14 — At most NOTICES_PER_DAY notices to other people per maker in 24 hours;
 *     tellRecipients and tellDepositors answer how many were held back (security review M10,
 *     F-ee8adb0c93).
 *   v1.0.0 — 2026-11-14 — Initial (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 */
import type { SecretShareRecord } from '../../../storage/types/secret-shares.js';
import type { ShareDeps } from '../rules.js';
import { notify } from '../../notify.js';
import { windowCounter } from '../../ephemeral-claims.js';
import { localAccountName } from '../../../utils/gaii.js';

const nameOf = (ghii: string): string => localAccountName(ghii);

/** Notices to other people one maker's shares and requests may send in 24 hours: four full shares. */
export const NOTICES_PER_DAY = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const sentByMaker = windowCounter('secret-share-notices');

/** Count one notice against the maker; false when the maker has used the day's notices. */
async function mayTell(maker: string): Promise<boolean> {
  return (await sentByMaker.bump(maker, { windowMs: DAY_MS })).count <= NOTICES_PER_DAY;
}

/** Tell the people a share names that it waits for them. Answers how many notices were held back. */
export async function tellRecipients(deps: ShareDeps, share: SecretShareRecord, ghiis: string[], url: string): Promise<number> {
  const from = nameOf(share.ownerGhii);
  let held = 0;
  for (const to of ghiis) {
    if (to === share.ownerGhii && share.kind === 'share') continue;
    if (to !== share.ownerGhii && !(await mayTell(share.ownerGhii))) { held++; continue; }
    await notify(deps.storage, to, {
      type: 'secret_share_waiting', wordsBy: share.ownerGhii,
      title: `${from} gave you permission to pick up ${share.name}`,
      body: `The secret ${share.name} waits for you in ${from}'s vault. Open the link to pick it up, or ask your AI to.`,
      link: url,
      ref: `secret-share:${share.id}`,
      i18n: { key: 'secret_share_waiting', vars: { from, name: share.name } },
    });
  }
  return held;
}

/** Ask the people a request names to fill it. Answers how many notices were held back. */
export async function tellDepositors(deps: ShareDeps, share: SecretShareRecord, ghiis: string[], url: string): Promise<number> {
  const from = nameOf(share.ownerGhii);
  let held = 0;
  for (const to of ghiis) {
    if (to !== share.ownerGhii && !(await mayTell(share.ownerGhii))) { held++; continue; }
    await notify(deps.storage, to, {
      type: 'secret_share_request', wordsBy: share.ownerGhii,
      title: `${from} asks you for ${share.name}`,
      body: `${from} asks you to deposit the secret ${share.name}. Open the link to deposit it. ${from} decided who may pick it up and for how long.`,
      link: url,
      ref: `secret-share:${share.id}`,
      i18n: { key: 'secret_share_request', vars: { from, name: share.name } },
    });
  }
  return held;
}

export async function tellMaker(deps: ShareDeps, share: SecretShareRecord, what: 'deposited' | 'picked_up', who: string, url: string): Promise<void> {
  const whoName = who === 'link' || who === 'code' ? (who === 'link' ? 'Someone with the deposit link' : 'Someone with the code') : who;
  const type = what === 'deposited' ? 'secret_share_deposited' : 'secret_share_picked_up';
  await notify(deps.storage, share.ownerGhii, {
    type,
    title: what === 'deposited' ? `${whoName} deposited ${share.name}` : `${whoName} picked up ${share.name}`,
    body: what === 'deposited'
      ? `The secret ${share.name} you asked for can be picked up now.`
      : `${whoName} picked up the secret ${share.name}. Its events show where it went.`,
    link: url,
    ref: `secret-share:${share.id}`,
    i18n: { key: type, vars: { who: whoName, name: share.name } },
  });
}
