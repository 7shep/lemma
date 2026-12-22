import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from spec import validate  # noqa: E402

GOOD_SECTION = {"heading": "H", "markdown": "text", "widget": None}


def widget_doc(widget):
    return {"title": "T", "sections": [{"heading": "H", "markdown": "m", "widget": widget}]}


class SpecTests(unittest.TestCase):
    def test_unknown_widget_type_becomes_null(self):
        doc = validate(widget_doc({"type": "pie_chart", "a": [1, 0], "b": [0, 1]}))
        self.assertIsNone(doc["sections"][0]["widget"])

    def test_big_coords_are_kept_and_absurd_ones_dropped(self):
        doc = validate(widget_doc({"type": "vector_projection", "a": [50, -99], "b": [3, 4]}))
        self.assertEqual(doc["sections"][0]["widget"]["a"], [50.0, -99.0])
        doc = validate(widget_doc({"type": "vector_projection", "a": [1e9, 1], "b": [3, 4]}))
        self.assertIsNone(doc["sections"][0]["widget"])

    def test_malformed_sections_dropped(self):
        raw = {"title": "T", "sections": [
            "not a dict",
            {"markdown": "no heading"},
            {"heading": 7, "markdown": "bad heading type"},
            {"heading": "H", "markdown": None},
            {"heading": "  ", "markdown": "blank heading"},
            GOOD_SECTION,
        ]}
        doc = validate(raw)
        self.assertEqual(len(doc["sections"]), 1)
        self.assertEqual(doc["sections"][0]["heading"], "H")

    def test_non_numeric_coords_give_null_widget(self):
        for widget in (
            {"type": "vector_projection", "a": ["x", 1], "b": [3, 4]},
            {"type": "vector_projection", "a": [1, 2, 3], "b": [3, 4]},
            {"type": "vector_projection", "a": [True, 1], "b": [3, 4]},
            {"type": "vector_projection", "a": [1, 1]},
            {"type": "vector_projection", "a": [1, 1], "b": "34"},
        ):
            with self.subTest(widget=widget):
                doc = validate(widget_doc(widget))
                self.assertEqual(len(doc["sections"]), 1)
                self.assertIsNone(doc["sections"][0]["widget"])

    def test_valid_doc_passes_through(self):
        widget = {"type": "vector_projection", "a": [5, 1], "b": [3, 4]}
        raw = {"title": "Vector projection", "sections": [
            {"heading": "Idea", "markdown": "Some **text**.", "widget": None},
            {"heading": "Example", "markdown": "$x$", "widget": widget},
        ]}
        doc = validate(raw)
        self.assertEqual(doc["title"], "Vector projection")
        self.assertEqual(doc["sections"][0], {"heading": "Idea", "markdown": "Some **text**.", "widget": None})
        self.assertEqual(doc["sections"][1]["widget"], {"type": "vector_projection", "a": [5.0, 1.0], "b": [3.0, 4.0]})

    def test_missing_title_defaults_to_notes(self):
        self.assertEqual(validate({"sections": []})["title"], "Notes")
        self.assertEqual(validate({"title": 5, "sections": []})["title"], "Notes")

    def test_non_dict_input_does_not_crash(self):
        self.assertEqual(validate(None), {"title": "Notes", "sections": []})
        self.assertEqual(validate({"title": "T", "sections": "nope"}), {"title": "T", "sections": []})



