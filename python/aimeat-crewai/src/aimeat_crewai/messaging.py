"""
Interactive messages (federated AskUserQuestion) -- crew-facing helpers.

A crew can ask a person a STRUCTURED question through the AIMEAT inbox instead of free text: a set of
option-based questions the human answers by tapping choices (radio / checkbox) plus an "Other" freeform,
then Send. The answer comes back as a normal reply whose `interactive.answers` carries the machine-readable
picks keyed by question id. This module wraps that round-trip for deterministic / scripted crews:

    from aimeat_crewai import serve_client, build_question, ask, read_answers

    api = serve_client("company-crew")              # loopback serve daemon (auto-auth as the agent)
    q = build_question("env", "Which environment?",
                       [("prod", "Production"), ("staging", "Staging")], required=True)
    sent = ask(api, "alice@aimeat-fi-001-genesis", [q])   # -> {"message_id", "conversation_id"}

    # later, when a dm.inbound with interactive == "answers" wakes the daemon (or just poll):
    got = read_answers(api, sent["conversation_id"])      # -> {"answers_for", "answers": {qid: {...}}, "answered_by"}
    # in a group chat, for one person's decision: read_answers(..., answered_by="alice@aimeat-fi-001-genesis")

A CrewAI LLM agent does not need this module -- it can call the `aimeat_dm_ask` MCP tool directly. These
helpers exist for crews that talk REST through the serve loopback (the same path `aimeat connect call`
uses). Mirrors the node contract in aimeat/src/models/message-schemas.ts (the node schema wins on any
mismatch).

Changelog:
  unreleased -- 2026-12-26 -- read_answers() returns the newest answer: it took the node's list for
    oldest first and returned the oldest one. The result says who answered (`answered_by`), and the
    argument of that name takes one person's answers only. answers_from_dm() returns the answer its
    event announces. ask() returns both ids for a question sent into a group. ServeClient follows the
    serve daemon to a new address (security review portion 83).
  0.41.2 -- 2026-11-15 -- open_group() refuses an empty subject, a subject over 200 characters and an
    empty body with AimeatMessagingError before it sends: the node refused all three with a 400.
  unreleased -- 2026-10-21 -- Group chat: open_group(), group_members(), change_group_members(),
    leave_group(), group_invitations() and answer_group_invitation() over /v1/messages/groups
    (a node release after 4.1.2).
  unreleased -- 2026-10-08 -- ask() takes ai_provenance and ai_provenance_id and returns the
    ai_provenance_id the node recorded. POST /v1/messages stripped both until node 3.25 (aiprov D5),
    so a REST crew could not say how its question was made.
  0.29.0 -- 2026-09-24 -- ServeClient sends the serve daemon's secret on every request: the one
    serve_client() read with the port, or the one serve.json names for the port it is given. The
    daemon refuses a request without it since connector schema 3 (secaudit 2026-09, A9-1).
  0.9.0 -- New: ask() / read_answers() / answers_from_dm() / build_question() + serve_client() for
    federated AskUserQuestion. The on_dm wake already carries `interactive` ("questions" | "answers" |
    None) so a handler can tell a question it should answer from an answer to one it asked; read_answers
    fetches the structured picks for the latter. Requires AIMEAT >= 1.31 (the `interactive` field +
    aimeat_dm_ask).
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from .loopback import FollowsServeDaemon

try:
    import requests
except ImportError as exc:  # pragma: no cover
    raise ImportError(
        "The `requests` package is required for messaging helpers. Install: pip install requests"
    ) from exc


class AimeatMessagingError(RuntimeError):
    """A federated-inbox messaging helper failed (bad input or a non-2xx node response)."""


class ServeClient(FollowsServeDaemon):
    """Minimal REST client against the loopback `aimeat connect serve` daemon. The daemon proxies any
    `/v1/...` path over its persistent tunnel and holds the agent's bearer token; the Authorization
    header here carries the DAEMON's secret from serve.json, which it requires on every request, and
    `X-Aimeat-Agent` selects which registered agent the call runs as. A daemon that is started again
    has another address: the client takes it from serve.json (loopback.py)."""

    def __init__(
        self, base_url: str, agent_name: str | None = None, session: Any = None, secret: str | None = None,
    ) -> None:
        # `agent_name` is what ROUTES, so on a daemon holding two owners it must be the full GAII:
        # a bare name that two owners share is refused there by design, and rightly. A single-owner
        # daemon resolves a bare name as it always did. daemon.AgentIdentity.gaii is the value to
        # pass — read from the credential rather than assembled.
        self.agent_name = agent_name
        session = session or requests.Session()
        if agent_name:
            session.headers.update({"X-Aimeat-Agent": agent_name})
        self._bind(base_url, session, secret, f"serve-client:{agent_name or 'primary'}")

    def get(self, path: str, **kwargs: Any) -> Any:
        self._follow()
        kwargs.setdefault("timeout", 15)
        return self.session.get(f"{self.base_url}{path}", **kwargs)

    def post(self, path: str, **kwargs: Any) -> Any:
        self._follow()
        kwargs.setdefault("timeout", 15)
        return self.session.post(f"{self.base_url}{path}", **kwargs)


def serve_client(agent_name: str | None = None, *, base_url: str | None = None, **ensure_kwargs: Any) -> ServeClient:
    """Build a ServeClient pointed at the loopback serve daemon, auto-starting it if needed (via
    ensure_serve). Pass `base_url` to skip discovery (e.g. a node URL in a test)."""
    if base_url:
        return ServeClient(base_url, agent_name)
    # Local import: keeps this module crewai-free.
    from .mcp_client import ensure_serve, serve_secret
    disc = ensure_serve(**ensure_kwargs)
    port = disc["port"]
    agent = agent_name or ((disc.get("agents") or [{}])[0].get("agent"))
    return ServeClient(f"http://127.0.0.1:{port}", agent, secret=serve_secret(disc))


def build_question(
    qid: str,
    prompt: str,
    options: Sequence[Any],
    *,
    header: str | None = None,
    multi_select: bool = False,
    allow_other: bool = True,
    required: bool = False,
) -> dict[str, Any]:
    """Build one interactive question. `options` accepts (id, label) pairs, {"id","label"} dicts, or bare
    strings (label == id). Mirrors InteractiveQuestion in the node schema."""
    norm: list[dict[str, str]] = []
    for o in options:
        if isinstance(o, Mapping):
            oid = str(o["id"])
            norm.append({"id": oid, "label": str(o.get("label", oid))})
        elif isinstance(o, (tuple, list)) and len(o) == 2:
            norm.append({"id": str(o[0]), "label": str(o[1])})
        else:
            norm.append({"id": str(o), "label": str(o)})
    if not norm:
        raise AimeatMessagingError("a question needs at least one option")
    return {
        "id": str(qid),
        "header": (str(header) if header else str(qid))[:80],
        "prompt": str(prompt),
        "options": norm,
        "multiSelect": bool(multi_select),
        "allowOther": bool(allow_other),
        "required": bool(required),
    }


def ask(
    api: Any,
    to: str,
    questions: Sequence[Mapping[str, Any]],
    *,
    body: str | None = None,
    subject: str | None = None,
    conversation_id: str | None = None,
    submit_label: str | None = None,
    ai_provenance: Mapping[str, Any] | None = None,
    ai_provenance_id: str | None = None,
) -> dict[str, Any]:
    """Send a structured (interactive) question to `to` (owner@node, agent#owner@node, or eco:app#owner@node).
    `api` is any object with `.post(path, json=...)` (a ServeClient or the daemon's api). Returns
    {"message_id", "conversation_id", "ai_provenance_id"}.

    `ai_provenance` says how the intro and the questions were made ({"level": "ai-generated",
    "model": "<your model id>", ...}); the node records it on the message. Without it the node
    records an agent's message as model-written with no human review. Declaring needs the
    provenance:write scope: without it the node refuses the send (403 SCOPE_DENIED) and this raises.
    `ai_provenance_id` attaches a record the node already minted for you instead."""
    if not questions:
        raise AimeatMessagingError("ask() needs at least one question")
    interactive: dict[str, Any] = {"role": "questions", "v": 1, "questions": list(questions)}
    if submit_label:
        interactive["submitLabel"] = submit_label
    payload: dict[str, Any] = {"to": to, "interactive": interactive}
    if body:
        payload["body"] = body
    if subject:
        payload["subject"] = subject
    if conversation_id:
        payload["conversation_id"] = conversation_id
    if ai_provenance:
        payload["ai_provenance"] = dict(ai_provenance)
    if ai_provenance_id:
        payload["ai_provenance_id"] = ai_provenance_id
    resp = api.post("/v1/messages", json=payload)
    if getattr(resp, "status_code", 0) >= 300:
        raise AimeatMessagingError(f"dm ask failed: {getattr(resp, 'status_code', '?')} {_body_text(resp)}")
    data = _json(resp).get("data") or {}
    msg = data.get("message") or {}
    # A send into a group chat answers with the two ids beside each other and no `message`.
    return {"message_id": msg.get("id") or data.get("message_id"),
            "conversation_id": msg.get("conversationId") or data.get("conversation_id"),
            "ai_provenance_id": data.get("ai_provenance_id")}


def _thread_answers(api: Any, conversation_id: str) -> list[dict[str, Any]]:
    """The messages of a thread that carry answers, the newest first."""
    resp = api.get(f"/v1/messages/agent-thread/{conversation_id}")
    if getattr(resp, "status_code", 0) >= 300:
        raise AimeatMessagingError(f"read thread failed: {getattr(resp, 'status_code', '?')} {_body_text(resp)}")
    msgs = (_json(resp).get("data") or {}).get("messages") or []
    found = [m for m in msgs if isinstance(m, dict)
             and isinstance(m.get("interactive"), dict) and m["interactive"].get("role") == "answers"]
    timed = [(at, m) for m in found if (at := _sent_at(m)) is not None]
    untimed = [m for m in found if _sent_at(m) is None]
    # The node lists newest first. Sorting by the time holds whatever the order of the list is, and
    # the sort keeps the list's own order for two answers of one moment. Without times the last one
    # listed comes first, as before.
    return [m for _at, m in sorted(timed, key=lambda pair: pair[0], reverse=True)] + untimed[::-1]


def _sent_at(message: Mapping[str, Any]) -> datetime | None:
    try:
        at = datetime.fromisoformat(str(message.get("createdAt")))
    except ValueError:
        return None
    return at if at.tzinfo is not None else at.replace(tzinfo=UTC)


def _as_answer(message: Mapping[str, Any]) -> dict[str, Any]:
    inter = message["interactive"]
    return {
        "answers_for": inter.get("answersFor"),
        "answers": inter.get("answers") or {},
        "message_id": message.get("id"),
        "answered_by": message.get("senderGhii"),
    }


def read_answers(
    api: Any, conversation_id: str, *, answers_for: str | None = None, answered_by: str | None = None,
) -> dict[str, Any] | None:
    """Read the latest interactive ANSWERS in a thread (this agent's view). Returns
    {"answers_for", "answers": {qid: {"selected": [...], "other": ...}}, "message_id", "answered_by"} or
    None if no answer yet. Pass `answers_for` to require the answer be to a specific question message id.

    IN A GROUP CHAT EVERY MEMBER CAN ANSWER, and the newest answer is returned, whoever gave it:
    `answered_by` in the result is the sender's full identity (owner@node, agent#owner@node). When the
    decision is one person's, pass `answered_by=` with that identity, and other members' answers are
    passed over."""
    for m in _thread_answers(api, conversation_id):
        if answers_for and m["interactive"].get("answersFor") != answers_for:
            continue
        if answered_by and m.get("senderGhii") != answered_by:
            continue
        return _as_answer(m)
    return None


def answers_from_dm(api: Any, event: Mapping[str, Any]) -> dict[str, Any] | None:
    """Convenience for an on_dm handler: if `event` is an ANSWERS wake (event["interactive"] == "answers"),
    fetch and return the structured answers it announces; else None.

    The answer returned is the event's own message. When that message is not in the thread this agent
    reads, it is the newest answer of the same sender. `answered_by` says who answered, as in
    read_answers()."""
    if (event or {}).get("interactive") != "answers":
        return None
    conv = event.get("conversationId")
    if not conv:
        return None
    found = _thread_answers(api, conv)
    own = [m for m in found if event.get("id") and m.get("id") == event["id"]]
    sender = event.get("senderGhii")
    same_sender = [m for m in found if not sender or m.get("senderGhii") == sender]
    for m in own or same_sender:
        return _as_answer(m)
    return None


def _group_call(api: Any, method: str, path: str, payload: Mapping[str, Any] | None, what: str) -> dict[str, Any]:
    resp = api.post(path, json=dict(payload or {})) if method == "post" else api.get(path)
    if getattr(resp, "status_code", 0) >= 300:
        raise AimeatMessagingError(f"{what} failed: {getattr(resp, 'status_code', '?')} {_body_text(resp)}")
    return _json(resp).get("data") or {}


def _as_owner(payload: dict[str, Any], as_owner: bool) -> dict[str, Any]:
    if as_owner:
        payload["as_owner"] = True
    return payload


def open_group(
    api: Any,
    members: Sequence[str],
    subject: str,
    body: str,
    *,
    as_owner: bool = False,
    ai_provenance: Mapping[str, Any] | None = None,
    ai_provenance_id: str | None = None,
) -> dict[str, Any]:
    """Open a group chat with `members` (account names, owner@node, agent#owner@node) of the node, and
    send its first message. A person whose contacts accept you joins at once; anybody else is invited
    and sees the group only after accepting. Returns the group (conversation_id, subject, manager,
    participants, invited) and `members`, one {identity, result} per name given, where result is
    "added", "invited" or "refused" (with code and message). Write in the group afterwards with
    POST /v1/messages and the conversation_id. `as_owner=True` opens it in your owner's name and needs
    the messages:send-as-owner scope. Mirrors POST /v1/messages/groups (the node wins on a mismatch).

    `subject` is the group's name: 1 to 200 characters once the spaces around it are taken off.
    `body` is the first message and must hold more than spaces. The node refuses a group without
    either (GroupCreateSchema), so this raises AimeatMessagingError before anything is sent."""
    if not members:
        raise AimeatMessagingError("open_group() needs at least one member")
    if not isinstance(subject, str) or not subject.strip():
        raise AimeatMessagingError("open_group() needs a subject: the group's name, 1 to 200 characters")
    if len(subject.strip()) > 200:
        raise AimeatMessagingError(
            f"open_group() takes a subject of at most 200 characters; this one has {len(subject.strip())}"
        )
    if not isinstance(body, str) or not body.strip():
        raise AimeatMessagingError("open_group() needs a body: a group opens with a first message")
    payload: dict[str, Any] = {"members": list(members), "subject": subject, "body": body}
    if ai_provenance:
        payload["ai_provenance"] = dict(ai_provenance)
    if ai_provenance_id:
        payload["ai_provenance_id"] = ai_provenance_id
    return _group_call(api, "post", "/v1/messages/groups", _as_owner(payload, as_owner), "open group")


def group_members(api: Any, conversation_id: str) -> dict[str, Any]:
    """Who is in a group you are in: subject, manager, participants, invited, you_manage."""
    return _group_call(api, "get", f"/v1/messages/groups/{conversation_id}", None, "read group")


def change_group_members(
    api: Any, conversation_id: str, *, add: Sequence[str] = (), remove: Sequence[str] = (), as_owner: bool = False,
) -> dict[str, Any]:
    """Add or remove members. Only the group's manager may; adding follows the rule of open_group()."""
    if not add and not remove:
        raise AimeatMessagingError("change_group_members() needs somebody to add or remove")
    payload: dict[str, Any] = {}
    if add:
        payload["add"] = list(add)
    if remove:
        payload["remove"] = list(remove)
    return _group_call(api, "post", f"/v1/messages/groups/{conversation_id}/members", _as_owner(payload, as_owner), "change members")


def leave_group(api: Any, conversation_id: str, *, as_owner: bool = False) -> dict[str, Any]:
    """Leave a group. When the manager leaves, the next person in it manages it."""
    return _group_call(api, "post", f"/v1/messages/groups/{conversation_id}/leave", _as_owner({}, as_owner), "leave group")


def group_invitations(api: Any) -> list[dict[str, Any]]:
    """The group chats you are invited to and have not answered."""
    return list(_group_call(api, "get", "/v1/messages/groups/invitations", None, "list invitations").get("invitations") or [])


def answer_group_invitation(api: Any, conversation_id: str, accept: bool, *, as_owner: bool = False) -> dict[str, Any]:
    """Accept (True) or decline (False) an invitation. After accepting you get what is written from then on."""
    payload: dict[str, Any] = {"accept": bool(accept)}
    return _group_call(api, "post", f"/v1/messages/groups/{conversation_id}/invitation", _as_owner(payload, as_owner), "answer invitation")


def _json(resp: Any) -> dict[str, Any]:
    try:
        return resp.json() or {}
    except Exception:  # noqa: BLE001 -- a response that will not parse is an empty body to the caller  # pragma: no cover
        return {}


def _body_text(resp: Any) -> str:
    try:
        return resp.text[:300]
    except Exception:  # noqa: BLE001 -- a response with no readable text is an empty string to the caller  # pragma: no cover
        return ""
