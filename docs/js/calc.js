/** 연속 월별 재고 계산, 기준일 vs 입고예정 분리, 최근 N주/N개월 평균, 안전재고/발주추천 */

import {
  WEEKDAYS_KO,
  addDays,
  daysInMonth,
  isoFromMonthDay,
  monthKeyFromIso,
  pad2,
  parseIsoDate,
  formatIsoDate,
  todayIso,
  weekdayKo,
  weekdayOf,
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

/** 품목별 다음 입고일 및 소요일수 계산 (리드타임 / 입고 요일 / 지정 날짜) */
export function computeNextArrival(p, refDate) {
  const mode = p.arrivalMode || "lead";
  const minLead = Math.max(0, Number(p.leadDays ?? 1));

  if (mode === "date" && p.arrivalDate && /^\d{4}-\d{2}-\d{2}$/.test(p.arrivalDate) && p.arrivalDate >= refDate) {
    const diff = Math.max(0, Math.round((parseIsoDate(p.arrivalDate) - parseIsoDate(refDate)) / 86400000));
    return {
      arrivalDate: p.arrivalDate,
      daysUntilArrival: diff,
      scheduleLabel: `지정(${p.arrivalDate.slice(5)})`,
    };
  }

  if (mode === "weekdays" && Array.isArray(p.arrivalWeekdays) && p.arrivalWeekdays.length) {
    const wset = new Set(p.arrivalWeekdays.map(Number));
    const startOffset = Math.max(1, minLead);
    for (let k = startOffset; k <= startOffset + 14; k++) {
      const cand = addDays(refDate, k);
      if (wset.has(weekdayOf(cand))) {
        const lbl = [...wset]
          .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
          .map((d) => WEEKDAYS_KO[d])
          .join("·");
        return {
          arrivalDate: cand,
          daysUntilArrival: k,
          scheduleLabel: `매주 ${lbl}`,
        };
      }
    }
  }

  const lead = mode === "lead" ? minLead : 1;
  return {
    arrivalDate: addDays(refDate, lead),
    daysUntilArrival: lead,
    scheduleLabel: lead === 0 ? "당일입고" : `+${lead}일 입고`,
  };
}

/** 특정 품목의 [startDate..endDate] 구간 일평균 출고량 계산 */
function calcProductWindowAvg(state, p, startDate, endDate, includeAdd) {
  let total = 0;
  let calDays = 0;
  let activeDays = 0;
  const added = p.addedMonth || "0000.00";
  let cur = startDate;
  while (cur <= endDate) {
    const mk = monthKeyFromIso(cur);
    const md = state.months[mk];
    if (md && mk >= added && (!md.productIds || md.productIds.includes(p.id))) {
      const dk = cur.slice(8, 10);
      const rec = md.days?.[dk]?.[p.id];
      const vout = rec && rec[1] !== null && rec[1] !== undefined ? Number(rec[1]) : 0;
      const vadd = rec && rec[2] !== null && rec[2] !== undefined ? Number(rec[2]) : 0;
      const used = includeAdd ? vout + vadd : vout;
      calDays += 1;
      total += used;
      if (used > 0) activeDays += 1;
    }
    cur = addDays(cur, 1);
  }
  return {
    total: roundClean(total),
    calDays,
    activeDays,
    calDaily: calDays > 0 ? total / calDays : 0,
    activeDaily: activeDays > 0 ? total / activeDays : 0,
  };
}

/**
 * 품목별 최근 N주/N개월 평균 출고량, 보유일수, 위험등급, 품목별 맞춤 추천 발주량 계산.
 */
export function computeProductMetrics(state, ledgers, snapshot, opts = {}) {
  const s = state.settings;
  const refDate = opts.refDate || (s.referenceDate === "auto" ? todayIso() : s.referenceDate);
  const unit = opts.avgUnit || s.avgUnit || "weeks";
  const count = opts.avgCount || s.avgCount || 4;
  const mode = opts.avgMode || s.avgMode || "calendar";
  const includeAdd = opts.includeAddInAvg ?? s.includeAddInAvg ?? false;

  const activeProducts = state.products.filter((p) => p.active);
  const refHasAnyOut = activeProducts.some((p) => {
    const mk = monthKeyFromIso(refDate);
    const dk = refDate.slice(8, 10);
    const rec = state.months[mk]?.days?.[dk]?.[p.id];
    return rec && rec[1] !== null && rec[1] !== undefined;
  });
  const endDate = refHasAnyOut ? refDate : addDays(refDate, -1);
  const startDate = getWindowStart(endDate, unit, count);
  const spanDays = Math.max(
    1,
    Math.round((parseIsoDate(endDate) - parseIsoDate(startDate)) / 86400000) + 1
  );
  const prevEnd = addDays(startDate, -1);
  const prevStart = addDays(prevEnd, -(spanDays - 1));

  const metrics = {};
  for (const p of state.products) {
    let totalOut = 0;
    let totalAdd = 0;
    let calDays = 0;
    let activeDays = 0;
    let prevTotal = 0;
    let prevCalDays = 0;

    let cur = prevStart;
    while (cur <= endDate) {
      const mk = monthKeyFromIso(cur);
      const md = state.months[mk];
      if (md) {
        const added = p.addedMonth || "0000.00";
        if (mk >= added && (!md.productIds || md.productIds.includes(p.id))) {
          const dk = cur.slice(8, 10);
          const rec = md.days?.[dk]?.[p.id];
          const vout = rec && rec[1] !== null && rec[1] !== undefined ? Number(rec[1]) : 0;
          const vadd = rec && rec[2] !== null && rec[2] !== undefined ? Number(rec[2]) : 0;
          const used = includeAdd ? vout + vadd : vout;

          if (cur >= startDate) {
            calDays += 1;
            totalOut += vout;
            totalAdd += vadd;
            if (used > 0) activeDays += 1;
          } else {
            prevCalDays += 1;
            prevTotal += used;
          }
        }
      }
      cur = addDays(cur, 1);
    }

    const totalUsed = includeAdd ? totalOut + totalAdd : totalOut;
    const denom = mode === "active" ? activeDays : calDays;
    const dailyAvg = denom > 0 ? totalUsed / denom : 0;
    const weeklyAvg = calDays > 0 ? (totalUsed / calDays) * 7 : 0;
    const monthlyAvg = calDays > 0 ? (totalUsed / calDays) * 30.4 : 0;
    const prevDaily = prevCalDays > 0 ? prevTotal / prevCalDays : 0;
    const curCalDaily = calDays > 0 ? totalUsed / calDays : 0;
    const trendPct = prevDaily > 0.05 ? ((curCalDaily - prevDaily) / prevDaily) * 100 : null;

    const snap = snapshot[p.id] || { asOfStock: 0, projectedWithFuture: 0, futureIn: 0, futureItems: [] };
    const rateForDays = mode === "active" ? (dailyAvg > 0 ? dailyAvg : 0) : curCalDaily;
    const daysLeft = rateForDays > 0.001 ? snap.asOfStock / rateForDays : snap.asOfStock <= 0 ? 0 : Infinity;
    const daysLeftWithFuture =
      rateForDays > 0.001 ? snap.projectedWithFuture / rateForDays : snap.projectedWithFuture <= 0 ? 0 : Infinity;

    const dangerTh = p.dangerDays ?? s.defaultDangerDays ?? 3;
    const warnTh = p.warnDays ?? s.defaultWarnDays ?? 7;
    const targetDays = p.targetDays ?? s.defaultTargetDays ?? 14;

    let status = "ok";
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

    // 품목별 맞춤 추천 발주량 계산 (입고일 기준 목표일치 + 발주단위 반올림/올림)
    const arrival = computeNextArrival(p, refDate);
    const customAvgDays = Number(p.orderAvgDays) > 0 ? Number(p.orderAvgDays) : 0;
    let orderRate = curCalDaily;
    let orderAvgStart = startDate;
    let orderAvgLabel = `공통 최근 ${count}${unit === "months" ? "개월" : "주"}`;
    if (customAvgDays > 0) {
      orderAvgStart = addDays(endDate, -(customAvgDays - 1));
      const w = calcProductWindowAvg(state, p, orderAvgStart, endDate, includeAdd);
      orderRate = w.calDaily;
      orderAvgLabel = `최근 ${customAvgDays}일 평균`;
    }

    // 기준일 이후 ~ 다음 입고일까지 이미 예정된 입고량 반영
    const scheduledBeforeArrival = (snap.futureItems || [])
      .filter((fi) => fi.date <= arrival.arrivalDate)
      .reduce((a, b) => a + (Number(b.qty) || 0), 0);
    // 기준일 이후 입고일 이후 예정된 입고량도 참고 표시
    const expectedConsume = orderRate * arrival.daysUntilArrival;
    const stockAtArrival = roundClean(snap.asOfStock + scheduledBeforeArrival - expectedConsume);
    const targetStockAtArrival = orderRate * targetDays;
    const rawNeeded = targetStockAtArrival - stockAtArrival;

    const pack = Math.max(1, Number(p.packUnit) || 1);
    const roundMode = p.orderRoundMode || "round"; // 기본: 가까운 단위 반올림 (예: 35 -> 30)
    let suggestedOrder = 0;
    if (p.active && orderRate > 0.001 && rawNeeded > 0) {
      if (roundMode === "ceil") {
        suggestedOrder = Math.ceil(rawNeeded / pack) * pack;
      } else {
        suggestedOrder = Math.round(rawNeeded / pack) * pack;
        // 입고일 예상 재고가 위험선 이하인데 반올림으로 0이 되면 최소 1단위 추천
        if (suggestedOrder === 0 && stockAtArrival <= orderRate * dangerTh) {
          suggestedOrder = pack;
        }
      }
    }

    const formulaText =
      orderRate <= 0.001
        ? "최근 출고 없음"
        : `${orderAvgLabel}(${orderAvgStart}~${endDate}, 일 ${orderRate.toFixed(1)}) · ` +
          `입고일 ${arrival.arrivalDate}(${weekdayKo(arrival.arrivalDate)}, +${arrival.daysUntilArrival}일/${arrival.scheduleLabel}) ` +
          `예상재고 ${Math.round(stockAtArrival)} → 목표 ${targetDays}일치(${Math.round(targetStockAtArrival)}) · ` +
          `필요 ${Math.max(0, Math.round(rawNeeded))} → ${pack}단위 ${roundMode === "ceil" ? "올림" : "반올림"} = ${suggestedOrder}`;

    metrics[p.id] = {
      startDate,
      endDate,
      prevStart,
      prevEnd,
      prevDaily,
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
      reorderInfo: {
        orderAvgLabel,
        orderAvgStart,
        orderRate,
        arrivalDate: arrival.arrivalDate,
        daysUntilArrival: arrival.daysUntilArrival,
        scheduleLabel: arrival.scheduleLabel,
        scheduledBeforeArrival,
        stockAtArrival,
        targetStockAtArrival,
        rawNeeded,
        packUnit: pack,
        roundMode,
        formulaText,
      },
    };
  }

  return { startDate, endDate, prevStart, prevEnd, refHasAnyOut, metrics };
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
