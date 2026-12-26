"""Tests for the interactive-message (federated AskUserQuestion) helpers."""
import pytest

from aimeat_crewai import (
    AimeatMessagingError,
    answers_from_dm,
    ask,
    build_question,
    open_group,
    read_answers,
)


class _Resp:
    def __init__(self, code=200, body=None):
        self.status_code = code
        self._body = body or {}
        self.text = ""

    def json(self):
        return self._body


class _FakeApi:
    """Records the last post; serves a canned response for get/post."""
    def __init__(self, post_resp=None, get_resp=None):
        self._post_resp = post_resp or _Resp(201, {"data": {"message": {"id": "m1", "conversationId": "c1"}}})
        self._get_resp = get_resp or _Resp(200, {"data": {"messages": []}})
        self.posted = None

    def post(self, path, json=None, **kw):
        self.posted = {"path": path, "json": json}
        return self._post_resp

    def get(self, path, **kw):
        self.got = path
        return self._get_resp


def test_build_question_normalises_option_forms():
    q = build_question(
        "auth", "Which auth?",
        [("oauth", "OAuth"), {"id": "pw", "label": "Password"}, "sso"],
        header="Auth", multi_select=True, allow_other=False, required=True,
    )
    assert q["id"] == "auth" and q["header"] == "Auth"
    assert q["multiSelect"] is True and q["allowOther"] is False and q["required"] is True
    assert q["options"] == [
        {"id": "oauth", "label": "OAuth"},
        {"id": "pw", "label": "Password"},
        {"id": "sso", "label": "sso"},
    ]


def test_build_question_requires_options():
    with pytest.raises(AimeatMessagingError):
        build_question("q", "no options", [])


def test_ask_builds_interactive_payload_and_returns_ids():
    api = _FakeApi()
    q = build_question("q1", "Pick one", [("a", "A"), ("b", "B")], required=True)
    out = ask(api, "alice@node", [q], body="intro", subject="Setup", submit_label="Go")
    assert out == {"message_id": "m1", "conversation_id": "c1", "ai_provenance_id": None}
    sent = api.posted["json"]
    assert "ai_provenance" not in sent and "ai_provenance_id" not in sent
    assert api.posted["path"] == "/v1/messages"
    assert sent["to"] == "alice@node" and sent["body"] == "intro" and sent["subject"] == "Setup"
    assert sent["interactive"]["role"] == "questions"
    assert sent["interactive"]["submitLabel"] == "Go"
    assert sent["interactive"]["questions"][0]["id"] == "q1"


def test_ask_sends_the_declaration_and_returns_the_recorded_id():
    api = _FakeApi(post_resp=_Resp(201, {"data": {
        "message": {"id": "m2", "conversationId": "c2"}, "ai_provenance_id": "prov-9"}}))
    decl = {"level": "ai-generated", "model": "anthropic/claude-opus-5"}
    out = ask(api, "alice@node", [build_question("q", "p", ["a"])], ai_provenance=decl, ai_provenance_id="prov-1")
    sent = api.posted["json"]
    assert sent["ai_provenance"] == decl and sent["ai_provenance_id"] == "prov-1"
    assert out["ai_provenance_id"] == "prov-9"


def test_ask_requires_questions():
    with pytest.raises(AimeatMessagingError):
        ask(_FakeApi(), "alice@node", [])


def test_ask_raises_on_error_status():
    api = _FakeApi(post_resp=_Resp(400, {"error": {"message": "bad"}}))
    with pytest.raises(AimeatMessagingError):
        ask(api, "alice@node", [build_question("q", "p", ["a"])])


def test_read_answers_returns_latest_answers_newest_first():
    thread = _Resp(200, {"data": {"messages": [
        {"id": "q", "interactive": {"role": "questions", "questions": []}},
        {"id": "a1", "interactive": {"role": "answers", "answersFor": "q", "answers": {"q1": {"selected": ["a"], "other": None}}}},
        {"id": "a2", "interactive": {"role": "answers", "answersFor": "q", "answers": {"q1": {"selected": ["b"], "other": None}}}},
    ]}})
    api = _FakeApi(get_resp=thread)
    got = read_answers(api, "c1")
    assert got["message_id"] == "a2"  # newest wins
    assert got["answers"]["q1"]["selected"] == ["b"]
    assert got["answers_for"] == "q"


def test_read_answers_none_when_no_answer_yet():
    api = _FakeApi(get_resp=_Resp(200, {"data": {"messages": [
        {"id": "q", "interactive": {"role": "questions", "questions": []}},
    ]}}))
    assert read_answers(api, "c1") is None


