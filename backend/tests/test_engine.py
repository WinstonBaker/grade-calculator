from dataclasses import replace

import pytest

from backend.engine import (
    AssignmentInput,
    CategoryInput,
    CourseInput,
    PassFailScale,
    ScaleRow,
    category_percent,
    course_grade,
    course_points_percent,
    course_level_band,
    effective_weight,
    exam_impact,
    exam_score_needed,
    fumble_delta,
    future_guess_delta,
    letter_from_percent,
    normalize_scale,
    overall_gpa_from_score,
    parse_score,
    points_ratio,
    project_from_exam,
    resolve_category_policy,
    scale_rows_from_tuples,
    term_score,
    unit_weighted_fumble_delta,
    DEFAULT_SCALE,
    SCALE_PRESETS,
    denominator_only_score,
)
from backend.service import composite_score_fields, high_school_period_scores, normalize_composite


def P(earned, possible=100, bonus=False, name=""):
    return AssignmentInput(name=name, earned=earned, possible=possible, is_bonus=bonus)


def test_parse_score():
    assert parse_score("95") == (95.0, 100.0)
    assert parse_score("19/20") == (19.0, 20.0)
    assert parse_score("19,20") == (19.0, 20.0)
    assert parse_score("  ") == (None, None)


def test_denominator_only_points_entry_is_ungraded():
    assert denominator_only_score("/5") == 5.0
    assert denominator_only_score(" / 5.5 ") == 5.5
    assert denominator_only_score("/0") is None
    with pytest.raises(ValueError):
        parse_score("=/5")


def test_points_category_ignores_denominator_only_entry():
    cat = CategoryInput(
        aggregation="points_ratio",
        assignments=[P(None, 5), P(8, 10)],
    )
    assert category_percent(cat) == 80


def test_points_composite_ignores_denominator_only_item():
    composite = normalize_composite(
        {
            "mode": "points",
            "items": [
                {"name": "Not graded yet", "score": "/5"},
                {"name": "Graded", "score": "4/5"},
            ],
        }
    )
    assert composite_score_fields(composite, "points_ratio") == {
        "earned": 4.0,
        "possible": 5.0,
        "score_text": "4/5",
    }


def test_points_composite_accepts_zero_denominator_numerator_only_item():
    composite = normalize_composite(
        {
            "mode": "points",
            "items": [
                {"name": "Graded", "score": "4/5"},
                {"name": "Bonus", "score": "2/0"},
            ],
        }
    )

    assert composite_score_fields(composite, "points_ratio") == {
        "earned": 6.0,
        "possible": 5.0,
        "score_text": "6/5",
    }


def test_points_composite_zero_denominator_item_is_not_dropped():
    composite = normalize_composite(
        {
            "mode": "points",
            "drop_count": 1,
            "items": [
                {"name": "Low", "score": "1/10"},
                {"name": "High", "score": "8/10"},
                {"name": "Bonus", "score": "2/0"},
            ],
        }
    )

    assert composite_score_fields(composite, "points_ratio") == {
        "earned": 10.0,
        "possible": 10.0,
        "score_text": "10/10",
    }


def test_points_composite_drop_does_not_remove_only_positive_denominator_item():
    composite = normalize_composite(
        {
            "mode": "points",
            "drop_count": 1,
            "items": [
                {"name": "Graded", "score": "4/5"},
                {"name": "Bonus", "score": "2/0"},
            ],
        }
    )

    assert composite_score_fields(composite, "average") == {
        "earned": 6.0,
        "possible": 5.0,
        "score_text": "=6/5",
    }


def test_weighted_composite_ignores_items_without_a_weight():
    composite = normalize_composite(
        {
            "mode": "weighted_percent",
            "items": [
                {"name": "Project 1", "score": "100", "weight": ""},
                {"name": "Project 2", "score": "80", "weight": "50"},
            ],
        }
    )

    assert composite["items"][0]["weight"] is None
    assert composite_score_fields(composite, "average")["score_text"] == "80"


def test_resolve_current_category_policy():
    policy = resolve_category_policy("average", 2, True, 9)
    assert policy.aggregation == "average"
    assert policy.drop_count == 2
    assert policy.include_bonus is True
    assert policy.replace_with_category_id == 9
    with pytest.raises(ValueError, match="Unknown aggregation"):
        resolve_category_policy("drop_lowest")


