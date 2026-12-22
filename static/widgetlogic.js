// Pure logic for the Lemma widgets (no DOM). Node-testable; static/widgets.js draws it.
// sanitize() mirrors spec.py: the browser re-checks every spec before drawing it, and refuses values it can't draw
// instead of changing them.
(function (root) {
  "use strict";

  const BIG = 1000000;
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const inRanges = (params, ranges) => params.every((v, i) => v >= ranges[i][0] && v <= ranges[i][1]);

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
      case "uniform": { const pad = p[1] - p[0] > 10 || p[1] - p[0] < 1 ? (p[1] - p[0]) / 8 : 1; return [p[0] - pad, p[1] + pad]; }
      case "binomial": {   // for a big n, only the part where the bars are tall enough to see
        const n = p[0], sd = Math.sqrt(n * p[1] * (1 - p[1]));
        return n <= 50 ? [0, n] : [Math.max(0, Math.floor(n * p[1] - 4 * sd - 2)), Math.min(n, Math.ceil(n * p[1] + 4 * sd + 2))];
      }
      case "poisson": return [p[0] <= 20 ? 0 : Math.max(0, Math.floor(p[0] - 4 * Math.sqrt(p[0]) - 2)), Math.max(6, Math.ceil(p[0] + 4 * Math.sqrt(p[0]) + 2))];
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

  const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

  // The plot runs over x = -10..10, so a logarithm starting past 9 would be off the page.
  const FN_RANGES = {
    polynomial: [[-BIG, BIG], [-BIG, BIG], [-BIG, BIG], [-BIG, BIG]],
    sine: [[-BIG, BIG], [-20, 20], [-100, 100], [-BIG, BIG]],
    exponential: [[-BIG, BIG], [-10, 10], [-BIG, BIG]],
    logarithm: [[-BIG, BIG], [-BIG, 9], [-BIG, BIG]],
  };

  function sanitizeFn(w) {
    const k = FN_KINDS[w.kind];
    if (!k || !Array.isArray(w.params) || w.params.length > k.arity || !w.params.every(num)) return null;
    const params = w.params.slice();
    while (params.length < k.arity) params.push(0);
    if (!inRanges(params, FN_RANGES[w.kind]) || (w.kind === "sine" && params[1] === 0)) return null;
    return { type: "function_plot", kind: w.kind, params };
  }

  const DIST_RANGES = {
    normal: [[-BIG, BIG], [0.0001, BIG]],
    binomial: [[1, 1000], [0, 1]],
    poisson: [[0.0001, 1000]],
    exponential: [[0.0001, 10000]],
    uniform: [[-BIG, BIG], [-BIG, BIG]],
  };
  // Where each slider runs when the lecture's value fits; sliderRange() widens it when it doesn't.
  const DIST_SLIDERS = {
    normal: [[-10, 10], [0.1, 5]],
    binomial: [[1, 50], [0, 1]],
    poisson: [[0.1, 20]],
    exponential: [[0.1, 5]],
    uniform: [[-10, 10], [-10, 10]],
  };

  const pow10 = (v) => Math.pow(10, Math.floor(Math.log10(v)));
  // The next 1, 2 or 5 times a power of ten.
  const niceCeil = (v) => [1, 2, 5, 10].map((m) => m * pow10(v)).find((x) => x >= v * (1 - 1e-12));
  const tidy = (v) => Number(v.toPrecision(12));

  // A slider's {min, max, step} that holds v exactly: a range input silently snaps a value that is off its grid.
  function sliderRange(v, min, max, step) {
    if (v > max) { max = niceCeil(2 * v); step = Math.max(step, pow10(max) / 100); }
    if (v < min) {
      if (min > 0) { min = pow10(v) / 10; step = min; }
      else { min = -niceCeil(2 * -v); step = Math.max(step, pow10(-min) / 100); }
    }
    const onGrid = () => { const n = (v - min) / step; return Math.abs(n - Math.round(n)) < 1e-6; };
    for (let i = 0; i < 8 && !onGrid(); i++) step /= 10;
    return { min: tidy(min), max: tidy(max), step: tidy(step) };
  }

  function sanitizeDist(w) {
    const k = DIST_KINDS[w.kind];
    if (!k || !Array.isArray(w.params) || w.params.length !== k.arity || !w.params.every(num)) return null;
    const params = w.params.slice();
    if (!inRanges(params, DIST_RANGES[w.kind]) || (w.kind === "binomial" && !Number.isInteger(params[0]))) return null;
    if (w.kind === "uniform" && !(params[0] < params[1])) return null;
    return { type: "distribution", kind: w.kind, params };
  }

  function sanitizeTree(w) {
    if (w.kind !== "bst" || !Array.isArray(w.values) || !w.values.length || w.values.length > 15) return null;
    const values = w.values.map((v) => int(v, -999, 999));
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
        const v = int(o[1], -999, 999);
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
      for (const k in GROWTH_TERMS) if (keys.includes(k)) terms[k] = t[k];
      if (!Object.values(terms).some((v) => v > 0) || !Object.values(terms).every((v) => v >= 0 && v <= MAX_COEFF)) return null;
      functions.push({ label: f.label.trim(), terms });
    }
    return { type: "growth", functions };
  }

  /* ---------- custom widgets: a tiny arithmetic language (no eval) ---------- */

  const factorialInt = (n) => (n >= 0 && Number.isInteger(n) ? factorial(n) : NaN);
  const EXPR_FUNCS = {
    sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log, log2: Math.log2,
    log10: Math.log10, sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, factorial: factorialInt,
    min: Math.min, max: Math.max,
    choose: (n, k) => (Number.isInteger(n) && Number.isInteger(k) && k >= 0 && k <= n && n <= 1000 ? Math.round(Math.exp(logChoose(n, k))) : NaN),
  };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // Returns a function (vars) -> number, or null if src is not plain arithmetic over `names`.
  function compile(src, names) {
    if (typeof src !== "string" || src.length > 160 || src.includes("**")) return null;
    const tokens = src.match(/\d+\.?\d*|\.\d+|[a-z_][a-z0-9_]*|[+\-*/^(),]|\S/g);
    if (!tokens) return null;
    let at = 0, depth = 0;
    const peek = () => tokens[at];
    const take = (t) => { if (tokens[at] !== t) throw new Error("expected " + t); at++; };
    function sum() {
      let a = product();
      while (peek() === "+" || peek() === "-") {
        const op = tokens[at++], l = a, r = product();
        a = op === "+" ? (v) => l(v) + r(v) : (v) => l(v) - r(v);
      }
      return a;
    }
    function product() {
      let a = unary();
      while (peek() === "*" || peek() === "/") {
        const op = tokens[at++], l = a, r = unary();
        a = op === "*" ? (v) => l(v) * r(v) : (v) => l(v) / r(v);
      }
      return a;
    }
    function unary() {
      if (++depth > 30) throw new Error("too deep");
      let out;
      if (peek() === "-") { at++; const a = unary(); out = (v) => -a(v); }
      else {
        out = atom();
        if (peek() === "^") { at++; const base = out, ex = unary(); out = (v) => Math.pow(base(v), ex(v)); }
      }
      depth--;
      return out;
    }
    function atom() {
      const t = tokens[at++];
      if (t === "(") { const a = sum(); take(")"); return a; }
      if (/^(\d|\.\d)/.test(t || "")) { const n = Number(t); return () => n; }
      if (t === "pi") return () => Math.PI;
      if (t === "e") return () => Math.E;
      if (has(EXPR_FUNCS, t) && peek() === "(") {
        const fn = EXPR_FUNCS[t], args = [];
        take("(");
        args.push(sum());
        while (peek() === ",") { at++; args.push(sum()); }
        take(")");
        if (args.length !== (t === "min" || t === "max" || t === "choose" ? 2 : 1)) throw new Error("wrong arguments");
        return (v) => fn(...args.map((a) => a(v)));
      }
      if (names.includes(t)) return (v) => v[t];
      throw new Error("unknown name " + t);
    }
    try {
      const f = sum();
      return at === tokens.length ? f : null;
    } catch (err) { return null; }
  }

  // spec.py has already validated this; here the browser re-checks that every part is safe and drawable.
  function sanitizeCustom(w) {
    if (!Array.isArray(w.blocks)) return null;
    const controls = (Array.isArray(w.controls) ? w.controls : []).slice(0, 4).filter((c) =>
      c && typeof c.name === "string" && /^[a-z][a-z0-9_]{0,7}$/.test(c.name) && [c.min, c.max, c.step, c.value].every(num) && c.min < c.max && c.step > 0 && c.value >= c.min && c.value <= c.max);
    const names = controls.map((c) => c.name);
    const str = (v) => typeof v === "string";
    const list = (v, hi) => Array.isArray(v) && v.length > 0 && v.length <= hi;
    const ok = {
      formula: (b) => str(b.tex),
      values: (b) => list(b.items, 6) && b.items.every((i) => i && str(i.label) && compile(i.expr, names)),
      plot: (b) => b.x && num(b.x.min) && num(b.x.max) && b.x.min < b.x.max && list(b.series, 4) && b.series.every((q) => q && str(q.label) && compile(q.expr, names.concat("x"))),
      table: (b) => list(b.columns, 6) && list(b.rows, 16) && b.rows.every(Array.isArray),
      steps: (b) => Array.isArray(b.code) && list(b.steps, 30) && b.steps.every((q) => q && str(q.text)),
      diagram: (b) => list(b.nodes, 14) && Array.isArray(b.edges) && b.nodes.every((n) => n && str(n.id) && str(n.label))
        && b.edges.every((e) => e && b.nodes.some((n) => n.id === e.from) && b.nodes.some((n) => n.id === e.to)),
    };
    const blocks = w.blocks.slice(0, 5).filter((b) => b && has(ok, b.kind) && ok[b.kind](b));
    return blocks.length ? { type: "custom", controls, blocks } : null;
  }

  // Positions for a diagram. "down" and "right" layer nodes by distance from the sources; cycles are fine.
  function layers(nodes, edges) {
    const depth = new Map();
    const into = new Set(edges.map((e) => e.to));
    const queue = nodes.filter((n) => !into.has(n.id)).map((n) => n.id);
    if (!queue.length) queue.push(nodes[0].id);
    queue.forEach((id) => depth.set(id, 0));
    const walk = () => {
      while (queue.length) {
        const u = queue.shift();
        for (const e of edges) if (e.from === u && !depth.has(e.to)) { depth.set(e.to, depth.get(u) + 1); queue.push(e.to); }
      }
    };
    walk();
    for (const n of nodes) if (!depth.has(n.id)) { depth.set(n.id, 0); queue.push(n.id); walk(); }
    const out = [];
    for (const n of nodes) (out[depth.get(n.id)] = out[depth.get(n.id)] || []).push(n.id);
    return out.filter(Boolean);
  }

  function sanitize(w) {
    if (!w || typeof w !== "object") return null;
    switch (w.type) {
      case "custom": return sanitizeCustom(w);
      case "growth": return sanitizeGrowth(w);
      case "function_plot": return sanitizeFn(w);
      case "distribution": return sanitizeDist(w);
      case "tree": return sanitizeTree(w);
      case "graph": return sanitizeGraph(w);
      case "data_structure": return sanitizeDs(w);
      default: return null;
    }
  }

  // TeX as plain characters, for SVG labels, which can't hold KaTeX.
  const SYMBOLS = {
    Theta: "Θ", Omega: "Ω", Sigma: "Σ", Delta: "Δ", alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε",
    theta: "θ", lambda: "λ", mu: "μ", pi: "π", sigma: "σ", phi: "φ", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
    approx: "≈", times: "×", cdot: "·", pm: "±", to: "→", rightarrow: "→", Rightarrow: "⇒", leftarrow: "←", iff: "⇔",
    infty: "∞", in: "∈", notin: "∉", cup: "∪", cap: "∩", subset: "⊂", subseteq: "⊆", emptyset: "∅", sum: "Σ",
    sqrt: "√", ldots: "…", dots: "…", cdots: "⋯", lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉", mid: "|",
  };
  const SUP = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹", n: "ⁿ", k: "ᵏ" };
  function plain(text) {
    return String(text)
      .replace(/\$/g, "")
      .replace(/\\(?:text|mathrm|mathbf|mathit|mathcal|operatorname)\s*\{([^{}]*)\}/g, "$1")
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => [a, b].map((x) => (/^\w+$/.test(x) ? x : "(" + x + ")")).join("/"))
      .replace(/\\(?:left|right|big|Big)(?![a-zA-Z])/g, "")
      .replace(/\\([a-zA-Z]+)/g, (_, name) => (Object.prototype.hasOwnProperty.call(SYMBOLS, name) ? SYMBOLS[name] : name))
      .replace(/\\[,;:! ]/g, " ")
      .replace(/\\([{}%&#_])/g, "$1")
      .replace(/\^(?:\{([0-9nk])\}|([0-9nk])(?![0-9a-zA-Z]))/g, (_, braced, bare) => SUP[braced || bare])
      .replace(/([_^])\{([^{}]*)\}/g, (_, mark, x) => mark + (x.length > 1 ? "(" + x + ")" : x))
      .trim();
  }

  // Break a label into lines of at most `width` characters, between words. A longer single word stays whole.
  function wrap(text, width) {
    const lines = [];
    for (const word of String(text).split(/\s+/).filter(Boolean)) {
      const last = lines.length - 1;
      if (last >= 0 && lines[last].length + 1 + word.length <= width) lines[last] += " " + word;
      else lines.push(word);
    }
    return lines.length ? lines : [""];
  }

  const api = {
    wrap, plain, FN_KINDS, DIST_KINDS, DIST_RANGES, DIST_SLIDERS, DS_OPS, sliderRange, niceCeil,
    evalFn, erf, distPdf, distCdf, distStats, distRange,
    compile, layers, GROWTH_TERMS, growthValue, bstSteps, traversal, treeLayout, graphSteps, dsFrames, sanitize,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.WidgetLogic = api;
})(typeof window !== "undefined" ? window : globalThis);
