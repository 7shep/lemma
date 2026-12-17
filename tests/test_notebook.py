import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import notebook  # noqa: E402


class OfflineBuildTests(unittest.TestCase):
    def test_example_renders_katex_and_one_widget(self):
        out = ROOT / "out" / "vector-projection.html"
        if out.exists():
            out.unlink()
        proc = subprocess.run(
            [sys.executable, str(ROOT / "notebook.py"), str(ROOT / "examples" / "vector-projection.txt"),
             "--response", str(ROOT / "examples" / "vector-projection.response.json")],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue(out.exists(), "output file not written")
        page = out.read_text(encoding="utf-8")
        self.assertIn("katex", page)
        self.assertIn('rel="stylesheet"', page)
        self.assertEqual(page.count('data-widget="vector_projection"'), 1)
        self.assertIn('data-a="[5.0, 1.0]"', page)
        self.assertIn('data-b="[3.0, 4.0]"', page)


class MarkdownTests(unittest.TestCase):
    def test_escapes_html_and_keeps_math(self):
        html_out = notebook.render_markdown("<script>x</script> and $a<b$ **bold** `c*d`")
        self.assertNotIn("<script>", html_out)
        self.assertIn("&lt;script&gt;", html_out)
        self.assertIn("$a&lt;b$", html_out)
        self.assertIn("<strong>bold</strong>", html_out)
        self.assertIn("<code>c*d</code>", html_out)

    def test_bold_spans_inline_math(self):
        html = notebook.render_markdown("the **projection of $b$ onto $a$** here")
        self.assertIn("<strong>projection of $b$ onto $a$</strong>", html)
        self.assertNotIn("**", html)

    def test_bullets_and_display_math(self):
        html_out = notebook.render_markdown("intro\n\n- one\n- two\n\n$$\nx = 1\n$$")
        self.assertIn("<ul><li>one</li><li>two</li></ul>", html_out)
        self.assertIn('<div class="math-block">$$\nx = 1\n$$</div>', html_out)


if __name__ == "__main__":
    unittest.main()
