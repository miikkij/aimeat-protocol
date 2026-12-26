/**
 * @file src/services/app/transfer/internal/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notifications of an app's move to another owner, in English, Finnish and Spanish:
 *   the offer and its change, the answer, operator custody, and what the people who used the app or
 *   had a contract for its tools are told. Each is written in its recipient's stored language
 *   (notifications/localized-notice.ts).
 * @structure TransferNoticeKind · TRANSFER_NOTICES · sendTransferNotice()
 * @usage await sendTransferNotice(storage, offer.from.ownerGhii, 'accepted', { to: 'bob', app: 'notes.html' });
 * @version-history
 *   v1.1.0 — 2026-12-26 — `since`: a notice about an offer goes only to the account that was there when
 *     the offer was made (security review portion 60).
 *   v1.0.0 — 2026-12-23 — Moved from service.ts, steps.ts and erasure-apps.ts, with the Finnish and the
 *     Spanish texts added.
 */
import type { Storage } from '../../../../storage/interface.js';
import { sendLocalizedNotice, type NoticeText } from '../../../notifications/localized-notice.js';

export type TransferNoticeKind =
  | 'offered' | 'offer_changed' | 'declined' | 'accepted' | 'operator_custody' | 'offered_after_erasure' | 'new_owner' | 'contract_ended';

const TYPE: Record<TransferNoticeKind, string> = {
  offered: 'app_transfer_offer', offer_changed: 'app_transfer_offer', offered_after_erasure: 'app_transfer_offer',
  declined: 'app_transfer_declined', accepted: 'app_transferred', new_owner: 'app_transferred', contract_ended: 'app_transferred',
  operator_custody: 'app_custody',
};

