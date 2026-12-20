import { useEffect, useRef, useState } from "react";
import { api, fmtGpa, letterClass, scoreClass, termScore } from "./api.js";

const count = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;

const fmtGuessCount = (value) => {
  if (value == null || value === "") return "";
  if (typeof value === "string" && value.trim().endsWith(".")) return value.replace(/^(-?)0\./, "$1.");
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toFixed(3)).toString().replace(/^(-?)0\./, "$1.") : "";
};

const makeId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const newClass = () => ({ id: makeId(), label: "", credits: "", letter: "", weight_tag: "unweighted" });

export function summarizeGuessGroup(group, data) {
  const scale = new Map((data.default_scale || []).map((row) => [row.letter, row.quality_points]));
  const cap = data.gpa_cap == null ? Infinity : Number(data.gpa_cap);
  const boosts = new Map((data.gpa_weight_tags || []).map((tag) => [tag.id, Number(tag.boost) || 0]));
  let credits = 0;
  let units = 0;
  let points = 0;
  let weightedPoints = 0;
  let score = 0;
  for (const row of group.classes || []) {
    const rowCredits = count(row.credits);
    credits += rowCredits;
    const gp = scale.get(row.letter);
    if (!rowCredits || gp == null) continue;
    const rowUnits = data.gpa_basis === "classes" ? 1 : rowCredits;
    units += rowUnits;
    points += rowUnits * gp;
    weightedPoints += rowUnits * (Math.min(gp, cap) + (boosts.get(row.weight_tag) || 0));
    score += termScore(gp, rowUnits, data.target_gp) || 0;
  }
  return {
    credits,
    score: units ? Number(score.toFixed(9)) : null,
    gpa: units ? Math.min(points / units, cap) : null,
    wgpa: units ? weightedPoints / units : null,
  };
}

export function serializeGuessPlan(plan) {
  const grid = {};
  for (const [key, letters] of Object.entries(plan.grid || {})) {
    if (key === "weighted") {
      grid.weighted = Object.fromEntries(Object.entries(letters || {}).map(([tag, values]) => [
        tag, Object.fromEntries(Object.entries(values || {}).map(([letter, value]) => [letter, count(value)])),
      ]));
    } else if (count(key)) {
      grid[key] = Object.fromEntries(Object.entries(letters || {}).map(([letter, value]) => [letter, count(value)]));
    }
  }
  return {
    ...grid,
    mode: plan.mode,
    class_groups: plan.groups.map((group) => ({
      ...group,
      classes: group.classes.map((row) => ({
        ...row,
        credits: row.credits === "" || row.credits == null ? null : count(row.credits),
      })),
    })),
  };
}

function readPlan(futureGuess) {
  return {
    mode: futureGuess?.mode === "class" ? "class" : "credit",
    grid: futureGuess?.grid || {},
    groups: futureGuess?.class_groups || [],
  };
}

function creditValue(grid, letter, classBasis) {
  const entries = Object.entries(grid).filter(([key]) => count(key) > 0);
  if (entries.length === 1 && entries[0][0] === "1") return entries[0][1]?.[letter] ?? "";
  return entries.reduce((sum, [key, values]) => sum + (classBasis ? 1 : Number(key)) * count(values?.[letter]), 0) || "";
}

function weightedValue(grid, tagId, letter, classBasis) {
  if (grid.weighted) return grid.weighted?.[tagId]?.[letter] ?? "";
  return tagId === "unweighted" ? creditValue(grid, letter, classBasis) : "";
}

