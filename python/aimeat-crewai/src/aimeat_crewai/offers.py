"""
AIMEAT offers -- build, validate, and publish an agent's offers document.

An *offer* is the human-readable face of what an agent does plus the machine
contract the mesh and Agent Workflows build on. An agent publishes its offers to
memory key ``agents.{name}.offers``; the node's Offers surface, the mesh, and the
workflow save/validate path all read that one record.

This module is the generalised, reusable version of what a crew did by hand:
  - build_offer() / build_offers_doc(): assemble a valid document.
  - validate_offers_doc(): assess each offer's levels (offering / workflow-
    compatible / priced) using workflow_spec; raise on a level you require.
    "priced" means offered to other owners: a money price (priceMoney) and/or a
    pacing amount (tollMorsels, morsels per use, never a price).
  - publish_offers(): write the document to the node over REST.

Canonical shape: aimeat/src/models/offer-schemas.ts (the node wins on any
mismatch). Full spec: docs/building-an-aimeat-compatible-agent.md.
"""
from __future__ import annotations

import json
import os
import warnings
from typing import Any

from .credentials import (
    AGENT_HEADER,
    ExpiredToken,
    daemon_route,
    expired_token_message,
    shared_name_message,
    stored_agent_token,
)
from .workflow_spec import NONE, assess_offers_doc

__all__ = [
    "DELIVERABLE_FORMATS",
    "NONE",
    "OfferValidationError",
    "build_offer",
    "build_offers_doc",
    "publish_offers",
    "resolve_agent_token",
    "validate_offers_doc",
]


TOLL_MORSELS_MAX = 100
"""The highest pacing amount an offer may declare (the node's TOLL_MORSELS_MAX; its own ceiling applies too)."""


DELIVERABLE_FORMATS = ("document", "record", "board-post", "file", "app", "image", "json")
"""What an offer's ``deliverable.format`` may be (the node's DeliverableSchema; the node gate
``pnpm check:python-shapes`` holds this list to it)."""


def _check_deliverable(deliverable: Any) -> None:
    """Raise naming the field when ``deliverable`` is not one the node accepts: TypeError when it
    is not a dict (None included), ValueError when its format is not one the node knows."""
    if not isinstance(deliverable, dict):
        raise TypeError(
            "build_offer: `deliverable` is required, as a dict such as "
            '{"format": "document", "location": {"key": "<memory key>"}}; '
            f"got {type(deliverable).__name__}. The node refuses an offer without one."
        )
    if deliverable.get("format") not in DELIVERABLE_FORMATS:
        raise ValueError(
            f"build_offer: `deliverable.format` must be one of {', '.join(DELIVERABLE_FORMATS)}; "
            f"got {deliverable.get('format')!r}."
        )


class OfferValidationError(ValueError):
    """Raised when an offers document fails the level checks the caller required."""

    def __init__(self, message: str, verdicts: list[dict[str, Any]] | None = None) -> None:
        super().__init__(message)
        self.verdicts = verdicts or []


