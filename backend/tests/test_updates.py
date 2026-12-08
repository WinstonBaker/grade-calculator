import pytest
import zipfile
from fastapi.testclient import TestClient
from pathlib import Path

from backend.main import app
from backend.updates import (
    _spawn_detached,
    _validate_release_url,
    _windows_installer_script,
    _windows_uninstall_script,
    acknowledge_update_status,
    apply_update,
    create_update_backup,
    dismiss_update,
    is_newer,
    load_update_state,
    load_update_status,
    parse_version,
    should_show_update_toast,
    write_update_status,
)


def test_windows_detached_helper_uses_wmi_broker(monkeypatch):
    calls = []

    class Result:
        returncode = 0
        stdout = "4242\n"
        stderr = ""

    def fake_run(command, **kwargs):
        calls.append((command, kwargs))
        return Result()

    monkeypatch.setattr("backend.updates.sys.platform", "win32")
    monkeypatch.setenv("SystemRoot", r"C:\Windows")
    monkeypatch.setattr("backend.updates.subprocess.run", fake_run)

    _spawn_detached(["powershell.exe", "-NoProfile", "-File", r"C:\Updates\run-installer.ps1"])

    assert len(calls) == 1
    command, kwargs = calls[0]
    assert command[0].lower().endswith("powershell.exe")
    broker = command[-1]
    assert "[wmiclass]'Win32_Process'" in broker
    assert "$startup.CreateFlags = 16777216" in broker
    assert "run-installer.ps1" in broker
    assert kwargs["timeout"] == 20
    assert kwargs["capture_output"] is True


def test_windows_detached_helper_reports_broker_failure(monkeypatch):
    class Result:
        returncode = 1
        stdout = ""
        stderr = "WMI launch failed"

    monkeypatch.setattr("backend.updates.sys.platform", "win32")
    monkeypatch.setattr("backend.updates.subprocess.run", lambda *_args, **_kwargs: Result())

    with pytest.raises(RuntimeError, match="WMI launch failed"):
        _spawn_detached(["powershell.exe", "-File", r"C:\Updates\run-installer.ps1"])


def test_parse_version():
    assert parse_version("v1.2.3") == (1, 2, 3)
    assert parse_version("1.0.0") == (1, 0, 0)
    assert is_newer("1.1.0", "1.0.0")
    assert is_newer("v2.0.0", "1.9.9")
    assert not is_newer("1.0.0", "1.0.0")
    assert not is_newer("1.0.0", "1.1.0")


def test_should_show_update_toast():
    assert should_show_update_toast(True, "1.3.0", None)
    assert not should_show_update_toast(False, "1.3.0", None)
    assert not should_show_update_toast(True, "1.3.0", "1.3.0")
    assert should_show_update_toast(True, "1.4.0", "1.3.0")
    assert not should_show_update_toast(True, "1.2.0", "1.3.0")


def test_dismissed_version_hides_toast_until_newer(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: tmp_path)
    dismiss_update("v1.3.0")
    state = load_update_state()
    assert state["dismissed_update_version"] == "1.3.0"
    assert not should_show_update_toast(True, "1.3.0", state["dismissed_update_version"])
    assert should_show_update_toast(True, "1.4.0", state["dismissed_update_version"])


def test_dismiss_update_requires_version():
    with pytest.raises(ValueError, match="required"):
        dismiss_update("  ")


def test_create_update_backup_uses_program_backups_folder(tmp_path, monkeypatch):
    program = tmp_path / "Grade Calculator"
    data = tmp_path / "user-data"
    program.mkdir()
    data.mkdir()
    (data / "data.txt").write_text("keep me", encoding="utf-8")
    (data / "webview" / "EBWebView").mkdir(parents=True)
    (data / "webview" / "EBWebView" / "lockfile").write_text("runtime lock", encoding="utf-8")
    (data / "updates").mkdir()
    (data / "updates" / "staged-installer.exe").write_bytes(b"runtime staging")
    monkeypatch.setattr("backend.updates.program_dir", lambda: program)
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: data)

    backup = create_update_backup("v1.4.0")

    assert backup.parent == program / "Backups"
    assert backup.name.startswith("updatebackup-")
    assert backup.name.endswith("-Version1.4.0.zip")
    assert backup.is_file()
    with zipfile.ZipFile(backup) as archive:
        assert archive.namelist() == ["data.txt"]


