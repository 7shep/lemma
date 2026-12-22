"""Fill pending Lemma notes in a notes repo with Claude. Run by the notes repo's GitHub Action.

  py lemma_action.py <notes_root> --pending               # print the pending count (sets GITHUB_OUTPUT)
  py lemma_action.py <notes_root>                         # generate notes for every pending note
  py lemma_action.py <notes_root> --response <file.json>  # same, using a saved reply (offline)
"""
import argparse
import datetime
import html
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

import extract
import notebook
from spec import practice as clean_practice
from spec import validate

CLASS_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
SLUG_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,79}")  # also rejects "<slug>.ink", so .ink.json files are skipped
MAX_TRANSCRIPT = 120000
MAX_MATERIALS = 300000   # characters, when a note is made from several files or lectures
MAX_SOURCES, MAX_PARTS, MAX_LECTURES, MAX_QUESTIONS = 6, 20, 40, 60
PRACTICE_HEAD = "\n## Practice\n\n**Question 1.** "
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


def _name(source, fallback):
    name = source.get("name")
    return _one_line(name)[:120] if isinstance(name, str) and name.strip() else fallback


def source_files(path, doc):
    """The uploads behind a note: [{"name", "ext", "files": [paths, in order]}].

    File names come from the note's slug, a counter and a checked extension, never from the JSON:
      "source": {name, ext}              -> <slug>.src.<ext>
      "sources": [{name, ext, parts}]    -> <slug>.src1.<ext>, or <slug>.src1.<ext>.p1, .p2, ... for big files
    """
    if doc.get("sources") is not None:
        raw = doc["sources"]
        if not isinstance(raw, list) or len(raw) > MAX_SOURCES:
            raise ValueError("the list of uploads is malformed")
        stems = ["src%d" % i for i in range(1, len(raw) + 1)]
    elif doc.get("source") is not None:
        raw, stems = [doc["source"]], ["src"]
    else:
        return []
    out = []
    for source, stem in zip(raw, stems):
        ext = source.get("ext") if isinstance(source, dict) else None
        if ext not in extract.SOURCE_EXTS:
            raise ValueError("unsupported upload type")
        parts = source.get("parts", 1)
        if not isinstance(parts, int) or isinstance(parts, bool) or not 1 <= parts <= MAX_PARTS:
            raise ValueError("the list of uploads is malformed")
        base = "%s.%s.%s" % (path.stem, stem, ext)
        files = [path.with_name(base if parts == 1 else "%s.p%d" % (base, k)) for k in range(1, parts + 1)]
        if any(f.is_symlink() or not f.is_file() for f in files):
            raise ValueError("the uploaded file is missing from the repo")
        out.append({"name": _name(source, base), "ext": ext, "files": files})
    return out


def join_parts(files, folder):
    if len(files) == 1:
        return files[0]
    whole = Path(folder) / files[0].name.rsplit(".p", 1)[0]
    with open(whole, "wb") as out:
        for f in files:
            with open(f, "rb") as part:
                shutil.copyfileobj(part, out)
    return whole


def join_materials(materials):
    """[(name, text)] -> one text. A single material stands alone; several get numbered headers the notes can cite."""
    if len(materials) == 1:
        return materials[0][1]
    return "\n\n".join("=== Material %d: %s ===\n%s" % (i, name, text) for i, (name, text) in enumerate(materials, 1))


def read_materials(path, doc, audio_fn, pages_fn):
    """Everything a lecture note is made from: (text, page images, extra prompt text, uploads)."""
    uploads = source_files(path, doc)
    typed = doc.get("transcript")
    typed = typed.strip() if isinstance(typed, str) else ""
    if not uploads:
        if not typed:
            raise ValueError("transcript is empty")
        return doc["transcript"], [], "", []
    materials, images, where = [], [], []
    size = 0
    with tempfile.TemporaryDirectory() as tmp:
        for n, up in enumerate(uploads, 1):
            whole = join_parts(up["files"], tmp)
            pages = (pages_fn or extract.page_images)(whole, up["ext"]) if up["ext"] in extract.DOC_EXTS else []
            text = extract.extract_text(whole, up["ext"], audio_fn, allow_empty=bool(pages))
            materials.append((up["name"], text or "(No selectable text: these notes were written from the page images.)"))
            kept = 0
            for page in pages:   # one request holds every material's pages
                if len(images) >= extract.MAX_PAGES or size + len(page) > extract.MAX_IMAGE_BYTES:
                    break
                images.append(page)
                size += len(page)
                kept += 1
            if kept:
                where.append("- Images %d to %d are pages 1 to %d of material %d.\n" % (len(images) - kept + 1, len(images), kept, n))
    if typed:
        materials.append(("Typed notes", typed))
    extra = notebook.CITE_NOTE
    if len(materials) > 1:
        extra = notebook.MERGE_NOTE + ("".join(where) + "\n" if where else "") + extra
    return join_materials(materials), images, extra, uploads


