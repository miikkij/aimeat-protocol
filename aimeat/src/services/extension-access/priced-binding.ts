/**
 * @file src/services/extension-access/priced-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is this raw extension action the thing a PRICED app-tool actually sells? If it is,
 *   the raw door onto it must not be free — otherwise every priced app on the node has a bypass
 *   sitting beside its own front door, and the buyer who paid is the only one who paid.
 *
 *   Measured on aimeat.io on 2026-07-27: `nuotta.html/search` sold `ext:kaiku-signals:search` for
 *   0.01 EUR while any signed-in principal could POST `/v1/ext/kaiku-signals/search` and get the
 *   identical answer for nothing. The paywall was not broken — it was inert, because that action
 *   declared no `commercial` block. Nothing about that was specific to one app: the same shape is
 *   available to every owner who binds an extension action into a priced tool, which is the
 *   documented way to build one.
 *
 *   So the rule is a NODE rule, not a per-extension switch an owner has to remember: an action that
 *   backs a priced app-tool is charged on that app-tool's own coordinate, whichever door it is
 *   reached through. A contract holder pays once, at the price they agreed; everyone else gets 402
 *   pointing at the listing they can contract.
 *
 *   Only the extension's OWN owner is consulted. `action_id` names a capability, and a capability
 *   reference resolves inside its owner's namespace — a stranger cannot bind someone else's
 *   extension into their manifest and start charging for it. Scanning one owner also keeps this
 *   bounded on a hot path; the answer is cached, and the manifest that decides it changes only when
 *   its owner republishes.
 *   ONE action can back SEVERAL priced tools — the same capability sold under two names, or the
 *   same app-tool priced in a second app. So this answers with the whole set, and the caller
 *   settles whichever of them the caller actually contracted; picking the first match would charge
 *   a customer against a product they never bought.
 * @structure pricedAppToolsFor(storage, ownerGhii, extName, actionId) → PricedBinding[]
 * @usage const sold = await pricedAppToolsFor(storage, `${owner}@${config.nodeId}`, ext.name, action.id);
 * @version-history
 *   v1.1.1 — 2026-11-04 — Moved unchanged from routes/extensions/ with the paywall (codebase analysis
 *     2026-11-03, item D-f).
 *   v1.1.0 — 2026-10-25 — A tool the owner bound to their own namespaced extension by its short name
 *     (`ext:weather:run` for `alice/weather`) sells that action too, so the raw route charges as the
 *     tool does (owner namespaces wish, secaudit2026oct22).
 *   v1.0.0 — 2026-07-27 — Initial: close the free raw door onto every priced app-tool on the node.
 *   v1.1.0 — 2026-10-11 — A tool counts when it is offered (a money price or a pacing amount), not only
 *     when it has a money price: a free tool with pacing is paced on the raw route too.
 *   v1.2.0 — 2026-10-17 — Each binding says whether it has a money price and its pacing amount, so the
 *     paywall asks for a contract only for a money price and paces a free tool. v1.1.0 meant that, and
 *     the paywall answered every offered tool with 402: Heidi could not acknowledge a test in the
 *     Kehitysputki app, whose free tools carry only a pacing amount (Jouni: a free app tool
 *     needs no contract).
 *   v1.3.0 — 2026-12-16 — Each binding carries the tool's `lockedInput`, so the raw route that settles
 *     a contract on it runs the action with the input that product fixes (paywall.ts 3.5). The cached
 *     list is dropped by the memory write that changes a manifest, not only by its 60 s TTL.
 *   2026-12-17 — A tool whose `action_id` is a capability id sells the action that capability's
 *     `source.ref` names, as the app-tool route and the paywall's coveringPass read it, so the raw
 *     route charges it too (security review portion 27, F-d7e220726f).
 */
import type { Storage } from '../../storage/interface.js';
import { AppToolsDocSchema, isToolOffered, isToolPriced, toolTollMorsels } from '../../models/app-tool-schemas.js';
import { cached, TTL } from '../cache.js';
import { logger } from '../../utils/logger.js';
import { shortNameOf, findBackingCapability } from '../component/address.js';
import { localAccountName } from '../../utils/gaii.js';

/** The app-tool an extension action is sold as. */
export interface PricedBinding {
  /** App id — a filename with its extension, e.g. `nuotta.html`. */
  appId: string;
  /** Tool name within that app's manifest. */
  tool: string;
  /** The tool has a money price: the raw route asks for a contract. Without one it is a free product. */
  money: boolean;
  /** The tool's pacing amount in morsels (0 when none): what a call to a free product is paced at. */
  tollMorsels: number;
  /** The fields the tool fixes (its manifest's `lockedInput`): what makes it a different product from a tool on the same action. */
  lockedInput?: Record<string, unknown>;
}

