"""Validate the notes document. Anything malformed is dropped, never raised.

Numbers are never adjusted: a widget holding a value we can't draw is dropped, because a diagram that quietly
shows a different number from the lecture is worse than no diagram.
"""
import ast
import math
import re

ALLOWED_WIDGETS = {"vector_projection", "function_plot", "distribution", "tree", "graph", "data_structure", "growth", "custom"}
BIG = 1000000.0
MAX_COORD = 10000.0

# kind -> number of parameters (function_plot may give fewer; the rest are zero-filled)
FN_ARITY = {"polynomial": 4, "sine": 4, "exponential": 3, "logarithm": 3}
# kind -> what can be drawn for each parameter, in order (static/widgetlogic.js has the same numbers).
# The plot runs over x = -10..10, so a logarithm starting past 9 would be off the page.
FN_RANGES = {
    "polynomial": [(-BIG, BIG)] * 4,
    "sine": [(-BIG, BIG), (-20, 20), (-100, 100), (-BIG, BIG)],
    "exponential": [(-BIG, BIG), (-10, 10), (-BIG, BIG)],
    "logarithm": [(-BIG, BIG), (-BIG, 9), (-BIG, BIG)],
}
DIST_RANGES = {
    "normal": [(-BIG, BIG), (0.0001, BIG)],
    "binomial": [(1, 1000), (0, 1)],
    "poisson": [(0.0001, 1000)],
    "exponential": [(0.0001, 10000)],
    "uniform": [(-BIG, BIG), (-BIG, BIG)],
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
MAX_PRACTICE = 12
MAX_TREE_VALUES, MAX_GRAPH_NODES, MAX_GRAPH_EDGES, MAX_OPS = 15, 12, 30, 20


def _coord(v):
    return float(v) if _num(v) and abs(v) <= MAX_COORD else None


def _vec(v):
    if not isinstance(v, list) or len(v) != 2:
        return None
    xs = [_coord(x) for x in v]
    return None if None in xs else xs


def _num(v):
    return not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v)


def _int(v, lo, hi):
    """v as an int if it is a whole number within [lo, hi], else None."""
    return int(v) if _num(v) and v == int(v) and lo <= v <= hi else None


def _in_ranges(params, ranges):
    return all(lo <= x <= hi for x, (lo, hi) in zip(params, ranges))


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
    params = [float(x) for x in params] + [0.0] * (arity - len(params))
    if not _in_ranges(params, FN_RANGES[w["kind"]]) or (w["kind"] == "sine" and params[1] == 0):
        return None
    return {"type": "function_plot", "kind": w["kind"], "params": params}


def _distribution(w):
    ranges = DIST_RANGES.get(w.get("kind"))
    params = w.get("params")
    if ranges is None or not isinstance(params, list) or len(params) != len(ranges) or not all(_num(x) for x in params):
        return None
    params = [float(x) for x in params]
    if not _in_ranges(params, ranges) or (w["kind"] == "binomial" and params[0] != int(params[0])):
        return None
    if w["kind"] == "uniform" and not params[0] < params[1]:
        return None
    return {"type": "distribution", "kind": w["kind"], "params": params}


def _tree(w):
    values = w.get("values")
    if w.get("kind") != "bst" or not isinstance(values, list) or not 1 <= len(values) <= MAX_TREE_VALUES:
        return None
    values = [_int(v, -999, 999) for v in values]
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
            v = _int(o[1], -999, 999) if len(o) == 2 else None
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
        kept = {k: float(terms[k]) for k in GROWTH_TERMS if k in terms}
        if not any(kept.values()) or not all(0 <= v <= MAX_COEFF for v in kept.values()):
            return None
        clean.append({"label": label.strip(), "terms": kept})
    return {"type": "growth", "functions": clean}


# ---------- "custom": a widget composed from preset blocks ----------

# name -> number of arguments. static/widgetlogic.js has the same list.
EXPR_FUNCS = {"sin": 1, "cos": 1, "tan": 1, "exp": 1, "ln": 1, "log": 1, "log2": 1, "log10": 1, "sqrt": 1,
              "abs": 1, "floor": 1, "ceil": 1, "factorial": 1, "min": 2, "max": 2, "choose": 2}
NAME_RE = re.compile(r"[a-z][a-z0-9_]{0,7}")
_OPS = (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow, ast.USub, ast.Load)


