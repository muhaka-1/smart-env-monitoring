"""Orchestrate one read-only chat request and validate the model's answer plan."""
import json
from threading import BoundedSemaphore

from django.utils import timezone

from . import client, config
from .chat_data import get_chat_data
from .chat_questions import interpret_question
from .chat_text import DISPLAY_EXAMPLES, OFFICIAL_BATHING_URL, STATUS_TEXT, STYLES, render_answer

MAX_CONCURRENT_CHAT_CALLS = 1
_chat_calls = BoundedSemaphore(MAX_CONCURRENT_CHAT_CALLS)


def _answer_schema(facts):
    refs = [fact["id"] for fact in facts]
    return {
        "type": "object",
        "properties": {
            "parts": {
                "type": "array", "minItems": len(refs), "maxItems": len(refs),
                "items": {
                    "type": "object",
                    "properties": {
                        "ref": {"type": "string", "enum": refs},
                        "style": {"type": "string", "enum": list(STYLES)},
                    },
                    "required": ["ref", "style"], "additionalProperties": False,
                },
            },
        },
        "required": ["parts"], "additionalProperties": False,
    }


def _verified_parts(result, required_refs):
    if not isinstance(result, dict) or set(result) != {"parts"}:
        return None
    parts = result["parts"]
    if not isinstance(parts, list) or len(parts) != len(required_refs):
        return None
    validated = []
    for part in parts:
        if not isinstance(part, dict) or set(part) != {"ref", "style"}:
            return None
        ref, style = part["ref"], part["style"]
        if not isinstance(ref, str) or ref not in required_refs or style not in STYLES:
            return None
        validated.append((ref, style))
    if {ref for ref, _ in validated} != required_refs:
        return None
    return validated


def _model_context(data, kind):
    # Only the normalized question and server-derived evidence are sent to Ollama.
    # The full list of source readings stays in Django.
    facts = []
    examples = set()
    for fact in data["facts"]:
        claim = {key: value for key, value in fact.items() if key not in {"reading_ids", "matching_ids"}}
        examples.update(claim[key] for key in ("reading_id", "first_id", "last_id") if key in claim)
        if "matching_ids" in fact:
            claim["example_ids"] = fact["matching_ids"][:DISPLAY_EXAMPLES]
            examples.update(claim["example_ids"])
        facts.append(claim)
    return json.dumps({
        "question_kind": kind, "scope": data["scope"], "facts": facts,
        "sources": [source for source in data["sources"] if source["reading_id"] in examples],
    }, ensure_ascii=False)


def _model_parts(data, kind):
    if not config.enabled():
        return None, None, "ai_disabled"
    if not client.available():
        return None, None, "model_unavailable"
    if not _chat_calls.acquire(blocking=False):
        return None, None, "busy"
    try:
        model = config.model()
        result = client.chat_json(
            "Compose a short explanation of the measurement facts for the question type. "
            "Order the factual parts by relevance and select sentence or compact presentation for each. "
            "Include each fact reference exactly once. Return only the JSON answer plan; "
            "the application renders it in the user's language.",
            _model_context(data, kind), _answer_schema(data["facts"]), model=model,
        )
        parts = _verified_parts(result, {fact["id"] for fact in data["facts"]})
        return (parts, model, None) if parts else (None, None, "invalid_model_answer")
    except client.AIUnavailable:
        return None, None, "model_unavailable"
    finally:
        _chat_calls.release()


def get_chat_answer(question, sensor_id=None, metric=None, start=None, end=None):
    now = timezone.now()
    status, query = interpret_question(question, sensor_id, metric, start, end, now)
    if query is None:
        return {
            "status": status, "text": STATUS_TEXT[status](), "source": "fallback",
            "model": None, "fallback_reason": None, "scope": None, "coverage": None,
            "stale": False, "facts": [], "sources": [],
            "information_url": OFFICIAL_BATHING_URL if status == "bathing_information" else None,
        }

    data = get_chat_data(query, now)
    model = None
    fallback_reason = None
    parts = None
    if not data["facts"]:
        status = "no_data"
    elif query.kind == "history" and not data["facts"][0]["comparable"]:
        status = "insufficient_data"
    else:
        parts, model, fallback_reason = _model_parts(data, query.kind)

    return {
        **data, "status": status, "model": model, "fallback_reason": fallback_reason,
        "source": "ai" if parts else "fallback", "information_url": None,
        "text": render_answer(data, parts or [(fact["id"], "sentence") for fact in data["facts"]]),
    }
