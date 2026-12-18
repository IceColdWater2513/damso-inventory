/** 기온·계절·기온변화·공휴일·명절별 출고량 분석 + 향후 14일 예상 출고량 예측 */

import {
  WEATHER_PRESETS,
  escapeHtml,
  fmtDec,
  fmtNum,
  weekdayKo,
  addDays,
  todayIso,
} from "./config.js";
import { store } from "./store.js";
import { computeAllLedgers, getStockSnapshot } from "./calc.js";
import {
  analyzeOutbound,
  fetchWeatherForecast,
  fetchWeatherHistory,
  forecastOutbound,
  weatherIcon,
  weatherLabel,
} from "./weather.js";

const FORECAST_TTL_MS = 30 * 60 * 1000; // 30분마다 실시간 일기예보 자동 갱신

const ui = {
  target: "ALL", // "ALL" | "CAT:..." | pid
  yearFilter: "ALL", // "ALL" | "2026" | "2025" | "2024"
  horizon: 14,
  includeAdd: false,
  useWeather: true,
  forecastMap: {},
  forecastFetchedAt: "",
  forecastFetchedMs: 0,
  forecastRegionKey: "",
  lastFailMs: 0,
  busy: false,
  lastError: "",
};

const _charts = [];
function destroyCharts() {
  while (_charts.length) {
    try {
      _charts.pop().destroy();
    } catch {}
  }
}

export function setAnalyticsTarget(pid) {
  ui.target = pid || "ALL";
}

export async function refreshWeatherData({ includeFullHistory = false, silent = false } = {}, container = null, ctx = null) {
  if (ui.busy) return;
  const s = store.state.settings;
  const lat = s.weatherLat;
  const lon = s.weatherLon;
  const regionKey = `${lat},${lon}`;
  const realToday = todayIso();

  ui.busy = true;
  ui.lastError = "";
  if (container && ctx) renderAnalytics(container, ctx, { skipAutoFetch: true });

  try {
    const monthKeys = Object.keys(store.state.months).sort();
    const firstYear = monthKeys.length ? monthKeys[0].slice(0, 4) : realToday.slice(0, 4);
    const histStart = `${firstYear}-01-01`;
    const histEnd = addDays(realToday, -2);

    const wxKeys = Object.keys(store.state.weather || {}).sort();
    const latestWx = wxKeys.length ? wxKeys[wxKeys.length - 1] : "";
    const earliestWx = wxKeys.length ? wxKeys[0] : "";
    const needsArchive =
      includeFullHistory ||
      !wxKeys.length ||
      earliestWx > `${firstYear}-01-05` ||
      (latestWx && latestWx < addDays(realToday, -6));

    const archiveFrom = !wxKeys.length || includeFullHistory || earliestWx > `${firstYear}-01-05`
      ? histStart
      : addDays(latestWx, 1);

    const [hist, fcData] = await Promise.all([
      needsArchive && archiveFrom <= histEnd ? fetchWeatherHistory(lat, lon, archiveFrom, histEnd) : Promise.resolve({}),
      fetchWeatherForecast(lat, lon, 16),
    ]);

    const merged = { ...(store.state.weather || {}) };
    const touchedYears = new Set();
    let addedPast = 0;

    for (const [dk, val] of Object.entries(hist)) {
      merged[dk] = val;
      touchedYears.add(dk.slice(0, 4));
      addedPast++;
    }
    for (const [dk, val] of Object.entries(fcData)) {
      if (dk <= realToday) {
        const prev = merged[dk];
        const next5 = val.slice(0, 5);
        if (!prev || JSON.stringify(prev.slice(0, 5)) !== JSON.stringify(next5)) {
          merged[dk] = next5;
          touchedYears.add(dk.slice(0, 4));
          addedPast++;
        }
      }
    }

    ui.forecastMap = fcData;
    ui.forecastFetchedAt = new Date().toTimeString().slice(0, 5);
    ui.forecastFetchedMs = Date.now();
    ui.forecastRegionKey = regionKey;
    ui.lastFailMs = 0;

    if (touchedYears.size > 0) {
      store.state.weather = merged;
      touchedYears.forEach((y) => store.markWeatherYearDirty(y));
      await store.saveNow();
      store.emit("weather");
    }

    if (!silent && ctx) {
      const fcDays = Object.keys(fcData).filter((d) => d > realToday).length;
      ctx.toast(`실시간 예보 ${fcDays}일 갱신 완료${addedPast ? ` (과거 기온 ${addedPast}일 업데이트)` : ""}!`, "ok");
    }
  } catch (err) {
    ui.lastError = err.message || "일기예보 불러오기 실패";
    ui.lastFailMs = Date.now();
    if (!silent && ctx) ctx.toast(`기온/예보 불러오기 실패: ${ui.lastError}`, "err");
  } finally {
    ui.busy = false;
    if (container && ctx) renderAnalytics(container, ctx, { skipAutoFetch: true });
  }
}

