/**
 * ExcelJS 기반 엑셀 양식 100% 호환 내보내기 / 안전 가져오기 / 차이 비교(Diff)
 *
 * 원본 2026년_전산재고.xlsx 규격:
 *  - 시트명: YYYY.MM (예: 2026.01 ~ 2026.12), 하단 일평균/주평균 행은 제거!
 *  - A1:B2 병합 "날 짜"
 *  - 품목당 4열(C:F, G:J, ...): Row1 품목명+배경색, Row2 입고(#FF0000 굵게)/출고/추가(#0070C0 굵게)/재고(우측 double)
 *  - Row3: A3:B3 "전월재고", 재고셀 #FFFF00 + 전월 시트 정산행 참조 수식
 *  - Row4..: "M월 DD일", 요일(토/일 #FF0000), 재고 = 전일재고 + 입고 - 출고 - 추가
 *  - 30일 달은 Row34 빈 날짜행(전일재고 유지), 정산행 A35:B36; 2월(28일)은 A32:B33, 윤년(29일) A33:B34
 *  - 월 재고 정산 하단행 #DBEEF4, 재고 = 말일재고 + 입고(정산+) - 추가(정산-)
 *  - 셀 메모(comment) 보존!
 *  - 파싱 시 Row2 서브헤더 텍스트(2026.09/10 얼큰소스 빈칸 등)를 무시하고 열 오프셋(0,1,2,3)으로 파싱!
 */

import { daysInMonth, normName, pad2, weekdayKo, isoFromMonthDay } from "./config.js";
import { computeAllLedgers } from "./calc.js";

const NUM_FMT = '_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-';
const FONT_NAME = "맑은 고딕";

function colLetter(n) {
  let s = "";
  let x = n;
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function settleStartRow(dim) {
  if (dim <= 28) return 32;
  if (dim === 29) return 33;
  return 35; // 30일·31일 모두 35:36
}

function hexToArgb(hex) {
  const h = String(hex || "#E2E8F0").replace("#", "").toUpperCase();
  return "FF" + (h.length === 6 ? h : "E2E8F0");
}

function makeThinBorder(rightDouble = false) {
  return {
    top: { style: "thin", color: { argb: "FF808080" } },
    bottom: { style: "thin", color: { argb: "FF808080" } },
    left: { style: "thin", color: { argb: "FF808080" } },
    right: { style: rightDouble ? "double" : "thin", color: { argb: rightDouble ? "FF000000" : "FF808080" } },
  };
}

function cleanNum(val) {
  if (val === null || val === undefined || typeof val === "boolean") return null;
  if (typeof val === "object") {
    if ("result" in val) return cleanNum(val.result);
    if ("richText" in val) return cleanNum(val.richText.map((t) => t.text).join(""));
    return null;
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return null;
    return Math.abs(val - Math.round(val)) < 1e-9 ? Math.round(val) : Math.round(val * 10000) / 10000;
  }
  const s = String(val).trim().replace(/,/g, "");
  if (!s || s === "-") return null;
  const f = Number(s);
  if (!Number.isFinite(f)) return null;
  return Math.abs(f - Math.round(f)) < 1e-9 ? Math.round(f) : Math.round(f * 10000) / 10000;
}

function cellText(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    if ("richText" in val) return val.richText.map((t) => t.text).join("");
    if ("result" in val) return cellText(val.result);
    return "";
  }
  return String(val);
}

function readNote(cell) {
  const n = cell.note;
  if (!n) return "";
  if (typeof n === "string") return n.trim();
  if (typeof n === "object" && Array.isArray(n.texts)) {
    return n.texts.map((t) => t.text || "").join("").trim();
  }
  return "";
}

// Office default palette fallback when theme1.xml isn't parsed
const OFFICE_THEME_FALLBACK = [
  "FFFFFF", "000000", "EEECE1", "1F497D", "4F81BD", "C0504D",
  "9BBB59", "8064A2", "4BACC6", "F79646", "0000FF", "800080",
];

function applyHlsTint(hex, tint) {
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  if (tint < 0) l = l * (1 + tint);
  else if (tint > 0) l = l * (1 - tint) + tint;
  l = Math.max(0, Math.min(1, l));
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r2, g2, b2;
  if (s === 0) {
    r2 = g2 = b2 = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r2 = hue2rgb(p, q, h + 1 / 3);
    g2 = hue2rgb(p, q, h);
    b2 = hue2rgb(p, q, h - 1 / 3);
  }
  const toH = (x) => Math.round(x * 255).toString(16).padStart(2, "0").toUpperCase();
  return `#${toH(r2)}${toH(g2)}${toH(b2)}`;
}

