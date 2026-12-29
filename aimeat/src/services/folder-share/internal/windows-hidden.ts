/**
 * @file src/services/folder-share/internal/windows-hidden.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which files and folders below a folder have the hidden attribute of Windows, for the walk
 *   of a shared folder (./scan.ts). Node reads no file attributes, so Windows PowerShell, a part of
 *   every Windows, lists them.
 *
 *   ONE PROCESS FOR ONE READING OF A FOLDER, however many files it has. It walks as scan.ts does: it does
 *   not go into a hidden folder and follows no link. Measured 2026-12-29: about half a second for a
 *   folder of 5 000 files, about a second for 100 000.
 *
 *   THE FOLDER'S PATH IS NO PART OF THE COMMAND. It goes in an environment variable, so no character of a
 *   name is read as a command. It has the prefix of a long path, because Windows PowerShell reads no path
 *   past 260 characters without it. The process gets that variable and the few it needs to start, and
 *   none of this server's own settings.
 *
 *   WHEN THE ATTRIBUTE CANNOT BE READ the answer is that nothing is hidden, so the ordinary files stay
 *   shared (Jouni, 2026-12-29), and the reason is logged once for each process. An answer that ends early
 *   counts as unread: the last line says that the whole folder was read.
 * @structure hiddenOnWindows(root, opts)
 * @usage const hidden = await hiddenOnWindows(root); if (hidden.has('letters/diary.txt')) …
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, G-6).
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { logger } from '../../../utils/logger.js';

/** Long enough for a folder of millions of files on a slow disk. */
const TIMEOUT_MS = 180_000;
const OUTPUT_MAX = 256 * 1024 * 1024;
/** The last line of a whole answer. A path of the list begins with a separator, so it is never one. */
const DONE = 'done';

// 2 is Hidden, 16 is Directory and 1024 is ReparsePoint (a link) in System.IO.FileAttributes.
const LIST = `
$ErrorActionPreference = 'Stop'
$out = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding($false)))
$todo = New-Object Collections.Stack
$todo.Push('')
while ($todo.Count) {
  $at = $todo.Pop()
  try { $inside = (New-Object IO.DirectoryInfo($env:HIDDEN_WALK_ROOT + $at)).GetFileSystemInfos() } catch { if ($at) { continue }; throw }
  foreach ($e in $inside) {
    $p = $at + '\\' + $e.Name
    $a = [int]$e.Attributes
    if ($a -band 2) { $out.Write($p + [char]10) } elseif (($a -band 1040) -eq 16) { $todo.Push($p) }
  }
}
$out.Write('${DONE}')
$out.Flush()`;

// process-local: the reason is logged once for each process; the walks after it do the same without a line.
let said = false;

const systemRoot = (): string => process.env.SystemRoot ?? 'C:\\Windows';

function listHidden(program: string, root: string): Promise<string> {
  const env: NodeJS.ProcessEnv = { HIDDEN_WALK_ROOT: path.toNamespacedPath(root), SystemRoot: systemRoot(), windir: systemRoot() };
  for (const name of ['TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA']) if (process.env[name]) env[name] = process.env[name];
  return new Promise((resolve, reject) => {
    const child = execFile(program, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', LIST],
      { env, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: OUTPUT_MAX, encoding: 'utf8' },
      (err, stdout, stderr) => { if (err) reject(new Error(`${err.message.split('\n')[0]!.slice(0, 200)} ${stderr.slice(0, 500)}`.trim())); else resolve(stdout); });
    child.stdin?.end();
  });
}

/**
 * The files and folders below `root` that Windows marks hidden, by their path in the folder with parts
 * joined with `/`. What is inside a hidden folder is not named. Empty on another system. `opts` are for a test.
 */
export async function hiddenOnWindows(
  root: string, { platform = process.platform as string, program = path.win32.join(systemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') } = {},
): Promise<ReadonlySet<string>> {
  if (platform !== 'win32') return new Set();
  try {
    const lines = (await listHidden(program, root)).split('\n');
    if (lines.pop() !== DONE) throw new Error('The list of hidden files ended early.');
    return new Set(lines.map(l => l.slice(1).replaceAll('\\', '/')));
  } catch (err) {
    if (!said) logger.warn('folder-share: the hidden attribute of Windows could not be read, so files and folders with it are shared as the others are', { error: String(err) });
    said = true;
    return new Set();
  }
}
