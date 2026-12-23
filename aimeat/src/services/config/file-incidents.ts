/**
 * @file src/services/config/file-incidents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Security page entry for a config file that the node could not read at start: the one
 *   named with --config, or an aimeat.ini or aimeat.json in the working folder. The node starts without
 *   it, so every setting in it runs its default; the operator learns of it here and from the log. One
 *   open incident per file and reason, and it closes by itself at the first start that reads the file
 *   or finds it gone. The reason never quotes the file, which can hold secrets.
 * @structure CONFIG_FILE_INCIDENT_TYPE · settleFileIncidentsAtStart()
 * @usage await settleFileIncidentsAtStart(storage, config, loaded.unreadFiles);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, F-a16d8ed388).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import type { UnreadConfigFile } from './loader.js';
import {
  recordSecurityIncident, resolveSecurityIncident, securityIncidentsOfType, securityOwner, type SecurityIncidentValue,
} from '../security-incident.js';

export const CONFIG_FILE_INCIDENT_TYPE = 'config_file';

/** Open an incident for each unread file that has none open for the same reason, and close the others. Never throws. */
export async function settleFileIncidentsAtStart(
  storage: Storage, config: AimeatConfig, unread: readonly UnreadConfigFile[],
): Promise<void> {
  try {
    const open = (await securityIncidentsOfType(storage, config, CONFIG_FILE_INCIDENT_TYPE))
      .map(r => r.value as SecurityIncidentValue).filter(i => i.status === 'open');
    const names = (i: SecurityIncidentValue, f: UnreadConfigFile): boolean =>
      i.params?.file === f.path && i.params.reason === f.problem;
    let changed = false;
    for (const incident of open) {
      if (unread.some(f => names(incident, f))) continue;
      await resolveSecurityIncident(storage, config, incident.id);
      changed = true;
    }
    for (const f of unread) {
      if (open.some(i => names(i, f))) continue;
      const out = await recordSecurityIncident(storage, config, {
        type: CONFIG_FILE_INCIDENT_TYPE, code: 'CONFIG_FILE_NOT_READ', actorGhii: securityOwner(config.nodeId), source: 'start',
        detail: `The node started without the settings in ${f.path}, because ${f.problem}. Each of them runs its default or the value `
          + 'the environment gives. Correct the file or the path given with --config, and restart the node; this incident closes by itself at that start.',
        params: { file: f.path, reason: f.problem },
      });
      changed = changed || out.recorded;
    }
    if (changed) emitChange('security');
  } catch (err) {
    logger.warn('settleFileIncidentsAtStart: the Security page entry for a config file is best-effort', { error: String(err) });
  }
}
