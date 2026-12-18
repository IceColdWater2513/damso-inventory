/** 모달 UI 모음: 익스트림포스 연동/매핑, 엑셀 내보내기/가져오기/차이비교(Diff), 품목관리, 설정/구글시트/이력 */

import {
  COLOR_PRESETS,
  WEEKDAYS_KO,
  addDays,
  escapeHtml,
  fmtNum,
  monthKeyFromIso,
  pad2,
  parseNumericInput,
  weekdayKo,
  weekdayOf,
} from "./config.js";
import { computeAllLedgers, getStockSnapshot } from "./calc.js";
import { MAIN_BOOK_ID, ensureMonth, store } from "./store.js";
import {
  compareBooksInRange,
  diffParsedAgainstState,
  exportWorkbookToXlsx,
  parseWorkbookFromBuffer,
  triggerDownload,
} from "./excel.js";
import {
  cancelEposJob,
  checkBridgeHealth,
  fetchEposCatalog,
  getEposJob,
  launchBridgeProtocol,
  mapEposDayRows,
  queryEposDay,
  shutdownBridge,
  startEposRangeJob,
  suggestEposMatches,
} from "./epos.js";
import { pingCloud, pullAllFromCloud, pushAllToCloud, pushDirtyToCloud } from "./sync.js";

const backdrop = () => document.getElementById("modalBackdrop");
const box = () => document.getElementById("modalBox");
const titleEl = () => document.getElementById("modalTitle");
const bodyEl = () => document.getElementById("modalBody");
const footerEl = () => document.getElementById("modalFooter");

let _onModalClose = null;

export function openModal({ title, html, footerHtml = "", size = "md", onClose = null }) {
  _onModalClose = onClose;
  titleEl().textContent = title;
  bodyEl().innerHTML = html;
  box().className = "modal-box" + (size === "lg" ? " modal-lg" : size === "sm" ? " modal-sm" : "");
  if (footerHtml) {
    footerEl().innerHTML = footerHtml;
    footerEl().classList.remove("hidden");
  } else {
    footerEl().innerHTML = "";
    footerEl().classList.add("hidden");
  }
  backdrop().classList.remove("hidden");
}

export function closeModal() {
  if (_onModalClose) {
    const fn = _onModalClose;
    _onModalClose = null;
    try { fn(); } catch {}
  }
  backdrop().classList.add("hidden");
  bodyEl().innerHTML = "";
  footerEl().innerHTML = "";
}

/* ============================================================================
 * 1. 엑셀 내보내기 / 가져오기 / 차이 비교 (Diff)
 * ============================================================================ */
