/**
 * @file src/services/node/internal/update-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The prompt an operator copies from the new-version dialog into Claude Code or Codex,
 *   which then updates the node. Built on the node, so the dialog and the aimeat_admin_node_update
 *   MCP tool hand out the same text.
 *
 *   IT CARRIES WHAT THE NODE KNOWS AND THE AI CANNOT SEE: the running and the new version, the
 *   address, where the package sits and where the node was started from, and the node's own guess
 *   at how it was installed. The AI checks the guess against the machine, because a guess from a
 *   path is a lead: a clone run through `npm link` looks like an npm install from inside.
 *
 *   ONE PATH PER INSTALL THAT README.md DESCRIBES (npm, npx, from source, Docker, the desktop app),
 *   and one sentence for everything else. The MCP connection is used to confirm the result when the
 *   AI has one; the update itself needs a shell on the machine and nothing more.
 *
 *   Written to docs/coding-guidelines/prompt-writing.md: every instruction says what to do.
 * @structure InstallMethod · UpdatePromptInput · asReleaseDate() · buildNodeUpdatePrompt()
 * @usage const prompt = buildNodeUpdatePrompt({ current, latest, releasedAt, baseUrl, install, storage });
 * @version-history
 *   v1.1.2 — 2026-12-24 — asReleaseDate(): the release date is written only when it is a real date, else
 *     the sentence has none (security review, item 49.6).
 *   v1.1.1 -- 2026-11-01 -- The PostgreSQL backup step names DATABASE_URL, the variable config.ts reads;
 *     it named AIMEAT_DATABASE_URL, which no node reads, so an AI following it found nothing to dump.
 *   v1.1.0 — 2026-10-10 — The backup step names the node key file and the keys set outside `.env`:
 *     the identity key's database copy is encrypted since the 2026-10-09 secrets audit.
 *   v1.0.0 — 2026-09-30 — Initial.
 */

export type InstallMethod = 'npm' | 'npx' | 'source' | 'docker' | 'desktop' | 'unknown';

export interface UpdatePromptInput {
  current: string;
  latest: string;
  releasedAt: string | null;
  baseUrl: string;
  install: { method: InstallMethod; packageDir: string | null; workingDir: string };
  /** The storage backend, so the backup step names the right thing to copy. */
  storage: string;
  sqlitePath: string;
}

const METHOD_LABEL: Record<InstallMethod, string> = {
  npm: 'an npm install of the `aimeat` package',
  npx: 'run with npx',
  source: 'a git clone of github.com/miikkij/aimeat-protocol, run from source',
  docker: 'inside a Docker container',
  desktop: 'the AIMEAT Personal Node desktop app',
  unknown: 'could not be told from its files',
};

/**
 * The keys a backup must carry beside the data. The node's identity key is kept encrypted in the
 * database since 2026-10-09, so the database alone no longer restores it, and every stored secret is
 * encrypted with the data key.
 */
const KEYS_TOO = ' Also copy the node key file `~/.aimeat/nodes/<node id>/node-key.json` (or the path AIMEAT_NODE_KEY_PATH names). '
  + 'If AIMEAT_ENCRYPTION_KEY, AIMEAT_TOTP_ENCRYPTION_KEY or AIMEAT_KEY_PASSPHRASE are set outside `.env` (Docker, systemd), copy them from there too, '
  + 'and do not change any of them during the update: a changed key leaves the stored secrets unreadable.';

function backupStep(input: UpdatePromptInput): string {
  if (input.storage === 'sqlite') {
    return `Make a backup first: copy the SQLite database file (\`${input.sqlitePath}\`, relative to the working directory) and the \`.env\` file to a safe place, and tell me where they are.${KEYS_TOO}`;
  }
  if (input.storage === 'postgres-kysely') {
    return `Make a backup first: take a \`pg_dump\` of the PostgreSQL database that DATABASE_URL in the \`.env\` names, copy the \`.env\` file to a safe place, and tell me where they are.${KEYS_TOO}`;
  }
  return `Make a backup first: copy the \`.env\` file to a safe place and tell me where it is. This node keeps its data in memory, so a restart starts it empty.${KEYS_TOO}`;
}

