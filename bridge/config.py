"""담소 전산재고 PC 로컬 브리지 설정 (Edge IE 모드 익스트림포스 연동)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

if getattr(sys, "frozen", False):
    BASE_DIR = Path(sys.executable).resolve().parent
    BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", str(BASE_DIR)))
    PROJECT_ROOT = BASE_DIR
else:
    BASE_DIR = Path(__file__).resolve().parent
    BUNDLE_DIR = BASE_DIR
    PROJECT_ROOT = BASE_DIR.parent

APP_NAME = "담소 전산재고 익스트림포스 브리지"
APP_VERSION = "1.0.0"

HOST = os.getenv("DAMSO_INV_HOST", "127.0.0.1")
PORT = int(os.getenv("DAMSO_INV_PORT", "8788"))

# PWA 정적 파일 폴더 (로컬에서 http://127.0.0.1:8788 로 바로 열기 지원)
DOCS_DIR = PROJECT_ROOT / "docs"
LOCAL_SEED_PATH = PROJECT_ROOT / "local_data" / "seed_2026.json"

# 익스트림포스 ASP 창 & [상품별 출고반품 현황] / [출고준비-총상품] 탭 상수
EXTREMEPOS_WINDOW_PATTERN = "ExtremePOS ASP|FOOD|익스트림|상품별 출고반품|출고준비-총상품"
EXTREMEPOS_PROCESS_NAME = "msedge.exe"

SND_GOODS_PAGE_HINT = "SND100HS_GOODS.aspx"
SND_GOODS_WINDOW_ID = "00500007"
SND_GOODS_MENU_NAME = "상품별 출고반품 현황"
SND_GOODS_MENU_URL = (
    "Send/SND100HS_GOODS.aspx"
    "?sectionID=005&sectionName=출고관리&programID=00007&programName=상품별 출고반품 현황"
)

ORD_PREP_PAGE_HINT = "ORD100HS_GOODS.aspx"
ORD_PREP_WINDOW_ID = "00400008"
ORD_PREP_MENU_NAME = "출고준비-총상품"
ORD_PREP_MENU_URL = (
    "Order/ORD100HS_GOODS.aspx"
    "?sectionID=004&sectionName=발주관리&programID=00008&programName=출고준비-총상품"
)

QUERY_TIMEOUT_SEC = 25.0
