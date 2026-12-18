"""담소 전산재고 PC 로컬 브리지 FastAPI 서버 (127.0.0.1:8788).

- GitHub Pages (HTTPS) PWA에서 로컬 Edge IE 모드 익스트림포스를 조회할 수 있게
  CORS + Private Network Access 헤더를 제공합니다.
- 로컬 PC에서 http://127.0.0.1:8788/ 로 접속하면 docs/ PWA도 바로 실행됩니다.
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Any

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import config
from snd_goods_driver import SndGoodsService


class QueryDayReq(BaseModel):
    invDate: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    offsetDays: int = Field(default=1, ge=-7, le=7)
    force: bool = False
    includeOrderPrep: bool = True


class QueryRangeReq(BaseModel):
    startInvDate: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    endInvDate: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    offsetDays: int = Field(default=1, ge=-7, le=7)
    skipSaturdays: bool = False
    force: bool = False
    includeOrderPrep: bool = True


class CatalogReq(BaseModel):
    days: int = Field(default=30, ge=1, le=90)


def _is_allowed_origin(origin: str, path: str) -> bool:
    if not origin:
        return True
    low = origin.lower().rstrip("/")
    is_local = low.startswith("http://127.0.0.1") or low.startswith("http://localhost")
    if path == "/api/local-seed":
        return is_local
    return is_local or (low.startswith("https://") and low.endswith(".github.io")) or ".github.io:" in low


def create_app(service: SndGoodsService | None = None) -> FastAPI:
    app = FastAPI(title=config.APP_NAME, version=config.APP_VERSION)
    svc = service or SndGoodsService()

    @app.middleware("http")
    async def cors_and_pna(request: Request, call_next):
        origin = request.headers.get("origin") or ""
        allowed = _is_allowed_origin(origin, request.url.path)
        if request.method == "OPTIONS":
            resp = Response(status_code=204 if allowed else 403)
        elif origin and not allowed and request.url.path.startswith("/api/"):
            return JSONResponse(status_code=403, content={"ok": False, "error": "ORIGIN_NOT_ALLOWED"})
        else:
            resp = await call_next(request)
        if origin and allowed:
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
            resp.headers["Access-Control-Allow-Private-Network"] = "true"
            resp.headers["Vary"] = "Origin"
        return resp

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        try:
            epos = svc.status()
        except Exception as exc:
            epos = {"connected": False, "tabOpen": False, "message": f"상태 확인 오류: {exc}"}
        return {
            "ok": True,
            "name": config.APP_NAME,
            "version": config.APP_VERSION,
            "epos": epos,
            "hasLocalSeed": config.LOCAL_SEED_PATH.exists(),
        }

    @app.post("/api/epos/query-day")
    def query_day(req: QueryDayReq) -> dict[str, Any]:
        try:
            return {"ok": True, **svc.query_day(req.invDate, req.offsetDays, req.force, req.includeOrderPrep)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/epos/query-range")
    def query_range(req: QueryRangeReq) -> dict[str, Any]:
        try:
            job = svc.start_range_job(
                req.startInvDate,
                req.endInvDate,
                req.offsetDays,
                req.skipSaturdays,
                req.force,
                req.includeOrderPrep,
            )
            return {"ok": True, "jobId": job.job_id, "total": job.total}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/epos/jobs/{job_id}")
    def get_job(job_id: str) -> dict[str, Any]:
        job = svc.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="작업을 찾지 못했습니다.")
        return {"ok": True, **job.to_dict()}

    @app.post("/api/epos/jobs/{job_id}/cancel")
    def cancel_job(job_id: str) -> dict[str, Any]:
        ok = svc.cancel_job(job_id)
        return {"ok": ok}

    @app.post("/api/epos/catalog")
    def catalog(req: CatalogReq) -> dict[str, Any]:
        try:
            return {"ok": True, **svc.fetch_catalog(req.days)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/shutdown")
    def shutdown() -> dict[str, Any]:
        """웹 UI 또는 브리지_종료.bat 에서 백그라운드 브리지를 안전하게 종료."""
        def _bye() -> None:
            time.sleep(0.25)
            os._exit(0)
        threading.Thread(target=_bye, daemon=True).start()
        return {"ok": True, "message": "브리지를 종료합니다."}

    @app.get("/api/local-seed")
    def local_seed() -> Response:
        if not config.LOCAL_SEED_PATH.exists():
            raise HTTPException(status_code=404, detail="로컬 시드 파일(local_data/seed_2026.json)이 없습니다.")
        data = json.loads(config.LOCAL_SEED_PATH.read_text(encoding="utf-8"))
        return JSONResponse(content=data)

    if config.DOCS_DIR.exists():
        app.mount("/", StaticFiles(directory=str(config.DOCS_DIR), html=True), name="pwa")

    return app


app = create_app()
