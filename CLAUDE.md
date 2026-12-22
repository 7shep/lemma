# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Lemma turns a lecture (typed, recorded, or uploaded documents and audio, several at once) into study notes with interactive widgets. `README.md` covers usage and the note file layout.

## Commands

There is no build step and no linter.

```bash
python3 -m unittest discover -s tests                 # all Python tests
python3 -m unittest tests.test_spec                   # one file
python3 -m unittest tests.test_spec.CustomWidgetTests # one class (append .test_name for one test)
node tests/test_widgetlogic.cjs                       # JS tests are plain scripts, run whole
node tests/test_vectors.cjs
node tests/test_notelogic.cjs
node --check app.js                                   # syntax check; also for static/*.js

python3 notebook.py lecture.txt                       # real Claude call, writes out/<stem>.html
python3 notebook.py examples/widget-tour.txt --response examples/widget-tour.response.json   # offline
python3 lemma_action.py <notes_root> [--pending | --response reply.json]
python3 eval/assumption_test.py                       # widget-choice eval; uses the Claude subscription
```

To run the web app without GitHub, serve the repo and a fake Contents API over a scratch notes folder:

```bash
python3 -m http.server 8765
python3 tests/fake_github.py <scratch_notes_root> --port 8766
```

Then, in the browser on `:8765`, set `localStorage["lemma.cfg"]` to `{"repo":"x/notes","token":"test-token","api":"http://127.0.0.1:8766"}`.

## Architecture

There is no server. The pieces talk through files in a separate, private notes repo:

1. `app.js` (static site on GitHub Pages) writes `classes/<class>/lemma/<slug>.json` with `status: pending`, plus `<slug>.src1.<ext>`, ... for uploads (audio over 20 MB in `.p1`, `.p2`, ... parts).
2. A GitHub Action in the notes repo checks out this repo's `main` and runs `lemma_action.py`, which calls `claude -p` and writes the note back as `done` or `failed`, plus a `.md` copy for Brain.
3. `app.js` polls, then renders the note. `<slug>.ink.json` (handwriting), `progress/practice.json` and the `.md` of a `kind: "blank"` note belong to the browser only. Frequent saves must not go to a `.json` directly under `lemma/`: each one would start the Action.

So **pushing `main` deploys both the site and the note generator**. `docs/lemma-workflow.yml` is only a template: a change to it takes effect after it is copied to `.github/workflows/lemma.yml` in the notes repo.

Inside the generator: `extract.py` gets text, and page images for documents; `notebook.py` holds the prompt and `ask_llm()`, the only LLM call site; `spec.py` validates the reply. `notebook.py` also renders a standalone HTML page for local use, separately from `app.js`.

### Widgets

The model returns only data, and code does the maths. It picks a fixed type, or composes `custom` from preset blocks with sliders. A widget type or block passes through all of these, which must agree:

- `notebook.py`: `PROMPT` describes its JSON.
- `spec.py`: validates it; a bad widget or block is dropped, not fatal. **Never adjust a number to make it fit**: a clamped widget teaches the wrong value.
- `static/widgetlogic.js`: pure logic and `sanitize()`, which re-checks in the browser.
- `static/widgets.js` and `widgets.css`: drawing, inside the shared title/content/caption frame.
- `static/print.css`: how it looks in Export (PDF).

`vector_projection` is older and lives in `static/vectors.js`. Custom-widget formulas use a small arithmetic language implemented twice (`_expr` in `spec.py`, `compile` in `widgetlogic.js`); change both together and never `eval` it.

Markdown is also handled twice: `render_markdown` in `notebook.py` produces the HTML, and `app.js` filters it through `SAFE_TAGS`, so a new tag has to be added there.

### Look

`static/app.css` styles the web app as an engineering pad. Green gridded paper is only for notes; a class's colour comes from `tone()` in `app.js` and is set as `--tone`; red is for recording and missed questions; yellow marks where you are.

### Browser data

Lectures and ink can't be redone, so the app prefers keeping two versions over losing one: recordings go to IndexedDB as they happen (`static/device.js`), ink and typed text to localStorage on every change, and a GitHub file that can't be read is never saved over. The Contents API returns no content for files over 1 MB; `readFile` handles that.

## Constraints

- Python 3.9+, standard library only. `pdftotext`, `pdftoppm`, LibreOffice and faster-whisper are optional tools the Action installs when a pending note needs them (`lemma_action.py --pending` sets the flags).
- Vanilla JS, no bundler. The CSP in `index.html` allows scripts only from this origin and jsDelivr, so no inline scripts.
- Uploads and anything read from the notes repo are untrusted. `claude` runs from an empty directory with `--tools ""` and `--strict-mcp-config`; images are sent inside the prompt so that stays true. Document tools run with credentials stripped from their environment.
- Runs on the owner's Claude subscription through the CLI, not an API key.