function CreditGuess({ grid, letters, weights, creditTerms, classBasis, editGrid, clear, flush }) {
  const [showAll, setShowAll] = useState(false);
  const weighted = weights.length > 1;
  const value = (letter) => weighted
    ? weights.reduce((sum, tag) => sum + count(weightedValue(grid, tag.id, letter, classBasis)), 0)
    : creditValue(grid, letter, classBasis);
  const total = letters.reduce((sum, letter) => sum + count(value(letter)), 0);
  const visible = showAll ? letters : letters.filter((letter, index) => index < 6 || count(value(letter)));

  function setValue(tagId, letter, nextValue) {
    if (weighted) {
      const initial = grid.weighted || { unweighted: Object.fromEntries(letters.map((l) => [l, creditValue(grid, l, classBasis)])) };
      editGrid({ ...grid, weighted: { ...initial, [tagId]: { ...(initial[tagId] || {}), [letter]: nextValue } } });
    } else {
      // Normalize legacy credit-load rows without losing any other letter guesses.
      const next = { ...grid };
      for (const key of Object.keys(next)) if (count(key)) delete next[key];
      next["1"] = Object.fromEntries(letters.map((l) => [l, creditValue(grid, l, classBasis)]));
      next["1"][letter] = nextValue;
      editGrid(next);
    }
  }

  const cell = (letter, tag = null) => {
    const current = tag ? weightedValue(grid, tag.id, letter, classBasis) : creditValue(grid, letter, classBasis);
    return (
      <input
        className={`input guess-cell ${count(current) ? "filled" : ""}`}
        type="number" inputMode="decimal" min="0" step="any" placeholder="0"
        aria-label={`${letter} ${tag?.label || creditTerms.plural}`}
        value={current ?? ""}
        onChange={(e) => setValue(tag?.id, letter, e.target.value)}
        onBlur={flush}
      />
    );
  };

  return <>
    <div className="guess-toolbar">
      <div className="row">
        {letters.length > visible.length || showAll ? (
          <button className="btn small" type="button" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show top letters" : "Show all letters"}
          </button>
        ) : null}
        <button className="btn small" type="button" disabled={!total} onClick={clear}>Clear</button>
      </div>
    </div>
    <div className="table-wrap">
      <table className={`guess-grid ${weighted ? "guess-grid-weighted" : ""}`}>
        <thead><tr><th>Letter</th>{weighted ? weights.map((tag) => <th key={tag.id}>{tag.label}</th>) : <th>{creditTerms.label}</th>}</tr></thead>
        <tbody>{visible.map((letter) => (
          <tr key={letter} className={count(value(letter)) ? "has-plan" : ""}>
            <td><span className={`letter ${letterClass(letter)}`}>{letter}</span></td>
            {weighted ? weights.map((tag) => <td key={tag.id}>{cell(letter, tag)}</td>) : <td>{cell(letter)}</td>}
          </tr>
        ))}</tbody>
      </table>
    </div>
  </>;
}

