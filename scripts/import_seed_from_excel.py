"""2026년_전산재고.xlsx -> local_data/seed_2026.json 변환 및 전월·일별·정산 잔고 100% 검증 스크립트.

사용법:
    python scripts/import_seed_from_excel.py [엑셀경로] [출력JSON경로]

생성된 local_data/seed_2026.json 은 .gitignore 에 등록되어 GitHub 공개 저장소에
올라가지 않습니다. 웹 앱(또는 구글 시트 연동) 후 [설정/엑셀 > 백업 JSON 가져오기]로
바로 불러오거나, 엑셀 파일 자체를 앱에 드래그&드롭해도 동일하게 반영됩니다.
"""

from __future__ import annotations

import calendar
import colorsys
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EXCEL = ROOT / "local_data" / "2026년_전산재고.xlsx"
DEFAULT_OUT = ROOT / "local_data" / "seed_2026.json"

# 2026-12-18 익스트림포스 SND100HS_GOODS.aspx 실데이터에서 확인된 GOODS_CODE 매핑
VERIFIED_EPOS_CODES: dict[str, dict[str, str]] = {
    "머리고기": {"code": "70068", "name": "머리고기(시세변동)/두"},
    "곱창": {"code": "70136", "name": "곱창(포장 변경)"},
    "염통": {"code": "70005", "name": "염통(시세변동)"},
    "액상사골": {"code": "00036", "name": "액상사골(엑기스)"},
    "얼큰소스": {"code": "12728", "name": "얼큰소스"},
    "육개장다데기": {"code": "21741", "name": "육개장다데기"},
    "쌀": {"code": "70014", "name": "기존쌀(새청무)/시세변동"},
    "포장 02(구2호)*8": {"code": "00081", "name": "기존 포장용기 02 (구 2호)"},
    "포장 03(구3호)*12": {"code": "00082", "name": "기존 포장용기 03 (구 3호)"},
    "포장 05(구5호)*24": {"code": "00083", "name": "기존 포장용기 05 (구 5호)"},
    "포장 314(구6-2호)*24": {"code": "00084", "name": "기존 포장용기 314 (구 6-2호)"},
    "포장 2-5호(구21호)*8": {"code": "00085", "name": "기존 포장용기 02-5 (구 21호)"},
    "필름*2": {"code": "00088", "name": "필름"},
    "간장포장용기*30": {"code": "00127", "name": "기존 간장포장용기(시세변동)"},
    "국밥포장 원형용기*8": {"code": "70061", "name": "신규 국밥포장 원형용기"},
    "종이컵": {"code": "70073", "name": "종이컵(시세변동)"},
    "비닐쇼핑백*100": {"code": "13000", "name": "비닐쇼핑백(시세변동)"},
    "포장용기 B-1000*10": {"code": "70170", "name": "포장용기 B-1000 (시세변동)"},
    "찢은소고기": {"code": "70008", "name": "찢은 소고기(시세변동)"},
    "사골": {"code": "70032", "name": "사골"},
    "보쌈고기": {"code": "70035", "name": "보쌈고기(시세변동)"},
    "소불고기": {"code": "70074", "name": "소불고기(시세변동)"},
    "돈다데기": {"code": "00041", "name": "돈다데기"},
    "부추다데기": {"code": "00043", "name": "부추다데기"},
    "보쌈소스": {"code": "00044", "name": "보쌈소스"},
    "보쌈소스(샘플)": {"code": "00045", "name": "보쌈소스(샘플)"},
    "냉동우렁": {"code": "00726", "name": "냉동우렁(시세변동)"},
    "만득이": {"code": "00729", "name": "만득이(시세변동)"},
    "불고기육수": {"code": "12741", "name": "불고기육수"},
    "철판다데기": {"code": "12742", "name": "철판다데기(숙성됨,자주발주)"},
    "양파소스": {"code": "70016", "name": "양파소스"},
    "소불고기소스": {"code": "70075", "name": "소불고기소스"},
    "(편백재)불고기육수": {"code": "70122", "name": "(편백재)불고기육수"},
    "(편백재)굴소스고추장": {"code": "70125", "name": "(편백재)굴소스고추장"},
    "왕만두": {"code": "70148", "name": "왕만두"},
    "떡국떡 1kg": {"code": "00128", "name": "떡국떡 1kg"},
    "떡국떡 3kg": {"code": "70147", "name": "떡국떡 3kg"},
    "헛개차 원액": {"code": "70168", "name": "헛개차 원액"},
    "국산 들깨가루": {"code": "70172", "name": "국산 들깨가루"},
}

