/** 전산재고 표: 데스크톱 엑셀형 고정틀 그리드(키보드/수식/메모) + 모바일 일자별 카드 뷰 */

import {
  KR_HOLIDAYS,
  daysInMonth,
  escapeHtml,
  fmtNum,
  isoFromMonthDay,
  nextMonthKey,
  pad2,
  parseNumericInput,
  prevMonthKey,
  weekdayKo,
  weekdayOf,
} from "./config.js";
import { ensureMonth, fieldLabel, store } from "./store.js";
import { computeAllLedgers, computeProductMetrics, getStockSnapshot } from "./calc.js";
import { weatherIcon } from "./weather.js";

const ui = {
  filterCat: "all",
  filterSupplier: "all",
  search: "",
  showInactive: false,
  mobileCardMode: true,
  mobileDay: null, // "01".."31" | "settle"
  selected: null, // { rowIdx, colIdx }
  editing: false,
};

let _gridCells = []; // 2D metadata for keyboard navigation

export function renderLedger(container, ctx) {
  const state = store.state;
  if (!state.products.length) {
    container.innerHTML = `<div class="container"><div class="card" style="text-align:center;padding:36px;">품목 데이터가 없습니다. 대시보드에서 엑셀/시드 또는 구글 시트를 먼저 불러오세요.</div></div>`;
    return;
  }

  const mk = store.activeMonth;
  if (!state.months[mk]) {
    const keys = Object.keys(state.months).sort();
    store.activeMonth = keys.length ? keys[keys.length - 1] : mk;
  }
  const curMk = store.activeMonth;
  const md = ensureMonth(state, curMk);
  const dim = daysInMonth(curMk);
  const monthNum = Number(curMk.split(".")[1]);
  const refDate = store.getReferenceDate();

  if (!ui.mobileDay) {
    ui.mobileDay = curMk === refDate.slice(0, 7).replace("-", ".") ? refDate.slice(8, 10) : "01";
  }

  const ledgers = computeAllLedgers(state);
  const calc = ledgers.byMonth[curMk];
  const snapshot = getStockSnapshot(state, ledgers, refDate);
  const { metrics } = computeProductMetrics(state, ledgers, snapshot, { refDate });

  const categories = [...new Set(state.products.map((p) => p.category || "기타"))];
  const suppliers = [...new Set(state.products.map((p) => (p.supplier || "").trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, "ko")
  );
  if (ui.filterSupplier !== "all" && ui.filterSupplier !== "__none__" && !suppliers.includes(ui.filterSupplier)) {
    ui.filterSupplier = "all";
  }
  const q = ui.search.trim().toLowerCase();
  const visibleProds = state.products.filter((p) => {
    if (!ui.showInactive && !p.active) return false;
    if (ui.filterCat !== "all" && (p.category || "기타") !== ui.filterCat) return false;
    const sup = (p.supplier || "").trim();
    if (ui.filterSupplier === "__none__" && sup) return false;
    if (ui.filterSupplier !== "all" && ui.filterSupplier !== "__none__" && sup !== ui.filterSupplier) return false;
    if (q && !p.name.toLowerCase().includes(q) && !sup.toLowerCase().includes(q)) return false;
    return true;
  });

  const allMonths = Object.keys(state.months).sort();
  if (!allMonths.includes(curMk)) allMonths.push(curMk);
  allMonths.sort();

  const monthsByYear = new Map();
  for (const m of allMonths) {
    const yr = m.slice(0, 4);
    if (!monthsByYear.has(yr)) monthsByYear.set(yr, []);
    monthsByYear.get(yr).push(m);
  }
  const monthOptionsHtml = [...monthsByYear.entries()]
    .map(
      ([yr, list]) =>
        `<optgroup label="${yr}년">${list
          .map((m) => `<option value="${m}" ${m === curMk ? "selected" : ""}>${m}</option>`)
          .join("")}</optgroup>`
    )
    .join("");

  const isMobile = window.innerWidth <= 820;
  const cardCls = isMobile && ui.mobileCardMode ? "mobile-card-mode" : "";

  container.innerHTML = `
    <div class="ledger-shell">
      <div class="ledger-bar">
        <div class="toolbar">
          <button class="btn btn-sm" id="lPrevM" title="이전 달">◀</button>
          <select id="lMonthSel" class="input-sm" style="font-weight:800;font-size:13.5px;">
            ${monthOptionsHtml}
          </select>
          <button class="btn btn-sm" id="lNextM" title="다음 달">▶</button>
          <button class="btn btn-sm" id="lAddM" title="새 월 시트 생성">+ 월 추가</button>
          <button class="btn btn-sm" id="lToday">오늘</button>
        </div>
        <div class="toolbar">
          <input type="text" id="lSearch" placeholder="품목 검색..." value="${escapeHtml(ui.search)}" class="input-sm" style="width:125px;" />
          <select id="lCat" class="input-sm">
            <option value="all">전체 분류</option>
            ${categories.map((c) => `<option value="${escapeHtml(c)}" ${ui.filterCat === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
          </select>
          <select id="lSupplier" class="input-sm">
            <option value="all">전체 납품업체</option>
            ${suppliers.map((sup) => `<option value="${escapeHtml(sup)}" ${ui.filterSupplier === sup ? "selected" : ""}>${escapeHtml(sup)}</option>`).join("")}
            <option value="__none__" ${ui.filterSupplier === "__none__" ? "selected" : ""}>(미지정)</option>
          </select>
          <label class="field-inline" style="cursor:pointer;">
            <input type="checkbox" id="lShowInactive" ${ui.showInactive ? "checked" : ""} />
            중단 포함
          </label>
          <button class="btn btn-sm" id="lUndo" ${store.undoStack.length ? "" : "disabled"} title="실행 취소 (Ctrl+Z)">↩</button>
          <button class="btn btn-sm" id="lRedo" ${store.redoStack.length ? "" : "disabled"} title="다시 실행 (Ctrl+Y)">↪</button>
          ${
            isMobile
              ? `<button class="btn btn-sm btn-primary" id="lToggleView">${ui.mobileCardMode ? "표 보기" : "카드 보기"}</button>`
              : `<span style="font-size:11.5px;color:var(--muted);">더블클릭/엔터: 입력 · 우클릭: 메모 · <code>=30+15</code> 계산</span>`
          }
        </div>
      </div>

      <!-- 데스크톱 엑셀형 그리드 -->
      <div class="ledger-grid-wrap ${cardCls}" id="ledgerGridWrap">
        ${buildDesktopTableHtml(curMk, monthNum, dim, visibleProds, md, calc, metrics, refDate, state.weather)}
      </div>

      <!-- 모바일 일자별 카드 뷰 -->
      <div class="mobile-ledger ${cardCls}" id="mobileLedger">
        ${isMobile && ui.mobileCardMode ? buildMobileCardsHtml(curMk, monthNum, dim, visibleProds, md, calc, metrics, refDate, state.weather) : ""}
      </div>
    </div>
  `;

  // Toolbar bindings
  container.querySelector("#lPrevM").addEventListener("click", () => {
    store.activeMonth = prevMonthKey(curMk);
    ui.mobileDay = "01";
    renderLedger(container, ctx);
  });
  container.querySelector("#lNextM").addEventListener("click", () => {
    store.activeMonth = nextMonthKey(curMk);
    ui.mobileDay = "01";
    renderLedger(container, ctx);
  });
  container.querySelector("#lMonthSel").addEventListener("change", (e) => {
    store.activeMonth = e.target.value;
    ui.mobileDay = "01";
    renderLedger(container, ctx);
  });
  container.querySelector("#lAddM").addEventListener("click", () => {
    const def = nextMonthKey(allMonths[allMonths.length - 1] || curMk);
    const val = prompt("추가할 월을 YYYY.MM 형식으로 입력하세요 (예: 2027.01)", def);
    if (!val) return;
    if (!/^\d{4}\.\d{2}$/.test(val.trim())) {
      ctx.toast("YYYY.MM 형식으로 입력해 주세요.", "err");
      return;
    }
    const nm = val.trim();
    store.mutate(
      (s) => ensureMonth(s, nm),
      { dirtyMonths: [nm], log: { source: "manual", summary: `${nm} 새 월 시트 추가` } }
    );
    store.activeMonth = nm;
    ctx.toast(`${nm} 시트를 생성했습니다.`, "ok");
    renderLedger(container, ctx);
  });
  container.querySelector("#lToday").addEventListener("click", () => {
    store.activeMonth = refDate.slice(0, 7).replace("-", ".");
    ui.mobileDay = refDate.slice(8, 10);
    renderLedger(container, ctx);
    scrollToToday(container);
  });
  const lSearch = container.querySelector("#lSearch");
  const applyLedgerSearch = () => {
    ui.search = lSearch.value;
    const pos = lSearch.selectionStart ?? lSearch.value.length;
    renderLedger(container, ctx);
    const el = container.querySelector("#lSearch");
    if (el) {
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  };
  lSearch?.addEventListener("input", (e) => { if (!e.isComposing) applyLedgerSearch(); });
  lSearch?.addEventListener("compositionend", applyLedgerSearch);
  container.querySelector("#lCat").addEventListener("change", (e) => {
    ui.filterCat = e.target.value;
    renderLedger(container, ctx);
  });
  container.querySelector("#lSupplier")?.addEventListener("change", (e) => {
    ui.filterSupplier = e.target.value;
    renderLedger(container, ctx);
  });
  container.querySelector("#lShowInactive").addEventListener("change", (e) => {
    ui.showInactive = e.target.checked;
    renderLedger(container, ctx);
  });
  container.querySelector("#lUndo").addEventListener("click", () => {
    if (store.undo()) ctx.toast("실행 취소됨");
  });
  container.querySelector("#lRedo").addEventListener("click", () => {
    if (store.redo()) ctx.toast("다시 실행됨");
  });
  container.querySelector("#lToggleView")?.addEventListener("click", () => {
    ui.mobileCardMode = !ui.mobileCardMode;
    renderLedger(container, ctx);
  });

  if (isMobile && ui.mobileCardMode) {
    bindMobileEvents(container, curMk, dim, ctx);
  } else {
    bindDesktopGridEvents(container, curMk, dim, visibleProds, ctx);
    if (!ui.selected && curMk === refDate.slice(0, 7).replace("-", ".")) {
      requestAnimationFrame(() => scrollToToday(container));
    }
  }
}

function scrollToToday(container) {
  const row = container.querySelector("tr.row-today");
  const wrap = container.querySelector("#ledgerGridWrap");
  if (row && wrap) {
    wrap.scrollTop = Math.max(0, row.offsetTop - 160);
  }
}

function statusDotColor(st) {
  if (st === "negative") return "#7f1d1d";
  if (st === "danger") return "#dc2626";
  if (st === "warn") return "#f59e0b";
  if (st === "ok") return "#10b981";
  return "#94a3b8";
}

function buildDesktopTableHtml(mk, monthNum, dim, prods, md, calc, metrics, refDate, weather) {
  const statusColor = (p) => statusDotColor(metrics[p.id]?.status);
  const prodHeaders = prods
    .map(
      (p) =>
        `<th colspan="4" class="col-end" style="background:${p.color};" title="${escapeHtml(p.name)} (${escapeHtml(p.category || "")}) · 일평균 ${metrics[p.id]?.dailyAvg?.toFixed(1) ?? 0}">
          ${escapeHtml(p.name)}<span class="ledger-status-pill" style="background:${statusColor(p)};"></span>
        </th>`
    )
    .join("");

  const subHeaders = prods
    .map(
      () =>
        `<th class="sub-in">입고</th><th class="sub-out">출고</th><th class="sub-add">추가</th><th class="sub-stk col-end">재고</th>`
    )
    .join("");

  // Prev row
  const prevCells = prods
    .map((p) => {
      const val = calc.prev[p.id] ?? 0;
      const isOv = md.prevOverride && md.prevOverride[p.id] !== undefined;
      const nt = md.notes?.[`prev:${p.id}:stk`];
      return `
        <td></td><td></td><td></td>
        <td class="cell-stk col-end editable ${nt ? "has-note" : ""}"
            data-rt="prev" data-pid="${p.id}" data-f="stk"
            title="${isOv ? "수동 지정 전월재고 (비우면 자동이월)" : "전월 정산에서 자동 이월 (더블클릭 수정)"}${nt ? "\n메모: " + escapeHtml(nt) : ""}">
          ${fmtNum(val, true)}${isOv ? `<sup style="font-size:8px;color:#b45309;">*</sup>` : ""}
        </td>`;
    })
    .join("");

  // Daily rows
  let bodyRows = `
    <tr class="row-prev">
      <td class="sticky-date" colspan="3">전월재고</td>
      ${prevCells}
    </tr>
  `;

  for (let d = 1; d <= dim; d++) {
    const dk = pad2(d);
    const iso = isoFromMonthDay(mk, d);
    const dow = weekdayOf(iso);
    const wd = weekdayKo(iso);
    const hol = KR_HOLIDAYS[iso];
    const isToday = iso === refDate;
    const isFuture = iso > refDate;
    const wx = weather?.[iso];
    const wxHtml = wx ? `${weatherIcon(wx[4], wx[0])}${Math.round(wx[0])}°` : "";

    const cls = [
      dow === 0 || dow === 6 ? "row-wknd" : "",
      dow === 6 ? "row-sat" : "",
      hol ? "row-hol" : "",
      isToday ? "row-today" : "",
      isFuture ? "row-future" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const cells = prods
      .map((p) => {
        const rec = md.days?.[dk]?.[p.id] || [null, null, null];
        const stk = calc.daily[dk]?.[p.id] ?? 0;
        const nIn = md.notes?.[`${dk}:${p.id}:in`];
        const nOut = md.notes?.[`${dk}:${p.id}:out`];
        const nAdd = md.notes?.[`${dk}:${p.id}:add`];
        const nStk = md.notes?.[`${dk}:${p.id}:stk`];
        return `
          <td class="cell-in editable ${nIn ? "has-note" : ""}" data-rt="${dk}" data-pid="${p.id}" data-f="in" ${nIn ? `title="${escapeHtml(nIn)}"` : ""}>${fmtNum(rec[0])}</td>
          <td class="cell-out editable ${nOut ? "has-note" : ""}" data-rt="${dk}" data-pid="${p.id}" data-f="out" ${nOut ? `title="${escapeHtml(nOut)}"` : ""}>${fmtNum(rec[1])}</td>
          <td class="cell-add editable ${nAdd ? "has-note" : ""}" data-rt="${dk}" data-pid="${p.id}" data-f="add" ${nAdd ? `title="${escapeHtml(nAdd)}"` : ""}>${fmtNum(rec[2])}</td>
          <td class="cell-stk col-end ${stk < 0 ? "stk-neg" : ""} ${nStk ? "has-note" : ""}" data-rt="${dk}" data-pid="${p.id}" data-f="stk" ${nStk ? `title="${escapeHtml(nStk)}"` : ""}>${fmtNum(stk, true)}</td>`;
      })
      .join("");

    bodyRows += `
      <tr class="${cls}" data-day="${dk}">
        <td class="sticky-date" title="${hol ? escapeHtml(hol.name) : iso}">${monthNum}월 ${dk}일</td>
        <td class="sticky-dow" title="${hol ? escapeHtml(hol.name) : ""}">${wd}</td>
        <td class="sticky-wx" title="${wx ? `평균 ${wx[0]}°C (최저 ${wx[1]}° / 최고 ${wx[2]}°${wx[3] ? " / 강수 " + wx[3] + "mm" : ""})` : "기온 미수집"}">${wxHtml}</td>
        ${cells}
      </tr>`;
  }

  // Settlement row
  const settleCells = prods
    .map((p) => {
      const sr = md.settlement?.[p.id] || [null, null];
      const closing = calc.closing[p.id] ?? 0;
      const nIn = md.notes?.[`settle:${p.id}:in`];
      const nAdd = md.notes?.[`settle:${p.id}:add`];
      const nStk = md.notes?.[`settle:${p.id}:stk`];
      return `
        <td class="cell-in editable ${nIn ? "has-note" : ""}" data-rt="settle" data-pid="${p.id}" data-f="in" title="정산 추가(+)${nIn ? "\n" + escapeHtml(nIn) : ""}">${fmtNum(sr[0])}</td>
        <td style="color:#94a3b8;text-align:center;">-</td>
        <td class="cell-add editable ${nAdd ? "has-note" : ""}" data-rt="settle" data-pid="${p.id}" data-f="add" title="정산 차감(-)${nAdd ? "\n" + escapeHtml(nAdd) : ""}">${fmtNum(sr[1])}</td>
        <td class="cell-stk col-end ${closing < 0 ? "stk-neg" : ""} ${nStk ? "has-note" : ""}" data-rt="settle" data-pid="${p.id}" data-f="stk" ${nStk ? `title="${escapeHtml(nStk)}"` : ""}>${fmtNum(closing, true)}</td>`;
    })
    .join("");

  bodyRows += `
    <tr class="row-settle">
      <td class="sticky-date" colspan="3">월 재고 정산</td>
      ${settleCells}
    </tr>
  `;

  return `
    <table class="ledger-table" id="ledgerTable" tabindex="0">
      <thead>
        <tr class="hdr-prod">
          <th class="sticky-corner" colspan="3" rowspan="2">날 짜</th>
          ${prodHeaders}
        </tr>
        <tr class="hdr-sub">
          ${subHeaders}
        </tr>
      </thead>
      <tbody>
        ${bodyRows}
      </tbody>
    </table>
  `;
}

function bindDesktopGridEvents(container, mk, dim, prods, ctx) {
  const table = container.querySelector("#ledgerTable");
  if (!table) return;

  // Map rowTypes to index: 0=prev, 1..dim=days, dim+1=settle
  const rowTypes = ["prev"];
  for (let d = 1; d <= dim; d++) rowTypes.push(pad2(d));
  rowTypes.push("settle");

  const getCellEl = (r, c) => {
    const rt = rowTypes[r];
    if (!rt) return null;
    const pid = prods[Math.floor(c / 4)]?.id;
    const f = ["in", "out", "add", "stk"][c % 4];
    if (!pid) return null;
    return table.querySelector(`td[data-rt="${rt}"][data-pid="${pid}"][data-f="${f}"]`);
  };

  const selectCell = (td) => {
    if (!td) return;
    table.querySelectorAll("td.cell-selected").forEach((x) => x.classList.remove("cell-selected"));
    td.classList.add("cell-selected");
    const r = rowTypes.indexOf(td.dataset.rt);
    const pIdx = prods.findIndex((p) => p.id === td.dataset.pid);
    const fIdx = ["in", "out", "add", "stk"].indexOf(td.dataset.f);
    ui.selected = { r, c: pIdx * 4 + fIdx };
    td.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const startEdit = (td, initialChar = null) => {
    if (!td || !td.classList.contains("editable")) return;
    if (ui.editing) return;
    ui.editing = true;
    const rt = td.dataset.rt;
    const pid = td.dataset.pid;
    const f = td.dataset.f;
    const md = store.state.months[mk];
    let curVal = "";
    if (rt === "prev") {
      curVal = md?.prevOverride?.[pid] ?? "";
    } else if (rt === "settle") {
      const sr = md?.settlement?.[pid];
      curVal = sr ? (sr[f === "in" ? 0 : 1] ?? "") : "";
    } else {
      const rec = md?.days?.[rt]?.[pid];
      curVal = rec ? (rec[f === "in" ? 0 : f === "out" ? 1 : 2] ?? "") : "";
    }

    const inp = document.createElement("input");
    inp.type = "text";
    inp.inputMode = "decimal";
    inp.className = "cell-editor";
    inp.value = initialChar !== null ? initialChar : String(curVal);
    td.appendChild(inp);
    inp.focus();
    if (initialChar === null) inp.select();

    let finished = false;
    const finish = (commit, moveDir = null) => {
      if (finished) return;
      finished = true;
      ui.editing = false;
      const raw = inp.value;
      inp.remove();
      if (commit) {
        const parsed = parseNumericInput(raw);
        if (parsed === undefined) {
          ctx.toast(`숫자 또는 수식(=30+15)만 입력할 수 있습니다: "${raw}"`, "err");
        } else {
          store.setCell(mk, rt, pid, f, parsed, { source: "manual" });
        }
      }
      if (moveDir && ui.selected) {
        const [dr, dc] = moveDir;
        const nr = Math.max(0, Math.min(rowTypes.length - 1, ui.selected.r + dr));
        const nc = Math.max(0, Math.min(prods.length * 4 - 1, ui.selected.c + dc));
        ui.selected = { r: nr, c: nc };
        requestAnimationFrame(() => {
          const nt = container.querySelector("#ledgerTable");
          if (!nt) return;
          const nrt = rowTypes[nr];
          const npid = prods[Math.floor(nc / 4)]?.id;
          const nf = ["in", "out", "add", "stk"][nc % 4];
          const nextEl = nt.querySelector(`td[data-rt="${nrt}"][data-pid="${npid}"][data-f="${nf}"]`);
          if (nextEl) {
            nt.querySelectorAll("td.cell-selected").forEach((x) => x.classList.remove("cell-selected"));
            nextEl.classList.add("cell-selected");
            nextEl.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
          nt.focus({ preventScroll: true });
        });
      }
    };

    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true, [e.shiftKey ? -1 : 1, 0]);
      } else if (e.key === "Tab") {
        e.preventDefault();
        finish(true, [0, e.shiftKey ? -1 : 1]);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false, [0, 0]);
      }
    });
    inp.addEventListener("blur", () => finish(true, null));
  };

  table.addEventListener("click", (e) => {
    const td = e.target.closest("td[data-rt]");
    if (!td) return;
    selectCell(td);
    table.focus({ preventScroll: true });
  });

  table.addEventListener("dblclick", (e) => {
    const td = e.target.closest("td.editable");
    if (!td) return;
    selectCell(td);
    startEdit(td);
  });

  table.addEventListener("contextmenu", (e) => {
    const td = e.target.closest("td[data-rt]");
    if (!td) return;
    e.preventDefault();
    const rt = td.dataset.rt;
    const pid = td.dataset.pid;
    const f = td.dataset.f;
    const prod = prods.find((p) => p.id === pid);
    const cur = store.state.months[mk]?.notes?.[`${rt}:${pid}:${f}`] || "";
    const label = `${mk}${rt === "prev" ? " 전월" : rt === "settle" ? " 정산" : "." + rt} ${prod?.name || ""} ${fieldLabel(f)}`;
    const next = prompt(`[셀 메모] ${label}\n(비우고 확인하면 메모 삭제)`, cur);
    if (next === null) return;
    store.setNote(mk, rt, pid, f, next);
    ctx.toast(next.trim() ? "메모를 저장했습니다." : "메모를 삭제했습니다.", "ok");
  });

  table.addEventListener("keydown", (e) => {
    if (ui.editing || !ui.selected) return;
    const { r, c } = ui.selected;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (store.undo()) ctx.toast("실행 취소됨");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      if (store.redo()) ctx.toast("다시 실행됨");
      return;
    }
    const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (move) {
      e.preventDefault();
      let nr = r + move[0];
      let nc = c + move[1];
      nr = Math.max(0, Math.min(rowTypes.length - 1, nr));
      nc = Math.max(0, Math.min(prods.length * 4 - 1, nc));
      const el = getCellEl(nr, nc);
      if (el) selectCell(el);
      return;
    }
    const curEl = getCellEl(r, c);
    if (!curEl) return;
    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit(curEl);
    } else if (e.key === "Tab") {
      e.preventDefault();
      const nc = Math.max(0, Math.min(prods.length * 4 - 1, c + (e.shiftKey ? -1 : 1)));
      const el = getCellEl(r, nc);
      if (el) selectCell(el);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (curEl.classList.contains("editable")) {
        e.preventDefault();
        store.setCell(mk, curEl.dataset.rt, curEl.dataset.pid, curEl.dataset.f, null);
      }
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9=+\-.]$/.test(e.key)) {
      if (curEl.classList.contains("editable")) {
        e.preventDefault();
        startEdit(curEl, e.key);
      }
    }
  });

  // Restore selection ring after rerender
  if (ui.selected) {
    const el = getCellEl(ui.selected.r, ui.selected.c);
    if (el) el.classList.add("cell-selected");
  }
}

function buildMobileCardsHtml(mk, monthNum, dim, prods, md, calc, metrics, refDate, weather) {
  const dayOpts = [];
  for (let d = 1; d <= dim; d++) {
    const dk = pad2(d);
    const iso = isoFromMonthDay(mk, d);
    const hol = KR_HOLIDAYS[iso];
    dayOpts.push(
      `<option value="${dk}" ${ui.mobileDay === dk ? "selected" : ""}>${monthNum}월 ${d}일 (${weekdayKo(iso)})${hol ? " · " + hol.name : ""}${iso === refDate ? " [오늘]" : ""}</option>`
    );
  }
  dayOpts.push(`<option value="settle" ${ui.mobileDay === "settle" ? "selected" : ""}>★ 월 재고 정산</option>`);

  const isSettle = ui.mobileDay === "settle";
  const iso = isSettle ? "" : isoFromMonthDay(mk, Number(ui.mobileDay));
  const wx = iso ? weather?.[iso] : null;

  const cards = prods
    .map((p) => {
      const m = metrics[p.id];
      const rec = isSettle
        ? [md.settlement?.[p.id]?.[0] ?? null, null, md.settlement?.[p.id]?.[1] ?? null]
        : md.days?.[ui.mobileDay]?.[p.id] || [null, null, null];
      const stk = isSettle ? (calc.closing[p.id] ?? 0) : (calc.daily[ui.mobileDay]?.[p.id] ?? 0);
      return `
        <div class="m-item-card">
          <div class="m-item-top">
            <div class="m-item-name">
              <span class="swatch" style="background:${p.color};"></span>
              <span>${escapeHtml(p.name)}</span>
              <span class="ledger-status-pill" style="background:${statusDotColor(m?.status)};"></span>
            </div>
            <span style="font-size:11.5px;color:var(--muted);">일평균 ${m ? m.dailyAvg.toFixed(1) : "-"}</span>
          </div>
          <div class="m-inputs">
            <div class="m-field f-in">
              <label>${isSettle ? "정산+" : "입고"}</label>
              <input type="text" inputmode="decimal" data-m-pid="${p.id}" data-m-f="in" value="${rec[0] ?? ""}" placeholder="-" />
            </div>
            <div class="m-field f-out">
              <label>출고</label>
              ${isSettle ? `<div class="m-stk-box" style="color:#94a3b8;">-</div>` : `<input type="text" inputmode="decimal" data-m-pid="${p.id}" data-m-f="out" value="${rec[1] ?? ""}" placeholder="-" />`}
            </div>
            <div class="m-field f-add">
              <label>${isSettle ? "정산-" : "추가"}</label>
              <input type="text" inputmode="decimal" data-m-pid="${p.id}" data-m-f="add" value="${rec[2] ?? ""}" placeholder="-" />
            </div>
            <div class="m-field f-stk">
              <label>재고</label>
              <div class="m-stk-box" style="${stk < 0 ? "background:#fecaca;color:#7f1d1d;" : ""}">${fmtNum(stk, true)}</div>
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="toolbar" style="margin-bottom:10px;justify-content:space-between;">
      <button class="btn btn-sm" id="mPrevD">◀</button>
      <select id="mDaySel" style="flex:1;font-weight:700;">${dayOpts.join("")}</select>
      <button class="btn btn-sm" id="mNextD">▶</button>
    </div>
    ${wx ? `<div style="font-size:12px;color:var(--muted);margin-bottom:8px;text-align:center;">${weatherIcon(wx[4], wx[0])} 평균 ${wx[0]}°C (최저 ${wx[1]}° / 최고 ${wx[2]}°${wx[3] ? ` · 강수 ${wx[3]}mm` : ""})</div>` : ""}
    ${cards}
  `;
}

function bindMobileEvents(container, mk, dim, ctx) {
  const order = [];
  for (let d = 1; d <= dim; d++) order.push(pad2(d));
  order.push("settle");

  container.querySelector("#mPrevD")?.addEventListener("click", () => {
    const i = order.indexOf(ui.mobileDay);
    if (i > 0) {
      ui.mobileDay = order[i - 1];
      renderLedger(container, ctx);
    }
  });
  container.querySelector("#mNextD")?.addEventListener("click", () => {
    const i = order.indexOf(ui.mobileDay);
    if (i >= 0 && i < order.length - 1) {
      ui.mobileDay = order[i + 1];
      renderLedger(container, ctx);
    }
  });
  container.querySelector("#mDaySel")?.addEventListener("change", (e) => {
    ui.mobileDay = e.target.value;
    renderLedger(container, ctx);
  });
  container.querySelectorAll("input[data-m-pid]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const parsed = parseNumericInput(inp.value);
      if (parsed === undefined) {
        ctx.toast("숫자 또는 수식만 입력할 수 있습니다.", "err");
        renderLedger(container, ctx);
        return;
      }
      store.setCell(mk, ui.mobileDay, inp.dataset.mPid, inp.dataset.mF, parsed);
    });
  });
}