def build_offer(
    *,
    id: str,
    title: str,
    ask: str,
    deliverable: dict[str, Any],
    example: str | None = None,
    tags: list[str] | None = None,
    cost: str | None = None,
    latency: str | None = None,
    verification: str | None = None,
    data_handling: str | None = None,
    success_signal: dict[str, Any] | None = None,
    required_to_function: dict[str, Any] | str | None = None,
    price_money: dict[str, Any] | None = None,
    toll_morsels: int | None = None,
    price: dict[str, Any] | None = None,
    visibility: str | None = None,
    callable: dict[str, Any] | None = None,
    delivers_data: bool | None = None,
    buyers_without_account: bool | None = None,
    per_buyer_daily_limit: int | None = None,
    **extra: Any,
) -> dict[str, Any]:
    """Assemble one offer dict, dropping keys left as None so the result stays
    minimal and validates against the node's optional-friendly schema. Pass
    ``required_to_function=NONE`` for a source offer with no memory input.

    An offer has two values. ``price_money`` is the money price,
    ``{"amount": <6-decimal micro-units>, "currency": "EUR" | "USD"}``; without
    one the offer is free. ``toll_morsels`` is the pacing amount: whole morsels
    per use (0-100) that each use by another owner debits from that owner, part
    burned and the rest credited to yours. A morsel paces use and is never a
    price.

    ``price`` is the deprecated 3.x morsel price (``{"morsels": n}``). A node
    from 4.0.0 refuses it, and a 3.x node read it as pacing; here it is turned into
    ``tollMorsels`` (added to ``toll_morsels``) with a DeprecationWarning, so the
    document never carries it.

    ``delivers_data`` says whether the work, sold on EXCHANGE, delivers data
    (``deliversData``); left out, the node reads agent work as a service.

    ``buyers_without_account`` says whether an agent with no account on the node
    may buy the work, signing its own card and paying with x402
    (``buyersWithoutAccount``; left out, it may). ``per_buyer_daily_limit`` is how
    many paid purchases one such buyer may make in 24 hours, 1-1000
    (``perBuyerDailyLimit``; left out, the node's default of 20).

    ``deliverable`` is required (0.36.0), as the node's OfferSchema requires it:
    ``{"format": <one of DELIVERABLE_FORMATS>, "location": {...}?, "sample": ...?}``.
    The node's catalogue leaves out an agent's whole offers document when one
    offer in it has none, so a missing or malformed one raises here instead."""
    _check_deliverable(deliverable)
    if price is not None:
        warnings.warn(
            "build_offer(price={'morsels': n}) is deprecated: a morsel is pacing, not a price. "
            "Pass toll_morsels=n (the pacing amount per use) and price_money for a money price. "
            "The node refuses the old field since 4.0.0.",
            DeprecationWarning,
            stacklevel=2,
        )
        legacy = price.get("morsels") if isinstance(price, dict) else None
        if isinstance(legacy, (int, float)) and legacy > 0:
            toll_morsels = min(int(toll_morsels or 0) + int(legacy), TOLL_MORSELS_MAX)
    offer: dict[str, Any] = {"id": id, "title": title, "ask": ask, "deliverable": deliverable}
    optional = {
        "example": example,
        "tags": tags,
        "cost": cost,
        "latency": latency,
        "verification": verification,
        "dataHandling": data_handling,
        "success_signal": success_signal,
        "required_to_function": required_to_function,
        "priceMoney": price_money,
        "tollMorsels": toll_morsels,
        "visibility": visibility,
        "callable": callable,
        "deliversData": delivers_data,
        "buyersWithoutAccount": buyers_without_account,
        "perBuyerDailyLimit": per_buyer_daily_limit,
    }
    for k, v in optional.items():
        if v is not None:
            offer[k] = v
    offer.update(extra)
    return offer


def build_offers_doc(offers: list[dict[str, Any]], *, version: int = 1, updated_at: str | None = None) -> dict[str, Any]:
    """Wrap offers into the published document shape ``{version, updatedAt, offers}``."""
    doc: dict[str, Any] = {"version": version, "offers": offers}
    if updated_at is not None:
        doc["updatedAt"] = updated_at
    return doc


def validate_offers_doc(
    doc: dict[str, Any],
    *,
    require: str | None = None,
) -> list[dict[str, Any]]:
    """Assess every offer and return the per-offer verdicts.

    Args:
        doc: an offers document ({version, offers:[...]}).
        require: if set to "offering" | "workflow_compatible" | "priced", raise
            OfferValidationError unless AT LEAST ONE offer reaches that level.
            If None (default), only assess -- never raise on level (still raises
            on a malformed signal tree via workflow_spec).

    Returns:
        list of verdict dicts (see workflow_spec.assess_offer).
    """
    verdicts = assess_offers_doc(doc)
    if require is not None:
        if require not in ("offering", "workflow_compatible", "priced"):
            raise ValueError(f"require must be one of offering|workflow_compatible|priced, got {require!r}")
        if not any(v.get(require) for v in verdicts):
            raise OfferValidationError(
                f"no offer reaches level '{require}'. "
                f"Verdicts: {json.dumps(verdicts, ensure_ascii=False)}",
                verdicts,
            )
    return verdicts