export function openExcelModal(ctx, initialTab = "export") {
  let activeTab = initialTab;
  let parsed = null;
  let parsedName = "";
  let ignoreBlankZero = true;
  let diffRes = null;
  let selectedDiffIds = new Set();
  let filterMonth = "all";

  const render = () => {
    const months = Object.keys(store.state.months).sort();
    const hasData = store.state.products.length > 0 && months.length > 0;
    const refDate = store.getReferenceDate();
    const activeBook = store.getActiveBook();
    const safeBookName = (activeBook?.name || "전산재고").replace(/[\\/:*?"<>|]/g, "_");

    let content = "";
    if (activeTab === "export") {
      content = `
        <p style="margin-top:0;color:var(--muted);font-size:13px;">
          현재 선택된 <b>[${escapeHtml(activeBook?.name || "메인 전산재고")}]</b>를 기존 전산재고 엑셀과 동일한 양식(품목 색상, 전월재고 수식, 일별 수식, 월 재고 정산, 셀 메모)으로 내보냅니다.<br/>
          <strong>하단의 일평균/주평균 행은 제외됩니다.</strong>
        </p>
        ${
          !hasData
            ? `<div class="banner banner-warn">내보낼 데이터가 없습니다.</div>`
            : `
          <div class="form-row">
            <label>저장할 파일명 (확장자 제외)</label>
            <input type="text" id="exFileName" value="${escapeHtml(safeBookName)}_${refDate}" />
          </div>
          <div class="form-row">
            <label>내보낼 월 선택</label>
            <div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-soft);border-radius:8px;background:#f8fafc;">
              <label style="font-weight:700;cursor:pointer;"><input type="checkbox" id="exAllM" checked /> 전체 (${months.length}개월)</label>
              <span style="width:100%;height:0;"></span>
              ${months.map((m) => `<label style="cursor:pointer;"><input type="checkbox" class="ex-m" value="${m}" checked /> ${m}</label>`).join("")}
            </div>
          </div>
          <div class="toolbar" style="margin:10px 0;">
            <label class="field-inline" style="cursor:pointer;"><input type="checkbox" id="exCopySheet" /> '복사용' 빈 시트 포함</label>
            <label class="field-inline" style="cursor:pointer;"><input type="checkbox" id="exAllProds" /> 모든 월에 전체 ${store.state.products.length}품목 동일 배치</label>
          </div>
          <div class="toolbar" style="margin-top:16px;">
            <button class="btn btn-primary" id="exRunBtn">📗 엑셀(.xlsx) 다운로드</button>
            <button class="btn" id="exJsonBtn">💾 전체 JSON 백업</button>
          </div>
        `
        }
      `;
    } else if (activeTab === "import" || activeTab === "diff") {
      const isDiff = activeTab === "diff";
      content = `
        <div class="dropzone" id="exDrop">
          <div style="font-size:26px;">${isDiff ? "🔍" : "📥"}</div>
          <strong>${parsedName ? `선택됨: ${escapeHtml(parsedName)}` : isDiff ? "비교할 엑셀(.xlsx) 파일을 끌어다 놓거나 클릭" : "불러올 엑셀(.xlsx) 또는 백업(.json) 파일 선택"}</strong>
          <div class="form-hint" style="margin-top:4px;">
            ${isDiff ? "현재 웹 데이터와 셀 단위로 비교해 다른 부분만 찾아 선택 반영합니다." : "YYYY.MM 시트를 자동 인식하며 셀 메모와 정산도 함께 불러옵니다. (하단 평균행 자동 제외)"}
          </div>
          <input type="file" id="exFile" accept="${isDiff ? ".xlsx" : ".xlsx,.json"}" class="hidden" />
        </div>
        <div id="exParseArea" style="margin-top:14px;">
          ${renderParsedArea()}
        </div>
      `;
    }

    openModal({
      title: "엑셀 내보내기 · 가져오기 · 차이 비교",
      size: "lg",
      html: `
        <div class="tab-strip">
          <button class="tab-pill ${activeTab === "export" ? "active" : ""}" data-tab="export">엑셀 내보내기</button>
          <button class="tab-pill ${activeTab === "import" ? "active" : ""}" data-tab="import">엑셀/백업 가져오기</button>
          <button class="tab-pill ${activeTab === "diff" ? "active" : ""}" data-tab="diff">웹 vs 엑셀 차이 비교</button>
        </div>
        ${content}
      `,
    });

    const b = bodyEl();
    b.querySelectorAll("[data-tab]").forEach((btn) =>
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        if (activeTab === "diff" && parsed) recomputeDiff();
        render();
      })
    );

    if (activeTab === "export" && hasData) {
      b.querySelector("#exAllM").addEventListener("change", (e) => {
        b.querySelectorAll(".ex-m").forEach((c) => (c.checked = e.target.checked));
      });
      b.querySelector("#exRunBtn").addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        const chosen = [...b.querySelectorAll(".ex-m:checked")].map((c) => c.value);
        if (!chosen.length) return ctx.toast("최소 1개 월을 선택하세요.", "warn");
        btn.disabled = true;
        btn.textContent = "생성 중...";
        try {
          const blob = await exportWorkbookToXlsx(store.state, {
            monthKeys: chosen,
            includeCopySheet: b.querySelector("#exCopySheet").checked,
            allProductsPerSheet: b.querySelector("#exAllProds").checked,
          });
          const fname = (b.querySelector("#exFileName")?.value || `${safeBookName}_${refDate}`).trim().replace(/[\\/:*?"<>|]/g, "_");
          triggerDownload(blob, `${fname}.xlsx`);
          ctx.toast(`엑셀 내보내기 완료 (${chosen.length}개월)`, "ok");
        } catch (err) {
          ctx.toast(`내보내기 실패: ${err.message}`, "err");
        } finally {
          btn.disabled = false;
          btn.textContent = "📗 엑셀(.xlsx) 다운로드";
        }
      });
      b.querySelector("#exJsonBtn").addEventListener("click", () => {
        const snap = store.getBookStateSnapshot(store.activeBookId);
        const fname = (b.querySelector("#exFileName")?.value || `${safeBookName}_${refDate}`).trim().replace(/[\\/:*?"<>|]/g, "_");
        const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
        triggerDownload(blob, `${fname}.json`);
        ctx.toast("JSON 백업 다운로드 완료", "ok");
      });
    } else if (activeTab === "import" || activeTab === "diff") {
      const drop = b.querySelector("#exDrop");
      const fileInp = b.querySelector("#exFile");
      drop.addEventListener("click", () => fileInp.click());
      drop.addEventListener("dragover", (e) => {
        e.preventDefault();
        drop.classList.add("dragover");
      });
      drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
      drop.addEventListener("drop", (e) => {
        e.preventDefault();
        drop.classList.remove("dragover");
        if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0]);
      });
      fileInp.addEventListener("change", (e) => {
        if (e.target.files?.[0]) handleFile(e.target.files[0]);
      });
      bindParsedAreaEvents();
    }
  };

  const handleFile = async (file) => {
    parsedName = file.name;
    try {
      if (file.name.toLowerCase().endsWith(".json")) {
        const txt = await file.text();
        const obj = JSON.parse(txt);
        if (!obj.products || !obj.months) throw new Error("올바른 전산재고 백업 JSON이 아닙니다.");
        if (!confirm(`"${file.name}" 백업으로 현재 로컬 데이터를 모두 교체할까요?`)) return;
        store.replaceAllData(obj, { markAllDirty: true, logSummary: `JSON 백업 복원: ${file.name}` });
        ctx.toast("백업 복원 완료!", "ok");
        closeModal();
        return;
      }
      ctx.toast("엑셀 분석 중...", "info");
      const buf = await file.arrayBuffer();
      parsed = await parseWorkbookFromBuffer(buf, store.state.products);
      recomputeDiff();
      render();
    } catch (err) {
      ctx.toast(`파일 읽기 실패: ${err.message}`, "err");
    }
  };

  const recomputeDiff = () => {
    if (!parsed) return;
    diffRes = diffParsedAgainstState(parsed, store.state, { ignoreBlankZero });
    selectedDiffIds = new Set(diffRes.diffs.map((d) => d.id));
  };

  const renderParsedArea = () => {
    if (!parsed) return "";
    const sm = parsed.summary;
    if (activeTab === "import") {
      const activeBook = store.getActiveBook();
      const defaultSubName = parsedName.replace(/\.(xlsx|json)$/i, "") || "서브 전산재고";
      return `
        <div class="banner banner-ok">
          <div>
            <strong>파싱 완료:</strong> ${sm.monthCount}개월 (${sm.monthKeys[0]} ~ ${sm.monthKeys[sm.monthKeys.length - 1]}) ·
            품목 ${sm.productCount}개 · 셀 메모 ${sm.noteCount}건
            ${diffRes ? ` · 현재 장부와 차이 ${diffRes.diffs.length}건` : ""}
          </div>
          ${diffRes && store.state.products.length ? `<button class="btn btn-sm" id="impGoDiff">차이 먼저 보기</button>` : ""}
        </div>
        <div class="form-row">
          <label>가져올 월 선택 (2024·2025년 추가 시 기존 2026년 데이터는 유지됩니다)</label>
          <div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-soft);border-radius:8px;background:#f8fafc;">
            ${sm.monthKeys.map((m) => `<label style="cursor:pointer;"><input type="checkbox" class="imp-m" value="${m}" checked /> ${m}</label>`).join("")}
          </div>
        </div>
        <div class="toolbar" style="margin-top:12px;">
          <button class="btn btn-primary" id="impApplyBtn">현재 장부 [${escapeHtml(activeBook?.name || "메인 전산재고")}]에 병합 추가</button>
          <input type="text" id="impSubName" value="${escapeHtml(defaultSubName)}" class="input-sm" placeholder="서브 장부 이름" style="min-width:160px;" />
          <button class="btn btn-amber" id="impAsSubBtn">새 서브 전산재고로 저장</button>
        </div>
        <div class="form-hint" style="margin-top:6px;">※ 2024·2025년 과거 데이터를 메인에 합쳐서 기온·명절 3개년 분석을 하려면 <b>[현재 장부에 병합 추가]</b>를, 별도로 보관·대조하려면 <b>[새 서브 전산재고로 저장]</b>을 선택하세요.</div>
      `;
    }

    // Diff tab
    const dlist = diffRes.diffs.filter((d) => filterMonth === "all" || d.month === filterMonth);
    const diffMonths = [...new Set(diffRes.diffs.map((d) => d.month))].sort();
    return `
      <div class="toolbar" style="margin-bottom:10px;">
        <span class="badge ${diffRes.diffs.length ? "badge-warn" : "badge-ok"}">
          ${diffRes.diffs.length ? `차이 ${diffRes.diffs.length}건 발견` : "✅ 현재 웹과 완전히 일치합니다!"}
        </span>
        ${diffRes.newProducts.length ? `<span class="badge badge-blue">신규 품목 ${diffRes.newProducts.length}개</span>` : ""}
        ${diffRes.parsedOnlyMonths.length ? `<span class="badge badge-blue">엑셀에만 있는 월: ${diffRes.parsedOnlyMonths.join(", ")}</span>` : ""}
        ${diffRes.webOnlyMonths.length ? `<span class="badge badge-idle">웹에만 있는 월: ${diffRes.webOnlyMonths.join(", ")}</span>` : ""}
        <label class="field-inline" style="margin-left:auto;cursor:pointer;">
          <input type="checkbox" id="diffIgnZero" ${ignoreBlankZero ? "checked" : ""} />
          빈칸 ↔ 0 무시
        </label>
        <select id="diffFilterM" class="input-sm">
          <option value="all">전체 월</option>
          ${diffMonths.map((m) => `<option value="${m}" ${filterMonth === m ? "selected" : ""}>${m}</option>`).join("")}
        </select>
      </div>
      ${
        dlist.length
          ? `
        <div class="table-wrap" style="max-height:340px;">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:30px;"><input type="checkbox" id="diffAll" ${dlist.every((d) => selectedDiffIds.has(d.id)) ? "checked" : ""} /></th>
                <th>월</th>
                <th>일자</th>
                <th>품목</th>
                <th>항목</th>
                <th class="num">현재 웹</th>
                <th class="num">엑셀 값</th>
                <th class="num">차이</th>
              </tr>
            </thead>
            <tbody>
              ${dlist
                .slice(0, 500)
                .map((d) => {
                  const isNote = d.kind === "note";
                  const delta =
                    !isNote && (typeof d.webVal === "number" || typeof d.excelVal === "number")
                      ? (Number(d.excelVal) || 0) - (Number(d.webVal) || 0)
                      : null;
                  return `<tr>
                    <td><input type="checkbox" class="diff-cb" value="${escapeHtml(d.id)}" ${selectedDiffIds.has(d.id) ? "checked" : ""} /></td>
                    <td>${d.month}</td>
                    <td>${d.rowLabel}</td>
                    <td><strong>${escapeHtml(d.productName)}</strong></td>
                    <td>${d.fieldLabel}</td>
                    <td class="num" style="color:var(--muted);">${isNote ? escapeHtml(d.webVal || "(없음)") : d.webVal === null ? "(빈칸)" : fmtNum(d.webVal)}</td>
                    <td class="num" style="font-weight:800;color:var(--navy);">${isNote ? escapeHtml(d.excelVal || "(없음)") : d.excelVal === null ? "(빈칸)" : fmtNum(d.excelVal)}</td>
                    <td class="num">${delta !== null ? `<span class="${delta > 0 ? "pct-up" : "pct-down"}">${delta > 0 ? "+" : ""}${fmtNum(delta)}</span>` : ""}</td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>
        ${dlist.length > 500 ? `<div class="form-hint">상위 500건만 표시 중입니다. (전체 적용 시 선택된 모든 항목 반영)</div>` : ""}
        <div class="toolbar" style="margin-top:12px;">
          <button class="btn btn-primary" id="diffApplyBtn">선택 항목(${selectedDiffIds.size}건)을 엑셀 값으로 반영</button>
          <button class="btn" id="diffNoneBtn">전체 해제</button>
        </div>
      `
          : ""
      }
    `;
  };

  const bindParsedAreaEvents = () => {
    const b = bodyEl();
    b.querySelector("#impGoDiff")?.addEventListener("click", () => {
      activeTab = "diff";
      render();
    });
    b.querySelector("#impApplyBtn")?.addEventListener("click", () => {
      const chosen = [...b.querySelectorAll(".imp-m:checked")].map((c) => c.value);
      if (!chosen.length) return ctx.toast("가져올 월을 선택하세요.", "warn");
      store.mutate(
        (s) => {
          // Merge products (preserve existing metadata, add new)
          const byId = new Map(s.products.map((p) => [p.id, p]));
          for (const pp of parsed.products) {
            if (!byId.has(pp.id)) s.products.push(structuredClone(pp));
          }
          for (const mk of chosen) {
            s.months[mk] = structuredClone(parsed.months[mk]);
          }
        },
        {
          dirtyMonths: chosen,
          dirtyMeta: true,
          reason: "replaceAll",
          log: { source: "excel", summary: `엑셀 가져오기: ${parsedName} (${chosen.length}개월)` },
        }
      );
      ctx.toast(`엑셀 가져오기 완료 (${chosen.length}개월)`, "ok");
      closeModal();
    });
    b.querySelector("#impAsSubBtn")?.addEventListener("click", () => {
      const chosen = [...b.querySelectorAll(".imp-m:checked")].map((c) => c.value);
      if (!chosen.length) return ctx.toast("가져올 월을 선택하세요.", "warn");
      const name = (b.querySelector("#impSubName")?.value || "").trim() || parsedName.replace(/\.xlsx$/i, "") || "서브 전산재고";
      const subMonths = {};
      for (const mk of chosen) subMonths[mk] = structuredClone(parsed.months[mk]);
      store.createSubBook(name, { products: parsed.products, months: subMonths, switchTo: true });
      ctx.toast(`서브 전산재고 [${name}] 생성 완료 (${chosen.length}개월)`, "ok");
      closeModal();
    });
    b.querySelector("#diffIgnZero")?.addEventListener("change", (e) => {
      ignoreBlankZero = e.target.checked;
      recomputeDiff();
      render();
    });
    b.querySelector("#diffFilterM")?.addEventListener("change", (e) => {
      filterMonth = e.target.value;
      render();
    });
    b.querySelector("#diffAll")?.addEventListener("change", (e) => {
      const dlist = diffRes.diffs.filter((d) => filterMonth === "all" || d.month === filterMonth);
      dlist.forEach((d) => (e.target.checked ? selectedDiffIds.add(d.id) : selectedDiffIds.delete(d.id)));
      render();
    });
    b.querySelectorAll(".diff-cb").forEach((cb) => {
      cb.addEventListener("change", () => {
        if (cb.checked) selectedDiffIds.add(cb.value);
        else selectedDiffIds.delete(cb.value);
        const btn = b.querySelector("#diffApplyBtn");
        if (btn) btn.textContent = `선택 항목(${selectedDiffIds.size}건)을 엑셀 값으로 반영`;
      });
    });
    b.querySelector("#diffNoneBtn")?.addEventListener("click", () => {
      selectedDiffIds.clear();
      render();
    });
    b.querySelector("#diffApplyBtn")?.addEventListener("click", () => {
      if (!selectedDiffIds.size) return ctx.toast("반영할 항목을 선택하세요.", "warn");
      const toApply = diffRes.diffs.filter((d) => selectedDiffIds.has(d.id));
      const touched = new Set();
      store.mutate(
        (s) => {
          // Ensure any new product exists
          const byId = new Map(s.products.map((p) => [p.id, p]));
          for (const np of diffRes.newProducts) {
            if (!byId.has(np.id)) s.products.push(structuredClone(np));
          }
          for (const d of toApply) {
            const m = ensureMonth(s, d.month);
            touched.add(d.month);
            if (d.kind === "note") {
              const nk = `${d.rowType}:${d.pid}:${d.field}`;
              if (!d.excelVal) delete m.notes[nk];
              else m.notes[nk] = d.excelVal;
            } else if (d.kind === "prev") {
              if (d.excelVal === null) delete m.prevOverride[d.pid];
              else m.prevOverride[d.pid] = d.excelVal;
            } else if (d.kind === "settle") {
              const cur = m.settlement[d.pid] ? [...m.settlement[d.pid]] : [null, null];
              cur[d.field === "in" ? 0 : 1] = d.excelVal;
              if (cur[0] === null && cur[1] === null) delete m.settlement[d.pid];
              else m.settlement[d.pid] = cur;
            } else {
              if (!m.days[d.rowType]) m.days[d.rowType] = {};
              const cur = m.days[d.rowType][d.pid] ? [...m.days[d.rowType][d.pid]] : [null, null, null];
              const idx = d.field === "in" ? 0 : d.field === "out" ? 1 : 2;
              cur[idx] = d.excelVal;
              if (cur[0] === null && cur[1] === null && cur[2] === null) delete m.days[d.rowType][d.pid];
              else m.days[d.rowType][d.pid] = cur;
            }
          }
        },
        {
          dirtyMonths: [...touched],
          dirtyMeta: diffRes.newProducts.length > 0,
          reason: "replaceAll",
          log: { source: "excel_diff", summary: `엑셀 차이 ${toApply.length}건 반영 (${parsedName})` },
        }
      );
      ctx.toast(`${toApply.length}건을 엑셀 값으로 반영했습니다.`, "ok");
      closeModal();
    });
  };

  render();
}

/* ============================================================================
 * 2. 익스트림포스 연동 & 품목 매핑 (PC 전용)
 * ============================================================================ */
export function openEposModal(ctx, defaultStart = null, defaultEnd = null) {
  const ref = store.getReferenceDate();
  let tab = "sync"; // "sync" | "mapping"
  let startDate = defaultStart || ref;
  let endDate = defaultEnd || ref;
  let offsetDays = 1; // D+1 -> D+0
  let skipSat = true;
  let fillZero = true;
  let qtyField = store.state.settings.eposQtyField || "SEND_QTY";
  let health = ctx.bridgeHealth || { ok: false };
  let activeJob = null;
  let pollTimer = null;
  let launchTimer = null;
  let launching = false;
  let results = null; // [{ invDate, sendDate, rows }]
  let catalog = null;
  let suggestions = {};
  let busy = false;
  let statusMsg = "";

  const stopPoll = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (launchTimer) {
      clearInterval(launchTimer);
      launchTimer = null;
      launching = false;
    }
  };

  const render = () => {
    const isOk = health?.ok && health?.epos?.connected;
    const mappedCnt = store.state.products.filter((p) => p.eposCode).length;
    const unmappedActive = store.state.products.filter((p) => p.active && !p.eposCode);
    const hasOrdPrep = store.state.products.some((p) => p.active && p.eposSource === "ord_prep");
    const ordTrackNames = store.state.products.filter((p) => p.active && p.eposSource === "ord_prep").map((p) => p.name);

    let body = "";
    if (tab === "sync") {
      body = `
        <div class="banner ${isOk ? "banner-ok" : "banner-warn"}">
          <div>
            <strong>PC 로컬 브리지:</strong> ${health?.ok ? "실행 중" : launching ? "실행 대기 중..." : "미연결"} ·
            <strong>익스트림포스:</strong> ${escapeHtml(health?.epos?.message || "오른쪽 [PC 브리지 켜기] 버튼을 눌러주세요.")}
            ${
              isOk
                ? `<div style="font-size:11.5px;color:var(--muted);margin-top:2px;">탭 상태: 출고반품현황(${health.epos.tabOpen ? "열림" : "자동오픈 대기"}) · 출고준비-총상품(${health.epos.ordTabOpen ? "열림" : "자동오픈 대기"})${
                    hasOrdPrep ? ` · 투트랙 발주량 대상: <b>${escapeHtml(ordTrackNames.join(", "))}</b>` : ""
                  }</div>`
                : ""
            }
          </div>
          <div class="toolbar" style="gap:6px;">
            ${
              !health?.ok
                ? `<button class="btn btn-sm btn-amber" id="epLaunch" ${launching ? "disabled" : ""}>${launching ? "실행 중..." : "▶ PC 브리지 켜기"}</button>`
                : `<button class="btn btn-xs" id="epShutdown" title="백그라운드에서 실행 중인 PC 브리지를 종료합니다">브리지 끄기</button>`
            }
            <button class="btn btn-sm" id="epRecheck">다시 확인</button>
          </div>
        </div>

        ${
          !health?.ok
            ? `<div style="font-size:12.5px;color:var(--muted);margin-bottom:12px;line-height:1.55;">
                • <b>[▶ PC 브리지 켜기]</b> 클릭 시 브라우저 상단에 확인 팝업이 뜨면 <b>[열기]</b>를 눌러주세요. (<code>항상 허용</code> 체크 시 다음부터 바로 실행)<br/>
                • 새 PC에서는 최초 1회만 <code>bridge/웹버튼_연동등록.bat</code>을 실행해 주세요. (수동 실행: <code>bridge/브리지_실행.bat</code>)<br/>
                • Edge(IE 모드)에서 익스트림포스에 로그인되어 있어야 합니다. (모바일 미지원)
              </div>`
            : ""
        }

        <div class="form-grid" style="margin-bottom:10px;">
          <div class="form-row">
            <label>전산재고 시작일 (D+0)</label>
            <input type="date" id="epStart" value="${startDate}" />
            <span class="form-hint">익스트림포스 출고일: ${addDays(startDate, offsetDays)}</span>
          </div>
          <div class="form-row">
            <label>전산재고 종료일 (D+0)</label>
            <input type="date" id="epEnd" value="${endDate}" />
            <span class="form-hint">익스트림포스 출고일: ${addDays(endDate, offsetDays)}</span>
          </div>
          <div class="form-row">
            <label>출고일 오프셋</label>
            <select id="epOffset">
              <option value="1" ${offsetDays === 1 ? "selected" : ""}>D+1일 출고 → D+0일 재고 (기본)</option>
              <option value="0" ${offsetDays === 0 ? "selected" : ""}>당일 D+0 → D+0</option>
              <option value="2" ${offsetDays === 2 ? "selected" : ""}>D+2일 출고 → D+0일 재고</option>
            </select>
          </div>
          <div class="form-row">
            <label>반영 수량 기준</label>
            <select id="epQtyField">
              <option value="SEND_QTY" ${qtyField === "SEND_QTY" ? "selected" : ""}>출고수량 (SEND_QTY, 반품 알림)</option>
              <option value="REAL_QTY" ${qtyField === "REAL_QTY" ? "selected" : ""}>실출고수량 (출고 − 반품)</option>
            </select>
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:12px;">
          <label class="field-inline" style="cursor:pointer;"><input type="checkbox" id="epSkipSat" ${skipSat ? "checked" : ""} /> 토요일 건너뛰기 (출고 휴무)</label>
          <label class="field-inline" style="cursor:pointer;"><input type="checkbox" id="epFillZero" ${fillZero ? "checked" : ""} /> 출고 없는 매핑 품목은 0으로 입력</label>
          <button class="btn btn-sm" id="epSetToday">오늘만</button>
          <button class="btn btn-sm" id="epSetWeek">최근 7일</button>
        </div>

        <div class="toolbar" style="margin-bottom:12px;">
          <button class="btn btn-primary" id="epQueryBtn" ${!isOk || busy ? "disabled" : ""}>
            ${busy ? "조회 중..." : startDate === endDate ? `익스트림포스 조회 (${addDays(startDate, offsetDays)})` : `구간 일괄 조회 (${startDate} ~ ${endDate})`}
          </button>
          ${activeJob?.status === "running" ? `<button class="btn btn-danger btn-sm" id="epCancelBtn">중지</button>` : ""}
          <span style="font-size:12px;color:var(--muted);">매핑됨 ${mappedCnt}/${store.state.products.length}품목${unmappedActive.length ? ` · <b style="color:#b45309;">활성 미매핑 ${unmappedActive.length}</b>` : ""}</span>
        </div>

        ${
          activeJob && activeJob.total > 0
            ? `<div style="margin-bottom:12px;">
                <div style="font-size:12.5px;font-weight:700;">${escapeHtml(activeJob.currentLabel || "")}</div>
                <div class="progress-track"><div class="progress-fill" style="width:${Math.round((activeJob.completed / activeJob.total) * 100)}%;"></div></div>
              </div>`
            : statusMsg
              ? `<div style="font-size:12.5px;color:var(--muted);margin-bottom:10px;">${escapeHtml(statusMsg)}</div>`
              : ""
        }

        ${results ? renderEposPreview() : ""}
      `;
    } else {
      body = `
        <div class="toolbar" style="margin-bottom:10px;">
          <button class="btn btn-primary btn-sm" id="epLoadCat" ${!isOk || busy ? "disabled" : ""}>
            ${busy ? "불러오는 중..." : "익스트림포스 최근 30일 상품목록 불러오기"}
          </button>
          ${Object.keys(suggestions).length ? `<button class="btn btn-amber btn-sm" id="epApplySug">자동 추천 ${Object.keys(suggestions).length}건 일괄 적용</button>` : ""}
          <span style="font-size:12px;color:var(--muted);">GOODS_CODE 기준으로 매핑되어 상품명이 바뀌어도 안전합니다.</span>
        </div>
        <div class="table-wrap" style="max-height:460px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>전산재고 품목</th>
                <th class="center">추적</th>
                <th>조회 출처</th>
                <th>익스트림포스 코드</th>
                <th>참고 상품명</th>
                <th class="num" style="width:64px;">배수</th>
                <th>추천 / 선택</th>
              </tr>
            </thead>
            <tbody>
              ${store.state.products
                .map((p) => {
                  const sug = suggestions[p.id];
                  const src = p.eposSource === "ord_prep" ? "ord_prep" : "snd_goods";
                  return `<tr>
                    <td><span class="swatch" style="background:${p.color};"></span> <strong>${escapeHtml(p.name)}</strong></td>
                    <td class="center"><input type="checkbox" class="map-act" data-pid="${p.id}" ${p.active ? "checked" : ""} /></td>
                    <td>
                      <select class="map-src input-sm" data-pid="${p.id}" style="width:142px;">
                        <option value="snd_goods" ${src === "snd_goods" ? "selected" : ""}>출고반품현황(D+1)</option>
                        <option value="ord_prep" ${src === "ord_prep" ? "selected" : ""}>출고준비-총상품(D+0)</option>
                      </select>
                    </td>
                    <td><input type="text" class="map-code input-sm" data-pid="${p.id}" value="${escapeHtml(p.eposCode || "")}" style="width:74px;" placeholder="코드" /></td>
                    <td class="map-epos-name" data-pid="${p.id}" style="font-size:11.5px;color:var(--muted);">${escapeHtml(p.eposName || "")}</td>
                    <td><input type="number" class="map-mult input-sm" data-pid="${p.id}" value="${p.eposMultiplier ?? 1}" step="0.5" style="width:58px;" /></td>
                    <td>
                      ${
                        catalog
                          ? `<select class="map-pick input-sm" data-pid="${p.id}" style="max-width:190px;">
                              <option value="">-- 직접 선택 --</option>
                              ${catalog
                                .map(
                                  (c) =>
                                    `<option value="${escapeHtml(c.code)}|${escapeHtml(c.name)}" ${c.code === p.eposCode ? "selected" : ""}>[${c.code}] ${escapeHtml(c.name)}</option>`
                                )
                                .join("")}
                            </select>`
                          : sug
                            ? `<span class="badge badge-blue">추천: [${sug.code}] ${escapeHtml(sug.name)}</span>`
                            : `<span style="color:#cbd5e1;font-size:11.5px;">목록 불러오기</span>`
                      }
                    </td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>
        <div class="toolbar" style="margin-top:12px;">
          <button class="btn btn-primary" id="epSaveMap">매핑 저장</button>
        </div>
      `;
    }

    openModal({
      title: "익스트림포스 출고 자동 불러오기 (PC 전용)",
      size: "lg",
      onClose: stopPoll,
      html: `
        <div class="tab-strip">
          <button class="tab-pill ${tab === "sync" ? "active" : ""}" data-etab="sync">출고 조회 · 반영</button>
          <button class="tab-pill ${tab === "mapping" ? "active" : ""}" data-etab="mapping">품목 코드 매핑 (${mappedCnt}/${store.state.products.length})</button>
        </div>
        ${body}
      `,
    });

    const b = bodyEl();
    b.querySelectorAll("[data-etab]").forEach((btn) =>
      btn.addEventListener("click", () => {
        tab = btn.dataset.etab;
        render();
      })
    );

    if (tab === "sync") {
      b.querySelector("#epLaunch")?.addEventListener("click", () => {
        launching = true;
        let tries = 0;
        const maxTries = 15;
        statusMsg = `PC 브리지를 실행하는 중... (1/${maxTries}초) — 브라우저 팝업이 뜨면 [열기]를 눌러주세요.`;
        launchBridgeProtocol();
        render();
        if (launchTimer) clearInterval(launchTimer);
        launchTimer = setInterval(async () => {
          tries += 1;
          const h = await checkBridgeHealth(1000);
          if (h?.ok) {
            clearInterval(launchTimer);
            launchTimer = null;
            launching = false;
            health = h;
            ctx.bridgeHealth = h;
            ctx.updateBridgeIndicator(h);
            statusMsg = h.epos?.connected ? "PC 브리지와 익스트림포스가 연결되었습니다!" : "PC 브리지가 켜졌습니다. Edge 익스트림포스 창을 확인해 주세요.";
            ctx.toast("PC 브리지가 실행되었습니다!", "ok");
            render();
            return;
          }
          if (tries >= maxTries) {
            clearInterval(launchTimer);
            launchTimer = null;
            launching = false;
            statusMsg = "자동 연결 시간이 초과되었습니다. 팝업을 닫으셨거나 bridge/웹버튼_연동등록.bat 을 아직 실행하지 않으셨다면 확인 후 다시 눌러주세요.";
            ctx.toast("브리지 실행이 감지되지 않았습니다.", "warn");
            render();
            return;
          }
          statusMsg = `PC 브리지를 실행하는 중... (${tries}/${maxTries}초) — 브라우저 팝업이 뜨면 [열기]를 눌러주세요.`;
          render();
        }, 1100);
      });
      b.querySelector("#epShutdown")?.addEventListener("click", async () => {
        try {
          await shutdownBridge();
        } catch {}
        health = { ok: false };
        ctx.bridgeHealth = health;
        ctx.updateBridgeIndicator(health);
        statusMsg = "PC 브리지를 종료했습니다.";
        ctx.toast("PC 브리지를 종료했습니다.");
        render();
      });
      b.querySelector("#epRecheck").addEventListener("click", async () => {
        health = await checkBridgeHealth();
        ctx.bridgeHealth = health;
        ctx.updateBridgeIndicator(health);
        render();
      });
      b.querySelector("#epStart").addEventListener("change", (e) => {
        startDate = e.target.value;
        if (endDate < startDate) endDate = startDate;
        render();
      });
      b.querySelector("#epEnd").addEventListener("change", (e) => {
        endDate = e.target.value;
        render();
      });
      b.querySelector("#epOffset").addEventListener("change", (e) => {
        offsetDays = Number(e.target.value);
        render();
      });
      b.querySelector("#epQtyField").addEventListener("change", (e) => {
        qtyField = e.target.value;
        store.updateSettings({ eposQtyField: qtyField }, { markDirty: false });
        render();
      });
      b.querySelector("#epSkipSat").addEventListener("change", (e) => (skipSat = e.target.checked));
      b.querySelector("#epFillZero").addEventListener("change", (e) => {
        fillZero = e.target.checked;
        if (results) render();
      });
      b.querySelector("#epSetToday").addEventListener("click", () => {
        startDate = endDate = ref;
        render();
      });
      b.querySelector("#epSetWeek").addEventListener("click", () => {
        startDate = addDays(ref, -6);
        endDate = ref;
        render();
      });
      b.querySelector("#epQueryBtn")?.addEventListener("click", async () => {
        busy = true;
        results = null;
        activeJob = null;
        statusMsg = hasOrdPrep
          ? "익스트림포스 [상품별 출고반품 현황] + [출고준비-총상품] 투트랙 조회 중..."
          : "익스트림포스 [상품별 출고반품 현황] 조회 중...";
        render();
        try {
          if (startDate === endDate) {
            const res = await queryEposDay(startDate, offsetDays, false, hasOrdPrep);
            results = [
              {
                invDate: res.invDate,
                sendDate: res.sendDate,
                rows: res.rows || [],
                orderRows: res.orderRows || [],
                rowCount: (res.rows || []).length,
                orderRowCount: (res.orderRows || []).length,
              },
            ];
            statusMsg = res.cached
              ? `이미 화면에 열려 있는 데이터를 즉시 읽었습니다.${hasOrdPrep ? ` (발주량 ${results[0].orderRowCount}건 포함)` : ""}`
              : `조회 완료! (출고 ${results[0].rowCount}건${hasOrdPrep ? ` · 발주량 ${results[0].orderRowCount}건` : ""})`;
            busy = false;
            render();
          } else {
            const started = await startEposRangeJob(startDate, endDate, {
              offsetDays,
              skipSaturdays: skipSat,
              includeOrderPrep: hasOrdPrep,
            });
            activeJob = { jobId: started.jobId, total: started.total, completed: 0, status: "running", currentLabel: "시작 중..." };
            render();
            stopPoll();
            pollTimer = setInterval(async () => {
              try {
                const j = await getEposJob(started.jobId);
                activeJob = j;
                if (j.status !== "running") {
                  stopPoll();
                  busy = false;
                  results = j.days || [];
                  if (j.status === "error") ctx.toast(`조회 오류: ${j.error}`, "err");
                  else ctx.toast(`${results.length}일 조회 완료!`, "ok");
                }
                render();
              } catch (err) {
                stopPoll();
                busy = false;
                ctx.toast(err.message, "err");
                render();
              }
            }, 500);
          }
        } catch (err) {
          busy = false;
          statusMsg = "";
          ctx.toast(err.message, "err");
          render();
        }
      });
      b.querySelector("#epCancelBtn")?.addEventListener("click", async () => {
        if (activeJob?.jobId) await cancelEposJob(activeJob.jobId);
      });
      b.querySelector("#epApplyBtn")?.addEventListener("click", () => {
        applyEposResults();
      });
    } else {
      b.querySelector("#epLoadCat")?.addEventListener("click", async () => {
        busy = true;
        render();
        try {
          const res = await fetchEposCatalog(30);
          catalog = res.items;
          suggestions = suggestEposMatches(store.state.products, catalog);
          ctx.toast(`익스트림포스 상품 ${catalog.length}건 불러옴 (자동 추천 ${Object.keys(suggestions).length}건)`, "ok");
        } catch (err) {
          ctx.toast(err.message, "err");
        } finally {
          busy = false;
          render();
        }
      });
      b.querySelector("#epApplySug")?.addEventListener("click", () => {
        store.mutate(
          (s) => {
            for (const p of s.products) {
              const sug = suggestions[p.id];
              if (sug && !p.eposCode) {
                p.eposCode = sug.code;
                p.eposName = sug.name;
              }
            }
          },
          { dirtyMeta: true, log: { source: "epos", summary: "익스트림포스 상품코드 자동추천 적용" } }
        );
        suggestions = {};
        ctx.toast("추천 매핑 적용 완료!", "ok");
        render();
      });
      b.querySelectorAll(".map-pick").forEach((sel) => {
        sel.addEventListener("change", () => {
          if (!sel.value) return;
          const [code, name] = sel.value.split("|");
          const codeInp = b.querySelector(`.map-code[data-pid="${sel.dataset.pid}"]`);
          if (codeInp) codeInp.value = code;
          const nameCell = b.querySelector(`.map-epos-name[data-pid="${sel.dataset.pid}"]`);
          if (nameCell) nameCell.textContent = name;
        });
      });
      b.querySelector("#epSaveMap")?.addEventListener("click", () => {
        store.mutate(
          (s) => {
            for (const p of s.products) {
              const cInp = b.querySelector(`.map-code[data-pid="${p.id}"]`);
              const aInp = b.querySelector(`.map-act[data-pid="${p.id}"]`);
              const sInp = b.querySelector(`.map-src[data-pid="${p.id}"]`);
              const mInp = b.querySelector(`.map-mult[data-pid="${p.id}"]`);
              const nameCell = b.querySelector(`.map-epos-name[data-pid="${p.id}"]`);
              if (cInp) {
                p.eposCode = cInp.value.trim();
                const nm = nameCell?.textContent?.trim();
                if (nm) p.eposName = nm;
              }
              if (aInp) p.active = aInp.checked;
              if (sInp) p.eposSource = sInp.value === "ord_prep" ? "ord_prep" : "snd_goods";
              if (mInp) p.eposMultiplier = Number(mInp.value) || 1;
            }
          },
          { dirtyMeta: true, log: { source: "epos", summary: "익스트림포스 품목 매핑 저장" } }
        );
        ctx.toast("매핑을 저장했습니다.", "ok");
        render();
      });
    }
  };

  const renderEposPreview = () => {
    const mappedDays = results.map((d) => {
      const mk = monthKeyFromIso(d.invDate);
      const dk = d.invDate.slice(8, 10);
      const existing = store.state.months[mk]?.days?.[dk] || {};
      return {
        ...d,
        mapped: mapEposDayRows(d.rows || [], store.state.products, existing, qtyField, d.orderRows || []),
      };
    });

    const totalMatched = mappedDays.reduce((a, d) => a + d.mapped.matched.length, 0);
    const allReturns = mappedDays.flatMap((d) => d.mapped.returns.map((r) => ({ ...r, invDate: d.invDate })));
    const isSingle = mappedDays.length === 1;

    return `
      ${
        allReturns.length
          ? `<div class="banner banner-danger">
              <div><strong>⚠ 반품수량 감지 (${allReturns.length}건):</strong> ${allReturns
                .map((r) => `${r.invDate} ${r.product.name}(반품 ${r.returnQty})`)
                .join(", ")}</div>
            </div>`
          : ""
      }
      <div class="table-wrap" style="max-height:300px;margin-bottom:10px;">
        ${
          isSingle
            ? renderSingleDayPreview(mappedDays[0])
            : `<table class="data-table">
                <thead>
                  <tr>
                    <th>재고일 (D+0)</th>
                    <th>출고일 (D+${offsetDays})</th>
                    <th class="num">원본 행(출고/발주)</th>
                    <th class="num">매칭 수량</th>
                    <th class="num">변경(차이)</th>
                    <th class="num">0 채움</th>
                    <th class="num">반품</th>
                    <th class="num">중단 스킵</th>
                  </tr>
                </thead>
                <tbody>
                  ${mappedDays
                    .map((d) => {
                      const chg = d.mapped.matched.filter((x) => x.changed).length;
                      const zeroCnt = fillZero
                        ? d.mapped.zeroActive.filter((z) =>
                            z.product.eposSource === "ord_prep" ? (d.orderRows?.length || 0) > 0 : (d.rows?.length || 0) > 0
                          ).length
                        : 0;
                      return `<tr>
                        <td><strong>${d.invDate}</strong> (${weekdayKo(d.invDate)})</td>
                        <td>${d.sendDate}</td>
                        <td class="num">${(d.rows || []).length}${d.orderRows?.length ? ` / ${d.orderRows.length}` : ""}</td>
                        <td class="num"><strong>${d.mapped.matched.length}</strong></td>
                        <td class="num" style="color:${chg ? "#b45309" : "var(--muted)"};font-weight:700;">${chg}</td>
                        <td class="num">${zeroCnt}</td>
                        <td class="num">${d.mapped.returns.length ? `<span class="badge badge-danger">${d.mapped.returns.length}</span>` : "-"}</td>
                        <td class="num">${d.mapped.skippedInactive.length}</td>
                      </tr>`;
                    })
                    .join("")}
                </tbody>
              </table>`
        }
      </div>
      <div class="toolbar">
        <button class="btn btn-amber" id="epApplyBtn" ${!mappedDays.length ? "disabled" : ""}>
          ✅ 전산재고 '출고' 열에 반영 (${mappedDays.length}일 · 매칭 ${totalMatched}건)
        </button>
        <span style="font-size:11.5px;color:var(--muted);">반영 후에도 Ctrl+Z(실행 취소)로 되돌릴 수 있습니다.</span>
      </div>
    `;
  };

  const renderSingleDayPreview = (d) => {
    const m = d.mapped;
    const rows = [
      ...m.matched.map((x) => ({
        p: x.product,
        old: x.existing,
        val: x.qty,
        ret: x.returnQty,
        changed: x.changed,
        sourceTag: x.sourceTag || "출고량",
        isOrd: x.product.eposSource === "ord_prep",
        tag: x.returnQty > 0 ? "반품주의" : x.changed ? (x.existing === null ? "신규" : "변경") : "동일",
      })),
      ...(fillZero
        ? m.zeroActive
            .filter((z) =>
              z.product.eposSource === "ord_prep" ? (d.orderRows?.length || 0) > 0 : (d.rows?.length || 0) > 0
            )
            .map((z) => ({
              p: z.product,
              old: z.existing,
              val: 0,
              ret: 0,
              changed: z.existing !== 0,
              sourceTag: z.sourceTag || "출고량",
              isOrd: z.product.eposSource === "ord_prep",
              tag: "0 채움",
            }))
        : []),
    ];
    return `
      <table class="data-table">
        <thead>
          <tr><th>품목명</th><th class="center">출처</th><th class="num">기존 출고</th><th class="num">반영 수량</th><th class="num">반품</th><th class="center">상태</th></tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `<tr class="${r.ret > 0 ? "row-danger" : r.changed ? "row-warn" : ""}">
                <td><span class="swatch" style="background:${r.p.color};"></span> <strong>${escapeHtml(r.p.name)}</strong></td>
                <td class="center"><span class="badge ${r.isOrd ? "badge-blue" : "badge-idle"}">${escapeHtml(r.sourceTag)}</span></td>
                <td class="num" style="color:var(--muted);">${r.old === null ? "(빈칸)" : fmtNum(r.old)}</td>
                <td class="num" style="font-weight:800;">${fmtNum(r.val)}</td>
                <td class="num">${r.ret > 0 ? `<span style="color:#dc2626;font-weight:700;">${r.ret}</span>` : "-"}</td>
                <td class="center"><span class="badge ${r.ret > 0 ? "badge-danger" : r.changed ? "badge-warn" : "badge-ok"}">${r.tag}</span></td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>
      <div style="font-size:11.5px;color:var(--muted);margin-top:6px;">
        제외됨: 관리중단 ${m.skippedInactive.map((x) => x.product.name).join(", ") || "없음"} · 미관리 익스트림포스 품목 ${m.unmatchedEpos.length}건
      </div>
    `;
  };

  const applyEposResults = () => {
    const touched = new Set();
    let count = 0;
    store.mutate(
      (s) => {
        for (const d of results) {
          const mk = monthKeyFromIso(d.invDate);
          const dk = d.invDate.slice(8, 10);
          const m = ensureMonth(s, mk);
          const existing = m.days[dk] || {};
          const mapped = mapEposDayRows(d.rows || [], s.products, existing, qtyField, d.orderRows || []);
          const isSat = weekdayOf(d.invDate) === 6;

          const writeOut = (pid, val) => {
            if (!m.days[dk]) m.days[dk] = {};
            const cur = m.days[dk][pid] ? [...m.days[dk][pid]] : [null, null, null];
            if (cur[1] === val) return;
            cur[1] = val;
            m.days[dk][pid] = cur;
            touched.add(mk);
            count++;
          };

          for (const x of mapped.matched) writeOut(x.product.id, x.qty);
          if (fillZero && !isSat) {
            for (const z of mapped.zeroActive) {
              const okToZero =
                z.product.eposSource === "ord_prep" ? (d.orderRows?.length || 0) > 0 : (d.rows?.length || 0) > 0;
              if (okToZero) writeOut(z.product.id, 0);
            }
          }
        }
      },
      {
        dirtyMonths: [...touched],
        reason: "replaceAll",
        log: {
          source: "epos",
          summary: `익스트림포스 반영: ${startDate}~${endDate} (${count}셀 업데이트)`,
        },
      }
    );
    ctx.toast(`익스트림포스 출고 ${count}건 반영 완료!`, "ok");
    stopPoll();
    closeModal();
  };

  render();
}

/* ============================================================================
 * 3. 품목 · 납품업체 · 안전재고 · 품목별 추천발주 공식 관리
 * ============================================================================ */
export function openProductsModal(ctx, initialSubTab = "basic") {
  const draft = structuredClone(store.state.products);
  const newlyAddedIds = new Set();
  let subTab = initialSubTab; // "basic" | "reorder"
  let search = "";
  let filterCat = "all";
  let filterSup = "all";
  let showInactive = true;

  const syncDomToDraft = () => {
    const b = bodyEl();
    if (!b) return;
    b.querySelectorAll("tbody tr[data-pid]").forEach((tr) => {
      const p = draft.find((x) => x.id === tr.dataset.pid);
      if (!p) return;
      if (subTab === "basic") {
        const cEl = tr.querySelector(".pm-color");
        const nEl = tr.querySelector(".pm-name");
        const catEl = tr.querySelector(".pm-cat");
        const supEl = tr.querySelector(".pm-sup");
        const actEl = tr.querySelector(".pm-act");
        const danEl = tr.querySelector(".pm-danger");
        const wrnEl = tr.querySelector(".pm-warn");
        if (cEl) p.color = cEl.value;
        if (nEl) p.name = nEl.value.trim() || p.name;
        if (catEl) p.category = catEl.value.trim() || "기타";
        if (supEl) p.supplier = supEl.value.trim();
        if (actEl) p.active = actEl.checked;
        if (danEl) p.dangerDays = Math.max(0, Number(danEl.value) || 0);
        if (wrnEl) p.warnDays = Math.max(0, Number(wrnEl.value) || 0);
      } else {
        const pkEl = tr.querySelector(".pm-pack");
        const rmEl = tr.querySelector(".pm-round");
        const adEl = tr.querySelector(".pm-avgdays");
        const amEl = tr.querySelector(".pm-amode");
        const ldEl = tr.querySelector(".pm-lead");
        const dtEl = tr.querySelector(".pm-adate");
        const tgEl = tr.querySelector(".pm-target");
        if (pkEl) p.packUnit = Math.max(1, Number(pkEl.value) || 1);
        if (rmEl) p.orderRoundMode = rmEl.value === "ceil" ? "ceil" : "round";
        if (adEl) p.orderAvgDays = Math.max(0, Number(adEl.value) || 0);
        if (amEl) p.arrivalMode = amEl.value;
        if (ldEl) p.leadDays = Math.max(0, Number(ldEl.value) || 0);
        if (dtEl) p.arrivalDate = dtEl.value || "";
        const wdCbs = tr.querySelectorAll(".pm-wd");
        if (wdCbs.length) {
          p.arrivalWeekdays = [...wdCbs].filter((cb) => cb.checked).map((cb) => Number(cb.value));
        }
        if (tgEl) p.targetDays = Math.max(1, Number(tgEl.value) || 14);
      }
    });
  };

  const render = () => {
    const activeCnt = draft.filter((p) => p.active).length;
    const inactiveCnt = draft.length - activeCnt;
    const cats = [...new Set(draft.map((p) => p.category || "기타"))];
    const sups = [...new Set(draft.map((p) => (p.supplier || "").trim()).filter(Boolean))].sort();
    const q = search.trim().toLowerCase();

    const visible = draft.filter((p) => {
      if (!showInactive && !p.active) return false;
      if (filterCat !== "all" && (p.category || "기타") !== filterCat) return false;
      if (filterSup !== "all") {
        const s = (p.supplier || "").trim();
        if (filterSup === "__none__" ? s !== "" : s !== filterSup) return false;
      }
      if (q) {
        const hay = `${p.name} ${p.category || ""} ${p.supplier || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const wdOrder = [1, 2, 3, 4, 5, 6, 0]; // 월~일
    const tableHtml =
      subTab === "basic"
        ? `
          <datalist id="pmSupplierList">
            ${sups.map((s) => `<option value="${escapeHtml(s)}"></option>`).join("")}
          </datalist>
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:40px;">색</th>
                <th>품목명</th>
                <th>분류</th>
                <th>납품업체</th>
                <th class="center" style="width:52px;">추적</th>
                <th class="num" style="width:58px;">위험일</th>
                <th class="num" style="width:58px;">주의일</th>
                <th style="width:68px;">순서</th>
              </tr>
            </thead>
            <tbody>
              ${visible
                .map((p) => {
                  const fullIdx = draft.indexOf(p);
                  return `<tr data-pid="${p.id}" style="${p.active ? "" : "opacity:0.68;background:#f8fafc;"}">
                    <td><input type="color" class="pm-color" value="${p.color || "#e2e8f0"}" style="width:26px;height:24px;padding:0;border:none;" /></td>
                    <td><input type="text" class="pm-name input-sm" value="${escapeHtml(p.name)}" style="min-width:140px;" /></td>
                    <td><input type="text" class="pm-cat input-sm" value="${escapeHtml(p.category || "")}" style="width:86px;" /></td>
                    <td><input type="text" class="pm-sup input-sm" list="pmSupplierList" value="${escapeHtml(p.supplier || "")}" placeholder="납품업체" style="width:108px;" /></td>
                    <td class="center"><input type="checkbox" class="pm-act" ${p.active ? "checked" : ""} title="체크 해제 시 추적 중단 품목으로 전환" /></td>
                    <td><input type="number" class="pm-danger input-sm" value="${p.dangerDays ?? 3}" min="0" max="60" style="width:52px;" /></td>
                    <td><input type="number" class="pm-warn input-sm" value="${p.warnDays ?? 7}" min="0" max="90" style="width:52px;" /></td>
                    <td>
                      <button class="btn btn-xs pm-up" ${fullIdx === 0 ? "disabled" : ""}>▲</button>
                      <button class="btn btn-xs pm-dn" ${fullIdx === draft.length - 1 ? "disabled" : ""}>▼</button>
                    </td>
                  </tr>`;
                })
                .join("")}
              ${!visible.length ? `<tr><td colspan="8" class="center" style="padding:20px;color:var(--muted);">조건에 맞는 품목이 없습니다.</td></tr>` : ""}
            </tbody>
          </table>
        `
        : `
          <div class="banner banner-info" style="font-size:12px;margin-bottom:10px;">
            <div>
              <strong>추천발주 공식:</strong> 기준일 재고 − 입고일까지 예상소진량 + 예정입고 = <b>입고일 예상재고</b> → 입고일에 <b>목표(일치)</b>가 되도록 필요수량 산출 → <b>발주단위(*N)</b>로 반올림(예: 30단위, 35 필요→30) 또는 올림 추천.<br/>
              기준평균(일)을 <b>0</b>으로 두면 대시보드 상단의 공통 최근 기간을 따릅니다.
            </div>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>품목명 / 납품업체</th>
                <th class="num" style="width:66px;">발주단위</th>
                <th style="width:108px;">단위방식</th>
                <th class="num" style="width:74px;" title="0이면 대시보드 공통 기간 사용">기준평균(일)</th>
                <th style="min-width:225px;">입고 일정 (주기/요일/지정일)</th>
                <th class="num" style="width:76px;">입고일 목표(일)</th>
              </tr>
            </thead>
            <tbody>
              ${visible
                .map((p) => {
                  const amode = p.arrivalMode || "lead";
                  const wset = new Set((p.arrivalWeekdays || [1, 4]).map(Number));
                  const rmode = p.orderRoundMode || "round";
                  return `<tr data-pid="${p.id}" style="${p.active ? "" : "opacity:0.68;background:#f8fafc;"}">
                    <td>
                      <span class="swatch" style="background:${p.color};"></span>
                      <strong>${escapeHtml(p.name)}</strong>
                      ${p.supplier ? `<div style="font-size:11px;color:var(--muted);padding-left:16px;">${escapeHtml(p.supplier)}</div>` : ""}
                    </td>
                    <td><input type="number" class="pm-pack input-sm" value="${p.packUnit ?? 1}" min="1" max="9999" style="width:60px;" /></td>
                    <td>
                      <select class="pm-round input-sm" style="width:102px;">
                        <option value="round" ${rmode === "round" ? "selected" : ""}>반올림(35→30)</option>
                        <option value="ceil" ${rmode === "ceil" ? "selected" : ""}>올림(35→60)</option>
                      </select>
                    </td>
                    <td><input type="number" class="pm-avgdays input-sm" value="${p.orderAvgDays ?? 0}" min="0" max="365" style="width:62px;" title="0 = 대시보드 공통 기간" /></td>
                    <td>
                      <div style="display:flex;flex-direction:column;gap:4px;">
                        <div style="display:flex;align-items:center;gap:4px;">
                          <select class="pm-amode input-sm" style="width:108px;">
                            <option value="lead" ${amode === "lead" ? "selected" : ""}>리드타임(+N일)</option>
                            <option value="weekdays" ${amode === "weekdays" ? "selected" : ""}>입고 요일</option>
                            <option value="date" ${amode === "date" ? "selected" : ""}>입고일 지정</option>
                          </select>
                          ${
                            amode === "lead"
                              ? `<span style="font-size:11.5px;">+<input type="number" class="pm-lead input-sm" value="${p.leadDays ?? 1}" min="0" max="60" style="width:48px;" />일</span>`
                              : amode === "date"
                                ? `<input type="date" class="pm-adate input-sm" value="${escapeHtml(p.arrivalDate || "")}" style="width:126px;" />`
                                : `<span style="font-size:11px;color:var(--muted);">최소+<input type="number" class="pm-lead input-sm" value="${p.leadDays ?? 1}" min="1" max="14" style="width:42px;" />일</span>`
                          }
                        </div>
                        ${
                          amode === "weekdays"
                            ? `<div style="display:flex;gap:4px;flex-wrap:wrap;font-size:11px;">
                                ${wdOrder
                                  .map(
                                    (wd) =>
                                      `<label style="cursor:pointer;display:inline-flex;align-items:center;gap:2px;"><input type="checkbox" class="pm-wd" value="${wd}" ${wset.has(wd) ? "checked" : ""} />${WEEKDAYS_KO[wd]}</label>`
                                  )
                                  .join("")}
                              </div>`
                            : ""
                        }
                      </div>
                    </td>
                    <td><input type="number" class="pm-target input-sm" value="${p.targetDays ?? 14}" min="1" max="180" style="width:60px;" /></td>
                  </tr>`;
                })
                .join("")}
              ${!visible.length ? `<tr><td colspan="6" class="center" style="padding:20px;color:var(--muted);">조건에 맞는 품목이 없습니다.</td></tr>` : ""}
            </tbody>
          </table>
        `;

    openModal({
      title: `품목 · 납품업체 · 추천발주 관리 (추적 ${activeCnt} / 중단 ${inactiveCnt})`,
      size: "lg",
      html: `
        <div class="tab-strip">
          <button class="tab-pill ${subTab === "basic" ? "active" : ""}" data-pmtab="basic">기본 · 납품업체 · 안전재고</button>
          <button class="tab-pill ${subTab === "reorder" ? "active" : ""}" data-pmtab="reorder">품목별 추천발주 공식</button>
        </div>
        <div class="toolbar" style="margin-bottom:10px;gap:6px;">
          <button class="btn btn-primary btn-sm" id="pmAdd">+ 새 품목 추가</button>
          <input type="text" id="pmSearch" class="input-sm" value="${escapeHtml(search)}" placeholder="품목/업체 검색..." style="width:130px;" />
          <select id="pmCat" class="input-sm">
            <option value="all">전체 분류</option>
            ${cats.map((c) => `<option value="${escapeHtml(c)}" ${filterCat === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
          </select>
          <select id="pmSup" class="input-sm">
            <option value="all">전체 납품업체</option>
            <option value="__none__" ${filterSup === "__none__" ? "selected" : ""}>(미지정)</option>
            ${sups.map((s) => `<option value="${escapeHtml(s)}" ${filterSup === s ? "selected" : ""}>${escapeHtml(s)}</option>`).join("")}
          </select>
          <label class="field-inline" style="cursor:pointer;margin-left:auto;">
            <input type="checkbox" id="pmShowInact" ${showInactive ? "checked" : ""} />
            추적중단 품목 표시 (${inactiveCnt})
          </label>
        </div>
        <div class="table-wrap" style="max-height:480px;">
          ${tableHtml}
        </div>
      `,
      footerHtml: `
        <span style="font-size:11.5px;color:var(--muted);margin-right:auto;">필터를 바꿔도 수정 중인 값은 유지됩니다. [변경사항 저장]을 눌러 반영하세요.</span>
        <button class="btn" id="pmCancel">취소</button>
        <button class="btn btn-primary" id="pmSave">변경사항 저장</button>
      `,
    });

    const b = bodyEl();
    const f = footerEl();

    b.querySelectorAll("[data-pmtab]").forEach((btn) =>
      btn.addEventListener("click", () => {
        syncDomToDraft();
        subTab = btn.dataset.pmtab;
        render();
      })
    );

    const sInp = b.querySelector("#pmSearch");
    const applySearch = () => {
      syncDomToDraft();
      search = sInp.value;
      const pos = sInp.selectionStart ?? search.length;
      render();
      const el = bodyEl().querySelector("#pmSearch");
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    };
    sInp.addEventListener("input", (e) => {
      if (!e.isComposing) applySearch();
    });
    sInp.addEventListener("compositionend", applySearch);

    b.querySelector("#pmCat").addEventListener("change", (e) => {
      syncDomToDraft();
      filterCat = e.target.value;
      render();
    });
    b.querySelector("#pmSup").addEventListener("change", (e) => {
      syncDomToDraft();
      filterSup = e.target.value;
      render();
    });
    b.querySelector("#pmShowInact").addEventListener("change", (e) => {
      syncDomToDraft();
      showInactive = e.target.checked;
      render();
    });

    b.querySelector("#pmAdd").addEventListener("click", () => {
      syncDomToDraft();
      const name = prompt("추가할 품목명을 입력하세요 (예: 신메뉴 소스*20)");
      if (!name || !name.trim()) return;
      const clean = name.trim();
      const packM = clean.match(/\*(\d+)\s*$/);
      const id = `p${Date.now().toString(36).slice(-5)}`;
      draft.push({
        id,
        name: clean,
        color: "#FFC000",
        category: "기타/신규",
        supplier: filterSup !== "all" && filterSup !== "__none__" ? filterSup : "",
        active: true,
        eposCode: "",
        eposName: "",
        eposSource: "snd_goods",
        eposMultiplier: 1,
        packUnit: packM ? Number(packM[1]) : 1,
        orderRoundMode: "round",
        orderAvgDays: 0,
        arrivalMode: "lead",
        leadDays: 1,
        arrivalWeekdays: [1, 4],
        arrivalDate: "",
        dangerDays: 3,
        warnDays: 7,
        targetDays: 14,
        addedMonth: store.activeMonth,
        note: "",
      });
      newlyAddedIds.add(id);
      render();
    });

    b.querySelectorAll(".pm-up, .pm-dn").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncDomToDraft();
        const pid = btn.closest("tr").dataset.pid;
        const idx = draft.findIndex((p) => p.id === pid);
        const dir = btn.classList.contains("pm-up") ? -1 : 1;
        const ni = idx + dir;
        if (ni < 0 || ni >= draft.length) return;
        const [item] = draft.splice(idx, 1);
        draft.splice(ni, 0, item);
        render();
      });
    });

    b.querySelectorAll(".pm-amode").forEach((sel) => {
      sel.addEventListener("change", () => {
        syncDomToDraft();
        render();
      });
    });

    f.querySelector("#pmCancel").addEventListener("click", closeModal);
    f.querySelector("#pmSave").addEventListener("click", () => {
      syncDomToDraft();
      const touchedMonths = newlyAddedIds.size ? [store.activeMonth] : [];
      store.mutate(
        (s) => {
          s.products = structuredClone(draft);
          if (newlyAddedIds.size) {
            const cur = ensureMonth(s, store.activeMonth);
            for (const nid of newlyAddedIds) {
              if (cur.productIds && !cur.productIds.includes(nid)) cur.productIds.push(nid);
            }
          }
        },
        {
          dirtyMeta: true,
          dirtyMonths: touchedMonths,
          reason: "replaceAll",
          log: { source: "manual", summary: "품목/납품업체/추천발주 설정 저장" },
        }
      );
      ctx.toast("품목 설정을 저장했습니다.", "ok");
      closeModal();
    });
  };
  render();
}

/* ============================================================================
 * 3-B. 빠른 입고 일괄 등록 모달 (+ 입고)
 * ============================================================================ */
export function openInboundModal(ctx, defaultDate = null) {
  const ref = store.getReferenceDate();
  let dateIso = defaultDate || ref;
  let supplierFilter = "all";
  let mode = "add"; // "add" | "replace"
  let showInactive = false;
  let rows = Array.from({ length: 6 }, () => ({ pid: "", qtyStr: "", note: "" }));

  const syncRowsFromDom = () => {
    const b = bodyEl();
    if (!b) return;
    b.querySelectorAll("tbody tr[data-ridx]").forEach((tr) => {
      const idx = Number(tr.dataset.ridx);
      if (!rows[idx]) return;
      rows[idx].pid = tr.querySelector(".inb-pid")?.value || "";
      rows[idx].qtyStr = tr.querySelector(".inb-qty")?.value || "";
      rows[idx].note = tr.querySelector(".inb-note")?.value || "";
    });
  };

  const getContextForDate = () => {
    const ledgers = computeAllLedgers(store.state);
    const snapshot = getStockSnapshot(store.state, ledgers, dateIso);
    const mk = monthKeyFromIso(dateIso);
    const dk = dateIso.slice(8, 10);
    const existingDay = store.state.months[mk]?.days?.[dk] || {};
    return { snapshot, existingDay };
  };

  const updateSummaryBadge = () => {
    const b = bodyEl();
    if (!b) return;
    let cnt = 0;
    let total = 0;
    for (const r of rows) {
      if (!r.pid || !String(r.qtyStr || "").trim()) continue;
      const v = parseNumericInput(r.qtyStr);
      if (typeof v === "number" && Number.isFinite(v)) {
        cnt += 1;
        total += v;
      }
    }
    const el = b.querySelector("#inbSummary");
    if (el) el.textContent = `입력 ${cnt}건 · 합계 ${fmtNum(total)}`;
  };

  const render = () => {
    const allProds = store.state.products;
    const sups = [...new Set(allProds.map((p) => (p.supplier || "").trim()).filter(Boolean))].sort();
    const availProds = allProds.filter((p) => {
      if (!showInactive && !p.active) return false;
      if (supplierFilter !== "all") {
        const s = (p.supplier || "").trim();
        if (supplierFilter === "__none__" ? s !== "" : s !== supplierFilter) return false;
      }
      return true;
    });
    const { snapshot, existingDay } = getContextForDate();

    const buildProdOptions = (selectedPid) => {
      const hasSelectedInAvail = !selectedPid || availProds.some((p) => p.id === selectedPid);
      const list = hasSelectedInAvail
        ? availProds
        : [allProds.find((p) => p.id === selectedPid), ...availProds].filter(Boolean);
      return (
        `<option value="">-- 품목 선택 --</option>` +
        list
          .map((p) => {
            const stk = snapshot[p.id]?.asOfStock ?? 0;
            const supTag = p.supplier ? `[${p.supplier}] ` : `[${p.category || "기타"}] `;
            const pkTag = (p.packUnit || 1) > 1 ? ` · *${p.packUnit}` : "";
            return `<option value="${p.id}" ${p.id === selectedPid ? "selected" : ""}>${escapeHtml(supTag + p.name)} (재고 ${fmtNum(stk)}${pkTag})</option>`;
          })
          .join("")
      );
    };

    openModal({
      title: "빠른 입고 일괄 등록",
      size: "lg",
      html: `
        <div class="toolbar" style="margin-bottom:10px;padding:10px;background:#f8fafc;border:1px solid var(--border-soft);border-radius:8px;gap:8px;">
          <label class="field-inline">
            <strong>입고 날짜</strong>
            <input type="date" id="inbDate" value="${dateIso}" class="input-sm" />
            <span style="font-size:12px;color:var(--muted);">(${weekdayKo(dateIso)})</span>
          </label>
          <button class="btn btn-xs" data-qdate="-1">어제</button>
          <button class="btn btn-xs" data-qdate="0">오늘</button>
          <button class="btn btn-xs" data-qdate="1">내일</button>
          <button class="btn btn-xs" data-qdate="2">모레</button>
          <label class="field-inline" style="margin-left:auto;">
            반영 방식
            <select id="inbMode" class="input-sm">
              <option value="add" ${mode === "add" ? "selected" : ""}>기존 입고에 더하기</option>
              <option value="replace" ${mode === "replace" ? "selected" : ""}>기존 입고 덮어쓰기</option>
            </select>
          </label>
        </div>

        <div class="toolbar" style="margin-bottom:10px;gap:6px;">
          <select id="inbSup" class="input-sm">
            <option value="all">전체 납품업체</option>
            <option value="__none__" ${supplierFilter === "__none__" ? "selected" : ""}>(업체 미지정)</option>
            ${sups.map((s) => `<option value="${escapeHtml(s)}" ${supplierFilter === s ? "selected" : ""}>${escapeHtml(s)}</option>`).join("")}
          </select>
          <button class="btn btn-sm" id="inbFillSup" ${supplierFilter === "all" ? "disabled" : ""} title="선택한 납품업체의 품목을 아래 리스트에 자동으로 채웁니다">업체 품목 채우기</button>
          <label class="field-inline" style="cursor:pointer;">
            <input type="checkbox" id="inbShowInact" ${showInactive ? "checked" : ""} />
            추적중단 포함
          </label>
          <span class="badge badge-blue" id="inbSummary" style="margin-left:auto;"></span>
        </div>

        <div class="table-wrap" style="max-height:410px;">
          <table class="data-table">
            <thead>
              <tr>
                <th class="center" style="width:32px;">#</th>
                <th>품목</th>
                <th class="num" style="width:74px;">기존 입고</th>
                <th style="width:130px;">입고 수량</th>
                <th style="width:160px;">메모 (선택)</th>
                <th class="center" style="width:36px;"></th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map((r, idx) => {
                  const exIn = r.pid ? existingDay[r.pid]?.[0] ?? null : null;
                  const prod = r.pid ? allProds.find((p) => p.id === r.pid) : null;
                  return `<tr data-ridx="${idx}">
                    <td class="center" style="color:var(--muted);">${idx + 1}</td>
                    <td>
                      <select class="inb-pid input-sm" style="width:100%;max-width:340px;">
                        ${buildProdOptions(r.pid)}
                      </select>
                    </td>
                    <td class="num inb-ex" style="color:var(--muted);">${exIn === null ? "-" : fmtNum(exIn)}</td>
                    <td>
                      <input type="text" class="inb-qty input-sm" value="${escapeHtml(r.qtyStr)}" placeholder="${prod && (prod.packUnit || 1) > 1 ? `예: ${prod.packUnit} 또는 =2*${prod.packUnit}` : "수량 (예: 30)"}" style="width:120px;text-align:right;font-weight:700;" />
                    </td>
                    <td>
                      <input type="text" class="inb-note input-sm" value="${escapeHtml(r.note)}" placeholder="입고 메모" style="width:150px;" />
                    </td>
                    <td class="center">
                      <button class="btn btn-xs inb-del" title="행 삭제">×</button>
                    </td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>
        <div class="toolbar" style="margin-top:10px;">
          <button class="btn btn-sm" id="inbAddRow">+ 행 추가</button>
          <button class="btn btn-sm" id="inbAdd5">+ 5행 추가</button>
          <span style="font-size:11.5px;color:var(--muted);margin-left:auto;">수량 칸에 <code>=3*30</code> 같은 수식도 입력 가능 · Enter로 다음 행 이동</span>
        </div>
      `,
      footerHtml: `
        <button class="btn" id="inbCancel">취소</button>
        <button class="btn btn-primary" id="inbApply">✅ 입고 일괄 반영</button>
      `,
    });

    const b = bodyEl();
    const f = footerEl();
    updateSummaryBadge();

    b.querySelector("#inbDate").addEventListener("change", (e) => {
      syncRowsFromDom();
      dateIso = e.target.value || ref;
      render();
    });
    b.querySelectorAll("[data-qdate]").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncRowsFromDom();
        dateIso = addDays(ref, Number(btn.dataset.qdate));
        render();
      });
    });
    b.querySelector("#inbMode").addEventListener("change", (e) => {
      syncRowsFromDom();
      mode = e.target.value;
    });
    b.querySelector("#inbSup").addEventListener("change", (e) => {
      syncRowsFromDom();
      supplierFilter = e.target.value;
      render();
    });
    b.querySelector("#inbShowInact").addEventListener("change", (e) => {
      syncRowsFromDom();
      showInactive = e.target.checked;
      render();
    });
    b.querySelector("#inbFillSup")?.addEventListener("click", () => {
      syncRowsFromDom();
      if (!availProds.length) return ctx.toast("해당 납품업체에 품목이 없습니다.", "warn");
      const existingPids = new Set(rows.filter((r) => r.pid).map((r) => r.pid));
      const nonEmpty = rows.filter((r) => r.pid || String(r.qtyStr || "").trim());
      for (const p of availProds) {
        if (!existingPids.has(p.id)) {
          nonEmpty.push({ pid: p.id, qtyStr: "", note: "" });
        }
      }
      rows = nonEmpty.length ? nonEmpty : [{ pid: "", qtyStr: "", note: "" }];
      render();
      bodyEl().querySelector(".inb-qty")?.focus();
    });

    b.querySelectorAll("tbody tr[data-ridx]").forEach((tr) => {
      const idx = Number(tr.dataset.ridx);
      const pidSel = tr.querySelector(".inb-pid");
      const qtyInp = tr.querySelector(".inb-qty");
      const noteInp = tr.querySelector(".inb-note");
      const exCell = tr.querySelector(".inb-ex");

      pidSel.addEventListener("change", () => {
        rows[idx].pid = pidSel.value;
        const exIn = pidSel.value ? existingDay[pidSel.value]?.[0] ?? null : null;
        exCell.textContent = exIn === null ? "-" : fmtNum(exIn);
        const prod = allProds.find((p) => p.id === pidSel.value);
        qtyInp.placeholder = prod && (prod.packUnit || 1) > 1 ? `예: ${prod.packUnit} 또는 =2*${prod.packUnit}` : "수량 (예: 30)";
        updateSummaryBadge();
        if (pidSel.value) qtyInp.focus();
      });
      qtyInp.addEventListener("input", () => {
        rows[idx].qtyStr = qtyInp.value;
        updateSummaryBadge();
      });
      noteInp.addEventListener("input", () => {
        rows[idx].note = noteInp.value;
      });

      const handleEnter = (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        syncRowsFromDom();
        if (idx === rows.length - 1) {
          rows.push({ pid: "", qtyStr: "", note: "" });
          render();
          const nextRow = bodyEl().querySelector(`tbody tr[data-ridx="${idx + 1}"]`);
          nextRow?.querySelector(".inb-pid")?.focus();
        } else {
          const nextRow = bodyEl().querySelector(`tbody tr[data-ridx="${idx + 1}"]`);
          const target = rows[idx + 1]?.pid ? nextRow?.querySelector(".inb-qty") : nextRow?.querySelector(".inb-pid");
          target?.focus();
        }
      };
      qtyInp.addEventListener("keydown", handleEnter);
      noteInp.addEventListener("keydown", handleEnter);

      tr.querySelector(".inb-del").addEventListener("click", () => {
        syncRowsFromDom();
        if (rows.length <= 1) {
          rows = [{ pid: "", qtyStr: "", note: "" }];
        } else {
          rows.splice(idx, 1);
        }
        render();
      });
    });

    b.querySelector("#inbAddRow").addEventListener("click", () => {
      syncRowsFromDom();
      rows.push({ pid: "", qtyStr: "", note: "" });
      render();
    });
    b.querySelector("#inbAdd5").addEventListener("click", () => {
      syncRowsFromDom();
      for (let i = 0; i < 5; i++) rows.push({ pid: "", qtyStr: "", note: "" });
      render();
    });

    f.querySelector("#inbCancel").addEventListener("click", closeModal);
    f.querySelector("#inbApply").addEventListener("click", () => {
      syncRowsFromDom();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
        return ctx.toast("입고 날짜를 올바르게 선택하세요.", "warn");
      }
      const entries = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const rawQty = String(r.qtyStr || "").trim();
        if (!r.pid && !rawQty) continue;
        if (!r.pid) return ctx.toast(`${i + 1}번째 행의 품목을 선택하세요.`, "warn");
        if (!rawQty) continue;
        const val = parseNumericInput(rawQty);
        if (val === undefined || val === null) {
          return ctx.toast(`${i + 1}번째 행 수량("${rawQty}")을 숫자로 인식할 수 없습니다.`, "warn");
        }
        entries.push({ pid: r.pid, qty: val, note: String(r.note || "").trim() });
      }
      if (!entries.length) {
        return ctx.toast("반영할 품목과 입고 수량을 최소 1건 입력하세요.", "warn");
      }

      // 같은 품목이 여러 행에 입력된 경우 합산
      const merged = new Map();
      for (const e of entries) {
        const prev = merged.get(e.pid);
        if (prev) {
          prev.qty = Math.round((prev.qty + e.qty) * 10000) / 10000;
          if (e.note) prev.note = prev.note ? `${prev.note} / ${e.note}` : e.note;
        } else {
          merged.set(e.pid, { ...e });
        }
      }

      const mk = monthKeyFromIso(dateIso);
      const dk = dateIso.slice(8, 10);
      const names = [];
      store.mutate(
        (s) => {
          const m = ensureMonth(s, mk);
          if (!m.days[dk]) m.days[dk] = {};
          for (const [pid, item] of merged.entries()) {
            const p = s.products.find((x) => x.id === pid);
            if (p) names.push(`${p.name}(${fmtNum(item.qty)})`);
            if (m.productIds && !m.productIds.includes(pid)) m.productIds.push(pid);
            const cur = m.days[dk][pid] ? [...m.days[dk][pid]] : [null, null, null];
            const prevVal = Number(cur[0]) || 0;
            const nextVal = mode === "add" ? Math.round((prevVal + item.qty) * 10000) / 10000 : item.qty;
            cur[0] = nextVal;
            m.days[dk][pid] = cur;
            if (item.note) {
              const nk = `${dk}:${pid}:in`;
              m.notes[nk] = m.notes[nk] && mode === "add" ? `${m.notes[nk]}\n${item.note}` : item.note;
            }
          }
        },
        {
          dirtyMonths: [mk],
          reason: "replaceAll",
          log: {
            source: "inbound",
            summary: `입고 등록 ${dateIso} (${mode === "add" ? "합산" : "덮어쓰기"}): ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` 외 ${names.length - 4}건` : ""}`,
          },
        }
      );
      ctx.toast(`${dateIso} 입고 ${merged.size}품목 반영 완료! (Ctrl+Z로 취소 가능)`, "ok");
      closeModal();
    });
  };
  render();
}

/* ============================================================================
 * 4. 설정 · 구글 시트 클라우드 연동 · 변경 이력
 * ============================================================================ */
export function openSettingsModal(ctx, initialTab = "cloud") {
  let tab = initialTab;
  const render = () => {
    const s = store.state.settings;
    const sm = store.state.syncMeta;
    let html = "";

    if (tab === "cloud") {
      html = `
        <div class="banner banner-info" style="font-size:12.5px;">
          <div>
            GitHub Pages 코드는 공개이고, 실제 재고 데이터는 <strong>본인 구글 시트(Apps Script)</strong>에만 저장됩니다.<br/>
            최초 설정: 프로젝트 폴더의 <code>google_apps_script/구글시트_연동가이드.txt</code> 참고 (약 3분).
          </div>
        </div>
        <div class="form-row">
          <label>Google Apps Script 웹 앱 URL</label>
          <input type="text" id="stGasUrl" value="${escapeHtml(s.gasUrl || "")}" placeholder="https://script.google.com/macros/s/.../exec" />
        </div>
        <div class="form-row">
          <label>비밀번호 (Code.gs의 SECRET_TOKEN)</label>
          <input type="password" id="stGasSecret" value="${escapeHtml(s.gasSecret || "")}" placeholder="예: damso-inv-2026!" />
        </div>
        <div class="toolbar" style="margin:10px 0;">
          <label class="field-inline" style="cursor:pointer;">
            <input type="checkbox" id="stAutoSync" ${s.autoSync ? "checked" : ""} />
            수정 시 자동 동기화 (1.6초 뒤 자동 저장)
          </label>
        </div>
        <div class="toolbar" style="margin-top:12px;">
          <button class="btn btn-primary" id="stTest">연결 테스트 · 저장</button>
          <button class="btn" id="stPull">☁️ 클라우드에서 불러오기</button>
          <button class="btn btn-amber" id="stPushAll">⬆ 클라우드에 전체 올리기</button>
        </div>
        <div style="margin-top:12px;font-size:12px;color:var(--muted);">
          마지막 동기화: <strong>${sm.lastSyncAt || "기록 없음"}</strong> ·
          미전송 변경: 월 ${sm.dirtyMonths.length}건 / 메타 ${sm.dirtyMeta ? "있음" : "없음"} / 기온 ${sm.dirtyWeatherYears.length}년
        </div>
        <hr style="border:none;border-top:1px solid var(--border-soft);margin:16px 0;" />
        <div class="form-row">
          <label>PC 로컬 브리지 주소 (익스트림포스 연동용)</label>
          <input type="text" id="stBridge" value="${escapeHtml(s.bridgeUrl || "http://127.0.0.1:8788")}" />
        </div>
        ${
          ctx.bridgeHealth?.hasLocalSeed
            ? `<button class="btn btn-sm" id="stLoadSeed">⚡ 메인 전산재고(로컬 원본) 다시 불러오기</button>`
            : ""
        }
      `;
    } else if (tab === "log") {
      const logs = store.state.auditLog || [];
      html = `
        <div class="table-wrap" style="max-height:460px;">
          <table class="data-table">
            <thead>
              <tr><th>시각</th><th>구분</th><th>기기</th><th>내용</th></tr>
            </thead>
            <tbody>
              ${logs
                .map(
                  (l) => `<tr>
                    <td style="font-size:11.5px;color:var(--muted);">${escapeHtml(l.ts || "")}</td>
                    <td><span class="badge ${l.source === "epos" ? "badge-warn" : l.source?.startsWith("excel") ? "badge-blue" : "badge-idle"}">${escapeHtml(l.source || "manual")}</span></td>
                    <td style="font-size:11.5px;color:var(--muted);">${escapeHtml(l.client || "")}</td>
                    <td style="white-space:normal;">${escapeHtml(l.summary || "")}</td>
                  </tr>`
                )
                .join("")}
              ${!logs.length ? `<tr><td colspan="4" class="center" style="padding:20px;color:var(--muted);">기록이 없습니다.</td></tr>` : ""}
            </tbody>
          </table>
        </div>
      `;
    } else {
      html = `
        <div class="form-row">
          <label>기준일 설정</label>
          <div class="toolbar">
            <input type="date" id="stRef" value="${s.referenceDate === "auto" ? "" : s.referenceDate}" />
            <button class="btn btn-sm" id="stRefAuto">오늘(자동)으로 복원</button>
          </div>
          <span class="form-hint">비우면 매일 자동으로 PC/폰의 오늘 날짜를 사용합니다.</span>
        </div>
        <hr style="border:none;border-top:1px solid var(--border-soft);margin:14px 0;" />
        <div class="form-row">
          <label>이 기기 잠금 / 로그아웃</label>
          <div class="toolbar">
            <button class="btn btn-sm" id="stLogout">🔒 로그아웃 (비밀번호 화면으로)</button>
            <button class="btn btn-danger btn-sm" id="stReset">로컬 캐시만 비우기</button>
          </div>
          <span class="form-hint">구글 시트 데이터는 안전하게 유지되며, 이 기기에 저장된 비밀번호와 캐시만 지웁니다.</span>
        </div>
      `;
    }

    openModal({
      title: "설정 · 클라우드 연동 · 변경 이력",
      html: `
        <div class="tab-strip">
          <button class="tab-pill ${tab === "cloud" ? "active" : ""}" data-stab="cloud">구글 시트 연동</button>
          <button class="tab-pill ${tab === "log" ? "active" : ""}" data-stab="log">변경 이력 (${store.state.auditLog.length})</button>
          <button class="tab-pill ${tab === "general" ? "active" : ""}" data-stab="general">일반 / 초기화</button>
        </div>
        ${html}
      `,
    });

    const b = bodyEl();
    b.querySelectorAll("[data-stab]").forEach((btn) =>
      btn.addEventListener("click", () => {
        tab = btn.dataset.stab;
        render();
      })
    );

    if (tab === "cloud") {
      const saveInputs = () => {
        store.updateSettings(
          {
            gasUrl: b.querySelector("#stGasUrl").value.trim(),
            gasSecret: b.querySelector("#stGasSecret").value.trim(),
            autoSync: b.querySelector("#stAutoSync").checked,
            bridgeUrl: b.querySelector("#stBridge").value.trim() || "http://127.0.0.1:8788",
          },
          { markDirty: false }
        );
      };
      b.querySelector("#stBridge").addEventListener("change", saveInputs);
      b.querySelector("#stAutoSync").addEventListener("change", saveInputs);
      b.querySelector("#stTest").addEventListener("click", async (e) => {
        saveInputs();
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "테스트 중...";
        try {
          const res = await pingCloud();
          const mcnt = Object.keys(res.manifest?.months || {}).length;
          ctx.toast(`구글 시트 연결 성공! (저장된 월: ${mcnt}개)`, "ok");
          ctx.updateSyncIndicator("synced");
        } catch (err) {
          ctx.toast(`연결 실패: ${err.message}`, "err");
          ctx.updateSyncIndicator("error", err.message);
        } finally {
          btn.disabled = false;
          btn.textContent = "연결 테스트 · 저장";
        }
      });
      b.querySelector("#stPull").addEventListener("click", async (e) => {
        saveInputs();
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const res = await pullAllFromCloud();
          if (res.empty) ctx.toast("클라우드가 비어 있습니다. [전체 올리기]로 업로드하세요.", "warn");
          else ctx.toast(`클라우드에서 ${res.months}개월 불러오기 완료!`, "ok");
          ctx.updateSyncIndicator("synced");
          render();
        } catch (err) {
          ctx.toast(`불러오기 실패: ${err.message}`, "err");
        } finally {
          btn.disabled = false;
        }
      });
      b.querySelector("#stPushAll").addEventListener("click", async (e) => {
        saveInputs();
        if (!confirm("현재 기기의 모든 데이터(품목·전체 월·기온)를 구글 시트에 덮어쓸까요?")) return;
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const res = await pushAllToCloud("웹에서 전체 데이터 업로드");
          ctx.toast(`구글 시트에 ${res.savedMonths.length}개월 업로드 완료!`, "ok");
          ctx.updateSyncIndicator("synced");
          render();
        } catch (err) {
          ctx.toast(`업로드 실패: ${err.message}`, "err");
        } finally {
          btn.disabled = false;
        }
      });
      b.querySelector("#stLoadSeed")?.addEventListener("click", () => {
        closeModal();
        ctx.onLoadLocalSeed();
      });
    } else if (tab === "general") {
      b.querySelector("#stRef")?.addEventListener("change", (e) => {
        store.updateSettings({ referenceDate: e.target.value || "auto" }, { markDirty: false });
        ctx.toast("기준일을 변경했습니다.", "ok");
      });
      b.querySelector("#stRefAuto")?.addEventListener("click", () => {
        store.updateSettings({ referenceDate: "auto" }, { markDirty: false });
        ctx.toast("기준일을 오늘(자동)으로 복원했습니다.", "ok");
        render();
      });
      b.querySelector("#stLogout")?.addEventListener("click", () => {
        if (!confirm("이 기기에서 로그아웃하고 비밀번호 잠금 화면으로 이동할까요?")) return;
        closeModal();
        ctx.logoutAndLock();
      });
      b.querySelector("#stReset")?.addEventListener("click", () => {
        if (!confirm("정말 이 기기의 로컬 데이터를 모두 비울까요?")) return;
        store.replaceAllData({ products: [], months: {}, weather: {} }, { markAllDirty: false, logSummary: "" });
        ctx.toast("로컬 데이터를 초기화했습니다.", "ok");
        closeModal();
      });
    }
  };
  render();
}

