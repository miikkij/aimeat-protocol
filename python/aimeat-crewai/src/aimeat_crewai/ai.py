"""
The node's AI for a crew: a CrewAI LLM that calls the node's OpenAI-compatible route, and the list
of what the caller can do with AI.

``node_llm()`` returns a ``crewai.LLM`` whose base URL is the node's ``/v1/llm`` route and whose API
key is this agent's bearer token. Every completion the crew makes through it then goes through the
node's own gate: the owner's model policy, the key order (the agent's own key, then the owner's,
then the server's), the owner's daily budget, the agent's cap and the usage record. The crew holds
no provider key.

``capabilities()`` reads ``GET /v1/ai/capabilities``: for each capability (text, vision, files,
image, speech, transcription, embed) whether it is on for this caller, the model and provider a
call would use and its price, and for one that is off the reason and the fix. Read it at start-up
and build the crew on what is on, rather than finding out from a refused call.

HOW CREWAI REACHES THE ROUTE (verified by ``tests/test_ai.py`` against a local HTTP server).
``LLM(model="openai/<id>", base_url=..., api_key=...)`` works on both code paths CrewAI has:

  CrewAI 1.x routes an ``openai/`` model with a ``base_url`` to its native OpenAI provider (the
  ``openai`` SDK) as a custom OpenAI-compatible endpoint, whatever the id is. LiteLLM is not used
  and does not need to be installed.

  CrewAI before 1.0, and 1.x with ``is_litellm=True``, go through LiteLLM, which treats the
  ``openai/`` prefix as "an OpenAI-compatible server at ``api_base``".

Both send ``POST <base_url>/chat/completions`` with ``Authorization: Bearer <api_key>`` and the id
after the ``openai/`` prefix as the body's ``model``. No trailing ``/v1`` and no environment
variable is needed.

Changelog:
  0.45.4 -- 2026-12-26 -- A `node_llm()` object asks for the address and the credential before each
    call. It kept the ones it was made with, so after a serve daemon restart it sent the crew's prompts
    to the old port (security review portion 83).
"""
from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any

from .credentials import AGENT_HEADER, jwt_expiry, stored_agent_token_file
from .decide import (
    DecideError,
    DecideRefused,
    DecideUnreachable,
    _call,
    _Node,
    _node,
)
from .loopback import FollowsServeDaemon
from .paths import aimeat_home

__all__ = [
    "CAPABILITIES",
    "NODE_CHOOSES_MODEL",
    "AiError",
    "AiRefused",
    "AiUnreachable",
    "capabilities",
    "node_llm",
]

#: The model id ``node_llm()`` sends when the caller names none.
#:
#: THE NODE DOES NOT READ THE BODY'S ``model``. ``POST /v1/llm/chat/completions``
#: (aimeat/src/routes/llm-proxy.ts) builds its plan with ``prepareAiCall`` and never passes the
#: request's ``model`` to it: the owner's preference decides, then the node's default for the role,
#: and the answer's ``model`` field says which model ran. So any non-empty string works here. CrewAI
#: refuses an empty model, so the package sends this name, which says what happens.
NODE_CHOOSES_MODEL = "aimeat-node-chooses"

#: The node's OpenAI-compatible route, which an LLM's client adds ``/chat/completions`` to.
_LLM_PATH = "/v1/llm"

#: The capabilities ``GET /v1/ai/capabilities`` reports on, in the node's order.
CAPABILITIES = ("text", "vision", "files", "image", "speech", "transcription", "embed")

#: The header ``node_llm(role=...)`` sends the AI role in. ``POST /v1/llm/chat/completions``
#: (aimeat/src/routes/llm-proxy.ts) reads it, or a body field ``role``. A header, because an
#: OpenAI-compatible client sends one on every call on both CrewAI code paths, and a top-level body
#: field it can only add through a client-specific option.
_ROLE_HEADER = "X-AIMEAT-AI-Role"

#: The longest role the node accepts (readCallRole in aimeat/src/services/ai-call-guards.ts).
_ROLE_MAX_CHARS = 300


# ── failures ──────────────────────────────────────────────────────────────────────────────────


class AiError(RuntimeError):
    """Base for everything this module raises."""


class AiUnreachable(AiError):
    """The node could not be reached, or answered something that was not its envelope.

    Separate from AiRefused: this one may clear itself on the next attempt, and a refusal does not.
    """


