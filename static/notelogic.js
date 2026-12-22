// Pure logic for the Lemma app (no DOM, no network). Node-testable; app.js uses it.
(function (root) {
  "use strict";

  /* ---------- names ---------- */

  function slugify(s) {
    return String(s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
  }

  // "CISC 221" -> "cisc221", like the class folders Brain already has.
  function classSlug(s) {
    return slugify(s).replace(/^([a-z]{2,5})-(\d{3}[a-z]?)(?=-|$)/, "$1$2").slice(0, 40).replace(/-+$/, "");
  }

  // How a class folder reads on screen: "cisc235" is CISC 235, "linear-algebra" is Linear algebra.
  function className(slug) {
    const m = String(slug).match(/^([a-z]{2,5})(\d{3}[a-z]?)(?:-(.+))?$/);
    if (m) return `${m[1].toUpperCase()} ${m[2].toUpperCase()}${m[3] ? " " + m[3].replace(/-/g, " ") : ""}`;
    const s = String(slug).replace(/-/g, " ");
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function hash(s) {   // FNV-1a: a short, stable id for a practice question
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36);
  }

  /* ---------- markdown for typed notes: the same small subset as render_markdown in notebook.py ---------- */

  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function inline(text) {
    const parts = text.split(/(`[^`\n]+`|\$[^$\n]+\$)/);
    return parts.map((p, i) => (i % 2 && p[0] === "`" ? `<code>${p.slice(1, -1)}</code>` : p)).join("")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  }

  function markdown(src) {
    const out = [], lines = String(src).split(/\r?\n/);
    let para = [], items = [];
    const flush = () => {
      if (para.length) out.push(`<p>${inline(esc(para.join(" ")))}</p>`);
      if (items.length) out.push(`<ul>${items.map((x) => `<li>${inline(esc(x))}</li>`).join("")}</ul>`);
      para = []; items = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i].trim();
      let m;
      if (s.startsWith("```")) {
        const code = [];
        while (++i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i]);
        flush();
        out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      } else if (s.startsWith("$$")) {
        const block = [s];
        if (!(s.length >= 4 && s.endsWith("$$"))) {
          while (++i < lines.length) { block.push(lines[i].trim()); if (lines[i].trim().endsWith("$$")) break; }
        }
        flush();
        out.push(`<div class="math-block">${esc(block.join("\n"))}</div>`);
      } else if (!s) flush();
      else if ((m = s.match(/^(#{1,6})\s+(.*)$/))) {
        flush();
        const n = Math.min(m[1].length + 2, 6);
        out.push(`<h${n}>${inline(esc(m[2]))}</h${n}>`);
      } else if ((m = s.match(/^[-*]\s+(.*)$/))) {
        if (para.length) flush();
        items.push(m[1]);
      } else {
        if (items.length) flush();
        para.push(s);
      }
    }
    flush();
    return out.join("\n");
  }

  // A typed note's .md file: front matter and title for Brain, then the text exactly as typed.
  const toMd = (title, text, date) => `---\ntitle: ${JSON.stringify(title)}\nupdated: ${date}\nsummary: "Typed in Lemma."\n---\n\n# ${title.replace(/\s+/g, " ")}\n\n${text}`;
  const fromMd = (md) => String(md).replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n\n?/, "").replace(/^# .*(\n\n?|$)/, "");

  /* ---------- ink: strokes stay with the text they were written on ---------- */

  // blocks: [{key, l, t, w, h}] in page order, where the text is right now. A stroke remembers the block it was
  // written on ("a"), where that block was, and a reference point shared by strokes written together.
  function anchorStroke(stroke, blocks, prev) {
    if (!stroke.pts.length || !blocks.length) return null;
    const xs = stroke.pts.map((p) => p[0]), ys = stroke.pts.map((p) => p[1]);
    const mid = (v) => Math.round((Math.min(...v) + Math.max(...v)) * 5) / 10;
    const c = [mid(xs), mid(ys)];
    if (prev && Math.hypot(prev.c[0] - c[0], prev.c[1] - c[1]) < 120) {   // same word or drawing: moves as one piece
      const b = blocks[prev.i];
      if (b && b.key === prev.k && b.t === prev.t && b.w === prev.w) return prev;
    }
    let i = 0;
    blocks.forEach((b, j) => { if (b.t <= c[1]) i = j; });
    const b = blocks[i];
    return { i, k: b.key, l: b.l, t: b.t, w: b.w, h: b.h, c };
  }

  // The stroke as it should be drawn for the current layout. Returns the same object when nothing moved.
  function placeStroke(stroke, blocks) {
    const a = stroke.a;
    if (!a) return stroke;
    let b = blocks[a.i];
    if (!b || b.key !== a.k) b = blocks.find((x) => x.key === a.k) || b;
    if (!b || (b.l === a.l && b.t === a.t && b.w === a.w && b.h === a.h)) return stroke;
    const k = Math.max(0.35, Math.min(1, b.w / a.w));
    const dx = a.c[0] - a.l, dy = a.c[1] - a.t;
    const x = b.l + dx * (b.w / a.w);
    // Inside the block: the same fraction of the way down. Below it (or above): the same distance from its edge.
    const y = dy < 0 ? b.t + dy * k : dy > a.h ? b.t + b.h + (dy - a.h) * k : b.t + (a.h ? dy / a.h : 0) * b.h;
    return Object.assign({}, stroke, {
      w: Math.max(0.6, stroke.w * k),
      pts: stroke.pts.map((p) => [x + (p[0] - a.c[0]) * k, y + (p[1] - a.c[1]) * k]),
    });
  }

  const okNum = (v) => typeof v === "number" && Number.isFinite(v);
  function cleanAnchor(a) {
    if (!a || typeof a !== "object" || !Number.isInteger(a.i) || typeof a.k !== "string") return null;
    if (![a.l, a.t, a.w, a.h].every(okNum) || a.w <= 0 || !Array.isArray(a.c) || a.c.length !== 2 || !a.c.every(okNum)) return null;
    return { i: a.i, k: a.k, l: a.l, t: a.t, w: a.w, h: a.h, c: a.c };
  }

  /* ---------- where a section came from ---------- */

  // The transcript of a note made from several files has "=== Material N: name ===" headers.
  function material(transcript, n) {
    const text = String(transcript || "");
    const heads = [...text.matchAll(/^=== Material (\d+): (.*) ===$/gm)];
    if (!heads.length) return n === 1 ? { name: "", text } : null;
    // Take headers in counting order, so a line inside a document that looks like one is ignored.
    let next = 1;
    const real = heads.filter((h) => Number(h[1]) === next && ++next);
    const at = real[n - 1];
    if (!at) return null;
    const end = real[n] ? real[n].index : text.length;
    return { name: at[2], text: text.slice(at.index + at[0].length, end).trim() };
  }

  // The part of the material a source points at: one page or slide, or the minute or so around a time.
  function sourceText(transcript, ref) {
    const m = material(transcript, ref.doc || 1);
    if (!m) return "";
    if (ref.page) {
      const re = /^(?:Page|Slide) (\d+):$/gm;
      const heads = [...m.text.matchAll(re)];
      const k = heads.findIndex((h) => Number(h[1]) === ref.page);
      return k < 0 ? "" : m.text.slice(heads[k].index + heads[k][0].length, heads[k + 1] ? heads[k + 1].index : undefined).trim();
    }
    if (ref.time) {
      const lines = m.text.split("\n"), k = lines.findIndex((l) => l.startsWith(`[${ref.time}]`));
      return k < 0 ? "" : lines.slice(k, k + 3).join("\n");
    }
    return "";
  }

  /* ---------- search ---------- */

  const flat = (html) => String(html || "").replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  function searchText(note) {
    const out = [{ where: "", text: String(note.title || "") }];
    for (const s of Array.isArray(note.sections) ? note.sections : []) {
      if (s) out.push({ where: String(s.heading || ""), text: `${s.heading || ""} ${flat(s.html)}` });
    }
    if (typeof note.text === "string") out.push({ where: "", text: note.text });
    for (const q of Array.isArray(note.practice) ? note.practice : []) if (q) out.push({ where: "Practice", text: flat(q.question) });
    if (typeof note.transcript === "string") out.push({ where: "Source text", text: note.transcript });
    return out;
  }

  // Every word has to be in the same part of the note. Returns {score, where, snippet} or null.
  function searchNote(note, query) {
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    let best = null;
    searchText(note).forEach((part, i) => {
      const text = part.text.replace(/\s+/g, " "), low = text.toLowerCase();
      if (!words.every((w) => low.includes(w))) return;
      const score = i === 0 ? 4 : part.where === "Source text" ? 1 : words.every((w) => part.where.toLowerCase().includes(w)) ? 3 : 2;
      if (best && best.score >= score) return;
      const at = low.indexOf(words[0]), from = Math.max(0, at - 50);
      best = { score, where: part.where, snippet: i === 0 ? "" : (from ? "…" : "") + text.slice(from, at + 110).trim() + (text.length > at + 110 ? "…" : "") };
    });
    return best;
  }

  /* ---------- practice ---------- */

  const questionId = (slug, q) => `${slug}/${hash(String(q.md || q.question))}`;

  function mark(log, id, right, at) {
    const old = log[id] || { got: 0, missed: 0 };
    return Object.assign({}, log, { [id]: { got: old.got + (right ? 1 : 0), missed: old.missed + (right ? 0 : 1), last: right ? "got" : "missed", at } });
  }

  function cleanLog(raw) {
    const out = {};
    for (const [id, v] of Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {})) {
      if (v && (v.last === "got" || v.last === "missed") && typeof v.at === "string") {
        out[id] = { got: Number.isInteger(v.got) ? v.got : 0, missed: Number.isInteger(v.missed) ? v.missed : 0, last: v.last, at: v.at };
      }
    }
    return out;
  }

  // Two devices' logs: the newer answer to each question wins.
  function mergeLogs(a, b) {
    const out = Object.assign({}, a);
    for (const id in b) if (!out[id] || out[id].at < b[id].at) out[id] = b[id];
    return out;
  }

  // Missed first, then never tried, then the ones answered longest ago.
  function practiceOrder(cards, log) {
    const rank = (c) => { const v = log[c.id]; return !v ? 1 : v.last === "missed" ? 0 : 2; };
    return cards.map((c, i) => [c, i]).sort(([x, i], [y, j]) => rank(x) - rank(y)
      || (log[x.id] && log[y.id] ? (log[x.id].at < log[y.id].at ? -1 : log[x.id].at > log[y.id].at ? 1 : 0) : 0) || i - j).map(([c]) => c);
  }

  function practiceCounts(cards, log) {
    const n = { total: cards.length, missed: 0, fresh: 0, got: 0 };
    for (const c of cards) { const v = log[c.id]; n[!v ? "fresh" : v.last === "missed" ? "missed" : "got"]++; }
    return n;
  }

  const api = { slugify, classSlug, className, hash, markdown, toMd, fromMd, anchorStroke, placeStroke, cleanAnchor, material, sourceText, searchNote,
    questionId, mark, cleanLog, mergeLogs, practiceOrder, practiceCounts };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.NoteLogic = api;
})(typeof window !== "undefined" ? window : globalThis);
