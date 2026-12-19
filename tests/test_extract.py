import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import extract  # noqa: E402
import lemma_action  # noqa: E402

RESPONSE = ROOT / "examples" / "vector-projection.response.json"
WNS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
ANS = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
       'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')


def make_docx(path, body):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("word/document.xml", '<w:document %s><w:body>%s</w:body></w:document>' % (WNS, body))


def make_pptx(path, slides, notes=None):
    """slides: list of paragraph lists. notes: {slide number (1-based): [paragraphs]}."""
    notes = notes or {}
    with zipfile.ZipFile(path, "w") as z:
        for i, paras in enumerate(slides, 1):
            body = "".join("<a:p><a:r><a:t>%s</a:t></a:r></a:p>" % t for t in paras)
            z.writestr("ppt/slides/slide%d.xml" % i,
                       '<p:sld %s><p:cSld><p:spTree><p:sp><p:txBody>%s</p:txBody></p:sp></p:spTree></p:cSld></p:sld>' % (ANS, body))
            if i in notes:
                n = "".join("<a:p><a:r><a:t>%s</a:t></a:r></a:p>" % t for t in notes[i])
                z.writestr("ppt/notesSlides/notesSlide%d.xml" % i,
                           '<p:notes %s><p:cSld><p:spTree>'
                           '<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>%d</a:t></a:r></a:p></p:txBody></p:sp>'
                           '<p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody>%s</p:txBody></p:sp>'
                           '</p:spTree></p:cSld></p:notes>' % (ANS, i, n))
                z.writestr("ppt/slides/_rels/slide%d.xml.rels" % i,
                           '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                           '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide%d.xml"/>'
                           '</Relationships>' % i)


class ExtractTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_docx_paragraphs_tabs_and_breaks(self):
        f = self.dir / "a.docx"
        make_docx(f, '<w:p><w:r><w:t>Heaps</w:t></w:r></w:p><w:p/>'
                     '<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t></w:r></w:p>')
        self.assertEqual(extract.extract_text(f, "docx"), "Heaps\na\tb\nc")

    def test_pptx_slides_in_numeric_order_with_speaker_notes(self):
        f = self.dir / "a.pptx"
        slides = [["Slide one title"], ["Two"]] + [["s%d" % i] for i in range(3, 11)]
        make_pptx(f, slides, notes={2: ["Say this out loud"]})
        text = extract.extract_text(f, "pptx")
        self.assertTrue(text.startswith("Slide 1:\nSlide one title\n\nSlide 2:\nTwo\nSpeaker notes:\nSay this out loud"))
        self.assertLess(text.index("Slide 9:"), text.index("Slide 10:"))   # numeric, not alphabetic
        self.assertNotIn("\n2\n", text)                                    # slide-number placeholder skipped

    def test_audio_uses_the_given_transcriber(self):
        f = self.dir / "a.mp3"
        f.write_bytes(b"not really audio")
        self.assertEqual(extract.extract_text(f, "mp3", audio_fn=lambda p: "  hello   world \n\n\n\n x "), "hello   world\n\n x")

    def test_errors_are_value_errors_with_a_message(self):
        bad = self.dir / "bad.docx"
        bad.write_bytes(b"this is not a zip")
        with self.assertRaisesRegex(ValueError, "not a valid"):
            extract.extract_text(bad, "docx")
        empty = self.dir / "e.docx"
        make_docx(empty, "<w:p/>")
        with self.assertRaisesRegex(ValueError, "no text"):
            extract.extract_text(empty, "docx")
        silent = self.dir / "s.wav"
        silent.write_bytes(b"x")
        with self.assertRaisesRegex(ValueError, "no speech"):
            extract.extract_text(silent, "wav", audio_fn=lambda p: "")
        with self.assertRaisesRegex(ValueError, "unsupported"):
            extract.extract_text(bad, "exe")
        notppt = self.dir / "n.pptx"
        make_docx(notppt, "<w:p/>")
        with self.assertRaisesRegex(ValueError, "no slides"):
            extract.extract_text(notppt, "pptx")

    def test_oversize_file_is_refused(self):
        f = self.dir / "big.pdf"
        f.write_bytes(b"x")
        with mock.patch.object(extract, "MAX_FILE_BYTES", 0):
            with self.assertRaisesRegex(ValueError, "larger than"):
                extract.extract_text(f, "pdf")

    def test_pdf_without_pdftotext_says_so(self):
        f = self.dir / "a.pdf"
        f.write_bytes(b"%PDF-1.4")
        with mock.patch.object(extract.shutil, "which", return_value=None):
            with self.assertRaisesRegex(ValueError, "pdftotext"):
                extract.extract_text(f, "pdf")


class PageImageTests(unittest.TestCase):
    def test_missing_tools_are_reported(self):
        with mock.patch.object(extract.shutil, "which", return_value=None):
            with self.assertRaisesRegex(ValueError, "pdftoppm"):
                extract.page_images("x.pdf", "pdf")
        with mock.patch.object(extract.shutil, "which", side_effect=lambda n: "/bin/true" if n == "pdftoppm" else None):
            with self.assertRaisesRegex(ValueError, "LibreOffice"):
                extract.page_images("x.pptx", "pptx")

    def test_tools_get_no_credentials(self):
        with mock.patch.dict(extract.os.environ, {"CLAUDE_CODE_OAUTH_TOKEN": "t", "SOME_API_KEY": "k"}), \
                mock.patch.object(extract.subprocess, "run", return_value=mock.Mock(returncode=0)) as run:
            extract._run_tool(["x"], "x", 1)
        env = run.call_args.kwargs["env"]
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN", env)
        self.assertNotIn("SOME_API_KEY", env)


class UploadNoteTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.lemma = self.root / "classes" / "lemma-test" / "lemma"
        self.lemma.mkdir(parents=True)
        self.reply = lambda prompt: RESPONSE.read_text(encoding="utf-8")

    def tearDown(self):
        self._tmp.cleanup()

    def stub(self, ext="docx", **fields):
        doc = {"status": "pending", "title": "From upload", "created": "2026-12-19T10:00:00Z",
               "source": {"name": "Lecture 3.%s" % ext, "ext": ext}}
        doc.update(fields)
        p = self.lemma / "2026-12-19-upload.json"
        p.write_text(json.dumps(doc), encoding="utf-8")
        return p

    def process(self, p, ask=None, **kw):
        kw.setdefault("pages_fn", lambda f, ext: [])
        return lemma_action.process_note(p, json.loads(p.read_text()), ask or self.reply, **kw)

    def test_docx_upload_becomes_notes_and_the_file_is_removed(self):
        src = self.lemma / "2026-12-19-upload.src.docx"
        make_docx(src, '<w:p><w:r><w:t>Projection of b onto a</w:t></w:r></w:p>')
        p = self.stub()
        prompts = []
        out = self.process(p, lambda pr: prompts.append(pr) or self.reply(pr))
        self.assertTrue(out.startswith("done"), out)
        self.assertIn("Projection of b onto a", prompts[0])
        doc = json.loads(p.read_text())
        self.assertEqual(doc["status"], "done")
        self.assertEqual(doc["transcript"], "Projection of b onto a")
        self.assertEqual(doc["source"], {"name": "Lecture 3.docx", "ext": "docx"})
        self.assertFalse(src.exists())
        self.assertTrue(p.with_suffix(".md").exists())

    def test_page_images_are_sent_to_claude(self):
        make_docx(self.lemma / "2026-12-19-upload.src.docx", "<w:p/>")   # no text at all, like a scan
        p = self.stub()
        seen = {}
        def ask(prompt, images=None):
            seen.update(prompt=prompt, images=images)
            return self.reply(prompt)
        out = self.process(p, ask, pages_fn=lambda f, ext: [b"page1", b"page2"])
        self.assertTrue(out.startswith("done"), out)
        self.assertEqual(seen["images"], [b"page1", b"page2"])
        self.assertIn("attached as images", seen["prompt"])

    def test_audio_upload_uses_transcriber(self):
        (self.lemma / "2026-12-19-upload.src.mp3").write_bytes(b"audio")
        p = self.stub("mp3")
        out = self.process(p, audio_fn=lambda f: "a is (5,1) and b is (3,4)")
        self.assertTrue(out.startswith("done"), out)
        self.assertEqual(json.loads(p.read_text())["transcript"], "a is (5,1) and b is (3,4)")

    def test_failure_keeps_the_file_and_the_source(self):
        src = self.lemma / "2026-12-19-upload.src.docx"
        src.write_bytes(b"garbage")
        p = self.stub()
        out = self.process(p)
        self.assertTrue(out.startswith("failed"), out)
        doc = json.loads(p.read_text())
        self.assertEqual(doc["status"], "failed")
        self.assertIn("source", doc)
        self.assertTrue(src.exists())

    def test_missing_upload_fails(self):
        p = self.stub()
        self.assertIn("missing", self.process(p))

    def test_source_cannot_point_elsewhere(self):
        outside = self.lemma.parent / "outside.docx"
        make_docx(outside, '<w:p><w:r><w:t>leaked-text</w:t></w:r></w:p>')
        for source in ({"ext": "../outside.docx"}, {"ext": "exe"}, {"file": "../outside.docx"}, "docx", {"ext": 5}):
            with self.subTest(source=source):
                p = self.stub(source=source)
                self.assertTrue(self.process(p).startswith("failed"))
                self.assertNotIn("leaked-text", p.read_text())

    def test_symlinked_upload_is_refused(self):
        target = self.lemma.parent / "real.docx"
        make_docx(target, '<w:p><w:r><w:t>linked</w:t></w:r></w:p>')
        (self.lemma / "2026-12-19-upload.src.docx").symlink_to(target)
        p = self.stub()
        self.assertTrue(self.process(p).startswith("failed"))
        self.assertTrue(target.exists())

    def test_find_notes_ignores_upload_files(self):
        (self.lemma / "2026-12-19-upload.src.docx").write_bytes(b"x")
        p = self.stub()
        self.assertEqual(lemma_action.find_notes(self.root), [p])

    def test_pending_flags_audio_for_the_workflow(self):
        import contextlib
        import io
        import os
        (self.lemma / "2026-12-19-upload.src.wav").write_bytes(b"x")
        self.stub("wav")
        out_file = self.root / "gh_output"
        with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(out_file)}), contextlib.redirect_stdout(io.StringIO()):
            lemma_action.main([str(self.root), "--pending"])
        self.assertEqual(out_file.read_text(), "has_pending=true\nhas_audio=true\nhas_office=false\n")


if __name__ == "__main__":
    unittest.main()
