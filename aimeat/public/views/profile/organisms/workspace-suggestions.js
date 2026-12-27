/**
 * @file public/views/profile/organisms/workspace-suggestions.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The members' suggestions that wait in one workspace (a space, the sections), for the
 *   workspace cover's "Suggestions" row: read once when the workspace opens and again on the
 *   existing `organisms` live event, never on a timer, and decided on the row by whoever may
 *   (`can_decide`). The same suggestions reach the creator and the admins as a notification.
 * @structure useWorkspaceSuggestions(orgId, wsId, showToast)
 * @usage const { suggestions, decideSuggestion } = useWorkspaceSuggestions(orgId, wsId, showToast);
 * @version-history
 *   v1.1.1 -- 2026-12-27 -- The list is read again also while events keep coming (js/paced-reload.js).
 *   v1.1.0 -- 2026-12-13 -- A decision names the revision the row showed; after a refusal the list
 *     is read again, so a suggestion the member changed shows as it is now; a refusal shows as an
 *     error, not in the success style.
 *   v1.0.0 -- 2026-11-27 -- Initial: the cover says how many suggestions wait and decides them in place.
 */
import { useState, useEffect, useCallback } from 'preact/hooks';
import { onLiveUpdate } from '/lib/live-updates.js';
import { pacedReload } from '/js/paced-reload.js';
import { t } from '/js/i18n.js';
import * as orgService from '/js/services/organisms.js';
import { swallowed } from '/js/swallowed.js';

export function useWorkspaceSuggestions(orgId, wsId, showToast) {
  const [suggestions, setSuggestions] = useState([]);
  const load = useCallback(() => orgService.listSuggestions(orgId, wsId, 'pending')
    .then(list => setSuggestions(Array.isArray(list) ? list : []))
    .catch(err => { swallowed('workspace-suggestions: load', err); }), [orgId, wsId]);
  useEffect(() => {
    load();
    const reload = pacedReload(load, { waitMs: 1500, pauseMs: 3000 });
    const off = onLiveUpdate(['organisms'], reload.soon);
    return () => { reload.stop(); off(); };
  }, [load]);
  const decideSuggestion = useCallback(async (id, decision, revision) => {
    try {
      await orgService.decideSuggestion(orgId, id, decision, undefined, revision);
      showToast?.(decision === 'approve' ? t('organisms.approved') : t('organisms.ws.row.declined'));
      await load();
    } catch (e) {
      showToast?.((e && e.message) || t('organisms.ws.row.decideFailed'), 'error');
      // A suggestion the member changed since the page read it shows again as it is now.
      await load();
    }
  }, [orgId, load, showToast]);
  return { suggestions, decideSuggestion };
}
