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
- `spec.py`: `validate()` for the notes document (allowlisted widgets, clamped coordinates, malformed sections dropped)
- `static/vectors.js`: `project()` (pure math) and the vector projection widget
- `static/widgetlogic.js`: pure math and step logic for the other widgets (plots, distributions, BST, graph search, stack/queue/heap), plus `sanitize()`, which mirrors `spec.py`
- `static/widgets.js` / `static/widgets.css`: draws those widgets; `mountWidget(el)` is the entry point
- `static/style.css`: page styling
- `examples/`: a lecture excerpt and a hand-written reply for it, plus `widget-tour` (one of every widget; `py notebook.py examples/widget-tour.txt --response examples/widget-tour.response.json`)
- `tests/`: unit tests
- `eval/assumption_test.py`: the 10-case check that Claude picks the right widget and numbers from short snippets (`py eval/assumption_test.py`, scored 10/10 on 2026-12-17; uses your subscription)

## Web app and sync

The web app stores notes in your private notes repo. The browser writes a pending note; a GitHub Action in that repo fills it in with Claude.

- `classes/<class>/lemma/<slug>.json`: the note (`status` is `pending`, `done` or `failed`). The browser writes the pending stub.
- `classes/<class>/lemma/<slug>.ink.json`: the ink. Lemma owns it; the action never reads or touches it.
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

On a finished note, **Export** (top right) opens the print dialog; choose **Save as PDF**. Cmd+P gives the same result. `static/print.css` leaves out the app's buttons and sliders and keeps the text, formulas, diagrams and ink; stepped diagrams still on step 0 are shown at their last step.

## Uploading files

In the web app, choose a file under "Or upload a file" (PDF, Word `.docx`, slides `.pptx`, or `.mp3`/`.wav` audio, up to 40 MB). Lemma uploads it and starts the notes right away, using the class and title already chosen (the title defaults to the file name).

- The browser writes `classes/<class>/lemma/<slug>.src.<ext>` and then a pending `<slug>.json` with `source: {name, ext}`. The Action finds the file from the slug and the checked extension only, never from a path in the JSON.
- `extract.py` turns the file into text: `.docx` and `.pptx` (slides plus speaker notes) with the standard library, PDF with `pdftotext` (poppler-utils), audio with faster-whisper (`LEMMA_WHISPER_MODEL`, default `base.en`; needs `av<16`). The workflow template installs these only when needed.
- PDF, Word and slides are also sent to Claude as page images (`pdftoppm`; Word and slides are first converted with LibreOffice), so code, formulas, tables and figures that exist only as pictures make it into the note and its widgets. Up to 80 pages / 20 MB. Claude's tools stay disabled: the images travel inside the prompt. Scanned PDFs work this way too.
- When the note is done, the upload is deleted from the repo and its text is kept as the note's `transcript`. If it fails, the upload stays so Retry works.
- Not supported: old `.doc`/`.ppt`. Text over 120,000 characters fails with a message.
- Locally: `py notebook.py lecture.pdf` works on the same file types.

## Tests

```
py -m unittest discover -s tests
node tests/test_vectors.cjs
node tests/test_widgetlogic.cjs
```

## Status

Widgets: `vector_projection`, `function_plot` (polynomial, sine, exponential, logarithm), `distribution` (normal, binomial, Poisson, exponential, uniform), `tree` (BST), `graph` (BFS/DFS), `data_structure` (stack, queue, min/max heap), `growth` (compares timing functions and Big O classes). When none of those fit, Claude composes a `custom` widget from preset blocks (formula, live values, plot, table, step-through, diagram) with sliders. Every widget has the same frame: title, content, caption. Custom widgets are data, not code: expressions are limited to arithmetic and are parsed, never evaluated as JavaScript. The prompt in `notebook.py` lists their specs; `spec.py` validates them. Input is typed or dictated text, or an uploaded PDF, `.docx`, `.pptx`, `.mp3` or `.wav` (see Uploading files). The LLM path uses the Claude Code CLI; an API-key path would go in `ask_llm()`.
