// Node tests for static/notelogic.js.
const assert = require("node:assert/strict");
const N = require("../static/notelogic.js");

// class names follow the folders Brain already has
assert.equal(N.classSlug("CISC 221"), "cisc221");
assert.equal(N.classSlug("stat-263"), "stat263");
assert.equal(N.classSlug("Linear Algebra II"), "linear-algebra-ii");
assert.equal(N.classSlug("!!"), "");

assert.equal(N.className("cisc235"), "CISC 235");
assert.equal(N.className("linear-algebra-ii"), "Linear algebra ii");
assert.equal(N.className("lemma-test"), "Lemma test");

// typed notes: everything is escaped, maths and code are left alone
const md = N.markdown("# Heaps\nA **min-heap** with $a<b$ and `x*y`\n- one\n- two\n\n$$\nx = 1\n$$\n```\nif a < b:\n    go()\n```\n<img src=x onerror=alert(1)>");
for (const want of ["<h3>Heaps</h3>", "<strong>min-heap</strong>", "$a&lt;b$", "<code>x*y</code>", "<ul><li>one</li><li>two</li></ul>",
  '<div class="math-block">$$\nx = 1\n$$</div>', "<pre><code>if a &lt; b:\n    go()</code></pre>", "&lt;img src=x"]) assert.ok(md.includes(want), want + "\n" + md);

for (const text of ["", "a\n", "\n# Mine\n---\nx\n---\n", "# First line is a heading"]) assert.equal(N.fromMd(N.toMd('A "b"', text, "2027-01-11")), text);

// ink: nothing moves on the screen it was written on; elsewhere it follows its paragraph
const desk = [{ key: "Title", l: 56, t: 40, w: 752, h: 44 }, { key: "Para", l: 56, t: 1000, w: 752, h: 48 }, { key: "Next", l: 56, t: 1060, w: 752, h: 24 }];
const phone = [{ key: "Title", l: 18, t: 24, w: 330, h: 44 }, { key: "Para", l: 18, t: 2500, w: 330, h: 120 }, { key: "Next", l: 18, t: 2632, w: 330, h: 48 }];
const s1 = { id: "a", w: 2, pts: [[100, 1010], [120, 1020]] };
s1.a = N.anchorStroke(s1, desk);
assert.equal(s1.a.k, "Para");
assert.equal(N.placeStroke(s1, desk), s1);
const far = N.placeStroke(s1, phone);
assert.ok(far.pts.every(([x, y]) => x > 18 && x < 348 && y > 2500 && y < 2620), JSON.stringify(far.pts));
// strokes of one word share an anchor, so the word keeps its shape
const s2 = { id: "b", w: 2, pts: [[124, 1008], [124, 1026]] };
s2.a = N.anchorStroke(s2, desk, s1.a);
assert.equal(s2.a, s1.a);
const far2 = N.placeStroke(s2, phone), k = 330 / 752;
assert.ok(Math.abs((far2.pts[0][0] - far.pts[0][0]) - 24 * k) < 1e-9 && Math.abs((far2.pts[0][1] - far.pts[0][1]) - -2 * k) < 1e-9);
// typing a paragraph above shifts the index: the text itself is found again
assert.ok(N.placeStroke(s1, [desk[0], { key: "Inserted", l: 56, t: 90, w: 752, h: 500 }, { ...desk[1], t: 1500 }]).pts[0][1] > 1500);
// written far below the last line, it stays that far below
const low = { id: "c", w: 2, pts: [[100, 1500]] };
low.a = N.anchorStroke(low, desk);
assert.equal(N.placeStroke(low, [desk[0], desk[1], { ...desk[2], t: 2060 }]).pts[0][1], 2500);
assert.equal(N.cleanAnchor({ i: 0, k: "x", l: 0, t: 0, w: 0, h: 1, c: [0, 0] }), null);
assert.equal(N.cleanAnchor({ i: 0, k: "x", l: 0, t: NaN, w: 1, h: 1, c: [0, 0] }), null);
assert.deepEqual(N.cleanAnchor(JSON.parse(JSON.stringify(s1.a))), s1.a);

// sources
const t = "=== Material 1: slides.pdf ===\nPage 1:\nIntro\n\nPage 2:\nBayes\n=== Material 9: fake ===\nstill page 2\n\n=== Material 2: Recording ===\n[0:00] hi\n[0:30] the exam\n[1:00] more\n[1:30] later";
assert.equal(N.sourceText(t, { doc: 1, page: 2 }), "Bayes\n=== Material 9: fake ===\nstill page 2");
assert.equal(N.sourceText(t, { doc: 2, time: "0:30" }), "[0:30] the exam\n[1:00] more\n[1:30] later");
assert.equal(N.sourceText(t, { doc: 5, page: 1 }), "");
assert.equal(N.sourceText("Slide 1:\nA\n\nSlide 2:\nB", { doc: 1, page: 2 }), "B");

// search: all the words, best place first
const note = { title: "Bayes", sections: [{ heading: "Base rates", html: "<p>a rare <strong>disease</strong> and P &lt; 1</p>" }], transcript: "the professor said hint" };
assert.equal(N.searchNote(note, "bayes").score, 4);
assert.equal(N.searchNote(note, "rare DISEASE").where, "Base rates");
assert.ok(N.searchNote(note, "disease").snippet.includes("rare disease"));
assert.equal(N.searchNote(note, "hint").where, "Source text");
assert.equal(N.searchNote(note, "rare hint"), null);
assert.equal(N.searchNote(note, "  "), null);

// practice
const cards = ["q1", "q2", "q3", "q4"].map((q) => ({ id: N.questionId("n", { question: q }) }));
let log = N.mark({}, cards[0].id, true, "2027-01-02");
log = N.mark(log, cards[2].id, false, "2027-01-03");
log = N.mark(log, cards[3].id, true, "2027-01-01");
assert.deepEqual(N.practiceOrder(cards, log), [cards[2], cards[1], cards[3], cards[0]]);
assert.deepEqual(N.practiceCounts(cards, log), { total: 4, missed: 1, fresh: 1, got: 2 });
log = N.mark(log, cards[2].id, true, "2027-01-04");
assert.deepEqual(log[cards[2].id], { got: 1, missed: 1, last: "got", at: "2027-01-04" });
assert.equal(N.mergeLogs({ a: { at: "1", last: "got" } }, { a: { at: "2", last: "missed" }, b: { at: "1", last: "got" } }).a.last, "missed");
assert.deepEqual(N.cleanLog({ a: { last: "x", at: "1" }, b: 5, c: { last: "got", at: "1", got: 2 } }), { c: { got: 2, missed: 0, last: "got", at: "1" } });

console.log("test_notelogic.cjs: all checks passed");
