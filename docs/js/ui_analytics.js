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
} from "./weather.js";

const ui = {
  target: "ALL", // "ALL" | "CAT:..." | pid
  yearFilter: "ALL", // "ALL" | "2026" | "2025" | "2024"
  horizon: 14,
  includeAdd: false,
  forecastMap: {},
  forecastFetchedAt: "",
  busy: false,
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

export function renderAnalytics(container, ctx) {
  destroyCharts();
  const state = store.state;
  if (!state.products.length) {
    container.innerHTML = `<div class="container"><div class="card" style="text-align:center;padding:36px;">데이터를 먼저 불러오면 기온·명절 출고량 분석을 이용할 수 있습니다.</div></div>`;
    return;
  }

  const refDate = store.getReferenceDate();
  const s = state.settings;
  const categories = [...new Set(state.products.map((p) => p.category || "기타"))];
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
          <h3 class="card-title">🌤️ 과거 기온 기록 & 향후 예보 (${escapeHtml(s.weatherRegion || "서울")})</h3>
          <div class="toolbar">
            <select id="aRegion" class="input-sm">
              ${WEATHER_PRESETS.map(
                (r) =>
                  `<option value="${r.lat},${r.lon},${escapeHtml(r.label)}" ${r.label === s.weatherRegion ? "selected" : ""}>${escapeHtml(r.label)}</option>`
              ).join("")}
            </select>
            <button class="btn btn-sm btn-primary" id="aFetchWx" ${ui.busy ? "disabled" : ""}>
              ${ui.busy ? "수집 중..." : "과거 기온 + 16일 예보 불러오기"}
            </button>
          </div>
        </div>
        <div style="font-size:12.5px;color:var(--muted);display:flex;flex-wrap:wrap;gap:14px;">
          <span>저장된 과거 기온: <strong>${wxCount}일</strong> (${wxSpan})</span>
          <span>예보 캐시: <strong>${Object.keys(ui.forecastMap).length}일</strong>${ui.forecastFetchedAt ? ` (${ui.forecastFetchedAt})` : ""}</span>
          <span>출처: Open-Meteo (무료 · API 키 불필요 · 기온 수집 시 구글 시트에도 자동 저장)</span>
        </div>
      </div>

      ${
        !wxCount
          ? `<div class="banner banner-info">
              <div><strong>아직 과거 기온 데이터가 저장되지 않았습니다.</strong> 위 <b>[과거 기온 + 16일 예보 불러오기]</b>를 누르면 2026-01-01부터 오늘까지의 일별 평균·최저·최고기온과 강수량, 그리고 향후 16일 예보를 2초 만에 가져옵니다.</div>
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
              isSingle
                ? stockoutDate
                  ? `<span class="badge badge-danger">⚠ 예상 소진일: ${stockoutDate} (${weekdayKo(stockoutDate)})</span>`
                  : `<span class="badge badge-ok">${ui.horizon}일 내 소진 없음</span>`
                : ""
            }
          </h3>
          <span style="font-size:11.5px;color:var(--muted);">최근 평상일 기준(${fmtDec(fc.recentBase, 1)}) × 요일계수 × 기온예보 탄력성 × 공휴일/명절계수</span>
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
                <th class="center">예보 기온</th>
                <th class="num">예상 출고</th>
                ${isSingle ? `<th class="num">입고예정</th><th class="num">예상 잔고</th>` : ""}
                <th>적용 근거 (배율)</th>
              </tr>
            </thead>
            <tbody>
              ${simRows
                .map(
                  (r) => `<tr class="${r.endStk !== null && r.endStk <= 0 ? "row-danger" : r.holiday.type !== "normal" ? "row-warn" : ""}">
                    <td><strong>${r.date}</strong> (${weekdayKo(r.date)})</td>
                    <td>${r.holiday.detail ? `<span class="badge badge-warn">${escapeHtml(r.holiday.detail)}</span>` : `<span style="color:#94a3b8;">평상일</span>`}</td>
                    <td class="center">${r.temp !== null ? `${weatherIcon(r.code, r.temp)} ${fmtDec(r.temp, 1)}°C${r.rain >= 1 ? ` <span style="color:#0284c7;font-size:11px;">${r.rain}mm</span>` : ""}` : `<span style="color:#cbd5e1;">-</span>`}</td>
                    <td class="num"><strong>${fmtDec(r.predicted, 1)}</strong></td>
                    ${
                      isSingle
                        ? `<td class="num">${r.inQ ? `<span style="color:var(--in-color);font-weight:700;">+${fmtNum(r.inQ)}</span>` : "-"}</td>
                           <td class="num" style="font-weight:800;${r.endStk <= 0 ? "color:#dc2626;" : ""}">${fmtDec(r.endStk, 0)}</td>`
                        : ""
                    }
                    <td style="font-size:11.5px;color:var(--muted);">${r.reasons.length ? escapeHtml(r.reasons.join(" · ")) : "기본 추세"}</td>
                  </tr>`
                )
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

      <!-- 공휴일 · 명절종류별 증감 -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">🎏 공휴일 · 명절 종류별 출고량 증감 (설날 vs 추석 vs 일반공휴일, D-3~D+2)</h3>
        </div>
        <div class="chart-box-lg"><canvas id="chHoliday"></canvas></div>
        ${renderPctTable(an.byHoliday)}
      </div>
    </div>
  `;

  // Bind controls
  container.querySelector("#aRegion").addEventListener("change", (e) => {
    const [lat, lon, label] = e.target.value.split(",");
    store.updateSettings({ weatherLat: Number(lat), weatherLon: Number(lon), weatherRegion: label });
  });
  container.querySelector("#aTarget").addEventListener("change", (e) => {
    ui.target = e.target.value;
    renderAnalytics(container, ctx);
  });
  container.querySelector("#aYear")?.addEventListener("change", (e) => {
    ui.yearFilter = e.target.value;
    renderAnalytics(container, ctx);
  });
  container.querySelector("#aHorizon").addEventListener("change", (e) => {
    ui.horizon = Number(e.target.value);
    renderAnalytics(container, ctx);
  });
  container.querySelector("#aIncAdd").addEventListener("change", (e) => {
    ui.includeAdd = e.target.checked;
    renderAnalytics(container, ctx);
  });
  container.querySelector("#aFetchWx").addEventListener("click", async () => {
    ui.busy = true;
    renderAnalytics(container, ctx);
    try {
      const { weatherLat: lat, weatherLon: lon } = store.state.settings;
      const monthKeys = Object.keys(store.state.months).sort();
      const firstYear = monthKeys.length ? monthKeys[0].slice(0, 4) : refDate.slice(0, 4);
      const histStart = `${firstYear}-01-01`;
      // Open-Meteo archive stops ~2 days before real today; fill gap from forecast past_days=7
      const realToday = todayIso();
      const histEnd = addDays(realToday, -2);
      const [hist, fcData] = await Promise.all([
        histStart <= histEnd ? fetchWeatherHistory(lat, lon, histStart, histEnd) : Promise.resolve({}),
        fetchWeatherForecast(lat, lon, 16),
      ]);
      const merged = { ...store.state.weather, ...hist };
      for (const [dk, val] of Object.entries(fcData)) {
        if (dk <= realToday) merged[dk] = val;
      }
      store.state.weather = merged;
      const yrs = new Set(Object.keys(merged).map((d) => d.slice(0, 4)));
      yrs.forEach((y) => store.markWeatherYearDirty(y));
      await store.saveNow();
      store.emit("weather");

      ui.forecastMap = fcData;
      ui.forecastFetchedAt = new Date().toTimeString().slice(0, 5);
      ctx.toast(`기온 ${Object.keys(merged).length}일 + 예보 ${Object.keys(fcData).length}일 저장 완료!`, "ok");
    } catch (err) {
      ctx.toast(`기온 불러오기 실패: ${err.message}`, "err");
    } finally {
      ui.busy = false;
      renderAnalytics(container, ctx);
    }
  });

  // Render charts
  if (window.Chart) {
    renderAllCharts(container, an, simRows, isSingle);
  }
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
