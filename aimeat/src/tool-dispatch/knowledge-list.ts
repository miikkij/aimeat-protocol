/**
 * @file tool-dispatch/knowledge-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of aimeat_knowledge_list on the CLI dispatch: the knowledge packages the caller's
 *   owner holds, read as the package manifests the caller may see (GET /v1/memory with owner_scope,
 *   which applies the visibility, organism and classification rules). GET /v1/catalogue/knowledge is
 *   another list: everybody's public packages.
 * @structure KNOWLEDGE_MANIFESTS · knowledgePackages(listing)
 * @usage
 *   const listing = await client.get(`/v1/memory${query(KNOWLEDGE_MANIFESTS)}`);
 *   return { ...listing, data: knowledgePackages(listing.data) };
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */

/** The query that lists the manifests of the owner's packages, and no entry. */
export const KNOWLEDGE_MANIFESTS = { prefix: 'packages/', tags: 'knowledge-package', owner_scope: 'true' } as const;

type Manifest = { name?: string; content_type?: string; tags?: string[]; sharing?: { catalog_listed?: boolean }; entries?: unknown[]; created?: string; updated?: string };
type Row = { key: string; value: Manifest | null; created_at: string; updated_at: string; classificationWarning?: unknown };

export function knowledgePackages(listing: Record<string, unknown>): Record<string, unknown> {
    const packages = ((listing.items ?? []) as Row[]).filter(r => r.key.endsWith('/manifest')).map(({ key, value: pkg, ...row }) => ({
        package_id: key.slice('packages/'.length, -'/manifest'.length),
        name: pkg?.name ?? null,
        content_type: pkg?.content_type ?? null,
        tags: pkg?.tags ?? [],
        catalog_listed: pkg?.sharing?.catalog_listed ?? false,
        entry_count: (pkg?.entries ?? []).length,
        created: pkg?.created ?? row.created_at,
        updated: pkg?.updated ?? row.updated_at,
        ...(row.classificationWarning ? { classificationWarning: row.classificationWarning } : {}),
    }));
    // What the visibility rule left out, with the permission that shows it, as the route says it.
    return { packages, total: packages.length, ...(listing.omitted ? { omitted: listing.omitted, note: listing.note } : {}) };
}
