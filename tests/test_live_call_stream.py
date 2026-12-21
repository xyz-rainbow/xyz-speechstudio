"""Tests for Live Call streaming clause splitting and emoji reaction handling."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.orchestrator.live_routes import (  # noqa: E402
    LiveCallChatRequest,
    build_live_call_messages,
    pop_spoken_clauses,
    stream_live_call_chat,
)


def test_pop_spoken_clauses_splits_at_sentence_boundaries() -> None:
    buf = "Hello there! How are you doing today? Still typing"
    clauses, rem = pop_spoken_clauses(buf, final=False)
    assert clauses == ["Hello there! How are you doing today?"]
    assert rem == "Still typing"

    tail, rem2 = pop_spoken_clauses(rem, final=True)
    assert tail == ["Still typing"]
    assert rem2 == ""


def test_build_live_call_messages_supports_speak_first_and_reaction() -> None:
    first = build_live_call_messages(LiveCallChatRequest(speak_first=True, language="es"))
    assert first[0]["role"] == "system"
    assert "es" in first[0]["content"]
    assert first[-1]["role"] == "user"
    assert "Call connected" in first[-1]["content"]

    react = build_live_call_messages(
        LiveCallChatRequest(
            messages=[{"role": "assistant", "content": "That was wild!"}],
            reaction="😂",
        )
    )
    assert "[SILENT]" in react[0]["content"]
    assert "😂" in react[-1]["content"]


def test_stream_live_call_chat_emits_silent_for_ignored_reaction(monkeypatch) -> None:
    import asyncio

    monkeypatch.setattr(
        "backend.orchestrator.live_routes.llm_registry.stream_chat",
        lambda *a, **kw: iter(["[SI", "LENT]"]),
    )
    resp = stream_live_call_chat(LiveCallChatRequest(reaction="👍"))

    async def _collect():
        out = []
        async for chunk in resp.body_iterator:
            out.append(chunk)
        return out

    chunks = asyncio.run(_collect())
    events = [
        json.loads(c.removeprefix("data: ").strip())
        for c in chunks
        if str(c).startswith("data: ")
    ]
    types = [e["type"] for e in events]
    assert "silent" in types
    assert "sentence" not in types
    assert types[-1] == "done"


def test_stream_live_call_chat_flushes_prefix_when_not_silent(monkeypatch) -> None:
    import asyncio

    monkeypatch.setattr(
        "backend.orchestrator.live_routes.llm_registry.stream_chat",
        lambda *a, **kw: iter(["[", "smiles] ", "Hola!"]),
    )
    resp = stream_live_call_chat(LiveCallChatRequest(reaction="😊"))

    async def _collect():
        out = []
        async for chunk in resp.body_iterator:
            out.append(chunk)
        return out

    chunks = asyncio.run(_collect())
    events = [
        json.loads(c.removeprefix("data: ").strip())
        for c in chunks
        if str(c).startswith("data: ")
    ]
    tokens = "".join(e["text"] for e in events if e["type"] == "token")
    assert tokens == "[smiles] Hola!"
    assert not any(e["type"] == "silent" for e in events)
    assert events[-1]["type"] == "done"