function readFillHex(cell) {
  const fg = cell.fill?.fgColor;
  if (!fg) return "#E2E8F0";
  if (fg.argb && fg.argb.length >= 6) {
    const h = fg.argb.slice(-6).toUpperCase();
    return h === "000000" ? "#E2E8F0" : "#" + h;
  }
  if (fg.theme !== undefined && OFFICE_THEME_FALLBACK[fg.theme]) {
    return applyHlsTint(OFFICE_THEME_FALLBACK[fg.theme], Number(fg.tint || 0));
  }
  return "#E2E8F0";
}

/** 현재 웹 상태를 기존 엑셀 양식 그대로 .xlsx Buffer/Blob으로 내보내기 */
export async function exportWorkbookToXlsx(state, { monthKeys = null, includeCopySheet = false, allProductsPerSheet = false } = {}) {
  const ExcelJS = window.ExcelJS;
  if (!ExcelJS) throw new Error("ExcelJS 라이브러리가 로드되지 않았습니다.");

  const ledgers = computeAllLedgers(state);
  const targetMonths = (monthKeys && monthKeys.length ? monthKeys : ledgers.monthKeys).slice().sort();
  if (!targetMonths.length) throw new Error("내보낼 월 데이터가 없습니다.");

  const wb = new ExcelJS.Workbook();
  wb.creator = "담소 전산재고";
  wb.created = new Date();
  wb.modified = new Date();

  const prodMap = new Map(state.products.map((p) => [p.id, p]));
  const prevSheetColMap = {}; // mk -> { settleRow, stkColByPid }

  if (includeCopySheet) {
    const wsCopy = wb.addWorksheet("복사용", { views: [{ state: "frozen", xSplit: 2, ySplit: 3 }] });
    buildMonthSheet(wsCopy, "복사용", 31, state.products, null, null, null, true);
  }

  for (let i = 0; i < targetMonths.length; i++) {
    const mk = targetMonths[i];
    const md = state.months[mk];
    const calc = ledgers.byMonth[mk];
    if (!md || !calc) continue;

    let sheetProds;
    if (allProductsPerSheet) {
      sheetProds = state.products;
    } else if (Array.isArray(md.productIds) && md.productIds.length) {
      sheetProds = md.productIds.map((id) => prodMap.get(id)).filter(Boolean);
      // Include any product that has edits in this month even if missing from productIds
      const inSet = new Set(sheetProds.map((p) => p.id));
      for (const p of state.products) {
        if (!inSet.has(p.id) && monthHasProductData(md, p.id)) sheetProds.push(p);
      }
    } else {
      sheetProds = state.products;
    }

    const prevMk = i > 0 ? targetMonths[i - 1] : null;
    const prevRef = prevMk ? prevSheetColMap[prevMk] : null;
    const ws = wb.addWorksheet(mk, { views: [{ state: "frozen", xSplit: 2, ySplit: 3 }] });
    const info = buildMonthSheet(ws, mk, calc.dim, sheetProds, md, calc, prevRef, false);
    prevSheetColMap[mk] = info;
  }

  const buffer = await wb.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

function monthHasProductData(md, pid) {
  if (md.prevOverride && md.prevOverride[pid] !== undefined) return true;
  if (md.settlement && md.settlement[pid]) return true;
  for (const dm of Object.values(md.days || {})) {
    if (dm[pid]) return true;
  }
  return false;
}

function buildMonthSheet(ws, mk, dim, products, md, calc, prevRef, isTemplate) {
  const sStart = settleStartRow(dim);
  const sBottom = sStart + 1;
  const lastDayRow = sStart - 1; // 34 for 30/31-day months, 31 for Feb 28
  const monthNum = isTemplate ? 0 : Number(mk.split(".")[1]);

  ws.getColumn(1).width = 11.2;
  ws.getColumn(2).width = 4.2;
  ws.getRow(1).height = 27;
  ws.getRow(2).height = 22.5;
  ws.getRow(3).height = 19;

  // A1:B2 날짜
  ws.mergeCells("A1:B2");
  const a1 = ws.getCell("A1");
  a1.value = "날 짜";
  a1.font = { name: FONT_NAME, size: 12, bold: true };
  a1.alignment = { horizontal: "center", vertical: "middle" };
  a1.border = makeThinBorder(false);
  ws.getCell("B1").border = makeThinBorder(false);
  ws.getCell("A2").border = makeThinBorder(false);
  ws.getCell("B2").border = makeThinBorder(false);

  // A3:B3 전월재고
  ws.mergeCells("A3:B3");
  const a3 = ws.getCell("A3");
  a3.value = "전월재고";
  a3.font = { name: FONT_NAME, size: 11 };
  a3.alignment = { horizontal: "center", vertical: "middle" };
  a3.border = makeThinBorder(false);
  ws.getCell("B3").border = makeThinBorder(false);

  // Date rows 4 .. lastDayRow
  for (let r = 4; r <= lastDayRow; r++) {
    const d = r - 3;
    const ca = ws.getCell(r, 1);
    const cb = ws.getCell(r, 2);
    ca.alignment = { horizontal: "center", vertical: "middle" };
    cb.alignment = { horizontal: "center", vertical: "middle" };
    ca.border = makeThinBorder(false);
    cb.border = makeThinBorder(false);
    if (!isTemplate && d <= dim) {
      const iso = isoFromMonthDay(mk, d);
      const wd = weekdayKo(iso);
      const isWknd = wd === "토" || wd === "일";
      ca.value = `${monthNum}월 ${pad2(d)}일`;
      cb.value = wd;
      ca.font = { name: FONT_NAME, size: 11, color: isWknd ? { argb: "FFFF0000" } : undefined };
      cb.font = { name: FONT_NAME, size: 11, color: isWknd ? { argb: "FFFF0000" } : undefined };
    } else if (isTemplate) {
      ca.value = `${d}일`;
      ca.font = { name: FONT_NAME, size: 11 };
      cb.font = { name: FONT_NAME, size: 11 };
    }
  }

  // Settlement merged label A{sStart}:B{sBottom}
  ws.mergeCells(sStart, 1, sBottom, 2);
  const aSettle = ws.getCell(sStart, 1);
  aSettle.value = "월 재고 정산";
  aSettle.font = { name: FONT_NAME, size: 11, bold: true };
  aSettle.alignment = { horizontal: "center", vertical: "middle" };
  for (const rr of [sStart, sBottom]) {
    for (const cc of [1, 2]) {
      const c = ws.getCell(rr, cc);
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEEF4" } };
      c.border = makeThinBorder(false);
    }
  }

  const stkColByPid = {};

  products.forEach((p, idx) => {
    const c0 = 3 + idx * 4;
    const inL = colLetter(c0);
    const outL = colLetter(c0 + 1);
    const addL = colLetter(c0 + 2);
    const stkL = colLetter(c0 + 3);
    stkColByPid[p.id] = stkL;

    for (let off = 0; off < 4; off++) {
      ws.getColumn(c0 + off).width = 6.2;
    }

    // Row 1 product header
    ws.mergeCells(1, c0, 1, c0 + 3);
    const hCell = ws.getCell(1, c0);
    hCell.value = p.name;
    hCell.font = { name: FONT_NAME, size: 11, bold: true, color: { argb: "FF000000" } };
    hCell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    const hdrFill = { type: "pattern", pattern: "solid", fgColor: { argb: hexToArgb(p.color) } };
    for (let off = 0; off < 4; off++) {
      const cc = ws.getCell(1, c0 + off);
      cc.fill = hdrFill;
      cc.border = makeThinBorder(off === 3);
    }

    // Row 2 subheaders
    const subs = [
      { t: "입고", color: "FFFF0000" },
      { t: "출고", color: "FF000000" },
      { t: "추가", color: "FF0070C0" },
      { t: "재고", color: "FF000000" },
    ];
    subs.forEach((sb, off) => {
      const cc = ws.getCell(2, c0 + off);
      cc.value = sb.t;
      cc.font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: sb.color } };
      cc.alignment = { horizontal: "center", vertical: "middle" };
      cc.border = makeThinBorder(off === 3);
    });

    // Row 3 prev stock
    for (let off = 0; off < 3; off++) {
      const cc = ws.getCell(3, c0 + off);
      cc.border = makeThinBorder(false);
    }
    const pCell = ws.getCell(3, c0 + 3);
    pCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
    pCell.font = { name: FONT_NAME, size: 11 };
    pCell.numFmt = NUM_FMT;
    pCell.border = makeThinBorder(true);
    if (!isTemplate) {
      const prevVal = calc.prev[p.id] ?? 0;
      const hasOv = md.prevOverride && md.prevOverride[p.id] !== undefined;
      if (!hasOv && prevRef && prevRef.stkColByPid[p.id]) {
        pCell.value = {
          formula: `'${prevRef.mk}'!${prevRef.stkColByPid[p.id]}${prevRef.settleRow}`,
          result: prevVal,
        };
      } else {
        pCell.value = prevVal;
      }
      applyNotes(ws, 3, c0, md.notes, `prev:${p.id}`);
    }

    // Daily rows 4 .. lastDayRow
    for (let r = 4; r <= lastDayRow; r++) {
      const d = r - 3;
      const dk = pad2(d);
      const rec = !isTemplate && d <= dim ? md.days?.[dk]?.[p.id] : null;
      const cIn = ws.getCell(r, c0);
      const cOut = ws.getCell(r, c0 + 1);
      const cAdd = ws.getCell(r, c0 + 2);
      const cStk = ws.getCell(r, c0 + 3);

      cIn.font = { name: FONT_NAME, size: 11, bold: true, color: { argb: "FFFF0000" } };
      cOut.font = { name: FONT_NAME, size: 11, color: { argb: "FF000000" } };
      cAdd.font = { name: FONT_NAME, size: 11, bold: true, color: { argb: "FF0070C0" } };
      cStk.font = { name: FONT_NAME, size: 11, color: { argb: "FF000000" } };

      cIn.numFmt = NUM_FMT;
      cOut.numFmt = NUM_FMT;
      cAdd.numFmt = NUM_FMT;
      cStk.numFmt = NUM_FMT;

      cIn.border = makeThinBorder(false);
      cOut.border = makeThinBorder(false);
      cAdd.border = makeThinBorder(false);
      cStk.border = makeThinBorder(true);

      if (rec) {
        if (rec[0] !== null && rec[0] !== undefined) cIn.value = rec[0];
        if (rec[1] !== null && rec[1] !== undefined) cOut.value = rec[1];
        if (rec[2] !== null && rec[2] !== undefined) cAdd.value = rec[2];
      }

      const resStk = isTemplate
        ? 0
        : d <= dim
          ? (calc.daily[dk]?.[p.id] ?? 0)
          : (calc.endOfMonth[p.id] ?? 0);
      cStk.value = {
        formula: `${stkL}${r - 1}+${inL}${r}-${outL}${r}-${addL}${r}`,
        result: resStk,
      };

      if (!isTemplate && d <= dim) {
        applyNotes(ws, r, c0, md.notes, `${dk}:${p.id}`);
      }
    }

    // Settlement top row (empty)
    for (let off = 0; off < 4; off++) {
      ws.getCell(sStart, c0 + off).border = makeThinBorder(off === 3);
    }

    // Settlement bottom row (#DBEEF4)
    const sr = !isTemplate ? md.settlement?.[p.id] : null;
    const sFill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEEF4" } };
    const sIn = ws.getCell(sBottom, c0);
    const sOut = ws.getCell(sBottom, c0 + 1);
    const sAdd = ws.getCell(sBottom, c0 + 2);
    const sStk = ws.getCell(sBottom, c0 + 3);
    [sIn, sOut, sAdd, sStk].forEach((cc, off) => {
      cc.fill = sFill;
      cc.numFmt = NUM_FMT;
      cc.border = makeThinBorder(off === 3);
    });
    sIn.font = { name: FONT_NAME, size: 11, bold: true, color: { argb: "FFFF0000" } };
    sOut.font = { name: FONT_NAME, size: 11 };
    sAdd.font = { name: FONT_NAME, size: 11, bold: true, color: { argb: "FF0070C0" } };
    sStk.font = { name: FONT_NAME, size: 11, bold: true };
    if (sr) {
      if (sr[0] !== null && sr[0] !== undefined) sIn.value = sr[0];
      if (sr[1] !== null && sr[1] !== undefined) sAdd.value = sr[1];
    }
    sStk.value = {
      formula: `${stkL}${lastDayRow}+${inL}${sBottom}-${addL}${sBottom}`,
      result: isTemplate ? 0 : (calc.closing[p.id] ?? 0),
    };
    if (!isTemplate) {
      applyNotes(ws, sBottom, c0, md.notes, `settle:${p.id}`);
    }
  });

  return { mk, settleRow: sBottom, stkColByPid };
}

