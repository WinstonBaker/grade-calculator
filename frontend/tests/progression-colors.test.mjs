import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";

const source = await readFile("src/SemesterProgressChart.jsx", "utf8");
const bundle = await build({ stdin: { contents: `${source}\nexport { courseColorsForPrimary, colorDistance };`, resolveDir: `${process.cwd()}/src`, loader: "jsx", sourcefile: "SemesterProgressChart.jsx" }, bundle: true, platform: "node", format: "esm", write: false, loader: { ".svg": "text" } });
const { courseColorsForPrimary, colorDistance } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("the first five class colors remain visibly separated across themes", () => {
  for (const primary of ["#c084fc", "#c7d4ed", "#efbd64", "#080f22"]) {
    const colors = courseColorsForPrimary(primary);
    assert.deepEqual(colors, courseColorsForPrimary(primary));
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < i; j++) {
        assert.ok(colorDistance(colors[i], colors[j]) >= 80, `${primary}: ${colors[i]} is too close to ${colors[j]}`);
      }
    }
  }
});
