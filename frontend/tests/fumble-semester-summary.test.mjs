import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";

const source = await readFile("src/GpaDashboard.jsx", "utf8");
const bundle = await build({ stdin: { contents: `${source}\nexport { fumbleSemesterSummary };`, resolveDir: `${process.cwd()}/src`, loader: "jsx", sourcefile: "GpaDashboard.jsx" }, bundle: true, platform: "node", format: "esm", write: false, loader: { ".svg": "text" } });
const { fumbleSemesterSummary } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("semester GPA uses class credits and applies all fumbles", () => {
  const courses = [{ id: 1, code: "MA 1", credits: 3, quality_points: 3 }, { id: 2, code: "MA 2", credits: 1, quality_points: 4 }];
  const group = { term: { courses }, rows: [{ course_id: 1, credits: 3, did_get: 3, should_have_been_gp: 4 }, { course_id: 2, credits: 1, did_get: 4, should_have_been_gp: null }] };
  const summary = fumbleSemesterSummary(group, { terms: [{ courses }], target_gp: 4 }, false);
  assert.equal(summary.actual, 3.25);
  assert.equal(summary.adjusted, 4);
  assert.equal(summary.scoreDelta, 9);
});

test("high school period uses overall class units and respects GPA cap", () => {
  const courses = [{ id: 7, code: "Math" }];
  const group = { term: { period_key: "2026" }, rows: [{ course_id: 7, did_get: 3, should_have_been_gp: 4.333 }] };
  const data = { terms: [{ courses }], overall_classes: [{ period: "2026", code: "Math", units: 0.5, quality_points: 3 }, { period: "2026", code: "English", units: 1, quality_points: 4 }], target_gp: 4, gpa_cap: 4 };
  const summary = fumbleSemesterSummary(group, data, true);
  assert.ok(Math.abs(summary.actual - 3.6666666667) < 1e-9);
  assert.ok(Math.abs(summary.adjusted - 4) < 1e-9);
  assert.equal(summary.scoreDelta, 2);
});