def test_drop_two_lowest():
    cat = CategoryInput(
        aggregation="average",
        drop_count=2,
        assignments=[P(50), P(80), P(90), P(100)],
    )
    assert category_percent(cat) == 95


def test_drop_and_bonus_compose():
    cat = CategoryInput(
        aggregation="average",
        drop_count=1,
        include_bonus=True,
        assignments=[P(50), P(90), P(100), P(10, bonus=True)],
    )
    assert abs(category_percent(cat) - 100) < 1e-9


def test_points_ratio():
    rows = [
        P(10, 10),
        P(49.5, 50),
        P(58, 60),
    ]
    expected = 100 * (10 + 49.5 + 58) / (10 + 50 + 60)
    assert abs(points_ratio(rows) - expected) < 1e-9


def test_points_drop_removes_lowest_assignment_percentage():
    cat = CategoryInput(
        aggregation="points_ratio",
        drop_count=1,
        assignments=[P(90, 100), P(1, 2)],
    )
    assert abs(category_percent(cat) - 90.0) < 1e-9


def test_points_course_drop_removes_lowest_assignment_percentage():
    course = CourseInput(
        grading_mode="points",
        categories=[
            CategoryInput(
                id=1,
                aggregation="points_ratio",
                drop_count=1,
                assignments=[P(90, 100), P(1, 2)],
            )
        ],
    )
    assert abs(course_points_percent(course) - 90.0) < 1e-9


def test_replace_min_with_final():
    tests = CategoryInput(
        id=1,
        name="Tests",
        aggregation="average",
        replace_count=1,
        replace_with_category_id=2,
        assignments=[P(95), P(93)],
    )
    final = CategoryInput(id=2, name="Final", aggregation="average", assignments=[P(98.13)])
    pct = category_percent(tests, [tests, final])
    assert abs(pct - 96.565) < 1e-9


def test_replace_min_with_final_happens_after_drop():
    tests = CategoryInput(
        id=1,
        name="Tests",
        drop_count=1,
        replace_count=1,
        replace_with_category_id=2,
        assignments=[P(95), P(93), P(70)],
    )
    final = CategoryInput(id=2, name="Final", aggregation="average", assignments=[P(98)])
    pct = category_percent(tests, [tests, final])
    assert abs(pct - 96.5) < 1e-9


def test_replace_count_is_independent_from_drop_count():
    tests = CategoryInput(
        id=1,
        name="Tests",
        aggregation="average",
        drop_count=1,
        replace_count=2,
        replace_with_category_id=2,
        assignments=[P(95), P(93), P(70), P(60)],
    )
    final = CategoryInput(id=2, name="Final", aggregation="average", assignments=[P(98)])
    pct = category_percent(tests, [tests, final])
    assert abs(pct - 97.0) < 1e-9


def test_replace_count_skips_undropped_grades_when_replacement_is_lower():
    tests = CategoryInput(
        id=1,
        name="Tests",
        aggregation="average",
        drop_count=1,
        replace_count=1,
        replace_with_category_id=2,
        assignments=[P(95), P(93), P(70)],
    )
    final = CategoryInput(id=2, name="Final", aggregation="average", assignments=[P(80)])
    pct = category_percent(tests, [tests, final])
    assert abs(pct - 94.0) < 1e-9


def test_points_category_replacement_converts_percent_to_points():
    tests = CategoryInput(
        id=1,
        name="Tests",
        aggregation="points_ratio",
        replace_count=1,
        replace_with_category_id=2,
        assignments=[P(10, 20), P(18, 20)],
    )
    final = CategoryInput(id=2, name="Final", aggregation="average", assignments=[P(95)])
    pct = category_percent(tests, [tests, final])
    assert abs(pct - 92.5) < 1e-9


def test_points_category_bonuses_are_applied():
    category = CategoryInput(
        aggregation="points_ratio",
        assignments=[
            P(90, 100),
            AssignmentInput(earned=20, possible=0, is_bonus=True, bonus_type="assignment"),
            AssignmentInput(earned=5, possible=0, is_bonus=True, bonus_type="category"),
        ],
    )
    assert abs(category_percent(category) - 115.0) < 1e-9


