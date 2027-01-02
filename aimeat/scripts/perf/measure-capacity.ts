/**
 * @file scripts/perf/measure-capacity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The figures an operator asks for before choosing a machine, measured on real nodes on a
 *   PostgreSQL database of their own:
 *
 *     --part=load     One process, then two processes of the same node behind a load balancer, under the
 *                     same mix of requests. Prints requests a second, response times, errors, memory and
 *                     CPU time. Then one process is killed under load in both supported shapes (both
 *                     active, and active with a standby), and every write the node answered 201 is read
 *                     back from the other one.
 *     --part=restore  Fills a database, backs the node up with `aimeat backup`, restores it into an empty
 *                     database with `aimeat restore`, starts the node there and reads a record. Prints
 *                     each time and size.
 *
 *   THE LOAD BALANCER is a small HTTP proxy in this process with the rules the operations guide gives:
 *   it asks GET /v1/health/ready of each process every second, sends nothing to one that does not answer
 *   200, and takes a process out at once when a connection to it fails. It repeats no request, so a
 *   request that was on a killed process counts as an error.
 *
 *   WHAT THE FIGURES ARE NOT. Everything runs on one computer: the nodes, the database, the load balancer
 *   and the clients share its processor. So they show what fits, and not what a server of its own reaches.
 *   The kill is a hard stop on Windows, as a crash is; a drain has its own suite (e2e-graceful-shutdown).
 *
 *   The databases are made for the run and dropped at its end. The address in DATABASE_URL is never printed.
 * @structure Proc (start, usage, stop) · balancer · drive · partLoad · partRestore · main
 * @usage
 *   cd aimeat && pnpm build      # it measures the built node, which is what an operator runs
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/perf/measure-capacity.ts --part=load
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/perf/measure-capacity.ts --part=restore --records=200000 --files=1000
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: the IT adoption package had no sizing, two-process or restore figures.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';

const arg = (name: string, fallback: string) => (process.argv.find(a => a.startsWith(`--${name}=`)) ?? `=${fallback}`).split('=').slice(1).join('=');
const PART = arg('part', 'load');
const SECONDS = Number(arg('seconds', '12'));
const ACCOUNTS = Number(arg('accounts', '40'));
const RECORDS = Number(arg('records', '200000'));
const FILES = Number(arg('files', '1000'));
const FILE_BYTES = 300_000;
const RUN_URL = process.env.DATABASE_URL ?? '';
const PASSWORD = 'Capacity123456';
const NODE_ID = 'aimeat-capacity-001';
const KEY = randomBytes(32).toString('hex');
const dir = mkdtempSync(join(tmpdir(), 'aimeat-capacity-'));
const databases: string[] = [];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const secs = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)} s`;
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

async function admin<T = Record<string, unknown>>(sql: string): Promise<T[]> {
    const u = new URL(RUN_URL); u.pathname = '/postgres';
    const c = new pg.Client({ connectionString: u.toString() });
    await c.connect();
    try { return (await c.query(sql)).rows as T[]; } finally { await c.end(); }
}

async function database(tag: string): Promise<string> {
    const u = new URL(RUN_URL);
    const name = `${u.pathname.slice(1).slice(0, 44)}_cap_${tag}`;
    await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin(`CREATE DATABASE "${name}"`);
    databases.push(name);
    u.pathname = `/${name}`;
    return u.toString();
}
const sizeOf = async (url: string) => Number((await admin<{ s: string }>(`SELECT pg_database_size('${new URL(url).pathname.slice(1)}') AS s`))[0].s);

// ── A node process ───────────────────────────────────────────────────────────
interface Proc { name: string; base: string; port: number; child: ChildProcess; out: () => string }
const running = new Set<Proc>();

/** The built node, by its absolute path, because each node starts in a folder of its own. */
const ENTRY = resolve('dist/src/index.js');

/**
 * A node on its defaults: no AIMEAT_* variable of the test environment reaches it. The rate limits are
 * out of the way, because one address sends everything here, and it asks nothing of the internet.
 */
