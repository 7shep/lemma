# Lemma

Give it a topic or a lecture transcript, get back one static HTML page of notes written the way a strong student would take them: formulas in KaTeX, intuition, a worked example, common mistakes. Where a diagram helps, the page includes an interactive widget (first one: a vector projection you can drag).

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
- `spec.py`: `validate()` for the notes document (allowlisted widgets, clamped coordinates, malformed sections dropped)
- `static/vectors.js`: `project()` (pure math) and the browser widget
- `static/style.css`: page styling
- `examples/`: a lecture excerpt and a hand-written reply for it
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

## Tests

```
py -m unittest discover -s tests
node tests/test_vectors.cjs
```

## Status

First slice. Only `vector_projection` is supported as a widget. Input is a `.txt` file; no audio, no live transcription. The LLM path uses the Claude Code CLI; an API-key path would go in `ask_llm()`.
