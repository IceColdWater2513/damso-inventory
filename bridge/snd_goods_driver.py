"""[상품별 출고반품 현황 (SND100HS_GOODS.aspx)] 전용 조회 드라이버 (단일 STA 스레드)."""

from __future__ import annotations

import json
import queue
import threading
import time
import uuid
from concurrent.futures import Future
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

import config
from extremepos_bridge import (
    IeDialogWatcher,
    activate_or_open_mdi_tab,
    eval_js_json,
    find_extremepos_window,
    find_ie_document,
)


def _to_num(val: Any) -> int | float:
    try:
        s = str(val or "").replace(",", "").strip()
        if not s:
            return 0
        f = float(s)
        return int(f) if f == int(f) else round(f, 4)
    except (TypeError, ValueError):
        return 0


def _read_dataset_rows(doc: Any) -> list[dict[str, Any]]:
    raw = eval_js_json(
        doc,
        "var ds = document.getElementById('HBDataSet1');"
        "if (!ds) return [];"
        "var out = [];"
        "for (var i = 1; i <= ds.CountRow; i++) {"
        "  var code = String(ds.NameValue(i, 'GOODS_CODE') || '').replace(/^\\s+|\\s+$/g, '');"
        "  var name = String(ds.NameValue(i, 'GOODS_NAME') || '').replace(/^\\s+|\\s+$/g, '');"
        "  if (!code) continue;"
        "  out.push({"
        "    type1: String(ds.NameValue(i, 'TYPE_NAME01') || ''),"
        "    code: code,"
        "    name: name,"
        "    unit: String(ds.NameValue(i, 'UNIT') || ''),"
        "    sendQty: String(ds.NameValue(i, 'SEND_QTY') || '0'),"
        "    returnQty: String(ds.NameValue(i, 'RETURN_QTY') || '0'),"
        "    realQty: String(ds.NameValue(i, 'REAL_QTY') || '0'),"
        "    sendCount: String(ds.NameValue(i, 'SEND_COUNT') || '0'),"
        "    returnCount: String(ds.NameValue(i, 'RETURN_COUNT') || '0')"
        "  });"
        "}"
        "return out;",
    )
    rows: list[dict[str, Any]] = []
    for r in raw or []:
        rows.append(
            {
                "type1": r["type1"].strip(),
                "code": r["code"].strip(),
                "name": r["name"].strip(),
                "unit": r["unit"].strip(),
                "sendQty": _to_num(r["sendQty"]),
                "returnQty": _to_num(r["returnQty"]),
                "realQty": _to_num(r["realQty"]),
                "sendCount": int(_to_num(r["sendCount"])),
                "returnCount": int(_to_num(r["returnCount"])),
            }
        )
    return rows


def _install_load_hooks(doc: Any) -> None:
    eval_js_json(
        doc,
        "window.__dinvDone = false;"
        "window.__dinvErr = '';"
        "window.__dinvRowCnt = -1;"
        "if (!window.__dinvHooked) {"
        "  var origDone = window.OnLoadCompleted;"
        "  window.OnLoadCompleted = function(objCur, rowcnt) {"
        "    try { msgBool = false; } catch(e) {}"
        "    try { if (typeof origDone === 'function') origDone(objCur, rowcnt); } catch(e) {}"
        "    window.__dinvRowCnt = Number(rowcnt || 0);"
        "    window.__dinvDone = true;"
        "  };"
        "  var origErr = window.OnLoadError;"
        "  window.OnLoadError = function(objCur) {"
        "    var m = '';"
        "    try { m = String(objCur && objCur.ErrorMsg ? objCur.ErrorMsg : 'LOAD_ERROR'); } catch(e) {}"
        "    window.__dinvErr = m;"
        "    window.__dinvDone = true;"
        "    if (m.indexOf('Session') < 0 && typeof origErr === 'function') {"
        "      try { origErr(objCur); } catch(e) {}"
        "    }"
        "  };"
        "  window.__dinvHooked = true;"
        "}"
        "return true;",
    )


def _read_page_state(doc: Any) -> dict[str, Any]:
    return eval_js_json(
        doc,
        "var ds = document.getElementById('HBDataSet1');"
        "var f = document.forms[0] || window.form1;"
        "return {"
        "  startDate: f && f.startDateButton ? String(f.startDateButton.value || '') : '',"
        "  endDate: f && f.endDateButton ? String(f.endDateButton.value || '') : '',"
        "  upjang: f && f.searchUpjangCodeTextBox ? String(f.searchUpjangCodeTextBox.value || '') : '',"
        "  dst: f && f.searchDstCodeTextBox ? String(f.searchDstCodeTextBox.value || '') : '',"
        "  step: f && f.menuStepDepthDropDownList ? String(f.menuStepDepthDropDownList.value || '0') : '0',"
        "  searchBool: typeof window.searchBool !== 'undefined' ? Boolean(window.searchBool) : false,"
        "  rowCount: ds ? Number(ds.CountRow || 0) : -1,"
        "  done: Boolean(window.__dinvDone),"
        "  err: String(window.__dinvErr || '')"
        "};",
    ) or {}