const APP_TOOLS_PREFIX = 'apps.';
const APP_TOOLS_SUFFIX = '.tools';


/**
 * Every priced app-tool that sells this extension action. Empty is the common answer and means
 * the action stays as free or as commercial as its own manifest says.
 *
 * A read failure returns empty — the action then falls through to its declared terms. That is the
 * safe direction for availability and the unsafe one for revenue, so it is logged loudly rather
 * than swallowed: a storage hiccup must be visible as a hiccup, not as a quiet free hour.
 */
export async function pricedAppToolsFor(
  storage: Storage, ownerGhii: string, extName: string, actionId: string,
): Promise<PricedBinding[]> {
  const binding = `ext:${extName}:${actionId}`;
  // The owner's own manifests may name their own namespaced extension by its short name: that binding
  // sells the same action (services/component/address.ts findBackingCapability reads it so).
  const bindings = new Set([binding, `ext:${shortNameOf(extName)}:${actionId}`]);
  try {
    return await cached(`pricedbinding:${ownerGhii}:${binding}`, TTL.dashboard, async () => {
      // The manifests live in the owner's own memory namespace under `apps.{appId}.tools`, keyed by
      // GHII — the caller resolves that, because only it knows the node id.
      const records = await storage.listMemory(ownerGhii, { prefix: APP_TOOLS_PREFIX });
      const out: PricedBinding[] = [];
      const ownerName = localAccountName(ownerGhii) ?? '';
      // `action_id` is a capability id, and a capability may be registered under any id: the tool
      // binds this action when the capability it names has this action as its source, the reading
      // the app-tool route runs (findBackingCapability) and the paywall's coveringPass accepts. Until
      // 2026-12-17 only the literal ids matched here, so a tool bound by a capability id left the raw
      // route free (F-d7e220726f). One read per distinct id, offered tools only.
      const capabilityRefs = new Map<string, Promise<string | undefined>>();
      const sellsThisAction = async (actionIdOfTool: string): Promise<boolean> => {
        if (bindings.has(actionIdOfTool)) return true;
        if (!capabilityRefs.has(actionIdOfTool)) {
          // A binding that cannot be read (a bare name two accounts hold) sells nothing here, and the
          // owner's other tools are still read: one bad row must not make the whole answer empty.
          capabilityRefs.set(actionIdOfTool, findBackingCapability(storage, actionIdOfTool, ownerName)
            .then(c => c?.source?.ref, (err: unknown) => {
              logger.warn('priced-binding: a tool binding could not be read', { ownerGhii, actionId: actionIdOfTool, error: String(err) });
              return undefined;
            }));
        }
        const ref = await capabilityRefs.get(actionIdOfTool);
        return !!ref && bindings.has(ref);
      };
      for (const rec of records) {
        if (!rec.key.endsWith(APP_TOOLS_SUFFIX)) continue;
        const parsed = AppToolsDocSchema.safeParse(rec.value);
        if (!parsed.success) continue;
        const appId = rec.key.slice(APP_TOOLS_PREFIX.length, -APP_TOOLS_SUFFIX.length);
        for (const t of parsed.data.tools) {
          // Offered = a money price or a pacing amount: a free tool with pacing is still a product, so
          // its action is not free through the raw route either.
          if (t.action_id && isToolOffered(t) && await sellsThisAction(t.action_id)) {
            out.push({ appId, tool: t.name, money: isToolPriced(t), tollMorsels: toolTollMorsels(t),
              ...(t.lockedInput ? { lockedInput: t.lockedInput } : {}) });
          }
        }
      }
      // Stable order, so an ambiguous binding resolves the same way on every node and every call
      // rather than following whatever order the store happened to return.
      return out.sort((a, b) => (a.appId + '/' + a.tool).localeCompare(b.appId + '/' + b.tool));
      // `domain:memory` and `owner:<name>:memory` are the tags a memory write fires (public, and the
      // owner's own), so a manifest the owner reprices reaches this route at once and not after the
      // 60 s TTL: until 2026-12-16 a newly priced tool's action stayed free here for up to a minute.
    }, [`apptools:${ownerGhii}`, 'domain:memory', ...(localAccountName(ownerGhii) ? [`owner:${localAccountName(ownerGhii)}:memory`] : [])]);
  } catch (err) {
    logger.warn('priced-binding lookup failed; the raw action falls back to its own declared terms', {
      ownerGhii, binding, error: String(err),
    });
    return [];
  }
}
