import CrystalBall from "./CrystalBall.svg";
import { previewCourse } from "./speculation.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api, courseGradeClass, fmtGpa, fmtPct, fmtScore, gradeFromPercent, gpOptions, gpSelectValue, letterClass, roundPercentForCalculation, scoreClass, termScore } from "./api";
import { Tooltip, useCreditTerms, useShowScore } from "./creditLabel.jsx";
import ExamImpactTable, { ExamImpactStats } from "./ExamImpact.jsx";
import { useToasts } from "./notifications.jsx";
import SemesterProgressChart from "./SemesterProgressChart.jsx";
import { SEASONS } from "./seasons.js";
import { buildCourseDisplayCodes } from "./courseNames.js";
import { FlagSummaryButton, flaggedAssignmentsForSemester } from "./flags.jsx";

const DEFAULT_HIGH_SCHOOL_TERMS = [
  { id: "fall", name: "Fall", season: "fall" },
  { id: "spring", name: "Spring", season: "spring" },
];

const SORTS = [
  ["code", "Class"],
  ["percent", "Percent"],
  ["credits", "Credits"],
  ["letter", "Letter"],
  ["gpa", "GP"],
  ["score", "Score"],
];

const GRADE_SORT_KEYS = new Set(["letter", "gpa"]);

function apiSortKey(sort) {
  return GRADE_SORT_KEYS.has(sort) ? "gpa" : sort;
}

function isGradeSort(sort) {
  return GRADE_SORT_KEYS.has(sort);
}

function overrideGradeClass(value, options) {
  if (value === "" || value === "na" || value == null) return "";
  const match = options.find(([, gp]) => String(gp) === String(value));
  return match ? letterClass(match[0]) : "";
}

function normalizedName(value) {
  return String(value || "").trim().toLocaleLowerCase();
}

function isNeutralWeightedGp(course, gpValue, wgpaValue) {
  const gp = gpValue ?? course?.base_quality_points ?? course?.natural_quality_points ?? course?.quality_points;
  const wgpa = wgpaValue ?? course?.quality_points;
  return String(course?.gpa_weight_tag || "unweighted") === "unweighted"
    && course?.gp_override !== -1
    && Number.isFinite(Number(gp))
    && Number.isFinite(Number(wgpa))
    && Math.abs(Number(gp) - Number(wgpa)) < 1e-9;
}

function weightedQualityPoints(course, highSchool = false) {
  if (course?.quality_points == null) return null;
  const qualityPoints = Number(course.quality_points);
  if (!Number.isFinite(qualityPoints)) return null;
  return highSchool ? qualityPoints : qualityPoints + (Number(course.gpa_weight_boost) || 0);
}

function cappedWeightedQualityPoints(course, highSchool, cap) {
  const weighted = Number(weightedQualityPoints(course, highSchool));
  if (!Number.isFinite(weighted)) return weighted;
  const boost = Number(course?.gpa_weight_boost) || 0;
  const base = weighted - boost;
  return Number.isFinite(cap) ? Math.min(base, cap) + boost : weighted;
}

const RESERVED_TERM_NAMES = new Set(["settings", "overall"]);

function hsAcademicYearKey(semester) {
  const year = Number(semester?.year) || new Date().getFullYear();
  return ["spring", "summer"].includes(String(semester?.season || "").toLowerCase()) ? year - 1 : year;
}

function normalizeHighSchoolTerms(value, semesters = []) {
  const hasConfiguredTerms = Array.isArray(value) && value.length;
  const source = hasConfiguredTerms ? value : DEFAULT_HIGH_SCHOOL_TERMS;
  const seen = new Set();
  const normalized = source.map((term, index) => {
    const season = String(term?.season || term?.id || "").toLowerCase();
    const id = String(term?.id || season || `term-${index}`).trim();
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const rawName = String(term?.name || season || "").trim();
    const name = /^term-\d+$/i.test(rawName) ? `Term ${index + 1}` : rawName || `Term ${index + 1}`;
    return { id, season, name };
  }).filter(Boolean);
  const existingSeasons = new Set(normalized.map((term) => term.season));
  for (const semester of (hasConfiguredTerms ? [] : semesters)) {
    const season = String(semester.season || "").toLowerCase();
    if (!existingSeasons.has(season)) {
      normalized.push({ id: season, season, name: season.charAt(0).toUpperCase() + season.slice(1) });
      existingSeasons.add(season);
    }
  }
  return normalized.length ? normalized : DEFAULT_HIGH_SCHOOL_TERMS;
}

function HighSchoolEditModeToggle({ value, onChange, weightedGpa, ariaLabel = "Edit mode" }) {
  return (
    <div className="view-toggle" role="group" aria-label={ariaLabel}>
      <button className={`btn small ${value === "classes" ? "primary" : ""}`} type="button" aria-pressed={value === "classes"} onClick={() => onChange("classes")}>Edit Classes</button>
      <button className={`btn small ${value === "termWeights" ? "primary" : ""}`} type="button" aria-pressed={value === "termWeights"} onClick={() => onChange("termWeights")}>Edit Term Weights</button>
      {weightedGpa ? <button className={`btn small ${value === "classWeights" ? "primary" : ""}`} type="button" aria-pressed={value === "classWeights"} onClick={() => onChange("classWeights")}>Edit Class Weight</button> : null}
    </div>
  );
}

function SpeculationChanges({ courses, savedCourses, scenarios, gradebookId, colorAssignmentGrades }) {
  const changed = courses.filter((course) => course.scenarioEdited);
  if (!changed.length) return null;
  const nameWidth = Math.min(30, Math.max(15, ...changed.flatMap((course) => [String(course.display_code || course.code || "").length, ...(scenarios[course.id]?.projection?.changes || []).map((change) => String(change.name || "").length)])));
  const hasPointsChanges = changed.some((course) => (scenarios[course.id]?.projection?.changes || []).some((change) => change.pointsBased));
  const categoryWidth = Math.min(14, Math.max(0, ...changed.flatMap((course) => (scenarios[course.id]?.projection?.changes || []).map((change) => String(change.category || "").length))));
  const grade = (course, markOverride = false) => `${course.percent == null ? "—" : `${fmtPct(course.percent)}%`} (${course.letter || "—"})${markOverride && (course.gp_override != null || course.pass_fail_override != null) ? "*" : ""}`;
  const overrideGrade = (course) => {
    const points = course.gp_override === -1 ? null : course.base_quality_points ?? course.quality_points;
    return points == null ? course.letter || "—" : `${course.letter || "—"} (${fmtGpa(points)})`;
  };
  return <div className="stat speculation-changes-card" tabIndex={0} aria-describedby="speculation-changes-details">
    <div className="label">Speculations</div>
    <span className="speculation-changes-dots" aria-hidden="true"><i /><i /><i /></span>
    <span className="speculation-icon speculation-changes-icon" style={{ "--speculation-icon-url": `url("${CrystalBall}")` }} aria-hidden="true" />
    <div className="flag-summary-popover speculation-changes-popover" id="speculation-changes-details" role="tooltip" style={{ "--speculation-name-width": `${nameWidth}ch`, "--speculation-category-width": `${categoryWidth}ch`, "--speculation-grade-width": hasPointsChanges ? "168px" : "112px" }}>
      <div className="speculation-changes-header"><span>Class / Assignment</span><span>Old grade</span><span></span><span>New grade</span><span>Δ Score</span></div>
      {changed.map((course) => {
        const original = savedCourses.find((item) => String(item.id) === String(course.id));
        if (!original) return null;
        const scenario = scenarios[course.id] || {};
        const assignmentScore = (value, percent, pointsBased) => <> {value}{pointsBased && value !== "—" && percent != null && Number.isFinite(Number(percent)) ? ` = ${Number(percent).toFixed(1)}%` : ""}</>;
        const assignmentTone = (percent) => colorAssignmentGrades && percent != null ? letterClass(gradeFromPercent(percent, original.scale).letter) : "";
        const delta = course.score == null || original.score == null ? null : Number(course.score) - Number(original.score);
        return <section className="speculation-changes-group" key={course.id}>
          <div className="speculation-changes-course"><Link to={`/courses/${course.id}?gradebook=${encodeURIComponent(gradebookId)}`}>{course.display_code || course.code}</Link><span className={courseGradeClass(original)}>{grade(original)}</span><span aria-hidden="true">→</span><span className={courseGradeClass(course)}>{grade(course, true)}</span><span className={scoreClass(delta)}>{fmtScore(delta)}</span></div>
          {Object.prototype.hasOwnProperty.call(scenario, "override") && !scenario.overrideUnchanged ? <div className="speculation-changes-assignment"><span>Grade override</span><span className={colorAssignmentGrades ? letterClass(original.letter) : ""}>{overrideGrade(original)}</span><span aria-hidden="true">→</span><span className={colorAssignmentGrades ? letterClass(course.letter) : ""}>{overrideGrade(course)}</span><span></span></div> : null}
          {scenario.projection?.cutoffChanges ? <div className="speculation-changes-assignment"><Link to={`/courses/${course.id}?gradebook=${encodeURIComponent(gradebookId)}`}>Grade cutoffs</Link><span></span><span></span><span>Changed</span><span></span></div> : null}
          {(scenario.projection?.changes || []).map((change, index, changes) => <div className="speculation-changes-assignment" key={`${change.name}-${index}`}><Link to={`/courses/${course.id}?gradebook=${encodeURIComponent(gradebookId)}#assignment-${change.assignmentId}`}>{change.category ? <><span className="speculation-category-name">{changes[index - 1]?.category === change.category ? "" : change.category}</span><span className="speculation-assignment-name">/ {change.assignment}</span></> : change.name}</Link><span className={`${assignmentTone(change.oldPercent)} ${change.oldScore === "—" ? "speculation-empty-score" : ""}`}>{assignmentScore(change.oldScore, change.oldPercent, change.pointsBased)}</span><span aria-hidden="true">→</span><span className={`${assignmentTone(change.newPercent)} ${change.newScore === "—" ? "speculation-empty-score" : ""}`}>{assignmentScore(change.newScore, change.newPercent, change.pointsBased)}</span><span></span></div>)}
        </section>;
      })}
    </div>
  </div>;
}

function TransferCreditRow({ item, semesterId, onChange, onError, onRemove, classLabels, courseLabels, onAppearanceChange }) {
  const [draft, setDraft] = useState(item);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({});
  const [notePosition, setNotePosition] = useState(null);
  const menuRef = useRef(null);
  const buttonRef = useRef(null);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (event) => { if (!menuRef.current?.contains(event.target) && !buttonRef.current?.contains(event.target)) setMenuOpen(false); };
    const escape = (event) => { if (event.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape); };
  }, [menuOpen]);
  useEffect(() => setDraft(item), [item]);
  async function save() {
    if (!draft.name.trim() || !Number.isFinite(Number(draft.credits)) || Number(draft.credits) <= 0) {
      setDraft(item); onError("Enter a class name and a positive number of credits."); return;
    }
    if (draft.name === item.name && Number(draft.credits) === item.credits && draft.note === item.note) return;
    try { await api.updateTransferCredit(semesterId, item.id, { ...draft, credits: Number(draft.credits) }); onError(""); await onChange(); }
    catch (err) { setDraft(item); onError(err.message); }
  }
  return <tr><td><input className="transfer-row-input" aria-label="Class name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} onBlur={save} /></td>
    <td className="mono"><input className="transfer-row-input mono" aria-label="Credits" type="number" min="0" step="any" value={draft.credits} onChange={(event) => setDraft({ ...draft, credits: event.target.value })} onBlur={save} /></td>
    <td className="transfer-note-cell" onMouseEnter={(event) => { const cell = event.currentTarget; const input = cell.querySelector(".transfer-note-input"); if (draft.note && input && input.scrollWidth > input.clientWidth && !cell.contains(document.activeElement)) { const rect = cell.getBoundingClientRect(); setNotePosition({ top: rect.top, left: rect.left, width: rect.width }); } }} onMouseLeave={() => setNotePosition(null)}>
      <input className="transfer-row-input transfer-note-input" aria-label="Note" value={draft.note} onFocus={() => setNotePosition(null)} onChange={(event) => setDraft({ ...draft, note: event.target.value })} onBlur={save} />
      {notePosition && draft.note ? createPortal(<div className="transfer-note-popover" role="tooltip" style={notePosition}>{draft.note}</div>, document.body) : null}
    </td>
    <td className="transfer-row-actions"><button ref={buttonRef} className="btn small kebab-btn" type="button" aria-label={`Options for ${item.name}`} aria-expanded={menuOpen} onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setMenuPosition({ top: Math.min(rect.bottom + 4, window.innerHeight - 110), left: Math.max(8, rect.right - 190) }); setMenuOpen(!menuOpen); }}>⋮</button>{menuOpen ? createPortal(<div ref={menuRef} className="kebab-menu" role="menu" style={menuPosition}>{classLabels.length ? <ClassLabelPicker course={{ code: item.name }} classLabels={classLabels} selectedLabels={courseLabels?.[`transfer:${item.id}`] || []} onLabelsChange={(labelIds) => onAppearanceChange?.((appearance) => ({ ...appearance, courseLabels: { ...(appearance.courseLabels || {}), [`transfer:${item.id}`]: labelIds } }))} /> : null}<button className="kebab-item danger" role="menuitem" type="button" onClick={() => { setMenuOpen(false); onRemove(item.id); }}>Remove from term</button></div>, document.body) : null}</td></tr>;
}

