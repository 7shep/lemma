// Pure logic for the Lemma widgets (no DOM). Node-testable; static/widgets.js draws it.
// sanitize() mirrors spec.py: the browser re-checks every spec before drawing it.
(function (root) {
  "use strict";

  const LIMIT = 10;
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /* ---------- function plots ---------- */

  const FN_KINDS = {
    polynomial: { arity: 4, names: ["c0", "c1", "c2", "c3"] },
    sine: { arity: 4, names: ["a", "b", "c", "d"] },
    exponential: { arity: 3, names: ["a", "b", "c"] },
    logarithm: { arity: 3, names: ["a", "h", "k"] },
  };

  function evalFn(kind, p, x) {
    switch (kind) {
      case "polynomial": return p[0] + p[1] * x + p[2] * x * x + p[3] * x * x * x;
      case "sine": return p[0] * Math.sin(p[1] * x + p[2]) + p[3];
      case "exponential": return p[0] * Math.exp(p[1] * x) + p[2];
      case "logarithm": return x - p[1] > 0 ? p[0] * Math.log(x - p[1]) + p[2] : NaN;
      default: return NaN;
    }
  }

  /* ---------- distributions ---------- */

  const DIST_KINDS = {
    normal: { arity: 2, names: ["mu", "sigma"], discrete: false },
    binomial: { arity: 2, names: ["n", "p"], discrete: true },
    poisson: { arity: 1, names: ["lambda"], discrete: true },
    exponential: { arity: 1, names: ["lambda"], discrete: false },
    uniform: { arity: 2, names: ["a", "b"], discrete: false },
  };

  // Abramowitz & Stegun 7.1.26, |error| < 1.5e-7.
  function erf(x) {
    const s = x < 0 ? -1 : 1;
    x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  }

  function logChoose(n, k) {
    let r = 0;
    for (let i = 1; i <= k; i++) r += Math.log(n - k + i) - Math.log(i);
    return r;
  }

  // Density for continuous kinds, mass for discrete ones.
  function distPdf(kind, p, x) {
    switch (kind) {
      case "normal": return Math.exp(-0.5 * ((x - p[0]) / p[1]) ** 2) / (p[1] * Math.sqrt(2 * Math.PI));
      case "exponential": return x < 0 ? 0 : p[0] * Math.exp(-p[0] * x);
      case "uniform": return x >= p[0] && x <= p[1] ? 1 / (p[1] - p[0]) : 0;
      case "binomial": {
        const n = Math.round(p[0]);
        if (!Number.isInteger(x) || x < 0 || x > n) return 0;
        if (p[1] === 0) return x === 0 ? 1 : 0;
        if (p[1] === 1) return x === n ? 1 : 0;
        return Math.exp(logChoose(n, x) + x * Math.log(p[1]) + (n - x) * Math.log(1 - p[1]));
      }
      case "poisson": {
        if (!Number.isInteger(x) || x < 0) return 0;
        let lf = 0;
        for (let i = 2; i <= x; i++) lf += Math.log(i);
        return Math.exp(x * Math.log(p[0]) - p[0] - lf);
      }
      default: return NaN;
    }
  }

  // P(X <= x)
  function distCdf(kind, p, x) {
    switch (kind) {
      case "normal": return 0.5 * (1 + erf((x - p[0]) / (p[1] * Math.SQRT2)));
      case "exponential": return x < 0 ? 0 : 1 - Math.exp(-p[0] * x);
      case "uniform": return x <= p[0] ? 0 : x >= p[1] ? 1 : (x - p[0]) / (p[1] - p[0]);
      case "binomial":
      case "poisson": {
        let s = 0;
        for (let k = 0; k <= Math.floor(x); k++) s += distPdf(kind, p, k);
        return Math.min(1, s);
      }
      default: return NaN;
    }
  }

  function distStats(kind, p) {
    switch (kind) {
      case "normal": return { mean: p[0], variance: p[1] * p[1] };
      case "exponential": return { mean: 1 / p[0], variance: 1 / (p[0] * p[0]) };
      case "uniform": return { mean: (p[0] + p[1]) / 2, variance: (p[1] - p[0]) ** 2 / 12 };
      case "binomial": return { mean: Math.round(p[0]) * p[1], variance: Math.round(p[0]) * p[1] * (1 - p[1]) };
      case "poisson": return { mean: p[0], variance: p[0] };
      default: return { mean: NaN, variance: NaN };
    }
  }

  // The x-range worth drawing for these parameters.
  function distRange(kind, p) {
    switch (kind) {
      case "normal": return [p[0] - 4 * p[1], p[0] + 4 * p[1]];
      case "exponential": return [0, 5 / p[0]];
      case "uniform": return [p[0] - 1, p[1] + 1];
      case "binomial": return [0, Math.round(p[0])];
      case "poisson": return [0, Math.max(6, Math.ceil(p[0] + 4 * Math.sqrt(p[0]) + 2))];
      default: return [0, 1];
    }
  }

  /* ---------- growth of functions ---------- */

  const factorial = (n) => { let r = 1; for (let i = 2; i <= n && r !== Infinity; i++) r *= i; return r; };
  // In growth order. log is base 2, as in algorithm analysis.
  const GROWTH_TERMS = {
    "1": () => 1,
    "log n": (n) => Math.log2(n),
    "n": (n) => n,
    "n log n": (n) => n * Math.log2(n),
    "n^2": (n) => n * n,
    "n^3": (n) => n * n * n,
    "2^n": (n) => Math.pow(2, n),
    "n!": (n) => factorial(n),
  };
  const MAX_COEFF = 1000000;

  function growthValue(terms, n) {
    let sum = 0;
    for (const k in terms) if (terms[k]) sum += terms[k] * GROWTH_TERMS[k](n);
    return sum;
  }

  /* ---------- binary search tree ---------- */

  // Insert values in order. Duplicates are skipped. Returns one snapshot per value.
  function bstSteps(values) {
    let rootNode = null;
    const steps = [];
    for (const v of values) {
      const path = [];
      let dup = false;
      if (!rootNode) rootNode = { v, l: null, r: null };
      else {
        let n = rootNode;
        for (;;) {
          path.push(n.v);
          if (v === n.v) { dup = true; break; }
          const side = v < n.v ? "l" : "r";
          if (!n[side]) { n[side] = { v, l: null, r: null }; break; }
          n = n[side];
        }
      }
      steps.push({ value: v, path, duplicate: dup, tree: JSON.parse(JSON.stringify(rootNode)) });
    }
    return steps;
  }

  function traversal(tree, order) {
    const out = [];
    (function go(n) {
      if (!n) return;
      if (order === "preorder") out.push(n.v);
      go(n.l);
      if (order === "inorder") out.push(n.v);
      go(n.r);
      if (order === "postorder") out.push(n.v);
    })(tree);
    if (order === "level") {
      out.length = 0;
      const q = tree ? [tree] : [];
      while (q.length) {
        const n = q.shift();
        out.push(n.v);
        if (n.l) q.push(n.l);
        if (n.r) q.push(n.r);
      }
    }
    return out;
  }

  // Tidy-enough layout: x = in-order rank, y = depth. Returns nodes with unit coordinates.
  function treeLayout(tree) {
    const nodes = [];
    let rank = 0;
    (function go(n, depth) {
      if (!n) return null;
      const l = go(n.l, depth + 1);
      const me = { v: n.v, x: rank++, y: depth, l, r: null };
      nodes.push(me);
      me.r = go(n.r, depth + 1);
      return me;
    })(tree, 0);
    return nodes;
  }

  /* ---------- graphs ---------- */

  // Steps of BFS or DFS. Neighbours are taken in ascending index order.
  function graphSteps(n, edges, directed, start, algo) {
    const adj = Array.from({ length: n }, () => []);
    for (const [u, v] of edges) {
      adj[u].push(v);
      if (!directed) adj[v].push(u);
    }
    adj.forEach((a) => a.sort((x, y) => x - y));
    const order = [], steps = [];
    if (algo === "bfs") {
      const queue = [start], seen = new Set([start]);
      while (queue.length) {
        const u = queue.shift();
        order.push(u);
        for (const w of adj[u]) if (!seen.has(w)) { seen.add(w); queue.push(w); }
        steps.push({ current: u, order: order.slice(), frontier: queue.slice() });
      }
    } else {
      const stack = [start], done = new Set();
      while (stack.length) {
        const u = stack.pop();
        if (done.has(u)) continue;
        done.add(u);
        order.push(u);
        for (let i = adj[u].length - 1; i >= 0; i--) if (!done.has(adj[u][i])) stack.push(adj[u][i]);
        steps.push({ current: u, order: order.slice(), frontier: stack.filter((w) => !done.has(w)) });
      }
    }
    return steps;
  }

  /* ---------- stack, queue, heap ---------- */

  const DS_OPS = {
    stack: ["push", "pop"],
    queue: ["enqueue", "dequeue"],
    min_heap: ["insert", "extract"],
    max_heap: ["insert", "extract"],
  };

  // Frames: {items, label, hi: [indices highlighted], removed?}. Every frame is the whole structure.
  function dsFrames(kind, ops) {
    const frames = [{ items: [], label: "Start: empty", hi: [] }];
    let items = [];
    const snap = (label, hi, removed) => frames.push({ items: items.slice(), label, hi: hi || [], removed });
    const before = kind === "max_heap" ? (a, b) => a > b : (a, b) => a < b;
    for (const [op, v] of ops) {
      if (kind === "stack" && op === "push") { items.push(v); snap("push " + v, [items.length - 1]); }
      else if (kind === "stack" && op === "pop") {
        if (!items.length) snap("pop: stack is empty (underflow)", []);
        else { const x = items.pop(); snap("pop returns " + x, [], x); }
      } else if (kind === "queue" && op === "enqueue") { items.push(v); snap("enqueue " + v + " at the back", [items.length - 1]); }
      else if (kind === "queue" && op === "dequeue") {
        if (!items.length) snap("dequeue: queue is empty (underflow)", []);
        else { const x = items.shift(); snap("dequeue returns " + x + " from the front", [], x); }
      } else if (op === "insert") {
        items.push(v);
        let i = items.length - 1;
        snap("insert " + v + " at index " + i, [i]);
        while (i > 0) {
          const parent = (i - 1) >> 1;
          if (!before(items[i], items[parent])) break;
          [items[i], items[parent]] = [items[parent], items[i]];
          snap("swap with parent (index " + parent + "): " + (kind === "max_heap" ? "bigger" : "smaller") + " than its parent", [parent]);
          i = parent;
        }
      } else if (op === "extract") {
        if (!items.length) { snap("extract: heap is empty (underflow)", []); continue; }
        const top = items[0], last = items.pop();
        if (items.length) {
          items[0] = last;
          snap("extract " + top + ": move the last item to the root", [0], top);
        } else { snap("extract " + top, [], top); continue; }
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let best = i;
          if (l < items.length && before(items[l], items[best])) best = l;
          if (r < items.length && before(items[r], items[best])) best = r;
          if (best === i) break;
          [items[i], items[best]] = [items[best], items[i]];
          snap("sift down: swap with child (index " + best + ")", [best]);
          i = best;
        }
      }
    }
    return frames;
  }

  /* ---------- sanitize: same rules as spec.py ---------- */

  const int = (v, lo, hi) => (num(v) ? clamp(Math.round(v), lo, hi) : null);

  function sanitizeFn(w) {
    const k = FN_KINDS[w.kind];
    if (!k || !Array.isArray(w.params) || w.params.length > k.arity || !w.params.every(num)) return null;
    const params = w.params.map((v) => clamp(v, -LIMIT, LIMIT));
    while (params.length < k.arity) params.push(0);
    if (w.kind === "sine" && params[1] === 0) params[1] = 1;
    return { type: "function_plot", kind: w.kind, params };
  }

  const DIST_RANGES = {
    normal: [[-10, 10], [0.1, 5]],
    binomial: [[1, 50], [0, 1]],
    poisson: [[0.1, 20]],
    exponential: [[0.1, 5]],
    uniform: [[-10, 10], [-10, 10]],
  };

  function sanitizeDist(w) {
    const k = DIST_KINDS[w.kind];
    if (!k || !Array.isArray(w.params) || w.params.length !== k.arity || !w.params.every(num)) return null;
    const params = w.params.map((v, i) => clamp(v, DIST_RANGES[w.kind][i][0], DIST_RANGES[w.kind][i][1]));
    if (w.kind === "binomial") params[0] = Math.round(params[0]);
    if (w.kind === "uniform" && !(params[0] < params[1])) return null;
    return { type: "distribution", kind: w.kind, params };
  }

  function sanitizeTree(w) {
    if (w.kind !== "bst" || !Array.isArray(w.values) || !w.values.length || w.values.length > 15) return null;
    const values = w.values.map((v) => int(v, -99, 99));
    return values.includes(null) ? null : { type: "tree", kind: "bst", values };
  }

  function sanitizeGraph(w) {
    const nodes = w.nodes;
    if (!Array.isArray(nodes) || nodes.length < 2 || nodes.length > 12) return null;
    if (!nodes.every((s) => typeof s === "string" && s.trim() && s.length <= 12)) return null;
    if (!Array.isArray(w.edges) || w.edges.length > 30) return null;
    const edges = [];
    for (const e of w.edges) {
      if (!Array.isArray(e) || e.length !== 2) return null;
      const u = int(e[0], 0, nodes.length - 1), v = int(e[1], 0, nodes.length - 1);
      if (u === null || v === null || e[0] !== u || e[1] !== v || u === v) return null;
      edges.push([u, v]);
    }
    const start = w.start === undefined ? 0 : w.start;
    if (!Number.isInteger(start) || start < 0 || start >= nodes.length) return null;
    const algo = w.algorithm === undefined ? "bfs" : w.algorithm;
    if (algo !== "bfs" && algo !== "dfs") return null;
    return { type: "graph", nodes: nodes.map((s) => s.trim()), edges, directed: w.directed === true, start, algorithm: algo };
  }

  function sanitizeDs(w) {
    const names = DS_OPS[w.kind];
    if (!names || !Array.isArray(w.ops) || !w.ops.length || w.ops.length > 20) return null;
    const ops = [];
    for (const o of w.ops) {
      if (!Array.isArray(o) || !names.includes(o[0])) return null;
      const adds = o[0] === "push" || o[0] === "enqueue" || o[0] === "insert";
      if (adds) {
        const v = int(o[1], -99, 99);
        if (o.length !== 2 || v === null) return null;
        ops.push([o[0], v]);
      } else {
        if (o.length !== 1) return null;
        ops.push([o[0]]);
      }
    }
    return { type: "data_structure", kind: w.kind, ops };
  }

  function sanitizeGrowth(w) {
    if (!Array.isArray(w.functions) || w.functions.length < 1 || w.functions.length > 4) return null;
    const functions = [];
    for (const f of w.functions) {
      if (!f || typeof f.label !== "string" || !f.label.trim() || f.label.length > 24) return null;
      const t = f.terms;
      if (!t || typeof t !== "object" || Array.isArray(t)) return null;
      const keys = Object.keys(t);
      if (!keys.length || !keys.every((k) => Object.prototype.hasOwnProperty.call(GROWTH_TERMS, k) && num(t[k]))) return null;
      const terms = {};
      for (const k in GROWTH_TERMS) if (keys.includes(k)) terms[k] = clamp(t[k], 0, MAX_COEFF);
      if (!Object.values(terms).some((v) => v > 0)) return null;
      functions.push({ label: f.label.trim(), terms });
    }
    return { type: "growth", functions };
  }

  function sanitize(w) {
    if (!w || typeof w !== "object") return null;
    switch (w.type) {
      case "growth": return sanitizeGrowth(w);
      case "function_plot": return sanitizeFn(w);
      case "distribution": return sanitizeDist(w);
      case "tree": return sanitizeTree(w);
      case "graph": return sanitizeGraph(w);
      case "data_structure": return sanitizeDs(w);
      default: return null;
    }
  }

  const api = {
    FN_KINDS, DIST_KINDS, DIST_RANGES, DS_OPS,
    evalFn, erf, distPdf, distCdf, distStats, distRange,
    GROWTH_TERMS, growthValue, bstSteps, traversal, treeLayout, graphSteps, dsFrames, sanitize,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.WidgetLogic = api;
})(typeof window !== "undefined" ? window : globalThis);
