/**
 * Open-Meteo 무료 API(키 불필요, CORS 지원) 기반 과거·실시간 예보 기온 수집 +
 * 계절별 / 기온구간별 / 기온변화별 / 공휴일(월별·연속휴일수별)·명절별 출고량 증감 분석 & 수요예측
 */

import {
  KR_HOLIDAYS,
  addDays,
  daysInMonth,
  isoFromMonthDay,
  pad2,
  weekdayOf,
} from "./config.js";

export async function fetchWeatherHistory(lat, lon, startDate, endDate) {
  const url =
    `https://archive-api.open-meteo.com/v1/archive` +
    `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
    `&start_date=${startDate}&end_date=${endDate}` +
    `&daily=temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,weathercode` +
    `&timezone=Asia%2FSeoul`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`기온 이력 API 오류 (${resp.status})`);
  const data = await resp.json();
  return parseOpenMeteoDaily(data.daily);
}

export async function fetchWeatherForecast(lat, lon, days = 16) {
  const url =
    `https://api.open-meteo.com/v1/forecast` +
    `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
    `&forecast_days=${Math.min(16, Math.max(7, days))}&past_days=7` +
    `&daily=temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,weathercode` +
    `&timezone=Asia%2FSeoul`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`일기예보 API 오류 (${resp.status})`);
  const data = await resp.json();
  return parseOpenMeteoDaily(data.daily);
}

function parseOpenMeteoDaily(daily) {
  const out = {};
  if (!daily || !Array.isArray(daily.time)) return out;
  for (let i = 0; i < daily.time.length; i++) {
    const t = daily.time[i];
    const mean = daily.temperature_2m_mean?.[i];
    const max = daily.temperature_2m_max?.[i];
    const min = daily.temperature_2m_min?.[i];
    const rain = daily.precipitation_sum?.[i];
    const code = daily.weathercode?.[i];
    const pop = daily.precipitation_probability_max?.[i];
    if (mean === null || mean === undefined) continue;
    // Compact array: [mean, min, max, rain, code, pop?]
    const entry = [
      Math.round(mean * 10) / 10,
      min != null ? Math.round(min * 10) / 10 : null,
      max != null ? Math.round(max * 10) / 10 : null,
      rain != null ? Math.round(rain * 10) / 10 : 0,
      code ?? 0,
    ];
    if (pop != null) entry.push(Math.round(pop));
    out[t] = entry;
  }
  return out;
}

export function weatherLabel(code) {
  if (code === undefined || code === null) return "";
  if (code === 0) return "맑음";
  if (code === 1) return "대체로 맑음";
  if (code === 2) return "구름 조금";
  if (code === 3) return "흐림";
  if (code >= 45 && code <= 48) return "안개";
  if (code >= 51 && code <= 57) return "이슬비";
  if (code >= 61 && code <= 67) return "비";
  if (code >= 71 && code <= 77) return "눈";
  if (code >= 80 && code <= 82) return "소나기";
  if (code >= 85 && code <= 86) return "눈소나기";
  if (code >= 95) return "뇌우";
  return "구름";
}

export function weatherIcon(code, mean) {
  if (code === undefined || code === null) return "";
  if (code === 0) return mean != null && mean >= 27 ? "☀️" : "🌤️";
  if (code <= 3) return "⛅";
  if (code >= 45 && code <= 48) return "🌫️";
  if (code >= 51 && code <= 67) return "🌧️";
  if (code >= 71 && code <= 77) return "❄️";
  if (code >= 80 && code <= 82) return "🌦️";
  if (code >= 85 && code <= 86) return "🌨️";
  if (code >= 95) return "⛈️";
  return "☁️";
}

export function seasonOf(iso) {
  const m = Number(iso.slice(5, 7));
  if (m >= 3 && m <= 5) return "봄 (3~5월)";
  if (m >= 6 && m <= 8) return "여름 (6~8월)";
  if (m >= 9 && m <= 11) return "가을 (9~11월)";
  return "겨울 (12~2월)";
}

export function tempBandOf(t) {
  if (t < 0) return "영하 (<0°C)";
  if (t < 10) return "쌀쌀 (0~10°C)";
  if (t < 20) return "선선 (10~20°C)";
  if (t < 27) return "더움 (20~27°C)";
  return "폭염 (≥27°C)";
}

export function tempDeltaBandOf(d) {
  if (d <= -4) return "급강하 (≤-4°C)";
  if (d <= -2) return "하락 (-4~-2°C)";
  if (d < 2) return "유지 (-2~+2°C)";
  if (d < 4) return "상승 (+2~+4°C)";
  return "급상승 (≥+4°C)";
}

/* ============================================================================
 * 주말 포함 연속휴일 블록(Holiday Block) 인덱스 (2022-12-25 ~ 2029-01-10)
 * ============================================================================ */

export const STREAK_BUCKETS = ["1일 단발", "2일(주말겹침)", "3일 연휴", "4일+ 연휴"];
export const HOLIDAY_PHASES = ["D-2", "D-1", "당일", "연휴중(일)", "D+1"];

function streakBucketOf(len) {
  if (len <= 1) return "1일 단발";
  if (len === 2) return "2일(주말겹침)";
  if (len === 3) return "3일 연휴";
  return "4일+ 연휴";
}

let _holidayContextMap = null;
let _holidayBlocks = null;

function ensureHolidayIndex() {
  if (_holidayContextMap) return { map: _holidayContextMap, blocks: _holidayBlocks };

  const isOff = (iso) => {
    const dow = weekdayOf(iso);
    return dow === 0 || dow === 6 || Boolean(KR_HOLIDAYS[iso]);
  };

  const blocks = [];
  let cur = "2022-12-25";
  const limit = "2029-01-10";
  while (cur <= limit) {
    if (isOff(cur)) {
      const start = cur;
      const hols = [];
      let len = 0;
      let end = cur;
      while (cur <= limit && isOff(cur)) {
        if (KR_HOLIDAYS[cur]) hols.push({ date: cur, ...KR_HOLIDAYS[cur] });
        end = cur;
        len += 1;
        cur = addDays(cur, 1);
      }
      if (hols.length > 0) {
        const types = new Set(hols.map((h) => h.type));
        const type = types.has("seollal") ? "seollal" : types.has("chuseok") ? "chuseok" : "public";
        // Primary holiday month (use main holiday date if present, else first holiday date in block)
        const mainHol = hols.find((h) => h.main) || hols[0];
        const holMonth = Number(mainHol.date.slice(5, 7));
        const uniqNames = [...new Set(hols.map((h) => h.name))];
        const shortName = uniqNames.length <= 2 ? uniqNames.join("·") : `${uniqNames[0]} 등`;
        blocks.push({
          start,
          end,
          streakLen: len,
          streakBucket: streakBucketOf(len),
          type,
          holMonth,
          shortName,
          holDates: new Set(hols.map((h) => h.date)),
        });
      }
    } else {
      cur = addDays(cur, 1);
    }
  }

  const map = new Map();

  // Priority 1: inside block (공휴일 당일 or 연휴 중 일요일)
  for (const b of blocks) {
    let d = b.start;
    while (d <= b.end) {
      const dow = weekdayOf(d);
      const isHolDay = b.holDates.has(d);
      const phase = isHolDay ? "당일" : dow === 0 ? "연휴중(일)" : "연휴중(토)";
      const labelPrefix = b.type === "seollal" ? "설날" : b.type === "chuseok" ? "추석" : "공휴일";
      const group =
        b.type !== "public"
          ? `${labelPrefix} 당일/연휴`
          : isHolDay
            ? `${b.streakBucket} 당일`
            : `${b.streakBucket} 연휴중(일)`;
      const detail =
        b.type !== "public"
          ? `${b.shortName} (${b.streakLen}일 연휴${isHolDay ? "" : "·주말"})`
          : `${b.holMonth}월 · ${b.streakLen}일 연휴 (${b.shortName}${isHolDay ? "" : "·일"})`;
      map.set(d, {
        group,
        detail,
        type: b.type,
        phase,
        offset: 0,
        streakLen: b.streakLen,
        streakBucket: b.streakBucket,
        holMonth: b.holMonth,
        blockName: b.shortName,
        block: b,
      });
      d = addDays(d, 1);
    }
  }

  // Priority 2: pre/post offsets (D-1 > D+1 > D-2 > D+2 > D-3)
  const offsetPasses = [
    { off: -1, phase: "D-1", publicAllowed: () => true },
    { off: 1, phase: "D+1", publicAllowed: () => true },
    { off: -2, phase: "D-2", publicAllowed: () => true },
    { off: 2, phase: "D+2", publicAllowed: (b) => b.streakLen >= 4 },
    { off: -3, phase: "D-3", publicAllowed: (b) => b.streakLen >= 4 },
  ];

  for (const pass of offsetPasses) {
    for (const b of blocks) {
      if (b.type === "public" && !pass.publicAllowed(b)) continue;
      const targetDate = pass.off < 0 ? addDays(b.start, pass.off) : addDays(b.end, pass.off);
      if (map.has(targetDate)) continue;
      const dow = weekdayOf(targetDate);
      if (dow === 6) continue; // 토요일 휴무는 인접 블록 외에는 무시
      const labelPrefix = b.type === "seollal" ? "설날" : b.type === "chuseok" ? "추석" : "공휴일";
      const dirTxt = pass.off < 0 ? "전" : "후";
      const group =
        b.type !== "public"
          ? `${labelPrefix} ${dirTxt} (${pass.phase})`
          : `${b.streakBucket} ${pass.phase}`;
      const detail =
        b.type !== "public"
          ? `${b.shortName} (${b.streakLen}일 연휴 · ${pass.phase})`
          : `${b.holMonth}월 · ${b.streakLen}일 연휴 (${b.shortName} ${pass.phase})`;
      map.set(targetDate, {
        group,
        detail,
        type: b.type,
        phase: pass.phase,
        offset: pass.off,
        streakLen: b.streakLen,
        streakBucket: b.streakBucket,
        holMonth: b.holMonth,
        blockName: b.shortName,
        block: b,
      });
    }
  }

  _holidayContextMap = map;
  _holidayBlocks = blocks;
  return { map, blocks };
}

/** 날짜의 주말 포함 공휴일·명절 블록 컨텍스트 반환 */
export function getHolidayContext(iso) {
  const { map } = ensureHolidayIndex();
  const hit = map.get(iso);
  if (hit) return hit;
  return {
    group: "평상일",
    detail: "",
    type: "normal",
    phase: "평상일",
    offset: null,
    streakLen: 0,
    streakBucket: null,
    holMonth: null,
    blockName: "",
    block: null,
  };
}

function median(arr) {
  if (!arr || !arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * 선택한 품목(또는 'ALL' 전체 활성합 / 'CAT:분류명')의 일별 출고량 시계열 구축.
 */
export function buildOutboundSeries(state, target = "ALL", { includeAdd = false, upToDate = null } = {}) {
  const active = state.products.filter((p) => p.active);
  let targetProds;
  if (target === "ALL") {
    targetProds = active;
  } else if (target.startsWith("CAT:")) {
    const cat = target.slice(4);
    targetProds = active.filter((p) => p.category === cat);
  } else if (target.startsWith("SUP:")) {
    const sup = target.slice(4);
    targetProds = active.filter((p) => (p.supplier || "") === sup);
  } else {
    targetProds = state.products.filter((p) => p.id === target);
  }
  if (!targetProds.length) return [];

  const rows = [];
  const monthKeys = Object.keys(state.months).sort();
  for (const mk of monthKeys) {
    const md = state.months[mk];
    const dim = daysInMonth(mk);
    for (let d = 1; d <= dim; d++) {
      const iso = isoFromMonthDay(mk, d);
      if (upToDate && iso > upToDate) continue;
      const dk = pad2(d);
      const dayMap = md.days?.[dk] || {};
      let sum = 0;
      let anyEntered = false;
      for (const p of targetProds) {
        if (md.productIds && !md.productIds.includes(p.id)) continue;
        const rec = dayMap[p.id];
        if (rec && rec[1] !== null && rec[1] !== undefined) {
          anyEntered = true;
          sum += Number(rec[1]) || 0;
        }
        if (includeAdd && rec && rec[2] !== null && rec[2] !== undefined) {
          anyEntered = true;
          sum += Number(rec[2]) || 0;
        }
      }
      const dow = weekdayOf(iso);
      if (!anyEntered && dow !== 6) continue;
      const wx = state.weather?.[iso] || null;
      const prevWx = state.weather?.[addDays(iso, -1)] || null;
      const meanTemp = wx ? wx[0] : null;
      const deltaTemp = meanTemp !== null && prevWx ? Math.round((meanTemp - prevWx[0]) * 10) / 10 : null;
      const rain = wx ? (wx[3] ?? 0) : null;

      rows.push({
        date: iso,
        dow,
        isSat: dow === 6,
        qty: sum,
        anyEntered,
        meanTemp,
        deltaTemp,
        rain,
        season: seasonOf(iso),
        holiday: getHolidayContext(iso),
      });
    }
  }
  return rows;
}

function summarizeGroups(rows, keyFn, orderedKeys, baseline) {
  const buckets = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!k) continue;
    if (!buckets.has(k)) buckets.set(k, { sum: 0, count: 0 });
    const b = buckets.get(k);
    b.sum += r.qty;
    b.count += 1;
  }
  const keys = orderedKeys ? orderedKeys.filter((k) => buckets.has(k)) : [...buckets.keys()];
  return keys.map((k) => {
    const b = buckets.get(k);
    const avg = b.count ? b.sum / b.count : 0;
    const pct = baseline > 0 ? ((avg - baseline) / baseline) * 100 : 0;
    return { label: k, count: b.count, avg, total: b.sum, pct };
  });
}

/** 각 일자의 ±25일 근접 평상일 평균(localBase)을 계산해 계절 편향 제거 */
function buildLocalBaselines(openRows, fallbackBase) {
  const normalByDate = new Map();
  for (const r of openRows) {
    if (r.holiday.type === "normal" && !r.isSat) {
      normalByDate.set(r.date, r.qty);
    }
  }
  const cache = new Map();
  return (iso) => {
    if (cache.has(iso)) return cache.get(iso);
    let sum = 0, cnt = 0;
    for (let delta = -25; delta <= 25; delta++) {
      const k = addDays(iso, delta);
      if (normalByDate.has(k)) {
        sum += normalByDate.get(k);
        cnt++;
      }
    }
    const val = cnt >= 5 ? sum / cnt : fallbackBase;
    cache.set(iso, val);
    return val;
  };
}

/** 종합 분석 결과 + 연속휴일수별/월별 공휴일 매트릭스 + Pearson 상관계수 */
export function analyzeOutbound(state, target = "ALL", opts = {}) {
  const allRows = buildOutboundSeries(state, target, opts);
  const openRows = allRows.filter((r) => !r.isSat && r.anyEntered);
  const normalRows = openRows.filter((r) => r.holiday.type === "normal");
  const baseRows = normalRows.length >= 10 ? normalRows : openRows;
  const baseline = baseRows.length ? baseRows.reduce((a, b) => a + b.qty, 0) / baseRows.length : 0;

  const bySeason = summarizeGroups(
    normalRows,
    (r) => r.season,
    ["봄 (3~5월)", "여름 (6~8월)", "가을 (9~11월)", "겨울 (12~2월)"],
    baseline
  );

  const wxNormal = normalRows.filter((r) => r.meanTemp !== null);
  const byTemp = summarizeGroups(
    wxNormal,
    (r) => tempBandOf(r.meanTemp),
    ["영하 (<0°C)", "쌀쌀 (0~10°C)", "선선 (10~20°C)", "더움 (20~27°C)", "폭염 (≥27°C)"],
    baseline
  );

  const wxDelta = normalRows.filter((r) => r.deltaTemp !== null);
  const byDelta = summarizeGroups(
    wxDelta,
    (r) => tempDeltaBandOf(r.deltaTemp),
    ["급강하 (≤-4°C)", "하락 (-4~-2°C)", "유지 (-2~+2°C)", "상승 (+2~+4°C)", "급상승 (≥+4°C)"],
    baseline
  );

  const byRain = summarizeGroups(
    wxNormal,
    (r) => (r.rain >= 10 ? "강수 많음 (≥10mm)" : r.rain >= 1 ? "비/눈 (1~10mm)" : "맑음/무강수 (<1mm)"),
    ["맑음/무강수 (<1mm)", "비/눈 (1~10mm)", "강수 많음 (≥10mm)"],
    baseline
  );

  const dowNames = ["일", "월", "화", "수", "목", "금", "토"];
  const byDow = summarizeGroups(
    allRows.filter((r) => r.anyEntered && r.holiday.type === "normal"),
    (r) => dowNames[r.dow],
    ["일", "월", "화", "수", "목", "금", "토"],
    baseline
  );

  // Global DOW ratios on normal days
  const globalDowRatio = {};
  for (let d = 0; d < 7; d++) {
    const sub = normalRows.filter((r) => r.dow === d);
    globalDowRatio[d] =
      d === 6 ? 0 : sub.length >= 3 && baseline > 0 ? sub.reduce((a, b) => a + b.qty, 0) / sub.length / baseline : 1;
  }

  // Local 30-day normal baseline for every holiday-affected day (removes winter/summer confounding)
  const getLocalBase = buildLocalBaselines(openRows, baseline);
  const holidayObs = [];
  for (const r of openRows) {
    if (r.holiday.type === "normal") continue;
    const lb = getLocalBase(r.date);
    if (lb <= 0.01) continue;
    const dr = globalDowRatio[r.dow] || 1;
    holidayObs.push({
      date: r.date,
      dow: r.dow,
      qty: r.qty,
      lb,
      absRatio: r.qty / lb,
      dowRatio: dr > 0.15 ? r.qty / (lb * dr) : r.qty / lb,
      holiday: r.holiday,
    });
  }

  // 1) 설날 / 추석 / 일반공휴일(연속일수별) 통합 요약 (근접 평상일 대비 중앙값 %)
  const byHoliday = buildLocalRatioGroups(
    holidayObs,
    (o) => o.holiday.group,
    [
      "1일 단발 D-2", "1일 단발 D-1", "1일 단발 당일", "1일 단발 D+1",
      "2일(주말겹침) D-2", "2일(주말겹침) D-1", "2일(주말겹침) 당일", "2일(주말겹침) 연휴중(일)", "2일(주말겹침) D+1",
      "3일 연휴 D-2", "3일 연휴 D-1", "3일 연휴 당일", "3일 연휴 연휴중(일)", "3일 연휴 D+1",
      "4일+ 연휴 D-2", "4일+ 연휴 D-1", "4일+ 연휴 당일", "4일+ 연휴 연휴중(일)", "4일+ 연휴 D+1",
      "설날 전 (D-3)", "설날 전 (D-2)", "설날 전 (D-1)", "설날 당일/연휴", "설날 후 (D+1)", "설날 후 (D+2)",
      "추석 전 (D-3)", "추석 전 (D-2)", "추석 전 (D-1)", "추석 당일/연휴", "추석 후 (D+1)", "추석 후 (D+2)",
    ],
    baseline
  );

  // 2) 일반공휴일(설·추석 제외): 연속 휴일 수 × 단계 매트릭스
  const pubObs = holidayObs.filter((o) => o.holiday.type === "public");
  const holidayByStreak = STREAK_BUCKETS.map((sb) => {
    const sub = pubObs.filter((o) => o.holiday.streakBucket === sb);
    const phases = {};
    for (const ph of HOLIDAY_PHASES) {
      const vals = sub.filter((o) => o.holiday.phase === ph).map((o) => o.absRatio);
      phases[ph] = vals.length ? { count: vals.length, ratio: median(vals), pct: (median(vals) - 1) * 100 } : null;
    }
    return { label: sb, totalCount: sub.length, phases };
  }).filter((row) => row.totalCount > 0);

  // 3) 일반공휴일(설·추석 제외): 월별 × 단계 매트릭스
  const MONTH_LABELS = {
    1: "1월 (신정)",
    3: "3월 (삼일절)",
    4: "4월 (선거)",
    5: "5월 (어린이·석가)",
    6: "6월 (현충·선거)",
    7: "7월 (제헌절)",
    8: "8월 (광복절)",
    10: "10월 (개천·한글)",
    12: "12월 (성탄절)",
  };
  const presentMonths = [...new Set(pubObs.map((o) => o.holiday.holMonth).filter(Boolean))].sort((a, b) => a - b);
  const holidayByMonth = presentMonths.map((m) => {
    const sub = pubObs.filter((o) => o.holiday.holMonth === m);
    const phases = {};
    for (const ph of HOLIDAY_PHASES) {
      const vals = sub.filter((o) => o.holiday.phase === ph).map((o) => o.absRatio);
      phases[ph] = vals.length ? { count: vals.length, ratio: median(vals), pct: (median(vals) - 1) * 100 } : null;
    }
    return { month: m, label: MONTH_LABELS[m] || `${m}월 공휴일`, totalCount: sub.length, phases };
  });

  // Pearson correlation + simple linear slope (qty per 1°C)
  let corr = null;
  let slopePerDeg = 0;
  let meanT = null;
  if (wxNormal.length >= 14) {
    const n = wxNormal.length;
    meanT = wxNormal.reduce((a, b) => a + b.meanTemp, 0) / n;
    const meanQ = wxNormal.reduce((a, b) => a + b.qty, 0) / n;
    let num = 0, dt2 = 0, dq2 = 0;
    for (const r of wxNormal) {
      const dt = r.meanTemp - meanT;
      const dq = r.qty - meanQ;
      num += dt * dq;
      dt2 += dt * dt;
      dq2 += dq * dq;
    }
    if (dt2 > 0 && dq2 > 0) {
      corr = num / Math.sqrt(dt2 * dq2);
      slopePerDeg = num / dt2;
    }
  }

  return {
    sampleCount: openRows.length,
    weatherSampleCount: wxNormal.length,
    baseline,
    bySeason,
    byTemp,
    byDelta,
    byRain,
    byHoliday,
    holidayByStreak,
    holidayByMonth,
    holidayObs,
    byDow,
    corr,
    slopePerDeg,
    meanT,
    series: openRows,
  };
}

function buildLocalRatioGroups(obs, keyFn, orderedKeys, baseline) {
  const buckets = new Map();
  for (const o of obs) {
    const k = keyFn(o);
    if (!k) continue;
    if (!buckets.has(k)) buckets.set(k, { ratios: [], qtys: [] });
    const b = buckets.get(k);
    b.ratios.push(o.absRatio);
    b.qtys.push(o.qty);
  }
  const keys = orderedKeys.filter((k) => buckets.has(k));
  return keys.map((k) => {
    const b = buckets.get(k);
    const medR = median(b.ratios);
    const avgQty = b.qtys.reduce((a, c) => a + c, 0) / b.qtys.length;
    return {
      label: k,
      count: b.ratios.length,
      avg: avgQty,
      ratio: medR,
      pct: (medR - 1) * 100,
    };
  });
}

/**
 * 향후 N일(기본 14일) 예상 출고량 예측기
 * - 평상일: 최근 평상일 기준 × 요일계수 × 실시간 날씨(기온·전일급변·비/눈)
 * - 공휴일(설·추석 제외): 주말포함 연속휴일수(1일/2일/3일/4일+) + 몇월 공휴일 잔차 보정 (근접 평상일 대비 중앙값, LOO 검증 MAE -19%)
 *   ※ D-1 / 당일 / 연휴중(일) / D+1 은 휴일이 평상시 요일 리듬을 대체하므로 요일 중복곱 방지!
 * - 명절(설날/추석): 설날·추석 전용 근접 평상일 대비 중앙값
 */
export function forecastOutbound(state, target, refDate, forecastMap = {}, horizon = 14, opts = {}) {
  const analysis = analyzeOutbound(state, target, { ...opts, upToDate: refDate });
  const recentRows = analysis.series.slice(-42).filter((r) => r.holiday.type === "normal");
  const recentBase =
    recentRows.length >= 5
      ? recentRows.reduce((a, b) => a + b.qty, 0) / recentRows.length
      : analysis.baseline;

  const recentWx = recentRows.filter((r) => r.meanTemp !== null);
  const recentMeanT = recentWx.length
    ? recentWx.reduce((a, b) => a + b.meanTemp, 0) / recentWx.length
    : analysis.meanT;

  // Day-of-week factor (Saturday = 0)
  const dowFactor = {};
  for (let d = 0; d < 7; d++) {
    const sub = recentRows.filter((r) => r.dow === d);
    const allSub = analysis.series.filter((r) => r.dow === d && r.holiday.type === "normal");
    const use = sub.length >= 3 ? sub : allSub;
    if (d === 6) {
      dowFactor[d] = 0;
    } else if (use.length >= 3 && recentBase > 0) {
      const avg = use.reduce((a, b) => a + b.qty, 0) / use.length;
      const refB = sub.length >= 3 ? recentBase : analysis.baseline;
      dowFactor[d] = Math.max(0.05, Math.min(2.2, avg / (refB || 1)));
    } else {
      dowFactor[d] = 1;
    }
  }

  // Sharp hierarchical holiday model using local-baseline-normalized median ratios
  const allHolObs = analysis.holidayObs || [];
  const pubObs = allHolObs.filter((o) => o.holiday.type === "public");
  const OVERRIDE_DOW_PHASES = new Set(["D-1", "당일", "연휴중(일)", "D+1"]);

  const computeHolidayEffect = (ctx, dow) => {
    if (ctx.type === "normal") {
      return { overrideDow: false, factor: 1, streakFactor: 1, monthAdj: 1, note: "" };
    }

    const phase = ctx.phase;
    const overrideDow = OVERRIDE_DOW_PHASES.has(phase);
    const rKey = overrideDow ? "absRatio" : "dowRatio";

    // 설날 / 추석 전용 (블록 기준 근접 평상일 대비 중앙값)
    if (ctx.type === "seollal" || ctx.type === "chuseok") {
      const exactVals = allHolObs
        .filter((o) => o.holiday.type === ctx.type && o.holiday.phase === phase)
        .map((o) => o[rKey]);
      const myeongVals = allHolObs
        .filter((o) => (o.holiday.type === "seollal" || o.holiday.type === "chuseok") && o.holiday.phase === phase)
        .map((o) => o[rKey]);
      let f;
      if (exactVals.length >= 1) {
        const medExact = median(exactVals);
        const fallback = myeongVals.length ? median(myeongVals) : 1;
        const w = exactVals.length / (exactVals.length + 1.5);
        f = fallback * (1 - w) + medExact * w;
      } else if (myeongVals.length >= 1) {
        f = median(myeongVals);
      } else {
        f = phase === "당일" ? 0.1 : phase === "D-1" ? 1.8 : phase === "D-2" ? 1.4 : phase === "D+1" ? 0.9 : 1;
      }
      f = Math.max(0.03, Math.min(2.8, f));
      const lbl = ctx.type === "seollal" ? "설날" : "추석";
      return {
        overrideDow,
        factor: f,
        streakFactor: f,
        monthAdj: 1,
        note: `${lbl} ${ctx.streakLen}일연휴 ${phase} ×${f.toFixed(2)}`,
      };
    }

    // 일반 공휴일: 1) 전체 공휴일 phase 중앙값 -> 2) 연속휴일수(k=2) -> 3) 월별 잔차 보정(k=6)
    const phaseVals = pubObs.filter((o) => o.holiday.phase === phase).map((o) => o[rKey]);
    const phaseBase = phaseVals.length
      ? median(phaseVals)
      : phase === "당일"
        ? 0.5
        : phase === "D-1"
          ? 1.5
          : phase === "연휴중(일)"
            ? 0.6
            : phase === "D+1"
              ? 0.9
              : 1.0;

    const sbVals = pubObs
      .filter((o) => o.holiday.phase === phase && o.holiday.streakBucket === ctx.streakBucket)
      .map((o) => o[rKey]);
    const wSb = sbVals.length / (sbVals.length + 2.0);
    const streakFactor = phaseBase * (1 - wSb) + (sbVals.length ? median(sbVals) : phaseBase) * wSb;

    // Month-specific residual relative to each observation's own streak bucket (prevents double counting!)
    const mRes = [];
    for (const o of pubObs) {
      if (o.holiday.phase === phase && o.holiday.holMonth === ctx.holMonth) {
        const oSbVals = pubObs
          .filter((x) => x.holiday.phase === phase && x.holiday.streakBucket === o.holiday.streakBucket)
          .map((x) => x[rKey]);
        const oSbMed = oSbVals.length ? median(oSbVals) : phaseBase;
        mRes.push(o[rKey] / Math.max(0.25, oSbMed));
      }
    }
    const wM = mRes.length / (mRes.length + 6.0);
    const rawMAdj = mRes.length ? median(mRes) : 1.0;
    const monthAdj = Math.max(0.75, Math.min(1.3, 1.0 + (rawMAdj - 1.0) * wM));

    const factor = Math.max(0.05, Math.min(2.6, streakFactor * monthAdj));
    const parts = [`${ctx.streakBucket} ${phase} ×${streakFactor.toFixed(2)}`];
    if (Math.abs(monthAdj - 1) >= 0.02) {
      parts.push(`${ctx.holMonth}월보정 ×${monthAdj.toFixed(2)}`);
    }
    return {
      overrideDow,
      factor,
      streakFactor,
      monthAdj,
      note: parts.join(" · "),
    };
  };

  // Weather factors
  const useWeather = opts.useWeather !== false;
  const corrStrength = analysis.corr !== null ? Math.min(1, Math.abs(analysis.corr) / 0.5) : 0;

  const rainMap = new Map(analysis.byRain.map((g) => [g.label, g]));
  const clearAvg = rainMap.get("맑음/무강수 (<1mm)")?.avg || analysis.baseline;
  const getRainFactor = (rain, code, pop) => {
    if (!useWeather || clearAvg <= 0) return 1;
    const isSnow = (code >= 71 && code <= 77) || (code >= 85 && code <= 86);
    const isWetCode = code >= 51 && code <= 99;
    let bucketKey = null;
    if (rain >= 10) bucketKey = "강수 많음 (≥10mm)";
    else if (rain >= 1 || (isWetCode && (pop == null || pop >= 50))) bucketKey = "비/눈 (1~10mm)";
    if (!bucketKey) return 1;
    const b = rainMap.get(bucketKey);
    if (!b || b.count < 3) return isSnow ? 1.04 : 1;
    const rawRatio = b.avg / clearAvg;
    const w = Math.min(1, b.count / 8) * 0.7;
    const probWeight = pop != null ? Math.max(0.35, Math.min(1, pop / 100)) : 1;
    return Math.max(0.8, Math.min(1.25, 1 + (rawRatio - 1) * w * probWeight));
  };

  const deltaMap = new Map(analysis.byDelta.map((g) => [g.label, g]));
  const flatAvg = deltaMap.get("유지 (-2~+2°C)")?.avg || analysis.baseline;
  const getDeltaFactor = (delta) => {
    if (!useWeather || delta === null || flatAvg <= 0) return 1;
    if (Math.abs(delta) < 2) return 1;
    const b = deltaMap.get(tempDeltaBandOf(delta));
    if (!b || b.count < 4) return 1;
    const rawRatio = b.avg / flatAvg;
    const w = Math.min(1, b.count / 10) * 0.6;
    return Math.max(0.85, Math.min(1.2, 1 + (rawRatio - 1) * w));
  };

  const days = [];
  for (let i = 1; i <= horizon; i++) {
    const iso = addDays(refDate, i);
    const dow = weekdayOf(iso);
    const ctx = getHolidayContext(iso);
    const wx = forecastMap[iso] || state.weather?.[iso] || null;
    const prevIso = addDays(iso, -1);
    const prevWx = forecastMap[prevIso] || state.weather?.[prevIso] || null;
    const temp = wx ? wx[0] : null;
    const tMin = wx ? wx[1] : null;
    const tMax = wx ? wx[2] : null;
    const rain = wx ? (wx[3] ?? 0) : null;
    const code = wx ? wx[4] : null;
    const pop = wx && wx.length >= 6 ? wx[5] : null;
    const deltaTemp = temp !== null && prevWx ? Math.round((temp - prevWx[0]) * 10) / 10 : null;
    const isLiveForecast = Boolean(forecastMap[iso]);

    const df = dowFactor[dow] ?? 1;
    const holEff = dow === 6 ? { overrideDow: false, factor: 0, streakFactor: 0, monthAdj: 1, note: "" } : computeHolidayEffect(ctx, dow);
    const hf = holEff.factor;

    let tf = 1;
    if (useWeather && temp !== null && recentMeanT !== null && analysis.baseline > 0 && corrStrength > 0.2) {
      const deltaQty = analysis.slopePerDeg * (temp - recentMeanT) * corrStrength * 0.75;
      tf = Math.max(0.7, Math.min(1.4, 1 + deltaQty / analysis.baseline));
    }
    const dtf = getDeltaFactor(deltaTemp);
    const rf = getRainFactor(rain ?? 0, code ?? 0, pop);

    // Holiday core phases (D-1/당일/연휴중/D+1) replace normal DOW multiplier to avoid double-counting Friday
    const calendarMult = dow === 6 ? 0 : holEff.overrideDow ? hf : df * hf;
    const basePredicted = dow === 6 ? 0 : Math.max(0, recentBase * calendarMult);
    const weatherFactor = tf * dtf * rf;
    const predicted = dow === 6 ? 0 : Math.max(0, basePredicted * weatherFactor);
    const weatherDelta = predicted - basePredicted;

    const reasons = [];
    if (dow === 6) {
      reasons.push("토요일 휴무");
    } else {
      if (!holEff.overrideDow && Math.abs(df - 1) >= 0.15) reasons.push(`요일 ×${df.toFixed(2)}`);
      if (holEff.note) reasons.push(holEff.note);
      if (useWeather) {
        if (Math.abs(tf - 1) >= 0.02) reasons.push(`기온(${temp}°C) ×${tf.toFixed(2)}`);
        if (Math.abs(dtf - 1) >= 0.02 && deltaTemp !== null) {
          reasons.push(`전일대비(${deltaTemp > 0 ? "+" : ""}${deltaTemp}°C) ×${dtf.toFixed(2)}`);
        }
        if (Math.abs(rf - 1) >= 0.02) {
          reasons.push(`${weatherLabel(code) || "강수"}(${rain}mm) ×${rf.toFixed(2)}`);
        }
      }
      if (useWeather && !wx) reasons.push("예보 범위 외(추세만)");
    }

    days.push({
      date: iso,
      dow,
      temp,
      tMin,
      tMax,
      rain,
      code,
      pop,
      deltaTemp,
      isLiveForecast,
      holiday: ctx,
      basePredicted,
      predicted,
      weatherDelta,
      weatherFactor,
      df: holEff.overrideDow ? 1 : df,
      tf,
      dtf,
      rf,
      hf,
      holEff,
      reasons,
    });
  }

  return { recentBase, recentMeanT, analysis, days };
}