def test_zero_denominator_points_bonus_is_numerator_only_in_category():
    category = CategoryInput(
        aggregation="points_ratio",
        drop_count=1,
        assignments=[
            P(18, 20),
            P(15, 20),
            P(84, 100),
            P(2, 0),
        ],
    )
    # Drop 15/20, then add the 2/0 bonus to the numerator without adding
    # another 100 possible points: (18 + 84 + 2) / (20 + 100).
    assert abs(category_percent(category) - (104 / 120 * 100)) < 1e-9


def test_zero_denominator_points_bonus_is_numerator_only_in_course():
    course = CourseInput(
        grading_mode="points",
        categories=[
            CategoryInput(
                aggregation="points_ratio",
                drop_count=1,
                assignments=[
                    P(18, 20),
                    P(15, 20),
                    P(84, 100),
                    P(2, 0),
                ],
            )
        ],
    )
    assert abs(course_points_percent(course) - (104 / 120 * 100)) < 1e-9


def test_zero_denominator_points_bonus_counts_without_drop_rule():
    course = CourseInput(
        grading_mode="points",
        categories=[
            CategoryInput(
                aggregation="points_ratio",
                assignments=[P(90, 100), P(2, 0)],
            )
        ],
    )
    assert abs(course_points_percent(course) - 92.0) < 1e-9


def test_points_course_bonus_category_is_not_double_counted():
    course = CourseInput(
        grading_mode="points",
        bonus_mode="category",
        categories=[
            CategoryInput(
                id=1,
                name="Homework",
                aggregation="points_ratio",
                assignments=[P(90, 100)],
            ),
            CategoryInput(
                id=2,
                name="Bonus",
                aggregation="points_ratio",
                is_bonus_category=True,
                assignments=[
                    AssignmentInput(earned=5, possible=0, is_bonus=True, bonus_type="category"),
                ],
            ),
        ],
    )
    assert abs(course_points_percent(course) - 95.0) < 1e-9
    assert abs(course_grade(course).percent - 95.0) < 1e-9


def test_percent_category_replacement_converts_points_to_percent():
    tests = CategoryInput(
        id=1,
        name="Tests",
        aggregation="average",
        replace_count=1,
        replace_with_category_id=2,
        assignments=[P(70), P(90)],
    )
    final = CategoryInput(id=2, name="Final", aggregation="points_ratio", assignments=[P(19, 20)])
    pct = category_percent(tests, [tests, final])
    assert abs(pct - 92.5) < 1e-9


def test_equal_replacement_grade_does_not_replace():
    tests = CategoryInput(
        id=1,
        name="Tests",
        aggregation="average",
        replace_count=1,
        replace_with_category_id=2,
        assignments=[P(93), P(95)],
    )
    final = CategoryInput(id=2, name="Final", aggregation="average", assignments=[P(93)])
    pct = category_percent(tests, [tests, final])
    assert abs(pct - 94.0) < 1e-9


def test_average_plus_bonus():
    hw = CategoryInput(
        id=1,
        aggregation="average",
        include_bonus=True,
        assignments=[
            P(100, bonus=True),
            P(99),
            P(96),
            P(96),
            P(100),
            P(99),
            P(94),
            P(98),
        ],
    )
    assert abs(category_percent(hw) - 111.714285714) < 1e-8


def test_weight_per_item():
    cat = CategoryInput(
        weight_per_item=0.15,
        assignments=[P(92), P(92), P(98)],
    )
    assert abs(effective_weight(cat) - 0.45) < 1e-12


def test_letter_from_percent_ma407():
    scale = [ScaleRow(*row) for row in DEFAULT_SCALE]
    letter, gp = letter_from_percent(86.05949167, scale)
    assert letter == "B"
    assert gp == 3.0
    letter, gp = letter_from_percent(104.457, scale)
    assert letter == "A+"
    assert gp == 4.333


