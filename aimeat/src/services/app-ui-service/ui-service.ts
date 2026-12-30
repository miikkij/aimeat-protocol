/**
 * @file src/services/app-ui-service/ui-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One app's mosaic layout as a memory record (TARGET-074) — the surface-layout
 *   service's discipline applied per app: WHOLE-VALUE REPLACE, automatic versioning through the
 *   memory history (undo is one call, so the set tool needs no undo machinery of its own), and
 *   validation before a single byte is written.
 *
 *   THE LAYOUT LIVES IN THE APP OWNER'S OWN NAMESPACE at `atelier.mosaic.<filename>`. An app's
 *   arrangement is as public as the app: the record of an open app is public and its page reads the
 *   layout without a session, and the record of a closed app is private (closed-record.ts) and its page
 *   carries the layout (services/app/closed-layout.ts). Writing it is the owner's (and their agents'): every caller is
 *   resolved to an owner and compared with the app's, and a mismatch is a 403 with the owner's name in it.
 *
 *   ONE CAPABILITY, ONE IMPLEMENTATION: the REST routes and the node MCP tools both call this
 *   class; the connector and CLI doors proxy the routes. Nothing validates or writes anywhere
 *   else.
 * @structure AppUiService — read() · write() · versions() · restore() · remove()
 * @usage
 *   const svc = new AppUiService(storage, config);
 *   const { layout } = await svc.read(app.ownerGaii, filename);
 * @version-history
 *   v1.3.0 — 2026-12-30 — A save answers the version storage gave it and the one it archived, so two saves
 *     at the same moment each answer their own.
 *   v1.2.0 — 2026-12-27 — The layout of a closed app is stored private (security review U4, decision 8).
 *     mosaicKey moved unchanged to keys.ts.
 *   v1.1.0 — 2026-09-28 — write, restore and remove refuse the layout of an app a managed package
 *     install owns, 409 MANAGED_BY_PACKAGE (services/managed-install/package-managed.ts).
 *   v1.0.0 — 2026-08-27 — Initial (TARGET-074 phase 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { resolveAppOwnerScope } from '../app-rights/owner-scope.js';
import { managedChangeRefusal } from '../managed-install/package-managed.js';
import { provenanceForWrite, type DeclaredProvenance } from '../ai-provenance/provenance.js';
import { closeLayoutWithApp, layoutVisibility } from '../app-ui/closed-record.js';
import { mosaicKey } from '../app-ui/keys.js';
import { validateUiLayout, AppUiError, type AppUiLayout } from '../app-ui/validate.js';

/** Who wrote the layout and what they said about how it was made. Minted HERE, once, so every
 *  door (REST, node MCP, connector, CLI) carries the same provenance decision. */
export interface WriteProvenance {
  /** The resolved caller — GHII or GAII, never a raw sub. */
  principal: string;
  /** An existing record the caller asked to attach; checked against the caller's own account. */
  declaredId?: string;
  /** What the caller declared about how the layout was made. */
  declared?: DeclaredProvenance;
}

export interface ReadResult {
  /** The stored layout, or null when the app has never stored one. */
  layout: AppUiLayout | null;
  version: number | null;
}

export interface WriteResult {
  version: number;
  /** The version the write replaced — undo restores it. Null on the first write. */
  replaced_version: number | null;
}

export class AppUiService {
  constructor(private storage: Storage, private config: AimeatConfig) {}

  /**
   * Resolve the CALLER to their owner's copy of one published app — the decision both MCP doors
   * lean on, here so it exists exactly once. An agent resolves to the owner it acts for; an app
   * that owner has not published answers with words, not a null.
   */
  async ownApp(callerGaii: string, filename: string): Promise<{ ownerGaii: string; ownerName: string }> {
    const scope = await resolveAppOwnerScope(this.storage, this.config, callerGaii);
    if (!scope) throw new AppUiError('BAD_IDENTITY', 'Failed to parse the caller identity.', 401);
    const app = await this.storage.getAppByOwnerName(scope.ownerName, filename);
    if (!app) {
      throw new AppUiError('NOT_FOUND',
        `No published app "${filename}" under your owner "${scope.ownerName}". A layout belongs to a published app — publish first, or check the filename with aimeat_app_list.`, 404);
    }
    return { ownerGaii: app.ownerGaii, ownerName: scope.ownerName };
  }

  /** The stored layout for one app, unvalidated on the way OUT (a stored layout was validated
   *  on the way in; an unreadable one answers as a worded 422, never a crash). */
  async read(ownerGaii: string, filename: string): Promise<ReadResult> {
    const record = await this.storage.getMemory(ownerGaii, mosaicKey(filename));
    if (!record) return { layout: null, version: null };
    try {
      const parsed = typeof record.value === 'string' ? JSON.parse(record.value) : record.value;
      return { layout: parsed as AppUiLayout, version: record.version };
    } catch {
      throw new AppUiError('LAYOUT_UNREADABLE',
        'The stored layout is not readable JSON. Write a fresh one — the write replaces it whole.', 422);
    }
  }