class NewWidgetTests(unittest.TestCase):
    def check(self, widget):
        return validate(widget_doc(widget))["sections"][0]["widget"]

    def test_function_plot_pads_and_never_clamps(self):
        w = self.check({"type": "function_plot", "kind": "polynomial", "params": [1, -3, 2]})
        self.assertEqual(w["params"], [1.0, -3.0, 2.0, 0.0])
        w = self.check({"type": "function_plot", "kind": "exponential", "params": [50, 1, 0]})
        self.assertEqual(w["params"], [50.0, 1.0, 0.0])
        for kind, params in (("sine", [1, 0, 0, 0]), ("sine", [1, 300, 0, 0]), ("logarithm", [1, 50, 0]), ("exponential", [1, 11, 0])):
            with self.subTest(kind=kind, params=params):
                self.assertIsNone(self.check({"type": "function_plot", "kind": kind, "params": params}))

    def test_function_plot_rejects_bad_input(self):
        for w in (
            {"type": "function_plot", "kind": "tangent", "params": [1]},
            {"type": "function_plot", "kind": "polynomial", "params": [1, 2, 3, 4, 5]},
            {"type": "function_plot", "kind": "polynomial", "params": ["1"]},
            {"type": "function_plot", "kind": "polynomial"},
        ):
            with self.subTest(w=w):
                self.assertIsNone(self.check(w))

    def test_distribution_keeps_the_lectures_numbers(self):
        # STAT 252: N(70, 8) used to be drawn as N(10, 5)
        for kind, params in (("normal", [70, 8]), ("poisson", [40]), ("uniform", [0, 60]), ("binomial", [100, 0.3]),
                             ("exponential", [0.02]), ("normal", [1000, 10])):
            with self.subTest(kind=kind):
                self.assertEqual(self.check({"type": "distribution", "kind": kind, "params": params})["params"], params)

    def test_distribution_drops_what_it_cannot_draw(self):
        for kind, params in (("binomial", [10.4, 0.5]), ("binomial", [10, 2]), ("normal", [0, 0]), ("poisson", [-1]), ("binomial", [5000, 0.5])):
            with self.subTest(kind=kind, params=params):
                self.assertIsNone(self.check({"type": "distribution", "kind": kind, "params": params}))

    def test_distribution_rejects_bad_input(self):
        for w in (
            {"type": "distribution", "kind": "normal", "params": [0]},
            {"type": "distribution", "kind": "gamma", "params": [1, 2]},
            {"type": "distribution", "kind": "uniform", "params": [3, 3]},
            {"type": "distribution", "kind": "uniform", "params": [5, 1]},
            {"type": "distribution", "kind": "poisson", "params": [float("nan")]},
        ):
            with self.subTest(w=w):
                self.assertIsNone(self.check(w))

    def test_tree(self):
        w = self.check({"type": "tree", "kind": "bst", "values": [5, 3, 8, 500]})
        self.assertEqual(w["values"], [5, 3, 8, 500])
        for bad in ([], [2.5], [5000], ["a"], list(range(16)), "5 3 8"):
            with self.subTest(bad=bad):
                self.assertIsNone(self.check({"type": "tree", "kind": "bst", "values": bad}))
        self.assertIsNone(self.check({"type": "tree", "kind": "avl", "values": [1]}))

    def test_graph(self):
        good = {"type": "graph", "nodes": ["A", "B", "C"], "edges": [[0, 1], [1, 2]]}
        w = self.check(good)
        self.assertEqual((w["algorithm"], w["start"], w["directed"]), ("bfs", 0, False))
        for patch in ({"edges": [[0, 3]]}, {"edges": [[1, 1]]}, {"edges": [[0, "1"]]}, {"start": 3},
                      {"algorithm": "dijkstra"}, {"nodes": ["A"]}, {"nodes": ["A", ""]}):
            with self.subTest(patch=patch):
                self.assertIsNone(self.check(dict(good, **patch)))

    def test_data_structure(self):
        w = self.check({"type": "data_structure", "kind": "min_heap", "ops": [["insert", 5], ["extract"]]})
        self.assertEqual(w["ops"], [["insert", 5], ["extract"]])
        for bad in (
            {"kind": "stack", "ops": [["enqueue", 1]]},
            {"kind": "stack", "ops": [["push"]]},
            {"kind": "stack", "ops": [["pop", 1]]},
            {"kind": "stack", "ops": []},
            {"kind": "stack", "ops": [["push", 1]] * 21},
            {"kind": "deque", "ops": [["push", 1]]},
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(self.check(dict(bad, type="data_structure")))


class GrowthTests(unittest.TestCase):
    def check(self, functions):
        return validate(widget_doc({"type": "growth", "functions": functions}))["sections"][0]["widget"]

    def test_valid_and_never_altered(self):
        w = self.check([{"label": "A2", "terms": {"n^2": 2, "n": 3, "1": 5}}])
        self.assertEqual(w["functions"][0]["terms"], {"1": 5.0, "n": 3.0, "n^2": 2.0})
        self.assertIsNone(self.check([{"label": "A2", "terms": {"n^2": 2, "n": 3, "1": -5}}]))

    def test_rejects_bad_input(self):
        ok = {"label": "f", "terms": {"n": 1}}
        for bad in ([], [ok] * 5, [{"label": "", "terms": {"n": 1}}], [{"label": "f", "terms": {"sqrt n": 1}}],
                    [{"label": "f", "terms": {"n": "1"}}], [{"label": "f", "terms": {"n": 0}}], "n"):
            with self.subTest(bad=bad):
                self.assertIsNone(self.check(bad))


class DuplicateWidgetTests(unittest.TestCase):
    def test_a_repeated_widget_is_kept_once(self):
        w = {"type": "tree", "kind": "bst", "values": [2, 1]}
        section = {"heading": "H", "markdown": "m", "widget": w}
        doc = validate({"title": "T", "sections": [section, dict(section), dict(section, widget=dict(w, values=[3]))]})
        self.assertEqual([s["widget"] is not None for s in doc["sections"]], [True, False, True])


class CustomWidgetTests(unittest.TestCase):
    def check(self, *blocks, **extra):
        return validate(widget_doc(dict({"type": "custom", "blocks": list(blocks)}, **extra)))["sections"][0]["widget"]

    def values(self, expr, controls=()):
        return self.check({"kind": "values", "items": [{"label": "v", "expr": expr}]}, controls=list(controls))

    def test_arithmetic_over_known_names_is_accepted(self):
        p = {"name": "p", "min": 0, "max": 1, "step": 0.1, "value": 0.5}
        for expr in ("p^2", "1 - (1-p)^3", "choose(5, 2)*p^2*(1-p)^3", "max(p, -p)", "sqrt(2*pi)", "e^-p", "log2(8)"):
            with self.subTest(expr=expr):
                self.assertIsNotNone(self.values(expr, [p]))

    def test_anything_else_is_rejected(self):
        for expr in ("__import__('os')", "open(1)", "p.real", "q + 1", "2**3", "2p", "[1]", "1 if 1 else 2",
                     "min(1)", "sin(1, 2)", "1;2", "x + 1", "(" * 80 + "1" + ")" * 80 + "+" * 200):
            with self.subTest(expr=expr[:30]):
                self.assertIsNone(self.values(expr))

    def test_blank_table_header_and_long_diagram_labels_are_kept(self):
        table = {"kind": "table", "columns": ["", "Positive"], "rows": [["Flu", "90"]]}
        self.assertEqual(self.check(table)["blocks"][0]["columns"], ["", "Positive"])
        diagram = {"kind": "diagram", "nodes": [{"id": "a", "label": "x" * 60}, {"id": "b", "label": "b"}], "edges": []}
        self.assertEqual(len(self.check(diagram)["blocks"][0]["nodes"]), 2)
        diagram["nodes"][0]["label"] = "x" * 61
        self.assertIsNone(self.check(diagram))

    def test_controls_are_checked(self):
        bad = [{"name": "x", "min": 0, "max": 1}, {"name": "sin", "min": 0, "max": 1}, {"name": "A b", "min": 0, "max": 1},
               {"name": "k", "min": 1, "max": 1}]
        self.assertEqual(self.check({"kind": "formula", "tex": "a"}, controls=bad)["controls"], [])
        bad = bad[1:]
        w = self.check({"kind": "formula", "tex": "a"}, controls=bad + [{"name": "n", "min": 1, "max": 9, "value": 7},
                                                                             {"name": "m", "min": 1, "max": 9, "value": 99}])
        self.assertEqual([(c["name"], c["value"]) for c in w["controls"]], [("n", 7)])

    def test_bad_block_is_dropped_and_the_rest_kept(self):
        w = self.check({"kind": "formula", "tex": "a^2"}, {"kind": "html", "html": "<script>"},
                       {"kind": "table", "columns": ["a"], "rows": [["1", "2"]]})
        self.assertEqual([b["kind"] for b in w["blocks"]], ["formula"])
        self.assertIsNone(self.check({"kind": "html"}))

    def test_steps_and_diagram(self):
        w = self.check({"kind": "steps", "code": ["a", "b"], "steps": [{"text": "t", "line": 9, "cells": [3, 1], "mark": [0, 5], "vars": [["i", 0]]}]},
                       {"kind": "diagram", "nodes": [{"id": "a"}, {"id": "b"}], "edges": [{"from": "a", "to": "b"}]})
        step = w["blocks"][0]["steps"][0]
        self.assertNotIn("line", step)
        self.assertEqual((step["cells"], step["mark"], step["vars"]), (["3", "1"], [0], [["i", "0"]]))
        self.assertEqual(w["blocks"][1]["nodes"][0], {"id": "a", "label": "a"})
        self.assertIsNone(self.check({"kind": "diagram", "nodes": [{"id": "a"}, {"id": "b"}], "edges": [{"from": "a", "to": "z"}]}))

    def test_title_and_caption_are_kept_on_every_type(self):
        w = validate(widget_doc({"type": "tree", "kind": "bst", "values": [1], "title": "T", "caption": "C"}))["sections"][0]["widget"]
        self.assertEqual((w["title"], w["caption"]), ("T", "C"))


class SourcesAndPracticeTests(unittest.TestCase):
    def test_sources_are_checked(self):
        s = dict(GOOD_SECTION, sources=[{"doc": 1, "page": 3}, {"doc": 2, "time": "12:30"}, {"page": 2}, {"doc": 0, "page": 1},
                                        {"doc": 2, "time": "<b>"}, "x", {"doc": 1, "page": 3}])
        self.assertEqual(validate({"sections": [s]})["sections"][0]["sources"],
                         [{"doc": 1, "page": 3}, {"doc": 2, "time": "12:30"}, {"doc": 1, "page": 2}, {"doc": 2}])
        self.assertNotIn("sources", validate({"sections": [dict(GOOD_SECTION, sources="x")]})["sections"][0])

    def test_practice_points_at_the_right_section_after_a_drop(self):
        doc = validate({"sections": [{"heading": "", "markdown": "dropped"}, dict(GOOD_SECTION, heading="Bayes")], "practice": [
            {"question": "Q1", "answer": "A1", "section": 2, "hint": "h"}, {"question": "Q1", "answer": "again"},
            {"question": "Q2"}, {"question": "Q3", "answer": "A3", "section": 1}, 7]})
        self.assertEqual(doc["practice"], [{"question": "Q1", "answer": "A1", "hint": "h", "section": "Bayes"},
                                           {"question": "Q3", "answer": "A3"}])


if __name__ == "__main__":
    unittest.main()