def test_macos_update_backup_stays_outside_app_bundle(tmp_path, monkeypatch):
    data = tmp_path / "Application Support" / "Grade Calculator"
    data.mkdir(parents=True)
    (data / "grades-v1.db").write_text("grades", encoding="utf-8")
    monkeypatch.setattr("backend.updates.current_platform", lambda: "macos")
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: data)
    monkeypatch.setattr("backend.updates.program_dir", lambda: tmp_path / "protected.app")
    backup = create_update_backup("2.2.2")
    assert backup.parent == data / "Backups"
    with zipfile.ZipFile(backup) as archive:
        assert archive.namelist() == ["grades-v1.db"]


def test_macos_installer_handoff_opens_package_after_exit(tmp_path, monkeypatch):
    from backend.updates import _stage_macos_installer
    mount = tmp_path / "mount"
    mount.mkdir()
    (mount / "Grade Calculator.pkg").touch()
    dmg = tmp_path / "update.dmg"
    calls = []
    monkeypatch.setattr("backend.updates.tempfile.mkdtemp", lambda **_kwargs: str(mount))
    monkeypatch.setattr("backend.updates.subprocess.run", lambda *_args, **_kwargs: type("Result", (), {"returncode": 0})())
    monkeypatch.setattr("backend.updates.write_update_status", lambda *_args, **_kwargs: None)
    monkeypatch.setattr("backend.updates._spawn_detached", lambda command: calls.append(command))
    _stage_macos_installer(dmg, "2.4.3")
    script = (tmp_path / "open-update-installer.sh").read_text(encoding="utf-8")
    assert "while kill -0" in script
    assert "Grade Calculator.pkg" in script
    assert calls[0][0] == "/bin/bash"


def test_update_backups_keep_only_five_and_preserve_other_files(tmp_path, monkeypatch):
    program = tmp_path / "program"
    data = tmp_path / "user-data"
    program.mkdir()
    data.mkdir()
    (data / "grades-v1.db").write_text("grades", encoding="utf-8")
    monkeypatch.setattr("backend.updates.program_dir", lambda: program)
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: data)

    backups = [create_update_backup("2.2") for _ in range(5)]
    unrelated = backups[0].parent / "manual-backup.zip"
    unrelated.write_text("keep", encoding="utf-8")
    newest = create_update_backup("2.2")

    assert not backups[0].exists()
    assert all(path.exists() for path in backups[1:])
    assert newest.exists()
    assert unrelated.read_text(encoding="utf-8") == "keep"
    with zipfile.ZipFile(newest) as archive:
        assert archive.read("grades-v1.db") == b"grades"


class _FakeReleaseResponse:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class _FakeGithubClient:
    def __init__(self, *args, **kwargs):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def get(self, url):
        return _FakeReleaseResponse(
            200,
            {
                "tag_name": "v9.9.9",
                "body": "notes",
                "html_url": "https://github.com/WinstonBaker/grade-calculator/releases/tag/v9.9.9",
            },
        )


def test_check_for_updates_records_state_and_toast_flag(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: tmp_path)
    monkeypatch.setattr("backend.updates.httpx.Client", _FakeGithubClient)
    from backend.updates import check_for_updates

    payload = check_for_updates()
    assert payload["update_available"] is True
    assert payload["show_toast"] is True
    assert payload["latest_version"] == "9.9.9"
    assert payload["last_update_check_at"]
    assert payload["can_apply"] is False
    assert payload["apply_status"] is None

    dismiss_update("9.9.9")
    hidden = check_for_updates()
    assert hidden["show_toast"] is False
    assert hidden["dismissed_update_version"] == "9.9.9"


