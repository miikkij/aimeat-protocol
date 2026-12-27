/**
 * @file src/storage/package-list-projection.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a package read `withoutContent` holds, the same on both providers. The SELECT of
 *   each provider builds it (methods/packages.ts), so the content of a component never leaves the
 *   database for a list: a package holds up to `packageMaxSizeMb` of it, and a list has up to 200 rows
 *   (GET /v1/packages) or 500 (the catalogue).
 *
 *   WHAT A ROW KEEPS. Every field of the package and of its components, with these differences:
 *   - a component's `content` is '' (the content is read with getPackage, getPackageByGroupAndVersion);
 *   - the install bundle of a set (a `memory` component with the bundle spec) keeps its content, because
 *     a list names the packages and the places the set makes. One larger than `bundle` is replaced by
 *     `BUNDLE_LEFT_OUT`, which still says that the package is a set and does not parse as one;
 *   - a component's `meta` larger than `meta` keeps the app's name, icon and version only;
 *   - a description or a changelog is cut at `text`, a category and a component's id and label at
 *     `label`; a manifest over `manifest`, and tags or a component's dependencies over `tags`, are
 *     left out. No check limits these fields when a package is written.
 * @structure PACKAGE_LIST_LIMITS · BUNDLE_SPEC_TEXT · BUNDLE_LEFT_OUT · listedComponents(raw)
 * @usage const components = listedComponents(JSON.parse(row.components));
 * @version-history
 *   2026-12-26 — Initial (security review portion 63, F-a0f1331112).
 */
import type { PackageComponent } from './interface.js';

/** Characters a listed package keeps of each field; far above what the composer and the seeds write. */
export const PACKAGE_LIST_LIMITS = {
  text: 10_000,
  label: 500,
  tags: 20_000,
  manifest: 128 * 1024,
  meta: 64 * 1024,
  bundle: 512 * 1024,
} as const;

/** The spec word an install bundle's JSON carries (services/install-set/set-spec.ts BUNDLE_SPEC). */
export const BUNDLE_SPEC_TEXT = 'aimeat.install-bundle/1';

/** In place of a bundle over the limit: a bundle by its spec, and no more. */
export const BUNDLE_LEFT_OUT = JSON.stringify({ spec: BUNDLE_SPEC_TEXT, left_out: true });

/** The components as a provider's SELECT built them: a field the stored component does not have is null there. */
export function listedComponents(raw: unknown): PackageComponent[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(c => Object.fromEntries(
    Object.entries(c as Record<string, unknown>).filter(([, v]) => v !== null),
  ) as unknown as PackageComponent);
}
