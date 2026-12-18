"""Edge IE 모드 익스트림포스 ASP 창 탐지, MDI 탭 자동 전환, MSHTML COM 브리지.

damso_order_dispatch/app/extremepos_bridge.py 에서 검증된 패턴을 기반으로 합니다.
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import json
import re
import threading
import time
from dataclasses import dataclass
from typing import Any

import config

IE_ALERT_TITLES = (
    "웹 페이지 메시지",
    "Message from webpage",
    "Microsoft Edge",
    "Internet Explorer",
    "Windows Internet Explorer",
    "ExtremePOS",
)


@dataclass(slots=True)
class WindowInfo:
    hwnd: int
    title: str
    class_name: str
    pid: int
    process_name: str


def _get_process_name(pid: int) -> str:
    kernel32 = ctypes.windll.kernel32
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not hproc:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(512)
        size = wintypes.DWORD(512)
        if kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(size)):
            return buf.value.rsplit("\\", 1)[-1]
        return ""
    finally:
        kernel32.CloseHandle(hproc)


def find_extremepos_window(
    title_pattern: str = config.EXTREMEPOS_WINDOW_PATTERN,
    process_name: str = config.EXTREMEPOS_PROCESS_NAME,
) -> WindowInfo | None:
    """현재 열려 있는 Edge IE 모드 ExtremePOS ASP 창을 탐지한다."""
    import win32gui
    import win32process

    regex = re.compile(title_pattern, re.IGNORECASE)
    target_proc = (process_name or "").strip().lower()
    candidates: list[WindowInfo] = []

    def _cb(hwnd: int, _):
        if not win32gui.IsWindowVisible(hwnd):
            return True
        title = win32gui.GetWindowText(hwnd).strip()
        if not title or not regex.search(title):
            return True
        _, pid = win32process.GetWindowThreadProcessId(hwnd)
        pname = _get_process_name(pid)
        if target_proc and pname.lower() != target_proc:
            return True
        candidates.append(
            WindowInfo(
                hwnd=hwnd,
                title=title,
                class_name=win32gui.GetClassName(hwnd),
                pid=pid,
                process_name=pname,
            )
        )
        return True

    win32gui.EnumWindows(_cb, None)
    if not candidates:
        return None
    for c in candidates:
        if "extremepos" in c.title.lower():
            return c
    return candidates[0]


def activate_window(hwnd: int) -> None:
    import win32con
    import win32gui

    try:
        if win32gui.IsIconic(hwnd):
            win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
        win32gui.SetForegroundWindow(hwnd)
    except Exception:
        pass


class IeDialogWatcher:
    """IE 모드 모달 alert/confirm(#32770) 팝업을 백그라운드에서 자동 감지·응답."""

    def __init__(self, *, auto_confirm: bool = True) -> None:
        self.auto_confirm = auto_confirm
        self.messages: list[str] = []
        self._stop = threading.Event()
        self._seen_hwnds: set[int] = set()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=1.5)

    def _loop(self) -> None:
        import win32con
        import win32gui

        while not self._stop.is_set():
            try:
                dialogs: list[int] = []

                def _enum_cb(hwnd: int, _):
                    if not win32gui.IsWindowVisible(hwnd):
                        return True
                    if win32gui.GetClassName(hwnd) != "#32770":
                        return True
                    title = win32gui.GetWindowText(hwnd).strip()
                    if any(t in title for t in IE_ALERT_TITLES):
                        dialogs.append(hwnd)
                    return True

                win32gui.EnumWindows(_enum_cb, None)

                for dlg_hwnd in dialogs:
                    if dlg_hwnd in self._seen_hwnds:
                        continue
                    self._seen_hwnds.add(dlg_hwnd)
                    static_texts: list[str] = []
                    ok_btn: int | None = None

                    def _child_cb(ch: int, _):
                        nonlocal ok_btn
                        cls = win32gui.GetClassName(ch)
                        txt = win32gui.GetWindowText(ch).strip()
                        if cls in ("Static", "DirectUIHWND") and txt:
                            static_texts.append(txt)
                        if cls == "Button" and txt in ("확인", "OK", "예(&Y)", "예", "Yes"):
                            if ok_btn is None:
                                ok_btn = ch
                        return True

                    win32gui.EnumChildWindows(dlg_hwnd, _child_cb, None)
                    msg = " ".join(static_texts).strip()
                    if msg:
                        self.messages.append(msg)
                    if self.auto_confirm:
                        if ok_btn:
                            win32gui.PostMessage(ok_btn, win32con.BM_CLICK, 0, 0)
                        else:
                            win32gui.PostMessage(dlg_hwnd, win32con.WM_COMMAND, win32con.IDOK, 0)
            except Exception:
                pass
            time.sleep(0.1)


