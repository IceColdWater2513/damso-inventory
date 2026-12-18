"""2023~2026년 4개년 전산재고 엑셀 통합 변환 + 잔고·메모·익스트림포스 매핑 검증 스크립트.

각 연도 파일에서 해당 연도 시트(YYYY.01~YYYY.12)만 읽어 병합합니다.
(예: 2023년 파일 안에 남아 있는 구버전 2024.01 초안 시트는 자동 제외)
중복 헤더('머리고기' C:F, G:J in 2026.02~12)는 두 번째 열을 '머리고기(2)'로 구분해
데이터 손실 없이 모두 보존합니다.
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
DEFAULT_FOLDER = ROOT / "local_data"
DEFAULT_OUT = ROOT / "local_data" / "seed_2026.json"

# 2023~2026 동일 품목의 표기 변경(공백/하이픈/접두사)만 통합
NAME_ALIASES: dict[str, str] = {
    "포장용기 B-1000*10": "포장용기 B1000*10",
    "헛개차 원액": "헛개차원액",
    "국산 들깨가루": "들깨가루",
    "얼큰 순대국 다데기": "얼큰순대국다데기",
    "간장소스": "(편백재)간장소스",
    "볶음용다대기": "(편백재)볶음용다대기",
    "칼국수다대기": "(편백재)칼국수다대기",
}

# 2026-12-18 익스트림포스 SND100HS_GOODS.aspx & ORD100HS_GOODS.aspx 실데이터 기준 GOODS_CODE 매핑
VERIFIED_EPOS_CODES: dict[str, dict[str, str]] = {
    "머리고기(발주량)": {"code": "70068", "name": "머리고기(시세변동)/두 [출고준비-총상품]", "source": "ord_prep"},
    "머리고기(출고량)": {"code": "70068", "name": "머리고기(시세변동)/두 [출고반품현황]", "source": "snd_goods"},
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
    "포장용기 B1000*10": {"code": "70170", "name": "포장용기 B-1000 (시세변동)"},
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
    "헛개차원액": {"code": "70168", "name": "헛개차 원액"},
    "들깨가루": {"code": "70172", "name": "국산 들깨가루"},
}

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
        l = l * (1.0 - tint) + tint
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
        if abs(val - round(val)) < 1e-9:
            return int(round(val))
        return round(float(val), 4)
    s = str(val).strip().replace(",", "")
    if not s or s == "-":
        return None
    try:
        f = float(s)
        return int(round(f)) if abs(f - round(f)) < 1e-9 else round(f, 4)
    except ValueError:
        return None


def _parse_pack_size(name: str) -> int:
    m = re.search(r"\*(\d+)\s*$", name)
    return int(m.group(1)) if m else 1


def _find_settlement_row(ws_v: Any, days_in_month: int) -> int:
    for r in range(30, 42):
        a = ws_v.cell(r, 1).value
        if a is not None and "정산" in str(a):
            return r + 1
    return 33 if days_in_month <= 28 else (34 if days_in_month == 29 else 36)


def _iter_sheet_products(ws: Any, theme: dict[int, str] | None = None) -> list[tuple[int, str, str]]:
    """시트의 1행에서 4열 간격으로 품목 추출. 같은 시트 내 중복 이름은 '(2)', '(3)' 접미사 부여."""
    out: list[tuple[int, str, str]] = []
    counts: dict[str, int] = {}
    max_c = min(ws.max_column, 260)
    for c in range(3, max_c + 1, 4):
        raw = ws.cell(1, c).value
        if raw is None:
            continue
        base = str(raw).strip().replace("\n", " ")
        if not base:
            continue
        base = NAME_ALIASES.get(base, base)
        cnt = counts.get(base, 0) + 1
        counts[base] = cnt
        if base == "머리고기":
            cname = "머리고기(발주량)" if cnt == 1 else ("머리고기(출고량)" if cnt == 2 else f"{base}({cnt})")
        else:
            cname = base if cnt == 1 else f"{base}({cnt})"
        bg = _color_hex(ws.cell(1, c).fill.fgColor, theme) if theme is not None else "#E2E8F0"
        out.append((c, cname, bg))
    return out


def convert_folder(folder: Path) -> dict[str, Any]:
    year_files = [
        ("2023", folder / "2023년 전산재고.xlsx"),
        ("2024", folder / "2024년 전산재고.xlsx"),
        ("2025", folder / "2025년 전산재고.xlsx"),
        ("2026", folder / "2026년 전산재고.xlsx"),
    ]
    for _yr, f in year_files:
        if not f.exists():
            raise FileNotFoundError(f"파일 없음: {f}")

    # Load 2026 first to establish canonical latest product list & colors
    print("Loading 2026 workbook for master product list...", flush=True)
    theme_26 = _extract_theme_colors(year_files[-1][1])
    wb26_f = openpyxl.load_workbook(year_files[-1][1], data_only=False)
    ws26_12 = wb26_f["2026.12"]

    products: list[dict[str, Any]] = []
    name_to_id: dict[str, str] = {}

    for _c, cname, bg in _iter_sheet_products(ws26_12, theme_26):
        pid = f"p{len(products)+1:02d}"
        cat, warn_days = COLOR_CATEGORY.get(bg, ("기타", 7))
        epos = VERIFIED_EPOS_CODES.get(cname, {})
        note = ""
        if cname == "머리고기(발주량)":
            note = "익스트림포스 발주관리>출고준비-총상품(D+0 발주량) 투트랙"
        elif cname == "머리고기(출고량)":
            note = "익스트림포스 출고관리>상품별 출고반품현황(D+1 출고량) 투트랙"
        products.append(
            {
                "id": pid,
                "name": cname,
                "color": bg,
                "category": cat,
                "supplier": "",
                "active": True,
                "eposCode": epos.get("code", ""),
                "eposName": epos.get("name", ""),
                "eposSource": epos.get("source", "snd_goods"),
                "eposMultiplier": 1,
                "packUnit": _parse_pack_size(cname),
                "orderRoundMode": "round",
                "orderAvgDays": 0,
                "arrivalMode": "lead",
                "leadDays": 1,
                "dangerDays": 3,
                "warnDays": warn_days,
                "targetDays": max(10, warn_days * 2),
                "addedMonth": "2026.12",
                "note": note,
            }
        )
        name_to_id[cname] = pid
    wb26_f.close()

    def ensure_product(cname: str, bg: str, mk: str) -> str:
        if cname in name_to_id:
            p = products[int(name_to_id[cname][1:]) - 1]
            if mk < p["addedMonth"]:
                p["addedMonth"] = mk
            return p["id"]
        pid = f"p{len(products)+1:02d}"
        products.append(
            {
                "id": pid,
                "name": cname,
                "color": bg,
                "category": "과거/단종",
                "active": False,
                "eposCode": "",
                "eposName": "",
                "eposMultiplier": 1,
                "packUnit": _parse_pack_size(cname),
                "dangerDays": 3,
                "warnDays": 7,
                "targetDays": 14,
                "addedMonth": mk,
                "note": "2026.12 시트에 없는 과거/단종 품목",
            }
        )
        name_to_id[cname] = pid
        return pid

    months_data: dict[str, dict[str, Any]] = {}
    prev_closing: dict[str, int | float] = {}
    prev_overrides: list[tuple[str, str, Any, Any]] = []
    daily_mismatches: list[tuple[str, str, str, Any, Any]] = []
    settle_mismatches: list[tuple[str, str, Any, Any]] = []
    blank_row_vals: list[tuple[str, int, str, str, Any]] = []
    neg_entries: list[tuple[str, str, str, str, Any]] = []
    total_notes = 0
    total_cells = 0

    for yr, fpath in year_files:
        print(f"Processing {fpath.name} ...", flush=True)
        theme = _extract_theme_colors(fpath)
        wb_f = openpyxl.load_workbook(fpath, data_only=False)
        wb_v = openpyxl.load_workbook(fpath, data_only=True)

        month_sheets = sorted([n for n in wb_f.sheetnames if re.fullmatch(rf"{yr}\.\d{{2}}", n)])
        for ms in month_sheets:
            year_i, month_i = map(int, ms.split("."))
            dim = calendar.monthrange(year_i, month_i)[1]
            ws_f = wb_f[ms]
            ws_v = wb_v[ms]
            settle_row = _find_settlement_row(ws_v, dim)

            col_map: list[tuple[str, int, str]] = []
            for c, cname, bg in _iter_sheet_products(ws_f, theme):
                pid = ensure_product(cname, bg, ms)
                col_map.append((pid, c, cname))

            prev_override: dict[str, int | float] = {}
            days: dict[str, dict[str, list[int | float | None]]] = {}
            settlement: dict[str, list[int | float | None]] = {}
            notes: dict[str, str] = {}
            new_closing: dict[str, int | float] = {}

            for pid, c, cname in col_map:
                excel_prev = _clean_num(ws_v.cell(3, c + 3).value)
                if pid not in prev_closing:
                    prev_override[pid] = excel_prev if excel_prev is not None else 0
                    running = prev_override[pid]
                else:
                    exp = prev_closing[pid]
                    if excel_prev is not None and abs(excel_prev - exp) > 1e-6:
                        prev_override[pid] = excel_prev
                        running = excel_prev
                        prev_overrides.append((ms, cname, exp, excel_prev))
                    else:
                        running = exp

                for off, fk in enumerate(("in", "out", "add", "stk")):
                    cm = ws_f.cell(3, c + off).comment
                    if cm and cm.text and cm.text.strip():
                        notes[f"prev:{pid}:{fk}"] = cm.text.strip()
                        total_notes += 1

                for d in range(1, dim + 1):
                    r = 3 + d
                    dk = f"{d:02d}"
                    vin = _clean_num(ws_v.cell(r, c).value)
                    vout = _clean_num(ws_v.cell(r, c + 1).value)
                    vadd = _clean_num(ws_v.cell(r, c + 2).value)
                    vstk = _clean_num(ws_v.cell(r, c + 3).value)

                    for fk, vv in (("in", vin), ("out", vout), ("add", vadd)):
                        if vv is not None and vv < 0:
                            neg_entries.append((ms, dk, cname, fk, vv))

                    if vin is not None or vout is not None or vadd is not None:
                        days.setdefault(dk, {})[pid] = [vin, vout, vadd]

                    running = running + (vin or 0) - (vout or 0) - (vadd or 0)
                    running = int(round(running)) if abs(running - round(running)) < 1e-9 else round(running, 4)

                    total_cells += 1
                    if vstk is not None and abs(running - vstk) > 1e-6:
                        daily_mismatches.append((ms, dk, cname, running, vstk))

                    for off, fk in enumerate(("in", "out", "add", "stk")):
                        cm = ws_f.cell(r, c + off).comment
                        if cm and cm.text and cm.text.strip():
                            notes[f"{dk}:{pid}:{fk}"] = cm.text.strip()
                            total_notes += 1

                # Check any stray blank rows between last day and settlement row
                for rb in range(4 + dim, settle_row - 1):
                    for off, fk in enumerate(("in", "out", "add")):
                        bv = _clean_num(ws_v.cell(rb, c + off).value)
                        if bv:
                            blank_row_vals.append((ms, rb, cname, fk, bv))

                sin = _clean_num(ws_v.cell(settle_row, c).value)
                sadd = _clean_num(ws_v.cell(settle_row, c + 2).value)
                sstk = _clean_num(ws_v.cell(settle_row, c + 3).value)
                if sin is not None or sadd is not None:
                    settlement[pid] = [sin, sadd]
                closing = running + (sin or 0) - (sadd or 0)
                closing = int(round(closing)) if abs(closing - round(closing)) < 1e-9 else round(closing, 4)
                if sstk is not None and abs(closing - sstk) > 1e-6:
                    settle_mismatches.append((ms, cname, closing, sstk))

                for off, fk in enumerate(("in", "out", "add", "stk")):
                    for rr in (settle_row - 1, settle_row):
                        cm = ws_f.cell(rr, c + off).comment
                        if cm and cm.text and cm.text.strip():
                            notes[f"settle:{pid}:{fk}"] = cm.text.strip()
                            total_notes += 1

                new_closing[pid] = sstk if sstk is not None else closing

            prev_closing.update(new_closing)
            months_data[ms] = {
                "productIds": [pid for pid, _c, _n in col_map],
                "prevOverride": prev_override,
                "days": days,
                "settlement": settlement,
                "notes": notes,
            }
            print(f"  {ms}: dim={dim} settle_r={settle_row} prods={len(col_map)} notes={len(notes)}", flush=True)

        wb_f.close()
        wb_v.close()

    seed = {
        "schemaVersion": 2,
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "sourceFile": "2023~2026년 전산재고.xlsx (4개년 통합)",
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
            "weatherLon": 126.978,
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
                "summary": f"2023~2026년 4개년 통합 교체 ({len(months_data)}개월, {len(products)}품목, 메모 {total_notes}건)",
            }
        ],
    }

    print("\n==================== SUMMARY ====================")
    print(f"Total months: {len(months_data)} | products: {len(products)} (active={sum(1 for p in products if p['active'])}, archived={sum(1 for p in products if not p['active'])})")
    print(f"Total daily cells checked: {total_cells:,} | comments: {total_notes}")
    print(f"Negative in/out/add: {len(neg_entries)} -> {neg_entries[:10]}")
    print(f"Prev-stock overrides (year/manual diffs): {len(prev_overrides)} -> {prev_overrides[:15]}")
    print(f"Daily stock mismatches: {len(daily_mismatches)} -> {daily_mismatches[:20]}")
    print(f"Settlement stock mismatches: {len(settle_mismatches)} -> {settle_mismatches[:20]}")
    print(f"Blank-row stray values: {len(blank_row_vals)} -> {blank_row_vals[:10]}")

    # Check 2026.12.17 들깨가루 & 머리고기 & 머리고기(2)
    m12 = months_data["2026.12"]
    d17 = m12["days"].get("17", {})
    for target_name in ("머리고기", "머리고기(2)", "곱창", "염통", "들깨가루", "얼큰순대국다데기"):
        pid = name_to_id.get(target_name)
        if pid:
            print(f"  2026.12.17 {target_name}: {d17.get(pid)}")
    return seed


def main() -> None:
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_FOLDER
    out_path = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUT
    seed = convert_folder(folder)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(seed, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"\nSaved: {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")
    max_m = max((len(json.dumps(v, ensure_ascii=False, separators=(",", ":"))) for v in seed["months"].values()))
    print(f"Max single month JSON size: {max_m:,} chars (chunk size 44,000)")


if __name__ == "__main__":
    main()
