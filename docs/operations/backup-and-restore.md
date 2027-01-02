# Backup and restore

How to make a backup of the whole node in one file, how to restore it on the same machine or a new
one, how to do the same with the database's own tools, and how to prove a backup works before you
need it. The short list is also in
[Build and operate a node](../coding-guidelines/getting-started.md#what-to-back-up).

## The backup: one file with the whole node

One backup is one file (`.aimeat-backup`) with everything that makes the node the same node: the
database (every account, record, organism, workspace, app, message and setting), the stored files,
also the ones the node keeps in a bucket of its own, the node's key, and the settings and keys of its
`.env`. It is made while the node runs, and it is read back from start to end before it counts as
made. It is the same file on PostgreSQL and on SQLite, and no other program is needed.

| Make it | Put it back |
|---|---|
| Admin, **Maintenance** (`<node>/v1/admin?tab=maintenance`): **Make a backup** | the same page: **Restore**, or **Bring a backup file** and then Restore |
| | one person's lost content only: [One account from a backup](#one-account-from-a-backup) |
| on the server: `aimeat backup [file]` | on the server, with the node stopped: `aimeat restore <file>` |
| from another machine: `aimeat backup <file> --url <node> --token <operator token> --password <password>` | `aimeat restore <file> --url <node> --token <operator token> --password <password>` |
| your AI: "make a backup of the server" (`aimeat_admin_backup`) | the operator does it on the page |

**The password.** A backup in the backup folder has no password, as the database and the `.env` beside
it have none. A backup that leaves the server gets one: the download asks for it, and the file is then
encrypted (scrypt and AES-256-GCM). `AIMEAT_BACKUP_PASSWORD` or `--password` gives it on the command
line. A backup that leaves the server needs at least 8 characters. `aimeat backup` on the server makes a
backup with a shorter password too, and warns about it; a restore takes the password the file was made
with, whatever its length. Nobody can open the file without the password, so keep it.

**What a restore does.**

1. It reads the whole file first. A damaged, cut or newer file is refused before anything changes.
2. It keeps what is here now as a backup of its own (`before-restore-…`, the newest two are kept), so
   you can go back with the same button or command.
3. It replaces the database, brings back the files and the node's key, and makes the node id and the
   encryption keys those of the backup. On PostgreSQL this is one transaction: it happens whole or not
   at all. A table that is not the node's stays as it is, and is named.
4. A setting this machine does not have is filled in from the backup, into the `.env` file. A setting
   it has with another value stays, and is named. Settings of the machine itself (the port, the
   database's address, folders, the programs the node may start, a proxy, `NODE_OPTIONS`) are never
   moved, and are named when they are missing here. A backup made by an earlier version may hold some
   of them as ordinary settings: the restore leaves those out too, and names them.

On the page the node checks the file, restarts by itself and does the rest at the start; the page then
says how it went. You stay signed in, unless your account came after the backup was made. The node puts
back the file it checked: when another file stands under its name at the restart, it refuses the
restore, changes nothing and says so on the page. When the node cannot restart itself, the restore waits
for its next start. An `aimeat restore` that you run meanwhile takes its place: the command says that the
waiting one is withdrawn.

**What stays ended.** The data goes back to the backup. Access that ended after the backup was made does
not come back, because the server reads its present database before it replaces it. This holds for every
account that both the present database and the backup have (the same name, made at the same moment):

| What ended or changed since the backup | After the restore |
|---|---|
| A password, a two-step secret, a sign-in address or a lockout | The present one is in force. A person signs in with the password they have now |
| A passkey or a vault device that was removed | It is not there. A passkey added since stays |
| A session that was signed out | It stays signed out. A person who is signed in stays signed in |
| An access token, an app's permission, a connected AI program's sign-in, an ecosystem app | It stays ended, and permissions that were taken away stay away |
| An agent that was removed or got a new key | The agent and what it wrote are there again. Its old key and its tokens do not work until its owner connects it again |
| An account the operator stopped, an operator role that was taken away | It stays so. When nobody would be left as an operator, the backup's operators are operators again, and the log says it |
| A consent, a shared secret, a contact who was blocked or asked for no more mail, a cancelled invitation | It stays ended |
| An invitation or an invitation code that was used | It stays used. When the account that used it is not in the backup, the invitation can be used again |
| A connection to an outside service, a backup computer, a receiver's address, an outside party, a link invitation | A removed one is not in use. An attached MCP server that was removed is there again, switched off |
| A federation peer, a single sign-on connection | A removed one is not there, and the present keys and permissions are in force |

What comes back, because it is data: who is a member of an organism or a sharing group, what was shared
with them, who may read a record or a file, the secrets in a person's vault, and an operator's marks on
content (a hidden app is visible again when the backup is older than the hiding). Look at these after a
restore, and take away again what must not be there.

When the server's [data key](key-rotation.md) was replaced after the backup, the restore writes the
backup's key over the present one. A two-step secret or a credential for an outside service that no key
of the server opens after the restore is then the backup's again, and the server's log says how many. It
is the same when you set the backup's key back yourself before the restore. A person who set up
two-step sign-in after that backup sets it up again, and a webhook or delivery target whose address
changed since sends nothing until its secret is set again.

**An account that was erased after the backup stays erased.** The restore lets nothing sign in with it,
and the server erases it again at the next start, before it answers anybody. The page and the command say
how many such accounts there were. The server finds them in two places: its own log of erasures in the
database it replaces, and the file `erased-accounts.txt` in the backup folder, which answers when that
database is lost. The file has one line for each erased account: a checksum of its name and the time it was
made, the time of the erasure, and which apps the person chose to delete or to leave on the server, as
checksums too. It has no name in it, but a person who can read it can test whether a name they guess was
erased, so protect it as you protect the backups. It is in no backup, so copy it when you move to a new
machine. When every backup from before an erasure is thrown away, the line is no longer needed, and you may
delete the file. When an erasure cannot finish at the start, the account stays closed, the Security page
shows it, and every start tries again.

Only an erasure from after the backup counts. Somebody who registered a freed name before the backup was
made keeps the account, and so does an account that was brought back before it. The person's own choice for
each app is followed. An app they gave to somebody goes to the operator, who can give it again.

**When the erasure itself was wrong** (a mistake, or somebody else did it), a restore on the server can
bring the accounts back: `aimeat restore <file> --with-erased-accounts`. It brings back every account that
was erased after that backup, prints their names, and leaves their lines out of the log of erasures. A
person who asked for the erasure has a right to it, so erase that account again. The Maintenance page and
`--url` do not offer this.

A name that was erased and taken again is another account. When the backup has the earlier account, it is
erased again as above. The later holder is not in that backup, so that account and its sessions end with
the restore.

Going back to the copy the restore made (`before-restore-…`) loses nothing that was made in between, and
brings back no access that somebody ended after the restore. What only the restore changed is again as in
the copy: an attached MCP server or a two-step sign-in that the restore switched off is on. A backup
you made on this server before that restore works the same way. For this the server keeps two files in
the backup folder. `restores.json` lists its restores, and is in every backup too. `restore-left.json`
says what they left different, with checksums in place of names and values, and is in no backup. Keep both when
you move the backup folder. Without them the server cannot tell which side is newer: it then takes the
narrower of the two for the operator role, permissions and stopped agents, and the log says so.

**A new machine.** Install the node, set the database (`DATABASE_URL`, or `AIMEAT_SQLITE_PATH` for
SQLite), and run `aimeat restore <file>` before the first start, then `aimeat start`. It is the same
node: accounts, sessions, agents' tokens and stored secrets work. Everything that ended after the backup
was made works again too, because an empty machine cannot know of it: an access token somebody revoked
(revoke it again on Profile, **Access**), a password somebody changed, an agent somebody removed. An
account somebody erased is the exception when you copy `erased-accounts.txt` from the old server's backup
folder into the new one (`AIMEAT_BACKUP_DIR`) before the restore. So
make the backup you move with last, when the old server no longer takes changes. When the old server
still runs, a restore on it keeps those ended (**What stays ended**, above). Point the address (DNS) to
the new machine, and do not run the old one beside it.

You can also start the new machine first, make an account there and restore on the Maintenance page. The
account you made is replaced by the backup's, also when both have the same name: you sign in with the
old server's password, and the agents and AI programs of the old server stay connected.

**In a container** the filled-in settings go to a `.env` file in the working directory, which
disappears with the container. The page names them; move them to the container's environment.

**A file from another node.** A backup holds database functions and keys, so whoever restores one
decides what the server runs. The node knows the files it made itself. For any other file it writes a
one-time code into its own log and asks for it, so a stolen sign-in is not enough. From the server's
own machine and on the command line no code is asked. A file that is brought here gets a name of its
own and never replaces another backup.

**Several processes** (`AIMEAT_NODE_PROCESSES=multiple`): stop every process and use the command.

**Who.** The operator. An operator's agent with `operator:admin` lists and makes backups; downloading,
bringing, restoring and removing are the operator's own acts. Each act is on the operator trail.

**What is not in it:** files people keep in a storage of their own (`AIMEAT_OWNER_FILE_STORES`; their
rows are there and keep pointing to that storage), other databases and the roles of the PostgreSQL
server, and logs written to files. On a server that a provider runs for you, the settings that the
provider holds stay out, and are named.

**Where and how much.** `AIMEAT_BACKUP_DIR` (`./data/backups`) needs as much free space as the
database takes, twice that for a restore. When each release is installed into a folder of its own, set
it to a folder outside them, so that removing an old release removes no backup, and give the folder
to the node's own user only (mode 700). The node makes no backups on a schedule: put
`aimeat backup` in cron or a systemd timer, and copy the files to another machine.

This is run end to end on both databases by `test/e2e-node-backup.ts`, the restore on a new machine
included.

**With Docker** the backups, the data exports and the sign-in failure log go to `/data` in the
container (`/app/data` is the same folder), and both compose files keep `/data` on a volume. A
container started without a volume there loses its backups when it is removed. The volume is on the
same machine as the database, so copy the backups to another one.

## One account from a backup

When one person has lost something, for example by deleting it, the operator brings it back from a
backup without restoring the whole node. The node keeps running, and no other account is touched.

1. Admin, **Accounts and operators** (`<node>/v1/admin?tab=owners`): open the menu of the account's row,
   choose **Restore from a backup**, choose the backup and press **Compare**. The comparison changes
   nothing. It lists what is missing from the account now and what is different.
2. Leave **Bring back everything that is missing** on, or pick one by one. Of what is different, pick only
   what the backup's version replaces. Nothing is picked for you.
3. Press **Restore**. The result says what came back, what did not and why.

Your AI does the same with `aimeat_admin_account_restore`, and a program over REST:

```bash
NODE=https://example.org; BACKUP=<id of the backup, from GET /v1/admin/backups>
curl -X POST $NODE/v1/admin/owners/alice/restore/compare -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d "{\"backup\":\"$BACKUP\"}"
# until "running" is null; "comparison" has the lists
curl $NODE/v1/admin/owners/alice/restore -H "Authorization: Bearer $TOKEN"
# everything that is missing, and nothing replaced
curl -X POST $NODE/v1/admin/owners/alice/restore -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d "{\"backup\":\"$BACKUP\"}"
```

**What comes back:** the person's memory and that of their present agents, their chats, files, apps with
every version and what the person's apps keep, the workspaces of an organism whose only member they are, their
messages, their companies' books and the links of their knowledge. In an organism with other members, only the
table rows this account itself wrote come back, and only into a workspace that is still there. The pages and
records there belong to the organism, and its workspace has its own bin.

**What does not:** passwords, keys and permissions, connections to other services, agents that were removed
and what they stored, content an operator removed, content that was already in the bin or whose time had
ended, the settings of an organism or a workspace, what another person wrote, and the files of a storage the
person keeps of their own. Workflows, schedules, automatic replies, report subscriptions and saved searches
stay away too, because the server would start working in the person's name by itself. The person makes them
again. A price and the list of who may read an app's data come back only together with
their app. The result counts these by reason.

- **An app that comes back** is not bound to its organism again. The person binds it. An app that was open to
  an organism the person has left since opens only for the person. An app you hid before the backup and have
  shown again since is not hidden.
- **A living document comes back paused.** The person starts it on the Living page. One that is replaced keeps
  its present state.
- **An organism the person shared with others when the backup was made** gives back only the
  rows the person wrote, also when the others have left it since.
- **An agent that was removed and made again under the same name** does not get what the earlier one stored.
- **A company comes back without its register check** and without the people who sign for it. The person adds
  them again.

- **A deleted account is not restored**, because the deletion was somebody's decision and it holds. Open a
  closed account again instead. When the name belonged to another account at the time of the backup, the
  answer is `OTHER_ACCOUNT` and nothing is given.
- **Only a backup this server made is used.** A file from another server could hold anything under the
  person's name.
- **What is replaced:** a memory record and a workspace row keep their present content as an earlier
  version. A file and a row of an app lose it, so make a backup first when you are not sure.
- **Visibility comes back as it was.** What was public in the backup is public again. Who may read a thing
  that is replaced stays as it is now.
- **The person's storage limit does not stop a restore**, so the account can be over its limit after it. It
  then writes nothing new until there is room.
- **A message is the person's own copy of it.** The copy can hold the name of somebody who has deleted their
  account since.
- **Sending the same restore again** brings nothing twice. The person reads both the comparison and the
  restore in their account history.
- The result stays for an hour in the process that did the work. With `AIMEAT_NODE_PROCESSES=multiple` the
  answer is 409 `STOP_EVERY_PROCESS`: run the node with one process for the restore.

This is run on both databases by `test/e2e-account-restore.ts` and `test/e2e-account-restore-limits.ts`.

## What a node is

The parts, for whoever backs them up with other tools (below) or looks for one of them.


A node is three things together, and a fourth when its files are kept in a bucket. Back up all of
them, at the same time, and keep them together.

| Part | Where | Why it matters |
|---|---|---|
| **The database** | SQLite: the file `AIMEAT_SQLITE_PATH` names (and its `-wal` and `-shm` files beside it). PostgreSQL: the database `DATABASE_URL` names | every account, record, workspace, app and setting. With `AIMEAT_FILE_STORE=database` (the default) **stored files are inside the database** (the `StorageFile` table), so the database backup contains them |
| **The file store**, when it is not the database | the bucket (`AIMEAT_FILE_STORE=s3`) or container (`azure`) and its folder (`AIMEAT_FILE_STORE_PREFIX`), and the storage a person connects of their own (`AIMEAT_OWNER_FILE_STORES`) | the bytes of the stored files. The database backup holds only their rows. Turn on object versioning in the bucket: the node's daily sweep removes objects in its folder that no file of the node names, so after a restore of an older database, objects written after that backup are no longer named and can be removed |
| **The secrets** | `.env`, or wherever the process manager sets the variables | `AIMEAT_ENCRYPTION_KEY` (or `AIMEAT_TOTP_ENCRYPTION_KEY` when the first is not set) encrypts every stored secret: AI keys, vault entries, two-step sign-in secrets, attached MCP server tokens. On a node that has a second data key (a [key rotation](key-rotation.md) started or finished), also `AIMEAT_ENCRYPTION_KEY_1` and `AIMEAT_ENCRYPTION_KEY_CURRENT`: a restore without them opens no secret sealed under key 1. `AIMEAT_KEY_PASSPHRASE` protects the node's key |
| **The node's key** | `~/.aimeat/nodes/<node id>/node-key.json`, or the file `AIMEAT_NODE_KEY_PATH` names | the node's identity: the key every token and federation message is signed with. The database holds a sealed copy too, which opens only with the same secrets |

Never change the encryption key or the key passphrase on a running node, and never restore a
database under different values. A different encryption key leaves every stored secret unreadable.
A node whose sealed key copy does not open, and that finds no key file with the same identity,
refuses to start and names the variable; it never makes a new identity, because that would break
every issued token and every peer that pinned it.

Docker: the compose files keep the database on a volume but **not the key directory**. Put the key
file on a volume (`AIMEAT_NODE_KEY_PATH`), and back that volume up with the database.

## What is not a backup

- **`GET /v1/admin/backup`** answers a JSON export of accounts, agents, actions, boards and each agent's
  memory and transactions. It contains no credential, and none of the records people keep under their
  own accounts, organisms, workspaces, apps or files. It is there for a program that reads those rows;
  `aimeat backup` and the Maintenance page wrote this file before 2026-12-24. `POST /v1/admin/restore`
  imports such a file, and so do `aimeat restore <file.json>` and the page's **Bring a backup file**.
  The answer counts, per kind, the rows it imported, the rows it skipped because they already exist
  (`skipped_duplicates`) and the rows that failed for any other reason (`failed`, with the first errors
  in `failures`); `restored` is `true` only when nothing failed.
  An agent that was removed since the backup comes back with what it wrote, and its old key and tokens do
  not work until its owner connects it again (`reconnect` names these agents), as in a whole restore. The
  import reads this from the account: when the account is on the node and the agent is not, the agent was
  removed. When the same import brings the account back, as on a new machine, its agents keep their keys.
  Everything else the operator in person restores as it is. When an agent holding `operator:admin` restores,
  accounts come back without the operator role and agents without the permissions that agent does not
  hold itself (`left_out` names them), and it writes a memory record only to the agent whose list the
  record is in, never one that only the server or the operator writes: those are counted in `failed`.
  An agent row with no permission list comes back with none.
- **A person's own export** (their account export, memory export, apps backup) is theirs to take; it is
  described in the [data ownership guide](../data-ownership.md). It is not a node backup either.

## With the database's own tools: SQLite

The node runs SQLite in write-ahead mode, so recent writes may sit in the `-wal` file beside the
database.

**Back up, node stopped** (the simplest form, and the one exercised below):

```bash
systemctl stop aimeat                                   # or however the node runs
cp /var/lib/aimeat/aimeat.db*  /backup/aimeat-$(date +%F)/   # the .db, .db-wal and .db-shm together
cp /opt/aimeat/aimeat/.env     /backup/aimeat-$(date +%F)/
cp ~aimeat/.aimeat/nodes/<node id>/node-key.json /backup/aimeat-$(date +%F)/
systemctl start aimeat
```

**Back up, node running:** copy the database with SQLite's own online backup, which writes one
consistent file, for example `sqlite3 /var/lib/aimeat/aimeat.db ".backup '/backup/aimeat.db'"`. Do not
copy the live `.db` file alone: it can miss what is still in the `-wal` file. The online form and the
stopped-node copy above are both run end to end by `test/e2e-backup-restore.ts`: a record, a stored
file and a sealed secret come back, and a session issued before the backup still works.

**Restore:** stop the node, put the database files (all of those you backed up), `.env` and the key
file back in their places, and start it.

## With the database's own tools: PostgreSQL

For a large database that already has dumps, replication or archiving of its own.

**Back up, node running:**

```bash
pg_dump --format=custom --file=/backup/aimeat-$(date +%F).dump "$DATABASE_URL"
```

plus `.env` and the key file, as above.

**Restore** into an empty database of the same name, or a new one that `DATABASE_URL` then names:

```bash
systemctl stop aimeat
createdb aimeat_restored
pg_restore --no-owner --dbname=aimeat_restored /backup/aimeat-2026-10-12.dump
# set DATABASE_URL to the restored database, then
systemctl start aimeat
```

At start the node applies any migration the backup does not have yet, in order, each once; so a
backup taken on an older version restores onto a newer one. Restoring a newer backup onto an older
version is not supported. This procedure is run end to end by `test/e2e-backup-restore.ts` on
PostgreSQL wherever `pg_dump` and `pg_restore` are installed, which the nightly sweep's machine has;
without them that half of the test reports itself as skipped.

## Test the restore

A backup is proven only by a restore. Once a month, and after every change to how the node is
installed:

1. Restore the backup onto a separate machine, or the same machine on another port with
   `AIMEAT_PORT`, using the same `.env` values and the same key file.
2. `GET /v1/health` answers `status: healthy`, with `subsystems.storage.healthy: true`.
3. `GET /v1/build` shows the version you expect.
4. Sign in as an operator and read a record you know was written before the backup.
5. Stop the test node. Do not let it run beside the real one with the same identity and the same
   federation peers.

**Exercised on 2026-10-12** on SQLite, with a sandbox node: a record was written, the node stopped and
its database files copied, the record deleted, the node stopped again, the copied files put back, and
the node started. The record read back as written:

```
WRITE  ops.restore-probe -> HTTP 201
READ   ops.restore-probe -> HTTP 200 {"note":"restore probe written before the backup"}
(stop, copy sandbox-40602.db, .db-wal and .db-shm aside, start)
DELETE ops.restore-probe -> HTTP 200 {"deleted":true,"restorable_until":"2026-10-18T21:32:28.822Z"}
READ   ops.restore-probe -> HTTP 404 NOT_FOUND
(stop, copy the three files back, start)
READ   ops.restore-probe -> HTTP 200 {"note":"restore probe written before the backup"}
```

## How often, and how long

- Take a backup before every update (the update procedure in [upgrading](upgrading.md) says so) and on
  a schedule that matches how much work you can afford to lose.
- Keep backups off the machine, encrypted: the database holds people's data and the `.env` holds the
  key to their secrets. Keep the two in separate places or encrypt the set.
- A record a person deleted, or an account a person erased, leaves the node but stays in every older
  backup until that backup is thrown away. Decide how long you keep backups, say it in your privacy
  notice, and remember it when you restore: a restore brings back the records that were deleted after the
  backup. An account that was erased stays erased when the node's own restore does the work (**What stays
  ended**, above). With the database's own tools it comes back with the password and the access it had
  then. Erase it again.