def _sta_get_status() -> dict[str, Any]:
    win = find_extremepos_window()
    if not win:
        return {
            "connected": False,
            "windowTitle": "",
            "tabOpen": False,
            "message": "익스트림포스(Edge IE 모드) 창을 찾지 못했습니다.",
        }
    doc = find_ie_document(win.hwnd, config.SND_GOODS_PAGE_HINT)
    if not doc:
        return {
            "connected": True,
            "windowTitle": win.title,
            "tabOpen": False,
            "message": "연결됨 ([상품별 출고반품 현황] 탭은 조회 시 자동으로 열립니다).",
        }
    st = _read_page_state(doc)
    return {
        "connected": True,
        "windowTitle": win.title,
        "tabOpen": True,
        "currentStart": st.get("startDate", ""),
        "currentEnd": st.get("endDate", ""),
        "rowCount": st.get("rowCount", 0),
        "message": f"연결됨 · 현재 화면 {st.get('startDate')}~{st.get('endDate')} ({st.get('rowCount', 0)}건)",
    }


def _sta_query_span(start_date: str, end_date: str, force: bool = False) -> dict[str, Any]:
    win = find_extremepos_window()
    if not win:
        raise RuntimeError(
            "익스트림포스(Edge IE 모드) 창을 찾지 못했습니다. "
            "Edge에서 익스트림포스에 로그인된 창을 열어 둔 상태에서 다시 시도해 주세요."
        )
    doc = find_ie_document(win.hwnd, config.SND_GOODS_PAGE_HINT)
    if doc is None:
        doc, err = activate_or_open_mdi_tab(
            win.hwnd,
            window_id=config.SND_GOODS_WINDOW_ID,
            menu_name=config.SND_GOODS_MENU_NAME,
            menu_url=config.SND_GOODS_MENU_URL,
            page_hint=config.SND_GOODS_PAGE_HINT,
        )
        if doc is None:
            raise RuntimeError(err)
        time.sleep(0.4)

    st = _read_page_state(doc)
    already_loaded = (
        not force
        and st.get("searchBool")
        and st.get("startDate") == start_date
        and st.get("endDate") == end_date
        and st.get("upjang") == ""
        and st.get("dst") == ""
        and st.get("step") == "0"
    )
    if already_loaded:
        return {
            "startDate": start_date,
            "endDate": end_date,
            "cached": True,
            "rows": _read_dataset_rows(doc),
        }

    _install_load_hooks(doc)
    watcher = IeDialogWatcher(auto_confirm=True)
    watcher.start()
    try:
        eval_js_json(
            doc,
            f"var s = {json.dumps(start_date)};"
            f"var e = {json.dumps(end_date)};"
            "var f = document.forms[0] || window.form1;"
            "try { msgBool = false; } catch(ex) {}"
            "f.searchUpjangCodeTextBox.value = '';"
            "f.searchUpjangNameTextBox.value = '모든매장';"
            "f.searchDstCodeTextBox.value = '';"
            "f.searchDstNameTextBox.value = '모든물류';"
            "if (f.menuStepDepthDropDownList) f.menuStepDepthDropDownList.value = '0';"
            "f.startDateButton.value = s;"
            "f.endDateButton.value = e;"
            "window.__dinvDone = false;"
            "window.__dinvErr = '';"
            "OnSearch();"
            "return true;",
        )

        deadline = time.monotonic() + config.QUERY_TIMEOUT_SEC
        while time.monotonic() < deadline:
            time.sleep(0.18)
            cur = _read_page_state(doc)
            if cur.get("err"):
                if "Session" in cur["err"]:
                    raise RuntimeError("익스트림포스 세션이 만료되었습니다. Edge에서 다시 로그인해 주세요.")
                raise RuntimeError(f"익스트림포스 조회 오류: {cur['err']}")
            if cur.get("done") or cur.get("searchBool"):
                break
        else:
            raise RuntimeError(f"익스트림포스 조회 시간 초과 ({start_date}~{end_date})")

        rows = _read_dataset_rows(doc)
        return {
            "startDate": start_date,
            "endDate": end_date,
            "cached": False,
            "rows": rows,
            "dialogs": watcher.messages,
        }
    finally:
        watcher.stop()


