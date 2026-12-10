import { GRADE_SCALES } from "./theme.js";

const headers = { "Content-Type": "application/json" };
const responseCache = new Map();
const inFlightGets = new Map();
let cacheGeneration = 0;
let pendingDataWrites = 0;
const MAX_CACHED_RESPONSES = 48;

function cloneResponse(value) {
  if (value === null || value === undefined) return value;
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function isCacheableGet(path) {
  const pathname = path.split("?", 1)[0];
  if (/^\/api\/semesters\/\d+\/snapshots(?:\/|$)/.test(pathname)) return false;
  return /^\/api\/(meta|semesters|courses|gpa|academic-years)(?:\/|$)/.test(pathname);
}

function clearResponseCache(preserveMeta = false) {
  cacheGeneration += 1;
  for (const key of responseCache.keys()) {
    if (!preserveMeta || !/^\/api\/meta(?:\?|$)/.test(key)) responseCache.delete(key);
  }
  for (const key of inFlightGets.keys()) {
    if (!preserveMeta || !/^\/api\/meta(?:\?|$)/.test(key)) inFlightGets.delete(key);
  }
}

// These operations do not change course, semester, GPA, or scale data.
function changesCachedData(path, method) {
  if (method === "GET") return false;
  const pathname = path.split("?", 1)[0];
  return !(/^\/api\/(appearance|app-state|grade-prompt|updates|snapshots)(?:\/|$)/.test(pathname)
    || /^\/api\/semesters\/\d+\/snapshots(?:\/|$)/.test(pathname)
    || /^\/api\/gradebook-setups\/(inventory|export)$/.test(pathname));
}

function rememberResponse(path, value) {
  responseCache.delete(path);
  responseCache.set(path, value);
  while (responseCache.size > MAX_CACHED_RESPONSES) {
    responseCache.delete(responseCache.keys().next().value);
  }
}

function scopedPath(path) {
  if (typeof window === "undefined" || !path.startsWith("/api/")) return path;
  const gradebookId = new URLSearchParams(window.location.search).get("gradebook");
  if (!gradebookId) return path;
  const [pathname, query = ""] = path.split("?");
  const params = new URLSearchParams(query);
  if (!params.has("gradebook_id")) params.set("gradebook_id", gradebookId);
  return `${pathname}?${params.toString()}`;
}

async function req(path, options = {}, scopeGradebook = true) {
  const resolvedPath = scopeGradebook ? scopedPath(path) : path;
  const method = String(options.method || "GET").toUpperCase();
  const cacheable = method === "GET" && pendingDataWrites === 0 && isCacheableGet(resolvedPath);

  if (!cacheable) {
    const invalidatesCache = changesCachedData(resolvedPath, method);
    const preserveMeta = /^\/api\/(assignments|categories|courses|semesters)(?:\/|\?|$)/.test(resolvedPath);
    if (invalidatesCache) {
      pendingDataWrites += 1;
      clearResponseCache(preserveMeta);
    }
    let res;
    try {
      res = await fetch(resolvedPath, options);
    } finally {
      // Reads started while a save was in progress must not survive that save.
      if (invalidatesCache) {
        pendingDataWrites -= 1;
        clearResponseCache(preserveMeta);
      }
    }
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const body = await res.json();
        detail = body.detail || JSON.stringify(body);
      } catch {
        /* ignore */
      }
      throw new Error(detail);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  if (responseCache.has(resolvedPath)) return cloneResponse(responseCache.get(resolvedPath));
  if (inFlightGets.has(resolvedPath)) return cloneResponse(await inFlightGets.get(resolvedPath));

  const generation = cacheGeneration;
  const request = (async () => {
    const res = await fetch(resolvedPath, options);
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const body = await res.json();
        detail = body.detail || JSON.stringify(body);
      } catch {
        /* ignore */
      }
      throw new Error(detail);
    }
    return res.status === 204 ? null : res.json();
  })();
  inFlightGets.set(resolvedPath, request);
  try {
    const value = await request;
    if (generation === cacheGeneration) rememberResponse(resolvedPath, value);
    return cloneResponse(value);
  } finally {
    if (inFlightGets.get(resolvedPath) === request) inFlightGets.delete(resolvedPath);
  }
}

