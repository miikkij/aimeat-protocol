/**
 * @file src/services/headless/internal/sandbox-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's one notice that the node's browser runs without its own sandbox.
 *
 *   The renderer (services/headless/screenshot-capture.ts) starts the browser with its sandbox, and without it
 *   when no start with it works, so a server that cannot give the browser one still takes its pictures
 *   and runs its benches (Jouni, 2026-12-25). The operator learns it from one incident on the Security
 *   page: what failed, what it means and how to repair it.
 *
 *   ONE NOTICE, HOWEVER MANY RENDERS. One record keeps the state, so a render reads one key and writes
 *   nothing while the state stays. An operator who resolves or deletes the incident is not told again
 *   while the browser goes on without its sandbox. A start with the sandbox closes the incident, and a
 *   later start without it is a new event with an incident of its own.
 * @structure SANDBOX_INCIDENT_TYPE · noteBrowserSandbox(storage, config, sandbox)
 * @usage if (out.browser && out.sandbox) await noteBrowserSandbox(storage, config, out.sandbox);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { recordSecurityIncident, resolveSecurityIncident, securityOwner } from '../../security-incident.js';

export const SANDBOX_INCIDENT_TYPE = 'headless_browser_sandbox';

const STATE_KEY = 'headless.browser-sandbox';
/** A notice that was begun and never written (the process stopped between the two) is begun again after this. */
const BEGUN_MS = 10 * 60_000;
/** How much of the browser's error the incident carries. */
const ERROR_MAX = 600;

/** How the browser started: with its sandbox, or without it and the error every start with it ended in. */
export type BrowserSandbox = { on: true } | { on: false; error: string };

/** `since`: when the browser first started without its sandbox (null: it has it). `incident`: the notice about it. */
interface SandboxState { since: string | null; incident: string | null }

function parse(v: unknown): SandboxState {
  const r = (v ?? {}) as Partial<SandboxState>;
  return { since: typeof r.since === 'string' ? r.since : null, incident: typeof r.incident === 'string' ? r.incident : null };
}

const detailOf = (error: string): string =>
  'The server\'s own browser did not start with its sandbox, so the server starts it without one. App pictures, Design Book benches '
  + 'and the tests of Cultivar parts work as before, and the browser still reaches no private address. The sandbox is the browser\'s '
  + 'own barrier between a page and the server: without it, a page that uses a fault in the browser could run a program as the user '
  + 'the server runs as. To repair it, check three things. Run the server as an ordinary user, not as root. Let that user create user '
  + 'namespaces: on Ubuntu 23.10 or later, give the browser an AppArmor profile or set kernel.apparmor_restrict_unprivileged_userns '
  + 'to 0; in a container, use a seccomp profile that allows them. In a container, give /dev/shm at least 1 GB. This incident closes '
  + `by itself when the browser next starts with its sandbox. The browser said: ${error}`;

/**
 * Take note of how the browser started. Tells the operator once when it is without its sandbox, and
 * closes that incident when it has one again. Never throws: the render goes on either way.
 */
export async function noteBrowserSandbox(
  storage: Storage, config: AimeatConfig, sandbox: BrowserSandbox, now = new Date(),
): Promise<void> {
  const owner = securityOwner(config.nodeId);
  const change = async (mutate: (cur: SandboxState) => SandboxState | typeof UNCHANGED): Promise<SandboxState | null> => {
    let before = null as SandboxState | null;
    await updateRecord(storage, owner, STATE_KEY, parse, (cur) => {
      const next = mutate(cur);
      before = next === UNCHANGED ? null : cur;
      return next;
    }, { tag: 'security' });
    return before;
  };
  try {
    if (sandbox.on) {
      const before = await change(cur => (cur.since ? { since: null, incident: null } : UNCHANGED));
      if (before?.incident) {
        await resolveSecurityIncident(storage, config, before.incident);
        emitChange('security');
      }
      return;
    }
    // Of several renders at the same moment, the one whose write lands tells the operator.
    const begun = now.toISOString();
    const mine = await change(cur => (cur.since && (cur.incident || now.getTime() - Date.parse(cur.since) < BEGUN_MS)
      ? UNCHANGED : { since: begun, incident: null }));
    if (!mine) return;
    const error = sandbox.error.slice(0, ERROR_MAX);
    logger.warn('The headless browser runs without its sandbox; the Security page says how to repair it', { error });
    const out = await recordSecurityIncident(storage, config, {
      type: SANDBOX_INCIDENT_TYPE, code: 'BROWSER_SANDBOX_OFF', actorGhii: owner, detail: detailOf(error), source: 'browser_start', params: { error },
    });
    // Not written: the state is taken back, and the next render tries again.
    const kept = await change(cur => (cur.since === begun ? (out.recorded ? { since: begun, incident: out.id } : { since: null, incident: null }) : UNCHANGED));
    // A browser of another render started with its sandbox meanwhile, so there is nothing to tell any more.
    if (!kept && out.recorded) await resolveSecurityIncident(storage, config, out.id);
    if (out.recorded) emitChange('security');
  } catch (err) {
    logger.warn('noteBrowserSandbox: the Security page entry is best-effort', { error: String(err) });
  }
}
