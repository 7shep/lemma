"""Validate the notes document. Anything malformed is dropped or defaulted, never raised."""
import math

ALLOWED_WIDGETS = {"vector_projection", "function_plot", "distribution", "tree", "graph", "data_structure", "growth"}
LIMIT = 10.0

# kind -> number of parameters (function_plot may give fewer; the rest are zero-filled)
FN_ARITY = {"polynomial": 4, "sine": 4, "exponential": 3, "logarithm": 3}
# kind -> allowed range of each parameter, in order
DIST_RANGES = {
    "normal": [(-10, 10), (0.1, 5)],
    "binomial": [(1, 50), (0, 1)],
    "poisson": [(0.1, 20)],
    "exponential": [(0.1, 5)],
    "uniform": [(-10, 10), (-10, 10)],
}
DS_OPS = {
    "stack": ("push", "pop"),
    "queue": ("enqueue", "dequeue"),
    "min_heap": ("insert", "extract"),
    "max_heap": ("insert", "extract"),
}
ADDING = ("push", "enqueue", "insert")
GROWTH_TERMS = ("1", "log n", "n", "n log n", "n^2", "n^3", "2^n", "n!")
MAX_COEFF = 1000000.0
MAX_TREE_VALUES, MAX_GRAPH_NODES, MAX_GRAPH_EDGES, MAX_OPS = 15, 12, 30, 20


def _coord(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return None
    return max(-LIMIT, min(LIMIT, float(v)))


def _vec(v):
    if not isinstance(v, list) or len(v) != 2:
        return None
    xs = [_coord(x) for x in v]
    return None if None in xs else xs


def _num(v):
    return not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v)


def _int(v, lo, hi):
    """Whole number clamped to [lo, hi], or None if v is not a finite number."""
    if not _num(v):
        return None
    return max(lo, min(hi, int(round(v))))


def _vector_projection(w):
    a, b = _vec(w.get("a")), _vec(w.get("b"))
    if a is None or b is None:
        return None
    return {"type": "vector_projection", "a": a, "b": b}


def _function_plot(w):
    arity = FN_ARITY.get(w.get("kind"))
    params = w.get("params")
    if arity is None or not isinstance(params, list) or len(params) > arity or not all(_num(x) for x in params):
        return None
    params = [max(-LIMIT, min(LIMIT, float(x))) for x in params]
    params += [0.0] * (arity - len(params))
    if w["kind"] == "sine" and params[1] == 0:
        params[1] = 1.0
    return {"type": "function_plot", "kind": w["kind"], "params": params}


def _distribution(w):
    ranges = DIST_RANGES.get(w.get("kind"))
    params = w.get("params")
    if ranges is None or not isinstance(params, list) or len(params) != len(ranges) or not all(_num(x) for x in params):
        return None
    params = [max(lo, min(hi, float(x))) for x, (lo, hi) in zip(params, ranges)]
    if w["kind"] == "binomial":
        params[0] = float(round(params[0]))
    if w["kind"] == "uniform" and not params[0] < params[1]:
        return None
    return {"type": "distribution", "kind": w["kind"], "params": params}


def _tree(w):
    values = w.get("values")
    if w.get("kind") != "bst" or not isinstance(values, list) or not 1 <= len(values) <= MAX_TREE_VALUES:
        return None
    values = [_int(v, -99, 99) for v in values]
    if None in values:
        return None
    return {"type": "tree", "kind": "bst", "values": values}


def _graph(w):
    nodes, edges = w.get("nodes"), w.get("edges")
    if not isinstance(nodes, list) or not 2 <= len(nodes) <= MAX_GRAPH_NODES:
        return None
    if not all(isinstance(n, str) and n.strip() and len(n) <= 12 for n in nodes):
        return None
    if not isinstance(edges, list) or len(edges) > MAX_GRAPH_EDGES:
        return None
    clean = []
    for e in edges:
        if not isinstance(e, list) or len(e) != 2:
            return None
        u, v = e
        if not all(isinstance(x, int) and not isinstance(x, bool) and 0 <= x < len(nodes) for x in (u, v)) or u == v:
            return None
        clean.append([u, v])
    start = w.get("start", 0)
    if not isinstance(start, int) or isinstance(start, bool) or not 0 <= start < len(nodes):
        return None
    algorithm = w.get("algorithm", "bfs")
    if algorithm not in ("bfs", "dfs"):
        return None
    return {"type": "graph", "nodes": [n.strip() for n in nodes], "edges": clean,
            "directed": w.get("directed") is True, "start": start, "algorithm": algorithm}


def _data_structure(w):
    allowed, ops = DS_OPS.get(w.get("kind")), w.get("ops")
    if allowed is None or not isinstance(ops, list) or not 1 <= len(ops) <= MAX_OPS:
        return None
    clean = []
    for o in ops:
        if not isinstance(o, list) or not o or o[0] not in allowed:
            return None
        if o[0] in ADDING:
            v = _int(o[1], -99, 99) if len(o) == 2 else None
            if v is None:
                return None
            clean.append([o[0], v])
        elif len(o) == 1:
            clean.append([o[0]])
        else:
            return None
    return {"type": "data_structure", "kind": w["kind"], "ops": clean}


def _growth(w):
    functions = w.get("functions")
    if not isinstance(functions, list) or not 1 <= len(functions) <= 4:
        return None
    clean = []
    for f in functions:
        if not isinstance(f, dict):
            return None
        label, terms = f.get("label"), f.get("terms")
        if not isinstance(label, str) or not label.strip() or len(label) > 24:
            return None
        if not isinstance(terms, dict) or not terms or not all(k in GROWTH_TERMS and _num(v) for k, v in terms.items()):
            return None
        kept = {k: max(0.0, min(MAX_COEFF, float(terms[k]))) for k in GROWTH_TERMS if k in terms}
        if not any(kept.values()):
            return None
        clean.append({"label": label.strip(), "terms": kept})
    return {"type": "growth", "functions": clean}


_WIDGETS = {
    "growth": _growth,
    "vector_projection": _vector_projection,
    "function_plot": _function_plot,
    "distribution": _distribution,
    "tree": _tree,
    "graph": _graph,
    "data_structure": _data_structure,
}


def _widget(w):
    if not isinstance(w, dict) or w.get("type") not in ALLOWED_WIDGETS:
        return None
    return _WIDGETS[w["type"]](w)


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
    seen = []
    for s in sections:   # the same diagram twice adds nothing: keep the first
        if s["widget"] in seen:
            s["widget"] = None
        elif s["widget"]:
            seen.append(s["widget"])
    return {"title": title.strip(), "sections": sections}
