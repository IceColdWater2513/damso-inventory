/**
 * Open-Meteo 무료 API(키 불필요, CORS 지원) 기반 과거·예보 기온 수집 +
 * 계절별 / 기온구간별 / 기온변화별 / 공휴일별 / 명절종류별 출고량 증감 분석 & 수요예측
 */

import {
  KR_HOLIDAYS,
  addDays,
  daysInMonth,
  isoFromMonthDay,
  monthKeyFromIso,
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
    // Compact array: [mean, min, max, rain, code, pop?] (5-elem history stays compatible)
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

/** 날짜의 공휴일/명절 컨텍스트 (D-3 ~ D+2 포함) */
export function getHolidayContext(iso) {
  if (KR_HOLIDAYS[iso]) {
    const h = KR_HOLIDAYS[iso];
    return {
      group: h.type === "seollal" ? "설날 당일/연휴" : h.type === "chuseok" ? "추석 당일/연휴" : "공휴일 당일",
      detail: h.name,
      type: h.type,
      offset: 0,
    };
  }
  // Check upcoming holidays D-1, D-2, D-3 (highest priority: major holiday > public)
  for (let delta = 1; delta <= 3; delta++) {
    const f = KR_HOLIDAYS[addDays(iso, delta)];
    if (!f) continue;
    // Only tag as pre-holiday if it's the start of a holiday stretch
    if (f.type === "seollal" || f.type === "chuseok") {
      const label = f.type === "seollal" ? "설날" : "추석";
      return {
        group: `${label} 전 (D-${delta})`,
        detail: `${f.name} D-${delta}`,
        type: f.type,
        offset: -delta,
      };
    }
    if (delta <= 2) {
      return {
        group: `공휴일 전 (D-${delta})`,
        detail: `${f.name} D-${delta}`,
        type: f.type,
        offset: -delta,
      };
    }
  }
  // Check after holiday D+1, D+2
  for (let delta = 1; delta <= 2; delta++) {
    const p = KR_HOLIDAYS[addDays(iso, -delta)];
    if (!p) continue;
    if (p.type === "seollal" || p.type === "chuseok") {
      const label = p.type === "seollal" ? "설날" : "추석";
      return {
        group: `${label} 후 (D+${delta})`,
        detail: `${p.name} D+${delta}`,
        type: p.type,
        offset: delta,
      };
    }
    if (delta === 1) {
      return {
        group: "공휴일 직후 (D+1)",
        detail: `${p.name} D+1`,
        type: p.type,
        offset: 1,
      };
    }
  }
  return { group: "평상일", detail: "", type: "normal", offset: null };
}

/**
 * 선택한 품목(또는 'ALL' 전체 활성합 / 'CAT:분류명')의 일별 출고량 시계열 구축.
 * 토요일(휴무, 출고 0)과 출고 미입력일은 분석에서 별도 구분.
 */
export function buildOutboundSeries(state, target = "ALL", { includeAdd = false, upToDate = null } = {}) {
  const active = state.products.filter((p) => p.active);
  let targetProds;
  if (target === "ALL") {
    targetProds = active;
  } else if (target.startsWith("CAT:")) {
    const cat = target.slice(4);
    targetProds = active.filter((p) => p.category === cat);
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
      // Skip future/unentered weekdays (keep Saturday as 0 only if needed, exclude from active-day baseline)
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

/** 종합 분석 결과 + Pearson 상관계수(기온 vs 출고량) */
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

  const byHoliday = summarizeGroups(
    openRows,
    (r) => r.holiday.group,
    [
      "평상일",
      "공휴일 전 (D-2)",
      "공휴일 전 (D-1)",
      "공휴일 당일",
      "공휴일 직후 (D+1)",
      "설날 전 (D-3)",
      "설날 전 (D-2)",
      "설날 전 (D-1)",
      "설날 당일/연휴",
      "설날 후 (D+1)",
      "설날 후 (D+2)",
      "추석 전 (D-3)",
      "추석 전 (D-2)",
      "추석 전 (D-1)",
      "추석 당일/연휴",
      "추석 후 (D+1)",
      "추석 후 (D+2)",
    ],
    baseline
  );

  const dowNames = ["일", "월", "화", "수", "목", "금", "토"];
  const byDow = summarizeGroups(
    allRows.filter((r) => r.anyEntered && r.holiday.type === "normal"),
    (r) => dowNames[r.dow],
    ["일", "월", "화", "수", "목", "금", "토"],
    baseline
  );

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
    byDow,
    corr,
    slopePerDeg,
    meanT,
    series: openRows,
  };
}

/**
 * 향후 N일(기본 14일) 예상 출고량 예측기
 * 조합: 최근 4주 평상일 기준선 × 요일 계수 × 기온 탄력성(예보 vs 최근 평균기온) × 공휴일/명절 계수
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

  // Day-of-week factor (clamped 0.2..2.2, Saturday = 0 unless actual data shows otherwise)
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

  // Holiday factor from historical groups (shrink slightly toward 1.0 when sample is tiny)
  const holMap = new Map(analysis.byHoliday.map((g) => [g.label, g]));
  const getHolFactor = (ctx) => {
    if (ctx.type === "normal") return 1;
    const exact = holMap.get(ctx.group);
    if (exact && exact.count >= 1 && analysis.baseline > 0) {
      const raw = exact.avg / analysis.baseline;
      const w = Math.min(1, exact.count / 3);
      return Math.max(0, Math.min(2.6, 1 + (raw - 1) * w));
    }
    // Fallback for 설날/추석 using public holiday pattern if unseen
    if (ctx.offset === 0) return 0.15;
    if (ctx.offset === -1) return 1.35;
    if (ctx.offset === -2) return 1.25;
    if (ctx.offset === 1) return 1.15;
    return 1;
  };

  // Temperature elasticity (dampened by |corr| so weak correlations don't add noise)
  const useWeather = opts.useWeather !== false;
  const corrStrength = analysis.corr !== null ? Math.min(1, Math.abs(analysis.corr) / 0.5) : 0;

  // Precipitation factor map relative to clear/dry days (reduces seasonal confounding)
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
    if (!b || b.count < 3) {
      // Tiny-sample fallback: gentle empirical bump on snow/rain when no history exists
      return isSnow ? 1.04 : 1;
    }
    const rawRatio = b.avg / clearAvg;
    const w = Math.min(1, b.count / 8) * 0.7;
    const probWeight = pop != null ? Math.max(0.35, Math.min(1, pop / 100)) : 1;
    return Math.max(0.8, Math.min(1.25, 1 + (rawRatio - 1) * w * probWeight));
  };

  // Day-over-day temperature delta factor (e.g., sudden cold snap)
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
    let tf = 1;
    if (useWeather && temp !== null && recentMeanT !== null && analysis.baseline > 0 && corrStrength > 0.2) {
      const deltaQty = analysis.slopePerDeg * (temp - recentMeanT) * corrStrength * 0.75;
      tf = Math.max(0.7, Math.min(1.4, 1 + deltaQty / analysis.baseline));
    }
    const dtf = getDeltaFactor(deltaTemp);
    const rf = getRainFactor(rain ?? 0, code ?? 0, pop);
    const hf = dow === 6 ? 0 : getHolFactor(ctx);
    const basePredicted = dow === 6 ? 0 : Math.max(0, recentBase * df * hf);
    const weatherFactor = tf * dtf * rf;
    const predicted = dow === 6 ? 0 : Math.max(0, basePredicted * weatherFactor);
    const weatherDelta = predicted - basePredicted;

    const reasons = [];
    if (dow === 6) reasons.push("토요일 휴무");
    else {
      if (Math.abs(df - 1) >= 0.15) reasons.push(`요일 ×${df.toFixed(2)}`);
      if (useWeather) {
        if (Math.abs(tf - 1) >= 0.02) reasons.push(`기온(${temp}°C) ×${tf.toFixed(2)}`);
        if (Math.abs(dtf - 1) >= 0.02 && deltaTemp !== null) {
          reasons.push(`전일대비(${deltaTemp > 0 ? "+" : ""}${deltaTemp}°C) ×${dtf.toFixed(2)}`);
        }
        if (Math.abs(rf - 1) >= 0.02) {
          reasons.push(`${weatherLabel(code) || "강수"}(${rain}mm) ×${rf.toFixed(2)}`);
        }
      }
      if (ctx.type !== "normal") reasons.push(`${ctx.group} ×${hf.toFixed(2)}`);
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
      df,
      tf,
      dtf,
      rf,
      hf,
      reasons,
    });
  }

  return { recentBase, recentMeanT, analysis, days };
}
