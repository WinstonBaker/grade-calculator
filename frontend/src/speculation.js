import { gradeFromPercent, termScore } from "./api";

// The scenario is kept in memory and never sent to the gradebook API.
export function previewCourse(course, scenario, targetGp = 4) {
  if (!scenario) return course;
  const hasOverride = Object.prototype.hasOwnProperty.call(scenario, "override");
  const preview = scenario.projection ? { ...course, ...scenario.projection } : { ...course };
  if (hasOverride) {
    const value = scenario.override;
    const natural = gradeFromPercent(preview.percent, course.scale, course.grade_rounding);
    if (course.credit_mode === "pass_fail") {
      const rows = course.pass_fail?.rows || [];
      const automatic = [...rows].sort((a, b) => Number(b.min_percent) - Number(a.min_percent)).find((row) => preview.percent != null && Number(preview.percent) >= Number(row.min_percent));
      const selected = rows.find((row) => row.label === value) || automatic;
      preview.pass_fail_override = value || null;
      preview.letter = selected?.label || null;
      const failing = selected && selected.is_passing === false && course.pass_fail?.fail_affects_gpa;
      preview.quality_points = failing ? 0 : null;
      preview.base_quality_points = preview.quality_points;
      preview.score = failing ? termScore(0, course.gpa_basis === "classes" ? 1 : course.credits, targetGp) : null;
    } else {
      const gp = value === "na" ? null : value === "" ? natural.quality_points : Number(value);
      const row = value === "" ? natural : (course.scale || []).find((item) => Number(item.quality_points) === gp);
      preview.gp_override = value === "" ? null : value === "na" ? -1 : gp;
      preview.letter = value === "na" ? "N/A" : row?.letter ?? null;
      preview.base_quality_points = gp;
      preview.quality_points = gp;
      const units = course.gradebook_type === "high_school" || course.gpa_basis === "classes" ? 1 : course.credits;
      preview.score = gp == null ? null : termScore(gp, units, targetGp);
    }
  }
  return { ...preview, scenarioEdited: Boolean(scenario.projection) || hasOverride };
}
