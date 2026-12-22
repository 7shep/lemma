// Node tests for static/widgetlogic.js. Expected values are written from the textbook formulas, not from the code.
const assert = require("node:assert/strict");
const L = require("../static/widgetlogic.js");

const near = (x, y, tol, msg) => assert.ok(Math.abs(x - y) < tol, `${msg}: got ${x}, want ${y}`);

// function plots
assert.equal(L.evalFn("polynomial", [1, -3, 2, 0], 3), 10);              // 2*9 - 9 + 1
assert.equal(L.evalFn("polynomial", [0, 0, 0, 1], -2), -8);
near(L.evalFn("sine", [2, 1, 0, 1], Math.PI / 2), 3, 1e-12, "sine peak");
near(L.evalFn("exponential", [1, 1, 0], 1), Math.E, 1e-12, "e^1");
assert.equal(L.evalFn("logarithm", [1, 0, 0], 1), 0);
assert.ok(Number.isNaN(L.evalFn("logarithm", [1, 2, 0], 2)), "ln undefined at x <= h");

// normal distribution
near(L.distCdf("normal", [0, 1], 0), 0.5, 1e-7, "Phi(0)");
near(L.distCdf("normal", [0, 1], 1.96), 0.9750021, 1e-6, "Phi(1.96)");
near(L.distCdf("normal", [10, 2], 12), 0.8413447, 1e-6, "Phi(1) shifted");
near(L.distPdf("normal", [0, 1], 0), 1 / Math.sqrt(2 * Math.PI), 1e-12, "pdf at 0");
// binomial: Bin(10, 0.5)
near(L.distPdf("binomial", [10, 0.5], 5), 252 / 1024, 1e-12, "C(10,5)/2^10");
near(L.distCdf("binomial", [10, 0.5], 10), 1, 1e-12, "binomial cdf at n");
near(L.distCdf("binomial", [4, 0.25], 1), 0.75 ** 4 + 4 * 0.25 * 0.75 ** 3, 1e-12, "P(X<=1)");
assert.equal(L.distPdf("binomial", [5, 0], 0), 1);
assert.equal(L.distPdf("binomial", [5, 1], 5), 1);
// poisson, exponential, uniform
near(L.distPdf("poisson", [2], 0), Math.exp(-2), 1e-12, "Poisson(2) at 0");
near(L.distPdf("poisson", [3], 2), Math.exp(-3) * 9 / 2, 1e-12, "Poisson(3) at 2");
near(L.distCdf("exponential", [2], 1), 1 - Math.exp(-2), 1e-12, "Exp cdf");
assert.equal(L.distCdf("exponential", [2], -1), 0);
near(L.distCdf("uniform", [2, 6], 3), 0.25, 1e-12, "U(2,6) cdf");
near(L.distPdf("uniform", [2, 6], 4), 0.25, 1e-12, "U(2,6) pdf");
assert.equal(L.distPdf("uniform", [2, 6], 7), 0);
// stats
assert.deepEqual(L.distStats("binomial", [10, 0.3]).mean, 3);
near(L.distStats("binomial", [10, 0.3]).variance, 2.1, 1e-12, "binomial variance");
near(L.distStats("uniform", [0, 12]).variance, 12, 1e-12, "uniform variance");
assert.equal(L.distStats("exponential", [4]).mean, 0.25);
// pdf integrates to ~1 over the drawn range (continuous kinds)
for (const [k, p] of [["normal", [1, 2]], ["exponential", [1.5]]]) {
  const [lo, hi] = L.distRange(k, p);
  let sum = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) sum += L.distPdf(k, p, lo + ((i + 0.5) * (hi - lo)) / N) * ((hi - lo) / N);
  assert.ok(sum > 0.99 && sum <= 1.0001, `${k} integrates to ${sum}`);
}

// BST
const steps = L.bstSteps([5, 3, 8, 1, 4, 5, 9]);
assert.equal(steps.length, 7);
assert.deepEqual(steps[3].path, [5, 3]);               // inserting 1: compared with 5 then 3
assert.equal(steps[5].duplicate, true);                 // second 5
const final = steps[6].tree;
assert.deepEqual(L.traversal(final, "inorder"), [1, 3, 4, 5, 8, 9]);
assert.deepEqual(L.traversal(final, "preorder"), [5, 3, 1, 4, 8, 9]);
assert.deepEqual(L.traversal(final, "postorder"), [1, 4, 3, 9, 8, 5]);
assert.deepEqual(L.traversal(final, "level"), [5, 3, 8, 1, 4, 9]);
const lay = L.treeLayout(final);
assert.deepEqual(lay.map((n) => n.v), [1, 3, 4, 5, 8, 9]);          // in-order
assert.deepEqual(lay.map((n) => n.x), [0, 1, 2, 3, 4, 5]);
assert.equal(lay.find((n) => n.v === 1).y, 2);

