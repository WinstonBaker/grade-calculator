import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";

const source = await readFile("src/Gradebook.jsx", "utf8");
const bundle = await build({ stdin: { contents: `${source}\nexport { speculativeCourseFromScores, trueGradeFromCourse };`, resolveDir: `${process.cwd()}/src`, loader: "jsx", sourcefile: "Gradebook.jsx" }, bundle: true, platform: "node", format: "esm", write: false, loader: { ".svg": "text" } });
const { speculativeCourseFromScores, trueGradeFromCourse } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("weighted points categories use total points, including existing grades", () => {
  const course = { grading_mode: "weighted", bonus_mode: "none", categories: [{ id: 1, aggregation: "points_ratio", weight: 1, assignments: [{ id: 1, earned: 50, possible: 100 }, { id: 2, earned: 8, possible: 10 }] }] };
  const preview = speculativeCourseFromScores(course, { 2: "9/10" });
  assert.ok(Math.abs(preview.percent - 100 * 59 / 110) < 1e-9);
});

test("dynamic weights choose the best option after an existing grade changes", () => {
  const course = { grading_mode: "weighted", bonus_mode: "none", dynamic_weighting_enabled: true, dynamic_weighting: { options: [{ weights: { 1: 0.8, 2: 0.2 } }, { weights: { 1: 0.2, 2: 0.8 } }] }, categories: [{ id: 1, weight: 0.8, assignments: [{ id: 1, earned: 90, possible: 100 }] }, { id: 2, weight: 0.2, assignments: [{ id: 2, earned: 80, possible: 100 }] }] };
  assert.equal(speculativeCourseFromScores(course, { 2: "100" }).percent, 98);
});

test("points-based speculative grades retain included assignment bonuses", () => {
  const course = { grading_mode: "points", bonus_mode: "none", categories: [{ id: 1, include_bonus: true, assignments: [{ id: 1, earned: 80, possible: 100 }, { id: 2, earned: 5, possible: 10, is_bonus: true }] }] };
  assert.equal(speculativeCourseFromScores(course, { 1: "90/100" }).percent, 95);
});

test("replacing an existing fraction with a percentage uses a denominator of 100", () => {
  const course = { grading_mode: "weighted", bonus_mode: "none", categories: [{ id: 1, weight: 1, assignments: [{ id: 1, earned: 8, possible: 10 }, { id: 2, earned: 80, possible: 100 }] }] };
  assert.equal(speculativeCourseFromScores(course, { 1: "90" }).percent, 85);
});

test("speculative cutoffs and rounding change the projected grade without changing the saved scale", () => {
  const course = { percent: 89.6, credits: 3, grade_rounding: null, scale: [{ letter: "A", min_percent: 90, quality_points: 4 }, { letter: "B", min_percent: 80, quality_points: 3 }] };
  assert.equal(trueGradeFromCourse(course).letter, "B");
  assert.equal(trueGradeFromCourse({ ...course, grade_rounding: 0 }).letter, "A");
  const changedScale = course.scale.map((row) => row.letter === "A" ? { ...row, min_percent: 89 } : row);
  assert.equal(trueGradeFromCourse({ ...course, scale: changedScale }).letter, "A");
  assert.equal(course.scale[0].min_percent, 90);
});
