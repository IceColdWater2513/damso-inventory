"""담소 전산재고 PC 로컬 브리지 실행 진입점."""

from __future__ import annotations

import argparse
import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

# Allow running from any working directory (including damso-inv:// protocol)
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
os.chdir(str(HERE))

import config


def _is_port_open(host: str, port: int, timeout: float = 0.4) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _configure_silent_streams() -> Path:
    """pythonw.exe 환경에서 sys.stdout/stderr 가 None 이어도 uvicorn 이 안전하게 실행되도록 로그 파일로 연결."""
    log_dir = config.BASE_DIR / "data"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_path = log_dir / "bridge.log"
    fh = open(log_path, "a", encoding="utf-8", buffering=1)
    if sys.stdout is None:
        sys.stdout = fh  # type: ignore[assignment]
    if sys.stderr is None:
        sys.stderr = fh  # type: ignore[assignment]
    return log_path


def main() -> None:
    parser = argparse.ArgumentParser(description=config.APP_NAME)
    parser.add_argument("--host", default=config.HOST)
    parser.add_argument("--port", type=int, default=config.PORT)
    parser.add_argument("--open", action="store_true", help="실행 후 브라우저로 전산재고 열기")
    parser.add_argument("--silent", action="store_true", help="콘솔 출력 없이 백그라운드 로그로 실행")
    args, _unknown = parser.parse_known_args()

    is_silent = args.silent or sys.stdout is None or sys.stderr is None
    if is_silent:
        _configure_silent_streams()

    url = f"http://{args.host}:{args.port}"

    # 이미 브리지가 실행 중이면 중복 실행하지 않고 조용히 종료
    if _is_port_open(args.host, args.port):
        if args.open:
            webbrowser.open(url + "/")
        elif not is_silent:
            print(f"[안내] 이미 {url} 에서 브리지가 실행 중입니다.")
        return

    import uvicorn

    if not is_silent:
        print("=" * 64)
        print(f"  {config.APP_NAME} v{config.APP_VERSION}")
        print(f"  브리지 주소: {url}")
        if config.DOCS_DIR.exists():
            print(f"  로컬 웹앱  : {url}/")
        print("  ※ Edge(IE 모드)에서 익스트림포스에 로그인해 두세요.")
        print("  ※ 이 창을 닫으면 PC 익스트림포스 연동이 중지됩니다.")
        print("=" * 64)
    else:
        print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] Starting {config.APP_NAME} on {url}", flush=True)

    if args.open:
        def _open():
            time.sleep(1.0)
            webbrowser.open(url + "/")
        threading.Thread(target=_open, daemon=True).start()

    uvicorn.run(
        "server:app",
        host=args.host,
        port=args.port,
        log_level="warning",
        log_config=None if is_silent else uvicorn.config.LOGGING_CONFIG,
    )


if __name__ == "__main__":
    main()
