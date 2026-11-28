"""Start the app from any directory:  python run.py

Picks a free port (8000, then 8080, 8001, 8888), prints the URL and opens the browser.
Set PORT to force a port, NO_BROWSER=1 to skip opening the browser.
"""
import os
import socket
import sys
import threading
import webbrowser

import uvicorn

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.chdir(HERE)


def _free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def pick_port() -> int:
    if os.environ.get("PORT"):
        return int(os.environ["PORT"])
    for p in (8000, 8080, 8001, 8888):
        if _free(p):
            return p
    raise SystemExit("Ports 8000/8080/8001/8888 are all busy. Set PORT=<number> and try again.")


if __name__ == "__main__":
    port = pick_port()
    url = f"http://localhost:{port}"
    print(f"\n  Open {url} in your browser  (Ctrl+C to stop)\n")
    if not os.environ.get("NO_BROWSER"):
        threading.Timer(2.0, lambda: webbrowser.open(url)).start()
    uvicorn.run("app.main:app", host="127.0.0.1", port=port, app_dir=HERE)
