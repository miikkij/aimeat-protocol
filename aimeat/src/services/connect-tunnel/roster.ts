/**
 * @file src/services/connect-tunnel/roster.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is connected right now: the two owner-scoped roster reads over the tunnel
 *   manager's connection map.
 *
 *   PURE EXTRACTION from connect-tunnel/manager.ts, which passed the 800-line cap when `daemonsForOwner`
 *   was added. The bodies are the same bodies; they take the connection map instead of reading
 *   `this`, and the manager's methods now call these. Nothing else changed, which is what makes the
 *   diff a move and lets the existing tests still prove it.
 *
 * @structure principalsForOwner(connections, owner) · parseRunModes(header) · parseInstallName(header) ·
 *   parseRuntimeFeatures(header) · daemonsForOwner(connections, owner)
 * @usage principalsForOwner(this.connections, owner)
 * @version-history
 *   v1.3.0 — 2026-10-12 — A daemon reports what its crew runtime honours beyond its tools
 *     (parseRuntimeFeatures, X-AIMEAT-Features), so a computer with no agent on it can still say
 *     whether an agent made for it may work on a workspace's records.
 *   v1.2.0 — 2026-10-10 — A daemon reports the name its connector presented (parseInstallName), which
 *     the connector registry shows to the owner.
 *   v1.1.0 — 2026-10-02 — A daemon reports the run modes its connector presented (parseRunModes), so a
 *     proposal can be corrected to a mode the connector runs.
 *   v1.0.0 — 2026-09-01 — Extracted from connect-tunnel/manager.ts (max-file-lines), with the install-id
 *     grouping that prompted the split.
 */
import { WebSocket } from 'ws';
import { isRunMode } from '../../models/agent-card.js';

/** What these reads need from a connection. The manager's own type is a superset. */
export interface RosterConnection {
  principal: string;
  ws: { readyState: number };
  identity: { owner: string };
  installId: string | null;
  /** What the connector said it can run, or null from one that did not say. */
  runModes: string[] | null;
  /** The name the connector reported for its installation, or null. */
  installName?: string | null;
  /** What the connector said its crew runtime honours beyond its tools, or null from one that did not say. */
  features?: string[] | null;
}

/** One daemon: a machine, the principals it holds, and the run modes it presented. */
export interface ConnectedDaemonEntry {
  installId: string | null;
  principals: string[];
  /** The run modes the daemon's sockets presented; null when none of them said. */
  runModes: string[] | null;
  /** The name the daemon's connector reported; null when it reported none. */
  name: string | null;
  /** The runtime features the daemon's sockets presented; null when none of them said. */
  features: string[] | null;
}

/** The longest connector name kept, reported or given by the owner. */
export const INSTALL_NAME_MAX = 60;

/**
 * The connector's X-AIMEAT-Install-Name header as a display name, or null. The connector sends it
 * URI-encoded, because a host name may hold characters a header may not. Unsigned and untrusted by
 * design: it is shown to the connector's own owner and decides nothing. Control characters are
 * removed and the length is capped, because the value ends on a page.
 */
export function parseInstallName(header: string | null | undefined): string | null {
  if (typeof header !== 'string' || header === '') return null;
  let raw: string;
  // eslint-disable-next-line aimeat/no-silent-catch -- "not URI-encoded" is a result: the value is then taken as it was sent
  try { raw = decodeURIComponent(header); } catch { raw = header; }
  // eslint-disable-next-line no-control-regex -- removing control characters is the purpose
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, INSTALL_NAME_MAX).trim();
  return clean === '' ? null : clean;
}

/**
 * The connector's X-AIMEAT-Run-Modes header as a list of the run modes the agent card knows, or null
 * when the header is absent or names none of them. Unsigned and untrusted by design: it decides
 * only whether a proposed run mode is corrected to one the connector can run.
 */
export function parseRunModes(header: string | null | undefined): string[] | null {
  if (typeof header !== 'string') return null;
  const modes = header.split(',').map(s => s.trim().toLowerCase()).filter(isRunMode);
  return modes.length ? [...new Set(modes)] : null;
}