def _sibling_text(path, slug):
    """The Markdown copy of another finished note in the same class, without its front matter and practice answers."""
    if not isinstance(slug, str) or not SLUG_RE.fullmatch(slug):
        raise ValueError("the list of lectures is malformed")
    f = path.with_name(slug + ".md")
    if f.is_symlink() or not f.is_file():
        raise ValueError("the notes for %s are missing" % slug)
    text = re.sub(r"\A---\n.*?\n---\n", "", f.read_text(encoding="utf-8"), flags=re.S)
    text = text.split(PRACTICE_HEAD)[0].replace(WIDGET_NOTE, "").strip()
    title = re.match(r"# (.+)\n", text)
    return (title.group(1).strip() if title else slug), text


def read_lectures(path, doc):
    slugs = doc.get("from")
    if not isinstance(slugs, list) or not 1 <= len(slugs) <= MAX_LECTURES:
        raise ValueError("the list of lectures is malformed")
    lectures = [_sibling_text(path, s) for s in slugs]
    text = "\n\n".join("=== Material %d: %s ===\n%s" % (i, name, body) for i, (name, body) in enumerate(lectures, 1))
    return text, [], notebook.REVIEW_NOTE, []




def rendered_practice(questions):
    out = []
    for q in questions:
        item = {"question": notebook.render_markdown(q["question"]), "answer": notebook.render_markdown(q["answer"]), "md": q["question"]}
        if q.get("hint"):
            item["hint"] = notebook.render_markdown(q["hint"])
        if q.get("section"):
            item["section"] = _one_line(q["section"])
        out.append(item)
    return out


def _plain(markup):
    text = re.sub(r"</(p|li|div|pre|h\d)>", "\n", markup if isinstance(markup, str) else "")
    return html.unescape(re.sub(r"<[^>]+>", "", text)).strip()


def add_practice(path, doc, ask):
    """More questions for a finished note. The note itself is never at risk: any problem leaves it as it was."""
    done = {k: v for k, v in doc.items() if k not in ("todo", "missed", "asked", "practiceError")}
    done["status"] = "done"
    old = [q for q in doc.get("practice") or [] if isinstance(q, dict)]
    try:
        notes = "\n\n".join("## %s\n%s" % (_one_line(str(s.get("heading", ""))), _plain(s.get("html")))
                            for s in doc.get("sections") or [] if isinstance(s, dict))
        if doc.get("kind") == "blank":   # a typed note keeps its text in the .md
            notes = _sibling_text(path, path.stem)[1]
        if not notes.strip():
            raise ValueError("this note has nothing to ask about yet")
        already = [q["md"] if isinstance(q.get("md"), str) else _plain(q.get("question")) for q in old]
        missed = [m[:2000] for m in doc.get("missed") or [] if isinstance(m, str)][:10]
        reply = notebook.extract_json(ask(notebook.build_more_prompt(notes[:MAX_MATERIALS], already, missed)))
        new = [q for q in clean_practice(reply.get("practice")) if q["question"] not in already]
        if not new:
            raise ValueError("Claude returned no usable questions")
        done["practice"] = (old + rendered_practice(new))[-MAX_QUESTIONS:]
        outcome = "done (%d new questions)" % len(new)
    except Exception as e:
        done["practiceError"] = str(e)[:300]
        outcome = "failed: %s" % done["practiceError"]
    write_atomic(path, json.dumps(done, ensure_ascii=False, indent=2) + "\n")
    return outcome