export async function handleQuickSyncClick(ctx) {
  if (!store.state.settings.gasUrl || !store.state.settings.gasSecret) {
    openSettingsModal(ctx, "cloud");
    return;
  }
  const sm = store.state.syncMeta;
  const hasDirty = sm.dirtyMeta || sm.dirtyMonths.length || sm.dirtyWeatherYears.length;
  ctx.updateSyncIndicator("syncing");
  try {
    if (hasDirty) {
      const res = await pushDirtyToCloud({ force: false });
      if (res.conflicts?.length) {
        if (confirm(`다른 기기에서 먼저 수정된 월이 있습니다: ${res.conflicts.join(", ")}\n\n[확인] 내 기기 값으로 덮어쓰기\n[취소] 클라우드에서 최신 값 불러오기`)) {
          await pushDirtyToCloud({ force: true });
          ctx.toast("내 기기 값으로 강제 저장했습니다.", "ok");
        } else {
          await pullAllFromCloud();
          ctx.toast("클라우드 최신 값으로 갱신했습니다.", "ok");
        }
      } else {
        ctx.toast("구글 시트 동기화(저장) 완료!", "ok");
      }
    } else {
      const res = await pullAllFromCloud();
      if (res.empty) ctx.toast("클라우드가 비어 있습니다.", "warn");
      else ctx.toast(`최신 데이터 확인 완료 (${res.months}개월)`, "ok");
    }
    ctx.updateSyncIndicator("synced");
  } catch (err) {
    ctx.toast(`동기화 오류: ${err.message}`, "err");
    ctx.updateSyncIndicator("error", err.message);
  }
}

