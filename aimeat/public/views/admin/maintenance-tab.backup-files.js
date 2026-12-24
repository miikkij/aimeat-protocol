/**
 * @file public/views/admin/maintenance-tab.backup-files.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A backup file on its way between the server and the operator's computer: the download
 *   behind a password, straight to disk where the browser can do that, and the upload in the parts the
 *   server asks for. A backup can be many gigabytes, so neither holds the file in memory when it can
 *   be avoided.
 * @structure downloadBackupFile · uploadBackupFile · kindOfFile
 * @usage await downloadBackupFile(backup, password); const id = await uploadBackupFile(file, onPart);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { getSession } from '/js/services/auth.js';
import { startBackupUpload, sendBackupPart, finishBackupUpload } from '/js/services/admin.js';
import { downloadBlob } from '/js/utils.js';

const MAGIC = 'AIMEAT-NODE-BACKUP';

/** 'backup' for a file of the whole server, 'json' for the file this page gave before 2026-12-24, else 'other'. */
export async function kindOfFile(file) {
  const start = await file.slice(0, 64).text();
  if (start.startsWith(MAGIC)) return 'backup';
  return start.trimStart().startsWith('{') ? 'json' : 'other';
}

/**
 * Save one backup on this computer. Answers false when the person closed the browser's save window.
 * The save window is asked first, because the browser opens it only right after a press.
 */
export async function downloadBackupFile(backup, password) {
  let target = null;
  // TypeScript's browser types do not have it, because only some browsers do.
  const win = /** @type {any} */ (window);
  if (typeof win.showSaveFilePicker === 'function') {
    try { target = await win.showSaveFilePicker({ suggestedName: backup.id }); } catch (err) {
      if (err.name === 'AbortError') return false;
      // The browser has the window and does not allow it here: the ordinary download follows.
      console.warn('maintenance: no save window, using the ordinary download', err);
    }
  }
  const resp = await fetch(`/v1/admin/backups/${encodeURIComponent(backup.id)}/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getSession()?.jwt}` },
    body: JSON.stringify(password ? { password } : {}),
  });
  if (!resp.ok) {
    const answer = await resp.json();
    throw Object.assign(new Error(answer?.error?.message || String(resp.status)), { code: answer?.error?.code });
  }
  if (target) await resp.body.pipeTo(await target.createWritable());
  else downloadBlob(await resp.blob(), backup.id);
  return true;
}

/** Send a backup to the server part by part. `onPart(share)` gets 0…1. Answers the backup's id there. */
export async function uploadBackupFile(file, onPart) {
  const { upload_id: id, part_bytes: size } = (await startBackupUpload()).data;
  for (let at = 0; at < file.size; at += size) {
    await sendBackupPart(id, at, file.slice(at, at + size));
    onPart(Math.min(1, (at + size) / file.size));
  }
  return (await finishBackupUpload(id)).data.id;
}