def process_note(path, doc, ask, now=None, audio_fn=None, pages_fn=None):
    """Fill one pending note (doc is its parsed JSON). Returns an outcome string; writes the note's .json and, on success, .md.

    A note is made from uploaded files, typed text, or both; a review ("kind": "review") from other notes in its class.
    Once the note is done, recordings and Office files are deleted; PDFs stay so the note can open them at a page.
    If the note fails, every upload stays so Retry can use it.
    """
    if doc.get("todo") == "practice":
        return add_practice(path, doc, ask)
    now = now or datetime.datetime.now(datetime.timezone.utc)
    review = doc.get("kind") == "review"
    try:
        transcript, images, extra, uploads = read_lectures(path, doc) if review else read_materials(path, doc, audio_fn, pages_fn)
        limit = MAX_MATERIALS if review or len(uploads) > 1 else MAX_TRANSCRIPT
        if len(transcript) > limit:
            raise ValueError("transcript is longer than %d characters" % limit)
        prompt = notebook.build_prompt(transcript, images, extra)
        model = validate(notebook.extract_json(ask(prompt, images) if images else ask(prompt)))
        if not model["sections"]:
            raise ValueError("Claude returned no usable sections")
    except Exception as e:
        failed = dict(doc, status="failed", error=str(e)[:300])
        write_atomic(path, json.dumps(failed, ensure_ascii=False, indent=2) + "\n")
        return "failed: %s" % failed["error"]

    stub = doc.get("title")
    title = _one_line(stub) if isinstance(stub, str) and stub.strip() else _one_line(model["title"])
    questions = model.get("practice", [])

    summary = "Lemma exam review, written from several lectures." if review else "Lemma notes, written from a lecture transcript."
    md = ["---\ntitle: %s\nupdated: %s\nsummary: %s\n---\n\n# %s\n\n"
          % (json.dumps(title), now.strftime("%Y-%m-%d"), summary, title)]
    sections = []
    for s in model["sections"]:
        heading = _one_line(s["heading"])
        md.append("## %s\n\n%s\n\n" % (heading, s["markdown"].strip()))
        if s["widget"]:
            md.append(WIDGET_NOTE + "\n\n")
        section = {"heading": heading, "html": notebook.render_markdown(s["markdown"]), "widget": s["widget"]}
        if s.get("sources"):
            section["sources"] = s["sources"]
        sections.append(section)
    if questions:
        md.append("## Practice\n\n" + "\n\n".join(
            "**Question %d.** %s\n\n**Answer.** %s" % (i, q["question"], q["answer"]) for i, q in enumerate(questions, 1)) + "\n")

    done = {
        "status": "done", "title": title, "created": doc.get("created"),
        "generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "sections": sections,
    }
    if questions:
        done["practice"] = rendered_practice(questions)
    if review:
        done.update(kind="review")
        done["from"] = doc["from"]
    else:
        done["transcript"] = transcript
    listed = []
    for up in uploads:
        entry = {"name": up["name"], "ext": up["ext"]}
        if up["ext"] == "pdf":
            entry["files"] = [f.name for f in up["files"]]
        listed.append(entry)
    if doc.get("sources") is not None:
        done["sources"] = listed
    elif listed:
        done["source"] = listed[0]
    write_atomic(path.with_suffix(".md"), "".join(md))
    write_atomic(path, json.dumps(done, ensure_ascii=False, indent=2) + "\n")
    for up in uploads:
        if up["ext"] == "pdf":
            continue
        for f in up["files"]:
            try:
                f.unlink()   # the note now holds the extracted text
            except OSError:
                pass
    return "done (%d sections)" % len(sections)


def pending_exts(doc):
    """The upload types this pending note needs tools for."""
    if doc.get("todo"):
        return set()
    sources = doc.get("sources") if isinstance(doc.get("sources"), list) else [doc.get("source")]
    return {s.get("ext") for s in sources if isinstance(s, dict) and isinstance(s.get("ext"), str)}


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
                exts = set().union(*(pending_exts(d) for _, d in pending))
                f.write("has_audio=%s\n" % ("true" if exts & set(extract.AUDIO_EXTS) else "false"))
                f.write("has_office=%s\n" % ("true" if exts & {"docx", "pptx"} else "false"))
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
