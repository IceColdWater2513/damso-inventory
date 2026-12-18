"""익스트림포스 투트랙 조회 드라이버 (단일 STA 스레드).

1. 출고관리 > 상품별 출고반품 현황 (SND100HS_GOODS.aspx): 출고일자 D+1 조회 -> D+0 출고량
2. 발주관리 > 출고준비-총상품 (ORD100HS_GOODS.aspx): 출고준비상품 체크 해제 후 D+0 조회 -> 머리고기(발주량) 등
※ 두 탭 모두 안 열려 있으면 MDI2_FrameSet(fn_CreateWin)으로 자동 오픈 후 조회합니다.
"""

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


def _read_send_rows(doc: Any) -> list[dict[str, Any]]:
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


def _read_order_rows(doc: Any) -> list[dict[str, Any]]:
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
        "    orderQty: String(ds.NameValue(i, 'ORDER_QTY') || '0'),"
        "    confirmQty: String(ds.NameValue(i, 'CONFIRM_QTY') || '0'),"
        "    orderCount: String(ds.NameValue(i, 'ORDER_COUNT') || '0')"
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
                "orderQty": _to_num(r["orderQty"]),
                "confirmQty": _to_num(r["confirmQty"]),
                "orderCount": int(_to_num(r["orderCount"])),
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
        "  sendGoodsChecked: f && f.sendGoodsCheckBox ? Boolean(f.sendGoodsCheckBox.checked) : false,"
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
            "ordTabOpen": False,
            "message": "익스트림포스(Edge IE 모드) 창을 찾지 못했습니다.",
        }
    snd_doc = find_ie_document(win.hwnd, config.SND_GOODS_PAGE_HINT)
    ord_doc = find_ie_document(win.hwnd, config.ORD_PREP_PAGE_HINT)
    st = _read_page_state(snd_doc) if snd_doc else {}
    ord_st = _read_page_state(ord_doc) if ord_doc else {}
    parts = []
    if snd_doc:
        parts.append(f"출고반품({st.get('startDate', '')}, {st.get('rowCount', 0)}건)")
    else:
        parts.append("출고반품(조회 시 자동오픈)")
    if ord_doc:
        parts.append(f"출고준비-총상품({ord_st.get('startDate', '')}, {ord_st.get('rowCount', 0)}건)")
    else:
        parts.append("출고준비-총상품(조회 시 자동오픈)")
    return {
        "connected": True,
        "windowTitle": win.title,
        "tabOpen": bool(snd_doc),
        "ordTabOpen": bool(ord_doc),
        "currentStart": st.get("startDate", ""),
        "currentEnd": st.get("endDate", ""),
        "rowCount": st.get("rowCount", 0),
        "message": "연결됨 · " + " / ".join(parts),
    }


def _sta_open_or_get_doc(
    win_hwnd: int, *, window_id: str, menu_name: str, menu_url: str, page_hint: str
) -> tuple[Any, bool]:
    """탭이 이미 열려 있으면 가져오고, 안 열려 있으면 MDI2_FrameSet 으로 자동 오픈한다."""
    doc = find_ie_document(win_hwnd, page_hint)
    if doc is not None:
        return doc, False
    doc, err = activate_or_open_mdi_tab(
        win_hwnd,
        window_id=window_id,
        menu_name=menu_name,
        menu_url=menu_url,
        page_hint=page_hint,
        wait_sec=10.0,
    )
    if doc is None:
        raise RuntimeError(err)
    # 새로 열린 탭의 초기 자동 OnSearch()가 마무리되도록 잠시 대기
    time.sleep(0.5)
    return doc, True


