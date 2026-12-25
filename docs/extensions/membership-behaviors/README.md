# membership-behaviors

Group membership management extension for AIMEAT nodes. Provides join policies (open, approval-required, invite-only), roles, and membership lifecycle actions.

A group here is a record in this extension's own memory. The field names say `organism`, but it is not a platform organism (those have their own membership, at `/v1/organisms`); this extension is an example of how an extension keeps a membership list of its own.

## Prerequisites

- An AIMEAT node at 3.26 or later. The node ships this extension in `docs/extensions/`.

## Installation

The operator installs it with one call, and it is active at once:

```bash
curl -X POST https://your-node/v1/admin/extensions/available/membership-behaviors/install \
  -H "Authorization: Bearer $OPERATOR_TOKEN"
```

## Actions

### create

Create a group. The caller becomes its creator and first admin. The other actions need the group to exist.

```
POST /v1/ext/membership-behaviors/create
{ "organismKey": "org.hiking-club", "name": "Hiking club", "join_policy": "approval_required", "max_members": 200 }
```

`join_policy` is `open` when left out and `max_members` is 10,000. A second `create` with the same key is refused.

### join

Join an organism. Behavior depends on the organism's `join_policy`:

- **open** (default) -- caller is added as a member immediately.
- **approval_required** -- a join request is created. An admin must call `review-request` to approve or reject it.
- **invite_only** -- fails unless the caller has a pending invite (created via `invite`). If an invite exists, the caller is added as a member.

```
POST /v1/ext/membership-behaviors/join
{ "organismKey": "org.hiking-club", "message": "I love hiking!" }
```

### invite

Invite a user to join an organism. Only the organism creator or members with the `admin` role can send invites. The invitee must then call `join` to accept.

```
POST /v1/ext/membership-behaviors/invite
{ "organismKey": "org.hiking-club", "inviteeGhii": "alice@your-node" }
```

### leave

Leave an organism. The organism creator cannot leave; they must transfer ownership first.

```
POST /v1/ext/membership-behaviors/leave
{ "organismKey": "org.hiking-club" }
```

### promote

Change a member's role between `member` and `admin`. Only the organism creator or existing admins can promote or demote members. The creator cannot be demoted.

```
POST /v1/ext/membership-behaviors/promote
{ "organismKey": "org.hiking-club", "memberGhii": "alice@your-node", "role": "admin" }
```

### review-request

Approve or reject a pending join request (for organisms with `approval_required` policy). Only the organism creator or admins can review requests. Approved users are added as members automatically.

```
POST /v1/ext/membership-behaviors/review-request
{ "organismKey": "org.hiking-club", "requestId": "jr-1709500000000-a1b2", "decision": "approve" }
```

## Refusals

A refused call changes nothing. The node answers `EXTENSION_REFUSED` with the status below, the code in `error.details.reason` and the explanation in `error.message`.

| Reason | Status | When |
|---|---|---|
| `INVALID_INPUT` | 400 | A field is missing or wrong |
| `ACCESS_DENIED` | 403 | `join` to an `invite_only` group without an invitation |
| `ROLE_DENIED` | 403 | `invite`, `promote` or `review-request` by someone who is not an admin |
| `ORGANISM_NOT_FOUND` | 404 | No group has that `organismKey` |
| `MEMBER_NOT_FOUND` | 404 | `promote` of someone who is not a member, or `leave` by someone who is not one |
| `JOIN_REQUEST_NOT_FOUND` | 404 | No pending request has that `requestId` |
| `ALREADY_EXISTS` | 409 | `create` with a key that is in use |
| `ALREADY_MEMBER` | 409 | `join` by a member, or `invite` of one |
| `ALREADY_INVITED` | 409 | `invite` of someone whose invitation is pending |
| `ALREADY_REQUESTED` | 409 | `join` by someone whose request is pending |
| `CAPACITY_CONFLICT` | 409 | `join` to a group that has `max_members` members |
| `CREATOR_CONFLICT` | 409 | The creator leaves, or is made a plain `member` |

Version 1.2.0 gave the refusals these codes. Before it, each answered `EXTENSION_ERROR` with status 500.

## Membership Flows

### Open Join

```
User -> join(organismKey) -> joined (role: member)
```

### Approval-Required Join

```
User   -> join(organismKey, message) -> pending (requestId returned)
Admin  -> review-request(organismKey, requestId, "approve") -> approved (user added)
```

### Invite-Only Join

```
Admin  -> invite(organismKey, inviteeGhii) -> invited
Invitee -> join(organismKey) -> joined (role: member)
```

## Data Stored in Memory

The extension stores its data in its own namespace, `ext:membership-behaviors`. The group record is public; who belongs to a group, and who asked to join, is personal data and is written private.

| Key pattern | Contents |
|---|---|
| `{organismKey}` | The group: `name`, `join_policy`, `max_members`, `creator_ghii`, `createdAt`. Public. |
| `{organismKey}.members` | Object with `members` array. Each entry has `ghii`, `role`, `status`, `joinedAt`, and optionally `invitedBy`, `invitedAt`, `promotedBy`, `promotedAt`, `approvedBy`. |
| `{organismKey}.join-requests` | Object with `requests` array. Each entry has `id`, `ghii`, `message`, `status` (`pending`, `approved`, `rejected`), `createdAt`, and optionally `reviewedBy`, `reviewedAt`. |

## Roles

| Role | Capabilities |
|---|---|
| `member` | Can leave the organism |
| `admin` | Can invite, promote/demote members, and review join requests |
| `creator` | Same as admin. Determined by matching `organism.creator_ghii`. Cannot be demoted or leave. |

## Limits

- **Memory:** 64 MB
- **Timeout:** 5000 ms per action
- **Max API calls:** 50 per action invocation
- **Max members:** Configured per organism via `max_members` (default: 10,000)