function TransferSemester({ semester, onChange, classType, classLabels, courseLabels, onAppearanceChange, transferDashboard = {} }) {
  const navigate = useNavigate();
  const { push, warning } = useToasts();
  const creditTerms = useCreditTerms();
  const [name, setName] = useState("");
  const [department, setDepartment] = useState("");
  const [courseNumber, setCourseNumber] = useState("");
  const [credits, setCredits] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [validation, setValidation] = useState({ fields: [], attempt: 0 });
  const validCredits = credits.trim().length > 0 && Number.isFinite(Number(credits)) && Number(credits) > 0;
  const canAdd = (classType === "named" ? Boolean(name.trim()) : Boolean(department.trim() && courseNumber.trim())) && validCredits;
  const [sort, setSort] = useState("name");
  const [descending, setDescending] = useState(false);
  const items = [...(semester.transfer_credits || [])].sort((a, b) => {
    const result = sort === "credits" ? a.credits - b.credits : String(a[sort] || "").localeCompare(String(b[sort] || ""));
    return descending ? -result : result;
  });
  function sortBy(column) { if (sort === column) setDescending(!descending); else { setSort(column); setDescending(false); } }
  async function add(event) {
    event.preventDefault();
    if (!canAdd) {
      const fields = classType === "named" ? [!name.trim() && "name", !validCredits && "credits"] : [!department.trim() && "department", !courseNumber.trim() && "number", !validCredits && "credits"];
      setValidation((previous) => ({ fields: fields.filter(Boolean), attempt: previous.attempt + 1 }));
      setError(classType === "named" ? "Enter a course name and a positive number of credits." : "Enter a course, code, and a positive number of credits.");
      return;
    }
    setBusy(true);
    try {
      const className = classType === "named" ? name.trim() : `${department.trim()} ${courseNumber.trim()}`.toUpperCase();
      await api.addTransferCredit(semester.id, { name: className, credits: Number(credits), note: note.trim() });
      setName(""); setDepartment(""); setCourseNumber(""); setCredits(""); setNote(""); setError(""); setValidation({ fields: [], attempt: 0 });
      await onChange();
    } catch (err) { setError(`Could not add class: ${err.message}`); } finally { setBusy(false); }
  }
  async function remove(id) {
    try {
      await api.deleteTransferCredit(semester.id, id);
      onAppearanceChange?.((appearance) => {
        const labels = { ...(appearance.courseLabels || {}) };
        delete labels[`transfer:${id}`];
        return { ...appearance, courseLabels: labels };
      });
      await onChange();
    }
    catch (err) { setError(err.message); }
  }
  return <>
    <div className="topbar semester-topbar"><h1>Transfer</h1><div className="row topbar-actions"><button className="btn danger" type="button" onClick={() => push({ id: `delete-semester-${semester.id}`, type: "persistent", title: "Delete Transfer semester?", message: "Delete Transfer and all its entries? This can not be undone.", confirmLabel: "Delete", onConfirm: async () => { try { await api.deleteSemester(semester.id); await onChange?.(); navigate(`/gpa${window.location.search.replace(/&?(?:term|semester)=[^&]*/g, "")}`); } catch (err) { warning(err.message); } } })}>Delete semester</button></div></div>
    <div className="grid-stats semester-stats"><div className="stat"><div className="label">{creditTerms.label}</div><div className="value mono">{Number(Number(semester.term_credits || 0).toFixed(6))}</div></div></div>
    <div className="panel table-wrap">{items.length ? <table className="course-list-table transfer-course-table"><thead><tr>{[["name", "Class"], ["credits", "Credits"]].map(([key, label]) => <th key={key}><button className={sort === key ? "active" : ""} onClick={() => sortBy(key)}>{label}{sort === key ? (descending ? " ↓" : " ↑") : ""}</button></th>)}<th>Note</th><th /></tr></thead>
      <tbody>{items.map((item) => <TransferCreditRow key={item.id} item={item} semesterId={semester.id} onChange={onChange} onError={setError} onRemove={remove} classLabels={classLabels} courseLabels={courseLabels} onAppearanceChange={onAppearanceChange} />)}</tbody>
    </table> : <div className="empty"><span>No classes yet.</span><span>Add one below.</span></div>}<form className="row course-add-form" onSubmit={add}>
      {classType === "named" ? <label className="course-name-field"><span className="muted">Course</span><span className="missing-field-wrap"><input className="input" placeholder="Course name" aria-label="Course name" value={name} onChange={(event) => setName(event.target.value)} /><MissingFieldOutline validation={validation} field="name" missing={!name.trim()} /></span></label> : <div className="course-code-box">
        <MissingFieldOutline validation={validation} field="department" missing={!department.trim() && !courseNumber.trim() && validation.fields.includes("number")} shared />
        <label><span className="muted">Course</span><span className="missing-field-wrap"><input className="input" placeholder="MAE" aria-label="Course" value={department} style={{ width: `${Math.max(60, department.length * 10 + 20)}px` }} onChange={(event) => setDepartment(event.target.value)} /><MissingFieldOutline validation={validation} field="department" missing={!department.trim() && !!courseNumber.trim()} /></span></label>
        <label><span className="muted">Code</span><span className="missing-field-wrap"><input className="input" type="text" inputMode="numeric" placeholder="310" aria-label="Code" value={courseNumber} onChange={(event) => setCourseNumber(event.target.value.replace(/\D/g, ""))} /><MissingFieldOutline validation={validation} field="number" missing={!courseNumber.trim() && !!department.trim()} /></span></label>
      </div>}
      <label className="course-credits-field"><span className="muted">{creditTerms.label}</span><span className="missing-field-wrap"><input className="input" placeholder="3" aria-label={creditTerms.label} value={credits} onChange={(event) => setCredits(event.target.value)} /><MissingFieldOutline validation={validation} field="credits" missing={!validCredits} /></span></label>
      <label className="course-credits-field transfer-note-field"><span className="muted">Note</span><input className="input" placeholder="Note" value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <button className={`btn ${canAdd ? "primary" : ""}`.trim()} type="submit" disabled={busy}>Add class</button>
    </form>{error ? <p className="error" role="alert">{error}</p> : null}</div>
    <section className="panel transfer-dashboard-options" style={{ marginTop: 16 }}>
      <h2>On GPA Dashboard, include transferred classes in...</h2>
      {[['courseCodes', 'Course Codes'], ['courseLevels', 'Course Levels'], ['sortByClass', 'Sort by class list']].map(([key, label]) => <label className="checkbox term-include-checkbox" key={key}><input className="term-include-checkbox-input" type="checkbox" checked={transferDashboard[key] === true} onChange={(event) => { const checked = event.target.checked; onAppearanceChange?.((appearance) => ({ ...appearance, transferDashboard: { ...(appearance.transferDashboard || {}), [key]: checked } })); }} />{label}</label>)}
      <label className="checkbox term-include-checkbox"><input className="term-include-checkbox-input" type="checkbox" checked={semester.included} onChange={async (event) => { try { await api.patchSemester(semester.id, { included: event.target.checked }); await onChange(); } catch (err) { warning(err.message); } }} />Count of total credits</label>
    </section>
  </>;
}