function settings(home: string, dbUrl: string, port: number, own: Record<string, string> = {}): NodeJS.ProcessEnv {
    mkdirSync(home, { recursive: true });
    if (!existsSync(join(home, '.env'))) writeFileSync(join(home, '.env'), '# measured node\n');
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AIMEAT_')));
    const high = Object.fromEntries(['AIMEAT_RL_GLOBAL', 'AIMEAT_RL_AUTH', 'AIMEAT_RL_WORK', 'AIMEAT_RL_MEMORY', 'AIMEAT_RL_BOARDS', 'AIMEAT_LOGIN_RATE_LIMIT_MAX', 'AIMEAT_REGISTRATION_RATE_LIMIT_MAX'].map(k => [k, '100000000']));
    return {
        ...inherited, ...high,
        AIMEAT_STORAGE: 'postgres-kysely', DATABASE_URL: dbUrl, AIMEAT_PORT: String(port), AIMEAT_BASE_URL: `http://127.0.0.1:${port}`, AIMEAT_BIND_HOST: '127.0.0.1',
        AIMEAT_NODE_ID: NODE_ID, AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_LOG_LEVEL: 'warn', AIMEAT_EXPORT_DIR: join(home, 'exports'),
        AIMEAT_NODE_KEY_PATH: join(home, 'node-key.json'), AIMEAT_BACKUP_DIR: join(home, 'backups'),
        AIMEAT_UPDATE_CHECK: 'false', AIMEAT_AI_CATALOG_REFRESH: 'off', AIMEAT_PACKAGE_REPOSITORY_URL: '', ...own,
    };
}

