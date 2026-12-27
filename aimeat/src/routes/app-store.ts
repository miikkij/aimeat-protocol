/**
 * @file app-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App Store routes — taking an app, license verification, purchase history.
 *   An app with a pacing amount (`tollMorsels`) is taken once with one pacing charge, and the take
 *   is an immutable receipt with a cryptographic proof. A morsel is pacing, never a price.
 *
 * @structure
 *   - POST /v1/app-store/purchase — Take an app: one pacing charge, then the licence receipt
 *   - GET  /v1/app-store/purchases — List buyer's purchase history
 *   - GET  /v1/app-store/purchases/:txId — Get full purchase detail with content
 *   - GET  /v1/app-store/sales — List seller's sales history
 *   - GET  /v1/app-store/license-check — Verify app license
 *
 * Domain separation:
 *   - Wallet (wallet.ts): balance tracking, morsel transfers
 *   - App Store (this file): purchase records, license verification, content snapshots, proofs
 *   - Apps (apps.ts): app storage, versioning, manifest, search
 *
 * @version-history
 *   2026-12-26 — GET /purchases/:txId answers a receipt between two other accounts as one that does not
 *     exist (consumer accounts phase 3).
 *   2026-12-26 — POST /purchase and GET /license-check do not say that a closed app exists: a refusal names
 *     the app as sent, and an unlisted app behind a code is a missing one to a stranger without the code.
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-26 — A single licence taken again for the version the buyer holds answers that receipt with 200
 *     and takes nothing; a buyer's purchases run one at a time (security review portion U3).
 *   2026-12-26 — The pacing's tracking code no longer carries the seller's name, which stayed in the buyer's
 *     ledger after the seller's account was erased; the row names the seller as counterparty
 *     (security review portion 60).
 *   2026-12-25 — The code for the 3.x receipt mirrors (`price_morsels`, `transaction_fee_morsels`) is gone.
 *   2026-12-25 — A purchase charges its pacing and stores its receipt only while the buyer's and the
 *     seller's accounts are the ones it started with, 410 ACCOUNT_GONE (commerce/payment-accounts.ts;
 *     security review portion 60).
 *   2026-12-25 — The purchase and sales lists read receipts page by page, without the copy of the app each
 *     keeps (services/app-record/purchase-receipts.ts; security review portion 60, F-0346e883b7).
 *   2026-12-24 — A wrong code sent through invoke counts to the caller's account (security review portion 53, F-b5e77c3180).
 *   2026-12-16 — The purchase's access code is counted against the request's address
 *     (services/app-access/access-code.ts; security review portion 22, F-b23b94a075).
 *   v1.5.2 — 2026-12-08 — A licence is read under the app's former names too (services/app-rights/former-names.ts).
 *   v1.5.1 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-20 — /purchase and /license-check take the app named without `.html` (services/app-record/app-ref.ts).
 *   2026-10-27 — POST /purchase asks the app's own gates first (services/app-purchase-gate.ts): a hidden
 *     app answers 404, an app open to chosen people refuses a buyer outside them, and without the right
 *     access code (X-Access-Code, ?code= or `code` in the body) the receipt holds no copy of the app
 *     (secaudit2026oct26, app-store:purchase-returns-content-past-app-gates).
 *   2026-10-15 — GET /license-check answers for the version the app serves now (feature-list audit #110).
 *   v1.5.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): commerce:buy (an app: contract:spend) on POST /v1/app-store/purchase; wallet:read on GET /v1/app-store/purchases/:txId. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.4.0 — 2026-10-11 — Ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa: an
 *     app's morsel price is its pacing amount. POST /purchase is ONE chargePacing (burn share, the
 *     existing operator share as feePercent, the rest to the app owner; pacing_* ledger rows) in place
 *     of the debit / credit / settleMarketplaceFee legs and the app_purchase / app_sale rows. A short
 *     balance answers 402 INSUFFICIENT_MORSELS with the x402 challenge (was INSUFFICIENT_BALANCE).
 *     Responses carry `toll_morsels`, `pacing` and `operator_share_morsels`; `price_morsels` /
 *     `transaction_fee_morsels` stay as deprecated mirrors until 4.0.0. The receipt is written in a
 *     guard that reverses the charge if it fails.
 *   v1.3.1 — 2026-09-26 — The receipt keeps the manifest as anybody but the seller sees it
 *     (services/app-public-manifest.ts): the seller's own notes are not copied to the buyer
 *     (secaudit 2026-09, A6-10).
 *   v1.3.0 — 2026-09-04 — The purchase door asks appSpendRefusal before it debits. It was the fifth
 *     place that charges and the only one that asked nothing, so an app grant approved for
 *     memory:read alone could buy from the store with the human's morsels — debitBalance resolves
 *     any principal to the owner GHII — and the per-app spend ceiling was never consulted. The four
 *     checkout doors gained the same check as audit H-3 on 2026-08-10, through
 *     commerce/session-service.ts; this one is not on that path.
 *   v1.2.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 1): purchases and licences key on the
 *     buyer's OWNER GHII (ownerGhiiOf(resolveIdentity(...))), the same identity the wallet debits,
 *     instead of the raw `sub`. The raw form split one person's licences across two coordinates (bare
 *     name for an owner session, agent GAII for an agent), so an owner's purchase was invisible to
 *     their own agent and an app could be paid for twice. license-check now looks the seller up by
 *     the app owner's GHII (what the receipt stored) instead of iterating agent GAIIs that no receipt
 *     was keyed on.
 *   v1.1.1 — 2026-07-14 — Fee rounding through the money.ts chokepoint (percentFee)
 *   v1.1.0 — 2026-07-13 — Fee leg routed via settleMarketplaceFee (operator|burn), TARGET-033 phase 2
 *   v1.0.0 — 2026-03-13 — Renamed from marketplace.ts to app-store.ts; routes /v1/marketplace/* → /v1/app-store/*
 */