class _StaWorker:
    """COM MSHTML 호출을 단일 STA 스레드에서 안전하게 직렬화 실행."""

    def __init__(self) -> None:
        self._q: queue.Queue[tuple[Any, tuple[Any, ...], dict[str, Any], Future[Any]]] = queue.Queue()
        self._thread = threading.Thread(target=self._run, name="epos-sta", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        import pythoncom

        pythoncom.CoInitialize()
        try:
            while True:
                fn, args, kwargs, fut = self._q.get()
                if fut.cancelled():
                    continue
                try:
                    fut.set_result(fn(*args, **kwargs))
                except BaseException as exc:
                    fut.set_exception(exc)
        finally:
            pythoncom.CoUninitialize()

    def call(self, fn: Any, *args: Any, **kwargs: Any) -> Any:
        fut: Future[Any] = Future()
        self._q.put((fn, args, kwargs, fut))
        return fut.result(timeout=config.QUERY_TIMEOUT_SEC + 15.0)


@dataclass
class RangeJob:
    job_id: str
    start_inv_date: str
    end_inv_date: str
    offset_days: int
    total: int
    completed: int = 0
    status: str = "running"  # running | done | cancelled | error
    current_label: str = ""
    error: str = ""
    days: list[dict[str, Any]] = field(default_factory=list)
    cancel_event: threading.Event = field(default_factory=threading.Event)

    def to_dict(self) -> dict[str, Any]:
        return {
            "jobId": self.job_id,
            "startInvDate": self.start_inv_date,
            "endInvDate": self.end_inv_date,
            "offsetDays": self.offset_days,
            "total": self.total,
            "completed": self.completed,
            "status": self.status,
            "currentLabel": self.current_label,
            "error": self.error,
            "days": self.days,
        }


class SndGoodsService:
    """FastAPI 엔드포인트에서 사용하는 고수준 익스트림포스 조회 서비스."""

    def __init__(self) -> None:
        self._sta = _StaWorker()
        self._jobs: dict[str, RangeJob] = {}
        self._jobs_lock = threading.Lock()

    def status(self) -> dict[str, Any]:
        return self._sta.call(_sta_get_status)

    def query_day(self, inv_date: str, offset_days: int = 1, force: bool = False) -> dict[str, Any]:
        d_inv = date.fromisoformat(inv_date)
        d_send = d_inv + timedelta(days=offset_days)
        send_str = d_send.isoformat()
        res = self._sta.call(_sta_query_span, send_str, send_str, force)
        res["invDate"] = inv_date
        res["sendDate"] = send_str
        return res

    def fetch_catalog(self, days: int = 30) -> dict[str, Any]:
        days = max(1, min(90, int(days)))
        end_d = date.today() + timedelta(days=1)
        start_d = end_d - timedelta(days=days)
        res = self._sta.call(_sta_query_span, start_d.isoformat(), end_d.isoformat(), False)
        return {
            "startDate": start_d.isoformat(),
            "endDate": end_d.isoformat(),
            "items": [
                {
                    "code": r["code"],
                    "name": r["name"],
                    "type1": r["type1"],
                    "unit": r["unit"],
                    "sendQty": r["sendQty"],
                }
                for r in res["rows"]
            ],
        }

    def start_range_job(
        self,
        start_inv_date: str,
        end_inv_date: str,
        offset_days: int = 1,
        skip_saturdays: bool = False,
        force: bool = False,
    ) -> RangeJob:
        d0 = date.fromisoformat(start_inv_date)
        d1 = date.fromisoformat(end_inv_date)
        if d1 < d0:
            raise ValueError("종료일이 시작일보다 빠릅니다.")
        if (d1 - d0).days > 62:
            raise ValueError("한 번에 최대 62일(약 2개월)까지만 일괄 조회할 수 있습니다.")

        targets: list[date] = []
        cur = d0
        while cur <= d1:
            if not (skip_saturdays and cur.weekday() == 5):
                targets.append(cur)
            cur += timedelta(days=1)

        job = RangeJob(
            job_id=uuid.uuid4().hex[:10],
            start_inv_date=start_inv_date,
            end_inv_date=end_inv_date,
            offset_days=offset_days,
            total=len(targets),
        )
        with self._jobs_lock:
            self._jobs[job.job_id] = job
            # Keep only recent 20 jobs
            if len(self._jobs) > 20:
                oldest = list(self._jobs.keys())[:-20]
                for k in oldest:
                    del self._jobs[k]

        def _worker() -> None:
            try:
                for idx, d_inv in enumerate(targets, 1):
                    if job.cancel_event.is_set():
                        job.status = "cancelled"
                        job.current_label = "사용자가 중지함"
                        return
                    inv_str = d_inv.isoformat()
                    send_str = (d_inv + timedelta(days=offset_days)).isoformat()
                    job.current_label = f"{idx}/{len(targets)} 조회 중: 재고 {inv_str} ← 출고 {send_str}"
                    res = self._sta.call(_sta_query_span, send_str, send_str, force)
                    job.days.append(
                        {
                            "invDate": inv_str,
                            "sendDate": send_str,
                            "cached": res["cached"],
                            "rowCount": len(res["rows"]),
                            "rows": res["rows"],
                        }
                    )
                    job.completed = idx
                    if idx < len(targets):
                        time.sleep(0.15)
                job.status = "done"
                job.current_label = f"완료 ({job.completed}일 조회됨)"
            except Exception as exc:
                job.status = "error"
                job.error = str(exc)
                job.current_label = f"오류: {exc}"

        threading.Thread(target=_worker, name=f"epos-job-{job.job_id}", daemon=True).start()
        return job

    def get_job(self, job_id: str) -> RangeJob | None:
        with self._jobs_lock:
            return self._jobs.get(job_id)

    def cancel_job(self, job_id: str) -> bool:
        with self._jobs_lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            job.cancel_event.set()
            return True