// graphs: 0-1, 0-2, 1-3, 2-3, 3-4
const E = [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4]];
const bfs = L.graphSteps(5, E, false, 0, "bfs");
assert.deepEqual(bfs[bfs.length - 1].order, [0, 1, 2, 3, 4]);
assert.deepEqual(bfs[0].frontier, [1, 2]);
const dfs = L.graphSteps(5, E, false, 0, "dfs");
assert.deepEqual(dfs[dfs.length - 1].order, [0, 1, 3, 2, 4]);       // recursive preorder, lowest index first
// directed: only reachable nodes are visited
const dir = L.graphSteps(4, [[0, 1], [2, 3]], true, 0, "bfs");
assert.deepEqual(dir[dir.length - 1].order, [0, 1]);
// a cycle terminates
assert.equal(L.graphSteps(3, [[0, 1], [1, 2], [2, 0]], true, 0, "dfs").length, 3);

// data structures
const items = (k, ops) => L.dsFrames(k, ops).map((f) => f.items);
assert.deepEqual(items("stack", [["push", 1], ["push", 2], ["pop"]]), [[], [1], [1, 2], [1]]);
assert.deepEqual(items("queue", [["enqueue", 1], ["enqueue", 2], ["dequeue"]]), [[], [1], [1, 2], [2]]);
assert.match(L.dsFrames("stack", [["pop"]])[1].label, /empty/);
assert.equal(L.dsFrames("stack", [["push", 1], ["pop"]])[2].removed, 1);
// min-heap: insert 5, 3, 8, 1 -> [1, 3, 8, 5]
let hf = L.dsFrames("min_heap", [["insert", 5], ["insert", 3], ["insert", 8], ["insert", 1]]);
assert.deepEqual(hf[hf.length - 1].items, [1, 3, 8, 5]);
// extract -> [3, 5, 8]
hf = L.dsFrames("min_heap", [["insert", 5], ["insert", 3], ["insert", 8], ["insert", 1], ["extract"]]);
assert.deepEqual(hf[hf.length - 1].items, [3, 5, 8]);
// max-heap property after many ops, and extract order is descending
const vals = [7, 2, 9, 4, 1, 8, 3];
let ops = vals.map((v) => ["insert", v]);
for (let i = 0; i < vals.length; i++) ops.push(["extract"]);
hf = L.dsFrames("max_heap", ops);
const removed = hf.filter((f) => f.removed !== undefined).map((f) => f.removed);
assert.deepEqual(removed, [9, 8, 7, 4, 3, 2, 1]);
// the max-heap property holds after the inserts
const lastInsert = L.dsFrames("max_heap", vals.map((v) => ["insert", v])).pop().items;
for (let i = 1; i < lastInsert.length; i++) assert.ok(lastInsert[(i - 1) >> 1] >= lastInsert[i], "max-heap property");
assert.equal(L.dsFrames("min_heap", [["extract"]]).length, 2);

// growth: the lecture's own table (CISC 235, timing functions of A1, A2, A3)
const A1 = { "1": 2, n: 2 }, A2 = { "1": 2, n: 3, "n^2": 2 }, A3 = { "1": 2, n: 4 };
assert.deepEqual([1, 2, 4, 1024].map((n) => L.growthValue(A1, n)), [4, 6, 10, 2050]);
assert.deepEqual([1, 2, 4, 1024].map((n) => L.growthValue(A2, n)), [7, 16, 46, 2100226]);
assert.deepEqual([1, 1024].map((n) => L.growthValue(A3, n)), [6, 4098]);
assert.equal(L.growthValue({ "n log n": 1 }, 8), 24);
assert.equal(L.growthValue({ "n!": 1 }, 5), 120);
assert.equal(L.growthValue({ "2^n": 1 }, 2048), Infinity);
assert.equal(L.growthValue({ "n!": 0, n: 1 }, 2048), 2048);      // a zero coefficient never turns into NaN
assert.equal(L.sanitize({ type: "growth", functions: [{ label: "f", terms: { toString: 1 } }] }), null);
assert.deepEqual(L.sanitize({ type: "growth", functions: [{ label: "f", terms: { n: 1, "1": 2 } }] }).functions[0].terms, { "1": 2, n: 1 });
assert.equal(L.sanitize({ type: "growth", functions: [{ label: "f", terms: { n: 1, "1": -2 } }] }), null);

