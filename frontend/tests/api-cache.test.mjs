import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/api.js"], bundle: true, platform: "node", format: "esm", write: false, loader: { ".svg": "text" } });
const { api, termScore } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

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