def _expr(v, names):
    """The expression if it is plain arithmetic over `names`, else None. It is parsed here and never run."""
    if not isinstance(v, str) or not v.strip() or len(v) > 160 or "**" in v or not re.fullmatch(r"[a-z0-9_+\-*/^()., ]+", v):
        return None
    try:
        tree = ast.parse(v.replace("^", "**").strip(), mode="eval")
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None

    def ok(n, depth):
        if depth > 30:
            return False
        if isinstance(n, ast.Constant):
            return type(n.value) in (int, float)
        if isinstance(n, ast.Name):
            return n.id in names or n.id in ("pi", "e")
        if isinstance(n, ast.BinOp):
            return isinstance(n.op, _OPS) and ok(n.left, depth + 1) and ok(n.right, depth + 1)
        if isinstance(n, ast.UnaryOp):
            return isinstance(n.op, ast.USub) and ok(n.operand, depth + 1)
        if isinstance(n, ast.Call):
            return (isinstance(n.func, ast.Name) and EXPR_FUNCS.get(n.func.id) == len(n.args) and not n.keywords
                    and all(ok(a, depth + 1) for a in n.args))
        return False

    return v.strip() if ok(tree.body, 0) else None


def _text(v, limit):
    """A short string (numbers are turned into text), or None."""
    if _num(v):
        v = "%g" % v
    if not isinstance(v, str) or not v.strip() or len(v) > limit:
        return None
    return v.strip()


def _list(v, lo, hi):
    return v if isinstance(v, list) and lo <= len(v) <= hi else None


def _controls(raw):
    out, names = [], set()
    for c in (raw if isinstance(raw, list) else [])[:4]:
        if not isinstance(c, dict):
            continue
        name, lo, hi, step = c.get("name"), c.get("min"), c.get("max"), c.get("step", 1)
        if (not isinstance(name, str) or not NAME_RE.fullmatch(name) or name in names or name in ("x", "pi", "e")
                or name in EXPR_FUNCS or not all(_num(n) for n in (lo, hi, step)) or not lo < hi or step <= 0):
            continue
        value = c.get("value", lo)
        if not _num(value) or not lo <= value <= hi:   # the blocks that use it are dropped with it
            continue
        names.add(name)
        out.append({"name": name, "label": _text(c.get("label"), 40) or name, "min": lo, "max": hi, "step": step, "value": value})
    return out


def _block_formula(b, names):
    tex = _text(b.get("tex"), 400)
    return tex and {"kind": "formula", "tex": tex}


def _block_values(b, names):
    items = []
    for i in _list(b.get("items"), 1, 6) or []:
        label = _text(i.get("label"), 40) if isinstance(i, dict) else None
        expr = _expr(i.get("expr"), names) if label else None
        if not expr:
            return None
        items.append({"label": label, "expr": expr, "unit": _text(i.get("unit"), 12) or ""})
    return items and {"kind": "values", "items": items}


def _block_plot(b, names):
    axis = b.get("x")
    if not isinstance(axis, dict) or not _num(axis.get("min")) or not _num(axis.get("max")) or not axis["min"] < axis["max"]:
        return None
    series = []
    for s in _list(b.get("series"), 1, 4) or []:
        label = _text(s.get("label"), 40) if isinstance(s, dict) else None
        expr = _expr(s.get("expr"), names | {"x"}) if label else None
        if not expr:
            return None
        series.append({"label": label, "expr": expr})
    return series and {"kind": "plot", "x": {"min": axis["min"], "max": axis["max"], "label": _text(axis.get("label"), 24) or "x"},
                       "series": series}


def _block_table(b, names):
    # A header may be blank, like the corner of a two-way table.
    columns = ["" if isinstance(c, str) and not c.strip() else _text(c, 60) for c in _list(b.get("columns"), 1, 6) or []]
    rows = _list(b.get("rows"), 1, 16)
    if not columns or None in columns or not rows:
        return None
    clean = []
    for r in rows:
        if not isinstance(r, list) or len(r) != len(columns):
            return None
        clean.append([_text(c, 120) or "" for c in r])
    return {"kind": "table", "columns": columns, "rows": clean}


def _block_steps(b, names):
    code = b.get("code", [])
    if not isinstance(code, list) or len(code) > 30 or not all(isinstance(x, str) and len(x) <= 120 for x in code):
        return None
    steps = []
    for s in _list(b.get("steps"), 1, 30) or []:
        text = _text(s.get("text"), 240) if isinstance(s, dict) else None
        if not text:
            return None
        step = {"text": text}
        line = s.get("line")
        if isinstance(line, int) and not isinstance(line, bool) and 1 <= line <= len(code):
            step["line"] = line
        cells = _list(s.get("cells"), 1, 16)
        if cells:
            step["cells"] = [_text(c, 10) or "" for c in cells]
            step["mark"] = [m for m in (s.get("mark") if isinstance(s.get("mark"), list) else [])
                            if isinstance(m, int) and not isinstance(m, bool) and 0 <= m < len(cells)]
        pairs = [[_text(p[0], 24), _text(p[1], 40)] for p in (s.get("vars") if isinstance(s.get("vars"), list) else [])[:8]
                 if isinstance(p, list) and len(p) == 2]
        step["vars"] = [p for p in pairs if None not in p]
        steps.append(step)
    return steps and {"kind": "steps", "code": code, "steps": steps}


