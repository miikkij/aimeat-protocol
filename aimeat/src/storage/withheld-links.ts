/**
 * @file src/storage/withheld-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the public test of a provenance record leaves out, for the SQL of both providers
 *   (methods/ai-provenance.ts, "publicly linked"). A record is public while a public item points at it, so
 *   the lists name the ITEMS nobody else may read: those of closed accounts and those a moderator decided
 *   against. A record that an open item of another account also points at stays public.
 * @structure withheldLinks
 * @usage const off = withheldLinks(); if (off.accounts.length) { ... }
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import { currentNodeId } from '../utils/gaii.js';
import { withheldApps, withheldForSql } from './withheld-state.js';

/** The lists, each empty on a node that hides nobody. */
export interface WithheldLinks {
  /** What stands after the `#` in every identity of a closed account. */
  accounts: string[];
  /** The bare names of the closed accounts, for an app's owner column. */
  owners: string[];
  /** Decided apps, "owner/filename". */
  apps: string[];
  /** Decided memory records, "identity::key". */
  memory: string[];
  /** Decided board posts, by id. */
  posts: string[];
  /** The icon and the screenshot of a decided app, "account::key" (services/stored-files/withheld-file.ts). */
  files: string[];
  /** Decided provenance records, by id. */
  records: string[];
}

export function withheldLinks(): WithheldLinks {
  const node = currentNodeId();
  const { owners, apps } = withheldApps();
  const files = apps.flatMap(app => {
    const cut = app.indexOf('/');
    const owner = app.slice(0, cut), filename = app.slice(cut + 1);
    const accounts = node ? [owner, `${owner}@${node}`] : [owner];
    return accounts.flatMap(a => [`${a}::apps/icons/${filename}`, `${a}::apps/screenshots/${filename}`]);
  });
  return {
    accounts: withheldForSql().accounts, owners, apps, files,
    memory: withheldForSql('memory').ids, posts: withheldForSql('board_post').ids, records: withheldForSql('ai_provenance').ids,
  };
}