def _iter_ie_documents(edge_hwnd: int):
    import pythoncom
    import win32com.client
    import win32con
    import win32gui

    ie_hwnds: list[int] = []

    def _cb(hwnd: int, _):
        if win32gui.GetClassName(hwnd) == "Internet Explorer_Server":
            ie_hwnds.append(hwnd)
        return True

    win32gui.EnumChildWindows(edge_hwnd, _cb, None)
    if not ie_hwnds:
        return

    msg = win32gui.RegisterWindowMessage("WM_HTML_GETOBJECT")
    for hwnd in ie_hwnds:
        res = ctypes.c_ulong(0)
        ok = ctypes.windll.user32.SendMessageTimeoutW(
            hwnd, msg, 0, 0, win32con.SMTO_ABORTIFHUNG, 2000, ctypes.byref(res)
        )
        if not ok or not res.value:
            continue
        try:
            obj = pythoncom.ObjectFromLresult(res.value, pythoncom.IID_IDispatch, 0)
            yield hwnd, win32com.client.Dispatch(obj)
        except Exception:
            continue


def find_ie_document(edge_hwnd: int, page_hint: str) -> Any | None:
    hint_low = (page_hint or "").lower()
    for _hwnd, doc in _iter_ie_documents(edge_hwnd):
        try:
            url = str(doc.URL or "")
            if hint_low in url.lower():
                return doc
        except Exception:
            continue
    return None


def activate_or_open_mdi_tab(
    edge_hwnd: int,
    *,
    window_id: str,
    menu_name: str,
    menu_url: str,
    page_hint: str,
    wait_sec: float = 8.0,
) -> tuple[Any | None, str]:
    frameset_doc = find_ie_document(edge_hwnd, "MDI2_FrameSet.aspx")
    if frameset_doc is not None:
        try:
            frame_body = frameset_doc.parentWindow.frames.item("frame_body")
            tab_exists = find_ie_document(edge_hwnd, page_hint) is not None
            if tab_exists:
                js = f"fn_ActivateWindowID({json.dumps(window_id)});"
            else:
                js = (
                    f"fn_CreateWin({json.dumps(window_id)}, "
                    f"{json.dumps(menu_name, ensure_ascii=False)}, "
                    f"{json.dumps(menu_url, ensure_ascii=False)});"
                )
            frame_body.execScript(js, "JavaScript")
        except Exception:
            pass

    # 2) 대상 페이지 문서 + ActiveX(HBDataSet1) & OnSearch() 준비될 때까지 대기
    deadline = time.monotonic() + max(2.0, wait_sec)
    while time.monotonic() < deadline:
        doc = find_ie_document(edge_hwnd, page_hint)
        if doc is not None:
            try:
                ready = str(doc.readyState or "").lower()
                if ready == "complete":
                    ok = eval_js_json(
                        doc,
                        "return (typeof window.OnSearch === 'function') && !!document.getElementById('HBDataSet1');",
                    )
                    if ok:
                        return doc, ""
            except Exception:
                pass
        time.sleep(0.2)

    # 최종 폴백: 문서 자체는 열렸으면 반환
    doc = find_ie_document(edge_hwnd, page_hint)
    if doc is not None:
        return doc, ""

    return None, (
        f"익스트림포스 안에서 [{menu_name}({page_hint})] 화면을 열거나 찾지 못했습니다. "
        f"익스트림포스 메뉴에서 [{menu_name}] 화면을 먼저 열어 둔 뒤 다시 시도해 주세요."
    )


def eval_js_json(doc: Any, js_body: str) -> Any:
    serializer = (
        "function __dEsc(s){"
        "return String(s).replace(/\\\\/g,'\\\\\\\\').replace(/\"/g,'\\\\\"')"
        ".replace(/\\r/g,'\\\\r').replace(/\\n/g,'\\\\n').replace(/\\t/g,'\\\\t');"
        "}"
        "function __dJson(v){"
        "if(v===null||v===undefined) return 'null';"
        "var t=typeof v;"
        "if(t==='number') return isFinite(v)?String(v):'0';"
        "if(t==='boolean') return v?'true':'false';"
        "if(t==='string') return '\"'+__dEsc(v)+'\"';"
        "if(v instanceof Array){"
        "  var a=[]; for(var i=0;i<v.length;i++) a.push(__dJson(v[i]));"
        "  return '['+a.join(',')+']';"
        "}"
        "var p=[]; for(var k in v){ if(v.hasOwnProperty(k)) p.push('\"'+__dEsc(k)+'\":'+__dJson(v[k])); }"
        "return '{'+p.join(',')+'}';"
        "}"
    )
    script = (
        "(function(){"
        + serializer
        + "try {"
        f"var __res = (function(){{ {js_body} }})();"
        "document.documentElement.setAttribute('data-dinv-json', __dJson(__res));"
        "} catch(e) {"
        "document.documentElement.setAttribute('data-dinv-json', "
        "'{\"__err\":\"' + __dEsc(e.message || String(e)) + '\"}');"
        "}"
        "})();"
    )
    doc.parentWindow.execScript(script, "JavaScript")
    raw = str(doc.documentElement.getAttribute("data-dinv-json") or "")
    if not raw:
        return None
    parsed = json.loads(raw)
    if isinstance(parsed, dict) and "__err" in parsed:
        raise RuntimeError(f"익스트림포스 JS 오류: {parsed['__err']}")
    return parsed