import { Router, type Request, type Response } from 'express';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage, AppManifest, AppPurchaseRecord } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { limitCallerOf } from '../middleware/rate-limit.js';
import { ownerCoordinate, localAccountName } from '../utils/gaii.js';
import { resolveAppFilename } from '../services/app-record/app-ref.js';
import { emitChange } from '../services/event-bus.js';
import { sign } from '../auth/keypair.js';
import { actsForOperatorAccount } from '../services/operator/override.js';
import { appSpendRefusal } from '../services/metered/access.js';
import { chargePacing, pacingReceipt, resolvePacingToll } from '../services/metered/settlement.js';
import { insufficientMorselsMessage } from '../commerce/pacing-pack.js';
import { paymentAccounts } from '../commerce/payment-accounts.js';
import { paymentChallenge } from '../commerce/x402.js';
import { publicAppManifest } from '../services/app/public-manifest.js';
import { appToll } from '../services/app-record/pacing.js';
import { requireRestScope } from '../auth/rest-scope-gate.js';
import { appPurchaseGate } from '../services/app-access/purchase-gate.js';
import { accountAppReader } from '../services/app-access/read-gate.js';
import { keptFromStranger } from '../services/app-rights/stranger-gate.js';
import { appNameShown } from '../services/app/name-shown.js';
import { purchaseReceiptsOf } from '../services/app-record/purchase-receipts.js';
import { hasLicenseUnderAnyName, singleReceiptUnderAnyName } from '../services/app-rights/former-names.js';
import { takeLock } from '../services/ephemeral-claims.js';

/** How long one purchase may hold the buyer's turn, and how long the next one waits for it. */
const PURCHASE_TURN = { standMs: 30_000, waitMs: 15_000 };

/** What a purchase's answer points at next. */
const nextFor = (txId: string) => [
    { description: 'View purchase details', method: 'GET', url: `/v1/app-store/purchases/${txId}` },
    { description: 'List all purchases', method: 'GET', url: '/v1/app-store/purchases' },
];