def _sta_query_snd_span(start_date: str, end_date: str, force: bool = False) -> dict[str, Any]:
    win = find_extremepos_window()
    if not win:
        raise RuntimeError(
            "익스트림포스(Edge IE 모드) 창을 찾지 못했습니다. "
            "Edge에서 익스트림포스에 로그인된 창을 열어 둔 상태에서 다시 시도해 주세요."
        )
    doc, auto_opened = _sta_open_or_get_doc(
        win.hwnd,
        window_id=config.SND_GOODS_WINDOW_ID,
        menu_name=config.SND_GOODS_MENU_NAME,
        menu_url=config.SND_GOODS_MENU_URL,
        page_hint=config.SND_GOODS_PAGE_HINT,
    )

    st = _read_page_state(doc)
    already_loaded = (
        not force
        and not auto_opened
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
            "autoOpened": False,
            "rows": _read_send_rows(doc),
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
            "try { searchBool = false; } catch(ex) {}"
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
                raise RuntimeError(f"익스트림포스 출고반품 조회 오류: {cur['err']}")
            if cur.get("done") or cur.get("searchBool"):
                break
        else:
            raise RuntimeError(f"익스트림포스 출고반품 조회 시간 초과 ({start_date}~{end_date})")

        return {
            "startDate": start_date,
            "endDate": end_date,
            "cached": False,
            "autoOpened": auto_opened,
            "rows": _read_send_rows(doc),
            "dialogs": watcher.messages,
        }
    finally:
        watcher.stop()


def _sta_query_ord_prep(target_date: str, force: bool = False) -> dict[str, Any]:
    """발주관리 > 출고준비-총상품 (ORD100HS_GOODS.aspx): 출고준비상품 체크 해제 후 해당 일자 검색."""
    win = find_extremepos_window()
    if not win:
        raise RuntimeError("익스트림포스(Edge IE 모드) 창을 찾지 못했습니다.")

    doc, auto_opened = _sta_open_or_get_doc(
        win.hwnd,
        window_id=config.ORD_PREP_WINDOW_ID,
        menu_name=config.ORD_PREP_MENU_NAME,
        menu_url=config.ORD_PREP_MENU_URL,
        page_hint=config.ORD_PREP_PAGE_HINT,
    )

    st = _read_page_state(doc)
    already_loaded = (
        not force
        and not auto_opened
        and st.get("searchBool")
        and st.get("startDate") == target_date
        and st.get("endDate") == target_date
        and st.get("upjang") == ""
        and st.get("dst") == ""
        and st.get("step") == "0"
        and st.get("sendGoodsChecked") is False
    )
    if already_loaded:
        return {
            "orderDate": target_date,
            "cached": True,
            "autoOpened": False,
            "orderRows": _read_order_rows(doc),
        }

    _install_load_hooks(doc)
    watcher = IeDialogWatcher(auto_confirm=True)
    watcher.start()
    try:
        eval_js_json(
            doc,
            f"var d = {json.dumps(target_date)};"
            "var f = document.forms[0] || window.form1;"
            "try { msgBool = false; } catch(ex) {}"
            "f.searchUpjangCodeTextBox.value = '';"
            "f.searchUpjangNameTextBox.value = '모든매장';"
            "f.searchDstCodeTextBox.value = '';"
            "f.searchDstNameTextBox.value = '모든물류';"
            "if (f.sendGoodsCheckBox) f.sendGoodsCheckBox.checked = false;"
            "if (f.menuStepDepthDropDownList) f.menuStepDepthDropDownList.value = '0';"
            "f.startDateButton.value = d;"
            "f.endDateButton.value = d;"
            "try { searchBool = false; } catch(ex) {}"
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
                raise RuntimeError(f"출고준비-총상품 조회 오류: {cur['err']}")
            if cur.get("done") or cur.get("searchBool"):
                break
        else:
            raise RuntimeError(f"출고준비-총상품 조회 시간 초과 ({target_date})")

        return {
            "orderDate": target_date,
            "cached": False,
            "autoOpened": auto_opened,
            "orderRows": _read_order_rows(doc),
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
        return fut.result(timeout=config.QUERY_TIMEOUT_SEC + 20.0)


@dataclass
class RangeJob:
    job_id: str
    start_inv_date: str
    end_inv_date: str
    offset_days: int
    total: int
    completed: int = 0
    status: str = "running"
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
    """FastAPI 엔드포인트에서 사용하는 투트랙 익스트림포스 조회 서비스."""

    def __init__(self) -> None:
        self._sta = _StaWorker()
        self._jobs: dict[str, RangeJob] = {}
        self._jobs_lock = threading.Lock()

    def status(self) -> dict[str, Any]:
        return self._sta.call(_sta_get_status)

    def query_day(
        self,
        inv_date: str,
        offset_days: int = 1,
        force: bool = False,
        include_order_prep: bool = True,
    ) -> dict[str, Any]:
        d_inv = date.fromisoformat(inv_date)
        d_send = d_inv + timedelta(days=offset_days)
        send_str = d_send.isoformat()
        res = self._sta.call(_sta_query_snd_span, send_str, send_str, force)
        res["invDate"] = inv_date
        res["sendDate"] = send_str
        if include_order_prep:
            ord_res = self._sta.call(_sta_query_ord_prep, inv_date, force)
            res["orderDate"] = ord_res["orderDate"]
            res["orderRows"] = ord_res["orderRows"]
            res["orderCached"] = ord_res["cached"]
            res["orderAutoOpened"] = ord_res["autoOpened"]
        else:
            res["orderRows"] = []
        return res

    def fetch_catalog(self, days: int = 30) -> dict[str, Any]:
        days = max(1, min(90, int(days)))
        end_d = date.today() + timedelta(days=1)
        start_d = end_d - timedelta(days=days)
        res = self._sta.call(_sta_query_snd_span, start_d.isoformat(), end_d.isoformat(), False)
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
        include_order_prep: bool = True,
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
            if len(self._jobs) > 20:
                for k in list(self._jobs.keys())[:-20]:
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
                    job.current_label = (
                        f"{idx}/{len(targets)} 조회 중: 출고 {send_str}"
                        + (f" + 발주 {inv_str}" if include_order_prep else "")
                    )
                    res = self._sta.call(_sta_query_snd_span, send_str, send_str, force)
                    order_rows: list[dict[str, Any]] = []
                    if include_order_prep:
                        ord_res = self._sta.call(_sta_query_ord_prep, inv_str, force)
                        order_rows = ord_res["orderRows"]
                    job.days.append(
                        {
                            "invDate": inv_str,
                            "sendDate": send_str,
                            "cached": res["cached"],
                            "rowCount": len(res["rows"]),
                            "rows": res["rows"],
                            "orderRows": order_rows,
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
