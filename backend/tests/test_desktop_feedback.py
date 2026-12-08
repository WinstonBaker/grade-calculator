import pytest

from desktop import DesktopApi


def test_feedback_opens_prefilled_issue_in_system_browser(monkeypatch):
    opened = []
    monkeypatch.setattr("backend.paths.github_repo", lambda: "WinstonBaker/grade-calculator")
    monkeypatch.setattr("desktop.webbrowser.open", lambda url, new: opened.append((url, new)) or True)
    url = "https://github.com/WinstonBaker/grade-calculator/issues/new?title=Hello&body=Test"
    assert DesktopApi().open_feedback_url(url) == {"opened": True}
    assert opened == [(url, 2)]


@pytest.mark.parametrize("url", [
    "https://example.com/WinstonBaker/grade-calculator/issues/new",
    "https://github.com.evil.example/WinstonBaker/grade-calculator/issues/new",
    "https://github.com/WinstonBaker/grade-calculator/issues/other",
    "http://github.com/WinstonBaker/grade-calculator/issues/new",
])
def test_feedback_rejects_unexpected_destinations(monkeypatch, url):
    monkeypatch.setattr("backend.paths.github_repo", lambda: "WinstonBaker/grade-calculator")
    with pytest.raises(ValueError, match="Invalid feedback URL"):
        DesktopApi().open_feedback_url(url)


def test_feedback_reports_browser_failure(monkeypatch):
    monkeypatch.setattr("backend.paths.github_repo", lambda: "WinstonBaker/grade-calculator")
    monkeypatch.setattr("desktop.webbrowser.open", lambda *_args, **_kwargs: False)
    with pytest.raises(RuntimeError, match="default browser"):
        DesktopApi().open_feedback_url("https://github.com/WinstonBaker/grade-calculator/issues/new")