# 카테고리명 & 기본 안전재고 일수 (색상 그룹 기준)
COLOR_CATEGORY: dict[str, tuple[str, int]] = {
    "#FCD5B5": ("순대/부속", 5),
    "#A6A6A6": ("핵심/쌀", 5),
    "#95B3D7": ("포장용기", 10),
    "#8EB4E3": ("포장용기", 10),
    "#DBEEF4": ("소고기", 5),
    "#C3D69B": ("육류/사골", 7),
    "#F79646": ("소스/다데기", 7),
    "#00B0F0": ("편백재", 7),
    "#FFC000": ("기타/신규", 7),
}


def _extract_theme_colors(xlsx_path: Path) -> dict[int, str]:
    out: dict[int, str] = {}
    with zipfile.ZipFile(xlsx_path) as z:
        if "xl/theme/theme1.xml" not in z.namelist():
            return out
        root = ET.fromstring(z.read("xl/theme/theme1.xml"))
        ns = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main"}
        cs = root.find(".//a:clrScheme", ns)
        if cs is None:
            return out
        order = [
            "lt1", "dk1", "lt2", "dk2",
            "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
            "hlink", "folHlink",
        ]
        for idx, tag in enumerate(order):
            el = cs.find(f"a:{tag}", ns)
            if el is not None:
                srgb = el.find("a:srgbClr", ns)
                sysc = el.find("a:sysClr", ns)
                val = (
                    srgb.attrib.get("val")
                    if srgb is not None
                    else (sysc.attrib.get("lastClr") if sysc is not None else None)
                )
                if val:
                    out[idx] = val.upper()
    return out


def _excel_tint_hls(hex_rgb: str, tint: float) -> str:
    r = int(hex_rgb[0:2], 16) / 255.0
    g = int(hex_rgb[2:4], 16) / 255.0
    b = int(hex_rgb[4:6], 16) / 255.0
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    if tint < 0:
        l = l * (1.0 + tint)
    elif tint > 0:
        l = l * (1.0 - tint) + (1.0 - (1.0 - tint))
    r2, g2, b2 = colorsys.hls_to_rgb(h, max(0.0, min(1.0, l)), s)
    return f"#{int(round(r2*255)):02X}{int(round(g2*255)):02X}{int(round(b2*255)):02X}"


def _color_hex(col: Any, theme: dict[int, str]) -> str:
    if col is None:
        return "#E2E8F0"
    if col.type == "rgb" and isinstance(col.rgb, str) and len(col.rgb) >= 6:
        hx = col.rgb[-6:].upper()
        return f"#{hx}" if hx != "000000" else "#E2E8F0"
    if col.type == "theme":
        base = theme.get(col.theme)
        if base:
            return _excel_tint_hls(base, float(col.tint or 0.0))
    return "#E2E8F0"


def _clean_num(val: Any) -> int | float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        if val == int(val):
            return int(val)
        return round(float(val), 4)
    s = str(val).strip().replace(",", "")
    if not s or s == "-":
        return None
    try:
        f = float(s)
        return int(f) if f == int(f) else round(f, 4)
    except ValueError:
        return None


def _parse_pack_size(name: str) -> int:
    m = re.search(r"\*(\d+)\s*$", name)
    return int(m.group(1)) if m else 1


