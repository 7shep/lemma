import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import lemma_action  # noqa: E402

RESPONSE = ROOT / "examples" / "vector-projection.response.json"


def stub(root, cls="cisc235", slug="2026-12-17-test", status="pending", **fields):
    d = root / "classes" / cls / "lemma"
    d.mkdir(parents=True, exist_ok=True)
    doc = {"status": status, "title": "Projection", "transcript": "a=(5,1), b=(3,4).",
           "created": "2026-12-17T10:00:00Z"}
    doc.update(fields)
    p = d / (slug + ".json")
    p.write_text(json.dumps(doc), encoding="utf-8")
    return p


def run(root, *args):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = lemma_action.main([str(root)] + list(args))
    return code, out.getvalue()


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


class ActionTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_pending_becomes_done_with_md(self):
        p = stub(self.root)
        code, out = run(self.root, "--response", str(RESPONSE))
        self.assertEqual(code, 0)
        self.assertIn("2026-12-17-test.json: done", out)
        doc = read(p)
        self.assertEqual(doc["status"], "done")
        self.assertEqual(doc["title"], "Projection")  # stub title wins
        self.assertEqual(doc["created"], "2026-12-17T10:00:00Z")
        self.assertEqual(doc["transcript"], "a=(5,1), b=(3,4).")
        self.assertTrue(doc["generated"].endswith("Z"))
        self.assertEqual(len(doc["sections"]), 4)
        widget_section = doc["sections"][1]
        self.assertEqual(widget_section["heading"], "Worked example: a = (5, 1), b = (3, 4)")
        self.assertEqual(widget_section["widget"], {"type": "vector_projection", "a": [5.0, 1.0], "b": [3.0, 4.0]})
        self.assertIn("<ul><li>Dot product:", widget_section["html"])
        self.assertIsNone(doc["sections"][0]["widget"])
        md = p.with_suffix(".md").read_text(encoding="utf-8")
        self.assertTrue(md.startswith('---\ntitle: "Projection"\nupdated: 20'))
        self.assertIn("summary: Lemma notes, written from a lecture transcript.\n---\n\n# Projection\n\n## ", md)
        self.assertIn("*Interactive diagram: open this note in Lemma.*", md)

    def test_ask_error_marks_failed_and_keeps_transcript(self):
        p = stub(self.root)

        def boom(prompt):
            raise RuntimeError("claude exited 1: " + "x" * 400)

        with mock.patch.object(lemma_action.notebook, "ask_llm", boom):
            code, _ = run(self.root)
        self.assertEqual(code, 0)
        doc = read(p)
        self.assertEqual(doc["status"], "failed")
        self.assertLessEqual(len(doc["error"]), 300)
        self.assertIn("claude exited 1", doc["error"])
        self.assertEqual(doc["transcript"], "a=(5,1), b=(3,4).")
        self.assertFalse(p.with_suffix(".md").exists())

    def test_reply_without_sections_fails(self):
        p = stub(self.root)
        reply = self.root / "reply.json"
        reply.write_text('{"title": "T", "sections": []}', encoding="utf-8")
        run(self.root, "--response", str(reply))
        doc = read(p)
        self.assertEqual(doc["status"], "failed")
        self.assertEqual(doc["error"], "Claude returned no usable sections")
        self.assertFalse(p.with_suffix(".md").exists())

    def test_bad_transcripts_fail_without_asking(self):
        empty = stub(self.root, slug="2026-12-17-empty", transcript="  \n")
        long = stub(self.root, slug="2026-12-17-long", transcript="x" * 120001)
        calls = []

        def ask(prompt):
            calls.append(prompt)
            return "{}"

        with mock.patch.object(lemma_action.notebook, "ask_llm", ask):
            run(self.root)
        self.assertEqual(calls, [])
        self.assertEqual(read(empty)["error"], "transcript is empty")
        self.assertEqual(read(long)["error"], "transcript is longer than 120000 characters")

    def test_prompt_contains_transcript_and_closing_tag(self):
        p = stub(self.root)
        seen = []

        def ask(prompt):
            seen.append(prompt)
            return RESPONSE.read_text(encoding="utf-8")

        outcome = lemma_action.process_note(p, read(p), ask)
        self.assertTrue(outcome.startswith("done"))
        self.assertEqual(seen[0], lemma_action.notebook.PROMPT + "a=(5,1), b=(3,4).\n</lecture>")

    def test_html_is_escaped_in_rendered_sections(self):
        p = stub(self.root)
        reply = self.root / "reply.json"
        reply.write_text(json.dumps({"title": "T", "sections": [
            {"heading": "<b>H</b>", "markdown": "<script>alert(1)</script> and **x**", "widget": None}]}),
            encoding="utf-8")
        run(self.root, "--response", str(reply))
        html = read(p)["sections"][0]["html"]
        self.assertIn("&lt;script&gt;", html)
        self.assertNotIn("<script>", html)
        self.assertIn("<strong>x</strong>", html)

    def test_untouched_files(self):
        pending = stub(self.root)
        stub(self.root, slug="2026-12-17-test.ink", status="pending")  # the ink sidecar: never touched
        stub(self.root, slug="done-note", status="done")
        stub(self.root, slug="failed-note", status="failed", error="x")
        stub(self.root, cls="Bad_Class")
        stub(self.root, slug="Bad_Slug")
        lemma = self.root / "classes" / "cisc235" / "lemma"
        (lemma / "arr.json").write_text("[1, 2]", encoding="utf-8")
        (lemma / "garbage.json").write_text("{not json", encoding="utf-8")
        others = [p for p in (self.root / "classes").rglob("*.json") if p != pending]
        before = {p: p.read_bytes() for p in others}
        self.assertEqual(len(others), 7)

        code, out = run(self.root, "--response", str(RESPONSE))
        self.assertEqual(code, 0)
        self.assertEqual(out.strip().splitlines(), ["classes/cisc235/lemma/2026-12-17-test.json: done (4 sections)"])
        for p in others:
            self.assertEqual(p.read_bytes(), before[p], p.name)
        self.assertEqual(read(pending)["status"], "done")

    def test_pending_count_and_github_output(self):
        stub(self.root)
        stub(self.root, slug="done-note", status="done")
        out_file = self.root / "gh_output.txt"
        with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(out_file)}):
            code, out = run(self.root, "--pending")
            self.assertEqual((code, out), (0, "1\n"))
            self.assertEqual(out_file.read_text(encoding="utf-8"), "has_pending=true\nhas_audio=false\nhas_office=false\n")
            self.assertEqual(read(self.root / "classes" / "cisc235" / "lemma" / "2026-12-17-test.json")["status"],
                             "pending")
            out_file.unlink()
            for p in (self.root / "classes" / "cisc235" / "lemma").glob("*.json"):
                if p.name != "done-note.json":
                    p.write_text('{"status": "done"}', encoding="utf-8")
            code, out = run(self.root, "--pending")
            self.assertEqual((code, out), (0, "0\n"))
            self.assertEqual(out_file.read_text(encoding="utf-8"), "has_pending=false\nhas_audio=false\nhas_office=false\n")

    def test_missing_root_is_usage_error(self):
        code, _ = run(self.root / "nope", "--pending")
        self.assertEqual(code, 1)

    def test_symlinks_are_skipped(self):
        outside = Path(tempfile.mkdtemp())
        try:
            target = stub(outside, cls="cisc235", slug="linked")
            before = target.read_bytes()
            lemma = self.root / "classes" / "cisc235" / "lemma"
            lemma.mkdir(parents=True)
            try:
                os.symlink(target, lemma / "linked.json")
                os.symlink(outside / "classes" / "cisc235" / "lemma", self.root / "classes" / "linked-class",
                           target_is_directory=True)
            except OSError as e:
                raise unittest.SkipTest("symlinks not permitted: %s" % e)
            run(self.root, "--response", str(RESPONSE))
            self.assertEqual(target.read_bytes(), before)
            self.assertTrue((lemma / "linked.json").is_symlink())
        finally:
            import shutil
            shutil.rmtree(outside, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