def resolve_agent_token(agent_name: str) -> str | None:
    """Best-effort read of the connector-stored agent token. Returns None if not found.

    Two places, in order:
      1. ``<AIMEAT_HOME>/agents/<name>/.token`` (the documented location; see
         mcp_client.http_params).
      2. ``<AIMEAT_HOME>/tokens/<agent>@<owner>.token``, where the Node connector keeps a v1
         bearer and where the hosted fleet writes the concierge's (aimeat-commercial
         provision.ts). ``agent_name`` may be the full identity ``agent#owner@node``, which
         reads this file first; a bare name is used when exactly one owner's file matches it,
         because two owners' agents of one name on one machine cannot be told apart by the name
         alone.

    A JWT whose ``exp`` is in the past counts as no token (0.32.1): the node reads it as
    anonymous. ``credentials.stored_agent_token`` also returns the expired files it passed over.
    """
    return stored_agent_token(agent_name)[0]


def publish_offers(
    doc: dict[str, Any],
    *,
    agent_name: str,
    node_url: str | None = None,
    agent_token: str | None = None,
    require: str | None = "offering",
    session: Any = None,
) -> dict[str, Any]:
    """Validate then publish an offers document to ``agents.{agent_name}.offers``
    on the node via ``POST /v1/memory``.

    Args:
        doc: the offers document (use build_offers_doc / build_offer).
        agent_name: the bare agent name -- becomes the memory key segment -- or the full
            identity ``agent#owner@node``, which picks the credential (the stored token or the
            daemon's ``X-Aimeat-Agent``) while the bare part is the key segment. A bare name the
            agents of two owners carry in one connector home picks no stored token and raises,
            naming both.
        node_url: node base URL. Falls back to env AIMEAT_NODE_URL.
        agent_token: Bearer token. Falls back to the connector-stored token
            (resolve_agent_token, which skips an expired JWT), then env AIMEAT_AGENT_TOKEN,
            then, when neither node_url nor agent_token is passed, the connector daemon that
            serves this agent. An expired stored token with none of those raises, naming the
            file and when it expired, before anything is sent.
        require: minimum level to enforce before publishing (default "offering";
            pass None to skip the level gate, or "workflow_compatible"/"priced").
        session: optional requests.Session (else a one-off requests call).

    Returns:
        The parsed JSON response envelope from the node.

    Raises:
        OfferValidationError: the doc fails the required level.
        RuntimeError: missing node_url/token, or the node returns an error.
    """
    validate_offers_doc(doc, require=require)

    url = (node_url or os.environ.get("AIMEAT_NODE_URL") or "").rstrip("/")
    expired: list[ExpiredToken] = []
    token = agent_token
    if not token:
        token, expired = stored_agent_token(agent_name)
    token = token or os.environ.get("AIMEAT_AGENT_TOKEN")
    extra_headers: dict[str, str] = {}
    if not token and not (node_url or agent_token):
        # No current token of its own: the connector daemon holds the agent's credential.
        route = daemon_route(agent_name)
        if route is not None:
            url, token = route
            extra_headers[AGENT_HEADER] = agent_name
    if not token:
        # A bare name two owners' agents carry in this home picks no stored token (credentials.py).
        shared = shared_name_message(agent_name)
        if shared:
            raise RuntimeError(shared)
    if not url:
        raise RuntimeError("node_url is required (pass it or set AIMEAT_NODE_URL).")
    if not token and expired:
        raise RuntimeError(expired_token_message(agent_name, expired))
    if not token:
        raise RuntimeError(
            f"No agent token. Pass agent_token=, set AIMEAT_AGENT_TOKEN, or run "
            f"`aimeat connect add --agent {agent_name}` so the token is stored locally."
        )

    try:
        import requests  # local import keeps the module importable without requests
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("publish_offers needs `requests` (pip install requests).") from exc

    # A full identity picks the credential above; the memory key segment is its bare agent name.
    payload = {"key": f"agents.{agent_name.partition('#')[0]}.offers", "value": doc}
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json", **extra_headers}
    http = session or requests
    resp = http.post(f"{url}/v1/memory", json=payload, headers=headers, timeout=30)
    try:
        body = resp.json()
    except ValueError:
        body = {"raw": resp.text}
    if resp.status_code >= 400 or (isinstance(body, dict) and body.get("ok") is False):
        raise RuntimeError(f"publish_offers failed ({resp.status_code}): {json.dumps(body, ensure_ascii=False)}")
    return body
