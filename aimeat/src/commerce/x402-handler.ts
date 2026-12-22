/**
 * @file src/commerce/x402-handler.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The x402 stablecoin PaymentHandler (TARGET-042): settles a MONEY checkout session
 *   with the stablecoin that matches its currency — USD with USDC, EUR with EURC — via the x402
 *   `exact` scheme, NON-CUSTODIAL. It registers in the same registry as com.stripe.spt and
 *   implements the same collect/payout/refund contract, so the commerce core
 *   orchestrates it unchanged. The stablecoin is a payment METHOD for a fiat price (model 2): the
 *   session currency stays USD or EUR and never becomes USDC/EURC.
 *
 *   The advertised currency list is DERIVED from the configured network's assets, so this node only
 *   ever offers a currency it can actually settle — see x402-facilitator.ts for the registry and
 *   the verification behind each asset.
 *
 *   collect: the buyer's decoded X-PAYMENT proof arrives as the adapter `instrument`. With no proof
 *   yet, collect throws 402 PAYMENT_REQUIRED so the adapter answers with the exact-scheme accepts[].
 *   With a proof, collect asks the facilitator to verify it and then settle it onchain (buyer → the
 *   seller's own USDC address, loaded from the seller's commerce.psp) and returns the settlement tx
 *   hash as the tracking code. AIMEAT never holds funds — replay is rejected by the facilitator's
 *   single-use EIP-3009 nonce (and, on the same session, by the completed-session gate). payout is a
 *   no-op: the facilitator already moved money directly to the seller. refund answers `not_possible`:
 *   an onchain transfer cannot be reversed by the node. When a fulfilment fails after settlement,
 *   the session service tells the buyer the payment was NOT returned, stores an undelivered-payment
 *   record under the seller's account with the settlement reference, and tells the operator
 *   (commerce/undelivered-payment.ts).
 * @structure X402_HANDLER_ID · x402PaymentHandler
 * @usage registerPaymentHandler(x402PaymentHandler(config, facilitator));
 * @version-history
 *   2026-12-22 -- A settlement answered as failed with a transaction hash is a possible payment, stored
 *     with the hash, not a refusal that asks for a second one (security review portion 34, F-c409b47272).
 *   2026-10-25 -- A /settle call that throws (timeout, network, non-2xx) is a possible payment, not a
 *     refusal: collect throws PossiblePaymentError (X402_SETTLE_UNKNOWN) with the proof's nonce and
 *     payer, which the checkout keeps for the seller and the operator (possible-payment.ts;
 *     secaudit2026oct22, lead 4432).
 *   2026-10-16 — refund answers `not_possible` instead of returning nothing, and the header says what
 *     the session service really does after a failed fulfilment (QA audit F5-01, S8-05).
 *   Comment only — 2026-10-11 — The removed io.aimeat.morsels handler is no longer named: a morsel is
 *     pacing, never a payment (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.2.0 — 2026-09-01 — collect() takes an optional resource + description, so a caller that
 *     quoted its own address (the A2A foreign door) settles against the string the buyer actually
 *     signed instead of a checkout-session URL it never had (Agent v2, V6a).
 *   v1.1.0 — 2026-07-25 — EUR settles in EURC alongside USD/USDC: currencies derived from the
 *     network registry, asset selected by session currency, asset named in the tracking code (TARGET-042)
 *   v1.0.0 — 2026-07-18 — Initial non-custodial USDC handler (TARGET-042)
 */
import type { AimeatConfig } from '../config.js';
import type { PaymentHandler, PaymentContext } from './types.js';
import { PaymentError } from './payment-handlers.js';
import { PossiblePaymentError } from './possible-payment.js';
import {
  getX402Network, getX402Asset, x402SettlementCurrencies, buildExactRequirements, extractPayTo,
  type X402Facilitator, type X402PaymentPayload,
} from './x402-facilitator.js';

/** Reverse-DNS id advertised in the /.well-known/ucp payment_handlers list. */
export const X402_HANDLER_ID = 'com.coinbase.x402';

/**
 * The x402 USDC handler. `facilitator` is injected (the real safeFetch client in prod, the off-chain
 * double in E2E), so the network + facilitator are both parameters — a different chain or facilitator
 * needs no change here or in the commerce core.
 */