def _block_diagram(b, names):
    nodes, ids = [], set()
    for n in _list(b.get("nodes"), 2, 14) or []:
        nid = _text(n.get("id"), 24) if isinstance(n, dict) else None
        label = _text(n.get("label", nid), 60) if nid else None
        if not label or nid in ids:
            return None
        ids.add(nid)
        nodes.append({"id": nid, "label": label})
    edges = []
    for e in (b.get("edges") if isinstance(b.get("edges"), list) else [])[:24]:
        if not isinstance(e, dict) or e.get("from") not in ids or e.get("to") not in ids or e["from"] == e["to"]:
            return None
        edges.append({"from": e["from"], "to": e["to"], "label": _text(e.get("label"), 24) or ""})
    layout = b.get("layout") if b.get("layout") in ("down", "right", "circle") else "down"
    return nodes and {"kind": "diagram", "layout": layout, "nodes": nodes, "edges": edges}


_BLOCKS = {"formula": _block_formula, "values": _block_values, "plot": _block_plot,
           "table": _block_table, "steps": _block_steps, "diagram": _block_diagram}


def _custom(w):
    raw = w.get("blocks")
    if not isinstance(raw, list):
        return None
    controls = _controls(w.get("controls"))
    names = {c["name"] for c in controls}
    blocks = []
    for b in raw[:5]:
        build = _BLOCKS.get(b.get("kind")) if isinstance(b, dict) and isinstance(b.get("kind"), str) else None
        clean = build(b, names) if build else None
        if clean:   # a bad block is dropped; the rest of the widget still shows
            blocks.append(clean)
    return {"type": "custom", "controls": controls, "blocks": blocks} if blocks else None


_WIDGETS = {
    "custom": _custom,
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
    clean = _WIDGETS[w["type"]](w)
    if clean:   # every widget shares the same frame: an optional title and caption
        for key, limit in (("title", 70), ("caption", 280)):
            text = w.get(key)
            if isinstance(text, str) and text.strip() and len(text) <= limit:
                clean[key] = text.strip()
    return clean


def _section(s):
    if not isinstance(s, dict):
        return None
    heading, markdown = s.get("heading"), s.get("markdown")
    if not isinstance(heading, str) or not isinstance(markdown, str):
        return None
    if not heading.strip() or not markdown.strip():
        return None
    clean = {"heading": heading.strip(), "markdown": markdown, "widget": _widget(s.get("widget"))}
    sources = _sources(s.get("sources"))
    if sources:
        clean["sources"] = sources
    return clean


TIME_RE = re.compile(r"\d{1,3}:[0-5]\d(:[0-5]\d)?")


def _sources(raw):
    """Where a section came from: [{"doc": 1, "page": 3}, {"doc": 2, "time": "12:30"}, {"doc": 3}]."""
    out = []
    for s in raw if isinstance(raw, list) else []:
        doc = _int(s.get("doc", 1), 1, 60) if isinstance(s, dict) else None
        if doc is None:
            continue
        ref, page, time = {"doc": doc}, _int(s.get("page"), 1, 5000), s.get("time")
        if page is not None:
            ref["page"] = page
        elif isinstance(time, str) and TIME_RE.fullmatch(time):
            ref["time"] = time
        if ref not in out:
            out.append(ref)
    return out[:4]


def practice(raw, headings=()):
    """Clean practice questions. "section" (counted from 1) becomes the heading it points at."""
    out, seen = [], set()
    for q in raw if isinstance(raw, list) else []:
        if not isinstance(q, dict):
            continue
        question, answer, hint = _text(q.get("question"), 2000), _text(q.get("answer"), 5000), _text(q.get("hint"), 600)
        if not question or not answer or question in seen:
            continue
        seen.add(question)
        item = {"question": question, "answer": answer}
        if hint:
            item["hint"] = hint
        at = _int(q.get("section"), 1, len(headings)) if headings else None
        if at and headings[at - 1]:
            item["section"] = headings[at - 1]
        out.append(item)
    return out[:MAX_PRACTICE]


def validate(doc):
    if not isinstance(doc, dict):
        doc = {}
    title = doc.get("title")
    if not isinstance(title, str) or not title.strip():
        title = "Notes"
    raw = doc.get("sections")
    checked = [_section(x) for x in raw] if isinstance(raw, list) else []
    sections = [s for s in checked if s]
    seen = []
    for s in sections:   # the same diagram twice adds nothing: keep the first
        if s["widget"] in seen:
            s["widget"] = None
        elif s["widget"]:
            seen.append(s["widget"])
    clean = {"title": title.strip(), "sections": sections}
    questions = practice(doc.get("practice"), [s["heading"] if s else None for s in checked])
    if questions:
        clean["practice"] = questions
    return clean
