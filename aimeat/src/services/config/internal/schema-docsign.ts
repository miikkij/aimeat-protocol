/**
 * @file src/services/config/internal/schema-docsign.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows for document signing and signature validation (config/docsign.ts).
 *   Its own file because config-schema.ts is near the line ceiling; spread into the schema beside
 *   the identity verification rows.
 * @structure DOCSIGN_CONFIG_FIELDS
 * @usage import { DOCSIGN_CONFIG_FIELDS } from './schema-docsign.js';
 * @version-history
 *   2026-12-23 — docsign.max_open_requests (security review portion 51, F-a04381efb3).
 *   2026-10-27 — docsign.max_signatures and docsign.max_fetches (secaudit2026oct26).
 *   v1.0.1 — 2026-10-11 — The wallet credential row names its setup guide by the GitHub address.
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 *   v1.1.0 — 2026-10-10 — The three wallet signing rows (wish-allekirjoitus-eudi-lompakolla).
 *   v1.1.1 — 2026-10-10 — The credential row names both certificate forms and the setup guide.
 *   v1.1.2 — 2026-10-11 — docsign.max_mb states its range (1-100) as a row field, so the Config tab
 *     shows it as a limit, and refuses a fraction.
 */
import type { DocsignConfig } from '../../../config/docsign.js';
import type { ConfigFieldShape } from '../field-def.js';

const isHttps = (v: unknown) => typeof v === 'string' && /^https:\/\/[^\s]+$/i.test(v);

export const DOCSIGN_CONFIG_FIELDS: ConfigFieldShape<keyof DocsignConfig>[] = [
  { key: 'docsignEnabled', dotPath: 'docsign.enabled', envVar: 'AIMEAT_DOCSIGN_ENABLED', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'People and agents can sign documents here, and anyone can check the signatures on a signed PDF or file. Off answers 404 on every signing and checking route and tool' },
  { key: 'docsignOnlineChecks', dotPath: 'docsign.online_checks', envVar: 'AIMEAT_DOCSIGN_ONLINE_CHECKS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'A signature check may fetch the EU trusted lists, ask the certificate issuer whether a certificate was revoked (OCSP, CRL), and fetch a missing issuer certificate. Off on a node without internet access: a check then says trust and revocation were not checked' },
  { key: 'docsignLotlUrl', dotPath: 'docsign.lotl_url', envVar: 'AIMEAT_DOCSIGN_LOTL_URL', type: 'string', validate: isHttps, immutable: false, description: 'Where the EU list of trusted lists is fetched from. The European Commission\'s address by default; change it only to a mirror you trust' },
  { key: 'docsignLotlSignerSha256', dotPath: 'docsign.lotl_signer_sha256', envVar: 'AIMEAT_DOCSIGN_LOTL_SIGNER_SHA256', type: 'object', validate: v => Array.isArray(v) && v.every(s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)), immutable: false, description: 'SHA-256 fingerprints of the certificates allowed to sign the EU list (published in the Official Journal of the EU, series C). Empty accepts any certificate the list names for itself, over HTTPS from the Commission' },
  { key: 'docsignTrustAnchorsPath', dotPath: 'docsign.trust_anchors', envVar: 'AIMEAT_DOCSIGN_TRUST_ANCHORS', type: 'string', validate: v => typeof v === 'string' && (v as string).length <= 1024, immutable: true, description: 'A file of extra root certificates to trust (PEM), for a company CA or a scheme outside the EU. Empty trusts only the EU lists' },
  { key: 'docsignMaxSignatures', dotPath: 'docsign.max_signatures', envVar: 'AIMEAT_DOCSIGN_MAX_SIGNATURES', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10000, immutable: false, description: 'The most signatures one checked PDF may have. A file with more is not checked, because each signature is checked on its own. 0 is no limit', range: '0-10000' },
  { key: 'docsignMaxFetches', dotPath: 'docsign.max_fetches', envVar: 'AIMEAT_DOCSIGN_MAX_FETCHES', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100000, immutable: false, description: 'The most requests one signature check sends to the addresses in the file\'s certificates (issuer certificates, revocation answers). When they are used up, the check says so and leaves revocation open. 0 is no limit', range: '0-100000' },
  { key: 'docsignMaxOpenRequests', dotPath: 'docsign.max_open_requests', envVar: 'AIMEAT_DOCSIGN_MAX_OPEN_REQUESTS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100000, immutable: false, description: 'The most signing requests that wait for signatures one person may have, the requests their agents make included. A signed, cancelled or deleted request does not count. 0 is no limit', range: '0-100000' },
  { key: 'docsignMaxMb',dotPath: 'docsign.max_mb', envVar: 'AIMEAT_DOCSIGN_MAX_MB', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100, immutable: false, description: 'The largest file a signature check reads, in megabytes', range: '1-100' },
  { key: 'docsignAppUrl', dotPath: 'docsign.app_url', envVar: 'AIMEAT_DOCSIGN_APP_URL', type: 'string', validate: v => typeof v === 'string' && ((v as string) === '' || /^https?:\/\/[^\s]+$/i.test(v as string)), immutable: false, description: 'The address of the signing app. A person asked to sign gets a notification that opens it on the request. Empty: the notification names the request without a link' },
  { key: 'docsignEudiEnabled', dotPath: 'docsign.eudi_enabled', envVar: 'AIMEAT_DOCSIGN_EUDI_ENABLED', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'A person can sign a PDF with an EU Digital Identity Wallet: the wallet makes the signature, and this node seals that it was given. Needs the relying-party access certificate (docsign.eudi_rp_credential). Off by default' },
  { key: 'docsignEudiRpCredentialPath', dotPath: 'docsign.eudi_rp_credential', envVar: 'AIMEAT_DOCSIGN_EUDI_RP_CREDENTIAL', type: 'string', validate: v => typeof v === 'string' && (v as string).length <= 1024, immutable: true, description: 'A PEM file with this node\'s wallet access certificate: the EC private key, then the certificate naming this node (DNS:<host> or URI:https://<host>), then its CA if there is one. A registrar issues it (for the EU reference wallet, registry.serviceproviders.eudiw.dev); convert its .p12 with openssl pkcs12 -nodes. Set in .env and restart. Empty: wallet signing is not ready. Setup step by step: https://github.com/miikkij/aimeat-protocol/blob/main/docs/document-signing.md. Not an AIMEAT_EUDIW_* setting' },
  { key: 'docsignEudiTestRoots', dotPath: 'docsign.eudi_test_roots', envVar: 'AIMEAT_DOCSIGN_EUDI_TEST_ROOTS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'Trust the test certificate authorities of the EU reference wallet when checking a signature. A signature that chains to one is reported as a test with no legal effect, never as qualified. Turn off once national wallets are in use' },
];