def test_validate_release_url():
    url = _validate_release_url(
        "https://github.com/WinstonBaker/grade-calculator/releases/download/v1.3.0/GradeCaculatorWindowsInstaller.exe"
    )
    assert url.endswith("GradeCaculatorWindowsInstaller.exe")
    with pytest.raises(ValueError, match="Unexpected"):
        _validate_release_url("https://evil.example/GradeCaculatorWindowsInstaller.exe")


def _latest_info(**overrides):
    payload = {
        "download_url": (
            "https://github.com/WinstonBaker/grade-calculator/releases/download/"
            "v9.0.0/GradeCalculator-macOS.dmg"
        ),
        "asset_name": "GradeCalculator-macOS.dmg",
        "latest_version": "9.0.0",
        "release_url": "https://github.com/WinstonBaker/grade-calculator/releases/tag/v9.0.0",
        "update_available": True,
    }
    payload.update(overrides)
    return payload


def test_apply_update_skips_when_not_frozen(monkeypatch):
    monkeypatch.setattr("backend.updates.frozen", lambda: False)
    monkeypatch.setattr("backend.updates.check_for_updates", _latest_info)

    def boom(*_args, **_kwargs):
        raise AssertionError("should not download when not frozen")

    monkeypatch.setattr("backend.updates._download_file", boom)
    result = apply_update()
    assert result["restarting"] is False
    assert result["frozen"] is False
    assert result["version"] == "9.0.0"
    assert result["download_url"].endswith("GradeCalculator-macOS.dmg")


def test_apply_update_rejects_unexpected_url(monkeypatch):
    monkeypatch.setattr("backend.updates.frozen", lambda: True)
    monkeypatch.setattr("backend.updates.current_platform", lambda: "windows")
    monkeypatch.setattr(
        "backend.updates.check_for_updates",
        lambda: _latest_info(download_url="https://evil.example/installer.exe", asset_name="installer.exe"),
    )

    def boom(*_args, **_kwargs):
        raise AssertionError("should not download an unexpected URL")

    monkeypatch.setattr("backend.updates._download_file", boom)
    with pytest.raises(ValueError, match="Unexpected"):
        apply_update()


def test_windows_apply_update_stages_the_installer(monkeypatch, tmp_path):
    monkeypatch.setattr("backend.updates.frozen", lambda: True)
    monkeypatch.setattr("backend.updates.current_platform", lambda: "windows")
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: tmp_path)
    monkeypatch.setattr(
        "backend.updates.check_for_updates",
        lambda: _latest_info(
            download_url=(
                "https://github.com/WinstonBaker/grade-calculator/releases/download/"
                "v9.0.0/GradeCaculatorWindowsInstaller.exe"
            ),
            asset_name="GradeCaculatorWindowsInstaller.exe",
        ),
    )
    monkeypatch.setattr("backend.updates.create_update_backup", lambda _version: tmp_path / "backup.zip")
    staged = []
    monkeypatch.setattr(
        "backend.updates._download_file",
        lambda _url, destination: destination.write_bytes(b"installer"),
    )
    monkeypatch.setattr(
        "backend.updates._stage_windows_installer",
        lambda installer, version: staged.append((installer, version)),
    )

    result = apply_update()

    assert result["restarting"] is True
    assert staged == [(tmp_path / "updates" / "GradeCaculatorWindowsInstaller.exe", "9.0.0")]


def test_dismiss_endpoint(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: tmp_path)
    client = TestClient(app)
    body = client.post("/api/updates/dismiss", json={"version": "v1.9.0"}).json()
    assert body["ok"] is True
    assert body["dismissed_update_version"] == "1.9.0"
    missing = client.post("/api/updates/dismiss", json={"version": " "})
    assert missing.status_code == 400