def test_answers_from_dm_only_fetches_for_answer_wakes():
    api = _FakeApi(get_resp=_Resp(200, {"data": {"messages": [
        {"id": "a1", "interactive": {"role": "answers", "answersFor": "q", "answers": {"q1": {"selected": ["a"]}}}},
    ]}}))
    # A questions wake (or plain DM) must NOT trigger a thread fetch.
    assert answers_from_dm(api, {"interactive": "questions", "conversationId": "c1"}) is None
    assert answers_from_dm(api, {"conversationId": "c1"}) is None
    # An answers wake fetches the structured picks.
    got = answers_from_dm(api, {"interactive": "answers", "conversationId": "c1"})
    assert got is not None and got["answers"]["q1"]["selected"] == ["a"]


# ── whose answer, and which one: the node's own order is newest first ────────────────────────────


def _answer(mid, sender, at, pick, question="q"):
    return {"id": mid, "senderGhii": sender, "createdAt": at,
            "interactive": {"role": "answers", "answersFor": question, "answers": {"q1": {"selected": [pick]}}}}


def _thread(*messages):
    return _FakeApi(get_resp=_Resp(200, {"data": {"messages": list(messages)}}))


def test_the_newest_answer_wins_in_the_order_the_node_sends():
    api = _thread(
        _answer("a2", "bob@node", "2026-12-26T10:05:00.000Z", "no"),
        _answer("a1", "bob@node", "2026-12-26T10:00:00.000Z", "yes"),
    )
    got = read_answers(api, "c1")
    assert (got["message_id"], got["answers"]["q1"]["selected"]) == ("a2", ["no"])


def test_the_newest_answer_is_read_by_time_and_not_by_text():
    # The same instant written in two ways, and a later one with another offset.
    api = _thread(
        _answer("a1", "bob@node", "2026-12-26T10:00:00Z", "yes"),
        _answer("a3", "bob@node", "2026-12-26T09:30:00-01:00", "no"),
        _answer("a2", "bob@node", "2026-12-26T10:00:00.000Z", "yes"),
    )
    assert read_answers(api, "c1")["message_id"] == "a3"


def test_an_answer_says_who_gave_it_and_one_person_s_answer_can_be_asked_for():
    api = _thread(
        _answer("a2", "carol@node", "2026-12-26T10:05:00.000Z", "no"),
        _answer("a1", "bob@node", "2026-12-26T10:00:00.000Z", "yes"),
    )
    anybody = read_answers(api, "c1")
    assert (anybody["message_id"], anybody["answered_by"]) == ("a2", "carol@node")
    bob = read_answers(api, "c1", answered_by="bob@node")
    assert (bob["message_id"], bob["answered_by"]) == ("a1", "bob@node")
    assert read_answers(api, "c1", answered_by="dave@node") is None


def test_an_answers_wake_gives_the_answer_it_came_with():
    api = _thread(
        _answer("a2", "carol@node", "2026-12-26T10:05:00.000Z", "no"),
        _answer("a1", "bob@node", "2026-12-26T10:00:00.000Z", "yes"),
    )
    event = {"interactive": "answers", "conversationId": "c1", "id": "a1", "senderGhii": "bob@node"}
    got = answers_from_dm(api, event)
    assert (got["message_id"], got["answered_by"]) == ("a1", "bob@node")
    # The message is not on the page: the sender's newest one there, never somebody else's.
    assert answers_from_dm(api, {**event, "id": "gone"})["message_id"] == "a1"
    assert answers_from_dm(api, {**event, "id": "gone", "senderGhii": "dave@node"}) is None


def test_ask_in_a_group_returns_the_ids_of_the_group_answer():
    api = _FakeApi(post_resp=_Resp(201, {"data": {"message_id": "m7", "conversation_id": "g1", "participants": []}}))
    out = ask(api, "g1", [build_question("q", "p", ["a"])], conversation_id="g1")
    assert (out["message_id"], out["conversation_id"]) == ("m7", "g1")


# ── open_group: the node's GroupCreateSchema (subject 1..200 after trim, a non-blank body) ──────


def test_open_group_sends_members_subject_and_body():
    api = _FakeApi(post_resp=_Resp(201, {"data": {"conversation_id": "g1"}}))
    assert open_group(api, ["bob"], "Release plan", "Shall we ship on Friday?")["conversation_id"] == "g1"
    assert api.posted == {"path": "/v1/messages/groups",
                          "json": {"members": ["bob"], "subject": "Release plan", "body": "Shall we ship on Friday?"}}


@pytest.mark.parametrize("subject", ["", "   "])
def test_open_group_refuses_an_empty_subject_before_sending(subject):
    api = _FakeApi()
    with pytest.raises(AimeatMessagingError, match="needs a subject"):
        open_group(api, ["bob"], subject, "hello")
    assert api.posted is None


def test_open_group_refuses_a_subject_over_200_characters():
    api = _FakeApi()
    with pytest.raises(AimeatMessagingError, match="at most 200 characters; this one has 201"):
        open_group(api, ["bob"], "x" * 201, "hello")
    assert api.posted is None


def test_open_group_refuses_an_empty_first_message():
    api = _FakeApi()
    with pytest.raises(AimeatMessagingError, match="needs a body"):
        open_group(api, ["bob"], "Release plan", "  ")
    assert api.posted is None