/* ============================================================================
 * 5. 전산재고 장부 관리 (메인 + 서브 전산재고 이름변경 · 파일 저장 · 생성)
 * ============================================================================ */
export function openBooksModal(ctx) {
  const render = () => {
    store._syncActiveBookRef();
    const books = store.books;
    const refDate = store.getReferenceDate();

    const rowsHtml = books
      .map((b) => {
        const mkeys = Object.keys(b.months || {}).sort();
        const span = mkeys.length ? `${mkeys[0]} ~ ${mkeys[mkeys.length - 1]} (${mkeys.length}개월)` : "비어 있음";
        const isActive = b.id === store.activeBookId;
        return `
          <tr class="${isActive ? "row-warn" : ""}" data-bid="${b.id}">
            <td>
              <strong>${escapeHtml(b.name)}</strong>
              ${isActive ? `<span class="badge badge-blue" style="margin-left:4px;">현재 열림</span>` : ""}
              <div style="font-size:11px;color:var(--muted);margin-top:2px;">
                ${b.isMain ? "☁ 메인 (구글 시트 자동 동기화)" : "💾 서브 (로컬 보관 · 파일 저장 가능)"}
              </div>
            </td>
            <td style="font-size:12px;">${span}<br/><span style="color:var(--muted);">품목 ${(b.products || []).length}개</span></td>
            <td style="font-size:11.5px;color:var(--muted);">${escapeHtml((b.updatedAt || "").slice(0, 16))}</td>
            <td>
              <div class="toolbar" style="gap:4px;">
                ${!isActive ? `<button class="btn btn-xs btn-primary bk-open">열기</button>` : ""}
                <button class="btn btn-xs bk-rename">이름변경</button>
                <button class="btn btn-xs bk-xlsx" title="이 장부 이름으로 엑셀(.xlsx) 저장">엑셀 저장</button>
                <button class="btn btn-xs bk-json" title="이 장부 이름으로 JSON 백업 저장">JSON 저장</button>
                <button class="btn btn-xs bk-clone">복제</button>
                ${!b.isMain ? `<button class="btn btn-xs btn-danger bk-del">삭제</button>` : ""}
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    openModal({
      title: `전산재고 장부 관리 (${books.length}개)`,
      size: "lg",
      html: `
        <div class="toolbar" style="margin-bottom:12px;">
          <button class="btn btn-primary btn-sm" id="bkCloneCur">+ 현재 장부 복제해 서브 만들기</button>
          <button class="btn btn-sm" id="bkNewEmpty">+ 빈 서브 전산재고 만들기</button>
          <button class="btn btn-amber btn-sm" id="bkFromFile">📂 엑셀/JSON 파일로 서브 만들기</button>
          <button class="btn btn-sm" id="bkOpenCompare" style="margin-left:auto;">⚖️ 장부끼리 기간 대조</button>
          <input type="file" id="bkFileInp" accept=".xlsx,.json" class="hidden" />
        </div>
        <div class="table-wrap" style="max-height:440px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>장부 이름</th>
                <th>기간 · 품목</th>
                <th>최근 수정</th>
                <th>작업 (이름변경 · 파일 저장)</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="form-hint" style="margin-top:10px;">
          ※ <strong>서브 전산재고</strong>는 이름을 원하는 대로 바꾼 뒤 <b>[엑셀 저장]</b> 또는 <b>[JSON 저장]</b>을 누르면 그 이름 그대로 파일이 저장됩니다.<br/>
          ※ 2024·2025년 엑셀을 메인에 합치려면 상단 <b>[엑셀·비교 → 가져오기]</b>에서 <b>[현재 장부에 병합 추가]</b>를, 별도 비교용으로 두려면 위 <b>[엑셀/JSON 파일로 서브 만들기]</b>를 사용하세요.
        </div>
      `,
    });

    const b = bodyEl();
    b.querySelector("#bkCloneCur").addEventListener("click", () => {
      const cur = store.getActiveBook();
      const name = prompt("새 서브 전산재고 이름을 입력하세요:", `${cur.name} 사본_${refDate}`);
      if (!name || !name.trim()) return;
      store.createSubBook(name.trim(), { products: cur.products, months: cur.months, switchTo: true });
      ctx.toast(`서브 전산재고 [${name.trim()}] 생성 완료!`, "ok");
      render();
    });

    b.querySelector("#bkNewEmpty").addEventListener("click", () => {
      const name = prompt("새 빈 서브 전산재고 이름을 입력하세요:", `서브 전산재고_${refDate}`);
      if (!name || !name.trim()) return;
      store.createSubBook(name.trim(), { products: [], months: {}, switchTo: true });
      ctx.toast(`빈 서브 전산재고 [${name.trim()}] 생성 완료!`, "ok");
      render();
    });

    const fileInp = b.querySelector("#bkFileInp");
    b.querySelector("#bkFromFile").addEventListener("click", () => fileInp.click());
    fileInp.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const defName = file.name.replace(/\.(xlsx|json)$/i, "");
      const name = prompt("생성할 서브 전산재고 이름을 입력하세요:", defName);
      if (!name || !name.trim()) return;
      try {
        if (file.name.toLowerCase().endsWith(".json")) {
          const obj = JSON.parse(await file.text());
          if (!obj.products || !obj.months) throw new Error("올바른 전산재고 JSON 파일이 아닙니다.");
          store.createSubBook(name.trim(), { products: obj.products, months: obj.months, switchTo: true });
        } else {
          ctx.toast("엑셀 분석 중...", "info");
          const parsed = await parseWorkbookFromBuffer(await file.arrayBuffer(), store.getMainBook().products || []);
          store.createSubBook(name.trim(), { products: parsed.products, months: parsed.months, switchTo: true });
        }
        ctx.toast(`서브 전산재고 [${name.trim()}] 불러오기 완료!`, "ok");
        render();
      } catch (err) {
        ctx.toast(`불러오기 실패: ${err.message}`, "err");
      }
    });

    b.querySelector("#bkOpenCompare").addEventListener("click", () => openCompareModal(ctx));

    b.querySelectorAll("tbody tr[data-bid]").forEach((tr) => {
      const bid = tr.dataset.bid;
      const book = store.getBook(bid);
      if (!book) return;
      const safeName = book.name.replace(/[\\/:*?"<>|]/g, "_");

      tr.querySelector(".bk-open")?.addEventListener("click", () => {
        store.switchBook(bid);
        ctx.toast(`[${book.name}]로 전환했습니다.`, "ok");
        closeModal();
      });
      tr.querySelector(".bk-rename")?.addEventListener("click", () => {
        const next = prompt("새 장부 이름을 입력하세요:", book.name);
        if (!next || !next.trim() || next.trim() === book.name) return;
        store.renameBook(bid, next.trim());
        ctx.toast(`이름을 [${next.trim()}]으로 변경했습니다.`, "ok");
        render();
      });
      tr.querySelector(".bk-xlsx")?.addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        const snap = store.getBookStateSnapshot(bid);
        if (!Object.keys(snap.months).length) return ctx.toast("저장할 월 데이터가 없습니다.", "warn");
        btn.disabled = true;
        btn.textContent = "생성중...";
        try {
          const blob = await exportWorkbookToXlsx(snap);
          triggerDownload(blob, `${safeName}.xlsx`);
          ctx.toast(`[${safeName}.xlsx] 저장 완료!`, "ok");
        } catch (err) {
          ctx.toast(`엑셀 저장 실패: ${err.message}`, "err");
        } finally {
          btn.disabled = false;
          btn.textContent = "엑셀 저장";
        }
      });
      tr.querySelector(".bk-json")?.addEventListener("click", () => {
        const snap = store.getBookStateSnapshot(bid);
        const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
        triggerDownload(blob, `${safeName}.json`);
        ctx.toast(`[${safeName}.json] 저장 완료!`, "ok");
      });
      tr.querySelector(".bk-clone")?.addEventListener("click", () => {
        const name = prompt("복제할 서브 전산재고 이름:", `${book.name} 사본`);
        if (!name || !name.trim()) return;
        store.createSubBook(name.trim(), { products: book.products, months: book.months, switchTo: false });
        ctx.toast(`[${name.trim()}] 복제 완료!`, "ok");
        render();
      });
      tr.querySelector(".bk-del")?.addEventListener("click", () => {
        if (!confirm(`서브 전산재고 [${book.name}]를 삭제할까요?\n(필요하면 먼저 엑셀/JSON으로 저장해 두세요.)`)) return;
        store.deleteSubBook(bid);
        ctx.toast(`[${book.name}] 삭제됨`, "ok");
        render();
      });
    });
  };
  render();
}

/* ============================================================================
 * 6. 원하는 전산재고끼리 기간 설정 대조 (Compare)
 * ============================================================================ */
export function openCompareModal(ctx, initialA = null, initialB = null) {
  store._syncActiveBookRef();
  const refDate = store.getReferenceDate();
  const books = store.books;

  let sourceA = initialA || store.activeBookId || MAIN_BOOK_ID;
  let sourceB = initialB || (books.find((b) => b.id !== sourceA)?.id || "__file_b__");
  let fileBookA = null; // { name, products, months }
  let fileBookB = null;
  let startDate = `${refDate.slice(0, 7)}-01`;
  let endDate = refDate;
  let ignoreBlankZero = true;
  let includeNotes = true;
  let includeSettle = true;
  let search = "";
  let res = null;
  let selectedIds = new Set();

  const resolveSource = (src, fileObj) => {
    if (src === "__file_a__" || src === "__file_b__") return fileObj;
    return store.getBook(src);
  };

  const runCompare = () => {
    const a = resolveSource(sourceA, fileBookA);
    const b = resolveSource(sourceB, fileBookB);
    if (!a || !b) {
      res = null;
      return;
    }
    res = compareBooksInRange(a, b, {
      startDate,
      endDate,
      ignoreBlankZero,
      includeNotes,
      includeSettle,
    });
    selectedIds = new Set(res.diffs.map((d) => d.id));
  };

  const render = () => {
    const bookList = store.books;
    const objA = resolveSource(sourceA, fileBookA);
    const objB = resolveSource(sourceB, fileBookB);
    const nameA = objA ? objA.name : "(파일 선택 필요)";
    const nameB = objB ? objB.name : "(파일 선택 필요)";

    const q = search.trim().toLowerCase();
    const filtered = (res?.diffs || []).filter(
      (d) => !q || d.productName.toLowerCase().includes(q) || d.fieldLabel.includes(q) || d.date.includes(q)
    );
    const matchRate =
      res && res.checkedCells > 0
        ? (((res.checkedCells - res.diffs.filter((d) => d.kind !== "note").length) / res.checkedCells) * 100).toFixed(2)
        : "100.00";

    const buildOpts = (cur, fileKey, fileObj) => `
      ${bookList
        .map(
          (bk) =>
            `<option value="${bk.id}" ${cur === bk.id ? "selected" : ""}>${bk.isMain ? "☁ " : "💾 "}${escapeHtml(bk.name)} (${Object.keys(bk.months || {}).length}개월)</option>`
        )
        .join("")}
      <option value="${fileKey}" ${cur === fileKey ? "selected" : ""}>📗 엑셀(.xlsx)/JSON 파일 직접 선택${fileObj ? `: ${escapeHtml(fileObj.name)}` : ""}</option>
    `;

    openModal({
      title: "전산재고 기간 대조 (장부 ↔ 장부 / 엑셀)",
      size: "lg",
      html: `
        <div class="form-grid" style="margin-bottom:10px;">
          <div class="form-row">
            <label>기준 전산재고 (A)</label>
            <div class="toolbar" style="gap:4px;">
              <select id="cmpA" style="flex:1;">${buildOpts(sourceA, "__file_a__", fileBookA)}</select>
              ${sourceA === "__file_a__" ? `<button class="btn btn-sm" id="cmpPickA">파일 선택</button>` : ""}
            </div>
            <input type="file" id="cmpFileA" accept=".xlsx,.json" class="hidden" />
          </div>
          <div class="form-row">
            <label>비교 전산재고 (B)</label>
            <div class="toolbar" style="gap:4px;">
              <select id="cmpB" style="flex:1;">${buildOpts(sourceB, "__file_b__", fileBookB)}</select>
              ${sourceB === "__file_b__" ? `<button class="btn btn-sm" id="cmpPickB">파일 선택</button>` : ""}
            </div>
            <input type="file" id="cmpFileB" accept=".xlsx,.json" class="hidden" />
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:10px;padding:10px;background:#f8fafc;border:1px solid var(--border-soft);border-radius:8px;">
          <label class="field-inline">시작일 <input type="date" id="cmpStart" value="${startDate}" class="input-sm" /></label>
          <label class="field-inline">종료일 <input type="date" id="cmpEnd" value="${endDate}" class="input-sm" /></label>
          <button class="btn btn-xs" data-preset="month">이번 달</button>
          <button class="btn btn-xs" data-preset="7d">최근 7일</button>
          <button class="btn btn-xs" data-preset="30d">최근 30일</button>
          <button class="btn btn-xs" data-preset="year">올해 전체</button>
          <button class="btn btn-xs" data-preset="all">전체 기간</button>
          <button class="btn btn-primary btn-sm" id="cmpRun" style="margin-left:auto;">🔍 기간 대조 실행</button>
        </div>

        <div class="toolbar" style="margin-bottom:10px;">
          <label class="field-inline" style="cursor:pointer;"><input type="checkbox" id="cmpIgnZ" ${ignoreBlankZero ? "checked" : ""} /> 빈칸 ↔ 0 무시</label>
          <label class="field-inline" style="cursor:pointer;"><input type="checkbox" id="cmpSettle" ${includeSettle ? "checked" : ""} /> 월 정산 포함</label>
          <label class="field-inline" style="cursor:pointer;"><input type="checkbox" id="cmpNotes" ${includeNotes ? "checked" : ""} /> 메모 포함</label>
          <input type="text" id="cmpSearch" value="${escapeHtml(search)}" placeholder="품목/날짜 검색..." class="input-sm" style="margin-left:auto;width:150px;" />
        </div>

        ${
          !res
            ? `<div class="banner banner-info">비교할 두 전산재고와 기간을 선택한 뒤 <b>[기간 대조 실행]</b>을 눌러주세요. (서브 전산재고가 없으면 비교 대상 B에서 엑셀 파일을 직접 골라도 바로 대조됩니다.)</div>`
            : `
          <div class="toolbar" style="margin-bottom:10px;">
            <span class="badge ${res.diffs.length ? "badge-warn" : "badge-ok"}">
              ${res.diffs.length ? `차이 ${res.diffs.length}건 발견 (일치율 ${matchRate}%)` : `✅ 지정 기간 완전 일치! (${res.checkedCells.toLocaleString()}셀 점검)`}
            </span>
            ${res.onlyInAProducts.length ? `<span class="badge badge-idle">A에만 있는 품목 ${res.onlyInAProducts.length}개</span>` : ""}
            ${res.onlyInBProducts.length ? `<span class="badge badge-blue">B에만 있는 품목 ${res.onlyInBProducts.length}개</span>` : ""}
            ${res.diffs.length ? `<button class="btn btn-xs" id="cmpCsv" style="margin-left:auto;">📄 대조 결과 CSV 저장</button>` : ""}
          </div>
          ${
            filtered.length
              ? `
            <div class="table-wrap" style="max-height:330px;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:28px;"><input type="checkbox" id="cmpAll" ${filtered.every((d) => selectedIds.has(d.id)) ? "checked" : ""} /></th>
                    <th>날짜</th>
                    <th>품목</th>
                    <th>항목</th>
                    <th class="num">A: ${escapeHtml(nameA.slice(0, 14))}</th>
                    <th class="num">B: ${escapeHtml(nameB.slice(0, 14))}</th>
                    <th class="num">차이 (B−A)</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered
                    .slice(0, 500)
                    .map((d) => {
                      const isNote = d.kind === "note";
                      const delta =
                        !isNote && (typeof d.valA === "number" || typeof d.valB === "number")
                          ? (Number(d.valB) || 0) - (Number(d.valA) || 0)
                          : null;
                      return `<tr>
                        <td><input type="checkbox" class="cmp-cb" value="${escapeHtml(d.id)}" ${selectedIds.has(d.id) ? "checked" : ""} /></td>
                        <td><strong>${d.date}</strong>${d.kind === "settle" ? " (정산)" : ""}</td>
                        <td><strong>${escapeHtml(d.productName)}</strong></td>
                        <td>${d.fieldLabel}</td>
                        <td class="num" style="color:var(--muted);">${isNote ? escapeHtml(d.valA || "(없음)") : d.valA === null ? "(빈칸)" : fmtNum(d.valA)}</td>
                        <td class="num" style="font-weight:800;color:var(--navy);">${isNote ? escapeHtml(d.valB || "(없음)") : d.valB === null ? "(빈칸)" : fmtNum(d.valB)}</td>
                        <td class="num">${delta !== null ? `<span class="${delta > 0 ? "pct-up" : "pct-down"}">${delta > 0 ? "+" : ""}${fmtNum(delta)}</span>` : ""}</td>
                      </tr>`;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>
            ${filtered.length > 500 ? `<div class="form-hint">상위 500건만 표시 중입니다. (전체 CSV 저장/반영은 모두 포함)</div>` : ""}
            <div class="toolbar" style="margin-top:12px;">
              ${
                sourceA !== "__file_a__"
                  ? `<button class="btn btn-primary btn-sm" id="cmpBtoA">선택 항목(${selectedIds.size}건)을 B → A[${escapeHtml(nameA)}]로 반영</button>`
                  : ""
              }
              ${
                sourceB !== "__file_b__"
                  ? `<button class="btn btn-amber btn-sm" id="cmpAtoB">선택 항목(${selectedIds.size}건)을 A → B[${escapeHtml(nameB)}]로 반영</button>`
                  : ""
              }
            </div>
          `
              : ""
          }
        `
        }
      `,
    });

    const b = bodyEl();
    const loadFileInto = async (file, which) => {
      try {
        let obj;
        if (file.name.toLowerCase().endsWith(".json")) {
          const parsed = JSON.parse(await file.text());
          obj = { name: file.name, products: parsed.products || [], months: parsed.months || {} };
        } else {
          ctx.toast("엑셀 분석 중...", "info");
          const parsed = await parseWorkbookFromBuffer(await file.arrayBuffer(), store.getMainBook().products || []);
          obj = { name: file.name, products: parsed.products, months: parsed.months };
        }
        if (which === "A") fileBookA = obj;
        else fileBookB = obj;
        runCompare();
        render();
      } catch (err) {
        ctx.toast(`파일 읽기 실패: ${err.message}`, "err");
      }
    };

    b.querySelector("#cmpA").addEventListener("change", (e) => {
      sourceA = e.target.value;
      if (sourceA === "__file_a__" && !fileBookA) b.querySelector("#cmpFileA").click();
      else { runCompare(); render(); }
    });
    b.querySelector("#cmpB").addEventListener("change", (e) => {
      sourceB = e.target.value;
      if (sourceB === "__file_b__" && !fileBookB) b.querySelector("#cmpFileB").click();
      else { runCompare(); render(); }
    });
    b.querySelector("#cmpPickA")?.addEventListener("click", () => b.querySelector("#cmpFileA").click());
    b.querySelector("#cmpPickB")?.addEventListener("click", () => b.querySelector("#cmpFileB").click());
    b.querySelector("#cmpFileA").addEventListener("change", (e) => { if (e.target.files?.[0]) loadFileInto(e.target.files[0], "A"); });
    b.querySelector("#cmpFileB").addEventListener("change", (e) => { if (e.target.files?.[0]) loadFileInto(e.target.files[0], "B"); });

    b.querySelector("#cmpStart").addEventListener("change", (e) => { startDate = e.target.value; });
    b.querySelector("#cmpEnd").addEventListener("change", (e) => { endDate = e.target.value; });
    b.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.preset;
        if (k === "month") { startDate = `${refDate.slice(0, 7)}-01`; endDate = refDate; }
        else if (k === "7d") { startDate = addDays(refDate, -6); endDate = refDate; }
        else if (k === "30d") { startDate = addDays(refDate, -29); endDate = refDate; }
        else if (k === "year") { startDate = `${refDate.slice(0, 4)}-01-01`; endDate = `${refDate.slice(0, 4)}-12-31`; }
        else { startDate = ""; endDate = ""; }
        runCompare();
        render();
      });
    });

    b.querySelector("#cmpRun").addEventListener("click", () => {
      if (!resolveSource(sourceA, fileBookA) || !resolveSource(sourceB, fileBookB)) {
        return ctx.toast("비교할 두 전산재고를 먼저 선택하세요.", "warn");
      }
      runCompare();
      render();
    });
    b.querySelector("#cmpIgnZ").addEventListener("change", (e) => { ignoreBlankZero = e.target.checked; runCompare(); render(); });
    b.querySelector("#cmpSettle").addEventListener("change", (e) => { includeSettle = e.target.checked; runCompare(); render(); });
    b.querySelector("#cmpNotes").addEventListener("change", (e) => { includeNotes = e.target.checked; runCompare(); render(); });

    const sInp = b.querySelector("#cmpSearch");
    const applySearch = () => {
      search = sInp.value;
      const pos = sInp.selectionStart ?? search.length;
      render();
      const el = bodyEl().querySelector("#cmpSearch");
      if (el) { el.focus(); el.setSelectionRange(pos, pos); }
    };
    sInp?.addEventListener("input", (e) => { if (!e.isComposing) applySearch(); });
    sInp?.addEventListener("compositionend", applySearch);

    b.querySelector("#cmpAll")?.addEventListener("change", (e) => {
      filtered.forEach((d) => (e.target.checked ? selectedIds.add(d.id) : selectedIds.delete(d.id)));
      render();
    });
    b.querySelectorAll(".cmp-cb").forEach((cb) => {
      cb.addEventListener("change", () => {
        if (cb.checked) selectedIds.add(cb.value);
        else selectedIds.delete(cb.value);
        const btn1 = b.querySelector("#cmpBtoA");
        const btn2 = b.querySelector("#cmpAtoB");
        if (btn1) btn1.textContent = `선택 항목(${selectedIds.size}건)을 B → A[${nameA}]로 반영`;
        if (btn2) btn2.textContent = `선택 항목(${selectedIds.size}건)을 A → B[${nameB}]로 반영`;
      });
    });

    b.querySelector("#cmpCsv")?.addEventListener("click", () => {
      const lines = [["날짜", "월", "품목", "항목", `A(${nameA})`, `B(${nameB})`, "차이(B-A)"].join(",")];
      for (const d of res.diffs) {
        const delta = d.kind !== "note" ? (Number(d.valB) || 0) - (Number(d.valA) || 0) : "";
        const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        lines.push([d.date, d.month, esc(d.productName), esc(d.fieldLabel), esc(d.valA ?? ""), esc(d.valB ?? ""), delta].join(","));
      }
      const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      triggerDownload(blob, `전산재고_대조_${startDate || "전체"}_${endDate || "전체"}.csv`);
      ctx.toast("대조 결과 CSV 저장 완료!", "ok");
    });

    const applyDirection = (dir) => {
      if (!selectedIds.size) return ctx.toast("반영할 항목을 선택하세요.", "warn");
      const targetBookId = dir === "BtoA" ? sourceA : sourceB;
      const srcObj = dir === "BtoA" ? objB : objA;
      const toApply = res.diffs.filter((d) => selectedIds.has(d.id));
      const touched = new Set();

      store.mutateBook(
        targetBookId,
        (target) => {
          const byNorm = new Map((target.products || []).map((p) => [p.name.replace(/\s+/g, "").toLowerCase(), p]));
          for (const d of toApply) {
            const val = dir === "BtoA" ? d.valB : d.valA;
            let pid = dir === "BtoA" ? d.pidA : d.pidB;
            if (!pid) {
              const nk = d.productName.replace(/\s+/g, "").toLowerCase();
              let ex = byNorm.get(nk);
              if (!ex) {
                const srcP = (srcObj.products || []).find((p) => p.name.replace(/\s+/g, "").toLowerCase() === nk);
                ex = srcP ? structuredClone(srcP) : { id: "p" + Date.now().toString(36).slice(-4), name: d.productName, color: "#E2E8F0", category: "기타", active: true };
                if (target.products.some((p) => p.id === ex.id)) ex.id = "p" + Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 4);
                target.products.push(ex);
                byNorm.set(nk, ex);
              }
              pid = ex.id;
            }
            const m = ensureMonth(target, d.month);
            touched.add(d.month);
            if (d.kind === "note") {
              const nk = `${d.rowType}:${pid}:${d.field}`;
              if (!val) delete m.notes[nk];
              else m.notes[nk] = val;
            } else if (d.kind === "settle") {
              const cur = m.settlement[pid] ? [...m.settlement[pid]] : [null, null];
              cur[d.field === "in" ? 0 : 1] = val;
              if (cur[0] === null && cur[1] === null) delete m.settlement[pid];
              else m.settlement[pid] = cur;
            } else {
              if (!m.days[d.rowType]) m.days[d.rowType] = {};
              const cur = m.days[d.rowType][pid] ? [...m.days[d.rowType][pid]] : [null, null, null];
              const idx = d.field === "in" ? 0 : d.field === "out" ? 1 : 2;
              cur[idx] = val;
              if (cur[0] === null && cur[1] === null && cur[2] === null) delete m.days[d.rowType][pid];
              else m.days[d.rowType][pid] = cur;
            }
          }
        },
        {
          dirtyMonths: [...touched],
          dirtyMeta: true,
          log: {
            source: "compare",
            summary: `대조 반영 (${dir === "BtoA" ? `${nameB} → ${nameA}` : `${nameA} → ${nameB}`}, ${toApply.length}건)`,
          },
        }
      );
      ctx.toast(`${toApply.length}건을 반영했습니다.`, "ok");
      runCompare();
      render();
    };

    b.querySelector("#cmpBtoA")?.addEventListener("click", () => applyDirection("BtoA"));
    b.querySelector("#cmpAtoB")?.addEventListener("click", () => applyDirection("AtoB"));
  };

  if (resolveSource(sourceA, fileBookA) && resolveSource(sourceB, fileBookB)) {
    runCompare();
  }
  render();
}