/** An ISO 8601 date, with or without its time, and nothing around it: what a package registry publishes. */
const ISO_DATE_RE = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The registry's release date when it is one, otherwise null. The text comes from another server and goes
 * into a prompt an AI follows, so it is taken only as a date that exists, as the version is taken only as
 * a semantic version (security review, item 49.6).
 */
export function asReleaseDate(value: unknown): string | null {
  const day = typeof value === 'string' ? ISO_DATE_RE.exec(value)?.[1] : undefined;
  if (!day || Number.isNaN(Date.parse(value as string))) return null;
  // Date.parse moves a day the month does not have to the next month, so the day is compared back.
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day ? value as string : null;
}

export function buildNodeUpdatePrompt(input: UpdatePromptInput): string {
  const { current, latest, baseUrl, install } = input;
  const releasedAt = asReleaseDate(input.releasedAt);
  const released = releasedAt ? ` (released ${releasedAt.slice(0, 10)})` : '';
  const base = baseUrl.replace(/\/+$/, '');
  return [
    `Update my AIMEAT node from version ${current} to ${latest}, the newest version on npm${released}.`,
    '',
    'What the node says about itself:',
    `- Address: ${base}`,
    `- Running version: ${current}`,
    `- Installed as: ${METHOD_LABEL[install.method]} (the node guessed this from where its files are; confirm it on the machine)`,
    `- Package directory: ${install.packageDir ?? 'unknown'}`,
    `- Working directory, where it was started and where its .env and data are: ${install.workingDir}`,
    `- Storage: ${input.storage}`,
    '',
    'Do this, in order:',
    '1. Find out how this node is installed and how it is started: look at the package directory, the working directory, and the process, service or container that runs it. When the answer is unclear, ask me before you go on.',
    `2. ${backupStep(input)}`,
    '3. Tell me that the node goes down for the update, and wait for my go-ahead. People who use it lose their connection while it restarts.',
    '4. Update it the way it was installed:',
    `   - npm install: \`npm install -g aimeat@${latest}\` for a global install, or \`npm install aimeat@${latest}\` in the project that depends on it.`,
    `   - npx: start it from the working directory as \`npx aimeat@${latest} start\`, with the version named, so npx fetches the new one and leaves its cached copy behind.`,
    '   - From source: `git pull` on the main branch, then in the `aimeat/` directory `pnpm install`, and `pnpm build` when the node runs from `dist/` (`pnpm start`).',
    '   - Docker: `git pull` in the clone, then in `aimeat/` run `docker compose up --build -d` with the same compose file it runs with now (`-f docker-compose.sqlite.yml` for the SQLite one).',
    '   - AIMEAT Personal Node (the Windows desktop app): the app updates itself. Open it and accept the update, or install the newest release from https://github.com/miikkij/aimeat-protocol/releases/latest.',
    `   - Any other setup (a process manager, a system service, your own container image, a package mirror): bring the \`aimeat\` package to ${latest} the way that setup installs it.`,
    '5. Start the node again the same way it was started before, from the same working directory with the same `.env`. On start it runs its database migrations and refreshes its pages and translations by itself, and it keeps the files I have edited. Keep the existing `.env` as it is; `aimeat init` is for a new node only.',
    `6. Check the result: \`curl -s ${base}/v1/build\` answers with "version": "${latest}". When you are connected to this node over MCP (the AIMEAT connector), also call the aimeat_admin_node_update tool, which reports the version the node runs. The update itself works without MCP.`,
    '7. Tell me what you did, which version runs now, and anything that went differently from this plan. When a step fails, stop there, show me the error, and keep the data and the `.env` exactly as they are.',
  ].join('\n');
}
