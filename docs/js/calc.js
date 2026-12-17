/** 연속 월별 재고 계산, 기준일 vs 입고예정 분리, 최근 N주/N개월 평균, 안전재고/발주추천 */

import {
  addDays,
  daysInMonth,
  isoFromMonthDay,
  monthKeyFromIso,
  pad2,
  parseIsoDate,
  formatIsoDate,
  todayIso,
} from "./config.js";

function roundClean(n) {
  return Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : Math.round(n * 10000) / 10000;
}

/**
 * 전체 월을 시간순으로 순회하며 모든 월의 전월재고/일별재고/정산재고를 계산.
 * 반환:
 *   byMonth[mk] = {
 *     dim,
 *     prev: { [pid]: number },
 *     daily: { [dk]: { [pid]: number } }, // 누적 재고
 *     endOfMonth: { [pid]: number },      // 말일 재고 (정산 전)
 *     closing: { [pid]: number },         // 정산 후 최종 재고
 *   }
 *   stockByDate[iso][pid] = number
 *   lastClosing[pid] = number
 */
export function computeAllLedgers(state) {
  const monthKeys = Object.keys(state.months).sort();
  const byMonth = {};
  const stockByDate = {};
  const runningClosing = {};
  const allPids = state.products.map((p) => p.id);

  for (const mk of monthKeys) {
    const md = state.months[mk];
    const dim = daysInMonth(mk);
    const prev = {};
    const daily = {};
    const endOfMonth = {};
    const closing = {};

    for (let d = 1; d <= dim; d++) {
      const dk = pad2(d);
      daily[dk] = {};
      stockByDate[isoFromMonthDay(mk, d)] = daily[dk];
    }

    const pids = new Set(allPids);
    if (md.productIds) md.productIds.forEach((id) => pids.add(id));

    for (const pid of pids) {
      const hasOv = md.prevOverride && md.prevOverride[pid] !== undefined && md.prevOverride[pid] !== null;
      let cur = hasOv ? Number(md.prevOverride[pid]) : (runningClosing[pid] ?? 0);
      cur = roundClean(cur);
      prev[pid] = cur;

      for (let d = 1; d <= dim; d++) {
        const dk = pad2(d);
        const rec = md.days?.[dk]?.[pid];
        if (rec) {
          cur += (Number(rec[0]) || 0) - (Number(rec[1]) || 0) - (Number(rec[2]) || 0);
          cur = roundClean(cur);
        }
        daily[dk][pid] = cur;
      }
      endOfMonth[pid] = cur;

      const sr = md.settlement?.[pid];
      if (sr) {
        cur += (Number(sr[0]) || 0) - (Number(sr[1]) || 0);
        cur = roundClean(cur);
      }
      closing[pid] = cur;
      runningClosing[pid] = cur;
    }

    byMonth[mk] = { dim, prev, daily, endOfMonth, closing };
  }

  return { monthKeys, byMonth, stockByDate, lastClosing: runningClosing };
}

/** 기준일(refDate)까지의 재고와 이후 입고예정 합계를 분리 계산 */
export function getStockSnapshot(state, ledgers, refDate) {
  const result = {};
  const scheduledIn = {}; // pid -> { total, items: [{date, qty}] }
  const monthKeys = ledgers.monthKeys;

  for (const p of state.products) {
    scheduledIn[p.id] = { total: 0, items: [] };
  }

  // Scan future entries strictly after refDate (and also note refDate itself if inbound entered while outbound not yet entered)
  for (const mk of monthKeys) {
    const md = state.months[mk];
    const dim = daysInMonth(mk);
    for (let d = 1; d <= dim; d++) {
      const iso = isoFromMonthDay(mk, d);
      if (iso <= refDate) continue;
      const dayMap = md.days?.[pad2(d)];
      if (!dayMap) continue;
      for (const pid of Object.keys(dayMap)) {
        const rec = dayMap[pid];
        const vin = Number(rec[0]) || 0;
        if (vin !== 0 && scheduledIn[pid]) {
          scheduledIn[pid].total = roundClean(scheduledIn[pid].total + vin);
          scheduledIn[pid].items.push({ date: iso, qty: vin });
        }
      }
    }
  }

  const refMonth = monthKeyFromIso(refDate);
  const refDay = Number(refDate.slice(8, 10));
  const refM = state.months[refMonth];

  for (const p of state.products) {
    let asOfStock = 0;
    if (ledgers.stockByDate[refDate] && ledgers.stockByDate[refDate][p.id] !== undefined) {
      asOfStock = ledgers.stockByDate[refDate][p.id];
    } else if (monthKeys.length) {
      // Find latest date <= refDate
      const prevDates = Object.keys(ledgers.stockByDate)
        .filter((d) => d <= refDate)
        .sort();
      if (prevDates.length) {
        asOfStock = ledgers.stockByDate[prevDates[prevDates.length - 1]][p.id] ?? 0;
      } else {
        asOfStock = ledgers.lastClosing[p.id] ?? 0;
      }
    }
    // Check if refDate outbound is entered
    const refRec = refM?.days?.[pad2(refDay)]?.[p.id];
    const todayIn = refRec?.[0] ?? null;
    const todayOut = refRec?.[1] ?? null;
    const todayAdd = refRec?.[2] ?? null;
    const finalStock = ledgers.lastClosing[p.id] ?? asOfStock;
    const futureIn = scheduledIn[p.id].total;

    result[p.id] = {
      asOfStock,
      finalStock,
      futureIn,
      futureItems: scheduledIn[p.id].items,
      todayIn,
      todayOut,
      todayAdd,
      projectedWithFuture: roundClean(asOfStock + futureIn),
    };
  }
  return result;
}

