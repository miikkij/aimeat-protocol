/**
 * @file services/packages/compose/package-list-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package as a list answers it: every field, its components without `content`. The
 *   content of one package is GET /v1/packages/:groupId, of one version GET .../versions/:version. The
 *   storage read of a list leaves the content out already (storage/package-list-projection.ts); here
 *   the empty field goes too, so a reader does not take a part for an empty one.
 * @structure PackageListRow · packageListRow(pkg) · packageListRows(packages, lang)
 * @usage res.json(success(nodeId, { packages: packageListRows(result.packages, lang), total }));
 * @version-history
 *   2026-12-26 — Initial (security review portion 63, F-a0f1331112): GET /v1/packages, the versions
 *     list and the Packages page answer rows without component content.
 */
import type { PackageComponent, PackageRecord } from '../../../storage/interface.js';
import type { Locale } from '../../../i18n.js';
import { placesOfComponents, type BundlePlace } from '../../install-set/set-examples.js';

export type PackageListRow = Omit<PackageRecord, 'components'> & { components: Array<Omit<PackageComponent, 'content'>>; places?: BundlePlace[] };

/** One package without its components' content. */
export function packageListRow(pkg: PackageRecord): PackageListRow {
    return { ...pkg, components: pkg.components.map(({ content: _content, ...part }) => part) };
}

/** The rows of a list, each with the shared places and workspaces its install makes, in the reader's language. */
export function packageListRows(packages: PackageRecord[], lang: Locale): PackageListRow[] {
    return packages.map(p => {
        const places = placesOfComponents(p.components, lang);
        return places.length ? { ...packageListRow(p), places } : packageListRow(p);
    });
}