// sanitize mirrors spec.py
assert.equal(L.sanitize({ type: "nope" }), null);
assert.deepEqual(L.sanitize({ type: "function_plot", kind: "polynomial", params: [1, -3, 2] }).params, [1, -3, 2, 0]);
assert.deepEqual(L.sanitize({ type: "function_plot", kind: "polynomial", params: [99, 0, 0, 0] }).params, [99, 0, 0, 0]);
assert.equal(L.sanitize({ type: "function_plot", kind: "sine", params: [1, 0, 0, 0] }), null);
assert.equal(L.sanitize({ type: "function_plot", kind: "polynomial", params: [1, 2, 3, 4, 5] }), null);
assert.equal(L.sanitize({ type: "distribution", kind: "normal", params: [0] }), null);
assert.equal(L.sanitize({ type: "distribution", kind: "normal", params: [0, 0] }), null);
// the lecture's numbers survive: N(70, 8) used to be drawn as N(10, 5)
for (const [kind, params] of [["normal", [70, 8]], ["poisson", [40]], ["uniform", [0, 60]], ["binomial", [100, 0.3]], ["exponential", [0.004]]]) {
  assert.deepEqual(L.sanitize({ type: "distribution", kind, params }).params, params);
  const [lo, hi] = L.distRange(kind, params), mean = L.distStats(kind, params).mean;
  assert.ok(lo <= mean && mean <= hi, kind + " mean is on the page");
}
near(L.distCdf("binomial", [1000, 0.5], 500), 0.5126, 1e-3, "a big binomial still adds up");
// a slider must be able to hold the value exactly, or the browser snaps it to something else
for (const [v, min, max, step] of [[70, -10, 10, 0.1], [2.35, 0.1, 5, 0.1], [0.125, 0, 1, 0.01], [0.004, 0.1, 5, 0.1], [-250, -10, 10, 0.1], [8, 0.1, 5, 0.1], [3, -10, 10, 0.1]]) {
  const r = L.sliderRange(v, min, max, step), n = (v - r.min) / r.step;
  assert.ok(r.min <= v && v <= r.max && Math.abs(n - Math.round(n)) < 1e-6, `${v} fits ${JSON.stringify(r)}`);
}
assert.deepEqual(L.sliderRange(3, -10, 10, 0.1), { min: -10, max: 10, step: 0.1 });
assert.equal(L.sanitize({ type: "distribution", kind: "uniform", params: [3, 3] }), null);
assert.equal(L.sanitize({ type: "tree", kind: "bst", values: [] }), null);
assert.equal(L.sanitize({ type: "tree", kind: "bst", values: ["a"] }), null);
assert.equal(L.sanitize({ type: "graph", nodes: ["A", "B"], edges: [[0, 5]] }), null);
assert.equal(L.sanitize({ type: "graph", nodes: ["A", "B"], edges: [[0, 0]] }), null);
assert.equal(L.sanitize({ type: "data_structure", kind: "stack", ops: [["enqueue", 1]] }), null);
assert.equal(L.sanitize({ type: "data_structure", kind: "stack", ops: [["push"]] }), null);
assert.ok(L.sanitize({ type: "data_structure", kind: "min_heap", ops: [["insert", 3], ["extract"]] }));

// custom widgets: the expression language
const run = (src, v = {}) => L.compile(src, Object.keys(v))(v);
assert.equal(run("2+3*4"), 14);
assert.equal(run("2^3^2"), 512);                       // right associative
assert.equal(run("-2^2"), -4);                         // same as Python's reading in spec.py
assert.equal(run("2^-1"), 0.5);
assert.equal(run("(1-p)^2", { p: 0.5 }), 0.25);
assert.equal(run("choose(5,2)"), 10);
assert.equal(run("max(3, min(9, n))", { n: 7 }), 7);
assert.equal(run("factorial(5)"), 120);
for (const bad of ["alert(1)", "constructor", "__proto__", "toString(1)", "a.b", "2**3", "2p", "q+1", "min(1)", "1;2", "x=1", "(".repeat(100) + "1" + ")".repeat(100)]) {
  assert.equal(L.compile(bad, ["p"]), null, bad);
}
const custom = L.sanitize({ type: "custom", controls: [], blocks: [{ kind: "values", items: [{ label: "v", expr: "alert(1)" }] }, { kind: "formula", tex: "a" }] });
assert.deepEqual(custom.blocks.map((b) => b.kind), ["formula"]);
assert.equal(L.sanitize({ type: "custom", blocks: [] }), null);
// diagram layering, including a cycle
const ids = [{ id: "a" }, { id: "b" }, { id: "c" }];
assert.deepEqual(L.layers(ids, [{ from: "a", to: "b" }, { from: "a", to: "c" }]), [["a"], ["b", "c"]]);
assert.equal(L.layers(ids, [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" }]).flat().length, 3);

// TeX in SVG labels becomes plain characters
assert.equal(L.plain("$O(\\log n)$ logarithmic"), "O(log n) logarithmic");
assert.equal(L.plain("$O(n^2)$, $\\Theta(n \\log n)$"), "O(n²), Θ(n log n)");
assert.equal(L.plain("$\\frac{n}{2} \\le 2^{k+1}$"), "n/2 ≤ 2^(k+1)");
assert.equal(L.plain("Position a"), "Position a");

assert.deepEqual(L.wrap("Fixed-size labelled groups or repeated symbols?", 18), ["Fixed-size", "labelled groups or", "repeated symbols?"]);
assert.deepEqual(L.wrap("Multinomial", 18), ["Multinomial"]);

console.log("test_widgetlogic.cjs: all checks passed");
