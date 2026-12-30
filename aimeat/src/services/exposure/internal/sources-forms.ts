/**
 * @file src/services/exposure/internal/sources-forms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The exposure report's source for the public intake forms of the person's workspaces: an
 *   address anyone who has it may write to, and whose title and field names anyone reads there.
 *
 *   WHO SEES A FORM HERE is who can switch it off: a person who manages the workspace (its creator, and
 *   the organism's creator, owners and admins) and whose account defined the form, or any of those
 *   managers when the organism holds it (intake/form-define.ts mayDefineAgain). The copy that counts
 *   is read (services/place/meta-read.ts), as the public address reads it. A form that is switched off,
 *   or kept from its visitors, is not open and is not listed.
 *
 *   The level is always `link`: no list of the node names a form, so a visitor needs the address.
 * @structure intakeFormSource
 * @usage import { intakeFormSource } from './sources-forms.js';
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (Jouni, 2026-12-30).
 */
import { workspaceRegistrations } from '../../place/meta-read.js';
import { isOrganismOwner } from '../../place/owners.js';
import { formWithheld } from '../../intake/form-owner.js';
import { formsOfWorkspace, mayDefineAgain } from '../../intake/form-define.js';
import { workspaceTarget } from '../../classification/containers.js';
import { closeAs, type ExposureFound, type ExposureSource } from '../../classification/exposure-types.js';
import { organismsOf } from './sources-places.js';

const enc = encodeURIComponent;

export const intakeFormSource: ExposureSource = {
  kind: 'intake_form',
  async list(ctx, ownerName, ownerGhii) {
    const out: ExposureFound[] = [];
    for (const { org, role } of await organismsOf(ctx, ownerName, ownerGhii)) {
      const manager = role === 'creator' || role === 'admin' || isOrganismOwner(org, ownerName);
      const regs = await ctx.memo(`regs:${org.id}`, () => workspaceRegistrations(ctx.storage, org.id));
      for (const [ws, reg] of regs) {
        if (!manager && reg.creator !== ownerName) continue;
        for (const form of await ctx.memo(`forms:${org.id}/${ws}`, async () => {
          const open = (await formsOfWorkspace(ctx, org.id, ws)).filter(f => f.enabled);
          const withheld = await Promise.all(open.map(f => formWithheld(ctx.storage, org.id, f)));
          return open.filter((_, i) => !withheld[i]);
        })) {
          if (!mayDefineAgain(form, org.id, { principal: ownerGhii, ownerGhii, kind: 'owner' })) continue;
          const route = `DELETE /v1/intake/forms?organism_id=${enc(org.id)}&ws=${enc(ws)}&form_id=${enc(form.formId)}`;
          out.push({
            kind: 'intake_form', id: `${org.id}/${ws}/${form.formId}`,
            title: `${org.name} / ${reg.entry.name || ws}: ${form.title || form.formId}`, level: 'link',
            url: `${ctx.base}/v1/intake/${enc(org.id)}/${enc(ws)}/${enc(form.formId)}`,
            content: workspaceTarget(org.id, ws),
            how_to_close: `Switch it off with aimeat_intake_form_define (the same form_id "${form.formId}" and its settings, enabled false), or remove it with ${route}.`,
            close: closeAs('intake-form', { tool: 'aimeat_intake_form_define', id: form.formId, route }),
          });
        }
      }
    }
    return out;
  },
};