/** The most feature names kept from one connector, and the longest one. */
const FEATURES_MAX = 32;
const FEATURE_NAME = /^[a-z0-9_]{1,64}$/;

/**
 * The connector's X-AIMEAT-Features header as the names of what its crew runtime honours beyond
 * its tools (`record_spaces`, `record_backfill`), or null when the header is absent or holds no
 * name. Null means the connector did not say, which is not "it honours nothing": a caller then
 * asks one of the connector's agents (GET /v1/agents/:name/crew/menu). The names are the runtime's
 * own, so any well-formed name is kept, lower-cased, once, in the order presented. Unsigned and
 * untrusted by design: it decides only what a page offers the connector's own owner.
 */
export function parseRuntimeFeatures(header: string | null | undefined): string[] | null {
  if (typeof header !== 'string') return null;
  const names = header.split(',').map(s => s.trim().toLowerCase()).filter(s => FEATURE_NAME.test(s));
  return names.length ? [...new Set(names)].slice(0, FEATURES_MAX) : null;
}

/** The key a socket with no install id is grouped under. Not a valid id, so it cannot collide. */
const LEGACY_KEY = '\0legacy';

/**
 * Every principal of this OWNER holding a live socket right now, sorted so two calls a moment
 * apart pick the same one.
 *
 * The basic-agents button asks this as a precondition: pressing it with no daemon connected has to
 * say so and create nothing, and this is the only place that knows.
 *
 * It is a FLAT list and deliberately still is. For "is anything of this owner connected" that is
 * the right answer; for "which machine do I hand this to" it is not, and `daemonsForOwner` below
 * is the one to ask. Matched on the verified token's `owner` claim, which is the bare owner name on
 * every principal family this tunnel accepts.
 */
export function principalsForOwner(connections: Iterable<RosterConnection>, owner: string): string[] {
  const out: string[] = [];
  for (const conn of connections) {
    if (conn.identity.owner !== owner) continue;
    if (conn.ws.readyState !== WebSocket.OPEN) continue;
    out.push(conn.principal);
  }
  return out.sort();
}

/**
 * An owner's connected DAEMONS, each with the principals it is holding.
 *
 * This is what `principalsForOwner` could not answer. One `connect serve` holds one socket per
 * agent, so two laptops looked like one set and the enrolment offer went to whichever principal
 * sorted first — which could be the machine the person was not sitting at. The V1 report recorded
 * that as a stated limitation; the install id the daemon presents at connect is what closes it.
 *
 * Sockets with no install id are ONE group, keyed null, because that is what a connector older
 * than 2026-09-01 is: grouping them apart would report one machine as several, which is a worse
 * answer than the ambiguity it replaced.
 *
 * Sorted by install id with the legacy group last, so a caller taking the first entry gets a stable
 * answer rather than whatever the connection map happened to iterate.
 */
export function daemonsForOwner(
  connections: Iterable<RosterConnection>, owner: string,
): ConnectedDaemonEntry[] {
  const byInstall = new Map<string, { principals: string[]; runModes: string[] | null; name: string | null; features: string[] | null }>();
  for (const conn of connections) {
    if (conn.identity.owner !== owner) continue;
    if (conn.ws.readyState !== WebSocket.OPEN) continue;
    const key = conn.installId ?? LEGACY_KEY;
    const entry = byInstall.get(key) ?? { principals: [], runModes: null, name: null, features: null };
    entry.principals.push(conn.principal);
    // One daemon's sockets present the same header; the first that says is the daemon's answer.
    entry.runModes ??= conn.runModes;
    entry.name ??= conn.installName ?? null;
    entry.features ??= conn.features ?? null;
    byInstall.set(key, entry);
  }
  return [...byInstall.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => ({
      installId: key === LEGACY_KEY ? null : key,
      principals: entry.principals.sort(),
      runModes: entry.runModes,
      name: entry.name,
      features: entry.features,
    }));
}
