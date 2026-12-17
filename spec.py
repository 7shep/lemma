"""Validate the notes document. Anything malformed is dropped or defaulted, never raised."""
import math

ALLOWED_WIDGETS = {"vector_projection"}
LIMIT = 10.0


def _coord(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return None
    return max(-LIMIT, min(LIMIT, float(v)))


def _vec(v):
    if not isinstance(v, list) or len(v) != 2:
        return None
    xs = [_coord(x) for x in v]
    return None if None in xs else xs


def _widget(w):
    if not isinstance(w, dict) or w.get("type") not in ALLOWED_WIDGETS:
        return None
    a, b = _vec(w.get("a")), _vec(w.get("b"))
    if a is None or b is None:
        return None
    return {"type": w["type"], "a": a, "b": b}


def _section(s):
    if not isinstance(s, dict):
        return None
    heading, markdown = s.get("heading"), s.get("markdown")
    if not isinstance(heading, str) or not isinstance(markdown, str):
        return None
    if not heading.strip() or not markdown.strip():
        return None
    return {"heading": heading.strip(), "markdown": markdown, "widget": _widget(s.get("widget"))}


def validate(doc):
    if not isinstance(doc, dict):
        doc = {}
    title = doc.get("title")
    if not isinstance(title, str) or not title.strip():
        title = "Notes"
    raw = doc.get("sections")
    sections = [s for s in (_section(x) for x in raw) if s] if isinstance(raw, list) else []
    return {"title": title.strip(), "sections": sections}