def test_windows_installer_script_waits_for_app_and_records_result():
    script = _windows_installer_script(
        installer=Path(r"C:\Users\me\AppData\Roaming\Grade Calculator\updates\GradeCaculatorWindowsInstaller.exe"),
        marker=Path(r"C:\Users\me\AppData\Roaming\Grade Calculator\updates\update-status.json"),
        log=Path(r"C:\Users\me\AppData\Roaming\Grade Calculator\updates\apply.log"),
        pid=4242,
        version="2.0.0",
        executable=Path(r"C:\Users\me\AppData\Local\Programs\Grade Calculator\Grade Calculator.exe"),
        webview_dir=Path(r"C:\Users\me\AppData\Roaming\Grade Calculator\webview"),
    )
    assert "$appPid = 4242" in script
    assert "$webviewDir = 'C:\\Users\\me\\AppData\\Roaming\\Grade Calculator\\webview'" in script
    assert "EBWebView\\lockfile" in script
    assert "Test-LockedFile" in script
    assert "Stop-GradeCalculatorWebView" in script
    assert "Start-Process -FilePath $installer" in script
    assert "'/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NORESTARTAPPLICATIONS', '/CLOSEAPPLICATIONS', '/FORCECLOSEAPPLICATIONS'" in script
    assert "$installerLog = 'C:\\Users\\me\\AppData\\Roaming\\Grade Calculator\\updates\\installer.log'" in script
    assert "('/LOG=' + $installerLog)" in script
    assert "Get-Content -LiteralPath $installerLog -Tail 24" in script
    assert "$process.WaitForExit()" in script
    assert "$executable = 'C:\\Users\\me\\AppData\\Local\\Programs\\Grade Calculator\\Grade Calculator.exe'" in script
    assert "Test-RunningExecutable" in script
    assert "Start-Process -FilePath $executable" in script
    assert "Write-Status 'applied'" in script
    assert "Write-Status 'failed'" in script


def test_windows_uninstall_script_waits_for_webview_and_retries_cleanup():
    script = _windows_uninstall_script(
        executable=Path(r"C:\Users\me\AppData\Local\Programs\Grade Calculator\Grade Calculator.exe"),
        data_dir=Path(r"C:\Users\me\AppData\Roaming\Grade Calculator"),
        script=Path(r"C:\Users\me\AppData\Local\Temp\GradeCalculator-uninstall\uninstall-grade-calculator.ps1"),
        pid=4242,
    )
    assert "$appPid = 4242" in script
    assert "Stop-GradeCalculatorWebView" in script
    assert "EBWebView\\lockfile" in script
    assert "Start-Process -FilePath $uninstaller" in script
    assert "Some Grade Calculator files are still in use" in script


def test_apply_status_survives_and_can_be_acked(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: tmp_path)
    monkeypatch.setattr("backend.updates.httpx.Client", _FakeGithubClient)
    write_update_status(
        "failed_launched_staged",
        version="9.9.9",
        message="Could not replace the installed file",
        staged=str(tmp_path / "updates" / "app.exe"),
    )
    from backend.updates import check_for_updates

    payload = check_for_updates()
    assert payload["apply_status"]["status"] == "failed_launched_staged"
    assert "Could not replace" in payload["apply_status"]["message"]

    client = TestClient(app)
    assert client.post("/api/updates/status/ack").json()["ok"] is True
    assert load_update_status() is None
    cleared = check_for_updates()
    assert cleared["apply_status"] is None
    assert acknowledge_update_status()["ok"] is True


def test_applied_status_clears_when_version_matches(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: tmp_path)
    monkeypatch.setattr("backend.updates.httpx.Client", _FakeGithubClient)
    from backend import updates as updates_mod

    write_update_status("applied", version=updates_mod.__version__, message="Update installed")
    payload = updates_mod.check_for_updates()
    assert payload["apply_status"] is None
    assert load_update_status() is None


def test_pending_status_hidden_from_toast_payload(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.updates.user_data_dir", lambda: tmp_path)
    monkeypatch.setattr("backend.updates.httpx.Client", _FakeGithubClient)
    write_update_status("pending", version="9.9.9", message="Waiting…")
    from backend.updates import check_for_updates

    payload = check_for_updates()
    assert payload["apply_status"] is None
    assert load_update_status()["status"] == "pending"
