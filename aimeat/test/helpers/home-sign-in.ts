/**
 * @file test/helpers/home-sign-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A visitor's sign-in as production does it from 4.9.0: the home node signs an
 *   attestation for the visited node, and the visited node's POST /v1/ghii/login/federated mints the
 *   visitor session (routes/ghii/login-federated.ts, services/federation/home-attestation.ts). A suite
 *   that runs a stand-in home node holds that node's key, so it signs the attestation here and needs
 *   no password relay, which closes in 4.9.0 (config/federation.ts PASSWORD_RELAY_REMOVED_IN).
 * @structure homeAttestation(input) · homeSignIn(base, input) → { status, body }
 * @usage const r = await homeSignIn(BASE, { name: 'alice', homeNodeId, homeUrl, privateKey: homeKeys.privateKey, audience: NODE_ID });
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial: the suites move off the password relay before 4.9.0.
 */
import { sign } from '../../src/auth/keypair.js';
import { HOME_ATTESTATION_KIND } from '../../src/services/federation/home-attestation.js';

export interface HomeSignInInput {
    /** The person's account name on the home node. */
    name: string;
    homeNodeId: string;
    homeUrl: string;
    /** The home node's Ed25519 private key, as the suite pinned its public key on the visited node. */
    privateKey: string;
    /** The visited node's id: the attestation holds for it alone. */
    audience: string;
    displayName?: string;
    /** Extra fields, for a suite that tests a refusal. */
    over?: Record<string, unknown>;
}

/** The signed attestation the home node would hand over: five minutes, for one node. */
export async function homeAttestation(input: HomeSignInInput): Promise<{ attestation: string; signature: string }> {
    const now = Date.now();
    const body = {
        kind: HOME_ATTESTATION_KIND, verified: true, ghii: `${input.name}@${input.homeNodeId}`, owner: input.name,
        display_name: input.displayName ?? input.name, home_node: input.homeNodeId, home_url: input.homeUrl,
        audience: input.audience, issued_at: new Date(now).toISOString(), expires_at: new Date(now + 300_000).toISOString(),
        ...input.over,
    };
    const attestation = JSON.stringify(body);
    return { attestation, signature: await sign(input.privateKey, attestation) };
}

/** Present the attestation to the visited node; the answer carries `data.token` on success. */
export async function homeSignIn(base: string, input: HomeSignInInput): Promise<{ status: number; body: any }> {
    const signed = await homeAttestation(input);
    const res = await fetch(`${base}/v1/ghii/login/federated`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(signed),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