async function start(name: string, dbUrl: string, port: number, home: string, own: Record<string, string> = {}): Promise<Proc> {
    let out = '';
    const child = spawn(process.execPath, [ENTRY, 'start','--db', 'postgres-kysely', '--db-url', dbUrl, '--port', String(port)], { cwd: home, env: settings(home, dbUrl, port, own), stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', d => { out += String(d); });
    child.stderr!.on('data', d => { out += String(d); });
    const proc: Proc = { name, base: `http://127.0.0.1:${port}`, port, child, out: () => out };
    running.add(proc);
    for (;;) {
        if (child.exitCode !== null) throw new Error(`${name} stopped while starting: ${out.slice(-1500)}`);
        const r = await fetch(`${proc.base}/v1/health/ready`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
        if (r?.status === 200) return proc;
        await sleep(200);
    }
}

async function stop(p: Proc): Promise<void> {
    running.delete(p);
    if (p.child.exitCode !== null || p.child.signalCode !== null) return;
    const gone = new Promise(r => p.child.once('exit', r));
    p.child.kill('SIGTERM');
    await Promise.race([gone, sleep(10_000).then(() => p.child.kill('SIGKILL'))]);
}

/** Resident memory in bytes and processor time in seconds of one process. */
function usage(p: Proc): { rss: number; cpu: number } {
    if (process.platform === 'win32') {
        const t = execFileSync('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${p.child.pid}; "$($p.WorkingSet64) $([int64]($p.TotalProcessorTime.TotalMilliseconds))"`], { encoding: 'utf8' }).trim().split(' ');
        return { rss: Number(t[0]), cpu: Number(t[1]) / 1000 };
    }
    const stat = readFileSync(`/proc/${p.child.pid}/stat`, 'utf8').split(') ')[1].split(' ');
    const rss = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p.child.pid}/status`, 'utf8'))![1]) * 1024;
    return { rss, cpu: (Number(stat[11]) + Number(stat[12])) / 100 };
}

async function call(base: string, method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text.slice(0, 200) }; }
}

async function account(base: string, name: string): Promise<string> {
    const made = await call(base, 'POST', '/v1/ghii', undefined, { username: name, display_name: name, password: PASSWORD });
    if (made.status !== 201) throw new Error(`account ${name}: ${made.status} ${JSON.stringify(made.body).slice(0, 300)}`);
    return signIn(base, name);
}
const signIn = async (base: string, name: string) => (await call(base, 'POST', '/v1/ghii/login', undefined, { username: name, password: PASSWORD })).body.data.token as string;

// ── The load balancer ────────────────────────────────────────────────────────
interface Balancer { base: string; served: Map<string, number>; close: () => void }

async function balancer(procs: Proc[], shape: 'active-active' | 'standby'): Promise<Balancer> {
    const up = new Map(procs.map(p => [p, true]));
    const served = new Map(procs.map(p => [p.name, 0]));
    const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
    let turn = 0;
    const pick = () => { const ready = procs.filter(p => up.get(p)); return shape === 'standby' ? ready[0] : ready[turn++ % Math.max(ready.length, 1)]; };
    const poll = setInterval(() => {
        for (const p of procs) void fetch(`${p.base}/v1/health/ready`, { signal: AbortSignal.timeout(1000) }).then(r => { up.set(p, r.status === 200); void r.body?.cancel(); }, () => { up.set(p, false); });
    }, 1000);
    const server = http.createServer((req, res) => {
        const p = pick();
        if (!p) { res.writeHead(503).end(); return; }
        const out = http.request({ host: '127.0.0.1', port: p.port, method: req.method, path: req.url, headers: req.headers, agent }, r => { served.set(p.name, served.get(p.name)! + 1); res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); r.on('error', () => res.destroy()); });
        out.on('error', () => { up.set(p, false); if (!res.headersSent) res.writeHead(502); res.end(); });
        req.pipe(out);
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, served, close: () => { clearInterval(poll); server.closeAllConnections(); server.close(); agent.destroy(); } };
}

// ── The load: of ten requests six read one record, two list, two write ───────
interface Person { name: string; token: string }
interface Result { rate: number; p50: number; p95: number; p99: number; count: number; errors: number; statuses: Record<string, number>; written: Array<{ who: number; key: string }>; longestGapMs: number }
let writes = 0;

async function drive(base: string, people: Person[], clients: number, seconds: number, during?: () => void): Promise<Result> {
    const times: number[] = [];
    const statuses: Record<string, number> = {};
    const written: Result['written'] = [];
    const began = Date.now();
    const until = began + seconds * 1000;
    let lastOk = began, longestGapMs = 0;
    if (during) setTimeout(during, seconds * 400);
    const one = async (c: number) => {
        for (let i = c; Date.now() < until; i++) {
            const who = (c * 7 + i) % people.length;
            const t = people[who].token;
            const kind = i % 10;
            const at = performance.now();
            let status: number | string;
            try {
                if (kind < 6) status = (await call(base, 'GET', `/v1/memory/note.${i % 20}`, t)).status;
                else if (kind < 8) status = (await call(base, 'GET', '/v1/memory?limit=20', t)).status;
                else {
                    const key = `load.${kind}.${(writes++) % 400}`;
                    status = (await call(base, 'POST', '/v1/memory', t, { key, value: { n: i, text: 'x'.repeat(1500) }, visibility: 'private' })).status;
                    if (status === 201 || status === 200) written.push({ who, key });
                }
            } catch { status = 'no answer'; }
            times.push(performance.now() - at);
            statuses[status] = (statuses[status] ?? 0) + 1;
            if (status === 200 || status === 201) { longestGapMs = Math.max(longestGapMs, Date.now() - lastOk); lastOk = Date.now(); }
        }
    };
    await Promise.all(Array.from({ length: clients }, (_, c) => one(c)));
    times.sort((a, b) => a - b);
    const at = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))]);
    const good = (statuses['200'] ?? 0) + (statuses['201'] ?? 0);
    return { rate: Math.round(good / ((Date.now() - began) / 1000)), p50: at(0.5), p95: at(0.95), p99: at(0.99), count: times.length, errors: times.length - good, statuses, written, longestGapMs };
}
const line = (r: Result) => `${r.rate} requests/s, ${r.p50} ms median, ${r.p95} ms 95th, ${r.p99} ms 99th, ${r.errors} errors of ${r.count} ${JSON.stringify(r.statuses)}`;

async function partLoad(): Promise<void> {
    const url = await database('load');
    const home = join(dir, 'load');
    const own = { AIMEAT_NODE_PROCESSES: 'multiple' };
    const t = Date.now();
    const a = await start('A', url, 28861, home, own);
    console.log(`first start on an empty database: ready after ${secs(t)}`);
    await sleep(5000);
    console.log(`at rest: ${mb(usage(a).rss)} memory, database ${mb(await sizeOf(url))}`);
    const people: Person[] = [];
    for (let i = 0; i < ACCOUNTS; i++) people.push({ name: `cap${i}`, token: await account(a.base, `cap${i}`) });
    await Promise.all(people.map(async p => { for (let n = 0; n < 20; n++) await call(a.base, 'POST', '/v1/memory', p.token, { key: `note.${n}`, value: { title: `Note ${n}`, text: 'y'.repeat(1500) }, visibility: 'private' }); }));
    await drive(a.base, people, 16, 3); // warm
    for (const clients of [8, 32, 128]) {
        const before = usage(a).cpu;
        const r = await drive(a.base, people, clients, SECONDS);
        const u = usage(a);
        console.log(`one process, ${clients} clients: ${line(r)}; node ${mb(u.rss)}, ${((u.cpu - before) * 1000 / r.count).toFixed(1)} ms processor time a request`);
    }
    let b = await start('B', url, 28862, home, own);
    for (const shape of ['active-active', 'standby'] as const) {
        const lb = await balancer([a, b], shape);
        const steady = await drive(lb.base, people, 32, SECONDS);
        console.log(`two processes, ${shape}, 32 clients: ${line(steady)}; served ${JSON.stringify([...lb.served])}; A ${mb(usage(a).rss)}, B ${mb(usage(b).rss)}`);
        // In the standby shape the first process serves, so that is the one that falls.
        const falls = shape === 'standby' ? a : b;
        const stays = falls === a ? b : a;
        const r = await drive(lb.base, people, 32, SECONDS, () => { falls.child.kill('SIGKILL'); });
        running.delete(falls);
        lb.close();
        let missing = 0;
        const keys = [...new Map(r.written.map(w => [`${w.who} ${w.key}`, w])).values()];
        for (let i = 0; i < keys.length; i += 32) missing += (await Promise.all(keys.slice(i, i + 32).map(w => call(stays.base, 'GET', `/v1/memory/${w.key}`, people[w.who].token)))).filter(x => x.status !== 200).length;
        console.log(`  ${falls.name} killed under load: ${line(r)}; longest time without a good answer ${r.longestGapMs} ms; ${missing} of ${keys.length} written records missing on ${stays.name}`);
        if (shape === 'active-active') b = await start('B', url, 28862, home, own);
    }
}

// ── Backup and restore ───────────────────────────────────────────────────────
async function cli(home: string, dbUrl: string, port: number, args: string[], own: Record<string, string> = {}): Promise<void> {
    const child = spawn(process.execPath, [ENTRY, ...args,'--db', 'postgres-kysely', '--db-url', dbUrl], { cwd: home, env: settings(home, dbUrl, port, own), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.on('data', d => { out += String(d); });
    child.stderr!.on('data', d => { out += String(d); });
    const code = await new Promise(r => child.once('close', r));
    if (code !== 0) throw new Error(`aimeat ${args[0]}: exit ${code}: ${out.replaceAll(new URL(dbUrl).password, '***').slice(-1500)}`);
}

/** Copies one row `n` times with the columns in `own` written by SQL expressions over `i`. */
async function copies(c: pg.Client, table: string, where: string, n: number, own: Record<string, string>, values: unknown[] = []): Promise<void> {
    const cols = (await c.query<{ name: string }>(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND is_generated = 'NEVER'`, [table])).rows.map(r => r.name);
    const pick = cols.map(k => own[k] ?? `m."${k}"`).join(', ');
    await c.query(`INSERT INTO "${table}" (${cols.map(k => `"${k}"`).join(', ')}) SELECT ${pick} FROM (SELECT * FROM "${table}" WHERE ${where} LIMIT 1) m, generate_series(1, ${n}) i`, values);
}

async function partRestore(): Promise<void> {
    const from = await database('from'), to = await database('to');
    const home = join(dir, 'from'), fresh = join(dir, 'to'), file = join(dir, 'node.aimeat-backup');
    const a = await start('source', from, 28863, home);
    const token = await account(a.base, 'alice');
    await call(a.base, 'POST', '/v1/memory', token, { key: 'seed.row', value: { title: 'one', text: 'one' }, visibility: 'private' });
    const up = await call(a.base, 'POST', '/v1/storage', token, { key: 'seed/file.bin', data: randomBytes(64).toString('base64'), content_type: 'application/octet-stream', visibility: 'private' });
    if (up.status !== 201) throw new Error(`file: ${up.status}`);
    await stop(a);
    const t0 = Date.now();
    const c = new pg.Client({ connectionString: from });
    await c.connect();
    const text = `(SELECT string_agg(md5(i::text || '.' || j::text), ' ') FROM generate_series(1, 20 + i % 60) j)`;
    await copies(c, 'Memory', `"key" = 'seed.row'`, RECORDS, { id: `'cap-' || i`, key: `'bulk.note.' || i`, value: `jsonb_build_object('title', md5(i::text), 'text', ${text})`, searchBlob: text, byteSize: '1700' });
    await copies(c, 'StorageFile', `"key" = 'seed/file.bin'`, FILES, { id: `'cap-' || i`, key: `'bulk/' || i || '.bin'`, data: '$1::bytea', size: String(FILE_BYTES) }, [randomBytes(FILE_BYTES)]);
    await c.end();
    console.log(`filled with ${RECORDS} records and ${FILES} files of ${FILE_BYTES / 1000} kB in ${secs(t0)}: database ${mb(await sizeOf(from))}`);
    let t = Date.now();
    await cli(home, from, 28863, ['backup', file]);
    console.log(`aimeat backup: ${secs(t)}, file ${mb(statSync(file).size)}`);
    mkdirSync(fresh, { recursive: true });
    t = Date.now();
    await cli(fresh, to, 28864, ['restore', file]);
    console.log(`aimeat restore into an empty database: ${secs(t)}, database ${mb(await sizeOf(to))}`);
    t = Date.now();
    const b = await start('restored', to, 28864, fresh);
    console.log(`first start after the restore: ready after ${secs(t)}`);
    const again = await signIn(b.base, 'alice');
    const last = await call(b.base, 'GET', `/v1/memory/bulk.note.${RECORDS}`, again);
    const d = new pg.Client({ connectionString: to });
    await d.connect();
    const n = (await d.query(`SELECT (SELECT count(*) FROM "Memory" WHERE "key" LIKE 'bulk.note.%')::int AS r, (SELECT count(*) FROM "StorageFile" WHERE "key" LIKE 'bulk/%' AND length("data") = ${FILE_BYTES})::int AS f`)).rows[0];
    await d.end();
    console.log(`read back: the last record answers ${last.status}; ${n.r} of ${RECORDS} records, ${n.f} of ${FILES} files`);
}

try {
    if (!RUN_URL) throw new Error('DATABASE_URL is not set: run it with --env-file=.env.test.postgres-kysely');
    if (!existsSync(ENTRY)) throw new Error('There is no built node: run pnpm build first');
    const version = (await admin<{ v: string }>(`SELECT current_setting('server_version') AS v`))[0].v;
    console.log(`PostgreSQL ${version}, Node.js ${process.version}, ${process.platform}`);
    if (PART === 'restore') await partRestore(); else await partLoad();
} catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
} finally {
    for (const p of [...running]) await stop(p);
    for (const name of databases) await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(e => console.error(`database ${name} was not dropped: ${(e as Error).message}`));
    rmSync(dir, { recursive: true, force: true });
}
process.exit();
