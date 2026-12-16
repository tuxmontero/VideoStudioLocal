"""Tests del worker sin GPU ni modelo real."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.transcribe import (
    InvalidPathError,
    ndjson,
    resolve_upload_path,
    transcribe_events,
    words_from_segment,
)


class FakeWord:
    def __init__(self, word: str, start: float, end: float, probability: float = 0.9) -> None:
        self.word = word
        self.start = start
        self.end = end
        self.probability = probability


class FakeSegment:
    def __init__(self, text: str, start: float, end: float, words=None) -> None:
        self.text = text
        self.start = start
        self.end = end
        self.words = words or []


def test_resolve_upload_path_accepts_uploads(tmp_path: Path) -> None:
    original = tmp_path / "uploads" / "video-1" / "original.mp4"
    original.parent.mkdir(parents=True)
    original.write_bytes(b"x")
    assert resolve_upload_path(tmp_path, "uploads/video-1/original.mp4") == original.resolve()


@pytest.mark.parametrize(
    "relative",
    [
        "/etc/passwd",
        "../secret.mp4",
        "uploads/../../secret.mp4",
        "proxies/video-1/proxy.mp4",
        "",
        "uploads/video-1/nope.mp4",
    ],
)
def test_resolve_upload_path_rejects_bad_paths(tmp_path: Path, relative: str) -> None:
    (tmp_path / "uploads" / "video-1").mkdir(parents=True, exist_ok=True)
    with pytest.raises(InvalidPathError):
        resolve_upload_path(tmp_path, relative)


def test_words_from_segment_uses_word_timestamps() -> None:
    segment = FakeSegment(
        "hola mundo",
        0.0,
        1.2,
        words=[FakeWord("hola", 0.0, 0.5), FakeWord("mundo", 0.5, 1.2)],
    )
    words = words_from_segment(segment)
    assert [word["word"] for word in words] == ["hola", "mundo"]
    assert words[1]["startMs"] == 500
    assert words[1]["endMs"] == 1200
    assert words[0]["probability"] == pytest.approx(0.9)


def test_words_from_segment_falls_back_to_segment() -> None:
    segment = FakeSegment("  sin palabras  ", 1.0, 2.5)
    words = words_from_segment(segment)
    assert len(words) == 1
    assert words[0]["word"] == "sin palabras"
    assert words[0]["startMs"] == 1000
    assert words[0]["endMs"] == 2500


def test_transcribe_events_emits_progress_and_final_result() -> None:
    segments = [
        FakeSegment("eh", 0.0, 0.3, words=[FakeWord("eh", 0.0, 0.3)]),
        FakeSegment("hola", 9.0, 10.0, words=[FakeWord("hola", 9.0, 10.0)]),
    ]
    events = list(transcribe_events(segments, duration_ms=10_000, language="es", model="small"))

    assert [event["type"] for event in events] == ["progress", "progress", "result"]
    assert events[0]["progress"] == 5
    assert events[1]["progress"] == 95
    result = events[-1]
    assert result["language"] == "es"
    assert result["durationMs"] == 10_000
    assert [word["word"] for word in result["words"]] == ["eh", "hola"]


def test_stream_without_audio_returns_empty_result(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from app import main

    original = tmp_path / "uploads" / "video-1" / "original.mp4"
    original.parent.mkdir(parents=True)
    original.write_bytes(b"x")

    monkeypatch.setattr(main, "resolve_upload_path", lambda data_dir, relative: original)
    monkeypatch.setattr(main, "inspect_audio", lambda path: (False, 5000))

    def fail_model():  # pragma: no cover - no debe llamarse
        raise AssertionError("No se debe cargar el modelo para un vídeo sin audio")

    monkeypatch.setattr(main, "get_model", fail_model)

    events = [
        json.loads(line)
        for line in main._stream(main.TranscribeRequest(path="uploads/video-1/original.mp4"))
    ]
    assert len(events) == 1
    assert events[0] == {
        "type": "result",
        "language": "es",
        "model": main.MODEL,
        "durationMs": 5000,
        "words": [],
    }


def test_ndjson_is_one_unescaped_line() -> None:
    line = ndjson({"type": "result", "word": "canción"})
    assert line.endswith("\n")
    assert line.count("\n") == 1
    assert json.loads(line)["word"] == "canción"