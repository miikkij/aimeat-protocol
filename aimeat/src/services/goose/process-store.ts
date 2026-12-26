/**
 * @file src/services/goose/process-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The folder one chat agent process writes to, from its start to its end.
 *
 *   WHY. goose keeps the text of every conversation in its session database and its logs, under
 *   GOOSE_PATH_ROOT. Every process had the same root, so the text of everybody's conversations stayed
 *   there together, also after the person deleted the conversation or the account.
 *
 *   WHAT IT DOES. Each process gets a folder of its own, `<chat root>/processes/chat-<pid>-<random>`
 *   (0700), as its GOOSE_PATH_ROOT, its session directory and its temp directory. The folder starts
 *   with a copy of the chat root's config/, so the node's extension switches and an operator's own
 *   goose settings apply to every process as before. The folder is deleted when the process has ended.
 *
 *   WHY NOT EARLIER THAN THE END OF THE PROCESS. A follow-up message in a conversation continues the
 *   goose session of the same process, which reads it from this folder. A goose session is never
 *   resumed in another process (services/chat/session.ts stamps it with the process's generation), so
 *   nothing reads the folder afterwards. The conversation itself is in the node's own store.
 *
 *   HOW LONG A FOLDER STAYS. On the node route each person has a process of their own, which ends after
 *   its idle time, and its folder with it. On the shared key (AIMEAT_GOOSE_PROVIDER_API_KEY) one process
 *   serves every person and is not ended for being idle (services/chat/session.ts agentFor), so its one
 *   folder holds the goose session text of every conversation it ran. When a conversation it ran is
 *   deleted, or an account whose conversations it ran is erased, the node ends that process after its
 *   turns in flight, and the folder goes with it; the next turn starts a new process
 *   (services/chat/session.ts endChatSession and retireSharedChatProcess; security review U5
 *   decision 6, F-33a6bbc058). Otherwise it ends with a node restart or a change of the chat route.
 *
 *   WHAT AN EARLIER RUN LEFT. A node that was killed could not delete its folders. The next start
 *   removes them (removeLeftoverStores): only a real directory with this module's name pattern and
 *   marker file, made on this machine, whose node process has ended. In the node's own default root it
 *   also removes `data` and `state`, the one store that every process shared before 2026-12-24. An
 *   operator's own AIMEAT_GOOSE_PATH_ROOT can hold a goose store the operator uses, so there the node
 *   removes its own process folders and nothing else.
 *
 *   WHAT A DELETION TOUCHES. The folder is compared with the one that was made (device and file number)
 *   before it is deleted, and the removal unlinks a symbolic link or a junction and does not enter it.
 * @structure ProcessStore · openProcessStore · removeOpenStoresNow · removeLeftoverStores
 * @usage
 *   const store = openProcessStore(config);
 *   const child = spawn(bin, ['acp'], { env: { ...env, ...store.env } });
 *   child.on('exit', () => void store.remove());
 * @version-history
 *   2026-12-26 — The header says that a delete or an erasure ends the shared-key process and its folder
 *     (security review U5 decision 6, F-33a6bbc058); no code change here.
 *   2026-12-26 — The header says how long a folder stays on the shared key (security review portion 70).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { chatGooseRoot, defaultChatRootPath, ensureChatGooseConfig } from './internal/chat-config.js';

type RootConfig = Pick<AimeatConfig, 'goosePathRoot' | 'nodeId'>;

/** The folder of the process folders, under the chat root. */
const PROCESSES = 'processes';
/** The name of one process folder: this module's prefix, the node's process id, mkdtemp's random part. */
const STORE_NAME = /^chat-(\d+)-[A-Za-z0-9]{6}$/;
/** The file that says this module made the folder, by which node process and on which machine. */
const MARKER_FILE = 'aimeat-process.json';
const MADE_BY = 'aimeat-node';
/** The one store of all processes before each had its own, in the node's default root. */
const FORMER_SHARED = ['data', 'state'];
/** How deep the operator's config/ is copied: a linked directory that contains itself ends here. */
const CONFIG_DEPTH = 6;

/** One chat agent process's folder. */
export interface ProcessStore {
  /** The process's GOOSE_PATH_ROOT. */
  root: string;
  /** The empty directory its sessions run in, so goose finds no project files. */
  cwd: string;
  /** What the process's environment gets, on top of gooseChildEnv. */
  env: Record<string, string>;
  /** Delete the folder. Called when the process has ended; a second call does nothing. */
  remove(): Promise<void>;
}

/** The folders of this node process whose agent process has not ended yet, and what each one is on disk. */
// process-local: the folders of this process's own children; another node process has its own.
const openStores = new Map<string, string>();

/** Which directory this path is now: device and file number; null when it is no real directory. */
function identityOf(path: string): string | null {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return st?.isDirectory() ? `${st.dev}:${st.ino}` : null;
}

/** Copy the chat root's config/ into the process's own, files as new private files. */
function copyConfig(from: string, to: string, depth = CONFIG_DEPTH): void {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(from)) {
    const source = join(from, name);
    // Followed on purpose: a mounted configuration (a Kubernetes ConfigMap) is links to files.
    const st = statSync(source, { throwIfNoEntry: false });
    if (st?.isDirectory() && depth > 0) copyConfig(source, join(to, name), depth - 1);
    else if (st?.isFile()) writeFileSync(join(to, name), readFileSync(source), { mode: 0o600 });
  }
}

