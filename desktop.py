#!/usr/bin/env python3
from __future__ import annotations

import logging
import html
import multiprocessing
import socket
import sys
import threading
import time
import urllib.request
import urllib.parse
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _fatal(message: str) -> None:
    logging.error(message)
    try:
        import tkinter
        from tkinter import messagebox

        root = tkinter.Tk()
        root.withdraw()
        messagebox.showerror("Grade Calculator", message)
        root.destroy()
    except Exception:
        pass
    raise SystemExit(1)


DESKTOP_PORT = 18765


class DesktopApi:
    def open_feedback_url(self, url: str) -> dict:
        from backend.paths import github_repo

        parsed = urllib.parse.urlsplit(url)
        expected_path = f"/{github_repo().strip('/')}/issues/new"
        if parsed.scheme != "https" or parsed.netloc != "github.com" or parsed.path != expected_path or parsed.fragment:
            raise ValueError("Invalid feedback URL")
        if not webbrowser.open(url, new=2):
            raise RuntimeError("Could not open the default browser")
        return {"opened": True}

    def save_gradebook_setup(self, filename: str, contents: str) -> dict:
        import webview

        selected = webview.windows[0].create_file_dialog(
            webview.FileDialog.SAVE,
            save_filename=Path(filename).name,
            file_types=("JSON files (*.json)",),
        )
        if not selected:
            return {"saved": False}
        destination = Path(selected if isinstance(selected, str) else selected[0])
        destination.write_text(contents, encoding="utf-8")
        return {"saved": True}


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _server_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("127.0.0.1", DESKTOP_PORT))
            return DESKTOP_PORT
        except OSError:
            logging.warning("Desktop port %s is busy; using a random port", DESKTOP_PORT)
            return _free_port()


def _wait_for_server(url: str, attempts: int = 80) -> None:
    for _ in range(attempts):
        try:
            urllib.request.urlopen(url, timeout=0.25)
            return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("The Grade Calculator server did not start. Check desktop.log and try again.")


LOADING_SCREEN = """<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;background:#12131a;color:#e8e4d9;font:16px system-ui,sans-serif;display:grid;place-items:center;height:100vh}
main{text-align:center}.spinner{width:30px;height:30px;margin:0 auto 20px;border:3px solid #383941;border-top-color:#e4b86d;border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}p{color:#aaa}</style></head>
<body><main><div class="spinner"></div><strong>Grade Calculator</strong><p>Opening your gradebook…</p></main></body></html>"""


def _start_server(window, port: int) -> None:
    try:
        import uvicorn
        from backend.main import app

        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
        server = uvicorn.Server(config)
        threading.Thread(target=server.run, daemon=True).start()
        _wait_for_server(f"http://127.0.0.1:{port}/api/meta")
        window.load_url(f"http://127.0.0.1:{port}/gpa")
    except Exception as exc:
        logging.exception("Desktop server failed to start")
        window.load_html(
            '<body style="background:#12131a;color:#e8e4d9;font:16px system-ui;'
            'padding:32px"><h2>Unable to open Grade Calculator</h2><p>'
            + html.escape(str(exc)) + '</p><p>Check desktop.log and try again.</p></body>'
        )


def main() -> None:
    from backend.paths import frontend_dist, user_data_dir
    from backend.version import __version__

    data_dir = user_data_dir()
    logging.basicConfig(
        filename=data_dir / "desktop.log",
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    dist = frontend_dist()
    if not dist.exists():
        _fatal("The app UI is missing. Rebuild with: cd frontend && npm run build")

    import webview

    port = _server_port()
    storage = data_dir / "webview"
    storage.mkdir(parents=True, exist_ok=True)
    window = webview.create_window(
        f"Grade Calculator {__version__}",
        html=LOADING_SCREEN,
        width=1280,
        height=840,
        min_size=(960, 640),
        background_color="#12131a",
        text_select=True,
        js_api=DesktopApi(),
    )
    webview.start(_start_server, (window, port), private_mode=False, storage_path=str(storage))


if __name__ == "__main__":
    multiprocessing.freeze_support()
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        logging.exception("Desktop app failed")
        extra = ""
        if sys.platform == "win32":
            extra = (
                "\n\nOn Windows this app needs Microsoft Edge WebView2. "
                "Install it from https://aka.ms/webview2installer and try again."
            )
        _fatal(f"Grade Calculator failed to start:\n{exc}{extra}")