class AiRefused(AiError):
    """The node refused, with ITS OWN code so the caller can branch on the real reason.

    The codes a crew meets on ``GET /v1/ai/capabilities``: ``AUTH_REQUIRED`` (no valid token,
    401), ``SCOPE_DENIED`` (the owner did not give this agent the ``ai:use`` scope, 403),
    ``FORBIDDEN`` (AI use is not allowed for this caller, 403). A capability that is OFF is not a
    refusal: it is an answer, with ``on: false`` and a ``reason`` (see ``capabilities()``).
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int = 0,
        details: Any = None,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.node_message = message
        self.status = status
        self.details = details
        #: Seconds the node asked us to wait, from its Retry-After header or `details.retry_after_ms`.
        self.retry_after = retry_after

    @property
    def retryable(self) -> bool:
        """True only for a rate limit (429 ``RATE_LIMITED``: the account's AI call limit, or since
        node 2026-10-08 the provider's own, with its Retry-After). A missing scope or a bad token stays
        the same on a retry, and so does a provider's refusal of the call as sent:
        ``PROVIDER_REJECTED`` and ``CONTENT_REFUSED`` (422, ``details['provider_message']`` says why)
        and ``PROVIDER_NO_CREDIT`` (402)."""
        return self.code == "RATE_LIMITED"


@contextmanager
def _as_ai_errors() -> Iterator[None]:
    """The shared node client (decide.py) raises the Decide* types; this module's callers catch
    the Ai* types, so each one is converted with its code, status, details and retry_after."""
    try:
        yield
    except DecideRefused as exc:
        raise AiRefused(
            exc.code,
            exc.node_message,
            status=exc.status,
            details=exc.details,
            retry_after=exc.retry_after,
        ) from exc
    except DecideUnreachable as exc:
        raise AiUnreachable(str(exc)) from exc
    except DecideError as exc:
        raise AiError(str(exc)) from exc


# ── where the next call goes ──────────────────────────────────────────────────────────────────


class _DaemonAddress(FollowsServeDaemon):
    """The address and the secret of the serve daemon that carries the calls, as serve.json has them now."""

    def __init__(self, node: _Node) -> None:
        # daemon_route() writes "no-secret" for a daemon that is older than the secret.
        secret = None if node.token == "no-secret" else node.token
        self._bind(node.url, SimpleNamespace(headers={}), secret, f"node_llm:{node.via_daemon_agent}")

    def now(self) -> tuple[str, str]:
        return self.address(), self._secret or "no-secret"


class _Route:
    """The address and the credential of a ``node_llm()`` object's next request.

    An object that goes through the serve daemon follows it (loopback.py). One that goes direct keeps
    its address, and reads the token again from the home it came from. What the program gave itself,
    as an argument or in the environment, never changes, and such an object has no ``_Route``."""

    def __init__(self, node: _Node, agent_name: str | None) -> None:
        self._url, self._token, self._agent = node.url, node.token, agent_name
        self._home = aimeat_home().absolute()
        self._daemon = _DaemonAddress(node) if node.via_daemon_agent else None

    def now(self) -> tuple[str, str]:
        """``(base URL of the LLM route, credential)``. Raises before anything is sent when the daemon
        does not run, or when the stored token has expired and no new one is there."""
        if self._daemon is not None:
            import requests

            try:
                url, token = self._daemon.now()
            except requests.ConnectionError as exc:
                raise AiUnreachable(
                    f"The local serve daemon that carries the model calls of {self._agent} is not running, so "
                    "nothing was sent. Start it with `aimeat connect serve --http`: the next call finds it."
                ) from exc
            return f"{url}{_LLM_PATH}", token
        # Without AIMEAT_HOME the home is in the current folder. In another folder it is another home.
        if aimeat_home().absolute() == self._home:
            self._token = stored_agent_token_file(self._agent or "")[0] or self._token
        expiry = jwt_expiry(self._token)
        if expiry is not None and expiry.timestamp() <= time.time():
            raise AiError(
                f"The stored agent token for {self._agent} has expired ({expiry.strftime('%Y-%m-%d %H:%M UTC')}), "
                f"so nothing was sent. Run `aimeat connect add --agent {(self._agent or '').partition('#')[0]}`: "
                "the next call reads the new token."
            )
        return f"{self._url}{_LLM_PATH}", self._token


class _FollowingClient:
    """The OpenAI client of a CrewAI LLM, asked for its address and key at each request.

    CrewAI takes the client from the LLM for every request, so this stands in its place. It is not a
    subclass of the LLM, because CrewAI's ``llm_overlay`` compares the LLM's exact class when it decides
    whether a mapped model keeps the address. A copy of the LLM shares this object."""

    def __init__(self, client: Any, route: _Route, used: tuple[str, str]) -> None:
        self._sdk, self._route, self._used, self._lock = client, route, used, threading.Lock()

    def __getattr__(self, name: str) -> Any:
        if name.startswith("_"):  # copy and pickle look for their own methods here; CrewAI asks for public names
            raise AttributeError(name)
        now = self._route.now()
        with self._lock:
            if now != self._used:
                self._sdk = self._sdk.with_options(base_url=now[0], api_key=now[1])
                self._used = now
            return getattr(self._sdk, name)


def _follow(llm: Any, route: _Route, used: tuple[str, str]) -> None:
    """Make each call of ``llm`` ask ``route`` where it goes."""
    clients = [n for n in ("_client", "_async_client", "client", "async_client")
               if hasattr(getattr(llm, n, None), "with_options")]
    for name in clients:
        setattr(llm, name, _FollowingClient(getattr(llm, name), route, used))
    if clients:
        return
    # The LiteLLM path has no client: it reads the two fields at each call.
    for name in ("call", "acall"):
        method = getattr(llm, name, None)
        if method is None:
            continue

        def with_the_address_of_now(*args: Any, _method: Any = method, **kwargs: Any) -> Any:
            llm.base_url, llm.api_key = route.now()
            return _method(*args, **kwargs)

        object.__setattr__(llm, name, with_the_address_of_now)


# ── the LLM ───────────────────────────────────────────────────────────────────────────────────


def node_llm(
    *,
    model: str | None = None,
    role: str | None = None,
    agent_name: str | None = None,
    node_url: str | None = None,
    agent_token: str | None = None,
    **llm_kwargs: Any,
) -> Any:
    """A ``crewai.LLM`` that calls the node's ``/v1/llm`` route with this agent's token.

    Pass it as any agent's ``llm=`` (``create_liaison_agent(llm=node_llm(...))`` included). The
    node then decides which model answers and which key pays, holds the call to the owner's policy,
    budget and the agent's cap, and records the usage. The agent needs the ``ai:use`` scope.

    ``model``: THE NODE CURRENTLY IGNORES IT. ``/v1/llm/chat/completions`` never reads the body's
    ``model``; the owner's preference decides, then the node's default. When ``model`` is None the
    package sends ``NODE_CHOOSES_MODEL``. A model id given here is sent as it is (the bare id as the
    owner's provider knows it, without the ``openai/`` prefix, which is added here), so it reaches
    the node if the node starts to read it. ``GET <node>/v1/llm/models`` lists the models the
    owner's policy allows.

    ``role``: the AI role the crew's calls run as, one of the owner's role ids (``GET /v1/ai/roles``
    lists them; ``reasoning`` and ``execution`` are built in). A capability says what a model does;
    a role says what it is used for, and the owner's role names the providers and models to try, in
    order. Sent on every call in the ``X-AIMEAT-AI-Role`` header, merged into any ``extra_headers``
    you pass. A role the owner does not have is refused ``400 AI_ROLE_UNKNOWN``; a string that is
    empty or longer than 300 characters raises ``AiError`` here, before anything is sent.

    Without ``node_url`` and ``agent_token``, a connector daemon on this machine that serves
    ``agent_name`` (this home's serve.json) carries the calls, because its credential is always
    current. Otherwise the node and the token are resolved the way ``decide()`` resolves them: the
    argument, then the connector-stored token for ``agent_name`` (an expired JWT is skipped), then
    ``AIMEAT_NODE_URL`` and ``AIMEAT_AGENT_TOKEN``. An expired stored token with nothing else to
    carry the call raises ``AiError`` naming the file and when it expired, before anything is sent.

    THE OBJECT CAN BE KEPT. Before each call it asks where the call goes: the daemon's present address
    and secret (the daemon takes new ones at each start), or the token the home holds now. While that
    daemon does not run, the call raises ``AiUnreachable`` and nothing is sent. An address or a token
    from an argument or the environment that is in use stays as it is.

    ``llm_kwargs`` go to ``crewai.LLM`` unchanged (``temperature``, ``max_tokens``, ``timeout``,
    ``stream``...). ``base_url``, ``api_base`` and ``api_key`` are refused, because each one would
    send the crew's calls past the node.

    A refusal from the node (``402 AGENT_QUOTA_EXHAUSTED``, ``403`` for a model the policy does not
    allow, and so on) comes out of ``llm.call()`` as the exception CrewAI's provider raises. On the
    native path that is ``openai.APIStatusError``, whose text carries the HTTP status and the node's
    whole envelope, code included. On the LiteLLM path it is ``litellm.APIError``, whose text
    carries the node's message but not its code.
    """
    for key in ("base_url", "api_base", "api_key"):
        if key in llm_kwargs:
            raise AiError(
                f"node_llm() sets {key} itself: the LLM must call the node's /v1/llm route with the "
                "agent's token. Pass node_url= and agent_token= instead."
            )
    if role is not None:
        if not isinstance(role, str) or not 1 <= len(role) <= _ROLE_MAX_CHARS:
            raise AiError(
                f"node_llm(role=...) is one of the owner's AI role ids, a string of 1 to {_ROLE_MAX_CHARS} "
                "characters (GET /v1/ai/roles lists them)."
            )
        # extra_headers reaches the request on both code paths: the native OpenAI client takes it on
        # every create() call, and LiteLLM's completion() takes it too.
        headers = dict(llm_kwargs.pop("extra_headers", None) or {})
        headers[_ROLE_HEADER] = role
        llm_kwargs["extra_headers"] = headers
    try:
        from crewai import LLM
    except ImportError as exc:  # pragma: no cover -- crewai is a dependency of this package
        raise AiError("node_llm() needs crewai (pip install crewai).") from exc
    # The connector daemon comes first when it serves this agent (0.32.1): its REST pass-through
    # forwards /v1/llm over the agent's own connection with a credential it mints from the agent's
    # key, so it is always current. A v1 token stored in the home may have expired, and the node
    # reads an expired one as anonymous. An agent made by the basic-agents button holds a key and
    # no stored token at all. Explicit node_url/agent_token, and a machine with no daemon, go direct.
    with _as_ai_errors():
        node = _node(agent_name=agent_name, node_url=node_url, agent_token=agent_token, prefer_daemon=True)
    if node.via_daemon_agent:
        headers = dict(llm_kwargs.pop("extra_headers", None) or {})
        headers.update({k: v for k, v in node.headers.items() if k == AGENT_HEADER})
        llm_kwargs["extra_headers"] = headers
        # The pass-through answers with the whole body: a streamed answer would arrive as one
        # parsed object, not as events.
        llm_kwargs["stream"] = False
    base_url = f"{node.url}{_LLM_PATH}"
    llm = LLM(
        model=f"openai/{model or NODE_CHOOSES_MODEL}",
        base_url=base_url,
        api_key=node.token,
        **llm_kwargs,
    )
    stored = bool(agent_name) and not agent_token and stored_agent_token_file(agent_name)[0] == node.token
    # The address is compared because an active llm_overlay can answer with an LLM of another provider.
    if (node.via_daemon_agent or stored) and getattr(llm, "base_url", None) == base_url:
        _follow(llm, _Route(node, agent_name), (base_url, node.token))
    return llm


# ── what the caller can do ────────────────────────────────────────────────────────────────────


def capabilities(
    *,
    app_id: str | None = None,
    agent_name: str | None = None,
    node_url: str | None = None,
    agent_token: str | None = None,
    session: Any = None,
) -> dict[str, Any]:
    """What this agent can do with AI on this node: the ``data`` of ``GET /v1/ai/capabilities``.

    The answer has ``capabilities`` (one entry per name in ``CAPABILITIES``), ``policy`` (the
    owner's model policy mode and whether it binds this caller), ``budget`` (the daily budget and
    today's spend, in USD), ``catalog`` (when the model catalogue was last refreshed) and ``guide``
    (the node skill that explains all of it, ``node:aimeat-ai-capabilities``).

    Each capability has ``on``. One that is on names the ``model``, the ``provider`` and its
    ``providerType``, who chose it (``chosenBy``), which key pays (``keySource``), the
    ``fallbacks`` and the ``price``. One that is off has ``reason``, ``message`` and ``fix``: pass
    the message and the fix on to the owner as they are. The reasons:

      ``NO_MODEL``              no model is set for this capability.
      ``NO_PROVIDER_SUPPORTS``  none of the owner's providers can do it (``providersThatCan`` lists
                                the kinds that could).
      ``NO_KEY``                no key is set for a provider that could.
      ``KEY_HELD``              a key is saved but not sent, because the provider's address changed.
      ``POLICY_EMPTY``          the owner's model policy allows no model for it.
      ``BUDGET_EXHAUSTED``      the money for AI is used up: today's budget, the month's amount, an
                                allowance or the node's own key. ``fix`` says which.
      ``BALANCE_SPENT``         the AI allowance the owner bought is used up.
      ``RETIRED_MODEL``         the chosen model is retired.
      ``UNTESTED``              the provider was never tested.
      ``APP_NOT_ALLOWED``       the app named by ``app_id`` may not use it.
      ``UNAVAILABLE``           none of the above; ``message`` says why.

    ``app_id`` names the app the caller acts for, as on every AI call; left out, the answer is for
    the agent itself. Raises ``AiRefused`` with the node's code when the node refuses the read (a
    missing ``ai:use`` scope, a bad token), ``AiUnreachable`` when the node cannot be reached, and
    ``AiError`` when the node URL or the token is missing.
    """
    params = {"app_id": app_id} if app_id else None
    with _as_ai_errors():
        node = _node(agent_name=agent_name, node_url=node_url, agent_token=agent_token, session=session)
        data = _call(node, "get", "/v1/ai/capabilities", **({"params": params} if params else {}))
    return dict(data or {})