/** 기준일(refDate)로부터 최근 N주 or N개월 시작일 계산 */
export function getWindowStart(refDate, unit, count) {
  const n = Math.max(1, Number(count) || 4);
  if (unit === "months") {
    const d = parseIsoDate(refDate);
    d.setMonth(d.getMonth() - n);
    d.setDate(d.getDate() + 1);
    return formatIsoDate(d);
  }
  return addDays(refDate, -(n * 7 - 1));
}

/**
 * 품목별 최근 N주/N개월 평균 출고량, 보유일수, 위험등급, 추천 발주량 계산.
 * 주의: 오늘(refDate) 출고가 아직 미입력(모든 활성 품목 null)인 경우, 평균 계산에서
 * 오늘을 자동 제외(또는 전일까지)해야 평균이 왜곡되지 않음!
 */
export function computeProductMetrics(state, ledgers, snapshot, opts = {}) {
  const s = state.settings;
  const refDate = opts.refDate || (s.referenceDate === "auto" ? todayIso() : s.referenceDate);
  const unit = opts.avgUnit || s.avgUnit || "weeks";
  const count = opts.avgCount || s.avgCount || 4;
  const mode = opts.avgMode || s.avgMode || "calendar"; // "calendar" | "active"
  const includeAdd = opts.includeAddInAvg ?? s.includeAddInAvg ?? false;

  // Determine effective last data date for averages (skip refDate if outbound not entered yet for any active product)
  const activeProducts = state.products.filter((p) => p.active);
  const refHasAnyOut = activeProducts.some((p) => {
    const mk = monthKeyFromIso(refDate);
    const dk = refDate.slice(8, 10);
    const rec = state.months[mk]?.days?.[dk]?.[p.id];
    return rec && rec[1] !== null && rec[1] !== undefined;
  });
  const endDate = refHasAnyOut ? refDate : addDays(refDate, -1);
  const startDate = getWindowStart(endDate, unit, count);

  const metrics = {};
  for (const p of state.products) {
    let totalOut = 0;
    let totalAdd = 0;
    let calDays = 0;
    let activeDays = 0;

    // Also compute previous equal-length window for trend comparison
    const spanDays = Math.max(
      1,
      Math.round((parseIsoDate(endDate) - parseIsoDate(startDate)) / 86400000) + 1
    );
    const prevEnd = addDays(startDate, -1);
    const prevStart = addDays(prevEnd, -(spanDays - 1));
    let prevTotal = 0;
    let prevCalDays = 0;

    // Iterate from prevStart..endDate
    let cur = prevStart;
    while (cur <= endDate) {
      const mk = monthKeyFromIso(cur);
      const md = state.months[mk];
      if (md) {
        // Respect product addedMonth so new products aren't penalized with 0 before launch
        const added = p.addedMonth || "0000.00";
        if (mk >= added) {
          const dk = cur.slice(8, 10);
          const rec = md.days?.[dk]?.[p.id];
          const vout = rec && rec[1] !== null && rec[1] !== undefined ? Number(rec[1]) : 0;
          const vadd = rec && rec[2] !== null && rec[2] !== undefined ? Number(rec[2]) : 0;
          const used = includeAdd ? vout + vadd : vout;

          if (cur >= startDate) {
            // Only count day if month sheet includes this product and day is actually recorded (or zero outbound in Excel)
            if (!md.productIds || md.productIds.includes(p.id)) {
              calDays += 1;
              totalOut += vout;
              totalAdd += vadd;
              if (used > 0) activeDays += 1;
            }
          } else {
            if (!md.productIds || md.productIds.includes(p.id)) {
              prevCalDays += 1;
              prevTotal += used;
            }
          }
        }
      }
      cur = addDays(cur, 1);
    }

    const totalUsed = includeAdd ? totalOut + totalAdd : totalOut;
    const denom = mode === "active" ? activeDays : calDays;
    const dailyAvg = denom > 0 ? totalUsed / denom : 0;
    // Weekly avg: calendar-day avg * 7 (matches Excel's =일평균*7), or if active mode, activeDays ratio * 7
    const weeklyAvg = calDays > 0 ? (totalUsed / calDays) * 7 : 0;
    const monthlyAvg = calDays > 0 ? (totalUsed / calDays) * 30.4 : 0;
    const prevDaily = prevCalDays > 0 ? prevTotal / prevCalDays : 0;
    const curCalDaily = calDays > 0 ? totalUsed / calDays : 0;
    const trendPct = prevDaily > 0.05 ? ((curCalDaily - prevDaily) / prevDaily) * 100 : null;

    const snap = snapshot[p.id] || { asOfStock: 0, projectedWithFuture: 0, futureIn: 0 };
    const rateForDays = mode === "active" ? (dailyAvg > 0 ? dailyAvg : 0) : curCalDaily;
    const daysLeft = rateForDays > 0.001 ? snap.asOfStock / rateForDays : snap.asOfStock <= 0 ? 0 : Infinity;
    const daysLeftWithFuture =
      rateForDays > 0.001 ? snap.projectedWithFuture / rateForDays : snap.projectedWithFuture <= 0 ? 0 : Infinity;

    const dangerTh = p.dangerDays ?? s.defaultDangerDays ?? 3;
    const warnTh = p.warnDays ?? s.defaultWarnDays ?? 7;
    const targetDays = p.targetDays ?? s.defaultTargetDays ?? 14;

    let status = "ok"; // "negative" | "danger" | "warn" | "ok" | "idle" | "inactive"
    if (!p.active) {
      status = "inactive";
    } else if (snap.asOfStock < 0) {
      status = "negative";
    } else if (rateForDays <= 0.001) {
      status = "idle";
    } else if (daysLeft <= dangerTh) {
      status = "danger";
    } else if (daysLeft <= warnTh) {
      status = "warn";
    }

    // Recommended reorder quantity (rounded up to packUnit if > 1)
    let suggestedOrder = 0;
    if (p.active && curCalDaily > 0.001) {
      const needed = targetDays * curCalDaily - snap.projectedWithFuture;
      if (needed > 0) {
        const pack = Math.max(1, Number(p.packUnit) || 1);
        suggestedOrder = Math.ceil(needed / pack) * pack;
      }
    }

    metrics[p.id] = {
      startDate,
      endDate,
      refHasAnyOut,
      calDays,
      activeDays,
      totalOut: roundClean(totalOut),
      totalAdd: roundClean(totalAdd),
      totalUsed: roundClean(totalUsed),
      dailyAvg,
      calDailyAvg: curCalDaily,
      weeklyAvg,
      monthlyAvg,
      trendPct,
      daysLeft,
      daysLeftWithFuture,
      dangerTh,
      warnTh,
      targetDays,
      status,
      suggestedOrder,
    };
  }

  return { startDate, endDate, refHasAnyOut, metrics };
}

/** 일별 출고 미입력 현황 (최근 7일 중 토요일 제외) */
export function getMissingOutboundDays(state, refDate, lookback = 7) {
  const active = state.products.filter((p) => p.active);
  if (!active.length) return [];
  const missing = [];
  for (let i = 0; i < lookback; i++) {
    const iso = addDays(refDate, -i);
    const dow = parseIsoDate(iso).getDay();
    if (dow === 6) continue; // 토요일 출고 없음
    const mk = monthKeyFromIso(iso);
    const md = state.months[mk];
    if (!md) continue;
    const dk = iso.slice(8, 10);
    const filled = active.filter((p) => {
      const rec = md.days?.[dk]?.[p.id];
      return rec && rec[1] !== null && rec[1] !== undefined;
    }).length;
    if (filled === 0) {
      missing.push({ date: iso, isToday: i === 0, filled, total: active.length });
    }
  }
  return missing;
}