export function appStoreRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();

    // The coordinate a purchase and a licence key on: the buyer's OWNER GHII, the same identity the
    // wallet debits. It lives in utils/gaii.ts now, with the full reason — this was written out here
    // on 2026-08-23 and the door that serves the paid app was still comparing `req.auth.sub` a
    // fortnight later. The seller side keys on `app.ownerGaii`, which is that same `owner@node` form.
    const coordinateOf = (req: { auth?: { sub: string; owner: string; roles: string[] } }): string =>
        ownerCoordinate(req.auth!, config.nodeId);

    // The purchase itself. The route below calls it one at a time for a buyer.
    const purchaseApp = async (req: Request, res: Response): Promise<void> => {
        if (!config.marketplaceEnabled) {
            res.status(403).json(error(config.nodeId, 'APP_STORE_DISABLED', 'App store payments are not enabled on this node'));
            return;
        }

        const buyerGaii = coordinateOf(req);
        const buyerOwner = req.auth!.owner;
        const accounts = await paymentAccounts(storage, [buyerGaii]);
        const { app_filename: namedApp, app_owner } = req.body ?? {};

        if (!namedApp || typeof namedApp !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'app_filename is required'));
            return;
        }
        if (!app_owner || typeof app_owner !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'app_owner is required'));
            return;
        }
        // `shop` names `shop.html` (services/app-record/app-ref.ts); the licence is kept under the file name.
        const app_filename = await resolveAppFilename(storage, { ownerName: localAccountName(app_owner) }, namedApp);

        // Look up the app
        const app = await storage.getAppByOwnerName(app_owner, app_filename);
        // The name as sent: the resolved one says by its `.html` that the app exists.
        const missing = () => res.status(404).json(error(config.nodeId, 'NOT_FOUND', `App "${namedApp}" not found for owner "${app_owner}"`));
        if (!app) { missing(); return; }
        await accounts.add(app.ownerGaii);
        const parties = [buyerGaii, app.ownerGaii];
        // The app's own gates, before anything else is said about it and before any morsel moves: the
        // operator's hiding and who the app opens for refuse as the apex read does; without the right
        // access code the receipt carries no copy of the app (services/app-access/purchase-gate.ts;
        // secaudit2026oct26). The code is read where the apex read reads it, or from the body.
        const sentCode = [req.headers['x-access-code'], req.query.code, req.body?.code, req.body?.access_code]
            .find((c): c is string => typeof c === 'string' && c.length > 0);
        const gate = await appPurchaseGate({ storage, config }, req.auth ?? null, app, sentCode, limitCallerOf(req));
        if (gate.kind === 'refused') {
            if (gate.status === 404) missing();
            else res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
            return;
        }
        // Without the code, an app its owner keeps out of every listing is a missing one to a buyer with no
        // relation to it, as its reads answer (stranger-gate.ts). A listed app behind a code sells as before.
        if (gate.withholdContent && await keptFromStranger(storage, app, app, {
            ...accountAppReader(req.auth, buyerOwner), operatorReads: () => actsForOperatorAccount(storage, req.auth),
        })) { missing(); return; }

        // The app's pacing amount (a manifest stored with the 3.x `priceMorsels` reads as it). An app
        // with none is opened directly, with nothing to take.
        const declaredToll = appToll(app.manifest);
        if (declaredToll <= 0) {
            res.status(400).json(error(config.nodeId, 'APP_IS_FREE', 'This app has no pacing amount, so there is nothing to take. Open or download it directly.'));
            return;
        }
        // Held to the node's per-use ceiling (AIMEAT_EXT_MAX_DEBIT), as every other pacing charge is.
        const toll = resolvePacingToll(config, declaredToll);

        // Prevent buying your own app
        if (app.ownerGaii === buyerGaii) {
            res.status(400).json(error(config.nodeId, 'OWN_APP', 'You cannot purchase your own app'));
            return;
        }

        const licenseType = app.manifest.licenseType ?? 'single';

        // Check existing license
        const hasLicense = await hasLicenseUnderAnyName(storage, buyerGaii, app.ownerGaii, app_filename, licenseType);
        if (hasLicense && licenseType === 'lifetime') {
            res.status(409).json(error(config.nodeId, 'ALREADY_LICENSED', 'You already have a lifetime license for this app'));
            return;
        }

        // SECURITY: morsels leave the buyer on the next line, so the spend permission is asked on
        // this one. `appSpendRefusal` is the same check the four checkout doors share through
        // commerce/session-service.ts (audit H-3, 2026-08-10), and its own docblock says it belongs
        // "at EVERY place that actually charges" — this door was the fifth, and it asked nothing. An
        // app grant resolves to the owner's GHII in debitBalance, so an app the owner approved for
        // reading their notes could buy from the store with their morsels, and the per-app ceiling
        // they set was never consulted either. Asked HERE rather than as a middleware because the
        // answer only matters once the pacing amount is known: an app without one leaves at APP_IS_FREE above, and a
        // buyer who already holds a lifetime licence leaves at ALREADY_LICENSED, neither of them
        // needing permission to spend nothing.
        const spendRefusal = await appSpendRefusal(storage, req.auth ?? null);

        // A single licence the buyer holds for the version served is answered again and nothing is taken
        // (Jouni, 2026-12-26). It spends nothing, so the app's spend ceiling below does not refuse it.
        const held = licenseType === 'single' && spendRefusal?.kind !== 'scope_required'
            ? await singleReceiptUnderAnyName(storage, buyerGaii, app.ownerGaii, app_filename, app.versionNumber) : null;
        if (held) {
            res.json(success(config.nodeId, {
                transaction_id: held.transactionId,
                app_filename: held.appFilename,
                app_name: held.appName,
                app_version_number: held.appVersionNumber,
                license_type: held.licenseType,
                toll_morsels: held.tollMorsels,
                purchased_at: held.purchasedAt,
                buyer_balance: (await storage.getGHIIByOwner(buyerOwner))?.morselBalance ?? 0,
                already_licensed: true,
                note: `You already have a single license for this version of "${held.appName}". This is the receipt of that purchase, and nothing was taken now.`,
            }, nextFor(held.transactionId)));
            return;
        }

        if (spendRefusal) {
            if (spendRefusal.kind === 'scope_required') {
                res.status(403).json(error(config.nodeId, 'SCOPE_DENIED',
                    `This app may not spend on your behalf. It needs the "${spendRefusal.scope}" permission, `
                    + 'which you can grant it from Settings & Controls > Access and security. Reading your data and buying with your '
                    + 'money are separate permissions.'));
            } else {
                res.status(402).json(error(config.nodeId, 'APP_SPEND_CAP',
                    `This app has spent the ${spendRefusal.capMorsels}-morsel limit you set for it `
                    + `(${spendRefusal.spentMorsels} used). Raise or clear the limit in Settings & Controls > Access and security.`));
            }
            return;
        }

        // Snapshot app content. The buyer reads the receipt, so the manifest in it is the one anybody
        // but the seller sees: the seller's own notes (the publish checks' findings, the build-spec
        // state, the reviewer log) are not part of what was sold. Read BEFORE the charge, so a failed
        // read leaves the buyer's morsels where they were.
        const appContent = gate.withholdContent ? '' : app.data.toString('base64');
        const appManifest: AppManifest = publicAppManifest(app.manifest);

        // Get optional screenshot
        let appScreenshot: string | undefined;
        const screenshotFile = await storage.getStorageFile(app.ownerGaii, `apps/screenshots/${app_filename}`);
        if (screenshotFile) {
            appScreenshot = screenshotFile.data.toString('base64');
        }
        const nodeKey = await storage.getNodeKey();

        // ONE pacing charge (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa):
        // the buyer's owner is debited the pacing amount, the burn rate's share burns, the app
        // store's existing operator share still goes where the marketplace fee policy sends it, and
        // the rest is credited to the app owner. One storage transaction writes the debit, the
        // credits and the pacing_* ledger rows together, so the old app_purchase / app_sale legs are
        // not written for a new take (old rows stay readable). Null = the balance is short, nothing moved.
        const charge = await accounts.write(parties, () => chargePacing({
            config, storage, caller: buyerGaii, providerGhii: app.ownerGaii, amount: toll,
            // No seller in it: a tracking code keeps its text when the seller's account is erased.
            label: `app-store:${app_filename}`,
            feePercent: config.marketplaceTransactionFeePercent ?? 5,
        }));
        if (!charge) {
            res.status(402).json({
                ...error(config.nodeId, 'INSUFFICIENT_MORSELS', insufficientMorselsMessage(config, toll)),
                ...paymentChallenge(config),
            });
            return;
        }

        const now = new Date().toISOString();
        const txId = `mktx_${Date.now()}_${randomBytes(6).toString('hex')}`;

        // Sign the receipt with the node key and store it. If either fails, the take did not happen,
        // so the pacing charge is given back before the error leaves this handler. Receipts signed
        // before 2026-10-11 named the amount `priceMorsels`; the value was the same morsels.
        let purchase: AppPurchaseRecord;
        try {
            const sigPayload = JSON.stringify({
                txId, buyerGaii, sellerGaii: app.ownerGaii,
                appFilename: app_filename, appVersionNumber: app.versionNumber,
                licenseType, tollMorsels: charge.morsels, purchasedAt: now,
            });
            const signature = nodeKey ? await sign(nodeKey.privateKey, sigPayload) : '';
            purchase = await accounts.write(parties, () => storage.createAppPurchase({
                transactionId: txId,
                buyerGaii,
                buyerOwner,
                sellerGaii: app.ownerGaii,
                sellerOwner: app.ownerName,
                appFilename: app_filename,
                appName: app.manifest.name,
                appVersionNumber: app.versionNumber,
                licenseType,
                tollMorsels: charge.morsels,
                operatorShareMorsels: charge.fee,
                purchasedAt: now,
                appContent,
                appManifest,
                appScreenshot,
                signature,
                nodeId: config.nodeId,
                nodePublicKey: nodeKey?.publicKey ?? '',
            }));
        } catch (err) {
            await charge.reverse();
            throw err;
        }

        res.status(201).json(success(config.nodeId, {
            transaction_id: purchase.transactionId,
            app_filename: purchase.appFilename,
            app_name: purchase.appName,
            app_version_number: purchase.appVersionNumber,
            license_type: purchase.licenseType,
            toll_morsels: purchase.tollMorsels,
            pacing: pacingReceipt(charge),
            purchased_at: purchase.purchasedAt,
            buyer_balance: (await storage.getGHIIByOwner(buyerOwner))?.morselBalance ?? 0,
            note: `Took "${purchase.appName}" (${licenseType} license) with ${purchase.tollMorsels} morsels of pacing. `
                + (gate.withholdContent
                    ? 'The app has an access code that this request did not carry, so the receipt holds no copy of it. Open it with the code (?code= or the X-Access-Code header): the licence gives you access.'
                    : 'The full app content is included in this receipt.'),
        }, nextFor(txId)));
        emitChange('app-store');
    };

    // POST /v1/app-store/purchase — Purchase an app. A buyer's purchases run one after the other, so a
    // second request for a single licence finds the first one's receipt (services/ephemeral-claims.ts).
    router.post('/v1/app-store/purchase', requireAuth(), requireRestScope('commerce:buy', { orScope: 'contract:spend' }), async (req, res) => {
        const turn = await takeLock('app-purchase', coordinateOf(req), PURCHASE_TURN);
        if (!turn) {
            res.status(409).json(error(config.nodeId, 'PURCHASE_BUSY', 'Another purchase of yours is still at work. Nothing was taken; try again in a moment.'));
            return;
        }
        try {
            await purchaseApp(req, res);
        } finally {
            await turn.release();
        }
    });

    // GET /v1/app-store/purchases — List buyer's purchases
    router.get('/v1/app-store/purchases', requireAuth(), requireScope('wallet:read'), async (req, res) => {
        const gaii = coordinateOf(req);
        const purchases = await purchaseReceiptsOf(storage, 'buyer', gaii);

        res.json(success(config.nodeId, {
            purchases: purchases.map(p => ({
                transaction_id: p.transactionId,
                app_filename: p.appFilename,
                app_name: p.appName,
                app_version_number: p.appVersionNumber,
                license_type: p.licenseType,
                toll_morsels: p.tollMorsels,
                seller_owner: p.sellerOwner,
                purchased_at: p.purchasedAt,
            })),
            total: purchases.length,
        }));
    });

    // GET /v1/app-store/purchases/:txId — Get specific purchase (includes full content)
    router.get('/v1/app-store/purchases/:txId', requireAuth(), requireRestScope('wallet:read'), async (req, res) => {
        const gaii = coordinateOf(req);
        const txId = req.params.txId as string;

        // Only the buyer and the seller may read a receipt, and nobody else may learn that it exists. The
        // node operator's account still reads why it is refused.
        const purchase = await storage.getAppPurchase(txId);
        const party = purchase?.buyerGaii === gaii || purchase?.sellerGaii === gaii;
        if (!purchase || (!party && !(await actsForOperatorAccount(storage, req.auth)))) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Purchase not found'));
            return;
        }
        if (!party) {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'You can only view your own purchases'));
            return;
        }

        res.json(success(config.nodeId, {
            transaction_id: purchase.transactionId,
            buyer_owner: purchase.buyerOwner,
            seller_owner: purchase.sellerOwner,
            app_filename: purchase.appFilename,
            app_name: purchase.appName,
            app_version_number: purchase.appVersionNumber,
            license_type: purchase.licenseType,
            toll_morsels: purchase.tollMorsels,
            operator_share_morsels: purchase.operatorShareMorsels,
            purchased_at: purchase.purchasedAt,
            app_content: purchase.appContent,
            app_manifest: purchase.appManifest,
            app_screenshot: purchase.appScreenshot ?? null,
            signature: purchase.signature,
            node_id: purchase.nodeId,
            node_public_key: purchase.nodePublicKey,
        }));
    });

    // GET /v1/app-store/sales — List seller's sales
    router.get('/v1/app-store/sales', requireAuth(), requireScope('wallet:read'), async (req, res) => {
        const gaii = coordinateOf(req);
        const sales = await purchaseReceiptsOf(storage, 'seller', gaii);

        res.json(success(config.nodeId, {
            sales: sales.map(s => ({
                transaction_id: s.transactionId,
                app_filename: s.appFilename,
                app_name: s.appName,
                app_version_number: s.appVersionNumber,
                license_type: s.licenseType,
                toll_morsels: s.tollMorsels,
                operator_share_morsels: s.operatorShareMorsels,
                buyer_owner: s.buyerOwner,
                purchased_at: s.purchasedAt,
            })),
            total: sales.length,
        }));
    });

    // GET /v1/app-store/license-check — Check if user has valid license for an app
    router.get('/v1/app-store/license-check', requireAuth(), requireScope('wallet:read'), singleQuery(config.nodeId, 'app_filename', 'app_owner'), async (req, res) => {
        const gaii = coordinateOf(req);
        const namedApp = req.query.app_filename as string;
        const appOwner = req.query.app_owner as string;

        if (!namedApp || !appOwner) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'app_filename and app_owner query params required'));
            return;
        }
        const appFilename = await resolveAppFilename(storage, { ownerName: localAccountName(appOwner) }, namedApp);

        // The seller coordinate is the app owner's GHII — the exact value the purchase receipt stored
        // as sellerGaii (app.ownerGaii = `owner@node`). The old code looked the seller up by iterating
        // getAgentsByOwner() and checking each agent GAII, which no receipt was ever keyed on, so a
        // valid licence read as false and an owner with no agents 404'd on their own app (audit
        // AI-triage 2026-08-23, invariant 1).
        const sellerGhii = `${appOwner}@${config.nodeId}`;
        // Answered for the version the app serves now, as the download is: a single licence bought at
        // an earlier version does not open a later one (feature-list audit #110).
        const current = await storage.getAppByOwnerName(appOwner, appFilename);
        const hasLicense = await hasLicenseUnderAnyName(storage, gaii, sellerGhii, appFilename, undefined, current?.versionNumber);

        res.json(success(config.nodeId, {
            app_filename: await appNameShown(storage, config, { auth: req.auth, owner: req.auth!.owner }, localAccountName(appOwner), appFilename),
            app_owner: appOwner,
            has_license: hasLicense,
        }));
    });

    return router;
}
