/** 대시보드: 온보딩, 오늘 마감 알림, KPI, 입고예정, 최근 N주/N개월 평균 & 안전재고 표 */

import {
  escapeHtml,
  fmtDec,
  fmtNum,
  weekdayKo,
  monthKeyFromIso,
} from "./config.js";
import { store } from "./store.js";
import {
  computeAllLedgers,
  computeProductMetrics,
  getMissingOutboundDays,
  getStockSnapshot,
} from "./calc.js";

const uiState = {
  filterStatus: "all", // all | alert | neg | danger | warn | ok | idle | inactive
  filterCat: "all",
  search: "",
  sortBy: "daysLeft", // daysLeft | status | name | stock | dailyAvg | trend | order
  sortDir: 1,
};

export function renderDashboard(container, ctx) {
  const state = store.state;

  // Empty-state onboarding
  if (!state.products.length && !Object.keys(state.months).length) {
    container.innerHTML = `
      <div class="container">
        <div class="card onboarding">
          <img src="./icons/icon-192.png" alt="" style="width:64px;height:64px;border-radius:14px;" />
          <h1>담소 전산재고 관리 시작하기</h1>
          <p>
            회사 재고 데이터 보안을 위해 공개 웹사이트에는 데이터가 포함되어 있지 않습니다.<br/>
            아래 방법 중 하나로 기존 전산재고를 불러오세요.
          </p>
          <div class="onboard-grid">
            ${
              ctx.bridgeHealth?.hasLocalSeed && store.isMainActive()
                ? `<div class="onboard-card featured" data-ob="seed">
                    <div style="font-size:22px;">⚡</div>
                    <h4>메인 전산재고 불러오기</h4>
                    <span>2026년 원본 데이터(1~12월, 48품목, 메모 17건, 잔고 검증 완료)를 메인 전산재고로 즉시 불러옵니다.</span>
                  </div>`
                : ""
            }
            <div class="onboard-card" data-ob="excel">
              <div style="font-size:22px;">📗</div>
              <h4>엑셀 파일(.xlsx) 올리기</h4>
              <span>2024·2025·2026년 전산재고 엑셀을 끌어다 놓으면 모든 월·메모·정산이 자동 반영됩니다.</span>
            </div>
            <div class="onboard-card" data-ob="cloud">
              <div style="font-size:22px;">☁️</div>
              <h4>구글 시트 클라우드 연결</h4>
              <span>이미 연동해 둔 PC/모바일이 있다면 웹 앱 URL과 비밀번호를 입력해 즉시 동기화합니다.</span>
            </div>
          </div>
        </div>
      </div>
    `;
    container.querySelectorAll("[data-ob]").forEach((el) => {
      el.addEventListener("click", () => {
        const k = el.dataset.ob;
        if (k === "seed") ctx.onLoadLocalSeed();
        else if (k === "excel") ctx.openExcelModal("import");
        else if (k === "cloud") ctx.openSettingsModal("cloud");
      });
    });
    return;
  }

  const refDate = store.getReferenceDate();
  const s = state.settings;
  const ledgers = computeAllLedgers(state);
  const snapshot = getStockSnapshot(state, ledgers, refDate);
  const { startDate, endDate, refHasAnyOut, metrics } = computeProductMetrics(state, ledgers, snapshot, {
    refDate,
  });
  const missingDays = getMissingOutboundDays(state, refDate, 7);

  // Counts
  let cntNeg = 0, cntDanger = 0, cntWarn = 0, cntOk = 0, cntActive = 0, cntFutureItems = 0, totalFutureQty = 0;
  const futureList = [];
  for (const p of state.products) {
    const m = metrics[p.id];
    const sn = snapshot[p.id];
    if (p.active) cntActive++;
    if (m.status === "negative") cntNeg++;
    else if (m.status === "danger") cntDanger++;
    else if (m.status === "warn") cntWarn++;
    else if (m.status === "ok") cntOk++;
    if (sn.futureIn > 0) {
      cntFutureItems++;
      totalFutureQty += sn.futureIn;
      for (const fi of sn.futureItems) {
        futureList.push({ date: fi.date, product: p, qty: fi.qty });
      }
    }
  }
  futureList.sort((a, b) => a.date.localeCompare(b.date) || a.product.name.localeCompare(b.product.name));

  const categories = [...new Set(state.products.map((p) => p.category || "기타"))];

  // Filter & sort rows
  const q = uiState.search.trim().toLowerCase();
  const rows = state.products
    .filter((p) => {
      const m = metrics[p.id];
      if (!s.showInactive && !p.active && uiState.filterStatus !== "inactive") return false;
      if (uiState.filterCat !== "all" && (p.category || "기타") !== uiState.filterCat) return false;
      if (q && !p.name.toLowerCase().includes(q) && !(p.category || "").toLowerCase().includes(q)) return false;
      if (uiState.filterStatus === "alert") return ["negative", "danger", "warn"].includes(m.status);
      if (uiState.filterStatus === "neg") return m.status === "negative";
      if (uiState.filterStatus === "danger") return m.status === "danger";
      if (uiState.filterStatus === "warn") return m.status === "warn";
      if (uiState.filterStatus === "ok") return m.status === "ok";
      if (uiState.filterStatus === "inactive") return !p.active;
      return true;
    })
    .sort((a, b) => compareProducts(a, b, metrics, snapshot));

  const todayMissing = missingDays.find((d) => d.isToday);
  const wxCount = Object.keys(state.weather || {}).length;
  const activeBook = store.getActiveBook();

  container.innerHTML = `
    <div class="container">
      ${
        !store.isMainActive()
          ? `<div class="banner banner-info">
              <div>
                <strong>📂 서브 전산재고 작업 중: [${escapeHtml(activeBook.name)}]</strong>
                <span style="margin-left:6px;font-size:12px;">(로컬 보관 · 원하는 이름으로 파일 저장 가능 · 구글 시트는 메인 전산재고만 자동 동기화)</span>
              </div>
              <div class="toolbar">
                <button class="btn btn-sm btn-primary" id="dashSubSave">파일로 저장</button>
                <button class="btn btn-sm" id="dashSubCompare">메인 전산재고와 대조</button>
                <button class="btn btn-sm" id="dashGoMain">메인으로 전환</button>
              </div>
            </div>`
          : ""
      }
      ${
        todayMissing
          ? `<div class="banner banner-warn">
              <div>
                <strong>⚠ 오늘(${refDate}, ${weekdayKo(refDate)}) 출고량이 아직 입력되지 않았습니다.</strong>
                <span style="margin-left:6px;font-size:12px;">(평균 출고량은 전일 ${endDate}까지 기준으로 자동 계산 중)</span>
              </div>
              <div class="toolbar">
                <button class="btn btn-sm btn-amber" id="dashGoEpos">익스트림포스(D+1) 불러오기</button>
                <button class="btn btn-sm" id="dashGoToday">재고표 열기</button>
              </div>
            </div>`
          : ""
      }
      ${
        missingDays.filter((d) => !d.isToday).length
          ? `<div class="banner banner-info">
              <div>
                최근 7일 중 출고 미입력일: <strong>${missingDays
                  .filter((d) => !d.isToday)
                  .map((d) => `${d.date.slice(5)}(${weekdayKo(d.date)})`)
                  .join(", ")}</strong>
              </div>
              <button class="btn btn-sm" id="dashGoRange">구간 일괄 조회</button>
            </div>`
          : ""
      }

      <div class="kpi-grid">
        <div class="kpi-card kpi-neg" data-kpi="neg">
          <div class="kpi-label">마이너스 / 품절</div>
          <div class="kpi-val" style="color:var(--neg);">${cntNeg}</div>
          <div class="kpi-sub">즉시 실재고 확인 필요</div>
        </div>
        <div class="kpi-card kpi-danger" data-kpi="danger">
          <div class="kpi-label">위험 (≤ 품목별 위험일)</div>
          <div class="kpi-val" style="color:#dc2626;">${cntDanger}</div>
          <div class="kpi-sub">긴급 발주 검토</div>
        </div>
        <div class="kpi-card kpi-warn" data-kpi="warn">
          <div class="kpi-label">주의 (≤ 안전재고일)</div>
          <div class="kpi-val" style="color:#b45309;">${cntWarn}</div>
          <div class="kpi-sub">곧 발주 예정</div>
        </div>
        <div class="kpi-card kpi-ok" data-kpi="ok">
          <div class="kpi-label">여유</div>
          <div class="kpi-val" style="color:#059669;">${cntOk}</div>
          <div class="kpi-sub">전체 활성 ${cntActive}품목 중</div>
        </div>
        <div class="kpi-card kpi-info" data-kpi="all">
          <div class="kpi-label">향후 입고예정</div>
          <div class="kpi-val" style="color:#0284c7;">${cntFutureItems}품목</div>
          <div class="kpi-sub">${refDate} 이후 총 ${fmtNum(totalFutureQty)}건 예정</div>
        </div>
      </div>

      <!-- 평균 기간 & 안전재고 필터 바 -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">
            📦 품목별 현재고 · 평균 출고량 · 보유일수
            <span class="badge badge-blue">${startDate} ~ ${endDate}</span>
          </h3>
          <div class="toolbar">
            <label class="field-inline">
              기준일
              <input type="date" id="dRefDate" value="${refDate}" class="input-sm" />
            </label>
            <label class="field-inline">
              최근
              <input type="number" id="dAvgCount" value="${s.avgCount}" min="1" max="24" style="width:52px;" class="input-sm" />
              <select id="dAvgUnit" class="input-sm">
                <option value="weeks" ${s.avgUnit === "weeks" ? "selected" : ""}>주</option>
                <option value="months" ${s.avgUnit === "months" ? "selected" : ""}>개월</option>
              </select>
            </label>
            <div class="seg-group" title="달력일: 토요일 포함(기존 엑셀 AVERAGEA 동일) / 출고일: 실제 출고 있는 날만">
              <button class="seg-btn ${s.avgMode === "calendar" ? "active" : ""}" data-avgmode="calendar">달력일</button>
              <button class="seg-btn ${s.avgMode === "active" ? "active" : ""}" data-avgmode="active">출고일만</button>
            </div>
            <label class="field-inline" style="cursor:pointer;">
              <input type="checkbox" id="dIncludeAdd" ${s.includeAddInAvg ? "checked" : ""} />
              추가열 포함
            </label>
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:10px;">
          <input type="text" id="dSearch" placeholder="품목명/분류 검색..." value="${escapeHtml(uiState.search)}" class="input-sm" style="min-width:170px;" />
          <select id="dCat" class="input-sm">
            <option value="all">전체 분류</option>
            ${categories.map((c) => `<option value="${escapeHtml(c)}" ${uiState.filterCat === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
          </select>
          <select id="dStatus" class="input-sm">
            <option value="all" ${uiState.filterStatus === "all" ? "selected" : ""}>전체 상태</option>
            <option value="alert" ${uiState.filterStatus === "alert" ? "selected" : ""}>⚠ 마이너스·위험·주의만</option>
            <option value="neg" ${uiState.filterStatus === "neg" ? "selected" : ""}>마이너스만</option>
            <option value="danger" ${uiState.filterStatus === "danger" ? "selected" : ""}>위험만</option>
            <option value="warn" ${uiState.filterStatus === "warn" ? "selected" : ""}>주의만</option>
            <option value="ok" ${uiState.filterStatus === "ok" ? "selected" : ""}>여유만</option>
            <option value="inactive" ${uiState.filterStatus === "inactive" ? "selected" : ""}>추적 중단 품목</option>
          </select>
          <label class="field-inline" style="cursor:pointer;">
            <input type="checkbox" id="dShowInactive" ${s.showInactive ? "checked" : ""} />
            중단품목 표시
          </label>
          <span style="margin-left:auto;font-size:12px;color:var(--muted);">
            표시: <strong>${rows.length}</strong>품목
          </span>
        </div>

        <div class="table-wrap" style="max-height:58vh;">
          <table class="data-table">
            <thead>
              <tr>
                <th data-sort="name">품목명</th>
                <th class="center" data-sort="status">상태</th>
                <th class="num" data-sort="stock">기준일 재고</th>
                <th class="num">입고예정</th>
                <th class="num" data-sort="dailyAvg">${s.avgMode === "active" ? "출고일 평균" : "일평균"}</th>
                <th class="num">주평균</th>
                <th class="num">월평균</th>
                <th class="num" data-sort="trend">전기 대비</th>
                <th class="num" data-sort="daysLeft">보유일수 (기준)</th>
                <th class="num" data-sort="order" title="목표 보유일수 기준, 발주단위(*N) 올림">추천 발주</th>
                <th class="center">임계(위험/주의)</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((p) => renderProductRow(p, metrics[p.id], snapshot[p.id])).join("")}
              ${!rows.length ? `<tr><td colspan="11" class="center" style="padding:24px;color:var(--muted);">조건에 맞는 품목이 없습니다.</td></tr>` : ""}
            </tbody>
          </table>
        </div>
        <div style="margin-top:8px;font-size:11.5px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <span>※ 임계값(위험/주의일)과 목표일수·발주단위는 상단 [품목]에서 품목별로 수정할 수 있습니다.</span>
          <span>${wxCount ? `기온 데이터 ${wxCount}일 저장됨` : `<a href="#" id="dashFetchWx" style="color:var(--navy);font-weight:700;">기온 데이터 불러오기 →</a>`}</span>
        </div>
      </div>

      ${
        futureList.length
          ? `<div class="card">
              <div class="card-header">
                <h3 class="card-title">🚚 향후 입고예정 타임라인 (${refDate} 이후)</h3>
              </div>
              <div class="table-wrap" style="max-height:240px;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>예정일</th>
                      <th>분류</th>
                      <th>품목명</th>
                      <th class="num">입고예정 수량</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${futureList
                      .map(
                        (it) => `<tr>
                          <td><strong>${it.date}</strong> (${weekdayKo(it.date)})</td>
                          <td><span class="swatch" style="background:${it.product.color};"></span> ${escapeHtml(it.product.category || "")}</td>
                          <td>${escapeHtml(it.product.name)}</td>
                          <td class="num" style="color:var(--in-color);font-weight:700;">+${fmtNum(it.qty)}</td>
                        </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }
    </div>
  `;

  // Bind events
  container.querySelector("#dashSubSave")?.addEventListener("click", () => ctx.openBooksModal());
  container.querySelector("#dashSubCompare")?.addEventListener("click", () => ctx.openCompareModal("main", activeBook.id));
  container.querySelector("#dashGoMain")?.addEventListener("click", () => store.switchBook("main"));
  container.querySelector("#dashGoEpos")?.addEventListener("click", () => ctx.openEposModal(refDate, refDate));
  container.querySelector("#dashGoRange")?.addEventListener("click", () => {
    const oldest = missingDays[missingDays.length - 1]?.date || refDate;
    ctx.openEposModal(oldest, refDate);
  });
  container.querySelector("#dashGoToday")?.addEventListener("click", () => {
    store.activeMonth = monthKeyFromIso(refDate);
    ctx.switchView("ledger");
  });
  container.querySelector("#dashFetchWx")?.addEventListener("click", (e) => {
    e.preventDefault();
    ctx.switchView("analytics");
  });

  container.querySelectorAll("[data-kpi]").forEach((el) => {
    el.addEventListener("click", () => {
      uiState.filterStatus = el.dataset.kpi;
      renderDashboard(container, ctx);
    });
  });

  container.querySelector("#dRefDate")?.addEventListener("change", (e) => {
    store.updateSettings({ referenceDate: e.target.value || "auto" }, { markDirty: false });
  });
  container.querySelector("#dAvgCount")?.addEventListener("change", (e) => {
    const v = Math.max(1, Math.min(24, Number(e.target.value) || 4));
    store.updateSettings({ avgCount: v });
  });
  container.querySelector("#dAvgUnit")?.addEventListener("change", (e) => {
    store.updateSettings({ avgUnit: e.target.value });
  });
  container.querySelectorAll("[data-avgmode]").forEach((btn) => {
    btn.addEventListener("click", () => store.updateSettings({ avgMode: btn.dataset.avgmode }));
  });
  container.querySelector("#dIncludeAdd")?.addEventListener("change", (e) => {
    store.updateSettings({ includeAddInAvg: e.target.checked });
  });
  container.querySelector("#dShowInactive")?.addEventListener("change", (e) => {
    store.updateSettings({ showInactive: e.target.checked }, { markDirty: false });
  });
  const dSearch = container.querySelector("#dSearch");
  const applyDashSearch = () => {
    uiState.search = dSearch.value;
    const pos = dSearch.selectionStart ?? dSearch.value.length;
    renderDashboard(container, ctx);
    const el = container.querySelector("#dSearch");
    if (el) {
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  };
  dSearch?.addEventListener("input", (e) => { if (!e.isComposing) applyDashSearch(); });
  dSearch?.addEventListener("compositionend", applyDashSearch);
  container.querySelector("#dCat")?.addEventListener("change", (e) => {
    uiState.filterCat = e.target.value;
    renderDashboard(container, ctx);
  });
  container.querySelector("#dStatus")?.addEventListener("change", (e) => {
    uiState.filterStatus = e.target.value;
    renderDashboard(container, ctx);
  });
  container.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const k = th.dataset.sort;
      if (uiState.sortBy === k) uiState.sortDir *= -1;
      else {
        uiState.sortBy = k;
        uiState.sortDir = k === "daysLeft" || k === "name" || k === "status" ? 1 : -1;
      }
      renderDashboard(container, ctx);
    });
  });

  // Row click jumps to product in analytics or ledger
  container.querySelectorAll("tr[data-pid]").forEach((tr) => {
    tr.addEventListener("click", () => {
      ctx.focusProductInAnalytics(tr.dataset.pid);
    });
  });
}

function renderProductRow(p, m, sn) {
  const rowCls =
    m.status === "negative"
      ? "row-neg"
      : m.status === "danger"
        ? "row-danger"
        : m.status === "warn"
          ? "row-warn"
          : m.status === "inactive"
            ? "row-inactive"
            : "";

  const statusMap = {
    negative: ["badge-neg", "마이너스"],
    danger: ["badge-danger", "위험"],
    warn: ["badge-warn", "주의"],
    ok: ["badge-ok", "여유"],
    idle: ["badge-idle", "출고없음"],
    inactive: ["badge-inactive", "중단"],
  };
  const [bCls, bTxt] = statusMap[m.status] || statusMap.ok;

  const dl = m.daysLeft;
  const dlStr = !p.active
    ? "-"
    : dl === Infinity
      ? "∞"
      : dl <= 0
        ? "0.0일"
        : `${fmtDec(dl, 1)}일`;
  const dlF = m.daysLeftWithFuture;
  const dlSub =
    sn.futureIn > 0 && Number.isFinite(dlF)
      ? `<div style="font-size:10.5px;color:#0284c7;">(예정포함 ${fmtDec(dlF, 1)}일)</div>`
      : "";

  const barPct = !Number.isFinite(dl) ? 100 : Math.max(0, Math.min(100, (dl / Math.max(14, m.targetDays)) * 100));
  const barColor =
    m.status === "negative" || m.status === "danger"
      ? "#dc2626"
      : m.status === "warn"
        ? "#f59e0b"
        : m.status === "ok"
          ? "#10b981"
          : "#94a3b8";

  const trendHtml =
    m.trendPct === null
      ? `<span class="pct-flat">-</span>`
      : m.trendPct > 3
        ? `<span class="pct-up">▲${fmtDec(m.trendPct, 0)}%</span>`
        : m.trendPct < -3
          ? `<span class="pct-down">▼${fmtDec(Math.abs(m.trendPct), 0)}%</span>`
          : `<span class="pct-flat">${fmtDec(m.trendPct, 0)}%</span>`;

  return `
    <tr class="${rowCls}" data-pid="${p.id}" style="cursor:pointer;" title="클릭하면 기온·수요예측에서 이 품목 상세 보기">
      <td>
        <span class="swatch" style="background:${p.color};"></span>
        <strong>${escapeHtml(p.name)}</strong>
        ${!p.eposCode && p.active ? `<span title="익스트림포스 코드 미매핑" style="font-size:10px;color:#b45309;margin-left:3px;">●</span>` : ""}
      </td>
      <td class="center"><span class="badge ${bCls}">${bTxt}</span></td>
      <td class="num" style="font-weight:800;${sn.asOfStock < 0 ? "color:var(--neg);" : ""}">${fmtNum(sn.asOfStock)}</td>
      <td class="num">${sn.futureIn > 0 ? `<span style="color:var(--in-color);font-weight:700;">+${fmtNum(sn.futureIn)}</span>` : `<span style="color:#cbd5e1;">-</span>`}</td>
      <td class="num">${fmtDec(m.dailyAvg, 1)}</td>
      <td class="num">${fmtDec(m.weeklyAvg, 0)}</td>
      <td class="num">${fmtDec(m.monthlyAvg, 0)}</td>
      <td class="num">${trendHtml}</td>
      <td class="num">
        ${p.active && m.status !== "idle" ? `<span class="days-bar"><i style="width:${barPct}%;background:${barColor};"></i></span>` : ""}
        <strong>${dlStr}</strong>
        ${dlSub}
      </td>
      <td class="num">${m.suggestedOrder > 0 ? `<strong style="color:var(--navy);">${fmtNum(m.suggestedOrder)}</strong>${p.packUnit > 1 ? `<span style="font-size:10.5px;color:var(--muted);"> (*${p.packUnit})</span>` : ""}` : `<span style="color:#cbd5e1;">-</span>`}</td>
      <td class="center" style="font-size:11.5px;color:var(--muted);">${m.dangerTh}일 / ${m.warnTh}일</td>
    </tr>
  `;
}

function compareProducts(a, b, metrics, snapshot) {
  const ma = metrics[a.id], mb = metrics[b.id];
  const sa = snapshot[a.id], sb = snapshot[b.id];
  const rank = { negative: 0, danger: 1, warn: 2, ok: 3, idle: 4, inactive: 5 };
  let diff = 0;
  switch (uiState.sortBy) {
    case "name":
      diff = a.name.localeCompare(b.name, "ko");
      break;
    case "status":
      diff = (rank[ma.status] ?? 9) - (rank[mb.status] ?? 9);
      break;
    case "stock":
      diff = sa.asOfStock - sb.asOfStock;
      break;
    case "dailyAvg":
      diff = ma.dailyAvg - mb.dailyAvg;
      break;
    case "trend":
      diff = (ma.trendPct ?? -9999) - (mb.trendPct ?? -9999);
      break;
    case "order":
      diff = ma.suggestedOrder - mb.suggestedOrder;
      break;
    case "daysLeft":
    default: {
      const da = a.active ? ma.daysLeft : 1e9;
      const db = b.active ? mb.daysLeft : 1e9;
      diff = (da === Infinity ? 1e8 : da) - (db === Infinity ? 1e8 : db);
      break;
    }
  }
  return diff * uiState.sortDir;
}
