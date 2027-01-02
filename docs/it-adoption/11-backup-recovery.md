# 11 Backup and recovery

> Checked against AIMEAT node 5.0.1 (commit 404bae700) on 2027-01-02. Maintained with the code: see the README for how.

This page is for the sysadmin who owns backups and the continuity planner who sets recovery targets. It says how the node backs itself up into one file, lists what must be backed up for a node to come back as the same node, gives the procedure in short, proposes RTO and RPO values for the organisation to decide, and describes the restore test. The commands for each storage backend are in [Backup and restore](../operations/backup-and-restore.md), which stays the single home for them.

## The node's own backup

`aimeat backup` and the admin Maintenance page put the whole node into one file while it runs: the database, the stored files (a bucket of the node's own included), the node key, and the settings and keys of `.env`. `aimeat restore <file>`, or Restore on the page, makes the same node of it, on the same machine or a new one, and keeps what was there before as a backup of its own (`aimeat/src/services/node-backup/`, `aimeat/src/storage/backup/`, [Backup and restore](../operations/backup-and-restore.md)).

| Question | Answer |
|---|---|
| Encryption | A backup that leaves the server through the page, the API or `--url` always has a password (scrypt, AES-256-GCM). One made on the server into `AIMEAT_BACKUP_DIR` (`./data/backups`) has none unless `AIMEAT_BACKUP_PASSWORD` or `--password` gives it, and it holds the data keys: protect the folder like `.env` |
| Integrity | The file is read back when it is made and before a restore; a damaged or cut file is refused before anything changes |
| Who | The operator in person, or on the server's command line. An operator's agent with `operator:admin` lists and makes backups and does nothing else with them. Each act is on the operator trail |
| A file from another node | The restore over the network asks for a one-time code that the node writes into its own log |
| Schedule | None in the node: run `aimeat backup` from cron or a systemd timer, and copy the files off the machine |
| Several processes | Stop them all and restore on the command line |
| One account | What one account has lost comes back from a backup this node made, while the node runs and without touching another account. What is missing comes back; what is different is replaced only where the operator names it; nothing is deleted. A deleted account, credentials and permissions, removed agents, content an operator removed and records that would start work by themselves (workflows, automatic replies, report subscriptions) do not come back. The person reads it in their account history (`aimeat/src/services/node-backup/account-restore.ts`, `aimeat/test/e2e-account-restore.ts`; [One account from a backup](../operations/backup-and-restore.md#one-account-from-a-backup)) |
| Tested | `aimeat/test/e2e-node-backup.ts` on both databases, a restore on a new machine included |

## What must be backed up

A node is its data, its secrets and its identity key. Back up all three at the same time and keep them together ([Backup and restore](../operations/backup-and-restore.md)).

| Part | Location | Impact if lost | Source |
|---|---|---|---|
| Database | SQLite: the file `AIMEAT_SQLITE_PATH` names, with its `-wal` and `-shm` files. PostgreSQL: the database `DATABASE_URL` names | Every account, record, workspace, app, setting and log record kept in the database | [Backup and restore](../operations/backup-and-restore.md) |
| Stored file bytes | In the database when `AIMEAT_FILE_STORE=database` (the default). In an S3 bucket or Azure container when set to `s3` or `azure`, and in a person's own storage when `AIMEAT_OWNER_FILE_STORES` allows it; a store takes only the files its rule names (default 1 MB and up, and video and audio, `AIMEAT_FILE_STORE_MIN_MB`, `AIMEAT_FILE_STORE_KINDS`), so the smaller files stay in the database and its backup. A file a store does not take but which is larger than the database's per-file limit (`AIMEAT_STORAGE_MAX_FILE_SIZE_MB`), or which would take a person past their storage quota (`AIMEAT_STORAGE_QUOTA_MB`), stays in its store | The content of uploaded files | `aimeat/.env.example` |
| Data key | `AIMEAT_ENCRYPTION_KEY` (or `AIMEAT_TOTP_ENCRYPTION_KEY` when the first is not set), in `.env` or the process manager | Every stored secret becomes unreadable: AI provider keys, the secrets vault, extension and MCP server secrets, two-step sign-in secrets, secret Config settings | `aimeat/.env.example`, [Backup and restore](../operations/backup-and-restore.md) |
| Key passphrase | `AIMEAT_KEY_PASSPHRASE` | The sealed copy of the node key in the database and the encrypted key file cannot be opened | `aimeat/.env.example` |
| Node identity key | `AIMEAT_NODE_KEY_PATH`, default `~/.aimeat/nodes/<node id>/node-key.json` | The node's identity. A node whose sealed copy does not open and that finds no key file refuses to start rather than make a new identity, which would break every issued token and every federation peer. The node's post-quantum ML-DSA-65 key is derived from this key and stored nowhere else, so this one file restores both | [Backup and restore](../operations/backup-and-restore.md) |
| The rest of `.env` | The working directory or the process manager | Every other setting: base URL, sign-in providers, SMTP, file store credentials | [Backup and restore](../operations/backup-and-restore.md) |
| Refusal log | `AIMEAT_AUTH_LOG_PATH` | Refusal history (optional; it is a log, not state) | `aimeat/src/config/security.ts` |
| Data exports waiting for their download | `AIMEAT_EXPORT_DIR`, default data/exports under the working directory, in its subfolder aimeat-data-exports | Nothing to restore: a person's ZIP export is a copy of what the database holds, removed after `AIMEAT_EXPORT_KEEP_DAYS`. Leave it out of backups; size the disk for `AIMEAT_EXPORT_MAX_DISK_GB` | `aimeat/src/config/node-limits.ts` |

Rules that follow from this:

- Never change the value of `AIMEAT_ENCRYPTION_KEY`, `AIMEAT_TOTP_ENCRYPTION_KEY` (the data key when the first is not set, which is the case after `aimeat init`) or `AIMEAT_KEY_PASSPHRASE` on a running node, and never restore a database under different values ([Backup and restore](../operations/backup-and-restore.md), `aimeat/.env.example`, `aimeat/src/cli/init-wizard.ts`). To replace the data key, add a second key instead (below).
- Adding `AIMEAT_ENCRYPTION_KEY` later to a node that ran on `AIMEAT_TOTP_ENCRYPTION_KEY` (as `aimeat init` sets up) is safe while the TOTP key stays set: new secrets are written under the data key, and every secret stored before still opens, because the node tries the TOTP key when the data key does not open a value (`aimeat/src/services/encryption.ts`). Nothing is re-encrypted by this alone, so keep `AIMEAT_TOTP_ENCRYPTION_KEY` set and backed up for as long as secrets written before the change are in use; removing it leaves those unreadable. The re-encrypt job (next rule) moves them too.
- Replacing the data key: the node holds its data keys in a key ring, and a secret sealed under any key but the first names that key's number. `AIMEAT_ENCRYPTION_KEY_1` adds a second key and `AIMEAT_ENCRYPTION_KEY_CURRENT=1` makes it the key new secrets are sealed with; every secret stored before keeps opening with the key that sealed it. The re-encrypt job (admin Config page, group Node; `aimeat_admin_key_reencrypt`; `POST /v1/admin/encryption/reencrypt`) then seals each stored secret again with the new key. It never changes or deletes a value it cannot open: it counts it and names its place. Remove the old key from the environment only when the job's status says `old_key_removable: true`, and keep a copy of it with the backups taken before the job, which still need it. Without `AIMEAT_ENCRYPTION_KEY_1` the node has one key and nothing changes ([Key rotation](../operations/key-rotation.md), `aimeat/src/services/encryption.ts`, `aimeat/src/services/key-reencrypt/job.ts`).
- Store the database backup and the secrets apart, or encrypt the set: the database holds people's data and the `.env` holds the key to their secrets ([Backup and restore](../operations/backup-and-restore.md)).
- Docker: both compose files keep `/data` on a volume, and the backups and data exports go there (`aimeat/Dockerfile`). A container started without a volume at `/data` loses its backups when it is removed. Neither compose file keeps the node key directory on a volume. Mount one or set `AIMEAT_NODE_KEY_PATH` to a file on a volume, and back it up ([Production deployment](../operations/production-deployment.md)).

What is **not** a backup: `GET /v1/admin/backup` answers a JSON export of accounts, agents and some rows. It leaves out the records people keep in their own accounts, organisms (shared group spaces), workspaces, apps and files, and contains no credential ([Backup and restore](../operations/backup-and-restore.md)).

## Procedure in short

With the node's own backup: `aimeat backup` on a schedule, copy the file off the machine, test the restore every month. With the database's own tools:

```mermaid
flowchart LR
  A["Schedule"] --> B{"Backend"}
  B -->|SQLite| C["sqlite3 .backup, or copy .db, -wal, -shm with the node stopped"]
  B -->|PostgreSQL| D["pg_dump --format=custom"]
  C --> E["Copy .env and node-key.json"]
  D --> E
  E --> F["Encrypt, move off the machine"]
  F --> G["Monthly restore test"]
```

1. Take the database backup with the method for the backend ([Backup and restore](../operations/backup-and-restore.md), sections SQLite and PostgreSQL). Do not copy a live SQLite `.db` file alone: recent writes may be in the `-wal` file.
2. Copy `.env` and the node key file with it.
3. If files are in S3 or Azure, back up the bucket or container at the same moment, or turn on object versioning there (see Limits).
4. Encrypt the set and move it off the machine.
5. Take an extra backup before every update ([Upgrading](../operations/upgrading.md)).
6. Restore: stop the node, put the database, `.env` and key file back, start. The node applies any migration the backup lacks, in order; restoring a newer backup onto an older version is not supported ([Backup and restore](../operations/backup-and-restore.md)).

The online SQLite backup, the stopped-node copy and the PostgreSQL dump and restore are run end to end by `aimeat/test/e2e-backup-restore.ts`: a record, a stored file and a sealed secret come back, and a session issued before the backup still works. The PostgreSQL half runs only where `pg_dump` and `pg_restore` are installed ([Backup and restore](../operations/backup-and-restore.md)).

## Proposed RTO and RPO

These are proposals. The organisation decides them from its own business impact analysis and records them in [templates/organization-profile.md](templates/organization-profile.md). The measurement below fits inside each tier, but it is one computer and one size, so measure RTO in the first restore test ([Database high availability](../operations/database-high-availability.md#time-a-restore-at-production-size) gives the steps).

### Measured backup and restore

Measured on 2027-01-02 with `aimeat/scripts/perf/measure-capacity.ts --part=restore`: the node's own backup on PostgreSQL 17.11, on the laptop described on [02 Architecture](02-architecture.md#measured-load), with other programs using about a third of the processor at the start. The node held 200 000 records of about 1.7 kB and 1000 files of 300 kB, with the file bytes in the database.

| Step | Result |
|---|---|
| Size of the database | 2.4 GB |
| `aimeat backup` | 46 s, a file of 471 MB |
| `aimeat restore` into an empty database | 244 s |
| First start after the restore, until `GET /v1/health/ready` answers 200 | 19 s |
| Read back | 200 000 of 200 000 records, 1000 of 1000 files |

So this restore brought back service in about 4.5 minutes, without the time to prepare a host and to fetch the backup. A record took about 10 kB in the database, search index included; its text was random words, which need the largest index. A file takes its own size. Plan the disk from your own number of records and files, with room for two backups.

| Tier | RPO (data loss) | Method | RTO (time to service) | Rationale |
|---|---|---|---|---|
| Basic | 24 h | One nightly backup: `pg_dump` or `sqlite3 .backup`, plus `.env` and the key file | 4 h | Restore of one dump onto a prepared host, then the checks below. Suits a node where a day of new knowledge can be entered again |
| Standard | 1 h | PostgreSQL: hourly dumps, or nightly base backup with continuous WAL archiving. SQLite: hourly online backups | 2 h | Fits a node used for daily work by a team. WAL archiving is PostgreSQL's own point-in-time recovery ([PostgreSQL documentation, continuous archiving](https://www.postgresql.org/docs/current/continuous-archiving.html)) |
| High | 15 min or less | PostgreSQL with continuous WAL archiving, or a streaming standby ([PostgreSQL documentation, warm standby](https://www.postgresql.org/docs/current/warm-standby.html)) | 1 h | For a node others depend on through apps or federation. Needs a prepared standby host with the same `.env` and key file |

The AIMEAT documentation describes `pg_dump` and SQLite backups in [Backup and restore](../operations/backup-and-restore.md), and a streaming standby with automatic failover, WAL archiving with point-in-time recovery, a timed restore and a failover drill in [Database high availability](../operations/database-high-availability.md). The standby and the archiving are standard PostgreSQL operation that the repository's tests do not exercise. What the tests cover is the node's side of a failover: a read built by the node's query builder outside a transaction is asked once more on a new connection when its connection was lost, a write fails to its caller, and the event bus between the node's processes reads its registries again after its connection dropped (`aimeat/src/storage/providers/postgres-kysely/read-retry.ts`, `aimeat/src/server-bootstrap/bus-relay-start.ts`). Whatever the tier, the secrets and the key file change rarely: back them up when they change and keep them with every database generation.

Retention of backups is a privacy decision as well: a record or account a person erased stays in every older backup until that backup is destroyed. A restore brings the record back; an erased account stays erased when the node's own restore does the work (Limits, below). State the backup retention in the privacy notice ([Backup and restore](../operations/backup-and-restore.md)); see [05 Data protection](05-data-protection.md).

## Restore test

Once a month, and after every change to how the node is installed ([Backup and restore](../operations/backup-and-restore.md)):

- [ ] Restore the newest backup onto a separate machine, or the same machine on another port with `AIMEAT_PORT`, with the same `.env` values and the same key file.
- [ ] Do not let the test node reach the real node's federation peers or send mail under the same identity: block its egress, or change SMTP settings in the test copy.
- [ ] `GET /v1/health` answers `status: healthy` with `subsystems.storage.healthy: true`.
- [ ] `GET /v1/build` shows the expected version.
- [ ] Sign in as an operator and read a record you know was written before the backup.
- [ ] Open one stored file written before the backup (this proves the file bytes came back, from the database or the bucket).
- [ ] Use one stored secret, for example an AI call on a key kept on the node (this proves the data key matches).
- [ ] Open the admin Security page, `<node>/v1/admin?tab=security`, and check for new incidents.
- [ ] Record the time from start of restore to the first healthy check. That is the measured RTO.
- [ ] Stop and delete the test node.

The repository records one exercised restore, on 2026-10-12 on SQLite with a sandbox node ([Backup and restore](../operations/backup-and-restore.md)).

## Limits

- With `AIMEAT_FILE_STORE=s3` or `azure`, or a person's own storage, the file bytes are outside the database, and a backup of the database alone does not contain them; the node's own backup contains those of `s3` and `azure` ([Backup and restore](../operations/backup-and-restore.md#what-a-node-is)).
- With a bucket file store, the daily sweep (03:37) removes objects in the node's folder that no file of the node names and that are older than one day; a store with no folder set is not swept (`aimeat/src/services/file-store/file-store-sweep.ts`, `SWEEP_MIN_AGE_MS`; `aimeat/src/services/core-jobs/job-seeding.ts`). After a restore of an older database, objects for files written after that backup are no longer named, and the next sweep deletes each one older than a day. Object versioning in the bucket protects against this.
- A file over 16 MB goes to a bucket as an S3 multipart upload. When the node stops in the middle of one, S3 keeps the parts and bills them; the same daily sweep aborts the uploads in the node's folder that are older than a day. For that the node's key needs the rights `s3:ListBucketMultipartUploads` and `s3:AbortMultipartUpload` (`aimeat/src/storage/blob/blob-pieces.ts`). Without them the log says so each day, and a lifecycle rule of the bucket that removes incomplete multipart uploads does the same. Azure removes unfinished blocks by itself after a week.
- The node has no built-in backup scheduler; the schedule and the off-site copy are the operator's.
- The node's own backup leaves out files in a person's own storage, roles and other databases of the PostgreSQL server, and log files.
- A restore does not move the settings of the machine itself: the port, the database's address, folders, the programs the node may start (the local MCP server commands among them), a proxy and proxy trust, certificate files and `NODE_OPTIONS`. It names the ones that are missing, and you set them on a new machine by hand (`aimeat/src/services/node-backup/internal/settings.ts`).
- `GET /v1/admin/backup` is a partial export and does not restore a node.
- Restoring a newer backup onto an older node version is not supported.
- Losing `AIMEAT_ENCRYPTION_KEY` makes every stored secret unreadable, with no recovery path in the node.
- Losing both the key passphrase and the key file stops the node from starting as the same node.
- The restore is timed once, at 2.4 GB, with the node's own backup and on one computer ([Measured backup and restore](#measured-backup-and-restore)). `pg_restore` and a restore from WAL archives are not timed, and the RTO values here are proposals until you measure your own.
- PostgreSQL WAL archiving and standby replication are described in [Database high availability](../operations/database-high-availability.md) and not exercised by the repository's tests. The project records no failover drill.
- During a database failover, writes fail and the node does not retry them; a read is retried once, and only one built by the node's query builder outside a transaction (`aimeat/src/storage/providers/postgres-kysely/read-retry.ts`).
- The node knows one database address (`DATABASE_URL`), sends no read to a replica, and does not support a connection pooler in transaction mode in that address ([Database high availability](../operations/database-high-availability.md#a-connection-pooler)).
- A restore brings back records that people deleted after the backup was taken, memberships and sharing that were ended after it, and content an operator had hidden. The record of a removed agent comes back too, without its key and its tokens.
- An account that was erased after the backup stays erased when `aimeat restore` or the Maintenance page does the restore: nothing can sign in with it, and the node erases it again at the next start, before it answers anybody. The node knows these accounts from its own erasure log and from `erased-accounts.txt` in the backup folder, which holds checksums and times and no name; whoever reads it can test a guessed name, so it is protected as the backups are. The file is in no backup: copy it when you restore on a new machine. An account that is in a backup from after its erasure is left alone. To undo a wrong erasure, `aimeat restore <file> --with-erased-accounts` on the server brings back every account erased after that backup and prints the names; the Maintenance page does not offer it. With the database's own tools the account comes back with its password and its access, and the operator erases it again (`aimeat/src/storage/backup/erased-accounts.ts`).
- Access that ended after the backup was taken stays ended when `aimeat restore` or the Maintenance page puts the backup back over the server where it ended: sessions, access tokens, app permissions, agents' keys, consents, secret shares, passkeys, stopped accounts, federation peers and single sign-on connections; and the present password is in force. When the data key was replaced after the backup, the restore writes the backup's key over it, and a two-step secret or an outside service's credential that no key opens after the restore is the backup's again; the server's log counts them. Going back to the copy a restore made keeps ended what somebody ended after that restore; for this the server keeps `restores.json` and `restore-left.json` in the backup folder. Without them it takes the narrower operator role, permissions and stopped state of the two sides, and logs that. The whole list is in [Backup and restore](../operations/backup-and-restore.md) ("What stays ended"). On an empty machine, and with the database's own tools, all of it works again until it is ended there (`aimeat/src/storage/backup/ended-rights.ts`).

## Open questions

None.