function applyNotes(ws, row, c0, notesMap, prefix) {
  if (!notesMap) return;
  const fields = ["in", "out", "add", "stk"];
  fields.forEach((f, off) => {
    const txt = notesMap[`${prefix}:${f}`];
    if (txt) ws.getCell(row, c0 + off).note = txt;
  });
}

/** 업로드된 .xlsx ArrayBuffer를 안전하게 파싱 (열 오프셋 기반, 메모 포함, 하단 평균행 제외) */
export async function parseWorkbookFromBuffer(arrayBuffer, existingProducts = []) {
  const ExcelJS = window.ExcelJS;
  if (!ExcelJS) throw new Error("ExcelJS 라이브러리가 로드되지 않았습니다.");

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(arrayBuffer);

  const monthSheets = wb.worksheets
    .filter((ws) => /^\d{4}\.\d{2}$/.test(ws.name.trim()))
    .sort((a, b) => a.name.trim().localeCompare(b.name.trim()));

  if (!monthSheets.length) {
    throw new Error("YYYY.MM 형식의 월별 시트를 찾지 못했습니다. (예: 2026.01, 2026.12)");
  }

  const existingByNorm = new Map(existingProducts.map((p) => [normName(p.name), p]));
  const usedIds = new Set(existingProducts.map((p) => p.id));
  const parsedProducts = [];
  const nameNormToPid = new Map();

  let nextPidNum = existingProducts.length + 1;
  const allocPid = () => {
    let cand = `p${String(nextPidNum++).padStart(2, "0")}`;
    while (usedIds.has(cand)) cand = `p${String(nextPidNum++).padStart(2, "0")}`;
    usedIds.add(cand);
    return cand;
  };
  const registerProduct = (rawName, color, monthKey) => {
    const clean = String(rawName).trim().replace(/\s*\n\s*/g, " ");
    const nk = normName(clean);
    if (nameNormToPid.has(nk)) return nameNormToPid.get(nk);
    const ex = existingByNorm.get(nk);
    let pid;
    if (ex) {
      pid = ex.id;
      parsedProducts.push(structuredClone(ex));
    } else {
      pid = allocPid();
      const packMatch = clean.match(/\*(\d+)\s*$/);
      parsedProducts.push({
        id: pid,
        name: clean,
        color,
        category: "기타",
        active: clean !== "머리고기" && clean !== "곱창",
        eposCode: "",
        eposName: "",
        eposMultiplier: 1,
        packUnit: packMatch ? Number(packMatch[1]) : 1,
        dangerDays: 3,
        warnDays: 7,
        targetDays: 14,
        addedMonth: monthKey,
        note: "",
      });
    }
    nameNormToPid.set(nk, pid);
    return pid;
  };

  // Register products from latest sheet first to preserve canonical column order
  const latest = monthSheets[monthSheets.length - 1];
  for (let c = 3; c <= latest.columnCount; c += 4) {
    const txt = cellText(latest.getCell(1, c).value).trim();
    if (!txt) continue;
    registerProduct(txt, readFillHex(latest.getCell(1, c)), latest.name.trim());
  }
  // Then scan earlier sheets for any older product
  for (const ws of monthSheets) {
    const mk = ws.name.trim();
    for (let c = 3; c <= ws.columnCount; c += 4) {
      const txt = cellText(ws.getCell(1, c).value).trim();
      if (!txt) continue;
      registerProduct(txt, readFillHex(ws.getCell(1, c)), mk);
    }
  }

  // Compute earliest addedMonth
  const earliestMonth = {};
  for (const ws of monthSheets) {
    const mk = ws.name.trim();
    for (let c = 3; c <= ws.columnCount; c += 4) {
      const txt = cellText(ws.getCell(1, c).value).trim();
      if (!txt) continue;
      const pid = nameNormToPid.get(normName(txt.replace(/\s*\n\s*/g, " ")));
      if (pid && !earliestMonth[pid]) earliestMonth[pid] = mk;
    }
  }
  for (const p of parsedProducts) {
    if (earliestMonth[p.id] && (!p.addedMonth || earliestMonth[p.id] < p.addedMonth)) {
      p.addedMonth = earliestMonth[p.id];
    }
  }

  const months = {};
  const prevClosing = {};
  let totalNotes = 0;

  for (const ws of monthSheets) {
    const mk = ws.name.trim();
    const dim = daysInMonth(mk);
    // Find settlement row dynamically
    let sBottom = settleStartRow(dim) + 1;
    for (let r = 30; r <= 42; r++) {
      const a = cellText(ws.getCell(r, 1).value);
      if (a.includes("정산")) {
        sBottom = r + 1;
        break;
      }
    }

    const colMap = [];
    for (let c = 3; c <= ws.columnCount; c += 4) {
      const txt = cellText(ws.getCell(1, c).value).trim();
      if (!txt) continue;
      const pid = nameNormToPid.get(normName(txt.replace(/\s*\n\s*/g, " ")));
      if (pid) colMap.push([pid, c]);
    }

    const prevOverride = {};
    const days = {};
    const settlement = {};
    const notes = {};
    const newClosing = {};

    for (const [pid, c] of colMap) {
      const excelPrev = cleanNum(ws.getCell(3, c + 3).value);
      let running;
      if (!(pid in prevClosing)) {
        prevOverride[pid] = excelPrev ?? 0;
        running = prevOverride[pid];
      } else if (excelPrev !== null && Math.abs(excelPrev - prevClosing[pid]) > 1e-6) {
        prevOverride[pid] = excelPrev;
        running = excelPrev;
      } else {
        running = prevClosing[pid];
      }

      ["in", "out", "add", "stk"].forEach((f, off) => {
        const nt = readNote(ws.getCell(3, c + off));
        if (nt) {
          notes[`prev:${pid}:${f}`] = nt;
          totalNotes++;
        }
      });

      for (let d = 1; d <= dim; d++) {
        const r = 3 + d;
        const dk = pad2(d);
        const vin = cleanNum(ws.getCell(r, c).value);
        const vout = cleanNum(ws.getCell(r, c + 1).value);
        const vadd = cleanNum(ws.getCell(r, c + 2).value);
        if (vin !== null || vout !== null || vadd !== null) {
          if (!days[dk]) days[dk] = {};
          days[dk][pid] = [vin, vout, vadd];
        }
        running += (vin || 0) - (vout || 0) - (vadd || 0);
        ["in", "out", "add", "stk"].forEach((f, off) => {
          const nt = readNote(ws.getCell(r, c + off));
          if (nt) {
            notes[`${dk}:${pid}:${f}`] = nt;
            totalNotes++;
          }
        });
      }

      const sin = cleanNum(ws.getCell(sBottom, c).value);
      const sadd = cleanNum(ws.getCell(sBottom, c + 2).value);
      if (sin !== null || sadd !== null) {
        settlement[pid] = [sin, sadd];
      }
      running += (sin || 0) - (sadd || 0);
      newClosing[pid] = running;

      ["in", "out", "add", "stk"].forEach((f, off) => {
        const nt = readNote(ws.getCell(sBottom - 1, c + off)) || readNote(ws.getCell(sBottom, c + off));
        if (nt) {
          notes[`settle:${pid}:${f}`] = nt;
          totalNotes++;
        }
      });
    }

    Object.assign(prevClosing, newClosing);
    months[mk] = {
      productIds: colMap.map(([pid]) => pid),
      prevOverride,
      days,
      settlement,
      notes,
    };
  }

  return {
    products: parsedProducts,
    months,
    summary: {
      monthCount: Object.keys(months).length,
      monthKeys: Object.keys(months).sort(),
      productCount: parsedProducts.length,
      noteCount: totalNotes,
    },
  };
}

