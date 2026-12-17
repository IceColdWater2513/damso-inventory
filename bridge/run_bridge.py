"""담소 전산재고 PC 로컬 브리지 실행 진입점."""

from __future__ import annotations

import argparse
import sys
import threading
import time
import webbrowser
from pathlib import Path

# Allow running from any working directory
sys.path.insert(0, str(Path(__file__).resolve().parent))

import uvicorn

import config


def main() -> None:
    parser = argparse.ArgumentParser(description=config.APP_NAME)
    parser.add_argument("--host", default=config.HOST)
    parser.add_argument("--port", type=int, default=config.PORT)
    parser.add_argument("--open", action="store_true", help="실행 후 브라우저로 전산재고 열기")
    args = parser.parse_args()

    url = f"http://{args.host}:{args.port}"
    print("=" * 64)
    print(f"  {config.APP_NAME} v{config.APP_VERSION}")
    print(f"  브리지 주소: {url}")
    if config.DOCS_DIR.exists():
        print(f"  로컬 웹앱  : {url}/")
    print("  ※ Edge(IE 모드)에서 익스트림포스에 로그인해 두세요.")
    print("  ※ 이 창을 닫으면 PC 익스트림포스 연동이 중지됩니다.")
    print("=" * 64)

    if args.open:
        def _open():
            time.sleep(1.0)
            webbrowser.open(url + "/")
        threading.Thread(target=_open, daemon=True).start()

    uvicorn.run("server:app", host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
