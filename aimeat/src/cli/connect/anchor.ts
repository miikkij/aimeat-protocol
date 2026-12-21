/**
 * @file src/cli/connect/anchor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat connect anchor`: give this computer's connector an anchor, the holder of its
 *   connection that is not a working agent (services/agent/anchor.ts on the node).
 *
 *   WHAT IT DOES. Generates an Ed25519 key here, asks the node to make the anchor with the public
 *   half (POST /v1/agents/v2/anchor, the owner in person), and writes the private half and the
 *   anchor's config into this connector's home, as an enrolment writes an agent it took on
 *   (./enrolment.ts). `aimeat connect serve` then holds the connection with it, minting one-hour
 *   tokens from the key (./agent-key.ts resolveToken), and takes on the agents the owner approves for
 *   this computer. The private key never leaves the computer.
 *
 *   THE OWNER'S CREDENTIAL. Making a principal is the owner's act, so the call carries the owner's
 *   own token (a sign-in or an access token made on the Access page): `--owner-token-file`, which
 *   keeps it off the command line, or `--owner-token`. Nothing stores it: it is used for this one
 *   call. A place's provisioning, which holds the owner's credential while it sets the place up,
 *   runs the same steps.
 * @structure runAnchor(flags)
 * @usage aimeat connect anchor --url https://aimeat.io --owner alice --owner-token-file token.txt [--name connector-anchor]
 * @version-history
 *   2026-12-21 — The anchor's config says `anchor: true`, which marks its serve.json row.
 *   2026-12-21 — Initial (crewfive recommendation 09).
 */
import { readFileSync } from 'node:fs';
import { generateAgentKey, storeAgentKey } from './agent-key.js';
import { readText } from '../../utils/read-capped.js';
import { saveConnectedAgentConfig } from './config.js';
import { parseGAII } from '../../utils/gaii.js';

/** Make the anchor on the node and keep its key here. Exit code 1 on a refusal, with its words. */
export async function runAnchor(flags: Record<string, string>): Promise<void> {
  const url = (flags.url ?? '').replace(/\/+$/, '');
  const owner = (flags.owner ?? '').trim();
  // From a file when one is named, so the token is not on the command line other processes can read.
  let token = (flags['owner-token'] ?? '').trim();
  if (flags['owner-token-file']) {
    try { token = readFileSync(flags['owner-token-file'], 'utf-8').trim(); } catch (err) {
      console.error(`The owner token file could not be read: ${String(err)}`);
      process.exitCode = 1;
      return;
    }
  }
  if (!url || !owner) {
    console.error('Usage: aimeat connect anchor --url <node> --owner <account> [--name <anchor-name>] (--owner-token-file <file> | --owner-token <token>)');
    process.exitCode = 1;
    return;
  }
  if (!token) {
    console.error('An anchor is made by the owner: give the owner\'s token with --owner-token-file <file> or --owner-token <token> (a sign-in, or an access token from the Access page).');
    process.exitCode = 1;
    return;
  }
  const key = await generateAgentKey();
  const res = await fetch(`${url}/v1/agents/v2/anchor`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(flags.name ? { name: flags.name } : {}), public_key: key.publicKey }),
  });
  const text = await readText(res, 64 * 1024);
  let body: { data?: { agent?: { name?: string; gaii?: string } }; error?: { code?: string; message?: string } } | null;
  // A body that is not JSON (a proxy's page) is shown as it came, in the refusal below.
  try { body = JSON.parse(text); } catch (err) { body = { error: { code: 'UNREADABLE_ANSWER', message: `${text.slice(0, 200)} (${String(err)})` } }; }
  const made = body?.data?.agent;
  const parsed = made?.gaii ? parseGAII(made.gaii) : null;
  if (!res.ok || !made?.name || !made.gaii || !parsed) {
    console.error(`The node did not make the anchor: ${res.status} ${body?.error?.code ?? ''} ${body?.error?.message ?? ''}`.trim());
    process.exitCode = 1;
    return;
  }
  // Written only after the node accepted the key, as an enrolment writes only what the node took.
  await storeAgentKey(made.name, owner, { ...key, gaii: made.gaii, nodeId: parsed.node });
  // `anchor: true` marks its serve.json row, so a local runtime never starts or lists it as an agent.
  saveConnectedAgentConfig(made.name, owner, { node_url: url, anchor: true });
  console.log(`${made.name} holds this computer's connection now. Start the connector (aimeat connect serve --http): it takes on the agents you approve for this computer, and the anchor does no work of its own.`);
}