export const TRANSFER_NOTICES: Record<TransferNoticeKind, NoticeText> = {
  offered: {
    en: { title: '{from} offers you the app {app}', body: 'Read what moves with it and accept or decline before {date}. Nothing moves until you accept.' },
    fi: { title: '{from} tarjoaa sinulle sovellusta {app}', body: 'Lue, mitä sovelluksen mukana siirtyy, ja hyväksy tai hylkää tarjous. Tarjous päättyy {date}. Mitään ei siirry, ennen kuin hyväksyt tarjouksen.' },
    es: { title: '{from} te ofrece la aplicación {app}', body: 'Lee qué se transfiere con ella y acepta o rechaza la oferta antes del {date}. Nada se transfiere hasta que aceptes.' },
  },
  offer_changed: {
    en: { title: '{from} changed the offer of the app {app}', body: 'Read the offer again before you accept: what was offered before no longer holds. It is open until {date}. Nothing moves until you accept.' },
    fi: { title: '{from} muutti tarjousta sovelluksesta {app}', body: 'Lue tarjous uudelleen, ennen kuin hyväksyt sen. Aiempi tarjous ei ole enää voimassa. Tarjous päättyy {date}. Mitään ei siirry, ennen kuin hyväksyt tarjouksen.' },
    es: { title: '{from} cambió la oferta de la aplicación {app}', body: 'Lee la oferta de nuevo antes de aceptarla: la anterior ya no es válida. Está abierta hasta el {date}. Nada se transfiere hasta que aceptes.' },
  },
  offered_after_erasure: {
    en: { title: 'The app {app} is offered to you', body: 'Its owner deleted their account and chose to give the app to you. An operator holds it until you accept or decline.' },
    fi: { title: 'Sinulle tarjotaan sovellusta {app}', body: 'Sovelluksen omistaja poisti tilinsä ja halusi antaa sovelluksen sinulle. Palvelun ylläpitäjä pitää sovellusta hallussaan, kunnes hyväksyt tai hylkäät tarjouksen.' },
    es: { title: 'Te ofrecen la aplicación {app}', body: 'Su propietario eliminó su cuenta y eligió darte la aplicación. Un operador del servicio la conserva hasta que aceptes o rechaces la oferta.' },
  },
  declined: {
    en: { title: '{to} declined the app {app}', body: 'The app stays yours, as it was.' },
    fi: { title: '{to} hylkäsi tarjouksesi sovelluksesta {app}', body: 'Sovellus on edelleen sinun, eikä mikään muuttunut.' },
    es: { title: '{to} rechazó la aplicación {app}', body: 'La aplicación sigue siendo tuya, como antes.' },
  },
  accepted: {
    en: { title: '{to} accepted the app {app}', body: 'The app, its versions and its own space are theirs now.' },
    fi: { title: '{to} otti vastaan sovelluksen {app}', body: 'Sovellus, sen versiot ja sen oma tila kuuluvat nyt uudelle omistajalle.' },
    es: { title: '{to} aceptó la aplicación {app}', body: 'La aplicación, sus versiones y su propio espacio ahora son de su nuevo propietario.' },
  },
  operator_custody: {
    en: { title: 'The app {app} is in operator custody', body: '{from} deleted their account and the app has users, so it is held by {holder} until an operator gives it to someone. Its paid calls, sales and AI use stop until then.' },
    fi: { title: 'Sovellus {app} on operaattorin hallussa', body: '{from} poisti tilinsä, ja sovelluksella on käyttäjiä. Siksi {holder} pitää sovellusta hallussaan, kunnes operaattori antaa sen jollekin. Sovelluksen maksulliset kutsut, myynti ja tekoälyn käyttö ovat siihen asti pysäytettyinä.' },
    es: { title: 'La aplicación {app} está en custodia del operador', body: '{from} eliminó su cuenta y la aplicación tiene usuarios, así que {holder} la conserva hasta que un operador se la dé a alguien. Hasta entonces se detienen sus llamadas de pago, sus ventas y su uso de IA.' },
  },
  new_owner: {
    en: { title: '{app} has a new owner: {to}', body: '{from} gave the app {app} to {to}. The access you gave it has ended, and the app asks you again the next time you open it.' },
    fi: { title: 'Sovelluksella {app} on uusi omistaja: {to}', body: '{from} antoi sovelluksen uudelle omistajalle: {to}. Sovellukselle antamasi oikeudet päättyivät. Sovellus pyytää niitä uudelleen, kun avaat sen seuraavan kerran.' },
    es: { title: '{app} tiene un nuevo propietario: {to}', body: '{from} le dio la aplicación {app} a {to}. El acceso que le habías dado terminó, y la aplicación te lo pedirá de nuevo la próxima vez que la abras.' },
  },
  contract_ended: {
    en: { title: 'Your contract with {app} has ended', body: '{from} gave the app {app} to {to}, so the contract you had with {from} for its tools has ended. Nothing more is charged under it. A new contract is made with {to} when they offer the tools again.' },
    fi: { title: 'Sopimuksesi sovelluksesta {app} päättyi', body: '{from} antoi sovelluksen uudelle omistajalle: {to}. Siksi sopimuksesi sovelluksen työkaluista päättyi, eikä siitä veloiteta enää mitään. Voit tehdä uuden sopimuksen, kun uusi omistaja tarjoaa työkaluja uudelleen.' },
    es: { title: 'Tu contrato con {app} terminó', body: '{from} le dio la aplicación {app} a {to}, así que terminó el contrato que tenías con {from} por sus herramientas. Ya no se te cobra nada por él. Podrás hacer un contrato nuevo con {to} cuando vuelva a ofrecer las herramientas.' },
  },
};

/**
 * Tell one person what a move of an app means for them. `date` is an ISO time. `since` is when the offer the
 * notice is about was made: a later holder of the recipient's name is not told. Never throws.
 */
export async function sendTransferNotice(storage: Storage, recipient: string, kind: TransferNoticeKind, vars: Record<string, string>, since?: string): Promise<void> {
  await sendLocalizedNotice(storage, recipient, { type: TYPE[kind], dates: ['date'], ...(since ? { accountSince: since } : {}) }, TRANSFER_NOTICES[kind], vars);
}
