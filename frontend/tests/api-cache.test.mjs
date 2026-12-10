import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/api.js"], bundle: true, platform: "node", format: "esm", write: false, loader: { ".svg": "text" } });
const { api, termScore, assignmentPercent, gradeFromPercent, examNeededRows, pointsExamNeededRows } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("custom final targets use the same weighted and points exam calculations", () => {
  const target = [{ letter: "Target", min_percent: 90, quality_points: 0 }];
  const weighted = { grading_mode: "weighted", scale: target, categories: [{ id: 1, percent: 80, effective_weight: 0.5 }, { id: 2, percent: null, effective_weight: 0.5 }] };
  assert.ok(Math.abs(examNeededRows(weighted, 2)[0].needed - 100) < 1e-8);
  const points = { grading_mode: "points", scale: target, categories: [{ id: 1, assignments: [{ earned: 80, possible: 100 }] }] };
  const result = pointsExamNeededRows(points, 100)[0];
  assert.equal(result.needed_points, 100);
  assert.equal(result.needed_percent, 100);
  assert.ok(pointsExamNeededRows(points, "").length === 0);
});

test("score retains fractional units and decimal grades", () => {
  assert.equal(termScore(4.333, 1, 4), 1);
  assert.equal(termScore(4.333, 4.5, 4), 4.5);
  assert.equal(termScore(3.3, 5, 4), -10.5);
  assert.equal(termScore(3, 4.5, 4), -13.5);
  assert.equal(termScore(3.9, 0.333, 4), -0.0999);
  assert.equal(termScore(4.33, 1, 4), 0.99);
  assert.equal(termScore(3.335, 1, 4), -2);
});

test("preserves unrelated cached metadata but refreshes courses after a save", async () => {
  const calls = [];
  globalThis.fetch = async (path, options = {}) => {
    calls.push([path, options.method || "GET"]);
    return { ok: true, status: 200, json: async () => ({ call: calls.length }) };
  };

  await api.meta();
  await api.courses();
  await api.putAppearance({});
  await api.meta();
  await api.courses();
  assert.equal(calls.length, 3, "appearance saves should retain cached reads");

  await api.patchAssignment(1, { score_text: "90" });
  await api.meta();
  await api.courses();
  assert.equal(calls.filter(([path]) => path === "/api/meta").length, 1);
  assert.equal(calls.filter(([path]) => path === "/api/courses").length, 2);
});

test("does not cache a course read made while a save is in progress", async () => {
  let finishSave;
  let reads = 0;
  globalThis.fetch = async (path, options = {}) => {
    if (options.method === "PATCH") await new Promise((resolve) => { finishSave = resolve; });
    else reads += 1;
    return { ok: true, status: 200, json: async () => ({ reads }) };
  };
  const save = api.patchCourse(999, { code: "Example" });
  await api.course(999);
  finishSave();
  await save;
  await api.course(999);
  await api.course(999);
  assert.equal(reads, 2);
});

test("snapshot reads reflect recordings, edits and deletions without clearing other cached data", async () => {
  let snapshots = [];
  let semesterReads = 0;
  globalThis.fetch = async (path, options = {}) => {
    const method = options.method || "GET";
    if (path === "/api/semesters") semesterReads++;
    else if (path.startsWith("/api/semesters/24680/snapshots")) {
      if (method === "POST") snapshots = [{ id: 1, value: 90 }];
      if (method === "PATCH") snapshots = [{ id: 1, value: 95 }];
      if (method === "DELETE") snapshots = [];
    }
    return { ok: true, status: 200, json: async () => path === "/api/semesters" ? [] : snapshots };
  };
  await api.semesters();
  assert.deepEqual(await api.semesterSnapshots(24680), []);
  await api.recordSemesterSnapshot(24680);
  assert.equal((await api.semesterSnapshots(24680))[0].value, 90);
  await api.patchSemesterSnapshot(24680, 1, {});
  assert.equal((await api.semesterSnapshots(24680))[0].value, 95);
  await api.deleteSemesterSnapshots(24680, { ids: [1] });
  assert.deepEqual(await api.semesterSnapshots(24680), []);
  await api.semesters();
  assert.equal(semesterReads, 1);
});

test("weighted speculation keeps exact fractional scores at grade cutoffs", () => {
  const testGrade = assignmentPercent({ earned: 56, possible: 60 });
  const testAverage = (testGrade + 100) / 2;
  const total = (90 * 0.1 + testAverage * 0.6 + 100 * 0.3) / (0.1 + 0.6 + 0.3);
  const scale = [{ letter: "A+", min_percent: 97, quality_points: 4.333 }, { letter: "A", min_percent: 93, quality_points: 4 }];
  assert.equal(gradeFromPercent(total, scale).letter, "A+");
  assert.equal(gradeFromPercent(96.999, scale).letter, "A");
});