export function renderAnalytics(container, ctx, { skipAutoFetch = false } = {}) {
  destroyCharts();
  const state = store.state;
  if (!state.products.length) {
    container.innerHTML = `<div class="container"><div class="card" style="text-align:center;padding:36px;">데이터를 먼저 불러오면 기온·명절 출고량 분석을 이용할 수 있습니다.</div></div>`;
    return;
  }

  const refDate = store.getReferenceDate();
  const s = state.settings;
  const regionKey = `${s.weatherLat},${s.weatherLon}`;
  const isForecastStale =
    !Object.keys(ui.forecastMap).length ||
    ui.forecastRegionKey !== regionKey ||
    Date.now() - ui.forecastFetchedMs > FORECAST_TTL_MS;

  const canRetry = Date.now() - ui.lastFailMs > 60 * 1000;
  if (!skipAutoFetch && !ui.busy && isForecastStale && canRetry) {
    // Trigger automatic live forecast fetch without blocking initial paint
    queueMicrotask(() => refreshWeatherData({ includeFullHistory: false, silent: true }, container, ctx));
  }
  const categories = [...new Set(state.products.map((p) => p.category || "기타"))];
  const suppliers = [...new Set(state.products.map((p) => (p.supplier || "").trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, "ko")
  );
  const wxKeys = Object.keys(state.weather || {}).sort();
  const wxCount = wxKeys.length;
  const wxSpan = wxCount ? `${wxKeys[0]} ~ ${wxKeys[wxKeys.length - 1]}` : "없음";

  const ledgers = computeAllLedgers(state);
  const snapshot = getStockSnapshot(state, ledgers, refDate);
  const availYears = [...new Set(Object.keys(state.months).map((m) => m.slice(0, 4)))].sort().reverse();
  if (ui.yearFilter !== "ALL" && !availYears.includes(ui.yearFilter)) ui.yearFilter = "ALL";

  // Build filtered state view if a specific year is selected (forecast still uses full state up to refDate)
  const analysisState =
    ui.yearFilter === "ALL"
      ? state
      : {
          ...state,
          months: Object.fromEntries(
            Object.entries(state.months).filter(([mk]) => mk.startsWith(ui.yearFilter + "."))
          ),
        };
  const fc = forecastOutbound(state, ui.target, refDate, ui.forecastMap, ui.horizon, {
    includeAdd: ui.includeAdd,
    useWeather: ui.useWeather,
  });
  const an =
    ui.yearFilter === "ALL"
      ? fc.analysis
      : analyzeOutbound(analysisState, ui.target, { includeAdd: ui.includeAdd, upToDate: refDate });

  // Compute target's starting stock & scheduled inbound if single product selected
  const isSingle = !ui.target.startsWith("CAT:") && ui.target !== "ALL";
  const singleProd = isSingle ? state.products.find((p) => p.id === ui.target) : null;
  const singleSnap = isSingle ? snapshot[ui.target] : null;
  let simStock = singleSnap ? singleSnap.asOfStock : null;
  const futureInByDate = {};
  if (singleSnap) {
    for (const fi of singleSnap.futureItems) {
      futureInByDate[fi.date] = (futureInByDate[fi.date] || 0) + fi.qty;
    }
  }
  let stockoutDate = null;
  const simRows = fc.days.map((d) => {
    let endStk = null;
    const inQ = futureInByDate[d.date] || 0;
    if (simStock !== null) {
      simStock = simStock + inQ - d.predicted;
      endStk = simStock;
      if (endStk <= 0 && !stockoutDate) stockoutDate = d.date;
    }
    return { ...d, inQ, endStk };
  });
  const totalPred = fc.days.reduce((a, b) => a + b.predicted, 0);
  const totalBasePred = fc.days.reduce((a, b) => a + b.basePredicted, 0);
  const totalWxDelta = totalPred - totalBasePred;
  const totalWxPct = totalBasePred > 0 ? (totalWxDelta / totalBasePred) * 100 : 0;
  const liveDaysCount = fc.days.filter((d) => d.isLiveForecast).length;

  const corrLabel =
    an.corr === null
      ? "기온 데이터 부족"
      : `${an.corr >= 0 ? "+" : ""}${an.corr.toFixed(2)} (${
          Math.abs(an.corr) >= 0.45 ? "강한" : Math.abs(an.corr) >= 0.25 ? "중간" : "약한"
        } ${an.corr < 0 ? "음(-)의 상관 · 추울수록 ↑" : "양(+)의 상관 · 더울수록 ↑"})`;

  container.innerHTML = `
    <div class="container">
      <!-- 기온 데이터 수집 바 -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">
            🌤️ 실시간 일기예보 & 과거 기온 (${escapeHtml(s.weatherRegion || "서울")})
            ${
              ui.busy
                ? `<span class="badge badge-warn">🔄 실시간 예보 갱신 중...</span>`
                : ui.forecastFetchedAt
                  ? `<span class="badge badge-ok">● 실시간 자동 반영 (${ui.forecastFetchedAt} 기준 · 30분 주기)</span>`
                  : ui.lastError
                    ? `<span class="badge badge-danger">⚠ 갱신 실패</span>`
                    : `<span class="badge badge-idle">대기 중</span>`
            }
          </h3>
          <div class="toolbar">
            <select id="aRegion" class="input-sm">
              ${WEATHER_PRESETS.map(
                (r) =>
                  `<option value="${r.lat},${r.lon},${escapeHtml(r.label)}" ${r.label === s.weatherRegion ? "selected" : ""}>${escapeHtml(r.label)}</option>`
              ).join("")}
            </select>
            <button class="btn btn-sm btn-primary" id="aFetchWx" ${ui.busy ? "disabled" : ""}>
              ${ui.busy ? "수집 중..." : "🔄 예보 새로고침"}
            </button>
            <button class="btn btn-sm" id="aFetchFullWx" ${ui.busy ? "disabled" : ""} title="2024·2025년 엑셀을 새로 넣었거나 지역을 바꿨을 때 전체 과거 기온을 다시 받습니다">
              전체 과거 기온 다시 받기
            </button>
          </div>
        </div>
        <div style="font-size:12.5px;color:var(--muted);display:flex;flex-wrap:wrap;gap:14px;">
          <span>저장된 과거 기온: <strong>${wxCount}일</strong> (${wxSpan})</span>
          <span>실시간 16일 예보: <strong>${liveDaysCount}일</strong> 반영됨${ui.forecastFetchedAt ? ` (${ui.forecastFetchedAt})` : ""}</span>
          <span>출처: Open-Meteo (무료 · API 키 불필요 · 탭 진입 시 자동 갱신)</span>
          ${ui.lastError ? `<span style="color:#dc2626;">오류: ${escapeHtml(ui.lastError)}</span>` : ""}
        </div>
      </div>

      ${
        !wxCount && !ui.busy
          ? `<div class="banner banner-info">
              <div><strong>아직 과거 기온 데이터가 저장되지 않았습니다.</strong> 위 <b>[전체 과거 기온 다시 받기]</b>를 누르면 일별 평균·최저·최고기온과 강수량, 그리고 향후 16일 실시간 예보를 가져옵니다.</div>
            </div>`
          : ""
      }

      <!-- 분석 대상 선택 바 -->
      <div class="card">
        <div class="toolbar">
          <label class="field-inline">
            분석 대상
            <select id="aTarget" class="input-sm" style="min-width:220px;font-weight:700;">
              <option value="ALL" ${ui.target === "ALL" ? "selected" : ""}>전체 활성 품목 합계</option>
              <optgroup label="분류별 합계">
                ${categories
                  .map(
                    (c) =>
                      `<option value="CAT:${escapeHtml(c)}" ${ui.target === "CAT:" + c ? "selected" : ""}>[분류] ${escapeHtml(c)}</option>`
                  )
                  .join("")}
              </optgroup>
              ${
                suppliers.length
                  ? `<optgroup label="납품업체별 합계">
                      ${suppliers
                        .map(
                          (sup) =>
                            `<option value="SUP:${escapeHtml(sup)}" ${ui.target === "SUP:" + sup ? "selected" : ""}>[업체] ${escapeHtml(sup)}</option>`
                        )
                        .join("")}
                    </optgroup>`
                  : ""
              }
              <optgroup label="개별 품목">
                ${state.products
                  .map(
                    (p) =>
                      `<option value="${p.id}" ${ui.target === p.id ? "selected" : ""}>${escapeHtml(p.name)}${p.active ? "" : " (중단)"}</option>`
                  )
                  .join("")}
              </optgroup>
            </select>
          </label>
          <label class="field-inline">
            분석 연도
            <select id="aYear" class="input-sm">
              <option value="ALL" ${ui.yearFilter === "ALL" ? "selected" : ""}>전체 연도 (${availYears.length}개년)</option>
              ${availYears.map((y) => `<option value="${y}" ${ui.yearFilter === y ? "selected" : ""}>${y}년만</option>`).join("")}
            </select>
          </label>
          <label class="field-inline">
            예측 기간
            <select id="aHorizon" class="input-sm">
              <option value="7" ${ui.horizon === 7 ? "selected" : ""}>향후 7일</option>
              <option value="14" ${ui.horizon === 14 ? "selected" : ""}>향후 14일</option>
              <option value="21" ${ui.horizon === 21 ? "selected" : ""}>향후 21일</option>
            </select>
          </label>
          <label class="field-inline" style="cursor:pointer;">
            <input type="checkbox" id="aUseWx" ${ui.useWeather ? "checked" : ""} />
            실시간 날씨 반영 (기온·급변·비/눈)
          </label>
          <label class="field-inline" style="cursor:pointer;">
            <input type="checkbox" id="aIncAdd" ${ui.includeAdd ? "checked" : ""} />
            추가열 포함
          </label>
          <span style="margin-left:auto;font-size:12px;color:var(--muted);">
            표본: <strong>${an.sampleCount}일</strong> · 평상일 일평균: <strong>${fmtDec(an.baseline, 1)}</strong> · 기온 상관: <strong>${corrLabel}</strong>
          </span>
        </div>
      </div>

      <!-- 향후 예상 출고량 & 예상 소진일 -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">
            🔮 향후 ${ui.horizon}일 예상 출고량 ${singleProd ? `— ${escapeHtml(singleProd.name)}` : ""}
            <span class="badge badge-blue">예상 합계 ${fmtDec(totalPred, 0)}</span>
            ${
              ui.useWeather && liveDaysCount > 0 && Math.abs(totalWxPct) >= 0.3
                ? `<span class="badge ${totalWxDelta >= 0 ? "badge-warn" : "badge-idle"}">날씨 영향 ${totalWxDelta >= 0 ? "+" : ""}${fmtDec(totalWxDelta, 0)} (${totalWxPct >= 0 ? "+" : ""}${fmtDec(totalWxPct, 1)}%)</span>`
                : ""
            }
            ${
              isSingle
                ? stockoutDate
                  ? `<span class="badge badge-danger">⚠ 예상 소진일: ${stockoutDate} (${weekdayKo(stockoutDate)})</span>`
                  : `<span class="badge badge-ok">${ui.horizon}일 내 소진 없음</span>`
                : ""
            }
          </h3>
          <span style="font-size:11.5px;color:var(--muted);">최근 평상일 기준(${fmtDec(fc.recentBase, 1)}) × 공휴일(주말포함 연속휴일수·월별보정) / 요일${ui.useWeather ? " × 실시간 날씨(기온·전일급변·강수)" : " (날씨 미반영)"}</span>
        </div>
        <div class="chart-box" style="margin-bottom:12px;">
          <canvas id="chForecast"></canvas>
        </div>
        <div class="table-wrap" style="max-height:290px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>날짜 (D+0)</th>
                <th>일정/명절</th>
                <th class="center">실시간 일기예보</th>
                <th class="num">날씨 영향</th>
                <th class="num">예상 출고</th>
                ${isSingle ? `<th class="num">입고예정</th><th class="num">예상 잔고</th>` : ""}
                <th>적용 근거 (배율)</th>
              </tr>
            </thead>
            <tbody>
              ${simRows
                .map((r) => {
                  const wxPct = r.basePredicted > 0 ? (r.weatherDelta / r.basePredicted) * 100 : 0;
                  const wxImpactHtml =
                    !ui.useWeather || r.dow === 6 || r.temp === null || Math.abs(wxPct) < 0.5
                      ? `<span style="color:#cbd5e1;">-</span>`
                      : `<span class="${r.weatherDelta > 0 ? "pct-up" : "pct-down"}">${r.weatherDelta > 0 ? "+" : ""}${fmtDec(r.weatherDelta, 1)} (${wxPct > 0 ? "+" : ""}${fmtDec(wxPct, 0)}%)</span>`;
                  const popStr = r.pop !== null && r.pop >= 20 ? ` ${r.pop}%` : "";
                  const rainStr = r.rain >= 0.5 ? ` ${fmtDec(r.rain, 1)}mm` : "";
                  const rangeStr = r.tMin !== null && r.tMax !== null ? ` <span style="font-size:10.5px;color:var(--muted);">(${Math.round(r.tMin)}°/${Math.round(r.tMax)}°)</span>` : "";
                  const wxCell =
                    r.temp !== null
                      ? `${weatherIcon(r.code, r.temp)} <span style="font-size:11.5px;">${weatherLabel(r.code)}</span> <strong>${fmtDec(r.temp, 1)}°C</strong>${rangeStr}${popStr || rainStr ? `<span style="color:#0284c7;font-size:11px;">${popStr}${rainStr}</span>` : ""}`
                      : `<span style="color:#cbd5e1;font-size:11px;">${ui.busy ? "조회 중..." : "예보 범위 외"}</span>`;
                  return `<tr class="${r.endStk !== null && r.endStk <= 0 ? "row-danger" : r.holiday.type !== "normal" ? "row-warn" : ""}">
                    <td><strong>${r.date}</strong> (${weekdayKo(r.date)})</td>
                    <td>${r.holiday.detail ? `<span class="badge badge-warn">${escapeHtml(r.holiday.detail)}</span>` : `<span style="color:#94a3b8;">평상일</span>`}</td>
                    <td class="center">${wxCell}</td>
                    <td class="num">${wxImpactHtml}</td>
                    <td class="num"><strong>${fmtDec(r.predicted, 1)}</strong></td>
                    ${
                      isSingle
                        ? `<td class="num">${r.inQ ? `<span style="color:var(--in-color);font-weight:700;">+${fmtNum(r.inQ)}</span>` : "-"}</td>
                           <td class="num" style="font-weight:800;${r.endStk <= 0 ? "color:#dc2626;" : ""}">${fmtDec(r.endStk, 0)}</td>`
                        : ""
                    }
                    <td style="font-size:11.5px;color:var(--muted);">${r.reasons.length ? escapeHtml(r.reasons.join(" · ")) : "기본 추세"}</td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </div>

      <!-- 시계열 (출고량 vs 기온) -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📈 일별 출고량 & 평균기온 추이</h3>
        </div>
        <div class="chart-box-lg"><canvas id="chSeries"></canvas></div>
      </div>

      <!-- 4분할 차트: 계절 / 기온구간 / 기온변화 / 요일 -->
      <div class="chart-grid">
        <div class="card">
          <div class="card-header"><h3 class="card-title">🍂 계절별 평균 출고량 (평상일 기준)</h3></div>
          <div class="chart-box"><canvas id="chSeason"></canvas></div>
          ${renderPctTable(an.bySeason)}
        </div>
        <div class="card">
          <div class="card-header"><h3 class="card-title">🌡️ 기온 구간별 출고량 증감</h3></div>
          <div class="chart-box"><canvas id="chTemp"></canvas></div>
          ${renderPctTable(an.byTemp)}
        </div>
        <div class="card">
          <div class="card-header"><h3 class="card-title">↕️ 전일 대비 기온변화별 증감</h3></div>
          <div class="chart-box"><canvas id="chDelta"></canvas></div>
          ${renderPctTable(an.byDelta)}
        </div>
        <div class="card">
          <div class="card-header"><h3 class="card-title">📅 요일별 · 강수별 출고량</h3></div>
          <div class="chart-box"><canvas id="chDow"></canvas></div>
          ${renderPctTable(an.byRain)}
        </div>
      </div>

      <!-- 공휴일 정밀 분석: 연속 휴일 수별 & 월별 공휴일 -->
      <div class="chart-grid">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">🗓️ 연속 휴일 수별 공휴일 증감 (주말 포함 · 설/추석 제외)</h3>
          </div>
          <div class="chart-box"><canvas id="chHolStreak"></canvas></div>
          ${renderHolidayMatrixTable(an.holidayByStreak)}
        </div>
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">📆 몇 월 공휴일별 증감 (설/추석 제외 · 근접 평상일 대비)</h3>
          </div>
          <div class="chart-box"><canvas id="chHolMonth"></canvas></div>
          ${renderHolidayMatrixTable(an.holidayByMonth)}
        </div>
      </div>

      <!-- 공휴일 · 명절종류별 증감 -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">🎏 명절(설날 vs 추석) · 연속휴일별 상세 패턴 (근접 평상일 중앙값 대비)</h3>
        </div>
        <div class="chart-box-lg"><canvas id="chHoliday"></canvas></div>
        ${renderPctTable(an.byHoliday)}
      </div>
    </div>
  `;

  // Bind controls
  container.querySelector("#aRegion").addEventListener("change", (e) => {
    const [lat, lon, label] = e.target.value.split(",");
    ui.lastFailMs = 0;
    ui.forecastFetchedMs = 0;
    store.updateSettings({ weatherLat: Number(lat), weatherLon: Number(lon), weatherRegion: label });
  });
  container.querySelector("#aTarget").addEventListener("change", (e) => {
    ui.target = e.target.value;
    renderAnalytics(container, ctx, { skipAutoFetch: true });
  });
  container.querySelector("#aYear")?.addEventListener("change", (e) => {
    ui.yearFilter = e.target.value;
    renderAnalytics(container, ctx, { skipAutoFetch: true });
  });
  container.querySelector("#aHorizon").addEventListener("change", (e) => {
    ui.horizon = Number(e.target.value);
    renderAnalytics(container, ctx, { skipAutoFetch: true });
  });
  container.querySelector("#aUseWx")?.addEventListener("change", (e) => {
    ui.useWeather = e.target.checked;
    renderAnalytics(container, ctx, { skipAutoFetch: true });
  });
  container.querySelector("#aIncAdd").addEventListener("change", (e) => {
    ui.includeAdd = e.target.checked;
    renderAnalytics(container, ctx, { skipAutoFetch: true });
  });
  container.querySelector("#aFetchWx").addEventListener("click", () => {
    refreshWeatherData({ includeFullHistory: false, silent: false }, container, ctx);
  });
  container.querySelector("#aFetchFullWx")?.addEventListener("click", () => {
    refreshWeatherData({ includeFullHistory: true, silent: false }, container, ctx);
  });

  // Render charts
  if (window.Chart) {
    renderAllCharts(container, an, simRows, isSingle);
  }
}

function renderHolidayMatrixTable(rows) {
  if (!rows || !rows.length) {
    return `<div style="font-size:12px;color:var(--muted);padding:8px 0;">공휴일 표본 부족</div>`;
  }
  const cols = ["D-2", "D-1", "당일", "연휴중(일)", "D+1"];
  const cell = (v) => {
    if (!v) return `<td class="num" style="color:#cbd5e1;">-</td>`;
    const cls = v.pct > 3 ? "pct-up" : v.pct < -3 ? "pct-down" : "pct-flat";
    return `<td class="num ${cls}" title="표본 ${v.count}일 (×${v.ratio.toFixed(2)})">${v.pct >= 0 ? "+" : ""}${fmtDec(v.pct, 0)}%<span style="font-size:10px;color:var(--muted);font-weight:400;">(${v.count})</span></td>`;
  };
  return `
    <div class="table-wrap" style="margin-top:8px;">
      <table class="data-table">
        <thead>
          <tr>
            <th>구분</th>
            ${cols.map((c) => `<th class="num">${c}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `<tr>
                <td><strong>${escapeHtml(r.label)}</strong></td>
                ${cols.map((c) => cell(r.phases?.[c])).join("")}
              </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderPctTable(groups) {
  if (!groups || !groups.length) {
    return `<div style="font-size:12px;color:var(--muted);padding:8px 0;">데이터 없음</div>`;
  }
  return `
    <div class="table-wrap" style="margin-top:8px;">
      <table class="data-table">
        <thead>
          <tr><th>구분</th><th class="num">일수</th><th class="num">일평균</th><th class="num">평상일 대비</th></tr>
        </thead>
        <tbody>
          ${groups
            .map(
              (g) => `<tr>
                <td>${escapeHtml(g.label)}</td>
                <td class="num">${g.count}일</td>
                <td class="num"><strong>${fmtDec(g.avg, 1)}</strong></td>
                <td class="num ${g.pct > 2 ? "pct-up" : g.pct < -2 ? "pct-down" : "pct-flat"}">${g.pct >= 0 ? "+" : ""}${fmtDec(g.pct, 1)}%</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderAllCharts(container, an, simRows, isSingle) {
  const Chart = window.Chart;
  const makeBar = (id, groups, horizontal = false) => {
    const el = container.querySelector("#" + id);
    if (!el || !groups.length) return;
    _charts.push(
      new Chart(el, {
        type: "bar",
        data: {
          labels: groups.map((g) => g.label),
          datasets: [
            {
              label: "평상일 대비 (%)",
              data: groups.map((g) => Number(g.pct.toFixed(1))),
              backgroundColor: groups.map((g) =>
                g.pct >= 10 ? "rgba(220,38,38,0.78)" : g.pct >= 2 ? "rgba(245,158,11,0.75)" : g.pct <= -10 ? "rgba(2,132,199,0.78)" : "rgba(100,116,139,0.55)"
              ),
              borderRadius: 4,
            },
          ],
        },
        options: {
          indexAxis: horizontal ? "y" : "x",
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (c) => {
                  const g = groups[c.dataIndex];
                  return ` ${g.pct >= 0 ? "+" : ""}${g.pct.toFixed(1)}% (평균 ${g.avg.toFixed(1)}, ${g.count}일)`;
                },
              },
            },
          },
          scales: {
            x: { ticks: { font: { size: 11 } } },
            y: { ticks: { font: { size: 11 } } },
          },
        },
      })
    );
  };

  makeBar("chSeason", an.bySeason);
  makeBar("chTemp", an.byTemp);
  makeBar("chDelta", an.byDelta);
  makeBar("chDow", an.byDow);
  makeBar("chHoliday", an.byHoliday, true);

  const makeGroupedHol = (id, rows) => {
    const el = container.querySelector("#" + id);
    if (!el || !rows || !rows.length) return;
    const series = [
      { key: "D-1", label: "직전일 (D-1)", color: "rgba(220,38,38,0.82)" },
      { key: "당일", label: "공휴일 당일", color: "rgba(2,132,199,0.78)" },
      { key: "D+1", label: "직후일 (D+1)", color: "rgba(245,158,11,0.80)" },
    ];
    _charts.push(
      new Chart(el, {
        type: "bar",
        data: {
          labels: rows.map((r) => r.label),
          datasets: series.map((s) => ({
            label: s.label,
            data: rows.map((r) => (r.phases?.[s.key] ? Number(r.phases[s.key].pct.toFixed(1)) : null)),
            backgroundColor: s.color,
            borderRadius: 4,
          })),
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            tooltip: {
              callbacks: {
                label: (c) => {
                  const r = rows[c.dataIndex];
                  const st = r.phases?.[series[c.datasetIndex].key];
                  if (!st) return " 표본 없음";
                  return ` ${series[c.datasetIndex].label}: ${st.pct >= 0 ? "+" : ""}${st.pct.toFixed(1)}% (×${st.ratio.toFixed(2)}, ${st.count}일)`;
                },
              },
            },
          },
          scales: {
            x: { ticks: { font: { size: 11 } } },
            y: { ticks: { font: { size: 11 }, callback: (v) => `${v > 0 ? "+" : ""}${v}%` } },
          },
        },
      })
    );
  };
  makeGroupedHol("chHolStreak", an.holidayByStreak);
  makeGroupedHol("chHolMonth", an.holidayByMonth);

  // Forecast chart
  const elFc = container.querySelector("#chForecast");
  if (elFc) {
    const datasets = [
      {
        type: "bar",
        label: "예상 출고량",
        data: simRows.map((r) => Number(r.predicted.toFixed(1))),
        backgroundColor: simRows.map((r) =>
          r.dow === 6 ? "rgba(203,213,225,0.6)" : r.holiday.type !== "normal" ? "rgba(245,158,11,0.82)" : "rgba(22,43,77,0.8)"
        ),
        borderRadius: 4,
        yAxisID: "y",
      },
    ];
    if (isSingle) {
      datasets.push({
        type: "line",
        label: "예상 잔고",
        data: simRows.map((r) => (r.endStk !== null ? Number(r.endStk.toFixed(0)) : null)),
        borderColor: "#dc2626",
        backgroundColor: "rgba(220,38,38,0.1)",
        tension: 0.25,
        borderWidth: 2,
        pointRadius: 3,
        yAxisID: "y1",
      });
    }
    _charts.push(
      new Chart(elFc, {
        data: {
          labels: simRows.map((r) => `${r.date.slice(5)}(${weekdayKo(r.date)})`),
          datasets,
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            y: { beginAtZero: true, title: { display: true, text: "출고량" } },
            ...(isSingle ? { y1: { position: "right", grid: { drawOnChartArea: false }, title: { display: true, text: "예상 잔고" } } } : {}),
          },
        },
      })
    );
  }

  // Time series (recent 120 open days)
  const elS = container.querySelector("#chSeries");
  if (elS && an.series.length) {
    const slice = an.series.slice(-150);
    _charts.push(
      new Chart(elS, {
        data: {
          labels: slice.map((r) => r.date.slice(5)),
          datasets: [
            {
              type: "bar",
              label: "출고량",
              data: slice.map((r) => r.qty),
              backgroundColor: "rgba(22,43,77,0.58)",
              yAxisID: "y",
            },
            {
              type: "line",
              label: "평균기온 (°C)",
              data: slice.map((r) => r.meanTemp),
              borderColor: "#ef4444",
              borderWidth: 1.8,
              pointRadius: 0,
              tension: 0.25,
              yAxisID: "y1",
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: "index", intersect: false },
          scales: {
            x: { ticks: { maxTicksLimit: 18, font: { size: 10.5 } } },
            y: { beginAtZero: true, title: { display: true, text: "출고량" } },
            y1: { position: "right", grid: { drawOnChartArea: false }, title: { display: true, text: "°C" } },
          },
        },
      })
    );
  }
}