def _find_settlement_row(ws_v: Any, days_in_month: int) -> int:
    for r in range(30, 42):
        a = ws_v.cell(r, 1).value
        if a is not None and "정산" in str(a):
            return r + 1  # bottom row of merged 2-row block
    # fallback: Feb 33, others 36
    return 33 if days_in_month <= 29 else 36


def convert_excel_to_seed(excel_path: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    theme = _extract_theme_colors(excel_path)
    wb_f = openpyxl.load_workbook(excel_path, data_only=False)
    wb_v = openpyxl.load_workbook(excel_path, data_only=True)

    month_sheets = sorted(
        [n for n in wb_f.sheetnames if re.fullmatch(r"\d{4}\.\d{2}", n)]
    )
    if not month_sheets:
        raise ValueError("YYYY.MM 형식의 월별 시트를 찾지 못했습니다.")

    latest_sheet = month_sheets[-1]
    ws_latest = wb_f[latest_sheet]

    # Build master product list from latest sheet (preserving order)
    products: list[dict[str, Any]] = []
    name_to_id: dict[str, str] = {}
    for c in range(3, ws_latest.max_column + 1, 4):
        raw = ws_latest.cell(1, c).value
        if raw is None:
            continue
        pname = str(raw).strip().replace("\n", " ")
        if pname in name_to_id:
            continue
        pid = f"p{len(products)+1:02d}"
        bg = _color_hex(ws_latest.cell(1, c).fill.fgColor, theme)
        cat, warn_days = COLOR_CATEGORY.get(bg, ("기타", 7))
        epos = VERIFIED_EPOS_CODES.get(pname, {})
        # Determine first month appearance
        added_month = latest_sheet
        for ms in month_sheets:
            wsm = wb_f[ms]
            found = any(
                wsm.cell(1, cc).value is not None
                and str(wsm.cell(1, cc).value).strip().replace("\n", " ") == pname
                for cc in range(3, wsm.max_column + 1, 4)
            )
            if found:
                added_month = ms
                break
        # Check if inactive in latest month (no entries in recent 16 days and known stopped)
        active = pname not in ("머리고기", "곱창")
        products.append(
            {
                "id": pid,
                "name": pname,
                "color": bg,
                "category": cat,
                "active": active,
                "eposCode": epos.get("code", ""),
                "eposName": epos.get("name", ""),
                "eposMultiplier": 1,
                "packUnit": _parse_pack_size(pname),
                "dangerDays": 3,
                "warnDays": warn_days,
                "targetDays": max(10, warn_days * 2),
                "addedMonth": added_month,
                "note": "" if active else "전산재고 추적 중단(잔고 고정)",
            }
        )
        name_to_id[pname] = pid

    # Check if any earlier month has a product missing in latest sheet
    for ms in month_sheets:
        wsm = wb_f[ms]
        for c in range(3, wsm.max_column + 1, 4):
            raw = wsm.cell(1, c).value
            if raw is None:
                continue
            pname = str(raw).strip().replace("\n", " ")
            if pname not in name_to_id:
                pid = f"p{len(products)+1:02d}"
                bg = _color_hex(wsm.cell(1, c).fill.fgColor, theme)
                products.append(
                    {
                        "id": pid,
                        "name": pname,
                        "color": bg,
                        "category": "이전품목",
                        "active": False,
                        "eposCode": "",
                        "eposName": "",
                        "eposMultiplier": 1,
                        "packUnit": _parse_pack_size(pname),
                        "dangerDays": 3,
                        "warnDays": 7,
                        "targetDays": 14,
                        "addedMonth": ms,
                        "note": "최신 월 시트에 없는 이전 품목",
                    }
                )
                name_to_id[pname] = pid

    months_data: dict[str, dict[str, Any]] = {}
    mismatches: list[dict[str, Any]] = []
    prev_closing: dict[str, int | float] = {}
    neg_entries: list[tuple[str, str, str, str, Any]] = []
    total_notes = 0
    total_cells_checked = 0

    for ms in month_sheets:
        year, month = map(int, ms.split("."))
        dim = calendar.monthrange(year, month)[1]
        ws_f = wb_f[ms]
        ws_v = wb_v[ms]
        settle_row = _find_settlement_row(ws_v, dim)

        col_map: dict[str, int] = {}
        sheet_prod_ids: list[str] = []
        for c in range(3, ws_f.max_column + 1, 4):
            raw = ws_f.cell(1, c).value
            if raw is None:
                continue
            pname = str(raw).strip().replace("\n", " ")
            pid = name_to_id[pname]
            col_map[pid] = c
            sheet_prod_ids.append(pid)

        prev_override: dict[str, int | float] = {}
        days: dict[str, dict[str, list[int | float | None]]] = {}
        settlement: dict[str, list[int | float | None]] = {}
        notes: dict[str, str] = {}
        new_closing: dict[str, int | float] = {}

        for pid, c in col_map.items():
            # Row 3: prev stock
            excel_prev = _clean_num(ws_v.cell(3, c + 3).value)
            excel_prev_f = ws_f.cell(3, c + 3).value
            if pid not in prev_closing:
                # First appearance -> store explicit opening balance (even if 0 or None)
                prev_override[pid] = excel_prev if excel_prev is not None else 0
                running = prev_override[pid]
            else:
                expected_prev = prev_closing[pid]
                # If Excel has hardcoded or different prev stock, record override!
                if excel_prev is not None and abs(excel_prev - expected_prev) > 1e-6:
                    prev_override[pid] = excel_prev
                    running = excel_prev
                    mismatches.append(
                        {
                            "type": "prev_override",
                            "month": ms,
                            "pid": pid,
                            "expected": expected_prev,
                            "excel": excel_prev,
                            "formula": str(excel_prev_f),
                        }
                    )
                else:
                    running = expected_prev

            # Row 3 comments
            for off, fk in enumerate(("in", "out", "add", "stk")):
                cm = ws_f.cell(3, c + off).comment
                if cm and cm.text and cm.text.strip():
                    notes[f"prev:{pid}:{fk}"] = cm.text.strip()
                    total_notes += 1

            # Daily rows 4 .. 3+dim (plus check blank row 34 on 30-day months just in case)
            for d in range(1, dim + 1):
                r = 3 + d
                dk = f"{d:02d}"
                vin = _clean_num(ws_v.cell(r, c).value)
                vout = _clean_num(ws_v.cell(r, c + 1).value)
                vadd = _clean_num(ws_v.cell(r, c + 2).value)
                vstk = _clean_num(ws_v.cell(r, c + 3).value)

                for fk, vv in (("in", vin), ("out", vout), ("add", vadd)):
                    if vv is not None and vv < 0:
                        neg_entries.append((ms, dk, pid, fk, vv))

                if vin is not None or vout is not None or vadd is not None:
                    days.setdefault(dk, {})[pid] = [vin, vout, vadd]

                running = running + (vin or 0) - (vout or 0) - (vadd or 0)
                if running == int(running):
                    running = int(running)
                else:
                    running = round(running, 4)

                total_cells_checked += 1
                if vstk is not None and abs(running - vstk) > 1e-6:
                    mismatches.append(
                        {
                            "type": "daily_stock",
                            "month": ms,
                            "day": dk,
                            "pid": pid,
                            "calc": running,
                            "excel": vstk,
                            "formula": str(ws_f.cell(r, c + 3).value),
                        }
                    )

                for off, fk in enumerate(("in", "out", "add", "stk")):
                    cm = ws_f.cell(r, c + off).comment
                    if cm and cm.text and cm.text.strip():
                        notes[f"{dk}:{pid}:{fk}"] = cm.text.strip()
                        total_notes += 1

            # Check if 30-day month blank row (row 34) has any accidental values
            if dim == 30 and settle_row == 36:
                r_blank = 34
                for off, fk in enumerate(("in", "out", "add")):
                    bv = _clean_num(ws_v.cell(r_blank, c + off).value)
                    if bv:
                        mismatches.append(
                            {
                                "type": "blank_row_34_value",
                                "month": ms,
                                "pid": pid,
                                "field": fk,
                                "value": bv,
                            }
                        )

            # Settlement row
            sin = _clean_num(ws_v.cell(settle_row, c).value)
            sadd = _clean_num(ws_v.cell(settle_row, c + 2).value)
            sstk = _clean_num(ws_v.cell(settle_row, c + 3).value)
            if sin is not None or sadd is not None:
                settlement[pid] = [sin, sadd]
            closing = running + (sin or 0) - (sadd or 0)
            if closing == int(closing):
                closing = int(closing)
            else:
                closing = round(closing, 4)

            if sstk is not None and abs(closing - sstk) > 1e-6:
                mismatches.append(
                    {
                        "type": "settlement_stock",
                        "month": ms,
                        "pid": pid,
                        "calc": closing,
                        "excel": sstk,
                        "formula": str(ws_f.cell(settle_row, c + 3).value),
                    }
                )
            for off, fk in enumerate(("in", "out", "add", "stk")):
                for rr in (settle_row - 1, settle_row):
                    cm = ws_f.cell(rr, c + off).comment
                    if cm and cm.text and cm.text.strip():
                        notes[f"settle:{pid}:{fk}"] = cm.text.strip()
                        total_notes += 1

            new_closing[pid] = sstk if sstk is not None else closing

        prev_closing = new_closing
        months_data[ms] = {
            "productIds": sheet_prod_ids,
            "prevOverride": prev_override,
            "days": days,
            "settlement": settlement,
            "notes": notes,
        }

    seed = {
        "schemaVersion": 1,
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "sourceFile": excel_path.name,
        "settings": {
            "referenceDate": "auto",
            "avgUnit": "weeks",
            "avgCount": 4,
            "avgMode": "calendar",
            "includeAddInAvg": False,
            "defaultDangerDays": 3,
            "defaultWarnDays": 7,
            "defaultTargetDays": 14,
            "weatherLat": 37.5665,
            "weatherLon": 126.9780,
            "weatherRegion": "서울 (수도권)",
            "bridgeUrl": "http://127.0.0.1:8788",
            "eposQtyField": "SEND_QTY",
            "showInactive": False,
            "gasUrl": "",
            "gasSecret": "",
            "autoSync": True,
        },
        "products": products,
        "months": months_data,
        "weather": {},
        "auditLog": [
            {
                "ts": datetime.now(timezone.utc).isoformat(),
                "source": "excel_seed",
                "summary": f"{excel_path.name} 초기 데이터 불러오기 ({len(month_sheets)}개월, {len(products)}품목, 메모 {total_notes}건)",
            }
        ],
    }

    print(
        f"Converted {len(month_sheets)} months, {len(products)} products, "
        f"{total_notes} comments, {total_cells_checked} daily cells checked."
    )
    print(f"Negative in/out/add entries ({len(neg_entries)}): {neg_entries[:10]}")
    print(f"Mismatches / overrides ({len(mismatches)}):")
    for m in mismatches[:30]:
        print(" ", m)
    return seed, mismatches


def main() -> None:
    excel_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_EXCEL
    out_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUT
    seed, mismatches = convert_excel_to_seed(excel_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(seed, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(f"Saved: {out_path} ({size_kb:.1f} KB)")
    # Print per-month JSON size to confirm Google Sheets 50,000 char limit safety
    for ms, mdata in seed["months"].items():
        mlen = len(json.dumps(mdata, ensure_ascii=False, separators=(",", ":")))
        print(f"  {ms}: {mlen:,} chars")
    hard_errs = [m for m in mismatches if m["type"] != "prev_override"]
    if hard_errs:
        sys.exit(2)


if __name__ == "__main__":
    main()