  /**
   * The layout of an app a managed package install owns is part of the product: it changes only
   * with the package, and a fork of the install is how the owner takes it over (Jouni, 2026-09-28,
   * decision 9; services/managed-install/package-managed.ts). Asked before validation, so nothing is minted either.
   */
  private async refuseIfManaged(ownerGaii: string, filename: string): Promise<void> {
    const managed = await managedChangeRefusal(this.storage, localAccountName(ownerGaii), 'app', filename, 'layout');
    if (managed) throw new AppUiError(managed.code, managed.message, managed.status);
  }

  /** Validate, then replace the whole layout. The previous value goes to the history. */
  async write(
    ownerGaii: string, filename: string, raw: unknown, provenance?: WriteProvenance,
  ): Promise<WriteResult> {
    await this.refuseIfManaged(ownerGaii, filename);
    const layout = validateUiLayout(raw);
    const visibility = layoutVisibility(await this.storage.getApp(ownerGaii, filename));
    // A layout carries free text a person reads (titles, empty-state wording), so it is stamped
    // like any other write: declared if the caller said something, Mint-3 if it said nothing.
    // A declaredId is checked against the caller's own account — never attached raw.
    const aiProvenanceId = provenance ? await provenanceForWrite(this.storage, {
      principal: provenance.principal,
      content: JSON.stringify(layout),
      declaredId: provenance.declaredId,
      declared: provenance.declared,
      pipeline: 'app-ui.write',
      surface: { visibility, humanAudience: true },
      labelPolicy: this.config.aiLabelPublic,
      nodeId: this.config.nodeId,
      baseUrl: this.config.baseUrl,
      enabled: this.config.aiProvenance,
    }) : undefined;
    const key = mosaicKey(filename);
    const now = new Date().toISOString();
    const existing = await this.storage.getMemory(ownerGaii, key);
    // A removed layout is no replaced one, but its version number goes on.
    const versionBefore = existing?.version
      ?? (await this.storage.listDeletedMemory(ownerGaii)).find(r => r.key === key)?.version ?? 0;
    const stored = await this.storage.setMemory({
      key,
      ownerGaii,
      value: JSON.stringify(layout),
      visibility,
      tags: ['atelier', 'mosaic'],
      ttlHours: null,
      version: existing ? existing.version + 1 : 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      // The previous value is archived on overwrite, which is where undo comes from.
      trackable: true,
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
    });
    // The answer names the version this write got and the one it archived, not the one read above: another
    // save may have come between, and storage counts and archives each save of a trackable key by itself.
    const replaced = existing?.version || stored.version > versionBefore + 1 ? stored.version - 1 : null;
    if (visibility === 'public') {
      // An app that was closed since its row was read above closes this record too.
      const now = await this.storage.getApp(ownerGaii, filename);
      if (now) await closeLayoutWithApp(this.storage, now);
    }
    return { version: stored.version, replaced_version: replaced };
  }

  /** The layout's history, newest first — what restore() picks from. */
  async versions(ownerGaii: string, filename: string, limit = 50): Promise<Array<{ version: number; recorded_at: string }>> {
    const rows = await this.storage.listMemoryHistory(ownerGaii, mosaicKey(filename), { limit: Math.min(limit, 200) });
    return rows.map((r) => ({ version: r.version, recorded_at: r.recordedAt }));
  }

  /** Bring one archived version back — RE-VALIDATED, because the registry may have moved on. */
  async restore(ownerGaii: string, filename: string, version: number, provenance?: WriteProvenance): Promise<WriteResult> {
    const rows = await this.storage.listMemoryHistory(ownerGaii, mosaicKey(filename), { limit: 200 });
    const hit = rows.find((r) => r.version === version);
    if (!hit) {
      throw new AppUiError('VERSION_NOT_FOUND', `No stored layout version ${version} for this app.`, 404);
    }
    let parsed: unknown;
    try {
      parsed = typeof hit.value === 'string' ? JSON.parse(hit.value) : hit.value;
    } catch {
      throw new AppUiError('VERSION_UNREADABLE', `Version ${version} is not readable JSON.`, 422);
    }
    return this.write(ownerGaii, filename, parsed, provenance);
  }

  /** Delete the stored layout; the app falls back to whatever its own code renders. */
  async remove(ownerGaii: string, filename: string): Promise<void> {
    await this.refuseIfManaged(ownerGaii, filename);
    await this.storage.deleteMemory(ownerGaii, mosaicKey(filename));
  }
}