function ClassGuess({ groups, data, letters, creditLabel, weights, showScore, editGroups, flush, SignedValue }) {
  const gradePoints = new Map((data.default_scale || []).map((row) => [row.letter, row.quality_points]));
  const weighted = weights.length > 1;
  const updateGroup = (id, update, debounce = false) => editGroups((previous) => previous.map((group) => group.id === id ? update(group) : group), debounce);
  const updateRow = (groupId, rowId, update, debounce = false) => updateGroup(groupId, (group) => ({
    ...group, classes: group.classes.map((row) => row.id === rowId ? { ...row, ...update } : row),
  }), debounce);
  const addGroup = () => editGroups((previous) => [...previous, {
    id: makeId(), label: `Group ${previous.length + 1}`, collapsed: false, classes: [newClass()],
  }]);
  return <div className="class-guess-list">
    {!groups.length && <div className="empty class-guess-empty">Add a group to start planning classes.</div>}
    {groups.map((group, groupIndex) => {
      const label = group.label || `Group ${groupIndex + 1}`;
      const summary = summarizeGuessGroup(group, data);
      return <section className="class-guess-group" key={group.id}>
        <div className="class-guess-group-head">
          <button className={`btn small class-guess-collapse ${group.collapsed ? "" : "expanded"}`} type="button"
            aria-label={`${group.collapsed ? "Expand" : "Collapse"} ${label}`} aria-expanded={!group.collapsed}
            onClick={() => updateGroup(group.id, (current) => ({ ...current, collapsed: !current.collapsed }))}>
            <span aria-hidden="true">›</span>
          </button>
          <input className="input class-guess-group-label" type="text" placeholder={`Group ${groupIndex + 1}`}
            aria-label={`Group ${groupIndex + 1} label`} value={group.label}
            onChange={(e) => updateGroup(group.id, (current) => ({ ...current, label: e.target.value }), true)} onBlur={flush} />
          <div className="class-guess-group-metrics">
            {showScore ? <span className="class-guess-group-metric"><span>Score</span><b className={`mono ${scoreClass(summary.score)}`}><SignedValue value={summary.score} compact /></b></span> : null}
            <span className="class-guess-group-metric"><span>{creditLabel}</span><b className="mono">{fmtGuessCount(summary.credits)}</b></span>
            <span className="class-guess-group-metric"><span>GPA</span><b className="mono">{fmtGpa(summary.gpa)}</b></span>
            {weighted ? <span className="class-guess-group-metric"><span>WGPA</span><b className="mono">{fmtGpa(summary.wgpa)}</b></span> : null}
          </div>
          <button className="btn small danger class-guess-remove" type="button" aria-label={`Remove group ${label}`} title={`Remove group ${label}`}
            onClick={() => editGroups((previous) => previous.filter((item) => item.id !== group.id))}>×</button>
        </div>
        {!group.collapsed && <div className="class-guess-group-body">
          <div className="table-wrap">
            <table className={`class-guess-table ${weighted ? "has-weights" : ""}`}>
              <thead><tr><th>Class</th><th>{creditLabel}</th><th>Guessed grade</th>{weighted ? <th>Weight</th> : null}<th><span className="class-guess-sr">Remove</span></th></tr></thead>
              <tbody>{group.classes.map((row, rowIndex) => {
                const rowLabel = row.label || `class ${rowIndex + 1}`;
                return <tr key={row.id}>
                  <td><input className="input class-guess-name" type="text" placeholder="Class name" aria-label={`${label} class ${rowIndex + 1} name`} value={row.label}
                    onChange={(e) => updateRow(group.id, row.id, { label: e.target.value }, true)} onBlur={flush} /></td>
                  <td><input className="input class-guess-credits" type="number" min="0" step="any" inputMode="decimal" placeholder="0" aria-label={`${label} ${rowLabel} ${creditLabel}`} value={row.credits ?? ""}
                    onChange={(e) => updateRow(group.id, row.id, { credits: e.target.value }, true)} onBlur={flush} /></td>
                  <td><select className={`select letter-select class-guess-grade ${letterClass(row.letter)}`} aria-label={`${label} ${rowLabel} guessed grade`} value={row.letter}
                    onChange={(e) => updateRow(group.id, row.id, { letter: e.target.value })}>
                    <option value="">—</option>
                    {row.letter && !gradePoints.has(row.letter) ? <option value={row.letter} disabled>{row.letter} (unavailable)</option> : null}
                    {letters.map((letter) => <option key={letter} value={letter} className={letterClass(letter)}>{letter} ({fmtGpa(gradePoints.get(letter))})</option>)}
                  </select></td>
                  {weighted ? <td><select className="select class-guess-weight" aria-label={`${label} ${rowLabel} GPA weight`} value={row.weight_tag || "unweighted"}
                    onChange={(e) => updateRow(group.id, row.id, { weight_tag: e.target.value })}>
                    {weights.map((tag) => <option key={tag.id} value={tag.id}>{tag.label}</option>)}
                  </select></td> : null}
                  <td><button className="btn small danger class-guess-remove" type="button" aria-label={`Remove ${rowLabel} from ${label}`} title={`Remove ${rowLabel}`}
                    onClick={() => updateGroup(group.id, (current) => ({ ...current, classes: current.classes.filter((item) => item.id !== row.id) }))}>×</button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <button className="btn small class-guess-add" type="button" onClick={() => updateGroup(group.id, (current) => ({ ...current, classes: [...current.classes, newClass()] }))}>+ Add class</button>
        </div>}
      </section>;
    })}
    <div className="guess-toolbar class-guess-group-toolbar">
      <button className="btn small" type="button" onClick={addGroup}>+ Add group</button>
    </div>
  </div>;
}

export default function FutureGuessPanel({ data, gradebookId, letters, creditTerms, highSchoolMode, weightedGpa, showScore, apply, SignedValue }) {
  const [plan, setPlan] = useState(() => readPlan(data.future_guess));
  const [saveState, setSaveState] = useState("");
  const planRef = useRef(plan);
  const saveChain = useRef(Promise.resolve());
  const revision = useRef(0);
  const queuedRevision = useRef(0);
  const saveTimer = useRef(null);
  const mounted = useRef(true);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const classSupported = Array.isArray(data.future_guess?.class_groups);
  const weights = weightedGpa ? (data.gpa_weight_tags || []).map((tag) => ({ ...tag, label: tag.id === "unweighted" ? "CP" : tag.name })) : [];
  const creditLabel = highSchoolMode ? "Units" : creditTerms.label;
  const mode = classSupported ? plan.mode : "credit";

  function enqueueSave(force = false) {
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const currentRevision = revision.current;
    if (!force && queuedRevision.current === currentRevision) return;
    queuedRevision.current = currentRevision;
    const payload = serializeGuessPlan(planRef.current);
    if (!classSupported) { delete payload.mode; delete payload.class_groups; }
    if (mounted.current) setSaveState("");
    saveChain.current = saveChain.current.catch(() => {}).then(async () => {
      await api.patchSettings({ future_guess: payload }, gradebookId === "default" ? null : gradebookId);
      if (mounted.current && revision.current === currentRevision) {
        await applyRef.current();
        if (mounted.current && revision.current === currentRevision) setSaveState("");
      }
    }).catch((error) => {
      console.error("Could not save future guesses", error);
      if (mounted.current && revision.current === currentRevision) setSaveState("error");
    });
  }

  function editPlan(update, debounce = false) {
    const next = update(planRef.current);
    planRef.current = next;
    revision.current += 1;
    setPlan(next);
    setSaveState("");
    clearTimeout(saveTimer.current);
    if (debounce) saveTimer.current = setTimeout(enqueueSave, 400);
    else enqueueSave();
  }

  function flush() {
    if (saveTimer.current != null) enqueueSave();
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (saveTimer.current != null) enqueueSave();
    };
  }, []);

  const summary = (mode === "class" ? data.future_guess.class_summary : data.future_guess.credit_summary) || data.future_guess;
  return <section className="panel term-accordion future-guess-panel" style={{ marginTop: 16 }}>
    <div className="term-accordion-head future-guess-head">
      <div>
        <h2 className="term-accordion-title">Future guess</h2>
        <p className="term-accordion-meta">{mode === "class" ? "Plan individual classes in groups." : highSchoolMode ? "Enter as units, so a full year class is 1, half year class .5, etc." : `How many remaining courses at each letter and ${creditTerms.singular} load.`}</p>
      </div>
      <div className="row future-guess-modes" role="group" aria-label="Future guess mode">
        <button className={`btn small ${mode === "class" ? "primary" : ""}`} type="button" aria-pressed={mode === "class"} disabled={!classSupported}
          title={!classSupported ? "Restart the backend to enable Class Guess" : undefined} onClick={() => editPlan((previous) => ({ ...previous, mode: "class" }))}>Class Guess</button>
        <button className={`btn small ${mode === "credit" ? "primary" : ""}`} type="button" aria-pressed={mode === "credit"}
          onClick={() => editPlan((previous) => ({ ...previous, mode: "credit" }))}>Credit Guess</button>
      </div>
    </div>
    <div className="guess-body">
      {mode === "class" ? <ClassGuess groups={plan.groups} data={data} letters={letters} creditLabel={creditLabel} weights={weights} showScore={showScore}
        editGroups={(update, debounce) => editPlan((previous) => ({ ...previous, groups: update(previous.groups) }), debounce)} flush={flush} SignedValue={SignedValue} />
        : <CreditGuess grid={plan.grid} letters={letters} creditTerms={creditTerms} weights={weights} classBasis={data.gpa_basis === "classes"}
          editGrid={(grid) => editPlan((previous) => ({ ...previous, grid }), true)} clear={() => editPlan((previous) => ({ ...previous, grid: {} }))} flush={flush} />}
      {!classSupported ? <p className="muted class-guess-notice">Restart the backend to enable Class Guess.</p> : null}
      {saveState === "error" ? <div className="class-guess-notice row" role="alert"><span>Could not save guesses.</span><button className="btn small" type="button" onClick={() => enqueueSave(true)}>Retry</button></div> : null}
      <div className="fumble-adjusted future-guess-adjusted">
        <div className="fumble-adjusted-grid with-score-delta">
          <div /><div className="fumble-adjusted-heading">Actual</div><div className="fumble-adjusted-heading">Δ</div><div className="fumble-adjusted-heading">Adjusted</div>
          {showScore ? <>
            <div className="fumble-adjusted-row-label">Score</div>
            <div className="mono"><SignedValue value={data.overall_score} /></div>
            <div className={`mono ${scoreClass(summary.delta_score)}`}><SignedValue value={summary.delta_score} compact /></div>
            <div className={`mono ${scoreClass(summary.adjusted_score)}`}><SignedValue value={summary.adjusted_score} /></div>
          </> : null}
          <div className="fumble-adjusted-row-label">{data.gpa_basis === "classes" && mode === "class" ? "Classes" : creditLabel}</div>
          <div className="mono">{fmtGuessCount(data.gpa_credits)}</div>
          <div className="mono">{count(summary.extra_credits) ? fmtGuessCount(summary.extra_credits) : "-"}</div>
          <div className="mono">{summary.adjusted_credits == null ? "-" : fmtGuessCount(summary.adjusted_credits)}</div>
          <div className="fumble-adjusted-row-label">GPA</div>
          <div className="mono">{fmtGpa(data.overall_gpa)}</div><div /><div className="mono">{fmtGpa(summary.adjusted_gpa)}</div>
          {weightedGpa && data.weighted_overall_gpa != null ? <>
            <div className="fumble-adjusted-row-label">WGPA</div><div className="mono">{fmtGpa(data.weighted_overall_gpa)}</div><div /><div className="mono">{fmtGpa(summary.adjusted_wgpa)}</div>
          </> : null}
        </div>
      </div>
    </div>
  </section>;
}
