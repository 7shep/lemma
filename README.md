# Lemma

Give it a topic or a lecture transcript, get back one static HTML page of notes written the way a strong student would take them: formulas in KaTeX, intuition, a worked example, common mistakes. Where a diagram helps, the page includes an interactive widget: a draggable vector projection, function plots, probability distributions, binary search trees, BFS/DFS on graphs, and step-by-step stacks, queues and heaps.

The LLM only chooses the widget and its numbers. The math is computed in code (`static/vectors.js`).

## Requirements

- Python 3.9+ (standard library only)
- Claude Code CLI, installed and logged in with your Claude subscription (`claude -p` must work in your terminal)
- A browser for the output page (KaTeX is loaded from a CDN, so the page needs internet)

## Usage

Online (calls `claude -p` once, `--model sonnet`):

```
py notebook.py examples/vector-projection.txt
```

Offline (reads a saved JSON reply instead of calling the LLM):

```
py notebook.py examples/vector-projection.txt --response examples/vector-projection.response.json
```

Both write `out/<input-stem>.html` and print its absolute path. Open that file in a browser.

## Layout

- `notebook.py`: CLI, the prompt, `ask_llm()` (the only LLM call site), markdown to HTML, page rendering
- `extract.py`: text from PDF, docx, pptx and audio uploads
- `spec.py`: `validate()` for the notes document (allowlisted widgets; anything malformed or undrawable is dropped, and numbers are never changed)
- `static/vectors.js`: `project()` (pure math) and the vector projection widget
- `static/widgetlogic.js`: pure math and step logic for the other widgets (plots, distributions, BST, graph search, stack/queue/heap), plus `sanitize()`, which mirrors `spec.py`
- `static/widgets.js` / `static/widgets.css`: draws those widgets; `mountWidget(el)` is the entry point
- `static/notelogic.js`: pure logic for the web app (typed Markdown, ink placement, sources, search, practice order)
- `static/device.js`: IndexedDB storage and the lecture recorder
- `static/app.css`: how the web app looks
- `static/style.css`: styling for the standalone page `notebook.py` writes
- `examples/`: a lecture excerpt and a hand-written reply for it, plus `widget-tour` (one of every widget; `py notebook.py examples/widget-tour.txt --response examples/widget-tour.response.json`)
- `tests/`: unit tests
- `eval/assumption_test.py`: the 10-case check that Claude picks the right widget and numbers from short snippets (`py eval/assumption_test.py`, scored 10/10 on 2026-12-17; uses your subscription)

## Web app and sync

The web app stores notes in your private notes repo. The browser writes a pending note; a GitHub Action in that repo fills it in with Claude.

- `classes/<class>/lemma/<slug>.json`: the note (`status` is `pending`, `done` or `failed`). The browser writes the pending stub.
- `classes/<class>/lemma/<slug>.ink.json`: the ink. Lemma owns it; the action never reads or touches it. Each stroke remembers the text it was written on, so it follows that text to other screen sizes. Once a stylus has been used on a device, fingers scroll and don't draw there.
- `classes/<class>/lemma/<slug>.md`: the note as Markdown for Brain, written on success.

`docs/lemma-workflow.yml` is the template for the notes repo's `.github/workflows/lemma.yml`. It needs the `CLAUDE_CODE_OAUTH_TOKEN` secret (from `claude setup-token`).

`lemma_action.py` does the work and can run locally:

```
py lemma_action.py <notes_root> --pending                # count pending notes
py lemma_action.py <notes_root>                          # fill them in with claude
py lemma_action.py <notes_root> --response <file.json>   # offline, with a saved reply
```

`ask_llm()` runs `claude` with the prompt on stdin, from an empty temporary directory, with built-in tools disabled and MCP servers not loaded (`--strict-mcp-config`).

## Export to PDF

On a finished note, **Save as PDF** (top right) opens the print dialog; choose **Save as PDF** there too. Cmd+P gives the same result. `static/print.css` leaves out the app's buttons and sliders and keeps the text, formulas, diagrams and ink; stepped diagrams still on step 0 are shown at their last step.

## Making a note from slides and recordings