export const api = {
  meta: () => req("/api/meta"),
  gradebookSetupInventory: (gradebooks) =>
    req("/api/gradebook-setups/inventory", { method: "POST", headers, body: JSON.stringify({ gradebooks }) }, false),
  exportGradebookSetups: (gradebooks, includeEnteredAssignments = false) =>
    req("/api/gradebook-setups/export", {
      method: "POST",
      headers,
      body: JSON.stringify({ gradebooks, include_entered_assignments: includeEnteredAssignments }),
    }, false),
  importGradebookSetups: (payload, plan) =>
    req("/api/gradebook-setups/import", { method: "POST", headers, body: JSON.stringify({ payload, plan }) }, false),
  semesters: () => req("/api/semesters"),
  createSemester: (body) => req("/api/semesters", { method: "POST", headers, body: JSON.stringify(body) }),
  patchSemester: (id, body) => req(`/api/semesters/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) }),
  deleteSemester: (id) => req(`/api/semesters/${id}`, { method: "DELETE" }),
  addTransferCredit: (id, body) => req(`/api/semesters/${id}/transfer-credits`, { method: "POST", headers, body: JSON.stringify(body) }),
  updateTransferCredit: (id, creditId, body) => req(`/api/semesters/${id}/transfer-credits/${creditId}`, { method: "PUT", headers, body: JSON.stringify(body) }),
  deleteTransferCredit: (id, creditId) => req(`/api/semesters/${id}/transfer-credits/${creditId}`, { method: "DELETE" }),
  courses: (params = {}) => {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") q.set(k, v);
    });
    const suffix = q.toString() ? `?${q}` : "";
    return req(`/api/courses${suffix}`);
  },
  createCourse: (body) => req("/api/courses", { method: "POST", headers, body: JSON.stringify(body) }),
  course: (id) => req(`/api/courses/${id}`),
  patchCourse: (id, body) => req(`/api/courses/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) }),
  clearSemesterOverrides: (id) => req(`/api/semesters/${id}/clear-overrides`, { method: "POST" }),
  deleteCourse: (id) => req(`/api/courses/${id}`, { method: "DELETE" }),
  updateScale: (id, rows, pass_fail = null, minimum_passing_letter = null) =>
    req(`/api/courses/${id}/scale`, { method: "PUT", headers, body: JSON.stringify({ rows, pass_fail, minimum_passing_letter }) }),
  resetScale: (id, selection = {}) =>
    req(`/api/courses/${id}/scale/default`, {
      method: "POST",
      headers,
      body: JSON.stringify(typeof selection === "number" ? { scale_profile_id: selection } : selection),
    }),
  scaleProfiles: (gradebookId = null) => req(`/api/scale-profiles${gradebookId ? `?gradebook_id=${encodeURIComponent(gradebookId)}` : ""}`),
  createScaleProfile: (body = {}, gradebookId = null) =>
    req(`/api/scale-profiles${gradebookId ? `?gradebook_id=${encodeURIComponent(gradebookId)}` : ""}`, { method: "POST", headers, body: JSON.stringify(body) }),
  patchScaleProfile: (id, body, gradebookId = null) =>
    req(`/api/scale-profiles/${id}${gradebookId ? `?gradebook_id=${encodeURIComponent(gradebookId)}` : ""}`, { method: "PATCH", headers, body: JSON.stringify(body), keepalive: true }),
  deleteScaleProfile: (id) => req(`/api/scale-profiles/${id}`, { method: "DELETE" }),
  createCategory: (body) => req("/api/categories", { method: "POST", headers, body: JSON.stringify(body) }),
  patchCategory: (id, body) => req(`/api/categories/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) }),
  reorderCategories: (courseId, categoryIds) =>
    req(`/api/courses/${courseId}/categories/order`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ category_ids: categoryIds }),
    }),
  deleteCategory: (id) => req(`/api/categories/${id}`, { method: "DELETE" }),
  createAssignment: (body) => req("/api/assignments", { method: "POST", headers, body: JSON.stringify(body) }),
  patchAssignment: (id, body) => req(`/api/assignments/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) }),
  deleteAssignment: (id) => req(`/api/assignments/${id}`, { method: "DELETE" }),
  gpa: (params = {}) => {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") q.set(k, Array.isArray(v) ? (v.join(",") || "__none__") : v);
    });
    return req(`/api/gpa${q.toString() ? `?${q}` : ""}`);
  },
  appearance: () => req("/api/appearance", {}, false),
  putAppearance: (body) => req("/api/appearance", { method: "PUT", headers, body: JSON.stringify(body) }, false),
  semesterSnapshots: (id) => req(`/api/semesters/${id}/snapshots`),
  recordSemesterSnapshot: (id, gradebookId = null) => {
    const suffix = gradebookId ? `?gradebook_id=${encodeURIComponent(gradebookId)}` : "";
    return req(`/api/semesters/${id}/snapshots${suffix}`, { method: "POST" }, !gradebookId);
  },
  patchSemesterSnapshot: (semesterId, snapshotId, body) =>
    req(`/api/semesters/${semesterId}/snapshots/${snapshotId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    }),
  deleteSemesterSnapshots: (id, body) =>
    req(`/api/semesters/${id}/snapshots`, { method: "DELETE", headers, body: JSON.stringify(body) }),
  recordAllSnapshots: () => req("/api/snapshots/record-all", { method: "POST" }),
  appState: () => req("/api/app-state", {}, false),
  putAppState: (body) => req("/api/app-state", { method: "PUT", headers, body: JSON.stringify(body) }, false),
  gradePrompt: () => req("/api/grade-prompt", {}, false),
  snoozeGradePrompt: () => req("/api/grade-prompt/snooze", { method: "POST" }, false),
  updates: () => req("/api/updates"),
  applyUpdate: () => req("/api/updates/apply", { method: "POST" }),
  downloadUpdate: () => req("/api/updates/apply", { method: "POST" }),
  dismissUpdate: (body) => req("/api/updates/dismiss", { method: "POST", headers, body: JSON.stringify(body) }),
  setUpdateNotifications: (disabled) => req("/api/updates/notifications", { method: "POST", headers, body: JSON.stringify({ disabled }) }),
  uninstall: () => req("/api/uninstall", { method: "POST", headers, body: JSON.stringify({ confirmed: true }) }),
  ackUpdateStatus: () => req("/api/updates/status/ack", { method: "POST" }),
  academicYears: () => req("/api/academic-years"),
  createAcademicYear: (body) => req("/api/academic-years", { method: "POST", headers, body: JSON.stringify(body) }),
  patchAcademicYear: (id, body) => req(`/api/academic-years/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) }),
  deleteAcademicYear: (id) => req(`/api/academic-years/${id}`, { method: "DELETE" }),
  patchSettings: (body, gradebookId = null) => {
    const suffix = gradebookId ? `?gradebook_id=${encodeURIComponent(gradebookId)}` : "";
    return req(`/api/settings${suffix}`, { method: "PATCH", headers, body: JSON.stringify(body) });
  },
  createFumble: (body) => req("/api/fumbles", { method: "POST", headers, body: JSON.stringify(body) }),
  patchFumble: (id, body) => req(`/api/fumbles/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) }),
  deleteFumble: (id) => req(`/api/fumbles/${id}`, { method: "DELETE" }),
  deleteGradebookData: (gradebookId = null) => {
    const suffix = gradebookId ? `?gradebook_id=${encodeURIComponent(gradebookId)}` : "";
    return req(`/api/gradebook-data${suffix}`, { method: "DELETE" });
  },
};

class ScoreExpressionParser {
  constructor(text) {
    this.text = text;
    this.index = 0;
  }

  skipSpace() {
    while (/\s/.test(this.text[this.index] || "")) this.index += 1;
  }

  parse() {
    const value = this.expression();
    this.skipSpace();
    if (this.index !== this.text.length || !Number.isFinite(value)) throw new Error("Invalid score expression");
    return value;
  }

  expression() {
    let value = this.term();
    while (true) {
      this.skipSpace();
      const operator = this.text[this.index];
      if (operator !== "+" && operator !== "-") return value;
      this.index += 1;
      const right = this.term();
      value = operator === "+" ? value + right : value - right;
    }
  }

  term() {
    let value = this.factor();
    while (true) {
      this.skipSpace();
      const operator = this.text[this.index];
      if (operator !== "*" && operator !== "/") return value;
      this.index += 1;
      const right = this.factor();
      if (operator === "/" && right === 0) throw new Error("Invalid score expression");
      value = operator === "*" ? value * right : value / right;
    }
  }

  factor() {
    this.skipSpace();
    let sign = 1;
    if (this.text[this.index] === "+" || this.text[this.index] === "-") {
      if (this.text[this.index] === "-") sign = -1;
      this.index += 1;
    }
    this.skipSpace();
    if (this.text[this.index] === "(") {
      this.index += 1;
      const value = this.expression();
      this.skipSpace();
      if (this.text[this.index] !== ")") throw new Error("Invalid score expression");
      this.index += 1;
      return sign * value;
    }
    const match = this.text.slice(this.index).match(/^(?:\d+(?:\.\d*)?|\.\d+)/);
    if (!match) throw new Error("Invalid score expression");
    this.index += match[0].length;
    return sign * Number(match[0]);
  }
}

export function parseScoreExpression(raw) {
  const text = String(raw || "").trim();
  if (!text.startsWith("=")) return null;
  const body = text.slice(1).trim();
  if (!body) return null;
  let depth = 0;
  let slashIndex = null;
  let multipleTopLevelSlashes = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth < 0) return null;
    } else if (char === "/" && depth === 0) {
      if (slashIndex != null) {
        multipleTopLevelSlashes = true;
        continue;
      }
      slashIndex = index;
    }
  }
  if (depth !== 0) return null;
  try {
    if (slashIndex == null || multipleTopLevelSlashes) {
      return { earned: new ScoreExpressionParser(body).parse(), possible: 100 };
    }
    return {
      earned: new ScoreExpressionParser(body.slice(0, slashIndex)).parse(),
      possible: new ScoreExpressionParser(body.slice(slashIndex + 1)).parse(),
    };
  } catch {
    return null;
  }
}

export function fmtPct(n, digits = 2) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return Number(n).toFixed(digits);
}

export function fmtGpa(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return Number(n).toFixed(3);
}

const FALLBACK_GP_OPTIONS = [
  ["A+", 4.333],
  ["A", 4.0],
  ["A-", 3.667],
  ["B+", 3.333],
  ["B", 3.0],
  ["B-", 2.667],
  ["C+", 2.333],
  ["C", 2.0],
  ["C-", 1.667],
  ["D+", 1.333],
  ["D", 1.0],
  ["D-", 0.667],
  ["F", 0.0],
];

/** Letter → quality-point options for a course GP override dropdown. */
export function gpOptions(course) {
  if (course?.scale?.length) {
    return course.scale.map((row) => [row.letter, row.quality_points]);
  }
  return FALLBACK_GP_OPTIONS;
}

export function gpSelectValue(gp, options) {
  if (gp === null || gp === undefined) return "";
  if (Number(gp) === -1) return "na";
  const match = options.find(([, v]) => Math.abs(v - Number(gp)) < 1e-6);
  return match ? String(match[1]) : String(gp);
}

export function fmtScore(n) {
  if (n === null || n === undefined) return "—";
  const v = Number(n);
  if (Number.isNaN(v)) return "—";
  const rounded = Number(v.toFixed(6));
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

/** Apply the optional whole-percent rounding used by high-school overall grades. */
export function roundPercentForCalculation(value, shouldRound) {
  if (value == null || !Number.isFinite(Number(value))) return value;
  return shouldRound ? Math.round(Number(value)) : Number(value);
}

/** Round the score rate per unit to hundredths, then apply the actual units. */
export function termScore(qualityPoints, credits, targetGp = 4.0) {
  if (qualityPoints == null || credits == null || Number.isNaN(Number(qualityPoints))) return null;
  const rawRate = (Number(qualityPoints) - Number(targetGp)) * 3;
  const rate = Math.sign(rawRate) * Math.floor(Math.abs(rawRate) * 100 + 0.500000001) / 100;
  return Number((rate * Number(credits)).toFixed(9));
}

/** Letter/GPA/score from the course percent, ignoring GP override. */
export function trueGradeFromCourse(course, targetGp = 4.0) {
  if (course?.credit_mode === "pass_fail") {
    const config = course.pass_fail || {};
    const rows = (config.rows?.length ? config.rows : [{ label: config.pass_label || "S", min_percent: config.min_percent ?? 70 }, { label: config.fail_label || "U", min_percent: 0 }]).slice().sort((a, b) => Number(b.min_percent) - Number(a.min_percent));
    const automatic = course?.percent == null ? null : (rows.find((row) => Number(course.percent) >= Number(row.min_percent)) || rows.at(-1))?.label || null;
    return {
      letter: course.pass_fail_override || automatic,
      qualityPoints: null,
      score: null,
    };
  }
  const grade = gradeFromPercent(course?.percent, course?.scale, course?.grade_rounding ?? null);
  const letter = grade.letter ?? course?.natural_letter ?? null;
  const qualityPoints = grade.quality_points ?? course?.natural_quality_points ?? null;
  const score =
    course?.natural_score != null && grade.letter != null
      ? course.natural_score
      : termScore(qualityPoints, course?.credits, targetGp);
  return { letter, qualityPoints, score };
}

export function fmtDelta(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  const text = v.toFixed(1);
  return v > 0 ? `+${text}` : text;
}

export function scoreClass(n) {
  if (n === null || n === undefined) return "";
  const v = Number(n);
  if (v > 0) return "pos";
  if (v < 0) return "neg";
  return "score-zero";
}

const PALETTE_SLOT_KEYS = ["ap", "a", "am", "bp", "b", "bm", "cp", "c", "cm", "dp", "d", "dm", "f", ...Array.from({ length: 26 }, (_, i) => `extra-${i + 14}`)];
let gradePaletteMapping = new Map();

export function setGradePaletteMapping(rows, appearance) {
  const letters = (Array.isArray(rows) ? [...rows] : [])
    .sort((a, b) => Number(b.min_percent) - Number(a.min_percent))
    .map((row) => String(row.letter || "").trim());
  const custom = appearance?.gradeScale === "custom"
    || (appearance?.gradeScalePresets || []).some((preset) => preset.id === appearance?.gradeScale);
  const sequential = custom || letters.some((letter) => !/^[ABCDF][+-]?$/.test(letter));
  const selectedPreset = (appearance?.gradeScalePresets || []).find((preset) => preset.id === appearance?.gradeScale) || GRADE_SCALES.find((preset) => preset.id === appearance?.gradeScale);
  const selectedColors = appearance?.gradeScale === "custom" ? appearance?.customGradeColors : selectedPreset?.colors;
  const availableKeys = custom ? PALETTE_SLOT_KEYS.filter((key, index) => index < 13 || selectedColors?.[key]) : PALETTE_SLOT_KEYS.slice(0, 13);
  gradePaletteMapping = selectedPreset?.mode === "gradient"
    ? new Map(letters.slice(0, 500).map((letter, index) => [letter, `gradient-slot-${index + 1}`]))
    : sequential
    ? new Map(letters.slice(0, availableKeys.length).map((letter, index) => [letter, `palette-slot-${availableKeys[index]}`]))
    : new Map();
}

/** Exact letter → CSS class for the grade color scale. */
export function letterClass(letter) {
  if (!letter) return "";
  if (gradePaletteMapping.has(letter)) return gradePaletteMapping.get(letter);
  const map = {
    O: "grade-ap",
    E: "grade-a",
    P: "grade-bm",
    T: "grade-f",
    "A+": "grade-ap",
    A: "grade-a",
    "A-": "grade-am",
    "B+": "grade-bp",
    B: "grade-b",
    "B-": "grade-bm",
    "C+": "grade-cp",
    C: "grade-c",
    "C-": "grade-cm",
    "D+": "grade-dp",
    D: "grade-d",
    "D-": "grade-dm",
    S: "grade-ap",
    F: "grade-f",
    U: "grade-f",
  };
  return map[letter] || "grade-f";
}

export function passFailToneClass(percent, config = {}, scale = []) {
  if (percent == null || Number.isNaN(Number(percent))) return "";
  const rows = (config.rows?.length ? config.rows : [{ label: config.pass_label || "S", min_percent: config.min_percent ?? 70 }, { label: config.fail_label || "U", min_percent: 0 }]).slice().sort((a, b) => Number(b.min_percent) - Number(a.min_percent));
  const value = Number(percent);
  const passingFloor = Number(rows.at(-2)?.min_percent ?? rows[0]?.min_percent ?? 70);
  if (value < passingFloor) return "grade-f";
  const underlying = gradeFromPercent(value, scale);
  return letterClass(underlying.letter) || "grade-f";
}

export function passFailGradeIsFailing(course, letter = course?.letter) {
  if (course?.credit_mode !== "pass_fail" || !letter) return false;
  const config = course.pass_fail || {};
  const rows = (config.rows?.length ? config.rows : [
    { label: config.pass_label || "S", min_percent: config.min_percent ?? 70 },
    { label: config.fail_label || "U", min_percent: 0 },
  ]).slice().sort((a, b) => Number(b.min_percent) - Number(a.min_percent));
  const row = rows.find((item) => item.label === letter);
  if (row) return row.is_passing === false || row === rows.at(-1);
  return letter === (config.fail_label || "U") || letter === "U";
}

export function passFailGradeAffectsGpa(course, letter = course?.letter) {
  return course?.pass_fail?.fail_affects_gpa === true && passFailGradeIsFailing(course, letter);
}

function passFailCourseGradeClass(course, dashboard = false) {
  if (course?.credit_mode === "pass_fail") {
    const config = course.pass_fail || {};
    const rows = (config.rows?.length ? config.rows : [{ label: config.pass_label || "S", min_percent: config.min_percent ?? 70 }, { label: config.fail_label || "U", min_percent: 0 }]).slice().sort((a, b) => Number(b.min_percent) - Number(a.min_percent));
    const automaticLabel = course.percent == null
      ? null
      : (rows.find((row) => Number(course.percent) >= Number(row.min_percent)) || rows.at(-1))?.label;
    const resolvedLabel = course.pass_fail_override ?? automaticLabel ?? course.letter;
    const resolvedRow = rows.find((row) => row.label === resolvedLabel);
    if (dashboard && resolvedRow) {
      // Pass/fail settings mark the minimum passing row; every configured row
      // at or above that threshold is also passing. Map those passing rows
      // onto the course's actual letter scale so schools without A+ start at A.
      const passingFloor = Number(config.min_percent ?? rows.find((row) => row.is_passing)?.min_percent ?? rows[0]?.min_percent ?? 70);
      if (Number(resolvedRow.min_percent) >= passingFloor) {
        const passingRows = rows.filter((row) => Number(row.min_percent) >= passingFloor);
        const passingIndex = passingRows.findIndex((row) => row.label === resolvedLabel);
        const scaleRows = (course.scale || [])
          .filter((row) => row?.letter)
          .slice()
          .sort((a, b) => Number(b.quality_points) - Number(a.quality_points));
        const fallbackLetters = ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "D-"];
        return letterClass(scaleRows[passingIndex]?.letter || fallbackLetters[passingIndex] || "F");
      }
      return "grade-f";
    }
    const passingLabel = rows[0]?.label || "S";
    const failingLabel = rows.at(-1)?.label || "U";
    if (course.pass_fail_override != null && resolvedRow) {
      // An explicit pass/fail override represents the minimum percentage
      // needed for that label, so color it using the corresponding letter
      // grade instead of treating every passing override as A+.
      return passFailToneClass(Number(resolvedRow.min_percent), config, course.scale) || "grade-f";
    }
    if (resolvedLabel === passingLabel || resolvedLabel === "S") {
      return passFailToneClass(course.percent, config, course.scale) || "grade-ap";
    }
    if (resolvedLabel === failingLabel || resolvedLabel === "U") return "grade-f";
    if (resolvedRow) return passFailToneClass(Number(resolvedRow.min_percent), config, course.scale);
    return passFailToneClass(course.percent, config, course.scale);
  }
  return letterClass(course?.letter);
}

/** Course/class view grade color: natural pass/fail grades use attained percent cutoffs. */
export function courseGradeClass(course) {
  return passFailCourseGradeClass(course, false);
}

/** GPA dashboard grade color: rank passing pass/fail rows on the active letter scale. */
export function dashboardCourseGradeClass(course) {
  return passFailCourseGradeClass(course, true);
}

/** Map a percent to letter + quality points using the course scale (highest cutoff ≤ percent). */
/** Percent as the professor would round it (92.5 → 93 at 0 decimals). */
export function roundHalfUp(percent, decimals) {
  if (percent == null || decimals == null || Number.isNaN(Number(percent))) return percent;
  const factor = 10 ** Number(decimals);
  return Math.floor(Number(percent) * factor + 0.5) / factor;
}

/** Lowest raw percent that still rounds up to `cutoff`. */
export function cutoffWithRounding(cutoff, decimals) {
  if (decimals == null) return cutoff;
  return Number(cutoff) - 0.5 / 10 ** Number(decimals);
}

export function gradeFromPercent(percent, scale, rounding = null) {
  if (percent == null || Number.isNaN(Number(percent))) return { letter: null, quality_points: null };
  const value = roundHalfUp(percent, rounding);
  const rows = Array.isArray(scale) && scale.length ? scale : [];
  const eligible = rows.filter((row) => Number(row.min_percent) <= Number(value));
  if (!eligible.length) return { letter: null, quality_points: null };
  const best = eligible.reduce((a, row) =>
    Number(row.min_percent) > Number(a.min_percent) ? row : a
  );
  return { letter: best.letter, quality_points: best.quality_points };
}

/** Map a percent to a letter using the course scale (highest cutoff ≤ percent). */
export function letterFromPercent(percent, scale) {
  return gradeFromPercent(percent, scale).letter;
}

/** Weight to use when treating a category as the exam in a what-if. */
export function examCategoryWeight(cat) {
  if (!cat) return 0;
  if (cat.weight_per_item != null && cat.weight_per_item !== "") {
    const n = Number(cat.score_count) || 0;
    return Number(cat.weight_per_item) * Math.max(n, 1);
  }
  return Number(cat.weight) || 0;
}

function regularAssignmentPercents(cat) {
  const out = [];
  for (const item of cat.assignments || []) {
    if (item.is_bonus) continue;
    const pct = assignmentPercent({
      display: item.display,
      earned: item.earned,
      possible: item.possible,
      isBonus: false,
    });
    if (pct != null) out.push(pct);
  }
  return out;
}

export function replaceMinWithPercent(cat, replacement) {
  const regular = regularAssignmentPercents(cat);
  if (!regular.length) return null;
  if (replacement == null || Number.isNaN(Number(replacement))) {
    return regular.reduce((sum, n) => sum + n, 0) / regular.length;
  }
  const keep = regular.length - Math.min(Math.max(Number(cat.drop_count) || 0, 0), regular.length - 1);
  const scores = [...regular].sort((a, b) => b - a).slice(0, keep);
  const exam = Number(replacement);
  const replacements = Math.min(
    Math.max(Number(cat.replace_count ?? 0) || 0, 0),
    scores.length,
  );
  for (let index = 0; index < replacements; index += 1) {
    const lowest = Math.min(...scores);
    if (exam <= lowest) break;
    scores.splice(scores.indexOf(lowest), 1, exam);
  }
  return scores.reduce((sum, n) => sum + n, 0) / scores.length;
}

function categoryPercentWithReplacement(cat, replacement) {
  const replacementPercent = Number(replacement);
  if (!Number.isFinite(replacementPercent)) return null;

  if (cat.aggregation === "points_ratio") {
    const scored = (cat.assignments || [])
      .filter((item) => (
        !item.is_bonus
        && item.earned != null
        && Number.isFinite(Number(item.earned))
        && Number(item.possible) > 0
      ))
      .map((item) => ({
        earned: Number(item.earned),
        possible: Number(item.possible),
        percent: (100 * Number(item.earned)) / Number(item.possible),
      }));
    if (!scored.length) return null;

    const drop = Math.min(
      Math.max(Number(cat.drop_count) || 0, 0),
      Math.max(scored.length - 1, 0),
    );
    const kept = scored
      .sort((a, b) => b.percent - a.percent)
      .slice(0, scored.length - drop);
    const replacements = Math.min(
      Math.max(Number(cat.replace_count ?? 0) || 0, 0),
      kept.length,
    );
    for (let index = 0; index < replacements; index += 1) {
      const lowest = kept.reduce((best, item) => item.percent < best.percent ? item : best);
      if (replacementPercent <= lowest.percent) break;
      lowest.earned = (replacementPercent / 100) * lowest.possible;
      lowest.percent = replacementPercent;
    }

    const earned = kept.reduce((sum, item) => sum + item.earned, 0);
    const possible = kept.reduce((sum, item) => sum + item.possible, 0);
    if (!possible) return null;
    const zeroDenominatorBonus = (cat.assignments || [])
      .filter((item) => item.earned != null && Number(item.possible) === 0)
      .reduce((sum, item) => sum + Number(item.earned), 0);
    const assignmentBonus = (cat.assignments || [])
      .filter((item) => (
        item.is_bonus
        && item.bonus_type !== "category"
        && item.earned != null
        && item.possible != null
        && Number(item.possible) !== 0
      ))
      .reduce((sum, item) => sum + Number(item.earned), 0);
    const categoryBonus = (cat.assignments || [])
      .filter((item) => (
        item.is_bonus
        && item.bonus_type === "category"
        && item.earned != null
        && item.possible != null
        && Number(item.possible) !== 0
      ))
      .reduce((sum, item) => sum + Number(item.earned), 0);
    return (
      (100 * earned) / possible
      + (100 * zeroDenominatorBonus) / possible
      + (kept.length ? assignmentBonus / kept.length : 0)
      + categoryBonus
    );
  }

  const regular = regularAssignmentPercents(cat);
  if (!regular.length) return null;
  const drop = Math.min(
    Math.max(Number(cat.drop_count) || 0, 0),
    Math.max(regular.length - 1, 0),
  );
  const scores = regular.sort((a, b) => b - a).slice(0, regular.length - drop);
  const replacements = Math.min(
    Math.max(Number(cat.replace_count ?? 0) || 0, 0),
    scores.length,
  );
  for (let index = 0; index < replacements; index += 1) {
    const lowest = Math.min(...scores);
    if (replacementPercent <= lowest) break;
    scores.splice(scores.indexOf(lowest), 1, replacementPercent);
  }
  if (!scores.length) return null;
  const assignmentBonus = (cat.assignments || [])
    .filter((item) => item.is_bonus && item.bonus_type !== "category" && item.earned != null)
    .reduce((sum, item) => sum + Number(item.earned), 0);
  const categoryBonus = (cat.assignments || [])
    .filter((item) => item.is_bonus && item.bonus_type === "category" && item.earned != null)
    .reduce((sum, item) => sum + Number(item.earned), 0);
  return (scores.reduce((sum, score) => sum + score, 0) + assignmentBonus) / scores.length + categoryBonus;
}

function assignmentPossible(item) {
  const possible = Number(item?.possible);
  if (Number.isFinite(possible) && possible === 0) return 0;
  if (Number.isFinite(possible) && possible !== 0) return possible;
  return 100;
}

/** Points-based overall if the exam category scores `examPercent` (out of 100). */
function projectPointsPercentFromExam(course, examCategoryId, examPercent) {
  const examPct = Number(examPercent);
  if (!Number.isFinite(examPct)) return null;
  let earned = 0;
  let possible = 0;
  let bonus = 0;
  let anyRow = false;
  for (const cat of course.categories || []) {
    if (cat.id === examCategoryId) {
      const scored = (cat.assignments || []).filter((item) => !item.is_bonus && item.earned != null);
      const n = Math.max(scored.length, 1);
      earned += examPct * n;
      possible += 100 * n;
      anyRow = true;
      continue;
    }
    for (const item of cat.assignments || []) {
      if (item.is_bonus) {
        if (
          item.earned != null
          && (cat.include_bonus || item.possible == null || Number(item.possible) === 0)
        ) bonus += Number(item.earned);
        continue;
      }
      if (item.earned == null || !Number.isFinite(Number(item.earned))) continue;
      anyRow = true;
      earned += Number(item.earned);
      possible += assignmentPossible(item);
    }
  }
  if (!anyRow || possible === 0) return null;
  return (100 * (earned + bonus)) / possible + (Number(course.bonus_points) || 0);
}

/** Overall course percent if `examCategoryId` scores `examPercent`. */
export function projectPercentFromExam(course, examCategoryId, examPercent, weightByCatId = null) {
  if (course == null || examCategoryId == null || examPercent == null || Number.isNaN(Number(examPercent))) {
    return null;
  }
  if ((course.grading_mode || "weighted") === "points") {
    return projectPointsPercentFromExam(course, examCategoryId, examPercent);
  }
  const examPct = Number(examPercent);
  const used = [];
  const weightFor = (cat) => {
    if (weightByCatId) {
      return Number(weightByCatId[String(cat.id)] ?? weightByCatId[cat.id] ?? 0);
    }
    return Number(cat.effective_weight || examCategoryWeight(cat)) || 0;
  };
  for (const cat of course.categories || []) {
    let pct = null;
    let weight = 0;
    if (cat.id === examCategoryId) {
      pct = examPct;
      weight = weightFor(cat);
    } else if (cat.replace_with_category_id === examCategoryId) {
      pct = categoryPercentWithReplacement(cat, examPct);
      weight = weightFor(cat);
    } else if (cat.percent != null && weightFor(cat)) {
      pct = cat.percent;
      weight = weightFor(cat);
    }
    if (pct != null && weight) used.push([weight, pct]);
  }
  if (!used.length) return null;
  const wsum = used.reduce((sum, [w]) => sum + w, 0);
  if (!wsum) return null;
  return used.reduce((sum, [w, p]) => sum + w * p, 0) / wsum + (Number(course.bonus_points) || 0);
}

/** Exam percent that makes the overall course grade equal `cutoff`. */
export function examNeededForCutoff(course, examCategoryId, cutoff, weightByCatId = null) {
  const overall = (exam) => projectPercentFromExam(course, examCategoryId, exam, weightByCatId);
  const p0 = overall(0);
  const p100 = overall(100);
  if (p0 == null || p100 == null) return null;
  const p50 = overall(50);
  const linearMid = p0 + 0.5 * (p100 - p0);
  const slope = (p100 - p0) / 100;
  if (p50 != null && Math.abs(p50 - linearMid) < 1e-6) {
    if (Math.abs(slope) < 1e-15) return null;
    return (cutoff - p0) / slope;
  }
  let lo = -100;
  let hi = 300;
  const pLo = overall(lo);
  const pHi = overall(hi);
  if (pLo == null || pHi == null || Math.abs(pHi - pLo) < 1e-15) return null;
  if (pHi < cutoff || pLo >= cutoff) {
    return lo + ((cutoff - pLo) * (hi - lo)) / (pHi - pLo);
  }
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2;
    const got = overall(mid);
    if (got == null) return null;
    if (got >= cutoff) hi = mid;
    else lo = mid;
  }
  return hi;
}

export function examNeededRows(course, examCategoryId) {
  const scale = course?.scale || [];
  const options = course?.dynamic_weighting_enabled
    ? (course.dynamic_weighting?.options || []).map((option) => option.weights || {})
    : [];
  const weightSchemes = options.length ? options : [null];
  return scale
    .filter((row) => row.letter !== "F")
    .map((row) => {
      const needs = weightSchemes
        .map((weights) => examNeededForCutoff(
          course,
          examCategoryId,
          cutoffWithRounding(row.min_percent, course?.grade_rounding ?? null),
          weights
        ))
        .filter((value) => value != null && Number.isFinite(value));
      return {
        letter: row.letter,
        cutoff_percent: row.min_percent,
        quality_points: row.quality_points,
        needed: needs.length ? Math.min(...needs) : null,
      };
    });
}

export function pointsExamNeededRows(course, examPossible, examCategoryId = null) {
  const denominator = Number(examPossible);
  if (!Number.isFinite(denominator) || denominator <= 0) return [];
  let earned = 0;
  let possible = 0;
  let bonusPercent = 0;
  for (const category of course?.categories || []) {
    if (category.is_bonus_category) {
      if (!(category.assignments || []).some((item) => Number(item.possible) === 0)) {
        bonusPercent += Number(category.percent) || 0;
      }
      for (const item of category.assignments || []) {
        if (item.earned != null && Number(item.possible) === 0) earned += Number(item.earned);
      }
      continue;
    }
    // When a final-exam category is selected, the entered final score
    // replaces that category's regular assignments. Do not add the original
    // category totals as well, or the exam is counted twice.
    if (category.id === examCategoryId) {
      for (const item of category.assignments || []) {
        if (
          item.is_bonus
          && item.earned != null
          && (category.include_bonus || item.possible == null || Number(item.possible) === 0)
        ) earned += Number(item.earned);
      }
      continue;
    }
    for (const item of category.assignments || []) {
      if (item.earned == null) continue;
      if (item.is_bonus) {
        if (
          category.include_bonus
          || item.possible == null
          || Number(item.possible) === 0
        ) earned += Number(item.earned);
        continue;
      }
      earned += Number(item.earned);
      const itemPossible = Number(item.possible);
      possible += Number.isFinite(itemPossible) && itemPossible > 0 ? itemPossible : 100;
    }
  }
  if (possible <= 0 && examCategoryId == null) return [];
  return (course?.scale || [])
    .filter((row) => row.letter !== "F")
    .map((row) => {
      const cutoff = cutoffWithRounding(row.min_percent, course?.grade_rounding ?? null);
      const neededPoints = ((cutoff - bonusPercent) / 100) * (possible + denominator) - earned;
      return {
        letter: row.letter,
        cutoff_percent: row.min_percent,
        quality_points: row.quality_points,
        needed_points: neededPoints,
        needed_percent: (100 * neededPoints) / denominator,
      };
    });
}

function remainingAverageCategoryBonus(category) {
  const assignments = category.assignments || [];
  const assignmentBonus = assignments
    .filter((item) => item.is_bonus && item.bonus_type !== "category" && item.earned != null)
    .reduce((sum, item) => sum + Number(item.earned), 0);
  const categoryBonus = assignments
    .filter((item) => item.is_bonus && item.bonus_type === "category" && item.earned != null)
    .reduce((sum, item) => sum + Number(item.earned), 0);
  return { assignmentBonus, categoryBonus };
}

function remainingAverageCourseBonus(course) {
  if (course.bonus_mode === "category") {
    return (course.categories || [])
      .filter((category) => category.is_bonus_category && category.aggregation !== "points_ratio")
      .reduce((sum, category) => sum + (Number(category.percent) || 0), 0);
  }
  if (course.bonus_mode === "none" || course.bonus_mode === "static_points") return 0;
  return Number(course.bonus_points) || 0;
}

function placeholderPossible(item) {
  const explicit = Number(item?.possible);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const display = String(item?.display ?? "").trim();
  const expression = parseScoreExpression(display);
  if (expression && Number.isFinite(expression.possible) && expression.possible > 0) {
    return expression.possible;
  }
  const denominator = display.match(/^\/?\s*(-?\d+(?:\.\d+)?)\s*$/);
  return denominator && display.includes("/") && Number(denominator[1]) > 0
    ? Number(denominator[1])
    : null;
}

// Targets are displayed to two decimal places. Always round them upward so
// entering the value shown by the table reaches the intended cutoff instead
// of losing a fraction of a point to display rounding.
function roundUpGradeTarget(value, digits = 2) {
  if (!Number.isFinite(Number(value))) return value;
  const factor = 10 ** digits;
  return Math.ceil(Number(value) * factor - 1e-9) / factor;
}

function remainingProjectionItems(category, sharedPercent) {
  const regular = (category.assignments || [])
    .filter((item) => !item.is_bonus)
    .map((item) => {
      const percent = assignmentPercent({
        display: item.display,
        earned: item.earned,
        possible: item.possible,
        isBonus: false,
      });
      const possible = placeholderPossible(item) || 100;
      return {
        percent: percent == null ? Number(sharedPercent) : Number(percent),
        possible,
        earned: percent == null ? (Number(sharedPercent) / 100) * possible : Number(item.earned ?? (Number(percent) / 100) * possible),
        isPlaceholder: percent == null,
      };
    });
  // A genuinely empty category has one normalized future assignment. Its
  // denominator is immaterial when it is the only item in a ratio category.
  return regular.length
    ? regular
    : [{ percent: Number(sharedPercent), possible: 100, earned: Number(sharedPercent), isPlaceholder: true }];
}

function remainingCategoryPercent(category, categories, sharedPercent, cache = new Map(), visiting = new Set()) {
  if (cache.has(category.id)) return cache.get(category.id);
  if (visiting.has(category.id)) return null;
  visiting.add(category.id);

  let items = remainingProjectionItems(category, sharedPercent);
  const drop = Math.min(Math.max(Number(category.drop_count) || 0, 0), Math.max(items.length - 1, 0));
  items = [...items].sort((a, b) => b.percent - a.percent).slice(0, items.length - drop);

  if (category.replace_with_category_id != null) {
    const replacementCategory = categories.find((item) => item.id === category.replace_with_category_id);
    const replacement = replacementCategory
      ? remainingCategoryPercent(replacementCategory, categories, sharedPercent, cache, visiting)
      : null;
    const replaceCount = Math.min(Math.max(Number(category.replace_count) || 0, 0), items.length);
    for (let index = 0; index < replaceCount && replacement != null; index += 1) {
      const lowest = items.reduce((best, item) => item.percent < best.percent ? item : best);
      if (replacement <= lowest.percent) break;
      lowest.percent = replacement;
      lowest.earned = (replacement / 100) * lowest.possible;
    }
  }

  const assignments = category.assignments || [];
  const { assignmentBonus, categoryBonus } = remainingAverageCategoryBonus(category);
  let result = null;
  if (category.aggregation === "points_ratio") {
    const possible = items.reduce((sum, item) => sum + item.possible, 0);
    const earned = items.reduce((sum, item) => sum + item.earned, 0);
    const zeroDenominatorBonus = assignments
      .filter((item) => item.earned != null && (item.possible == null || Number(item.possible) === 0))
      .reduce((sum, item) => sum + Number(item.earned), 0);
    result = possible > 0
      ? (100 * (earned + zeroDenominatorBonus)) / possible + categoryBonus + assignmentBonus / items.length
      : null;
  } else {
    result = items.length
      ? (items.reduce((sum, item) => sum + item.percent, 0) + assignmentBonus) / items.length + categoryBonus
      : null;
  }
  visiting.delete(category.id);
  cache.set(category.id, result);
  return result;
}

function remainingProjectedPercent(course, sharedPercent, weightByCatId = null) {
  const categories = (course.categories || []).filter((category) => !category.is_bonus_category);
  const cache = new Map();
  const used = categories.map((category) => {
    const percent = remainingCategoryPercent(category, categories, sharedPercent, cache);
    const projectedItemCount = remainingProjectionItems(category, sharedPercent).length;
    const weight = weightByCatId
      ? Number(weightByCatId[String(category.id)] ?? weightByCatId[category.id] ?? 0)
      : category.weight_per_item != null
        ? Number(category.weight_per_item) * projectedItemCount
        : Number(category.weight) || 0;
    return { percent, weight };
  }).filter(({ percent, weight }) => percent != null && weight > 0);
  if (!used.length) return null;
  const totalWeight = used.reduce((sum, item) => sum + item.weight, 0);
  return used.reduce((sum, item) => sum + item.weight * item.percent, 0) / totalWeight
    + remainingAverageCourseBonus(course);
}

function remainingAverageNeededForCutoff(course, cutoff, weightByCatId = null) {
  const projected = (percent) => remainingProjectedPercent(course, percent, weightByCatId);
  const low = -100;
  const high = 300;
  const pLow = projected(low);
  const pHigh = projected(high);
  if (pLow == null || pHigh == null || Math.abs(pHigh - pLow) < 1e-12) return null;
  if (cutoff <= pLow || cutoff >= pHigh) {
    return low + ((cutoff - pLow) * (high - low)) / (pHigh - pLow);
  }
  let lo = low;
  let hi = high;
  for (let index = 0; index < 56; index += 1) {
    const mid = (lo + hi) / 2;
    const value = projected(mid);
    if (value == null) return null;
    if (value >= cutoff) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Targets for applying one shared percentage to every ungraded assignment.
 * This deliberately supports only simple fixed-weight average categories;
 * richer aggregation policies need the full course evaluator.
 */
export function remainingAverageNeeded(course) {
  const scale = course?.scale || [];
  const gradeRows = scale.filter((row) => row.letter !== "F");
  const categories = (course?.categories || []).filter((category) => !category.is_bonus_category);
  if (!categories.length) {
    return { supported: false, reason: "Add a category before calculating a remaining average.", rows: [] };
  }

  if ((course?.grading_mode || "weighted") === "points") {
    const possible = categories.reduce((sum, category) => sum + (category.assignments || [])
      .filter((item) => !item.is_bonus && assignmentPercent({
        display: item.display,
        earned: item.earned,
        possible: item.possible,
        isBonus: false,
      }) == null)
      .reduce((itemSum, item) => itemSum + (placeholderPossible(item) || 0), 0), 0);
    if (possible <= 0) {
      return {
        supported: true,
        kind: "points",
        possible: 0,
        reason: "Add an ungraded placeholder with a denominator (for example, /20) to calculate remaining points.",
        rows: gradeRows.map((row) => ({ letter: row.letter, needed_points: null })),
      };
    }
    return {
      supported: true,
      kind: "points",
      possible,
      rows: pointsExamNeededRows(course, possible).map((row) => {
        const neededPoints = roundUpGradeTarget(row.needed_points);
        return {
          ...row,
          needed_points: neededPoints,
          needed_percent: roundUpGradeTarget((100 * neededPoints) / possible),
        };
      }),
    };
  }

  const missingPointsDenominator = categories.some((category) => (
    category.aggregation === "points_ratio"
    && (category.assignments || []).some((item) => (
      !item.is_bonus
      && assignmentPercent({
        display: item.display,
        earned: item.earned,
        possible: item.possible,
        isBonus: false,
      }) == null
      && placeholderPossible(item) == null
    ))
  ));
  if (missingPointsDenominator) {
    return {
      supported: false,
      reason: "Enter a denominator for every remaining Points assignment (for example, /25) so its category target can be calculated exactly.",
      rows: [],
    };
  }

  const unknownCount = categories.reduce((sum, category) => {
    const regular = (category.assignments || []).filter((item) => !item.is_bonus);
    const missing = regular.filter((item) => assignmentPercent({
      display: item.display,
      earned: item.earned,
      possible: item.possible,
      isBonus: false,
    }) == null).length;
    return sum + (regular.length ? missing : 1);
  }, 0);
  if (unknownCount === 0) {
    return {
      supported: true,
      kind: "average",
      reason: "Add an ungraded placeholder to calculate a remaining average.",
      rows: gradeRows.map((row) => ({ letter: row.letter, needed: null })),
    };
  }
  return {
    supported: true,
    kind: "average",
    rows: gradeRows.map((row) => {
      const cutoff = cutoffWithRounding(row.min_percent, course?.grade_rounding ?? null);
      const dynamicSchemes = course?.dynamic_weighting_enabled
        ? (course.dynamic_weighting?.options || []).map((option) => option.weights || {})
        : [];
      const schemes = dynamicSchemes.length ? dynamicSchemes : [null];
      const needs = schemes
        .map((weights) => remainingAverageNeededForCutoff(course, cutoff, weights))
        .filter((value) => value != null && Number.isFinite(value));
      return {
        letter: row.letter,
        needed: needs.length ? roundUpGradeTarget(Math.min(...needs)) : null,
      };
    }),
  };
}

export function pointsPercentFromExam(course, examPossible, examEarned, examCategoryId = null) {
  const denominator = Number(examPossible);
  const earnedExam = Number(examEarned);
  if (!Number.isFinite(denominator) || denominator <= 0 || !Number.isFinite(earnedExam)) return null;
  let earned = earnedExam;
  let possible = denominator;
  let bonusPercent = 0;
  for (const category of course?.categories || []) {
    if (category.is_bonus_category) {
      if (!(category.assignments || []).some((item) => Number(item.possible) === 0)) {
        bonusPercent += Number(category.percent) || 0;
      }
      for (const item of category.assignments || []) {
        if (item.earned != null && Number(item.possible) === 0) earned += Number(item.earned);
      }
      continue;
    }
    // A selected final-exam category is represented by the entered exam
    // numerator/denominator above, so exclude its original regular scores.
    if (category.id === examCategoryId) {
      for (const item of category.assignments || []) {
        if (
          item.is_bonus
          && item.earned != null
          && (category.include_bonus || item.possible == null || Number(item.possible) === 0)
        ) earned += Number(item.earned);
      }
      continue;
    }
    for (const item of category.assignments || []) {
      if (item.earned == null) continue;
      if (item.is_bonus) {
        if (
          category.include_bonus
          || item.possible == null
          || Number(item.possible) === 0
        ) earned += Number(item.earned);
        continue;
      }
      earned += Number(item.earned);
      const itemPossible = Number(item.possible);
      possible += Number.isFinite(itemPossible) && itemPossible > 0 ? itemPossible : 100;
    }
  }
  return (100 * earned) / possible + bonusPercent;
}

export function defaultExamCategoryId(categories) {
  const eligible = (categories || []).filter((cat) => !cat.is_bonus_category);
  if (!eligible.length) return null;
  const finalNamed = eligible.find((cat) => /final/i.test(cat.name || ""));
  if (finalNamed) return finalNamed.id;
  const examNamed = eligible.find((cat) => /exam/i.test(cat.name || ""));
  if (examNamed) return examNamed.id;
  const empty = eligible.find(
    (cat) => cat.percent == null && (cat.weight || cat.weight_per_item)
  );
  if (empty) return empty.id;
  const unscored = eligible.find((cat) => cat.percent == null);
  if (unscored) return unscored.id;
  return eligible[eligible.length - 1].id;
}

/**
 * Percent for an assignment score string or earned/possible pair.
 * Returns null for empty/invalid values, or bonus points without a possible max.
 */
export function assignmentPercent({ display, earned, possible, isBonus }) {
  if (isBonus && (possible == null || possible === 0)) return null;

  if (display !== undefined && display !== null) {
    const rawDisplay = String(display).trim();
    if (rawDisplay.startsWith("=")) {
      const expression = parseScoreExpression(rawDisplay);
      if (expression && Number.isFinite(expression.earned) && Number.isFinite(expression.possible) && expression.possible !== 0) {
        return (100 * expression.earned) / expression.possible;
      }
    }
    const raw = rawDisplay.replace(/^=/, "").trim();
    if (!raw) return null;
    const ratio = raw.match(/^(-?\d+(?:\.\d+)?)\s*[/,]\s*(-?\d+(?:\.\d+)?)$/);
    if (ratio) {
      const e = Number(ratio[1]);
      const p = Number(ratio[2]);
      if (!Number.isFinite(e) || !Number.isFinite(p) || p === 0) return null;
      return (100 * e) / p;
    }
    const alone = Number(raw);
    if (!Number.isFinite(alone)) return null;
    return alone;
  }

  if (earned == null || !Number.isFinite(Number(earned))) return null;
  if (possible != null && Number(possible) !== 0) {
    return (100 * Number(earned)) / Number(possible);
  }
  return Number(earned);
}