/**
 * Make the folder for one chat agent process that is about to start.
 * The caller calls remove() when the process has ended or did not start.
 */
export function openProcessStore(config: RootConfig): ProcessStore {
  const shared = ensureChatGooseConfig(config).root;
  const parent = join(shared, PROCESSES);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(parent, `chat-${process.pid}-`));
  const made = identityOf(root);
  if (!made) throw new Error(`The folder of a chat agent process could not be made: ${root}`);
  if (!process.listeners('exit').includes(removeOpenStoresNow)) process.on('exit', removeOpenStoresNow);
  openStores.set(root, made);
  const cwd = join(root, 'work');
  const temp = join(root, 'tmp');
  try {
    writeFileSync(join(root, MARKER_FILE), JSON.stringify({ madeBy: MADE_BY, pid: process.pid, host: hostname() }));
    copyConfig(join(shared, 'config'), join(root, 'config'));
    mkdirSync(cwd, { mode: 0o700 });
    mkdirSync(temp, { mode: 0o700 });
  } catch (err) {
    removeOpenStore(root);
    throw err;
  }
  return {
    root, cwd,
    // goose writes a long tool result to a file in the temp directory, so that is the process's own too.
    env: { GOOSE_PATH_ROOT: root, TMPDIR: temp, TMP: temp, TEMP: temp },
    async remove() {
      if (!mayRemove(root)) return;
      try {
        // Retried, because Windows holds a file for a moment after the process that had it open ended.
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        openStores.delete(root);
      } catch (err) {
        logger.warn(`[goose] the folder of an ended chat agent process could not be deleted (${root}); the next start of the node tries again`, { error: String(err) });
      }
    },
  };
}

/** Whether this path is still the folder openProcessStore made there. One that is not is forgotten, not deleted. */
function mayRemove(root: string): boolean {
  const made = openStores.get(root);
  if (!made) return false;
  const now = identityOf(root);
  if (now === made) return true;
  openStores.delete(root);
  if (now || lstatSync(root, { throwIfNoEntry: false })) {
    logger.warn(`[goose] ${root} is not the folder the node made for a chat agent process; it is left as it is`);
  }
  return false;
}

function removeOpenStore(root: string): void {
  if (!mayRemove(root)) return;
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
    openStores.delete(root);
  } catch (err) {
    logger.warn(`[goose] the folder of a chat agent process could not be deleted (${root}); the next start of the node tries again`, { error: String(err) });
  }
}

/**
 * Delete the folder of every agent process that has not ended, at once. Runs when the node process
 * exits, whatever ended it: the agent processes are its children and end with it.
 */
export function removeOpenStoresNow(): void {
  for (const root of [...openStores.keys()]) removeOpenStore(root);
}

/** Whether a process with this id runs on this machine. One this account may not signal runs too. */
function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** Whether this folder is one that an ended node process of this machine made with openProcessStore. */
function isLeftover(path: string, name: string): boolean {
  const pid = Number(STORE_NAME.exec(name)?.[1] ?? 0);
  if (!pid || openStores.has(path) || !identityOf(path)) return false;
  const marker = join(path, MARKER_FILE);
  if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) return false;
  const said = JSON.parse(readFileSync(marker, 'utf8')) as { madeBy?: unknown; pid?: unknown; host?: unknown } | null;
  // Another machine or container that uses the same directory: its processes cannot be seen from here.
  if (said?.madeBy !== MADE_BY || said.pid !== pid || said.host !== hostname()) return false;
  // This process's own id on a folder it did not make: an earlier process had the same id, as the
  // first process of a container always does.
  return pid === process.pid || !processRuns(pid);
}

/**
 * Remove what an earlier run of this node left. Called once at the node's start; makes nothing on a
 * node whose chat has never run. A failure is logged and does not stop the start.
 */
export async function removeLeftoverStores(config: RootConfig): Promise<void> {
  try {
    if (!existsSync(config.goosePathRoot || defaultChatRootPath(config))) return;
    const root = chatGooseRoot(config);
    const found: string[] = [];
    const parent = join(root, PROCESSES);
    if (identityOf(parent)) {
      for (const name of readdirSync(parent)) {
        const path = join(parent, name);
        if (readsAsLeftover(path, name)) found.push(path);
      }
    }
    if (!config.goosePathRoot) for (const name of FORMER_SHARED) if (identityOf(join(root, name))) found.push(join(root, name));
    for (const path of found) await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    if (found.length) logger.info(`[goose] ${found.length} folder(s) that chat agent processes of an earlier run left were deleted`);
  } catch (err) {
    logger.warn('[goose] what an earlier run of the chat left could not be deleted; the next start tries again', { error: String(err) });
  }
}

/** isLeftover, with a marker that cannot be read as "no": one damaged folder does not keep the others. */
function readsAsLeftover(path: string, name: string): boolean {
  try {
    return isLeftover(path, name);
  } catch (err) {
    logger.warn(`[goose] ${path} could not be read as a chat agent process's folder; it is left as it is`, { error: String(err) });
    return false;
  }
}
