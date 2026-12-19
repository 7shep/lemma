"""Fill pending Lemma notes in a notes repo with Claude. Run by the notes repo's GitHub Action.

  py lemma_action.py <notes_root> --pending               # print the pending count (sets GITHUB_OUTPUT)
  py lemma_action.py <notes_root>                         # generate notes for every pending note
  py lemma_action.py <notes_root> --response <file.json>  # same, using a saved reply (offline)
"""
import argparse
import datetime
import json
import os
import re
import sys
import tempfile
from pathlib import Path

import extract
import notebook
from spec import validate

CLASS_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
SLUG_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,79}")  # also rejects "<slug>.ink", so .ink.json files are skipped
MAX_TRANSCRIPT = 120000
WIDGET_NOTE = "*Interactive diagram: open this note in Lemma.*"


def find_notes(root):
    """Note files under classes/<class>/lemma/ whose names match the contract. Symlinks are skipped."""
    notes = []
    if (root / "classes").is_symlink():
        return notes
    for cls in sorted((root / "classes").glob("*")):
        if cls.is_symlink() or not cls.is_dir() or not CLASS_RE.fullmatch(cls.name):
            continue
        lemma = cls / "lemma"
        if lemma.is_symlink() or not lemma.is_dir():
            continue
        for f in sorted(lemma.glob("*.json")):
            if f.is_symlink() or not f.is_file() or not SLUG_RE.fullmatch(f.name[:-len(".json")]):
                continue
            notes.append(f)
    return notes


def load_pending(path):
    """The note's JSON object if its status is pending, else None."""
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) and doc.get("status") == "pending" else None


def write_atomic(path, text):
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".lemma-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def _one_line(s):
    return " ".join(s.split())


def source_file(path, source):
    """The uploaded file for a note. Its name is derived from the note's slug and a checked extension, never taken from the JSON."""
    ext = source.get("ext") if isinstance(source, dict) else None
    if ext not in extract.SOURCE_EXTS:
        raise ValueError("unsupported upload type")
    src = path.with_name("%s.src.%s" % (path.stem, ext))
    if src.is_symlink() or not src.is_file():
        raise ValueError("the uploaded file is missing from the repo")
    return src, ext


def process_note(path, doc, ask, now=None, audio_fn=None, pages_fn=None):
    """Fill one pending note (doc is its parsed JSON). Returns an outcome string; writes the note's .json and, on success, .md.

    A note with a "source" was made from an uploaded file (<slug>.src.<ext>): its text is extracted first.
    The file is deleted once the note is done, and kept if the note fails so Retry can use it.
    """
    now = now or datetime.datetime.now(datetime.timezone.utc)
    transcript = doc.get("transcript")
    src = None
    images = []
    try:
        if doc.get("source") is not None:
            src, ext = source_file(path, doc["source"])
            if ext in extract.DOC_EXTS:
                images = (pages_fn or extract.page_images)(src, ext)
            transcript = extract.extract_text(src, ext, audio_fn, allow_empty=bool(images))
            if not transcript:
                transcript = "(No selectable text: these notes were written from the page images.)"
        if not isinstance(transcript, str) or not transcript.strip():
            raise ValueError("transcript is empty")
        if len(transcript) > MAX_TRANSCRIPT:
            raise ValueError("transcript is longer than %d characters" % MAX_TRANSCRIPT)
        prompt = notebook.build_prompt(transcript, images)
        model = validate(notebook.extract_json(ask(prompt, images) if images else ask(prompt)))
        if not model["sections"]:
            raise ValueError("Claude returned no usable sections")
    except Exception as e:
        failed = dict(doc, status="failed", error=str(e)[:300])
        write_atomic(path, json.dumps(failed, ensure_ascii=False, indent=2) + "\n")
        return "failed: %s" % failed["error"]

    stub = doc.get("title")
    title = _one_line(stub) if isinstance(stub, str) and stub.strip() else _one_line(model["title"])
    sections = [dict(heading=_one_line(s["heading"]), markdown=s["markdown"], widget=s["widget"])
                for s in model["sections"]]

    md = ["---\ntitle: %s\nupdated: %s\nsummary: Lemma notes, written from a lecture transcript.\n---\n\n# %s\n\n"
          % (json.dumps(title), now.strftime("%Y-%m-%d"), title)]
    for s in sections:
        md.append("## %s\n\n%s\n\n" % (s["heading"], s["markdown"].strip()))
        if s["widget"]:
            md.append(WIDGET_NOTE + "\n\n")

    done = {
        "status": "done", "title": title, "created": doc.get("created"),
        "generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "transcript": transcript,
        "sections": [{"heading": s["heading"], "html": notebook.render_markdown(s["markdown"]),
                      "widget": s["widget"]} for s in sections],
    }
    if src is not None:
        name = doc["source"].get("name")
        done["source"] = {"name": _one_line(name)[:120] if isinstance(name, str) else src.name, "ext": ext}
    write_atomic(path.with_suffix(".md"), "".join(md))
    write_atomic(path, json.dumps(done, ensure_ascii=False, indent=2) + "\n")
    if src is not None:
        try:
            src.unlink()   # the note now holds the extracted text; don't keep a big upload in git
        except OSError:
            pass
    return "done (%d sections)" % len(sections)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fill pending Lemma notes in a notes repo")
    ap.add_argument("root", help="notes repo root")
    ap.add_argument("--pending", action="store_true", help="only count pending notes")
    ap.add_argument("--response", help="offline: use this saved reply instead of calling claude")
    try:
        args = ap.parse_args(argv)
    except SystemExit as e:
        return 0 if e.code == 0 else 1

    root = Path(args.root)
    if not root.is_dir():
        print("error: notes root not found: %s" % root, file=sys.stderr)
        return 1
    pending = [(p, doc) for p in find_notes(root) for doc in [load_pending(p)] if doc is not None]

    if args.pending:
        print(len(pending))
        github_output = os.environ.get("GITHUB_OUTPUT")
        if github_output:
            with open(github_output, "a", encoding="utf-8") as f:
                f.write("has_pending=%s\n" % ("true" if pending else "false"))
                f.write("has_audio=%s\n" % ("true" if any(
                    isinstance(d.get("source"), dict) and d["source"].get("ext") in extract.AUDIO_EXTS
                    for _, d in pending) else "false"))
                f.write("has_office=%s\n" % ("true" if any(
                    isinstance(d.get("source"), dict) and d["source"].get("ext") in ("docx", "pptx")
                    for _, d in pending) else "false"))
        return 0

    if args.response:
        try:
            reply = Path(args.response).read_text(encoding="utf-8")
        except OSError as e:
            print("error: %s" % e, file=sys.stderr)
            return 1
        ask = lambda prompt, images=None: reply  # noqa: E731
        pages_fn = lambda path, ext: []  # offline: no page images
    else:
        ask = notebook.ask_llm
        pages_fn = None

    for path, doc in pending:
        try:
            outcome = process_note(path, doc, ask, pages_fn=pages_fn)
        except Exception as e:  # keep going: one unwritable note must not stop the others
            outcome = "error: %s" % str(e)[:300]
        print("%s: %s" % (path.relative_to(root).as_posix(), outcome))
    return 0


if __name__ == "__main__":
    sys.exit(main())
