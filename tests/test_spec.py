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
        doc = validate(widget_doc({"type": "function_plot", "a": [1, 0], "b": [0, 1]}))
        self.assertIsNone(doc["sections"][0]["widget"])

    def test_coords_clamped_to_ten(self):
        doc = validate(widget_doc({"type": "vector_projection", "a": [50, -99], "b": [3, 4]}))
        self.assertEqual(doc["sections"][0]["widget"]["a"], [10.0, -10.0])
        self.assertEqual(doc["sections"][0]["widget"]["b"], [3.0, 4.0])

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


if __name__ == "__main__":
    unittest.main()