export default function CourseList({ semesters, academicPeriods = [], onChange, flags = [], classLabels = [], courseLabels = {}, onAppearanceChange, onAcademicPeriodDelete, classType = "alphanumeric", gradebookType = "college", semesterTitles = [], highSchoolTerms: configuredHighSchoolTerms, highSchoolTermWeights = {}, highSchoolOverallRoundingByPeriod = {}, weightedGpa = false, termLabel = "Semester", termNames = {}, academicYearKey, academicPeriodName, onAcademicPeriodChange, onSemesterCreated, dataLoaded = true, gradebookId = null, colorAssignmentGrades = true, primaryColor, speculationMode = false, speculationCourses = {}, onSpeculationOverride, targetGp = 4, transferDashboard = {} }) {
  const creditTerms = useCreditTerms();
  const showScore = useShowScore();
  const periodLabel = String(termLabel || "Term").trim() || "Term";
  const { warning, push } = useToasts();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const semesterId = params.get("term") || params.get("semester");
  const [savedCourses, setCourses] = useState([]);
  const courses = useMemo(() => speculationMode ? savedCourses.map((course) => previewCourse(course, speculationCourses[course.id], targetGp)) : savedCourses, [savedCourses, speculationMode, speculationCourses, targetGp]);
  const [loadedSemesterId, setLoadedSemesterId] = useState(null);
  const scrolledLocation = useRef(null);
  const [allCourses, setAllCourses] = useState([]);
  const [sort, setSort] = useState("code");
  const [desc, setDesc] = useState(false);
  const [department, setDepartment] = useState("");
  const [courseNumber, setCourseNumber] = useState("");
  const [courseName, setCourseName] = useState("");
  const [credits, setCredits] = useState("");
  const [validation, setValidation] = useState({ fields: [], attempt: 0 });
  const [gpaSettings, setGpaSettings] = useState({ gradebook_type: "college", gpa_weight_tags: [] });
  const loadSequence = useRef(0);
  const displayedCourseContext = useRef(null);
  const canAddCourse = classType === "named"
    ? courseName.trim().length > 0
    : department.trim().length > 0
      && courseNumber.trim().length > 0
      && (gpaSettings.gpa_basis === "classes"
        || (credits.trim().length > 0 && Number.isFinite(Number(credits)) && Number(credits) > 0));

  const sortCols = useMemo(
    () =>
      SORTS.filter(([key]) => (showScore || key !== "score") && (gpaSettings.gpa_basis !== "classes" || key !== "credits")).map(([key, label]) => [
        key,
        key === "credits" ? creditTerms.label : label,
      ]),
    [creditTerms.label, showScore, gpaSettings.gpa_basis]
  );

  const [year, setYear] = useState("");
  const [season, setSeason] = useState("fall");
  const [saveError, setSaveError] = useState("");
  const [overrideDrafts, setOverrideDrafts] = useState({});
  const [clearingOverrides, setClearingOverrides] = useState(false);
  const [semesterSettingsOpen, setSemesterSettingsOpen] = useState(false);
  const [termSettingsOpen, setTermSettingsOpen] = useState(false);
  const [highSchoolEditMode, setHighSchoolEditMode] = useState("classes");
  const [overallEditMode, setOverallEditMode] = useState("classes");
  const [academicPeriodNameOpen, setAcademicPeriodNameOpen] = useState(false);
  const [highSchoolTerms, setHighSchoolTerms] = useState(() => normalizeHighSchoolTerms(configuredHighSchoolTerms, semesters));
  const isHighSchool = gradebookType === "high_school";
  const overallView = isHighSchool && semesterId === "overall";
  const gradebookQuery = new URLSearchParams(window.location.search).get("gradebook") || "default";

  const current = useMemo(
    () => semesters.find((s) => String(s.id) === String(semesterId)),
    [semesters, semesterId]
  );
  const currentAcademicYearKey = academicYearKey || (current ? String(hsAcademicYearKey(current)) : "");
  const currentAcademicPeriodParam = encodeURIComponent(academicPeriodName || currentAcademicYearKey);
  const academicYearSemesters = useMemo(
    () => semesters.filter((semester) => String(hsAcademicYearKey(semester)) === String(currentAcademicYearKey)),
    [semesters, currentAcademicYearKey]
  );
  const availableTerms = useMemo(() => {
    const base = normalizeHighSchoolTerms(highSchoolTerms, academicYearSemesters);
    // Once a period has an explicit term configuration, respect it exactly.
    // Re-adding every backend semester here made removed terms immediately
    // reappear, so the term-order controls appeared not to work.
    if (Array.isArray(highSchoolTerms) && highSchoolTerms.length) return base;
    const mappedIds = new Set(base.map((term) => {
      const match = academicYearSemesters.find((semester) => semester.season === term.season);
      return match?.id == null ? null : String(match.id);
    }).filter(Boolean));
    const extras = academicYearSemesters
      .filter((semester) => !mappedIds.has(String(semester.id)))
      .map((semester, index) => {
        const fallback = `Term ${base.length + index + 1}`;
        const rawName = String(semester.name || "").replace(/^\d{4}\s+/, "").trim();
        return {
          id: `semester-${semester.id}`,
          season: String(semester.season || "").toLowerCase(),
          name: /^term-\d+$/i.test(rawName) ? fallback : rawName || fallback,
        };
      });
    return [...base, ...extras];
  }, [highSchoolTerms, academicYearSemesters]);
  const academicPeriodOptions = useMemo(() => academicPeriods.length ? academicPeriods : [...new Set(semesters.map((semester) => String(hsAcademicYearKey(semester))))].map((key) => ({ key, label: key })), [academicPeriods, semesters]);
  const displayTermSemester = (term) => academicYearSemesters.find((item) => item.season === term.season);
  const displaySemesterName = (semester) => (
    !isHighSchool && termNames[String(semester?.id)]
      ? `${semester.year} ${termNames[String(semester.id)]}`
      : semester?.name || "Semester"
  );
  const relatedHighSchoolCourses = (course) => {
    if (!isHighSchool) return [course];
    const semesterById = new Map(semesters.map((semester) => [String(semester.id), semester]));
    const coursePeriod = String(currentAcademicYearKey || hsAcademicYearKey(semesterById.get(String(course?.semester_id))));
    const code = String(course?.code || "").trim().toLowerCase();
    return allCourses.filter((item) => (
      String(item.code || "").trim().toLowerCase() === code
      && String(hsAcademicYearKey(semesterById.get(String(item.semester_id)))) === coursePeriod
    ));
  };
  const selectedCourseLabels = (course) => {
    const labels = new Set();
    relatedHighSchoolCourses(course).forEach((item) => {
      (courseLabels?.[String(item.id)] || []).forEach((labelId) => labels.add(labelId));
    });
    return [...labels];
  };
  const updateCourseLabels = (course, labelIds) => onAppearanceChange?.((appearance) => ({
    ...appearance,
    courseLabels: {
      ...(appearance.courseLabels || {}),
      ...Object.fromEntries(relatedHighSchoolCourses(course).map((item) => [String(item.id), labelIds])),
    },
  }));
  const gradedCourses = useMemo(
    () => courses.filter((course) => course.quality_points != null && course.gp_override !== -1),
    [courses]
  );
  const termUnitBreakdown = useMemo(() => {
    if (!isHighSchool) return [];
    const counts = new Map();
    const termUnit = 1 / Math.max(availableTerms.length, 1);
    gradedCourses.forEach((course) => {
      // In a multi-term gradebook, catalog credits are not the class's
      // academic-period unit share. Each occurrence contributes one equal
      // share of the configured terms in the period.
      const units = termUnit;
      if (!Number.isFinite(units) || units <= 0) return;
      const key = Number(units.toFixed(3)).toString();
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return [...counts.entries()]
      .map(([units, count]) => ({ units, count }))
      .sort((a, b) => Number(b.units) - Number(a.units));
  }, [availableTerms.length, gradedCourses, isHighSchool]);

  const termUnitTotal = useMemo(
    () => termUnitBreakdown.reduce((sum, row) => sum + Number(row.units) * row.count, 0),
    [termUnitBreakdown]
  );

  useEffect(() => {
    setHighSchoolTerms(normalizeHighSchoolTerms(configuredHighSchoolTerms, semesters));
  }, [configuredHighSchoolTerms, semesters]);

  useEffect(() => {
    if (current) {
      setYear(String(current.year));
      setSeason(current.season);
      setSaveError("");
    }
  }, [current]);

  async function load() {
    const sequence = ++loadSequence.current;
    const courseRequest = api.courses({
      semester_id: overallView ? undefined : (semesterId || undefined),
      sort: apiSortKey(sort),
      desc,
    }).then((data) => {
      if (sequence === loadSequence.current && !isHighSchool) {
        setCourses(data);
        setLoadedSemesterId(semesterId);
      }
      return data;
    });
    const [data, allCourses, gpa] = await Promise.all([courseRequest, api.courses(), api.gpa()]);
    if (sequence !== loadSequence.current) return;
    setGpaSettings(gpa);
    const displayCodes = buildCourseDisplayCodes(semesters, allCourses, semesterTitles);
    setAllCourses(allCourses);
    if (isHighSchool) setCourses(data.map((course) => ({ ...course, display_code: displayCodes.get(course.id) || course.display_code })));
    else setCourses((current) => current.map((course) => ({ ...course, display_code: displayCodes.get(course.id) || course.display_code })));
    setLoadedSemesterId(semesterId);
  }

  useEffect(() => {
    if (location.hash !== "#exam-impact" || !semesterId || loadedSemesterId !== semesterId || scrolledLocation.current === location.key) return;
    const frame = requestAnimationFrame(() => {
      const section = document.getElementById("exam-impact");
      if (section) {
        section.scrollIntoView({ block: "start" });
        scrolledLocation.current = location.key;
        navigate(`${location.pathname}${location.search}`, { replace: true, preventScrollReset: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [location.hash, location.key, location.pathname, location.search, navigate, semesterId, loadedSemesterId]);

  useEffect(() => {
    if (!semesterId) return;
    const context = `${gradebookQuery}:${semesterId}`;
    if (displayedCourseContext.current !== context) {
      displayedCourseContext.current = context;
      setCourses([]);
      setAllCourses([]);
    }
    load().catch(console.error);
    return () => { loadSequence.current += 1; };
  }, [semesterId, sort, desc, overallView, gradebookQuery, semesterTitles, semesters]);

  useEffect(() => {
    if (!showScore && sort === "score") {
      setSort("gpa");
      setDesc(true);
    }
  }, [showScore, sort]);

  function toggleSort(next) {
    if (GRADE_SORT_KEYS.has(next)) {
      if (isGradeSort(sort)) setDesc((d) => !d);
      else {
        setSort("gpa");
        setDesc(true);
      }
      return;
    }
    if (sort === next) setDesc((d) => !d);
    else {
      setSort(next);
      setDesc(next !== "code");
    }
  }

  function sortHeaderClass(key) {
    return key === sort || (GRADE_SORT_KEYS.has(key) && isGradeSort(sort)) ? "active" : "";
  }

  function sortHeaderArrow(key) {
    if (key === sort || (GRADE_SORT_KEYS.has(key) && isGradeSort(sort))) {
      return desc ? " ↓" : " ↑";
    }
    return "";
  }

  async function addCourse(e) {
    e.preventDefault();
    if (!canAddCourse) {
      const missing = classType === "named"
        ? (!courseName.trim() ? ["name"] : [])
        : [!department.trim() && "department", !courseNumber.trim() && "number",
          gpaSettings.gpa_basis !== "classes" && (!credits.trim() || !Number.isFinite(Number(credits)) || Number(credits) <= 0) && "credits"].filter(Boolean);
      setValidation((previous) => ({ fields: missing, attempt: previous.attempt + 1 }));
      return;
    }
    const nextCode = classType === "named"
      ? courseName.trim()
      : `${department.trim()} ${courseNumber.trim()}`.toLowerCase();
    if (!semesterId || !nextCode || !canAddCourse) return;
    if (!isHighSchool && courses.some((course) => String(course.code || "").trim().toLowerCase() === nextCode)) {
      warning(`Course Already Exists in ${displaySemesterName(current)}`);
      return;
    }
    try {
      await api.createCourse({
        semester_id: Number(semesterId),
        code: nextCode.toUpperCase(),
        credits: Number(credits) || 3,
        bonus_mode: "none",
      });
      setDepartment("");
      setCourseNumber("");
      setCourseName("");
      await load();
      onChange?.();
    } catch (err) {
      if (err.message.includes("already exists")) {
        warning(`Course Already Exists in ${displaySemesterName(current)}`);
        return;
      }
      warning(err.message);
    }
  }

  async function saveSemester(e) {
    e.preventDefault();
    if (!current) return;
    const nextYear = Number(year);
    const nextSeason = String(season || "").trim().toLowerCase();
    const duplicate = semesters.some((semester) => (
      String(semester.id) !== String(current.id)
      && Number(semester.year) === nextYear
      && String(semester.season || "").trim().toLowerCase() === nextSeason
    ));
    if (duplicate) {
      const termName = semesterTitles.find((term) => String(term.id).toLowerCase() === nextSeason)?.name || nextSeason;
      warning(`${nextYear} ${termName} already exists.`);
      return;
    }
    try {
      await api.patchSemester(current.id, { year: nextYear, season: nextSeason });
      setSaveError("");
      setSemesterSettingsOpen(false);
      onChange?.();
    } catch (err) {
      warning(err.message);
    }
  }

  function removeCourse(course) {
    const removeFromTerm = isHighSchool;
    push({
      id: `delete-course-${course.id}`,
      type: "persistent",
      title: removeFromTerm ? "Remove class from term?" : "Delete class?",
      message: removeFromTerm
        ? `Remove ${course.code} from this term? This removes its grades from this term but keeps classes in other terms.`
        : `Delete ${course.code}? This permanently removes the class and its grades.`,
      confirmLabel: removeFromTerm ? "Remove from term" : "Delete class",
      onConfirm: async () => {
        try {
                              await api.deleteCourse(course.id);
                              await load();
                              onChange?.();
                              window.dispatchEvent(new Event("grade-snapshots-updated"));
        } catch (err) {
          warning(err.message);
        }
      },
    });
  }

  async function setOverride(courseId, raw) {
    const course = courses.find((item) => item.id === courseId);
    if (!course) return;
    if (speculationMode) {
      const original = savedCourses.find((item) => item.id === courseId);
      const originalValue = original?.credit_mode === "pass_fail"
        ? (original.pass_fail_override || "")
        : gpSelectValue(original?.gp_override, gpOptions(original));
      onSpeculationOverride?.(courseId, raw, originalValue);
      return;
    }
    setOverrideDrafts((current) => ({ ...current, [courseId]: raw }));
    try {
      const updated = course.credit_mode === "pass_fail"
        ? await api.patchCourse(courseId, { pass_fail_override: raw || null })
        : await api.patchCourse(courseId, {
          gp_override: raw === "na" ? -1 : raw === "" ? null : Number(raw),
        });
      const mergeCourse = (item) => item.id === courseId ? { ...item, ...updated, display_code: item.display_code } : item;
      setCourses((current) => current.map(mergeCourse));
      setAllCourses((current) => current.map(mergeCourse));
      setOverrideDrafts((current) => { const next = { ...current }; delete next[courseId]; return next; });
      await Promise.all([load(), onChange?.()]);
    } catch (err) {
      setOverrideDrafts((current) => { const next = { ...current }; delete next[courseId]; return next; });
      warning(err.message);
    }
  }

  async function clearSemesterOverrides() {
    if (!current || clearingOverrides) return;
    if (speculationMode) {
      for (const course of courses) {
        if (course.gp_override != null || course.pass_fail_override != null) setOverride(course.id, "");
      }
      return;
    }
    setClearingOverrides(true);
    try {
      await api.clearSemesterOverrides(current.id);
      await load();
      await onChange?.();
    } catch (err) {
      warning(`Could not clear overrides: ${err.message}`);
    } finally {
      setClearingOverrides(false);
    }
  }

  async function moveCourse(courseId, semesterId) {
    const course = courses.find((item) => item.id === courseId);
    const target = semesters.find((semester) => String(semester.id) === String(semesterId));
    const duplicate = !isHighSchool && target?.courses?.some(
      (item) => item.id !== courseId && String(item.code || "").trim().toLowerCase() === String(course?.code || "").trim().toLowerCase()
    );
    if (duplicate) {
      warning(`Course Already Exists in ${target?.name || "selected semester"}`);
      return;
    }
    try {
      await api.patchCourse(courseId, { semester_id: Number(semesterId) });
      await load();
      onChange?.();
    } catch (err) {
      if (err.message.includes("already exists")) {
        warning(`Course Already Exists in ${target?.name || "selected semester"}`);
        return;
      }
      warning(err.message);
    }
  }

  async function moveCourseToAcademicPeriod(courseId, periodKey) {
    const course = courses.find((item) => item.id === courseId);
    const source = semesters.find((semester) => String(semester.id) === String(course?.semester_id));
    const targetSemesters = semesters.filter((semester) => String(hsAcademicYearKey(semester)) === String(periodKey));
    const related = relatedHighSchoolCourses(course);
    await Promise.all(related.map((item) => {
      const itemSemester = semesters.find((semester) => String(semester.id) === String(item.semester_id));
      const target = targetSemesters.find((semester) => semester.season === itemSemester?.season) || targetSemesters[0];
      return target ? api.patchCourse(item.id, { semester_id: Number(target.id) }) : null;
    }));
    await load();
    onChange?.();
  }

  async function patchExamCats(courseId, patch) {
    await api.patchCourse(courseId, patch);
    await load();
    onChange?.();
  }

  async function setGpaWeight(courseId, gpa_weight_tag) {
    // The term editor lists all classes in the academic period, while
    // `courses` contains only the currently selected term. Resolve from the
    // complete list first so classes introduced in another term still update.
    const course = allCourses.find((item) => item.id === courseId)
      || courses.find((item) => item.id === courseId);
    await Promise.all(relatedHighSchoolCourses(course).map((item) => api.patchCourse(item.id, { gpa_weight_tag })));
    await load();
    onChange?.();
  }

  async function selectHighSchoolTerm(value) {
    const existing = academicYearSemesters.find((semester) => String(semester.id) === String(value));
    if (existing) {
      navigate(`/courses?gradebook=${new URLSearchParams(window.location.search).get("gradebook") || "default"}&academicPeriod=${currentAcademicPeriodParam}&term=${existing.id}`);
      return;
    }
    const term = availableTerms.find((item) => `new:${item.id}` === value);
    if (!term) return;
    try {
      const start = Number(currentAcademicYearKey) || new Date().getFullYear();
      const created = await api.createSemester({ year: ["spring", "summer"].includes(term.season) ? start + 1 : start, season: term.season, included: true });
      await onSemesterCreated?.(created);
      await onChange?.();
      navigate(`/courses?gradebook=${new URLSearchParams(window.location.search).get("gradebook") || "default"}&academicPeriod=${currentAcademicPeriodParam}&term=${created.id}`);
    } catch (err) {
      warning(err.message);
    }
  }

  function requestDeletePeriod() {
    const periodName = academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`;
    push({
      id: `delete-period-${currentAcademicYearKey}`,
      type: "persistent",
      title: "Delete period?",
      message: `Delete ${periodName} and its terms and classes? This can not be undone.`,
      confirmLabel: "Delete",
      onConfirm: async () => {
        try {
          await onAcademicPeriodDelete?.(currentAcademicYearKey);
          onAppearanceChange?.((appearance) => {
            const next = { ...appearance };
            if (next.highSchoolAcademicPeriods) {
              const periods = { ...next.highSchoolAcademicPeriods };
              delete periods[String(currentAcademicYearKey)];
              next.highSchoolAcademicPeriods = periods;
            }
            if (next.highSchoolTermWeights) {
              const weights = { ...next.highSchoolTermWeights };
              delete weights[String(currentAcademicYearKey)];
              next.highSchoolTermWeights = weights;
            }
            if (next.highSchoolOverallRoundingByPeriod) {
              const rounding = { ...next.highSchoolOverallRoundingByPeriod };
              delete rounding[String(currentAcademicYearKey)];
              next.highSchoolOverallRoundingByPeriod = rounding;
            }
            return next;
          });
          onChange?.();
          navigate(`/gpa?gradebook=${encodeURIComponent(gradebookQuery)}`);
        } catch (err) {
          warning(err.message);
        }
      },
    });
  }

  async function saveTermWeights(weights) {
    try {
      const result = await api.patchSettings(
        { high_school_term_weights_by_period: { [String(currentAcademicYearKey)]: weights } },
        gradebookQuery,
      );
      if (result) setGpaSettings(result);
      onAppearanceChange?.((appearance) => ({
        ...appearance,
        highSchoolTermWeights: {
          ...(appearance.highSchoolTermWeights || {}),
          [String(currentAcademicYearKey)]: weights,
        },
      }));
    } catch (err) {
      warning(err.message);
    }
  }

  if (!semesterId) return <Navigate to={`/gpa?gradebook=${encodeURIComponent(gradebookQuery)}`} replace />;
  if (!dataLoaded) return <p className="muted">Loading…</p>;
  if (!current && !overallView) return <Navigate to={`/gpa?gradebook=${encodeURIComponent(gradebookQuery)}`} replace />;
  if (current?.season === "transfer") return <TransferSemester key={current.id} semester={current} onChange={onChange} classType={classType} classLabels={classLabels} courseLabels={courseLabels} onAppearanceChange={onAppearanceChange} transferDashboard={transferDashboard} />;
  if (overallView) {
    return <><HighSchoolOverallView
      academicPeriodName={academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`}
      academicYearKey={currentAcademicYearKey}
      terms={availableTerms}
      semesters={academicYearSemesters}
      termSemesters={availableTerms.map((term, index) => displayTermSemester(term, index))}
      courses={allCourses}
      termWeights={highSchoolTermWeights[currentAcademicYearKey] || {}}
      overallRounding={highSchoolOverallRoundingByPeriod[String(currentAcademicYearKey)] || highSchoolOverallRoundingByPeriod.__default__ || {}}
      overallClasses={gpaSettings.overall_classes || []}
      termLabel={termLabel}
      weightedGpa={weightedGpa}
      gpaSettings={gpaSettings}
      onEditPeriodName={() => setAcademicPeriodNameOpen(true)}
      onSelectTerm={selectHighSchoolTerm}
      onDeletePeriod={requestDeletePeriod}
      onChange={async () => { await Promise.all([load(), onChange?.()]); }}
    />
    {academicPeriodNameOpen ? <AcademicPeriodNameModal
      name={academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`}
      onClose={() => setAcademicPeriodNameOpen(false)}
      onSave={(name) => {
        if (academicPeriodOptions.some((period) => String(period.key) !== String(currentAcademicYearKey) && normalizedName(period.label) === normalizedName(name))) {
          warning("Academic period names must be unique.");
          return;
        }
        onAcademicPeriodChange?.(name, currentAcademicYearKey);
        setAcademicPeriodNameOpen(false);
      }}
    /> : null}
    {overallEditMode ? <HighSchoolTermsModal
      page
      showModeToggle={false}
      modeToggle={<div className="overall-edit-toggle-row"><HighSchoolEditModeToggle value={overallEditMode} onChange={setOverallEditMode} weightedGpa={weightedGpa} ariaLabel="Overall edit mode" /></div>}
      academicPeriods={academicPeriodOptions}
      terms={availableTerms}
       semesters={academicYearSemesters}
       courses={allCourses}
       classLabels={classLabels}
       courseLabels={courseLabels}
       onClassLabelsChange={(course, labelIds) => updateCourseLabels(course, labelIds)}
       currentSemesterId={academicYearSemesters[0]?.id}
      academicYearKey={currentAcademicYearKey}
      periodName={academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`}
      classType={classType}
      matrixMode={overallEditMode === "termWeights" ? "weights" : overallEditMode === "classWeights" ? "classWeights" : "terms"}
      weightedGpa={weightedGpa}
      gpaWeightTags={gpaSettings.gpa_weight_tags || []}
      onGpaWeightChange={(courseId, tag) => setGpaWeight(courseId, tag)}
      termWeights={highSchoolTermWeights[currentAcademicYearKey] || {}}
      onTermWeightsChange={saveTermWeights}
      onPeriodNameChange={(name) => onAcademicPeriodChange?.(name, currentAcademicYearKey)}
      onSemesterCreated={onSemesterCreated}
      onTermsChange={(next) => {
        setHighSchoolTerms(next);
        onAppearanceChange?.((appearance) => ({ ...appearance, highSchoolTermsByPeriod: { ...(appearance.highSchoolTermsByPeriod || {}), [String(currentAcademicYearKey)]: next } }));
      }}
      onChange={async () => { await load(); onChange?.(); }}
      onClose={() => setOverallEditMode(null)}
    /> : null}
    </>;
  }
  const flaggedSemesterItems = flaggedAssignmentsForSemester({ ...current, courses }, flags);
  const periodName = isHighSchool
    ? (availableTerms.find((term) => term.season === current.season)?.name || current.name)
    : current.name;
  const capGpa = (value) => {
    const numeric = Number(value);
    // An unset cap is represented as null by the API. Number(null) is 0,
    // which incorrectly reduced every semester GPA to 0.000 in this view.
    const cap = gpaSettings.gpa_cap == null || gpaSettings.gpa_cap === ""
      ? null
      : Number(gpaSettings.gpa_cap);
    if (!Number.isFinite(numeric) || !Number.isFinite(cap)) return value;
    return Math.min(numeric, cap);
  };
  const calculateTermGpa = (items) => {
    const graded = items.filter((course) => course.quality_points != null && course.gp_override !== -1);
    if (!graded.length) return null;
    const units = (course) => gpaSettings.gpa_basis === "classes" ? 1 : Number(course.credits) || 0;
    const totalUnits = graded.reduce((sum, course) => sum + units(course), 0);
    if (!totalUnits) return null;
    // `quality_points` is the effective value for college terms, including a
    // GP override. High-school terms expose the corresponding unweighted
    // effective value as `base_quality_points`.
    return capGpa(graded.reduce((sum, course) => sum + Number(course.base_quality_points ?? course.quality_points) * units(course), 0) / totalUnits);
  };
  const calculateTermWgpa = (items) => {
    const graded = items.filter((course) => course.quality_points != null && course.gp_override !== -1);
    if (!graded.length) return null;
    const units = (course) => gpaSettings.gpa_basis === "classes" ? 1 : Number(course.credits) || 0;
    const totalUnits = graded.reduce((sum, course) => sum + units(course), 0);
    if (!totalUnits) return null;
    const cap = gpaSettings.gpa_cap == null || gpaSettings.gpa_cap === "" ? null : Number(gpaSettings.gpa_cap);
    return graded.reduce((sum, course) => {
      const points = cappedWeightedQualityPoints(course, isHighSchool, cap);
      return sum + points * units(course);
    }, 0) / totalUnits;
  };
  const termGpa = calculateTermGpa(courses);
  const termWgpa = weightedGpa ? calculateTermWgpa(courses) : null;
  const hasScenario = speculationMode && courses.some((course) => course.scenarioEdited);
  const gpaChanged = hasScenario && fmtGpa(termGpa) !== fmtGpa(calculateTermGpa(savedCourses));
  const wgpaChanged = hasScenario && fmtGpa(termWgpa) !== fmtGpa(calculateTermWgpa(savedCourses));
  const scenarioScore = hasScenario ? courses.reduce((sum, course) => sum + (Number(course.score) || 0), 0) : current.term_score;
  const scoreChanged = hasScenario && fmtScore(scenarioScore) !== fmtScore(current.term_score);
  const scoreTone = scoreClass(scenarioScore == null ? null : Number(fmtScore(scenarioScore)));
  const countedUnits = (items) => items.reduce((sum, course) => sum + (course.gp_override !== -1 && (course.quality_points != null || course.letter != null) ? (gpaSettings.gpa_basis === "classes" ? 1 : Number(course.credits) || 0) : 0), 0);
  const scenarioCredits = hasScenario ? (Number(current.term_credits) || 0) + countedUnits(courses) - countedUnits(savedCourses) : current.term_credits ?? 0;
  const creditsChanged = hasScenario && Math.abs(scenarioCredits - (Number(current.term_credits) || 0)) > 1e-9;
  const classesChanged = hasScenario && gradedCourses.length !== savedCourses.filter((course) => course.quality_points != null && course.gp_override !== -1).length;

  return (
    <div className={speculationMode ? "semester-speculation-mode" : undefined} onKeyDownCapture={(event) => { if (speculationMode && event.key !== "Tab" && event.key !== "Escape" && event.target.matches("button, input, select, textarea") && !event.target.matches("select.override-select, .clear-semester-overrides, .speculation-changes-button, .flag-summary-button")) event.preventDefault(); }} onPasteCapture={(event) => { if (speculationMode && !event.target.matches("select.override-select")) event.preventDefault(); }}>
      <div className="topbar semester-topbar">
        <div>
          <div className="gradebook-title-row">
            <h1>{isHighSchool ? (academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`) : displaySemesterName(current)}</h1>
            {!isHighSchool ? <button type="button" className="cat-gear" aria-label={`Edit ${displaySemesterName(current)} name`} onClick={() => setSemesterSettingsOpen(true)}><span className="pencil-icon" aria-hidden="true">✎</span></button> : null}
            {isHighSchool ? <button type="button" className="cat-gear" aria-label={`Edit ${(academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`)} name`} onClick={() => setAcademicPeriodNameOpen(true)}><span className="pencil-icon" aria-hidden="true">✎</span></button> : null}
            {isHighSchool ? <div className="semester-term-picker header-semester-term-picker title-semester-term-picker" aria-label="Term to display">
              <div className="view-toggle semester-term-toggle" role="group" aria-label="Term to display">
                {availableTerms.map((term, index) => { const semester = displayTermSemester(term, index); return <button key={term.id} className={`btn small ${current.id === semester?.id ? "primary" : ""}`} type="button" aria-pressed={current.id === semester?.id} onClick={() => selectHighSchoolTerm(semester?.id || `new:${term.id}`)}>{term.name}</button>; })}
                <span className="term-toggle-divider" aria-hidden="true" />
                <button className="btn small" type="button" onClick={() => navigate(`/courses?gradebook=${new URLSearchParams(window.location.search).get("gradebook") || "default"}&academicPeriod=${currentAcademicPeriodParam}&term=overall`)}>Overall</button>
              </div>
            </div> : null}
          </div>
        </div>
        <div className="row topbar-actions">
          {isHighSchool ? (
            <div className="semester-term-picker header-semester-term-picker" aria-label="Term to display">
              <div className="view-toggle semester-term-toggle" role="group" aria-label="Term to display">
                {availableTerms.map((term, index) => {
                  const semester = displayTermSemester(term, index);
                  return <button key={term.id} className={`btn small ${current.id === semester?.id ? "primary" : ""}`} type="button" aria-pressed={current.id === semester?.id} onClick={() => selectHighSchoolTerm(semester?.id || `new:${term.id}`)}>{term.name}</button>;
                })}
                <span className="term-toggle-divider" aria-hidden="true" />
                <button className="btn small" type="button" onClick={() => navigate(`/courses?gradebook=${new URLSearchParams(window.location.search).get("gradebook") || "default"}&academicPeriod=${currentAcademicPeriodParam}&term=overall`)}>Overall</button>
              </div>
            </div>
          ) : null}
          {isHighSchool ? <button className="btn danger" type="button" onClick={requestDeletePeriod}>
            Delete Period
          </button> : <button
            className="btn danger"
            onClick={() => {
              const semester = current;
              push({
                id: `delete-semester-${semester.id}`,
                type: "persistent",
                title: "Delete semester?",
                message: `Delete ${displaySemesterName(semester)} and its classes? This can not be undone.`,
                confirmLabel: "Delete",
                onConfirm: async () => {
                  try {
                    await api.deleteSemester(semester.id);
                    onChange?.();
                    navigate(`/gpa?gradebook=${encodeURIComponent(gradebookQuery)}`);
                  } catch (err) {
                    warning(err.message);
                  }
                },
              });
            }}
          >
            Delete semester
          </button>}
        </div>
      </div>

      <div className={`grid-stats semester-stats ${isHighSchool ? "high-school-semester-stats" : ""} ${hasScenario ? "has-speculation-changes" : ""} ${weightedGpa ? "has-weighted-gpa" : ""}`}>
        <div className="stat">
          <div className="label">{periodLabel} GPA</div>
          <div className={`value ${gpaChanged ? "speculative-grade" : ""}`}>{fmtGpa(termGpa)}</div>
        </div>
        {weightedGpa ? (
          <div className="stat">
            <div className="label">{periodLabel} WGPA</div>
            <div className={`value ${wgpaChanged ? "speculative-grade" : ""}`}>{fmtGpa(termWgpa)}</div>
          </div>
        ) : null}
        {showScore ? (
          <div className="stat">
            <div className="label">{periodLabel} Score</div>
            <div className={`value ${scoreTone} ${scoreChanged ? "speculative-grade" : ""}`}>
              {fmtScore(scenarioScore)}
            </div>
          </div>
        ) : null}
        {isHighSchool ? (
          <div className="stat stat-info-hover" tabIndex={0} aria-describedby={`semester-classes-info-${current.id}`}>
            <div className="label">{periodLabel} Classes</div>
            <div className={`value mono ${classesChanged ? "speculative-grade" : ""}`}>{gradedCourses.length}</div>
            <p className="stat-info-hover-bubble" id={`semester-classes-info-${current.id}`} role="note">
              <span>Total units: {Number(termUnitTotal.toFixed(3)).toString()}</span>
              {termUnitBreakdown.length ? termUnitBreakdown.map((row) => (
                <span key={row.units}>{row.units}-unit classes: {row.count}</span>
              )) : <span>No units yet</span>}
            </p>
          </div>
        ) : (
          <div className="stat stat-info-hover" tabIndex={0} aria-describedby={`semester-credits-info-${current.id}`}>
            <div className="label">{periodLabel} {creditTerms.plural}</div>
            <div className={`value mono ${creditsChanged ? "speculative-grade" : ""}`}>{Number(scenarioCredits.toFixed(6))}</div>
            <p className="stat-info-hover-bubble" id={`semester-credits-info-${current.id}`} role="note">
              <span>Affects GPA: {current.term_affects_gpa_credits ?? current.term_gpa_credits ?? 0} {creditTerms.plural}</span>
              <span>Credit Only: {current.term_credit_only_credits ?? Math.max(0, (current.term_credits ?? 0) - (current.term_gpa_credits ?? 0))} {creditTerms.plural}</span>
              <br />
              {(current.term_passed_credits ?? 0) > 0 ? <span>Passing: {current.term_passed_credits} {creditTerms.plural}</span> : null}
              {(current.term_unpassed_credits ?? 0) > 0 ? <span>Failing: {current.term_unpassed_credits} {creditTerms.plural}</span> : null}
            </p>
          </div>
        )}
        {hasScenario ? <SpeculationChanges courses={courses} savedCourses={savedCourses} scenarios={speculationCourses} gradebookId={gradebookQuery} colorAssignmentGrades={colorAssignmentGrades} /> : null}
        {flaggedSemesterItems.length ? (
          <div className="semester-flag-summary">
            <FlagSummaryButton items={flaggedSemesterItems} flags={flags} semester gradebookId={gradebookQuery} />
          </div>
        ) : null}
        {false && isHighSchool ? (
          <div className="semester-term-picker" aria-label="Term to display">
            <div className="view-toggle semester-term-toggle" role="group" aria-label="Term to display">
              {availableTerms.map((term, index) => {
                const semester = displayTermSemester(term, index);
                return <button key={term.id} className={`btn small ${current.id === semester?.id ? "primary" : ""}`} type="button" aria-pressed={current.id === semester?.id} onClick={() => selectHighSchoolTerm(semester?.id || `new:${term.id}`)}>{term.name}</button>;
              })}
              <button className="btn small" type="button" onClick={() => navigate(`/courses?gradebook=${new URLSearchParams(window.location.search).get("gradebook") || "default"}&academicPeriod=${currentAcademicPeriodParam}&term=overall`)}>Overall</button>
            </div>
          </div>
        ) : null}
      </div>

      {semesterSettingsOpen ? (
        <SemesterSettingsModal
          year={year}
          season={season}
          termOptions={semesterTitles}
          error={saveError}
          onYear={setYear}
          onSeason={setSeason}
          onClose={() => {
            setSemesterSettingsOpen(false);
            setSaveError("");
            if (current) {
              setYear(String(current.year));
              setSeason(current.season);
            }
          }}
          onSubmit={saveSemester}
        />
      ) : null}

      {isHighSchool && academicPeriodNameOpen ? <AcademicPeriodNameModal
        name={academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`}
        onClose={() => setAcademicPeriodNameOpen(false)}
        onSave={(name) => {
          if (academicPeriodOptions.some((period) => String(period.key) !== String(currentAcademicYearKey) && normalizedName(period.label) === normalizedName(name))) {
            warning("Academic period names must be unique.");
            return;
          }
          onAcademicPeriodChange?.(name, currentAcademicYearKey);
          setAcademicPeriodNameOpen(false);
        }}
      /> : null}

      <div className="panel table-wrap">
        {isHighSchool ? <div className="row class-list-header"><div aria-hidden="true" /><div className="view-toggle" role="group" aria-label="Class list mode"><button className={`btn small ${!termSettingsOpen ? "primary" : ""}`} type="button" aria-pressed={!termSettingsOpen} onClick={() => { setHighSchoolEditMode("classes"); setTermSettingsOpen(false); }}>Class List</button><button className={`btn small ${termSettingsOpen && highSchoolEditMode === "classes" ? "primary" : ""}`} type="button" aria-pressed={termSettingsOpen && highSchoolEditMode === "classes"} onClick={() => { setHighSchoolEditMode("classes"); setTermSettingsOpen(true); }}>Edit Classes</button><button className={`btn small ${termSettingsOpen && highSchoolEditMode === "termWeights" ? "primary" : ""}`} type="button" aria-pressed={termSettingsOpen && highSchoolEditMode === "termWeights"} onClick={() => { setHighSchoolEditMode("termWeights"); setTermSettingsOpen(true); }}>Edit Term Weights</button>{weightedGpa ? <button className={`btn small ${termSettingsOpen && highSchoolEditMode === "classWeights" ? "primary" : ""}`} type="button" aria-pressed={termSettingsOpen && highSchoolEditMode === "classWeights"} onClick={() => { setHighSchoolEditMode("classWeights"); setTermSettingsOpen(true); }}>Edit Class Weight</button> : null}</div></div> : null}
        {termSettingsOpen && isHighSchool ? <HighSchoolTermsModal
          page
          showModeToggle={false}
          academicPeriods={academicPeriodOptions}
          terms={availableTerms}
           semesters={academicYearSemesters}
           courses={allCourses}
           classLabels={classLabels}
           courseLabels={courseLabels}
           onClassLabelsChange={(course, labelIds) => updateCourseLabels(course, labelIds)}
           currentSemesterId={current.id}
          academicYearKey={currentAcademicYearKey}
          periodName={academicPeriodName || `${currentAcademicYearKey}–${String(Number(currentAcademicYearKey) + 1).slice(-2)}`}
          classType={classType}
          matrixMode={highSchoolEditMode === "termWeights" ? "weights" : highSchoolEditMode === "classWeights" ? "classWeights" : "terms"}
          weightedGpa={weightedGpa}
          gpaWeightTags={gpaSettings.gpa_weight_tags || []}
          onGpaWeightChange={(courseId, tag) => setGpaWeight(courseId, tag)}
          termWeights={highSchoolTermWeights[currentAcademicYearKey] || {}}
          onTermWeightsChange={saveTermWeights}
          onPeriodNameChange={(name) => onAcademicPeriodChange?.(name, currentAcademicYearKey)}
          onSemesterCreated={onSemesterCreated}
          onTermsChange={(next) => {
            setHighSchoolTerms(next);
            onAppearanceChange?.((appearance) => ({ ...appearance, highSchoolTermsByPeriod: { ...(appearance.highSchoolTermsByPeriod || {}), [String(currentAcademicYearKey)]: next } }));
          }}
          onChange={async () => { await load(); onChange?.(); }}
          onClose={() => setTermSettingsOpen(false)}
        /> : courses.length === 0 ? (
          <div className={`empty ${isHighSchool ? "empty-with-action" : ""}`}>
            <span>No classes yet.</span>
            {isHighSchool ? <button className="btn small" type="button" onClick={() => setTermSettingsOpen(true)}>Add Class</button> : <span>Add one below.</span>}
          </div>
        ) : (
          <table className="course-list-table">
            <thead>
              <tr>
                {sortCols.filter(([key]) => key !== "score").map(([key, label]) => (
                  <th key={key}>
                    <button className={sortHeaderClass(key)} onClick={() => toggleSort(key)}>
                      {label}
                      <span className="course-sort-arrow" aria-hidden="true">{sortHeaderArrow(key)}</span>
                    </button>
                  </th>
                ))}
                {weightedGpa ? <th>WGP</th> : null}
                {sortCols.filter(([key]) => key === "score").map(([key, label]) => (
                  <th key={key}>
                    <button className={sortHeaderClass(key)} onClick={() => toggleSort(key)}>
                      {label}
                      <span className="course-sort-arrow" aria-hidden="true">{sortHeaderArrow(key)}</span>
                    </button>
                  </th>
                ))}
                {!isHighSchool || speculationMode ? <th><span className="course-list-header-label">Override</span> {courses.some((course) => course.gp_override != null || course.pass_fail_override != null) && <button type="button" className="clear-semester-overrides" aria-label="Clear all overrides in this semester" title="Clear all overrides in this semester" disabled={clearingOverrides} onClick={clearSemesterOverrides}>×</button>}</th> : null}
                <th />
              </tr>
            </thead>
            <tbody>
              {courses.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link to={isHighSchool
                      ? `/courses/${c.id}?gradebook=${encodeURIComponent(gradebookQuery)}&academicPeriod=${currentAcademicPeriodParam}&term=${current.id}`
                      : `/courses/${c.id}?gradebook=${encodeURIComponent(gradebookQuery)}`}
                    >{c.display_code || c.code}</Link>
                  </td>
                  <td className={`mono ${c.scenarioEdited ? "speculative-grade" : ""} ${c.gp_override === -1 ? "letter-neutral" : courseGradeClass(c)}`}>{fmtPct(c.percent)}</td>
                  {gpaSettings.gpa_basis !== "classes" ? <td className="mono">{c.gp_override === -1 ? "—" : c.credits}</td> : null}
                  <td>
                    <span className="course-letter-display">
                      <span className={`letter ${c.scenarioEdited ? "speculative-grade" : ""} ${c.gp_override === -1 ? "letter-neutral" : courseGradeClass(c)}`}>
                        {c.letter || "—"}
                      </span>
                      {c.gp_override != null || c.pass_fail_override != null ? <span className="grade-override-marker" aria-label="Grade overridden">*</span> : null}
                    </span>
                  </td>
                  <td className={`mono ${c.scenarioEdited ? "speculative-grade" : ""}`}>{fmtGpa(c.gp_override === -1 ? null : c.gp_override ?? c.base_quality_points ?? c.natural_quality_points ?? c.quality_points)}{c.gp_override != null || c.pass_fail_override != null ? <span className="grade-override-marker numeric-override-marker" aria-label="Grade overridden">*</span> : null}</td>
                  {weightedGpa ? <td className={`mono ${c.scenarioEdited ? "speculative-grade" : ""} ${isNeutralWeightedGp(c, c.base_quality_points ?? c.natural_quality_points ?? c.quality_points, weightedQualityPoints(c, isHighSchool)) ? "weighted-gp-neutral" : ""}`}>{fmtGpa(c.gp_override === -1 ? null : weightedQualityPoints(c, isHighSchool))}{c.gp_override != null || c.pass_fail_override != null ? <span className="grade-override-marker numeric-override-marker" aria-label="Grade overridden">*</span> : null}</td> : null}
                  {showScore ? (
                    <td className={`mono ${c.scenarioEdited ? "speculative-grade" : ""} ${scoreClass(c.score)}`}>{fmtScore(c.score)}{c.gp_override != null || c.pass_fail_override != null ? <span className="grade-override-marker numeric-override-marker" aria-label="Grade overridden">*</span> : null}</td>
                  ) : null}
                  {!isHighSchool || speculationMode ? <td>
                    {(() => {
                      const overrideValue = Object.prototype.hasOwnProperty.call(overrideDrafts, c.id) ? overrideDrafts[c.id] : c.credit_mode === "pass_fail"
                        ? (c.pass_fail_override || "")
                        : gpSelectValue(c.gp_override, gpOptions(c));
                      return <select
                      className={`select override-select ${overrideValue === "" ? "is-none" : ""} ${overrideGradeClass(overrideValue, gpOptions(c))}`}
                      style={{ width: 118, ...(overrideGradeClass(overrideValue, gpOptions(c)) ? { color: `var(--${overrideGradeClass(overrideValue, gpOptions(c))}, var(--text))` } : {}) }}
                      disabled={Object.prototype.hasOwnProperty.call(overrideDrafts, c.id)}
                      value={overrideValue}
                      onChange={(e) => setOverride(c.id, e.target.value)}
                      title={c.credit_mode === "pass_fail" ? "Pass/fail override — None uses the configured minimum percentages" : "GPA override — None uses percent cutoffs; N/A excludes the course"}
                    >
                      <option value="">None</option>
                      {c.credit_mode === "pass_fail" ? (
                        <>{(c.pass_fail?.rows || [{ label: c.pass_fail?.pass_label || "S" }, { label: c.pass_fail?.fail_label || "U" }]).map((row) => <option key={row.label} value={row.label}>{row.label}</option>)}</>
                      ) : (
                        <>
                          <option value="na">N/A</option>
                          {gpOptions(c).map(([letter, gp]) => (
                            <option key={letter} value={gp} className={letterClass(letter)} style={{ color: `var(--${letterClass(letter)}, var(--text))` }}>
                              {letter} ({fmtGpa(gp)})
                            </option>
                          ))}
                        </>
                      )}
                      </select>;
                    })()}
                  </td> : null}
                  <td>
                      <CourseMoveMenu
                        course={c}
                        semesters={semesters}
                        isHighSchool={isHighSchool}
                        academicPeriodOptions={academicPeriodOptions}
                      classLabels={classLabels}
                      selectedLabels={selectedCourseLabels(c)}
                      onLabelsChange={(labelIds) => updateCourseLabels(c, labelIds)}
                        onMove={(semesterId) => moveCourse(c.id, semesterId)}
                        onMoveAcademicPeriod={(periodKey) => moveCourseToAcademicPeriod(c.id, periodKey)}
                      onTermOverride={(raw) => setOverride(c.id, raw)}
                      gpaWeightTags={weightedGpa ? gpaSettings.gpa_weight_tags || [] : []}
                      onGpaWeightChange={(tag) => setGpaWeight(c.id, tag)}
                      onDelete={() => removeCourse(c)}
                    />
                  </td>
                </tr>
              ))}
        </tbody>
      </table>
        )}
        {!isHighSchool ? <form className="row course-add-form" onSubmit={addCourse}>
          {classType === "named" ? <label className="course-name-field">
            <span className="muted">Course</span>
            <span className="missing-field-wrap"><input className="input" placeholder="Course name" value={courseName} aria-label="Course name" onChange={(e) => setCourseName(e.target.value)} /><MissingFieldOutline validation={validation} field="name" missing={!courseName.trim()} /></span>
          </label> : <div className="course-code-box">
            <MissingFieldOutline validation={validation} field="department" missing={!department.trim() && !courseNumber.trim() && validation.fields.includes("number")} shared />
            <label>
              <span className="muted">Course</span>
              <span className="missing-field-wrap"><input
                className="input"
                placeholder="MAE"
                value={department}
                style={{ width: `${Math.max(60, department.length * 10 + 20)}px` }}
                onChange={(e) => setDepartment(e.target.value)}
              /><MissingFieldOutline validation={validation} field="department" missing={!department.trim() && !!courseNumber.trim()} /></span>
            </label>
            <label>
              <span className="muted">Code</span>
              <span className="missing-field-wrap"><input
                className="input"
                type="text"
                inputMode="numeric"
                placeholder="310"
                value={courseNumber}
                onChange={(e) => setCourseNumber(e.target.value.replace(/\D/g, ""))}
              /><MissingFieldOutline validation={validation} field="number" missing={!courseNumber.trim() && !!department.trim()} /></span>
            </label>
          </div>}
          {gpaSettings.gpa_basis !== "classes" ? <label className="course-credits-field">
            <span className="muted">Credits</span>
            <span className="missing-field-wrap"><input
              className="input"
              value={credits}
              placeholder="3"
              aria-label={creditTerms.label}
              onChange={(e) => setCredits(e.target.value)}
            /><MissingFieldOutline validation={validation} field="credits" missing={!credits.trim() || !Number.isFinite(Number(credits)) || Number(credits) <= 0} /></span>
          </label> : null}
          <button className={`btn ${canAddCourse ? "primary" : ""}`.trim()} type="submit">
            Add class
          </button>
        </form> : null}
      </div>

      <SemesterProgressChart
        semesterId={current.id}
        locked={Boolean(current.progression_locked)}
        onLock={async (nextLocked) => {
          try {
            await api.patchSemester(current.id, { progression_locked: nextLocked });
            onChange?.();
          } catch (err) {
            warning(err.message);
          }
        }}
        onToast={(message) => warning(message)}
        weightedGpa={weightedGpa}
        currentGpa={termGpa}
        currentWgpa={termWgpa}
        currentScore={current.term_score}
        courses={courses}
        targetGp={Number(gpaSettings.target_gp ?? 4)}
        gpaBasis={gpaSettings.gpa_basis || "credits"}
        highSchoolMode={isHighSchool}
        colorAssignmentGrades={colorAssignmentGrades}
        primaryColor={primaryColor}
        showScore={showScore}
        hasGpaOverrides={courses.some((course) => course.gp_override != null || course.pass_fail_override != null)}
      />

      <section id="exam-impact" className="panel" style={{ marginTop: 16 }}>
        <div className="tooltip-heading">
          <h2>Exam vs tests</h2>
          <Tooltip text="Pick the test and exam categories for each class. Δ is exam percent minus the test average; letter compares the course with and without the exam counting." />
        </div>
        <ExamImpactStats
          summary={{
            avg_delta: averageDelta(courses),
            letter_up: courses.filter((c) => c.exam_impact?.letter_change === "up").length,
            letter_down: courses.filter((c) => c.exam_impact?.letter_change === "down").length,
            letter_same: courses.filter((c) => c.exam_impact?.letter_change === "same").length,
          }}
        />
        <ExamImpactTable courses={courses} onPatch={patchExamCats} gradebookId={gradebookId} />
      </section>
    </div>
  );
}

function averageDelta(courses) {
  const deltas = (courses || []).map((c) => c.exam_impact?.delta).filter((n) => n != null && !Number.isNaN(n));
  if (!deltas.length) return null;
  return deltas.reduce((sum, n) => sum + n, 0) / deltas.length;
}

function HighSchoolOverallView({ academicPeriodName, academicYearKey, terms, semesters, termSemesters = [], courses, termWeights = {}, overallRounding = {}, overallClasses = [], termLabel = "Semester", weightedGpa = false, gpaSettings = {}, onSelectTerm, onEditPeriodName, onDeletePeriod, onChange }) {
  const [overrides, setOverrides] = useState(() => ({}));
  const [overrideBusy, setOverrideBusy] = useState(false);
  const showScore = useShowScore();
  const roundTermPercents = overallRounding.roundTermPercents === true;
  const roundOverallPercent = overallRounding.roundOverallPercent === true;
  const rows = useMemo(() => {
    const groups = new Map();
    for (const semester of semesters) {
      const seen = new Map();
      for (const course of courses.filter((item) => String(item.semester_id) === String(semester.id))) {
        const code = String(course.code || "").trim();
        const key = code.toLowerCase();
        if (!key) continue;
        const count = (seen.get(key) || 0) + 1;
        seen.set(key, count);
        const group = groups.get(key) || { code, count: 0, representative: course };
        group.count = Math.max(group.count, count);
        groups.set(key, group);
      }
    }
    return [...groups.values()]
      .flatMap((group) => Array.from({ length: group.count }, (_, occurrence) => ({
        key: `${group.code.toLowerCase()}-${occurrence}`,
        code: group.code,
        occurrence,
        label: occurrence === 0 && group.count === 1 ? group.code : `${group.code} (${occurrence + 1})`,
      })))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
  }, [courses, semesters]);
  // Use the same explicit term-to-semester mapping as the term switch. Falling
  // back to a season or array index can associate a custom term with the wrong
  // semester, which makes unchecked cells appear in the Overall table.
  const semesterForTerm = (term, index) => termSemesters[index] || semesters.find((semester) => semester.season === term.season);
  const courseFor = (row, term, index) => {
    const semester = semesterForTerm(term, index);
    const found = courses
      .filter((course) => String(course.semester_id) === String(semester?.id) && String(course.code || "").trim().toLowerCase() === row.code.toLowerCase())
      .sort((a, b) => Number(a.id) - Number(b.id))[row.occurrence];
    if (!semester?.courses?.length) return found;
    const embedded = semester.courses
      .filter((course) => String(course.code || "").trim().toLowerCase() === row.code.toLowerCase())
      .sort((a, b) => Number(a.id) - Number(b.id))[row.occurrence];
    return embedded?.percent != null || embedded?.categories?.length ? embedded : found;
  };
  const displayPercent = (value) => {
    if (value == null || Number.isNaN(Number(value))) return "—";
    const n = Number(value);
    return `${Number.isInteger(n) ? n : Number(n.toFixed(2))}%`;
  };
  const displayRatio = (value) => {
    if (value == null || Number.isNaN(Number(value))) return "—";
    return String(Number(Number(value).toFixed(3)));
  };
  const coursePercent = (course) => {
    if (course?.gp_override === -1) return null;
    if (course?.gp_override != null) {
      const overrideRow = (course.scale || []).find((entry) => Number(entry.quality_points) === Number(course.gp_override));
      if (overrideRow?.min_percent != null) return Number(overrideRow.min_percent);
    }
    if (course?.percent != null && Number.isFinite(Number(course.percent))) return Number(course.percent);
    const categories = (course?.categories || []).filter((category) => category.percent != null && category.effective_weight != null);
    const totalWeight = categories.reduce((sum, category) => sum + Number(category.effective_weight || 0), 0);
    return totalWeight ? categories.reduce((sum, category) => sum + Number(category.percent) * Number(category.effective_weight), 0) / totalWeight : null;
  };
  const weightFor = (row, term, index) => {
    const existing = courseFor(row, term, index);
    if (!existing) return null;
    const included = terms.reduce((count, candidate, candidateIndex) => count + (courseFor(row, candidate, candidateIndex) ? 1 : 0), 0) || 1;
    const saved = termWeights[`${row.key}:${term.id}`];
    return saved == null ? 100 / included : Number(saved);
  };
  const rollups = rows.map((row) => {
    const termEntries = terms.map((term, index) => {
      const course = courseFor(row, term, index);
      const weight = weightFor(row, term, index);
      return course ? { course, weight } : null;
    });
    const entries = termEntries.filter(Boolean);
    const gradedEntries = entries.filter((entry) => coursePercent(entry.course) != null);
    const gradedWeight = gradedEntries.reduce((sum, entry) => sum + Number(entry.weight || 0), 0);
    const aggregatePercent = gradedWeight > 0
      ? gradedEntries.reduce((sum, entry) => sum + Number(roundPercentForCalculation(coursePercent(entry.course), roundTermPercents)) * Number(entry.weight || 0), 0) / gradedWeight
      : null;
    const calculatedPercent = aggregatePercent == null
      ? null
      : roundPercentForCalculation(aggregatePercent, roundOverallPercent);
    const representative = entries[0]?.course;
    const backendClass = overallClasses.find((item) => (
      String(item.period) === String(academicYearKey)
      && String(item.code || "").trim().toLowerCase() === row.code.toLowerCase()
      && Number(item.occurrence) === Number(row.occurrence)
    ));
    const backendGrade = backendClass?.letter
      ? { letter: backendClass.letter, quality_points: backendClass.quality_points }
      : null;
    // A high-school class's unit share is based on the terms defined for the
    // academic period, not on how many of those terms already have grades.
    // That keeps a three-term class at one full unit even when its third grade
    // has not been entered yet.
    const classCredit = terms.length ? entries.length / terms.length : null;
    // A locally selected null means the user intentionally cleared the final
    // override. Do not fall back to the stale server value in that case.
    const hasLocalOverride = Object.prototype.hasOwnProperty.call(overrides, row.key);
    const override = hasLocalOverride ? overrides[row.key] : representative?.final_gp_override ?? null;
    const overriddenGrade = override != null && override !== -1
      ? representative?.scale?.find((entry) => Number(entry.quality_points) === Number(override))
      : null;
    const grade = overriddenGrade || backendGrade || (calculatedPercent == null ? { letter: null, quality_points: null } : gradeFromPercent(calculatedPercent, representative?.scale, representative?.grade_rounding ?? null));
    const unweightedGp = override === -1 ? null : (overriddenGrade?.quality_points ?? backendClass?.quality_points ?? grade.quality_points ?? representative?.natural_quality_points ?? representative?.quality_points ?? null);
    const periodWeightBoost = Math.max(
      0,
      ...termEntries.map((entry) => Number(entry?.course?.gpa_weight_boost) || 0),
    );
    const rawWeightedGp = unweightedGp == null ? null : (backendClass?.weighted_quality_points ?? Number(unweightedGp) + periodWeightBoost);
    const cap = gpaSettings.gpa_cap == null || gpaSettings.gpa_cap === "" ? null : Number(gpaSettings.gpa_cap);
    const weightedGp = rawWeightedGp == null
      ? null
      : (Number.isFinite(cap) ? Math.min(Number(unweightedGp), cap) : Number(unweightedGp))
        + (Number(rawWeightedGp) - Number(unweightedGp));
    const overallScore = unweightedGp == null
      ? null
      : termScore(unweightedGp, Number(classCredit || 0), Number(gpaSettings.target_gp ?? 4));
    return { row, entries: termEntries, aggregatePercent: backendClass?.percent ?? backendClass?.overall_percent ?? aggregatePercent, calculatedPercent, representative, grade, unweightedGp, weightedGp, overallScore, classCredit, override };
  });
  const graded = rollups.filter((item) => item.unweightedGp != null);
  const semesterGpa = graded.length ? graded.reduce((sum, item) => sum + Number(item.unweightedGp), 0) / graded.length : null;
  const semesterGpaCap = gpaSettings.gpa_cap == null || gpaSettings.gpa_cap === "" ? null : Number(gpaSettings.gpa_cap);
  const cappedSemesterGpa = semesterGpa != null && Number.isFinite(semesterGpaCap) ? Math.min(semesterGpa, semesterGpaCap) : semesterGpa;
  const semesterWgpa = weightedGpa && graded.length ? graded.reduce((sum, item) => sum + Number(item.weightedGp), 0) / graded.length : null;
  const targetGp = Number(gpaSettings.target_gp ?? 4);
  const unweightedScore = graded.length
    ? graded.reduce((sum, item) => sum + termScore(item.unweightedGp, Number(item.classCredit || 0), targetGp), 0)
    : null;
  const unitBreakdown = useMemo(() => {
    const counts = new Map();
    graded.forEach((item) => {
      const units = Number(item.classCredit);
      if (!Number.isFinite(units) || units <= 0) return;
      const key = Number(units.toFixed(3)).toString();
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return [...counts.entries()]
      .map(([units, count]) => ({ units, count }))
      .sort((a, b) => Number(b.units) - Number(a.units));
  }, [graded]);
  const unitTotal = useMemo(
    () => unitBreakdown.reduce((sum, row) => sum + Number(row.units) * row.count, 0),
    [unitBreakdown]
  );
  const gradeClass = (item) => courseGradeClass({ ...(item.representative || {}), letter: item.grade.letter || item.representative?.letter, percent: item.calculatedPercent, gp_override: null });
  async function updateOverride(item, raw) {
    setOverrideBusy(true);
    const value = raw === "na" ? -1 : raw === "" ? null : Number(raw);
    try {
      await Promise.all(item.entries.filter(Boolean).map((entry) => api.patchCourse(entry.course.id, { final_gp_override: value })));
      setOverrides((current) => ({ ...current, [item.row.key]: value }));
      await onChange?.();
    } finally {
      setOverrideBusy(false);
    }
  }

  return <>
    <div className="topbar">
      <div className="gradebook-title-row"><h1>{academicPeriodName}</h1><button type="button" className="cat-gear" aria-label={`Edit ${academicPeriodName} name`} onClick={onEditPeriodName}><span className="pencil-icon" aria-hidden="true">✎</span></button><div className="semester-term-picker header-semester-term-picker title-semester-term-picker" aria-label="Term to display"><div className="view-toggle semester-term-toggle" role="group" aria-label="Term to display">
        {terms.map((term, index) => { const semester = termSemesters[index] || semesters.find((item) => item.season === term.season); return <button key={term.id} className="btn small" type="button" onClick={() => onSelectTerm(semester?.id || `new:${term.id}`)}>{term.name}</button>; })}
        <span className="term-toggle-divider" aria-hidden="true" />
        <button className="btn small primary" type="button" aria-pressed="true">Overall</button>
      </div></div></div>
      <div className="row topbar-actions"><button className="btn danger" type="button" onClick={onDeletePeriod}>Delete Period</button></div>
    </div>
    <div className="grid-stats semester-stats high-school-semester-stats high-school-overall-stats">
      <div className="stat"><div className="label">Period GPA</div><div className="value">{fmtGpa(cappedSemesterGpa)}</div></div>
      {weightedGpa ? <div className="stat"><div className="label">Period WGPA</div><div className="value">{fmtGpa(semesterWgpa)}</div></div> : null}
      <div className="stat stat-info-hover" tabIndex={0} aria-describedby={`overall-classes-info-${academicYearKey}`}>
        <div className="label">Period Classes</div>
        <div className="value mono">{graded.length}</div>
        <p className="stat-info-hover-bubble" id={`overall-classes-info-${academicYearKey}`} role="note">
          <span>Total units: {Number(unitTotal.toFixed(3)).toString()}</span>
          {unitBreakdown.length ? unitBreakdown.map((row) => (
            <span key={row.units}>{row.units}-unit classes: {row.count}</span>
          )) : <span>No units yet</span>}
        </p>
      </div>
      {showScore ? <div className="stat"><div className="label">Unweighted Score</div><div className={`value ${unweightedScore == null ? "" : scoreClass(unweightedScore)}`}>{fmtScore(unweightedScore)}</div></div> : null}
    </div>
    <section className="panel table-wrap high-school-overall-wrap">
      <table className="high-school-overall-table">
        <thead><tr><th>Class</th>{terms.map((term) => <th key={term.id}>{term.name}</th>)}<th>Overall</th><th>Final Override</th></tr></thead>
        <tbody>{rollups.map((item) => <tr key={item.row.key}>
          <th>{item.row.label}<div className="overall-class-length">{displayRatio(item.classCredit)} Units</div></th>
          {terms.map((term, index) => { const entry = item.entries[index]; return <td key={term.id}>{entry ? <><div className={`overall-cell-grade ${entry.course.gp_override === -1 ? "letter-neutral" : courseGradeClass(entry.course)}`}>{displayPercent(coursePercent(entry.course))}</div><div className="overall-cell-weight">({displayPercent(entry.weight)})</div></> : null}</td>; })}
          <td className="overall-class-summary">{item.representative ? <>{showScore ? <div className={`overall-cell-score ${item.overallScore == null ? "muted" : scoreClass(item.overallScore)}`}>Score: {fmtScore(item.overallScore)}{item.override != null ? <span className="grade-override-marker numeric-override-marker" aria-label="Grade overridden">*</span> : null}</div> : null}<div className={`overall-class-grade ${gradeClass(item)}`}><span>{item.grade.letter || "—"}</span> <span className="mono overall-class-unweighted-gp">{fmtGpa(item.unweightedGp)}{item.override != null ? <span className="grade-override-marker numeric-override-marker" aria-label="Grade overridden">*</span> : null}</span></div>{weightedGpa ? <div className={`overall-weighted-gp ${isNeutralWeightedGp(item.representative, item.unweightedGp, item.weightedGp) ? "weighted-gp-neutral" : ""}`}>WGP: <span className="mono">{fmtGpa(item.weightedGp)}{item.override != null ? <span className="grade-override-marker numeric-override-marker" aria-label="Grade overridden">*</span> : null}</span></div> : null}</> : null}</td>
          <td className="overall-class-override">{item.representative ? <select className={`select override-select ${item.override == null ? "is-none" : ""} ${overrideGradeClass(item.override == null ? "" : item.override === -1 ? "na" : String(item.override), gpOptions(item.representative))}`} value={item.override == null ? "" : item.override === -1 ? "na" : String(item.override)} style={overrideGradeClass(item.override == null ? "" : item.override === -1 ? "na" : String(item.override), gpOptions(item.representative)) ? { color: `var(--${overrideGradeClass(String(item.override), gpOptions(item.representative))}, var(--text))` } : undefined} aria-label={`${item.row.label} final override`} onChange={(event) => updateOverride(item, event.target.value)}><option value="">None</option><option value="na">N/A</option>{gpOptions(item.representative).map(([letter, gp]) => <option key={letter} value={gp} className={letterClass(letter)} style={{ color: `var(--${letterClass(letter)}, var(--text))` }}>{letter} ({fmtGpa(gp)})</option>)}</select> : null}</td>
         </tr>)}{!rollups.length ? <tr><td colSpan={terms.length + 3} className="muted">No classes in this academic period yet.</td></tr> : null}</tbody>
      </table>
    </section>
  </>;
}

function AcademicPeriodNameModal({ name, onClose, onSave }) {
  const [draft, setDraft] = useState(name || "");

  return createPortal(
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <form className="modal-panel" onClick={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); const next = draft.trim(); if (next) onSave(next); }} role="dialog" aria-modal="true" aria-labelledby="academic-period-name-title">
        <h2 id="academic-period-name-title">Edit academic period name</h2>
        <label className="muted">Name<input className="input" value={draft} autoFocus onChange={(event) => setDraft(event.target.value)} /></label>
        <div className="modal-actions"><span /><div className="row"><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn primary" type="submit">Save name</button></div></div>
      </form>
    </div>,
    document.body,
  );
}

function InlineClassNameInput({ row, disabled = false, onSave }) {
  const [draft, setDraft] = useState(row.code || "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(row.code || "");
  }, [row.key, row.code]);

  async function commit() {
    const next = draft.trim();
    const current = String(row.code || "").trim();
    if (!next || next === current || saving) {
      setDraft(current);
      return;
    }
    setSaving(true);
    try {
      const saved = await onSave?.(row, next);
      setDraft(saved === false ? current : next);
    } finally {
      setSaving(false);
    }
  }

  return (
    <input
      className="high-school-class-name-input"
      value={draft}
      disabled={disabled || saving}
      aria-label={`Class name for ${row.label}`}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          setDraft((current) => String(row.code || current));
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function MissingFieldOutline({ validation, field, missing, shared = false }) {
  if (!missing || !validation.fields.includes(field)) return null;
  return <svg key={validation.attempt} className={`missing-field-outline${shared ? " missing-field-outline-shared" : ""}`} aria-hidden="true">
    <rect x="1" y="1" width="calc(100% - 2px)" height="calc(100% - 2px)" rx="9" pathLength="100" />
  </svg>;
}

function HighSchoolTermsModal({ academicPeriods = [], terms, semesters, courses, classLabels = [], courseLabels = {}, onClassLabelsChange, currentSemesterId, academicYearKey, periodName, classType = "alphanumeric", matrixMode: requestedMatrixMode = "terms", weightedGpa = false, gpaWeightTags = [], onGpaWeightChange, termWeights = {}, onTermWeightsChange, onPeriodNameChange, onTermsChange, onChange, onClose, onSemesterCreated, modeToggle = null, page = false, showModeToggle = true }) {
  const { push, warning } = useToasts();
  const [newClass, setNewClass] = useState("");
  const [newClassDepartment, setNewClassDepartment] = useState("");
  const [newClassNumber, setNewClassNumber] = useState("");
  const [validation, setValidation] = useState({ fields: [], attempt: 0 });
  const [periodDraft, setPeriodDraft] = useState(periodName || "");
  const [busy, setBusy] = useState(false);
  const [matrixMode, setMatrixMode] = useState(requestedMatrixMode);
  const [editClasses, setEditClasses] = useState(!page || !showModeToggle);
  const [weights, setWeights] = useState(termWeights);
  const [termNameDrafts, setTermNameDrafts] = useState(() => Object.fromEntries(terms.map((term) => [term.id, term.name])));
  const termNameBeforeEdit = useRef({});
  useEffect(() => {
    setMatrixMode(requestedMatrixMode);
  }, [requestedMatrixMode]);
  useEffect(() => {
    setTermNameDrafts((current) => {
      const next = {};
      terms.forEach((term) => {
        next[term.id] = Object.prototype.hasOwnProperty.call(current, term.id) ? current[term.id] : term.name;
      });
      return next;
    });
  }, [terms]);
  const termForSemester = (semester) => terms.find((term) => term.season === semester.season);
  const semesterForTerm = (term) => semesters.find((semester) => semester.season === term.season);
  const rows = useMemo(() => {
    const groups = new Map();
    for (const semester of semesters) {
      const seenInTerm = new Map();
      for (const course of courses.filter((item) => item.semester_id === semester.id)) {
        const key = String(course.code || "").trim().toLowerCase();
        const current = groups.get(key) || { code: String(course.code || "").trim(), count: 0, representative: course };
        const termCount = (seenInTerm.get(key) || 0) + 1;
        seenInTerm.set(key, termCount);
        current.count = Math.max(current.count, termCount);
        current.representative = current.representative || course;
        groups.set(key, current);
      }
    }
    return [...groups.values()]
      .flatMap((group) => Array.from({ length: group.count }, (_, index) => ({
        key: `${group.code.toLowerCase()}-${index}`,
        code: group.code,
        occurrence: index,
        label: index === 0 && group.count === 1 ? group.code : `${group.code} (${index + 1})`,
      })))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
  }, [courses, semesters]);
  const classColumnChars = useMemo(
    () => Math.min(30, Math.max(5, ...rows.map((row) => String(row.label || "").length))),
    [rows]
  );

  const coursesForRow = (row) => semesters.flatMap((semester) => {
    const matches = courses
      .filter((course) => course.semester_id === semester.id && String(course.code || "").trim().toLowerCase() === row.code.toLowerCase())
      .sort((a, b) => Number(a.id) - Number(b.id));
    return matches[row.occurrence] ? [matches[row.occurrence]] : [];
  });

  function classWeightValue(row) {
    const boostByTag = new Map(gpaWeightTags.map((tag) => [String(tag.id), Number(tag.boost) || 0]));
    return coursesForRow(row)
      .sort((a, b) => (
        (boostByTag.get(String(b.gpa_weight_tag || "unweighted")) || 0)
        - (boostByTag.get(String(a.gpa_weight_tag || "unweighted")) || 0)
      ))
      .map((course) => course.gpa_weight_tag || "unweighted")[0] || "unweighted";
  }

  function classLabelIds(row) {
    return [...new Set(coursesForRow(row).flatMap((course) => courseLabels?.[String(course.id)] || []))];
  }

  async function renameClass(row, name) {
    const course = coursesForRow(row)[0];
    if (!course) return false;
    setBusy(true);
    try {
      await api.patchCourse(course.id, { code: name });
      await onChange?.();
      return true;
    } catch (err) {
      warning(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function updateClassWeight(row, value) {
    const course = coursesForRow(row)[0];
    if (!course || !onGpaWeightChange) return;
    setBusy(true);
    try {
      await onGpaWeightChange(course.id, value);
    } catch (err) {
      warning(err.message);
    } finally {
      setBusy(false);
    }
  }

  function moveTerm(index, direction) {
    const next = [...terms];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    applyTermChange(next);
  }

  function reorderTerm(fromIndex, toIndex) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= terms.length || toIndex >= terms.length) return;
    const next = [...terms];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    applyTermChange(next);
  }

  function addTerm() {
    const id = `term-${Date.now()}`;
    const usedNames = new Set(terms.map((term) => normalizedName(term.name)));
    let nextNumber = terms.length + 1;
    while (usedNames.has(`term ${nextNumber}`)) nextNumber += 1;
    applyTermChange([...terms, { id, season: id, name: `Term ${nextNumber}` }]);
  }

  function requestDeleteTerm(term) {
    const semester = semesterForTerm(term);
    push({
      id: `delete-term-${academicYearKey}-${term.id}`,
      type: "persistent",
      title: "Delete term?",
      message: `Delete ${term.name} and its classes? This can not be undone.`,
      confirmLabel: "Delete term",
      onConfirm: async () => {
        setBusy(true);
        try {
          if (semester) await api.deleteSemester(semester.id);
          onTermsChange(terms.filter((item) => item.id !== term.id));
          await onChange();
        } catch (err) {
          warning(err.message);
        } finally {
          setBusy(false);
        }
      },
    });
  }

  function applyTermChange(next) {
    const seen = new Set();
    const reserved = next.some((term) => RESERVED_TERM_NAMES.has(normalizedName(term.name)));
    if (reserved) {
      warning("Term names can not be Settings or Overall.");
      return;
    }
    const duplicate = next.find((term) => {
      const name = normalizedName(term.name);
      if (!name) return false;
      if (seen.has(name)) return true;
      seen.add(name);
      return false;
    });
    if (duplicate) {
      warning("Term names must be unique within an academic period.");
      return;
    }
    onTermsChange(next);
  }

  function editTermName(term, name) {
    setTermNameDrafts((current) => ({ ...current, [term.id]: name }));
  }

  function finishTermNameEdit(term, name) {
    const previous = termNameBeforeEdit.current[term.id] || term.name || "Term";
    const trimmed = name.trim();
    if (!trimmed || RESERVED_TERM_NAMES.has(normalizedName(trimmed)) || terms.some((item) => item.id !== term.id && normalizedName(item.name) === normalizedName(trimmed))) {
      if (RESERVED_TERM_NAMES.has(normalizedName(trimmed)) || terms.some((item) => item.id !== term.id && normalizedName(item.name) === normalizedName(trimmed))) warning("Term names must be unique and can not be Settings or Overall.");
      setTermNameDrafts((current) => ({ ...current, [term.id]: previous }));
      return;
    }
    setTermNameDrafts((current) => ({ ...current, [term.id]: trimmed }));
    if (trimmed !== term.name) onTermsChange(terms.map((item) => item.id === term.id ? { ...item, name: trimmed } : item));
  }

  function savePeriodName() {
    const fallback = `${academicYearKey}–${String(Number(academicYearKey) + 1).slice(-2)}`;
    const next = periodDraft.trim() || fallback;
    const duplicate = academicPeriods.some((period) => String(period.key) !== String(academicYearKey) && normalizedName(period.label) === normalizedName(next));
    if (duplicate) {
      warning("Academic period names must be unique.");
      setPeriodDraft(periodName || fallback);
      return;
    }
    setPeriodDraft(next);
    onPeriodNameChange?.(next);
  }

  async function ensureSemester(term) {
    const existing = semesterForTerm(term);
    if (existing) return existing;
    const start = Number(academicYearKey) || new Date().getFullYear();
    const year = ["spring", "summer"].includes(term.season) ? start + 1 : start;
    const created = await api.createSemester({ year, season: term.season, included: true });
    await onSemesterCreated?.(created);
    return created;
  }

  async function toggleCourse(term, row, checked) {
    setBusy(true);
    try {
      let semester = await ensureSemester(term);
      if (!semester) return;
      const matching = courses.filter((course) => course.semester_id === semester.id && String(course.code || "").trim().toLowerCase() === row.code.toLowerCase());
      const existing = matching[row.occurrence];
      if (checked && !existing) {
        await api.createCourse({ semester_id: semester.id, code: row.code, credits: 3, bonus_mode: "none" });
      } else if (!checked && existing) {
        await api.deleteCourse(existing.id);
      }
      await onChange();
    } catch (err) {
      warning(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function addClass(event) {
    event.preventDefault();
    const missing = classType === "alphanumeric"
      ? [!newClassDepartment.trim() && "department", !newClassNumber.trim() && "number"].filter(Boolean)
      : (!newClass.trim() ? ["name"] : []);
    if (missing.length) {
      setValidation((previous) => ({ fields: missing, attempt: previous.attempt + 1 }));
      return;
    }
    const code = classType === "alphanumeric"
      ? [newClassDepartment.trim(), newClassNumber.trim()].filter(Boolean).join(" ")
      : newClass.trim();
    if (!code) return;
    setBusy(true);
    try {
      const targetTerm = terms[0];
      const semester = targetTerm ? await ensureSemester(targetTerm) : semesters.find((item) => String(item.id) === String(currentSemesterId));
      if (!semester) return;
      await api.createCourse({ semester_id: semester.id, code, credits: 3, bonus_mode: "none" });
      setNewClass("");
      setNewClassDepartment("");
      setNewClassNumber("");
      await onChange();
    } catch (err) {
      warning(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeClassRow(row) {
    push({
      id: `delete-class-${academicYearKey}-${row.key}`,
      type: "persistent",
      title: "Remove class?",
      message: `Remove ${row.label} from this academic period? This removes the class and its grades from every term where it is present.`,
      confirmLabel: "Remove class",
      onConfirm: async () => {
        setBusy(true);
        try {
          const matches = semesters.flatMap((semester) => courses
            .filter((course) => course.semester_id === semester.id && String(course.code || "").trim().toLowerCase() === row.code.toLowerCase())
            .sort((a, b) => Number(a.id) - Number(b.id))
          );
          const targets = semesters.flatMap((semester) => courses
            .filter((course) => course.semester_id === semester.id && String(course.code || "").trim().toLowerCase() === row.code.toLowerCase())
            .sort((a, b) => Number(a.id) - Number(b.id))
            .slice(row.occurrence, row.occurrence + 1)
          );
          if (matches.length && targets.length) await Promise.all(targets.map((course) => api.deleteCourse(course.id)));
          await onChange();
          window.dispatchEvent(new Event("grade-snapshots-updated"));
        } catch (err) {
          warning(err.message);
        } finally {
          setBusy(false);
        }
      },
    });
  }

  const classWeightTable = (
    <div className="high-school-class-weight-editor">
      {gpaWeightTags.length ? (
        <table className="high-school-class-weight-matrix">
          <thead><tr><th>Class</th><th>Class Labels</th><th>WGPA Weight</th></tr></thead>
          <tbody>
            {rows.map((row) => {
              const course = coursesForRow(row)[0];
              return <tr key={row.key}>
                <th><InlineClassNameInput row={row} disabled={busy} onSave={renameClass} /></th>
                <td>
                  {course ? <ClassLabelPicker
                    course={course}
                    classLabels={classLabels}
                    selectedLabels={classLabelIds(row)}
                    onLabelsChange={(labelIds) => onClassLabelsChange?.(course, labelIds)}
                  /> : null}
                </td>
                <td>
                  <select
                    className="select"
                    value={classWeightValue(row)}
                    disabled={busy || !course}
                    aria-label={`WGPA Weight for ${row.label}`}
                    onChange={(event) => updateClassWeight(row, event.target.value)}
                  >
                    {gpaWeightTags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}{Number(tag.boost) ? ` (+${tag.boost})` : ""}</option>)}
                  </select>
                </td>
              </tr>;
            })}
            {!rows.length ? <tr><td colSpan={3} className="muted">No classes in this academic year yet.</td></tr> : null}
          </tbody>
        </table>
      ) : <p className="muted">No WGPA weights are configured.</p>}
    </div>
  );

  const content = (
        <div className={page ? "panel high-school-terms-page" : "modal-panel high-school-terms-modal"} onClick={(event) => event.stopPropagation()} role={page ? undefined : "dialog"} aria-modal={page ? undefined : "true"} aria-label="Term settings">
        {!page ? <div className="row modal-heading-row modal-heading-actions"><span /><button className="btn small" type="button" onClick={onClose}>Done</button></div> : null}
        {modeToggle}
        <div className="high-school-class-matrix-wrap">
           <div className="row modal-heading-row"><div>{!showModeToggle ? <p className="muted">{matrixMode === "classWeights" ? "Assign the WGPA weight used for each class." : "Checked cells indicate that the class was taken in that term. Leftmost columns occur first in the academic year. Adjust the weight assigned to each class grade by term, affecting how the final grade is calculated."}</p> : null}</div>{showModeToggle ? <div className="view-toggle" role="group" aria-label="Class list mode"><button className={`btn small ${!editClasses ? "primary" : ""}`} type="button" onClick={() => setEditClasses(false)}>Class List</button><button className={`btn small ${editClasses ? "primary" : ""}`} type="button" onClick={() => setEditClasses(true)}>Edit Classes</button></div> : null}</div>
           {matrixMode === "classWeights" ? classWeightTable : showModeToggle && !editClasses ? <div className="high-school-class-list">{rows.length ? rows.map((row) => <div className="high-school-class-list-row" key={row.key}>{row.label}</div>) : <p className="muted">No classes in this academic period yet.</p>}</div> : <>
           {showModeToggle ? <div className="high-school-class-matrix-heading"><h3>Classes by term</h3><p className="muted">Checked cells indicate that the class was taken in that term. Leftmost columns occur first in the academic year.</p></div> : null}
           <table className="high-school-class-matrix" style={{ "--term-count": terms.length, "--class-column-chars": classColumnChars }}>
            <thead><tr><th>Class</th>{terms.map((term, index) => { const draftName = termNameDrafts[term.id] ?? term.name; return <th key={term.id} className="high-school-term-header"><div className="high-school-term-header-content"><button className="high-school-term-delete" type="button" aria-label={`Delete ${term.name} term`} disabled={busy} onClick={() => requestDeleteTerm(term)}>×</button><input className="high-school-term-header-input" style={{ width: `${Math.max(3, String(draftName || "").length)}ch` }} value={draftName} aria-label={`${term.name} term name`} onFocus={() => { termNameBeforeEdit.current[term.id] = termNameDrafts[term.id] ?? term.name; }} onChange={(event) => editTermName(term, event.target.value)} onBlur={(event) => finishTermNameEdit(term, event.target.value)} /><button className="high-school-term-drag" type="button" aria-label={`Move ${term.name} right`} disabled={index === terms.length - 1} onClick={() => reorderTerm(index, index + 1)}>→</button></div></th>; })}<th className="high-school-term-add-header"><div className="high-school-term-add-control"><span className="high-school-term-add-label">Add Term</span><button className="btn small" type="button" aria-label="Add term" onClick={addTerm}>+</button></div></th></tr></thead>
            <tbody>
              {rows.map((row) => <tr key={row.key}>
                 <th><InlineClassNameInput row={row} disabled={busy} onSave={renameClass} /></th>
                {terms.map((term) => {
                  const semester = semesterForTerm(term);
                  const matching = courses.filter((course) => course.semester_id === semester?.id && String(course.code || "").trim().toLowerCase() === row.code.toLowerCase());
                  if (matrixMode === "weights") {
                    const includedTerms = terms.filter((candidate) => {
                      const candidateSemester = semesterForTerm(candidate);
                      return courses.filter((item) => item.semester_id === candidateSemester?.id && String(item.code || "").trim().toLowerCase() === row.code.toLowerCase()).length > row.occurrence;
                    }).length || 1;
                    const key = `${row.key}:${term.id}`;
                    const saved = weights[key];
                    const initial = saved != null ? Number(saved) : 100 / includedTerms;
                    const formatWeight = (value) => Number.isInteger(Number(value)) ? String(Number(value)) : Number(Number(value).toFixed(2)).toString();
                    return <td key={term.id}>{matching[row.occurrence] ? <input className="term-weight-input" inputMode="decimal" placeholder="%" defaultValue={`${formatWeight(initial)}%`} onFocus={(event) => { event.target.value = event.target.value.replace(/%$/, ""); }} onBlur={(event) => { const value = event.target.value.replace(/%$/, "").trim(); const next = { ...weights }; if (value && Number.isFinite(Number(value))) { const precise = Math.min(100, Math.max(0, Number(Number(value).toFixed(5)))); next[key] = precise; event.target.value = `${formatWeight(precise)}%`; } setWeights(next); onTermWeightsChange?.(next); }} aria-label={`${row.label} weight in ${term.name}`} /> : null}</td>;
                  }
                  return <td key={term.id}><input type="checkbox" checked={Boolean(matching[row.occurrence])} disabled={busy} aria-label={`${row.label} taken in ${term.name}`} onChange={(event) => toggleCourse(term, row, event.target.checked)} /></td>;
                })}
                <td><button className="btn small danger matrix-remove" type="button" disabled={busy} aria-label={`Remove ${row.label}`} onClick={() => removeClassRow(row)}>×</button></td>
              </tr>)}
              {!rows.length ? <tr><td colSpan={terms.length + 2} className="muted">No classes in this academic year yet.</td></tr> : null}
            </tbody>
          </table>
          <form className="high-school-class-add" onSubmit={addClass}>
            {classType === "alphanumeric" ? <div className="course-code-box">
              <label><span className="muted">Course</span><span className="missing-field-wrap"><input className="input" value={newClassDepartment} placeholder="MAE" aria-label="Course" onChange={(event) => setNewClassDepartment(event.target.value)} /><MissingFieldOutline validation={validation} field="department" missing={!newClassDepartment.trim()} /></span></label>
              <label><span className="muted">Code</span><span className="missing-field-wrap"><input className="input" value={newClassNumber} placeholder="310" aria-label="Code" onChange={(event) => setNewClassNumber(event.target.value.replace(/\D/g, ""))} /><MissingFieldOutline validation={validation} field="number" missing={!newClassNumber.trim()} /></span></label>
            </div> : <span className="missing-field-wrap high-school-new-class"><input className="input" value={newClass} placeholder="Add a class (e.g. Algebra II)" aria-label="New class" onChange={(event) => setNewClass(event.target.value)} /><MissingFieldOutline validation={validation} field="name" missing={!newClass.trim()} /></span>}
            <button className="btn small" type="submit" disabled={busy}>Add class</button>
          </form>
          </>}
        </div>
      </div>
  );
  if (page) return content;
  return createPortal(
    <div className="modal-backdrop" onClick={onClose} role="presentation">{content}</div>,
    document.body,
  );
}

function SemesterSettingsModal({ year, season, termOptions = [], error, onYear, onSeason, onClose, onSubmit }) {
  useEffect(() => {
    function onKey(event) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <form
        className="modal-panel"
        onClick={(event) => event.stopPropagation()}
        onSubmit={onSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="semester-settings-title"
      >
        <h2 id="semester-settings-title">Semester settings</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Change the year or term to rename this semester (for example 2025 Spring).
        </p>
        <div className="modal-fields">
          <label className="muted">
            Year
            <input
              className="input"
              type="number"
              min="2000"
              max="2100"
              value={year}
              onChange={(event) => onYear(event.target.value)}
              autoFocus
            />
          </label>
          <label className="muted">
            Term
            <select className="select" value={season} onChange={(event) => onSeason(event.target.value)}>
              {(termOptions.length ? termOptions : SEASONS.map(([value, label]) => ({ id: value, name: label }))).map((term) => (
                <option key={term.id} value={term.id}>
                  {term.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error ? <p className="error">{error}</p> : null}
        <div className="modal-actions">
          <span />
          <div className="row">
            <button className="btn" type="button" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" type="submit">
              Save name
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body
  );
}

function ClassLabelPicker({ course, classLabels, selectedLabels, onLabelsChange }) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, ready: false });
  const pickerRef = useRef(null);
  const buttonRef = useRef(null);
  const popoverRef = useRef(null);
  const selected = new Set(selectedLabels.map(String));
  const selectedNames = classLabels.filter((label) => selected.has(String(label.id))).map((label) => label.name);

  useLayoutEffect(() => {
    if (!open) return undefined;
    function place() {
      const button = buttonRef.current;
      const popover = popoverRef.current;
      if (!button || !popover) return;
      const rect = button.getBoundingClientRect();
      const width = popover.offsetWidth;
      const height = popover.offsetHeight;
      const gap = 8;
      const pad = 8;
      const left = Math.min(
        Math.max(pad, rect.right - width),
        window.innerWidth - width - pad
      );
      const top = Math.min(rect.bottom + gap, window.innerHeight - height - pad);
      setCoords({ top, left: Math.max(pad, left), ready: true });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    function closePicker(event) {
      if (pickerRef.current?.contains(event.target) || popoverRef.current?.contains(event.target)) return;
      setOpen(false);
    }
    function closeOnEscape(event) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", closePicker);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closePicker);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div className="kebab-label-picker">
      <span className="kebab-label-caption">Class Labels:</span>
      <button
        className="kebab-item kebab-label-trigger"
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Class Labels: ${selectedNames.length ? selectedNames.join(", ") : "None"}`}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        <span className="kebab-label-value">{selectedNames.length ? selectedNames.join(", ") : "None"}</span>
        <span className="kebab-label-arrow" aria-hidden="true" />
      </button>
      {open ? (
        createPortal(
          <div
            className="kebab-label-popover"
            role="listbox"
            aria-label={`Class Labels for ${course.code}`}
            ref={popoverRef}
            style={{ top: coords.top, left: coords.left, visibility: coords.ready ? "visible" : "hidden" }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {classLabels.map((label) => (
              <label className="kebab-label-option" key={label.id}>
                <input
                  type="checkbox"
                  checked={selected.has(String(label.id))}
                  onChange={(event) => {
                    const next = new Set(selected);
                    if (event.target.checked) next.add(String(label.id));
                    else next.delete(String(label.id));
                    onLabelsChange?.([...next]);
                  }}
                />
                <span>{label.name}</span>
              </label>
            ))}
          </div>,
          document.body
        )
      ) : null}
    </div>
  );
}

function CourseMoveMenu({ course, semesters, isHighSchool = false, academicPeriodOptions = [], classLabels = [], selectedLabels = [], onLabelsChange, onMove, onMoveAcademicPeriod, onTermOverride, gpaWeightTags = [], onGpaWeightChange, onDelete }) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, ready: false });
  const wrapRef = useRef(null);
  const menuRef = useRef(null);
  const others = semesters.filter((s) => s.id !== course.semester_id && s.season !== "transfer");
  const currentPeriodKey = hsAcademicYearKey(semesters.find((item) => String(item.id) === String(course.semester_id)));

  useLayoutEffect(() => {
    if (!open) return;

    function place() {
      const btn = wrapRef.current?.querySelector("button");
      const menu = menuRef.current;
      if (!btn || !menu) return;
      const rect = btn.getBoundingClientRect();
      const menuWidth = menu.offsetWidth;
      const menuHeight = menu.offsetHeight;
      const gap = 4;
      const pad = 8;
      const openUp = rect.bottom + gap + menuHeight > window.innerHeight - pad && rect.top > menuHeight + gap + pad;
      const top = openUp
        ? Math.max(pad, rect.top - menuHeight - gap)
        : Math.min(window.innerHeight - menuHeight - pad, rect.bottom + gap);
      const left = Math.min(
        Math.max(pad, rect.right - menuWidth),
        window.innerWidth - menuWidth - pad
      );
      setCoords({ top, left, ready: true });
    }

    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, others.length]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event) {
      if (wrapRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      setOpen(false);
    }
    function onKey(event) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="kebab-wrap" ref={wrapRef}>
      <button
        className="btn small kebab-btn"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setCoords({ top: 0, left: 0, ready: false });
          setOpen((v) => !v);
        }}
      >
        ⋮
      </button>
      {open
        ? createPortal(
            <div
              className="kebab-menu"
              role="menu"
              ref={menuRef}
              style={{ top: coords.top, left: coords.left, visibility: coords.ready ? "visible" : "hidden" }}
            >
              {isHighSchool ? (
                <label className="kebab-item kebab-move-control">
                  <span>Move to:</span>
                  <select
                    className="select kebab-select"
                    defaultValue=""
                    aria-label="Move course to academic period"
                    onChange={(event) => {
                      const periodKey = event.target.value;
                      if (!periodKey) return;
                      setOpen(false);
                      onMoveAcademicPeriod?.(periodKey);
                    }}
                  >
                    <option value="" disabled>Select Period</option>
                    {academicPeriodOptions.filter((period) => String(period.key) !== String(currentPeriodKey)).map((period) => (
                      <option key={period.key} value={period.key}>{period.label}</option>
                    ))}
                  </select>
                </label>
              ) : others.length ? (
                <label className="kebab-item kebab-move-control">
                  <span>Move to:</span>
                  <select
                    className="select kebab-select"
                    defaultValue=""
                    aria-label="Move course to semester"
                    onChange={(event) => {
                      const semesterId = event.target.value;
                      if (!semesterId) return;
                      setOpen(false);
                      onMove(semesterId);
                    }}
                  >
                    <option value="" disabled>Select semester</option>
                    {others.map((sem) => (
                      <option key={sem.id} value={sem.id}>{sem.name}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="kebab-item muted">No other semesters</div>
              )}
              {isHighSchool ? (
                <label className="kebab-item kebab-move-control">
                  <span>Term Override:</span>
                  <select
                    className={`select kebab-select override-select ${course.credit_mode === "pass_fail" ? "" : gpSelectValue(course.gp_override, gpOptions(course)) === "" ? "is-none" : ""}`}
                    value={course.credit_mode === "pass_fail" ? (course.pass_fail_override || "") : gpSelectValue(course.gp_override, gpOptions(course))}
                    aria-label={`Term override for ${course.code || "class"}`}
                    onChange={(event) => {
                      setOpen(false);
                      onTermOverride?.(event.target.value);
                    }}
                  >
                    <option value="">None</option>
                    {course.credit_mode === "pass_fail" ? (
                      (course.pass_fail?.rows || [{ label: course.pass_fail?.pass_label || "S" }, { label: course.pass_fail?.fail_label || "U" }]).map((row) => <option key={row.label} value={row.label}>{row.label}</option>)
                    ) : (
                      <>
                        <option value="na">N/A</option>
                        {gpOptions(course).map(([letter, gp]) => <option key={letter} value={gp} className={letterClass(letter)}>{letter} ({fmtGpa(gp)})</option>)}
                      </>
                    )}
                  </select>
                </label>
              ) : null}
              {classLabels.length ? (
                <ClassLabelPicker
                  course={course}
                  classLabels={classLabels}
                  selectedLabels={selectedLabels}
                  onLabelsChange={onLabelsChange}
                />
              ) : null}
              {gpaWeightTags.length ? (
                <label className="kebab-item kebab-gpa-weight-control">
                  <span>GPA Weight:</span>
                  <select
                    className="select kebab-select"
                    value={course.gpa_weight_tag || "unweighted"}
                    aria-label={`GPA Weight for ${course.code || "class"}`}
                    onChange={(event) => {
                      setOpen(false);
                      onGpaWeightChange?.(event.target.value);
                    }}
                  >
                    {gpaWeightTags.map((tag) => (
                      <option key={tag.id} value={tag.id}>{tag.name}{Number(tag.boost) ? ` (+${tag.boost})` : ""}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <button
                className="kebab-item danger kebab-remove-from-term"
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onDelete();
                }}
              >
                Remove from term
              </button>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
