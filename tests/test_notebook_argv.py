import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import lemma_action  # noqa: E402
import notebook  # noqa: E402

PROMPT = "SECRET-TRANSCRIPT-123 hello"


class AskLlmArgvTests(unittest.TestCase):
    def call(self):
        ok = mock.Mock(returncode=0, stdout=json.dumps({"result": "{}"}), stderr="")
        with mock.patch.object(notebook.subprocess, "run", return_value=ok) as run:
            self.assertEqual(notebook.ask_llm(PROMPT), "{}")
        return run.call_args

    def test_argv_disables_tools_and_mcp(self):
        args, kwargs = self.call()
        argv = args[0]
        self.assertIn("--strict-mcp-config", argv)
        i = argv.index("--tools")
        self.assertEqual(argv[i + 1], "")
        self.assertEqual(argv[-2:], ["--tools", ""])

    def test_prompt_goes_on_stdin_not_argv(self):
        args, kwargs = self.call()
        self.assertEqual(kwargs["input"], PROMPT)
        self.assertFalse(any(PROMPT in a for a in args[0]))

    def test_cwd_is_not_the_repo(self):
        args, kwargs = self.call()
        self.assertNotEqual(Path(kwargs["cwd"]).resolve(), ROOT.resolve())


class ClassesSymlinkTests(unittest.TestCase):
    def test_symlinked_classes_dir_is_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            target = base / "elsewhere"
            (target / "cisc235" / "lemma").mkdir(parents=True)
            (target / "cisc235" / "lemma" / "n.json").write_text("{}", encoding="utf-8")
            root = base / "notes"
            root.mkdir()
            try:
                (root / "classes").symlink_to(target, target_is_directory=True)
            except (OSError, NotImplementedError) as e:
                self.skipTest("symlinks unsupported here: %s" % e)
            self.assertEqual(lemma_action.find_notes(root), [])


if __name__ == "__main__":
    unittest.main()
