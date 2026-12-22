"""Notes made from several files, big files in parts, exam reviews, and extra practice questions."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import extract  # noqa: E402
import lemma_action  # noqa: E402
import notebook  # noqa: E402

REPLY = json.dumps({"title": "T", "sections": [{"heading": "Bayes", "markdown": "m $x$", "widget": None,
                                                "sources": [{"doc": 1, "page": 2}, {"doc": 2, "time": "0:30"}]}],
                    "practice": [{"question": "Find $P(A)$", "answer": "**0.5**", "hint": "tree", "section": 1}]})


class MaterialTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name) / "classes" / "stat252" / "lemma"
        self.dir.mkdir(parents=True)
        self.seen = []

    def ask(self, prompt, images=None):
        self.seen.append((prompt, images))
        return self.reply

    reply = REPLY

    def note(self, slug="n", **doc):
        p = self.dir / (slug + ".json")
        p.write_text(json.dumps(dict({"status": "pending", "title": "L1", "created": "2027-01-11T15:00:00Z"}, **doc)))
        return p

    def run_note(self, p, **kw):
        return lemma_action.process_note(p, json.loads(p.read_text()), self.ask, **kw)

    def test_slides_and_a_recording_make_one_note(self):
        (self.dir / "n.src1.pdf").write_bytes(b"%PDF")
        (self.dir / "n.src2.webm.p1").write_bytes(b"aa")
        (self.dir / "n.src2.webm.p2").write_bytes(b"bb")
        p = self.note(transcript="my own note", sources=[{"name": "slides.pdf", "ext": "pdf"}, {"name": "Recording", "ext": "webm", "parts": 2}])
        heard = []
        real, extract.pdf_text = extract.pdf_text, lambda f: "Page 1:\nSlide text"
        try:
            out = self.run_note(p, audio_fn=lambda f: heard.append(f.read_bytes()) or "[0:30] spoken words", pages_fn=lambda f, e: [b"1", b"2"])
        finally:
            extract.pdf_text = real
        self.assertTrue(out.startswith("done"), out)
        self.assertEqual(heard, [b"aabb"])                       # the parts are joined in order
        prompt, images = self.seen[0]
        self.assertEqual(images, [b"1", b"2"])
        for text in ("=== Material 1: slides.pdf ===", "Slide text", "=== Material 2: Recording ===", "[0:30] spoken words",
                     "=== Material 3: Typed notes ===", "my own note", "Images 1 to 2 are pages 1 to 2 of material 1", "Write ONE set of notes"):
            self.assertIn(text, prompt)
        doc = json.loads(p.read_text())
        self.assertEqual(doc["sources"], [{"name": "slides.pdf", "ext": "pdf", "files": ["n.src1.pdf"]}, {"name": "Recording", "ext": "webm"}])
        self.assertEqual(doc["sections"][0]["sources"], [{"doc": 1, "page": 2}, {"doc": 2, "time": "0:30"}])
        self.assertEqual(doc["practice"][0]["answer"], "<p><strong>0.5</strong></p>")
        self.assertEqual(doc["practice"][0]["section"], "Bayes")
        self.assertEqual(sorted(f.name for f in self.dir.iterdir()), ["n.json", "n.md", "n.src1.pdf"])   # audio gone, PDF kept
        self.assertIn("## Practice", (self.dir / "n.md").read_text())

    def test_a_failed_note_keeps_every_part(self):
        (self.dir / "n.src1.mp3.p1").write_bytes(b"a")
        (self.dir / "n.src1.mp3.p2").write_bytes(b"b")
        p = self.note(sources=[{"name": "a.mp3", "ext": "mp3", "parts": 2}])
        self.assertTrue(self.run_note(p, audio_fn=lambda f: "").startswith("failed"))
        self.assertEqual(len(list(self.dir.glob("n.src1.mp3.p*"))), 2)

    def test_malformed_uploads_fail(self):
        for sources in ("x", [{"ext": "exe"}], [{"ext": "pdf", "parts": 0}], [{"ext": "pdf", "parts": True}], [{"ext": "pdf"}] * 9,
                        [{"ext": "pdf", "name": "../../x"}]):
            with self.subTest(sources=sources):
                self.assertTrue(self.run_note(self.note(sources=sources)).startswith("failed"))

    def test_review_reads_the_chosen_lectures_only(self):
        for slug, body in (("a", "ALPHA"), ("b", "BETA"), ("c", "GAMMA")):
            (self.dir / (slug + ".md")).write_text("---\ntitle: x\n---\n\n# Lecture %s\n\n%s\n\n## Practice\n\n**Question 1.** HIDDEN\n" % (slug, body))
        p = self.note("rev", kind="review", **{"from": ["a", "c"]})
        self.assertTrue(self.run_note(p).startswith("done"))
        prompt = self.seen[0][0]
        self.assertIn("=== Material 1: Lecture a ===", prompt)
        self.assertIn("GAMMA", prompt)
        self.assertNotIn("BETA", prompt)
        self.assertNotIn("HIDDEN", prompt)
        doc = json.loads(p.read_text())
        self.assertEqual((doc["kind"], doc["from"]), ("review", ["a", "c"]))
        for bad in (["../a"], ["missing"], [], "a", [5]):
            with self.subTest(bad=bad):
                self.assertTrue(self.run_note(self.note("rev", kind="review", **{"from": bad})).startswith("failed"))

    def test_more_practice_adds_and_never_harms_the_note(self):
        sections = [{"heading": "Bayes", "html": "<p>a &lt; b</p>", "widget": None}]
        old = [{"question": "<p>Old</p>", "answer": "<p>1</p>", "md": "Old"}]
        doc = dict(todo="practice", sections=sections, practice=old, missed=["Old"], transcript="t")
        self.reply = json.dumps({"practice": [{"question": "Old", "answer": "x"}, {"question": "New", "answer": "2"}]})
        p = self.note(**doc)
        self.assertEqual(self.run_note(p), "done (1 new questions)")
        self.assertIn("a < b", self.seen[0][0])
        self.assertIn("<missed>\nOld\n</missed>", self.seen[0][0])
        after = json.loads(p.read_text())
        self.assertEqual([q["md"] for q in after["practice"]], ["Old", "New"])
        self.assertEqual((after["status"], after["sections"], after["transcript"]), ("done", sections, "t"))
        self.assertNotIn("todo", after)
        self.reply = "no json"
        p = self.note(**doc)
        self.assertTrue(self.run_note(p).startswith("failed"))
        after = json.loads(p.read_text())
        self.assertEqual((after["status"], after["practice"], after["sections"]), ("done", old, sections))
        self.assertIn("practiceError", after)

    def test_practice_from_a_typed_note(self):
        (self.dir / "n.md").write_text("---\ntitle: x\n---\n\n# Mine\n\nHEAPS")
        self.reply = json.dumps({"practice": [{"question": "New", "answer": "2"}]})
        self.assertEqual(self.run_note(self.note(kind="blank", todo="practice")), "done (1 new questions)")
        self.assertIn("HEAPS", self.seen[0][0])

    def test_workflow_flags(self):
        self.assertEqual(lemma_action.pending_exts({"sources": [{"ext": "m4a"}, {"ext": "pptx"}]}), {"m4a", "pptx"})
        self.assertEqual(lemma_action.pending_exts({"todo": "practice", "sources": [{"ext": "m4a"}]}), set())
        self.assertEqual(lemma_action.pending_exts({}), set())


class MarkerTests(unittest.TestCase):
    def test_transcripts_carry_times(self):
        segs = [(0.0, " a"), (12, "b "), (31, "c"), (3700, "d")]
        self.assertEqual(extract.timed_text(segs), "[0:00] a b\n[0:31] c\n[1:01:40] d")

    def test_pages_are_numbered_and_blank_ones_skipped(self):
        self.assertEqual(extract.mark_pages(["one", " ", "three"]), "Page 1:\none\n\nPage 3:\nthree")

    def test_plain_prompt_is_unchanged_by_the_extras(self):
        self.assertEqual(notebook.build_prompt("x", []), notebook.PROMPT + "x\n</lecture>")


if __name__ == "__main__":
    unittest.main()
