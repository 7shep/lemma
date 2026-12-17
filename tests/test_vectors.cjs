// Node tests for the pure projection math in static/vectors.js.
const assert = require("node:assert/strict");
const { project } = require("../static/vectors.js");

const TOL = 1e-9;
const near = (x, y, msg) => assert.ok(Math.abs(x - y) < TOL, `${msg}: got ${x}, want ${y}`);

// Expected values written from the formulas directly, not from project().
const cases = [
  { a: [5, 1], b: [3, 4] },
  { a: [1, 0], b: [3, 4] },
  { a: [2, 0], b: [1, 1] },
  { a: [-2, 3], b: [5, 0] },
  { a: [3, 3], b: [1, 2] },
];

for (const { a, b } of cases) {
  const r = project(a, b);
  const dot = a[0] * b[0] + a[1] * b[1];
  const aa = a[0] * a[0] + a[1] * a[1];
  const label = `a=${a} b=${b}`;
  assert.equal(r.defined, true, label);
  near(r.scalar, dot / Math.sqrt(aa), `${label} scalar`);
  near(r.vector[0], (dot / aa) * a[0], `${label} vector x`);
  near(r.vector[1], (dot / aa) * a[1], `${label} vector y`);
}

// Known closed form: a=(5,1), b=(3,4) gives (95/26, 19/26) and 19/sqrt(26).
const r0 = project([5, 1], [3, 4]);
near(r0.vector[0], 95 / 26, "known vector x");
near(r0.vector[1], 19 / 26, "known vector y");
near(r0.scalar, 19 / Math.sqrt(26), "known scalar");

// Zero vector a: undefined, nulls, no NaN anywhere.
const z = project([0, 0], [3, 4]);
assert.equal(z.defined, false);
assert.equal(z.scalar, null);
assert.equal(z.vector, null);
assert.ok(!JSON.stringify(z).includes("NaN"));

console.log("test_vectors.cjs: all checks passed");