def test_term_score_matches_sheet():
    assert term_score(3.0, 3, 4.0) == -9
    assert term_score(4.333, 3, 4.0) == 3
    assert term_score(4.333, 1, 4.0) == 1
    assert term_score(3.3, 5, 4.0) == -10.5
    assert term_score(4.333, 4.5, 4.0) == 4.5
    assert term_score(3.0, 4.5, 4.0) == -13.5
    assert term_score(3.9, 0.333, 4.0) == -0.0999
    assert term_score(4.33, 1, 4.0) == 0.99
    assert term_score(3.335, 1, 4.0) == -2


def test_fractional_period_scores_use_the_same_rate():
    classes = [{"period": "2026", "units": 0.5, "final": {"quality_points": 3.3}}]
    assert high_school_period_scores(classes, 4.0)["2026"] == -1.05
    assert unit_weighted_fumble_delta(3.3, 3.9, 0.5, 4.0) == pytest.approx(0.9)


def test_course_completed_only_and_bonus():
    course = CourseInput(
        code="DEMO",
        credits=3,
        bonus_points=5,
        bonus_mode="static_percent",
        categories=[
            CategoryInput(id=1, name="HW", weight=0.2, assignments=[P(100), P(90)]),
            CategoryInput(id=2, name="Tests", weight=0.5, assignments=[P(80)]),
            CategoryInput(id=3, name="Final", weight=0.3, assignments=[]),
        ],
    )
    result = course_grade(course, target_gp=4.0)
    # completed weights 0.2 and 0.5; percents 95 and 80
    raw = (0.2 * 95 + 0.5 * 80) / 0.7
    assert abs(result.percent - (raw + 5)) < 1e-9
    assert result.categories[2].percent is None


def test_points_based_ignores_category_weights():
    cats = [
        CategoryInput(id=1, name="HW", weight=0.5, assignments=[P(10, 10)]),
        CategoryInput(id=2, name="Final", weight=0.5, assignments=[P(0, 90)]),
    ]
    weighted = course_grade(CourseInput(code="ENG 331", credits=3, categories=cats))
    points = course_grade(
        CourseInput(code="ENG 331", credits=3, grading_mode="points", categories=cats)
    )
    assert abs(weighted.percent - 50.0) < 1e-9
    assert abs(points.percent - 10.0) < 1e-9


def test_points_based_exam_needed():
    course = CourseInput(
        code="ENG 331",
        credits=3,
        grading_mode="points",
        scale=[ScaleRow(*row) for row in DEFAULT_SCALE],
        categories=[
            CategoryInput(id=1, name="HW", weight=0.5, assignments=[P(10, 10)]),
            CategoryInput(id=2, name="Final", weight=0.5, assignments=[]),
        ],
    )
    needed = exam_score_needed(course, 2, 90.0)
    # (10 + exam) / (10 + 100) = 0.90 → exam = 89
    assert abs(needed - 89.0) < 1e-6
    projected = project_from_exam(course, 2, 89.0)
    assert abs(projected.percent - 90.0) < 1e-6


def test_what_if_needed_on_final():
    course = CourseInput(
        code="MAE 310",
        credits=3,
        categories=[
            CategoryInput(id=1, name="HW", weight=0.15, assignments=[P(111.7142857)]),
            CategoryInput(
                id=2,
                name="Tests",
                weight_per_item=0.15,
                aggregation="average",
                include_bonus=True,
                assignments=[P(92), P(92), P(98), P(10, bonus=True), P(50, bonus=True)],
            ),
            CategoryInput(id=3, name="Final", weight=0.4, assignments=[]),
        ],
    )
    result = course_grade(course, target_gp=4.0)
    a_plus = next(w for w in result.what_if if w.letter == "A+" and w.category_name == "Final")
    # (97 - 16.757 - 51.3) / 0.4 ≈ 72.357
    assert abs(a_plus.needed - 72.357) < 0.02


def test_project_from_exam_hits_cutoff():
    course = CourseInput(
        code="MAE 310",
        credits=3,
        scale=[ScaleRow(*row) for row in DEFAULT_SCALE],
        categories=[
            CategoryInput(id=1, name="HW", weight=0.15, assignments=[P(111.7142857)]),
            CategoryInput(
                id=2,
                name="Tests",
                weight_per_item=0.15,
                aggregation="average",
                include_bonus=True,
                assignments=[P(92), P(92), P(98), P(10, bonus=True), P(50, bonus=True)],
            ),
            CategoryInput(id=3, name="Final", weight=0.4, assignments=[]),
        ],
    )
    needed = exam_score_needed(course, 3, 97)
    assert abs(needed - 72.357) < 0.02
    projected = project_from_exam(course, 3, needed)
    assert abs(projected.percent - 97) < 1e-6
    assert projected.letter == "A+"


