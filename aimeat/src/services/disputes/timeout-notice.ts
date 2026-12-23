/**
 * @file src/services/disputes/timeout-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an operator is told when a dispute timed out and waits for their ruling, because
 *   the provider's balance does not cover the refund. In the operator's stored language.
 * @structure DISPUTE_TIMEOUT_NOTICE
 * @usage await sendLocalizedNotice(storage, ghii, { type: 'dispute_timeout_waiting', link }, DISPUTE_TIMEOUT_NOTICE, { dispute, amount });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from services/core-jobs.ts, with the Finnish and the Spanish texts added.
 */
import type { NoticeText } from '../notifications/localized-notice.js';

export const DISPUTE_TIMEOUT_NOTICE: NoticeText = {
  en: {
    title: 'Dispute {dispute} needs your ruling',
    body: 'The dispute timed out after 30 days, but the provider\'s balance does not cover the refund of {amount} morsels. Rule it on the Work page, or ask your AI to rule it.',
  },
  fi: {
    title: 'Riita {dispute} odottaa ratkaisuasi',
    body: 'Riidan 30 päivän määräaika päättyi, mutta toimittajan saldo ei riitä {amount} murusen palautukseen. Ratkaise riita Työt-sivulla tai pyydä tekoälyäsi ratkaisemaan se.',
  },
  es: {
    title: 'La disputa {dispute} espera tu decisión',
    body: 'El plazo de 30 días de la disputa terminó, pero el saldo del proveedor no alcanza para devolver {amount} morsels. Decídela en la página Trabajo o pide a tu IA que la decida.',
  },
};
