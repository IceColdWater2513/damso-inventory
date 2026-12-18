"""Excel 시드 변환, 잔고 검증, FastAPI 브리지 CORS/엔드포인트 단위 테스트."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "bridge"))

from fastapi.testclient import TestClient
from server import create_app


class _FakeEposService:
    def status(self):
        return {
            "connected": True,
            "windowTitle": "ExtremePOS ASP (MOCK)",
            "tabOpen": True,
            "ordTabOpen": True,
            "currentStart": "2026-12-18",
            "currentEnd": "2026-12-18",
            "rowCount": 2,
            "message": "연결됨 (MOCK)",
        }

    def query_day(
        self,
        inv_date: str,
        offset_days: int = 1,
        force: bool = False,
        include_order_prep: bool = True,
    ):
        return {
            "invDate": inv_date,
            "sendDate": "2026-12-18",
            "cached": True,
            "rows": [
                {"code": "70005", "name": "염통(시세변동)", "type1": "순대", "unit": "봉", "sendQty": 34, "returnQty": 0, "realQty": 34},
                {"code": "00036", "name": "액상사골(엑기스)", "type1": "소스,다데기", "unit": "봉", "sendQty": 29, "returnQty": 2, "realQty": 27},
            ],
            "orderRows": [
                {"code": "70068", "name": "머리고기(시세변동)/두", "type1": "순대", "unit": "봉", "orderQty": 239, "confirmQty": 239},
            ]
            if include_order_prep
            else [],
        }


def test_seed_json_integrity():
    seed_path = ROOT / "local_data" / "seed_2026.json"
    assert seed_path.exists(), "seed_2026.json 이 존재해야 합니다."
    data = json.loads(seed_path.read_text(encoding="utf-8"))
    assert len(data["products"]) >= 48
    assert len(data["months"]) >= 12
    assert "2026.01" in data["months"] and "2026.12" in data["months"]
    # Verify 포장용기 exact HSL-resolved color
    p_pkg = next(p for p in data["products"] if p["name"] == "포장 02(구2호)*8")
    assert p_pkg["color"] == "#8EB4E3"
    # Verify 얼큰소스 in 2026.09/10 was parsed despite blank Row 2 subheaders
    erl = next(p for p in data["products"] if p["name"] == "얼큰소스")
    assert any(erl["id"] in dm for dm in data["months"]["2026.09"]["days"].values())
    assert any(erl["id"] in dm for dm in data["months"]["2026.10"]["days"].values())
    # Verify no company inventory data or secrets leaked into docs/js/config.js
    cfg_txt = (ROOT / "docs" / "js" / "config.js").read_text(encoding="utf-8")
    assert "액상사골" not in cfg_txt
    assert "SECRET_TOKEN" not in cfg_txt


def test_bridge_api_and_cors():
    app = create_app(service=_FakeEposService())
    client = TestClient(app)

    # Localhost allowed
    r = client.get("/api/health", headers={"Origin": "http://127.0.0.1:8788"})
    assert r.status_code == 200
    assert r.headers.get("access-control-allow-origin") == "http://127.0.0.1:8788"
    assert r.headers.get("access-control-allow-private-network") == "true"
    assert r.json()["epos"]["connected"] is True

    # GitHub Pages allowed for query-day, blocked for /api/local-seed
    r_gh = client.post(
        "/api/epos/query-day",
        json={"invDate": "2026-12-17", "offsetDays": 1, "includeOrderPrep": True},
        headers={"Origin": "https://damso.github.io"},
    )
    assert r_gh.status_code == 200
    assert len(r_gh.json()["rows"]) == 2
    assert len(r_gh.json()["orderRows"]) == 1
    assert r_gh.json()["orderRows"][0]["orderQty"] == 239

    r_seed_gh = client.get("/api/local-seed", headers={"Origin": "https://damso.github.io"})
    assert r_seed_gh.status_code == 403

    r_seed_local = client.get("/api/local-seed", headers={"Origin": "http://127.0.0.1:8788"})
    assert r_seed_local.status_code == 200
    assert len(r_seed_local.json()["products"]) >= 48

    # Arbitrary untrusted origin blocked
    r_evil = client.get("/api/health", headers={"Origin": "https://evil.example.com"})
    assert r_evil.status_code == 403

    # Static PWA served at /
    r_idx = client.get("/")
    assert r_idx.status_code == 200
    assert "담소 전산재고" in r_idx.text