def test_project_from_exam_replace_min_with():
    course = CourseInput(
        code="X",
        credits=3,
        scale=[ScaleRow(*row) for row in DEFAULT_SCALE],
        categories=[
            CategoryInput(
                id=1,
                name="Tests",
                weight=0.5,
                aggregation="average",
                replace_count=1,
                replace_with_category_id=2,
                assignments=[P(70), P(90)],
            ),
            CategoryInput(id=2, name="Final", weight=0.5, assignments=[]),
        ],
    )
    # Final 94 replaces the 70: tests (90+94)/2 = 92; overall 0.5*92 + 0.5*94 = 93
    projected = project_from_exam(course, 2, 94)
    assert abs(projected.percent - 93) < 1e-9
    assert projected.letter == "A"
    needed = exam_score_needed(course, 2, 93)
    assert abs(needed - 94) < 0.05


def test_gp_override():
    course = CourseInput(
        code="X",
        credits=3,
        gp_override=4.333,
        categories=[CategoryInput(id=1, name="All", weight=1, assignments=[P(70)])],
    )
    result = course_grade(course)
    assert result.quality_points == 4.333
    assert result.letter == "A+"
    assert result.natural_letter == "C-"
    assert result.natural_quality_points == 1.667


def test_grade_rounding_lifts_letter_at_half():
    def graded(rounding):
        course = CourseInput(
            code="X",
            credits=3,
            grade_rounding=rounding,
            categories=[CategoryInput(id=1, name="All", weight=1, assignments=[P(92.5)])],
        )
        return course_grade(course)

    exact = graded(None)
    assert exact.letter == "A-"
    assert abs(exact.percent - 92.5) < 1e-9

    rounded = graded(0)
    assert rounded.letter == "A"
    assert rounded.quality_points == 4.0
    # The stored percent stays exact; only the cutoff lookup rounds.
    assert abs(rounded.percent - 92.5) < 1e-9


def test_grade_rounding_lowers_needed_score():
    def needed_for_a(rounding):
        course = CourseInput(
            code="X",
            credits=3,
            grade_rounding=rounding,
            categories=[
                CategoryInput(id=1, name="Tests", weight=0.5, assignments=[P(90)]),
                CategoryInput(id=2, name="Final", weight=0.5, assignments=[]),
            ],
        )
        rows = course_grade(course).what_if
        return next(row.needed for row in rows if row.letter == "A")

    assert abs(needed_for_a(None) - 96.0) < 1e-9
    assert abs(needed_for_a(0) - 95.0) < 1e-9


def test_overall_gpa_from_score():
    # 44 score, 82 credits, target 4 → (44/3 + 4*82)/82 ≈ 4.17886
    gpa = overall_gpa_from_score(44, 82, 4.0)
    assert abs(gpa - 4.178861789) < 1e-8


def test_fumble_delta():
    assert fumble_delta(4.0, 4.333, 2, 4.0) == 2
    assert fumble_delta(3.667, 4.333, 3, 4.0) == 6
    assert fumble_delta(4.0, 4.333, 3, 4.0) == 3
    assert unit_weighted_fumble_delta(3.333, 4.0, 1 / 3, 4.0) == pytest.approx(2 / 3)


def test_future_guess_delta():
    scale = [ScaleRow(*row) for row in DEFAULT_SCALE]
    delta, extra, _ = future_guess_delta({3: {"A+": 1}}, scale, 4.0)
    # one 3-credit A+: (4.333-4)*3 / 0.333 ≈ 3
    assert extra == 3
    assert delta == 3
    delta, extra, _ = future_guess_delta({4.5: {"A+": 1}}, scale, 4.0)
    assert (delta, extra) == (4.5, 4.5)


