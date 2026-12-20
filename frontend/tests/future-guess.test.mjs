import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/FutureGuessPanel.jsx"], bundle: true, platform: "node", format: "esm", write: false, loader: { ".svg": "text" } });
const { summarizeGuessGroup, serializeGuessPlan } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

const data = {
  default_scale: [{ letter: "A+", quality_points: 4.333 }, { letter: "A-", quality_points: 3.667 }, { letter: "B+", quality_points: 3.333 }],
  target_gp: 4, gpa_basis: "credits", gpa_cap: null,
  gpa_weight_tags: [{ id: "unweighted", boost: 0 }, { id: "honors", boost: 0.5 }],
};
const group = { id: "fall", label: "Fall 2027", collapsed: false, classes: [
  { id: "a", label: "MA 505", credits: "3", letter: "A+", weight_tag: "honors" },
  { id: "b", label: "MA 516", credits: "1.5", letter: "A-", weight_tag: "unweighted" },
  { id: "c", label: "Unplanned", credits: "2", letter: "", weight_tag: "unweighted" },
] };

test("group totals include planned credits but only guessed grades contribute to score and GPA", () => {
  const summary = summarizeGuessGroup(group, data);
  assert.equal(summary.credits, 6.5);
  assert.equal(summary.score, 1.5);
  assert.ok(Math.abs(summary.gpa - (3*4.333 + 1.5*3.667)/4.5) < 1e-9);
  assert.ok(Math.abs(summary.wgpa - (3*4.833 + 1.5*3.667)/4.5) < 1e-9);
});

test("group respects fixed class units and cap while retaining actual planned credits", () => {
  const summary = summarizeGuessGroup(group, { ...data, gpa_basis: "classes", gpa_cap: 4 });
  assert.equal(summary.credits, 6.5);
  assert.equal(summary.score, 0);
  assert.equal(summary.gpa, 4);
  assert.ok(Math.abs(summary.wgpa - (4.5 + 3.667)/2) < 1e-9);
});

test("save keeps both modes independent, includes labels and collapsed state, and normalizes credit inputs", () => {
  const plan = { mode: "class", grid: { "1": { "A+": "6" }, weighted: { honors: { "A-": "2" } } }, groups: [{ ...group, collapsed: true }] };
  const first = serializeGuessPlan(plan);
  const second = serializeGuessPlan({ ...plan, mode: "credit" });
  assert.equal(first.mode, "class");
  assert.equal(second.mode, "credit");
  assert.deepEqual(first.class_groups, second.class_groups);
  assert.equal(first["1"]["A+"], 6);
  assert.equal(first.weighted.honors["A-"], 2);
  assert.equal(first.class_groups[0].collapsed, true);
  assert.equal(first.class_groups[0].classes[1].credits, 1.5);
  assert.equal(first.class_groups[0].classes[2].label, "Unplanned");
});

test("Class Guess renders the editable class table and collapsed group summaries", async () => {
  const view = await build({ stdin: { contents: `
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server.browser";
    import FutureGuessPanel from "./src/FutureGuessPanel.jsx";
    export function render(data, letters) {
      return renderToStaticMarkup(React.createElement(FutureGuessPanel, {
        data, letters, gradebookId: "test", creditTerms: { label: "Credits", singular: "credit", plural: "credits" },
        showScore: true, apply: async () => {}, SignedValue: ({value}) => React.createElement("span", null, value ?? "-")
      }));
    }`, resolveDir: process.cwd(), loader: "jsx" }, jsx: "automatic", bundle: true, platform: "node", format: "esm", write: false, loader: { ".svg": "text" } });
  const { render } = await import(`data:text/javascript;base64,${Buffer.from(view.outputFiles[0].text).toString("base64")}`);
  const plan = { mode: "class", grid: {}, class_groups: [group, { ...group, id: "spring", label: "Spring 2028", collapsed: true }], class_summary: {} };
  const html = render({ ...data, future_guess: plan }, ["A+", "A-", "B+"]);
  assert.match(html, /Class Guess/);
  assert.match(html, /Credit Guess/);
  assert.match(html, /aria-label="Collapse Fall 2027" aria-expanded="true"/);
  assert.match(html, /aria-label="Expand Spring 2028" aria-expanded="false"/);
  assert.match(html, /aria-label="Fall 2027 MA 505 guessed grade"/);
  assert.match(html, /aria-label="Remove MA 505 from Fall 2027"/);
  assert.doesNotMatch(html, /aria-label="Spring 2028 MA 505 guessed grade"/);
  assert.ok(html.indexOf("+ Add group") > html.indexOf("Expand Spring 2028"));
  assert.doesNotMatch(html, /Saving/);
});