/**
 * 두 전산재고(장부 A vs 장부 B 또는 엑셀)를 지정 기간(startDate ~ endDate)으로 정밀 대조.
 * bookA / bookB 형태: { products: [...], months: {...} }
 */
export function compareBooksInRange(
  bookA,
  bookB,
  {
    startDate = "",
    endDate = "",
    ignoreBlankZero = true,
    includeNotes = true,
    includeSettle = true,
  } = {}
) {
  const diffs = [];
  const aByNorm = new Map((bookA.products || []).map((p) => [normName(p.name), p]));
  const bByNorm = new Map((bookB.products || []).map((p) => [normName(p.name), p]));
  const allNorms = [...new Set([...aByNorm.keys(), ...bByNorm.keys()])];

  const onlyInAProducts = allNorms.filter((k) => aByNorm.has(k) && !bByNorm.has(k)).map((k) => aByNorm.get(k));
  const onlyInBProducts = allNorms.filter((k) => !aByNorm.has(k) && bByNorm.has(k)).map((k) => bByNorm.get(k));

  const eq = (a, b) => {
    const na = a === undefined ? null : a;
    const nb = b === undefined ? null : b;
    if (na === nb) return true;
    if (ignoreBlankZero && ((na === null && nb === 0) || (na === 0 && nb === null))) return true;
    if (typeof na === "number" && typeof nb === "number") return Math.abs(na - nb) < 1e-6;
    return false;
  };

  const allMonths = [...new Set([...Object.keys(bookA.months || {}), ...Object.keys(bookB.months || {})])].sort();
  const startMk = startDate ? `${startDate.slice(0, 4)}.${startDate.slice(5, 7)}` : "";
  const endMk = endDate ? `${endDate.slice(0, 4)}.${endDate.slice(5, 7)}` : "";

  let checkedCells = 0;

  for (const mk of allMonths) {
    if (startMk && mk < startMk) continue;
    if (endMk && mk > endMk) continue;

    const ma = bookA.months?.[mk];
    const mb = bookB.months?.[mk];
    const dim = daysInMonth(mk);

    for (const nk of allNorms) {
      const pa = aByNorm.get(nk);
      const pb = bByNorm.get(nk);
      const pname = (pa || pb).name;
      const pidA = pa?.id || null;
      const pidB = pb?.id || null;

      // Daily rows within [startDate, endDate]
      for (let d = 1; d <= dim; d++) {
        const iso = isoFromMonthDay(mk, d);
        if (startDate && iso < startDate) continue;
        if (endDate && iso > endDate) continue;

        const dk = pad2(d);
        const ra = pidA && ma?.days?.[dk]?.[pidA] ? ma.days[dk][pidA] : [null, null, null];
        const rb = pidB && mb?.days?.[dk]?.[pidB] ? mb.days[dk][pidB] : [null, null, null];

        ["in", "out", "add"].forEach((f, idx) => {
          checkedCells++;
          if (!eq(ra[idx], rb[idx])) {
            diffs.push({
              id: `${mk}:${dk}:${nk}:${f}`,
              date: iso,
              month: mk,
              rowType: dk,
              rowLabel: `${Number(mk.slice(5))}/${d}`,
              pidA,
              pidB,
              productName: pname,
              field: f,
              fieldLabel: f === "in" ? "입고" : f === "out" ? "출고" : "추가",
              valA: ra[idx],
              valB: rb[idx],
              kind: "daily",
            });
          }
        });

        if (includeNotes) {
          ["in", "out", "add", "stk"].forEach((f) => {
            const na = (pidA && ma?.notes?.[`${dk}:${pidA}:${f}`]) || "";
            const nb = (pidB && mb?.notes?.[`${dk}:${pidB}:${f}`]) || "";
            if (na !== nb) {
              diffs.push({
                id: `${mk}:note:${dk}:${nk}:${f}`,
                date: iso,
                month: mk,
                rowType: dk,
                rowLabel: `${Number(mk.slice(5))}/${d}`,
                pidA,
                pidB,
                productName: pname,
                field: f,
                fieldLabel: "메모",
                valA: na || null,
                valB: nb || null,
                kind: "note",
              });
            }
          });
        }
      }

      // Settlement (include if month's last day is inside range or no endDate)
      const monthEndIso = isoFromMonthDay(mk, dim);
      const settleInRange = (!startDate || monthEndIso >= startDate) && (!endDate || monthEndIso <= endDate);
      if (includeSettle && settleInRange) {
        const sa = pidA && ma?.settlement?.[pidA] ? ma.settlement[pidA] : [null, null];
        const sb = pidB && mb?.settlement?.[pidB] ? mb.settlement[pidB] : [null, null];
        [
          ["in", 0, "정산+"],
          ["add", 1, "정산-"],
        ].forEach(([f, idx, lbl]) => {
          checkedCells++;
          if (!eq(sa[idx], sb[idx])) {
            diffs.push({
              id: `${mk}:settle:${nk}:${f}`,
              date: monthEndIso,
              month: mk,
              rowType: "settle",
              rowLabel: "월정산",
              pidA,
              pidB,
              productName: pname,
              field: f,
              fieldLabel: lbl,
              valA: sa[idx],
              valB: sb[idx],
              kind: "settle",
            });
          }
        });
      }
    }
  }

  return { diffs, checkedCells, onlyInAProducts, onlyInBProducts };
}