export function x402PaymentHandler(config: AimeatConfig, facilitator: X402Facilitator): PaymentHandler {
  const configured = getX402Network(config.x402Network);
  return {
    id: X402_HANDLER_ID,
    title: 'Stablecoin settlement via x402',
    // ADVERTISE ONLY WHAT CAN SETTLE: the currency list is DERIVED from the assets the configured
    // network actually has (USD → USDC, EUR → EURC), never hardcoded. A currency with no asset — or
    // an unknown network, which yields [] — is never offered, so no buyer can trust a rail that
    // would fail. Model 2 throughout: the session currency stays fiat, the token is the instrument.
    currencies: x402SettlementCurrencies(configured),

    async collect(_ctx: PaymentContext, { amount, currency, reference, instrument, seller, resource, description }) {
      const network = getX402Network(config.x402Network);
      if (!network) {
        throw new PaymentError('X402_NETWORK_UNKNOWN', 500, `x402 network not in the registry: ${config.x402Network}`);
      }
      // The session's currency picks its settlement token. No asset for the pair → refuse rather
      // than settle in the wrong token (the same gate that kept the currency off the advertised list).
      const asset = getX402Asset(network, currency);
      if (!asset) {
        throw new PaymentError('X402_CURRENCY_UNSUPPORTED', 422,
          `x402 cannot settle ${currency} on ${network.id}: no settlement asset is configured for that pair`);
      }
      // Non-custodial: funds settle to the SELLER's own address (their commerce.psp), never the node's.
      // One EVM address receives every asset, so USDC and EURC share the same payout setting.
      const payTo = extractPayTo(seller?.psp);
      if (!payTo) {
        throw new PaymentError('SELLER_NO_X402_ADDRESS', 422, 'The seller has no x402 stablecoin payout address configured (commerce.psp)');
      }
      // THE BUYER SIGNED A RESOURCE STRING, so this must be the same one. A checkout session is the
      // usual thing being bought and stays the default; a caller that quoted its own address (the
      // A2A door, which sells to parties holding no session here) passes it in.
      const requirements = buildExactRequirements({
        network, asset, payTo, amountMicros: amount,
        resource: resource ?? `${config.baseUrl}/v1/commerce/checkout-sessions/${reference}`,
        description: description ?? `AIMEAT checkout ${reference}`,
      });

      // No proof yet → 402 so the adapter answers with the exact-scheme accepts[] the buyer signs.
      const payload = instrument as X402PaymentPayload | undefined;
      if (!payload?.payload?.authorization?.nonce) {
        throw new PaymentError('PAYMENT_REQUIRED', 402, 'x402 payment required: sign the exact-scheme requirements and retry with the X-PAYMENT header');
      }

      const verified = await facilitator.verify(payload, requirements);
      if (!verified.isValid) {
        throw new PaymentError('X402_VERIFY_FAILED', 402, `x402 payment did not verify: ${verified.invalidReason ?? 'unknown reason'}`);
      }
      // A settle that throws (a timeout, a network failure, a non-2xx answer) has an UNKNOWN outcome:
      // the transfer may have been sent. It is not a refusal, so it is not reported as one; the
      // checkout keeps the possible payment for the seller and the operator (possible-payment.ts).
      const unknown = (reason: string, transaction?: string): PossiblePaymentError => {
        const auth = payload.payload.authorization;
        return new PossiblePaymentError(reference, {
          nonce: auth.nonce, payer: auth.from ?? '', payTo, amountMicros: amount,
          asset: asset.symbol, network: network.id, reason, ...(transaction ? { transaction } : {}),
        });
      };
      let settled: Awaited<ReturnType<typeof facilitator.settle>>;
      try {
        settled = await facilitator.settle(payload, requirements);
      } catch (err) {
        throw unknown(err instanceof Error ? err.message : String(err));
      }
      // "Failed" with a transaction hash is a transfer that was sent and that the service did not see
      // confirmed: it can still be confirmed on the chain (security review portion 34, F-c409b47272).
      if (!settled.success && settled.transaction) {
        throw unknown(`failed after the transfer was sent: ${settled.errorReason ?? 'unknown reason'}`, settled.transaction);
      }
      if (!settled.success) {
        // A reused nonce (replay) or an onchain error both land here — the buyer must sign a fresh proof.
        throw new PaymentError('X402_SETTLE_FAILED', 402, `x402 settlement failed (replay or onchain error): ${settled.errorReason ?? 'unknown reason'}`);
      }
      // The tracking code names the token that actually moved (USDC / EURC), so a receipt says which
      // asset settled a fiat price rather than leaving it to be inferred from the session currency.
      return { trackingCode: `x402_${asset.symbol}_${settled.network ?? network.id}_${settled.transaction ?? 'settled'}` };
    },

    // Non-custodial: the facilitator settled buyer → seller directly, so there is nothing to pay out.
    async payout() { /* funds already moved to the seller's address at collect time */ },

    // An onchain stablecoin transfer is final and the node never held the funds, so it cannot be
    // reversed from here. The answer says so; the session service then stores the undelivered
    // payment for the seller, tells the operator and words the buyer's message from this outcome
    // (commerce/undelivered-payment.ts).
    async refund() {
      return { outcome: 'not_possible', detail: 'An onchain stablecoin transfer cannot be reversed by the node; only the seller can send it back.' };
    },
  };
}