def test_gpa_decimals_stay_distinct():
    rows = normalize_scale(
        [
            {"letter": "A+", "min_percent": 97, "quality_points": 4.333},
            {"letter": "A", "min_percent": 93, "quality_points": 4.33},
            {"letter": "A-", "min_percent": 90, "quality_points": 4.3},
            {"letter": "F", "min_percent": 0, "quality_points": 0},
        ]
    )
    qps = [qp for _, _, qp in rows]
    assert qps == [4.333, 4.33, 4.3, 0.0]
    assert len({4.3, 4.33, 4.333}) == 3


def test_normalize_scale_sorts_and_rejects_duplicates():
    rows = normalize_scale(
        [
            {"letter": "B", "min_percent": 80, "quality_points": 3},
            {"letter": "A", "min_percent": 90, "quality_points": 4},
            {"letter": "F", "min_percent": 0, "quality_points": 0},
        ]
    )
    assert [letter for letter, _, _ in rows] == ["A", "B", "F"]
    try:
        normalize_scale([("A", 90, 4), ("a", 80, 3)])
        assert False, "expected duplicate letter to fail"
    except ValueError as exc:
        assert "Duplicate" in str(exc)


def test_scale_sort_orders_plus_before_plain_and_minus_when_cutoffs_tie():
    rows = normalize_scale([("B", 80, 3), ("A", 90, 4), ("B-", 80, 2.7), ("A-", 90, 3.7), ("B+", 80, 3.3), ("A+", 90, 4.3)])
    assert [letter for letter, _, _ in rows] == ["A+", "A", "A-", "B+", "B", "B-"]

    from types import SimpleNamespace
    from backend.service import profile_rows_as_tuples
    profile = SimpleNamespace(rows=[SimpleNamespace(letter=letter, min_percent=minimum, quality_points=gp) for letter, minimum, gp in reversed(rows)])
    assert profile_rows_as_tuples(profile) == rows


def test_unc_scale_has_no_a_plus():
    scale = scale_rows_from_tuples(next(p["rows"] for p in SCALE_PRESETS if p["id"] == "unc"))
    letter, gp = letter_from_percent(98, scale)
    assert letter == "A"
    assert gp == 4.0
    letter, gp = letter_from_percent(91, scale)
    assert letter == "A-"
    assert gp == 3.7


def test_washington_preset_uses_numeric_grade_cutoffs():
    from backend.engine import preset_payload

    preset = next(item for item in preset_payload() if item["id"] == "washington")
    scale = scale_rows_from_tuples(normalize_scale(preset["rows"]))
    assert len(scale) == 35
    assert preset["minimum_passing_letter"] == "0.7"
    assert preset["pass_fail"]["rows"][0] == {"label": "S", "min_percent": 75.0}
    assert letter_from_percent(100, scale) == ("4.0", 4.0)
    assert letter_from_percent(95, scale) == ("4.0", 4.0)
    assert letter_from_percent(94.9, scale) == ("3.9", 3.9)
    assert letter_from_percent(88, scale) == ("3.3", 3.3)
    assert letter_from_percent(62, scale) == ("0.7", 0.7)
    assert letter_from_percent(61.9, scale) == ("0.0", 0.0)


def test_duke_aplus_same_gpa_as_a():
    scale = scale_rows_from_tuples(next(p["rows"] for p in SCALE_PRESETS if p["id"] == "duke"))
    plus_letter, plus_gp = letter_from_percent(99, scale)
    a_letter, a_gp = letter_from_percent(94, scale)
    assert plus_letter == "A+"
    assert a_letter == "A"
    assert plus_gp == a_gp == 4.0


def test_clemson_letters_only_scale():
    scale = scale_rows_from_tuples(next(p["rows"] for p in SCALE_PRESETS if p["id"] == "clemson"))
    assert letter_from_percent(89, scale) == ("B", 3.0)
    assert letter_from_percent(90, scale) == ("A", 4.0)


def test_hogwarts_owl_scale():
    preset = next(p for p in SCALE_PRESETS if p["id"] == "hogwarts")
    scale = scale_rows_from_tuples(preset["rows"])
    assert [row.letter for row in scale] == ["O", "E", "A", "P", "D", "T"]
    assert letter_from_percent(90, scale) == ("O", 4.0)
    assert letter_from_percent(70, scale) == ("A", 3.0)
    assert letter_from_percent(0, scale) == ("T", 0.0)