/** 업로드된 엑셀과 현재 웹 상태의 차이 비교 */
export function diffParsedAgainstState(parsed, state, { ignoreBlankZero = true } = {}) {
  const diffs = [];
  const newProducts = [];
  const curByNorm = new Map(state.products.map((p) => [normName(p.name), p]));
  const parsedById = new Map(parsed.products.map((p) => [p.id, p]));

  const eq = (a, b) => {
    const na = a === undefined ? null : a;
    const nb = b === undefined ? null : b;
    if (na === nb) return true;
    if (ignoreBlankZero && ((na === null && nb === 0) || (na === 0 && nb === null))) return true;
    if (typeof na === "number" && typeof nb === "number") return Math.abs(na - nb) < 1e-6;
    return false;
  };

  for (const pp of parsed.products) {
    if (!curByNorm.has(normName(pp.name))) {
      newProducts.push(pp);
    }
  }

  const allMonths = [...new Set([...Object.keys(parsed.months), ...Object.keys(state.months)])].sort();
  const parsedOnlyMonths = allMonths.filter((m) => parsed.months[m] && !state.months[m]);
  const webOnlyMonths = allMonths.filter((m) => !parsed.months[m] && state.months[m]);

  for (const mk of Object.keys(parsed.months).sort()) {
    const pm = parsed.months[mk];
    const wm = state.months[mk];
    const dim = daysInMonth(mk);

    for (const ppId of pm.productIds || []) {
      const pp = parsedById.get(ppId);
      if (!pp) continue;
      const wp = curByNorm.get(normName(pp.name));
      const pid = wp ? wp.id : pp.id;

      // Prev override
      const pPrev = pm.prevOverride?.[ppId] ?? null;
      const wPrev = wm?.prevOverride?.[pid] ?? null;
      if (pPrev !== null && !eq(pPrev, wPrev) && !(wPrev === null && pPrev === 0)) {
        diffs.push({
          id: `${mk}:prev:${pid}`,
          month: mk,
          rowType: "prev",
          rowLabel: "전월재고",
          pid,
          productName: pp.name,
          field: "stk",
          fieldLabel: "전월재고",
          webVal: wPrev,
          excelVal: pPrev,
          kind: "prev",
        });
      }

      // Daily in/out/add
      for (let d = 1; d <= dim; d++) {
        const dk = pad2(d);
        const pr = pm.days?.[dk]?.[ppId] || [null, null, null];
        const wr = wm?.days?.[dk]?.[pid] || [null, null, null];
        ["in", "out", "add"].forEach((f, idx) => {
          if (!eq(wr[idx], pr[idx])) {
            diffs.push({
              id: `${mk}:${dk}:${pid}:${f}`,
              month: mk,
              rowType: dk,
              rowLabel: `${Number(mk.slice(5))}/${d}`,
              pid,
              productName: pp.name,
              field: f,
              fieldLabel: f === "in" ? "입고" : f === "out" ? "출고" : "추가",
              webVal: wr[idx],
              excelVal: pr[idx],
              kind: "daily",
            });
          }
        });
      }

      // Settlement
      const ps = pm.settlement?.[ppId] || [null, null];
      const ws = wm?.settlement?.[pid] || [null, null];
      [
        ["in", 0, "정산+"],
        ["add", 1, "정산-"],
      ].forEach(([f, idx, lbl]) => {
        if (!eq(ws[idx], ps[idx])) {
          diffs.push({
            id: `${mk}:settle:${pid}:${f}`,
            month: mk,
            rowType: "settle",
            rowLabel: "월정산",
            pid,
            productName: pp.name,
            field: f,
            fieldLabel: lbl,
            webVal: ws[idx],
            excelVal: ps[idx],
            kind: "settle",
          });
        }
      });

      // Notes
      const pNotes = pm.notes || {};
      const wNotes = wm?.notes || {};
      const noteKeys = new Set();
      Object.keys(pNotes).forEach((k) => {
        if (k.split(":")[1] === ppId) noteKeys.add(k.replace(`:${ppId}:`, ":"));
      });
      Object.keys(wNotes).forEach((k) => {
        if (k.split(":")[1] === pid) noteKeys.add(k.replace(`:${pid}:`, ":"));
      });
      for (const nk of noteKeys) {
        const [rt, f] = nk.split(":");
        const pv = pNotes[`${rt}:${ppId}:${f}`] || "";
        const wv = wNotes[`${rt}:${pid}:${f}`] || "";
        if (pv !== wv) {
          diffs.push({
            id: `${mk}:note:${rt}:${pid}:${f}`,
            month: mk,
            rowType: rt,
            rowLabel: rt === "settle" ? "월정산" : rt === "prev" ? "전월" : `${Number(mk.slice(5))}/${Number(rt)}`,
            pid,
            productName: pp.name,
            field: f,
            fieldLabel: "메모",
            webVal: wv || null,
            excelVal: pv || null,
            kind: "note",
          });
        }
      }
    }
  }

  return { diffs, newProducts, parsedOnlyMonths, webOnlyMonths };
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1000);
}