On the home page, **Make notes** takes up to 5 files, a recording made in Lemma, and typed text, and writes one note from all of them. PDF, `.docx` and `.pptx` can be 40 MB; `.m4a`, `.mp3`, `.wav` and `.webm` can be 200 MB.

- **Recording.** Lemma saves real audio (about 19 MB for 80 minutes) to this browser's IndexedDB every 5 seconds and keeps the screen awake. A crash loses a few seconds. Recordings stay in the list on the home page until they are deleted; ones that became notes are removed after 7 days. Phones and iPads stop the microphone if the page is closed or the device is locked, so keep the page open. On a computer you can use the browser's live transcript instead of the audio: faster, less accurate.
- **Files.** The browser writes `<slug>.src1.<ext>`, `.src2`, ... and then a pending `<slug>.json` with `sources: [{name, ext, parts}]`. Audio over 20 MB is split into `.p1`, `.p2`, ... which the Action joins. Files are found from the slug, a counter and a checked extension only, never from a path in the JSON. (Older notes have one `source` and `<slug>.src.<ext>`; those still work.)
- `extract.py` turns files into text with markers the note can cite: `Page 3:`, `Slide 3:`, `[12:30]`. `.docx` and `.pptx` use the standard library, PDF `pdftotext` (poppler-utils), audio faster-whisper (`LEMMA_WHISPER_MODEL`, default `base.en`; needs `av<16`). The workflow template installs these only when needed.
- Documents are also sent to Claude as page images (`pdftoppm`; Word and slides are first converted with LibreOffice), up to 80 pages / 20 MB per note. Claude's tools stay disabled: the images travel inside the prompt.
- When the note is done, audio and Office files are deleted and their text is kept in the note. PDFs stay, so a source link can open the right page. Git history keeps everything that was ever uploaded, so the notes repo grows by the size of each upload. If a note fails, every upload stays so Retry works.
- Not supported: old `.doc`/`.ppt`. Text over 120,000 characters (300,000 from several files) fails with a message.
- Locally: `py notebook.py lecture.pdf` works on the same file types.

## Studying

- **Source links.** Under each section, "From: slides.pdf, page 3" or "Recording at 12:30" shows the matching text, and opens a PDF at that page.
- **Practice.** Every new note comes with practice questions; answers and hints stay hidden until asked for. **Got it / Missed it** is saved per class in `classes/<class>/lemma/progress/practice.json`, and what you missed comes first next time. Practise one note or a whole class. Older notes have **Make practice questions**, and after a round Lemma can write new ones like those you missed (`todo: "practice"` in the note's JSON).
- **Exam review.** On a class page, pick lectures and get one review sheet with mixed questions (`kind: "review"`, `from: [slugs]`). It is written from the notes, not the original files.
- **Search** covers titles, notes, typed text, questions and transcripts, for one class or all of them.
- **Blank notes.** **New blank note** makes a page to type on (headings, lists, `**bold**`, code, `$maths$`) and write on with the pen. The text lives in `<slug>.md`; the `.json` only marks it as `kind: "blank"`. If two devices change it, both versions are kept.
- **New class** makes `classes/<class>/` with a README. "CISC 221" becomes `cisc221`.

## Tests

```
py -m unittest discover -s tests
node tests/test_vectors.cjs
node tests/test_widgetlogic.cjs
node tests/test_notelogic.cjs
```

## Status

Widgets: `vector_projection`, `function_plot` (polynomial, sine, exponential, logarithm), `distribution` (normal, binomial, Poisson, exponential, uniform), `tree` (BST), `graph` (BFS/DFS), `data_structure` (stack, queue, min/max heap), `growth` (compares timing functions and Big O classes). When none of those fit, Claude composes a `custom` widget from preset blocks (formula, live values, plot, table, step-through, diagram) with sliders. Every widget has the same frame: title, content, caption. Custom widgets are data, not code: expressions are limited to arithmetic and are parsed, never evaluated as JavaScript. The prompt in `notebook.py` lists their specs; `spec.py` validates them. Input is typed or dictated text, a recording, or uploaded files (see Making a note). The LLM path uses the Claude Code CLI; an API-key path would go in `ask_llm()`.