def test_cofc_has_d_minus():
    scale = scale_rows_from_tuples(next(p["rows"] for p in SCALE_PRESETS if p["id"] == "cofc"))
    letter, gp = letter_from_percent(60, scale)
    assert letter == "D-"
    assert gp == 0.7


def test_normalize_keeps_ncsu_thirds():
    rows = normalize_scale(DEFAULT_SCALE)
    plus = next(row for row in rows if row[0] == "A+")
    minus = next(row for row in rows if row[0] == "A-")
    assert plus[2] == 4.333
    assert minus[2] == 3.667


def test_course_level_band_three_and_four_digit():
    assert course_level_band("MAE 310") == "300"
    assert course_level_band("CSC 101L") == "100"
    assert course_level_band("MATH 2310") == "2000"
    assert course_level_band("ENGL 1010") == "1000"
    assert course_level_band("Seminar") == "other"
    assert course_level_band("MA 8") == "other"


def test_exam_impact_delta_and_letter_change():
    course = CourseInput(
        code="MAE 310",
        credits=3,
        categories=[
            CategoryInput(
                id=1,
                name="HW",
                weight=0.2,
                assignments=[P(90), P(90)],
            ),
            CategoryInput(
                id=2,
                name="Tests",
                weight=0.5,
                assignments=[P(80), P(80)],
            ),
            CategoryInput(
                id=3,
                name="Final",
                weight=0.3,
                assignments=[P(95)],
            ),
        ],
        scale=scale_rows_from_tuples(DEFAULT_SCALE),
    )
    impact = exam_impact(course, [2], 3)
    assert impact is not None
    assert impact["test_percent"] == 80
    assert impact["exam_percent"] == 95
    assert impact["delta"] == 15
    assert impact["letter_change"] == "up"


    overridden = exam_impact(replace(course, gp_override=2.0), [2], 3)
    assert overridden is not None
    assert overridden["letter_after"] == "C"
    assert overridden["letter_change"] == "down"

    pass_fail = CourseInput(
        code="MAE 310",
        credits=3,
        credit_mode="pass_fail",
        pass_fail=PassFailScale(),
        pass_fail_override="U",
        categories=[
            CategoryInput(id=2, name="Tests", weight=0.6, assignments=[P(80)]),
            CategoryInput(id=3, name="Final", weight=0.4, assignments=[P(95)]),
        ],
        scale=scale_rows_from_tuples(DEFAULT_SCALE),
    )
    pass_fail_impact = exam_impact(pass_fail, [2], 3)
    assert pass_fail_impact is not None
    assert pass_fail_impact["letter_before"] == "S"
    assert pass_fail_impact["letter_after"] == "U"
    assert pass_fail_impact["letter_change"] == "down"

    multi = exam_impact(course, [1, 2], 3)
    assert multi is not None
    assert multi["test_percent"] == 85  # avg of HW 90 and Tests 80
    assert multi["test_category_ids"] == [1, 2]

    incomplete = CourseInput(
        code="MAE 310",
        credits=3,
        categories=[
            CategoryInput(id=1, name="HW", weight=0.2, assignments=[P(90)]),
            CategoryInput(id=2, name="Tests", weight=0.5, assignments=[]),
            CategoryInput(id=3, name="Final", weight=0.3, assignments=[P(95)]),
        ],
        scale=scale_rows_from_tuples(DEFAULT_SCALE),
    )
    missing_tests = exam_impact(incomplete, [2], 3)
    assert missing_tests is not None
    assert missing_tests["test_percent"] is None
    assert missing_tests["exam_percent"] == 95
    assert missing_tests["letter_change"] is None


def test_exam_impact_test_percent_ignores_drop_and_replacement_rules():
    tests = CategoryInput(
        id=2,
        name="Tests",
        aggregation="average",
        drop_count=1,
        assignments=[P(70), P(100)],
    )
    exam = CategoryInput(id=3, name="Final", aggregation="average", assignments=[P(90)])
    course = CourseInput(id=1, code="BIO 101", categories=[tests, exam])
    impact = exam_impact(course, [2], 3)
    assert impact["test_percent"] == 85
    assert impact["letter_before"] is None
    assert impact["letter_after"] is None
