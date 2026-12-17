/** 모달 UI 모음: 익스트림포스 연동/매핑, 엑셀 내보내기/가져오기/차이비교(Diff), 품목관리, 설정/구글시트/이력 */

import {
  COLOR_PRESETS,
  addDays,
  escapeHtml,
  fmtNum,
  monthKeyFromIso,
  pad2,
  weekdayKo,
  weekdayOf,
} from "./config.js";
import { ensureMonth, store } from "./store.js";
import {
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
  mapEposDayRows,
  queryEposDay,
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

    let content = "";
    if (activeTab === "export") {
      content = `
        <p style="margin-top:0;color:var(--muted);font-size:13px;">
          기존 <b>2026년_전산재고.xlsx</b>와 동일한 양식(시트명, 품목별 색상, 입고 빨강/추가 파랑, 전월재고 노랑 및 시트 참조 수식, 일별 재고 수식, 월 재고 정산, 셀 메모)으로 내보냅니다.<br/>
          <strong>하단의 일평균/주평균 행은 제외됩니다.</strong>
        </p>
        ${
          !hasData
            ? `<div class="banner banner-warn">내보낼 데이터가 없습니다.</div>`
            : `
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
          triggerDownload(blob, `담소_전산재고_${refDate}.xlsx`);
          ctx.toast(`엑셀 내보내기 완료 (${chosen.length}개월)`, "ok");
        } catch (err) {
          ctx.toast(`내보내기 실패: ${err.message}`, "err");
        } finally {
          btn.disabled = false;
          btn.textContent = "📗 엑셀(.xlsx) 다운로드";
        }
      });
      b.querySelector("#exJsonBtn").addEventListener("click", () => {
        const snap = structuredClone(store.state);
        delete snap.settings.gasSecret;
        delete snap.settings.gasUrl;
        const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
        triggerDownload(blob, `담소_전산재고_백업_${refDate}.json`);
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
      return `
        <div class="banner banner-ok">
          <div>
            <strong>파싱 완료:</strong> ${sm.monthCount}개월 (${sm.monthKeys[0]} ~ ${sm.monthKeys[sm.monthKeys.length - 1]}) ·
            품목 ${sm.productCount}개 · 셀 메모 ${sm.noteCount}건
            ${diffRes ? ` · 현재 웹과 차이 ${diffRes.diffs.length}건` : ""}
          </div>
          ${diffRes && store.state.products.length ? `<button class="btn btn-sm" id="impGoDiff">차이 먼저 보기</button>` : ""}
        </div>
        <div class="form-row">
          <label>가져올 월 선택</label>
          <div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px;border:1px solid var(--border-soft);border-radius:8px;background:#f8fafc;">
            ${sm.monthKeys.map((m) => `<label style="cursor:pointer;"><input type="checkbox" class="imp-m" value="${m}" checked /> ${m}</label>`).join("")}
          </div>
        </div>
        <div class="toolbar" style="margin-top:12px;">
          <button class="btn btn-primary" id="impApplyBtn">선택 월 가져오기 (웹에 덮어쓰기)</button>
        </div>
        <div class="form-hint" style="margin-top:6px;">※ 기존에 등록해 둔 품목별 익스트림포스 코드·안전재고 설정은 그대로 유지됩니다.</div>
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
  };

  const render = () => {
    const isOk = health?.ok && health?.epos?.connected;
    const mappedCnt = store.state.products.filter((p) => p.eposCode).length;
    const unmappedActive = store.state.products.filter((p) => p.active && !p.eposCode);

    let body = "";
    if (tab === "sync") {
      body = `
        <div class="banner ${isOk ? "banner-ok" : "banner-warn"}">
          <div>
            <strong>PC 로컬 브리지:</strong> ${health?.ok ? "실행 중" : "미연결"} ·
            <strong>익스트림포스:</strong> ${escapeHtml(health?.epos?.message || "브리지_실행.bat 또는 EXE를 실행하세요.")}
          </div>
          <button class="btn btn-sm" id="epRecheck">다시 확인</button>
        </div>

        ${
          !health?.ok
            ? `<div style="font-size:12.5px;color:var(--muted);margin-bottom:12px;line-height:1.5;">
                PC에서 <code>bridge/브리지_실행.bat</code> (또는 빌드된 <code>담소_전산재고_브리지.exe</code>)을 실행하고,<br/>
                Microsoft Edge(IE 모드)에서 익스트림포스에 로그인해 두세요. (모바일에서는 브라우저 보안상 지원되지 않습니다.)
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
                <th>익스트림포스 코드</th>
                <th>참고 상품명</th>
                <th class="num" style="width:68px;">배수</th>
                <th>추천 / 선택</th>
              </tr>
            </thead>
            <tbody>
              ${store.state.products
                .map((p) => {
                  const sug = suggestions[p.id];
                  return `<tr>
                    <td><span class="swatch" style="background:${p.color};"></span> <strong>${escapeHtml(p.name)}</strong></td>
                    <td class="center"><input type="checkbox" class="map-act" data-pid="${p.id}" ${p.active ? "checked" : ""} /></td>
                    <td><input type="text" class="map-code input-sm" data-pid="${p.id}" value="${escapeHtml(p.eposCode || "")}" style="width:76px;" placeholder="코드" /></td>
                    <td style="font-size:11.5px;color:var(--muted);">${escapeHtml(p.eposName || "")}</td>
                    <td><input type="number" class="map-mult input-sm" data-pid="${p.id}" value="${p.eposMultiplier ?? 1}" step="0.5" style="width:62px;" /></td>
                    <td>
                      ${
                        catalog
                          ? `<select class="map-pick input-sm" data-pid="${p.id}" style="max-width:210px;">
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
        statusMsg = "익스트림포스 [상품별 출고반품 현황] 조회 중...";
        render();
        try {
          if (startDate === endDate) {
            const res = await queryEposDay(startDate, offsetDays, false);
            results = [{ invDate: res.invDate, sendDate: res.sendDate, rows: res.rows, rowCount: res.rows.length }];
            statusMsg = res.cached ? "이미 화면에 열려 있는 데이터를 즉시 읽었습니다." : "조회 완료!";
            busy = false;
            render();
          } else {
            const started = await startEposRangeJob(startDate, endDate, { offsetDays, skipSaturdays: skipSat });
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
          sel.closest("tr").children[3].textContent = name;
        });
      });
      b.querySelector("#epSaveMap")?.addEventListener("click", () => {
        store.mutate(
          (s) => {
            for (const p of s.products) {
              const cInp = b.querySelector(`.map-code[data-pid="${p.id}"]`);
              const aInp = b.querySelector(`.map-act[data-pid="${p.id}"]`);
              const mInp = b.querySelector(`.map-mult[data-pid="${p.id}"]`);
              if (cInp) {
                p.eposCode = cInp.value.trim();
                const nameCell = cInp.closest("tr")?.children[3]?.textContent?.trim();
                if (nameCell) p.eposName = nameCell;
              }
              if (aInp) p.active = aInp.checked;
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
      return { ...d, mapped: mapEposDayRows(d.rows, store.state.products, existing, qtyField) };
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
                    <th class="num">원본 행</th>
                    <th class="num">매칭 출고</th>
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
                      return `<tr>
                        <td><strong>${d.invDate}</strong> (${weekdayKo(d.invDate)})</td>
                        <td>${d.sendDate}</td>
                        <td class="num">${d.rows.length}</td>
                        <td class="num"><strong>${d.mapped.matched.length}</strong></td>
                        <td class="num" style="color:${chg ? "#b45309" : "var(--muted)"};font-weight:700;">${chg}</td>
                        <td class="num">${fillZero && d.rows.length > 0 ? d.mapped.zeroActive.length : 0}</td>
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
        tag: x.returnQty > 0 ? "반품주의" : x.changed ? (x.existing === null ? "신규" : "변경") : "동일",
      })),
      ...(fillZero && d.rows.length > 0
        ? m.zeroActive.map((z) => ({
            p: z.product,
            old: z.existing,
            val: 0,
            ret: 0,
            changed: z.existing !== 0,
            tag: "0 채움",
          }))
        : []),
    ];
    return `
      <table class="data-table">
        <thead>
          <tr><th>품목명</th><th class="num">기존 출고</th><th class="num">반영 출고</th><th class="num">반품</th><th class="center">상태</th></tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `<tr class="${r.ret > 0 ? "row-danger" : r.changed ? "row-warn" : ""}">
                <td><span class="swatch" style="background:${r.p.color};"></span> <strong>${escapeHtml(r.p.name)}</strong></td>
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
          const mapped = mapEposDayRows(d.rows, s.products, existing, qtyField);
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
          if (fillZero && !isSat && d.rows.length > 0) {
            for (const z of mapped.zeroActive) writeOut(z.product.id, 0);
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
 * 3. 품목 및 안전재고 관리
 * ============================================================================ */
export function openProductsModal(ctx) {
  const render = () => {
    const prods = store.state.products;
    openModal({
      title: `품목 · 안전재고 · 발주단위 관리 (${prods.length}개)`,
      size: "lg",
      html: `
        <div class="toolbar" style="margin-bottom:10px;">
          <button class="btn btn-primary btn-sm" id="pmAdd">+ 새 품목 추가</button>
          <span style="font-size:12px;color:var(--muted);">위험일 이하: 빨강 · 주의일 이하: 노랑 · 발주단위(*N): 추천 발주량 올림 배수</span>
        </div>
        <div class="table-wrap" style="max-height:520px;">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:42px;">색</th>
                <th>품목명</th>
                <th>분류</th>
                <th class="center">추적</th>
                <th class="num" style="width:62px;">위험일</th>
                <th class="num" style="width:62px;">주의일</th>
                <th class="num" style="width:62px;">목표일</th>
                <th class="num" style="width:66px;">단위*N</th>
                <th style="width:70px;">순서</th>
              </tr>
            </thead>
            <tbody>
              ${prods
                .map(
                  (p, i) => `<tr data-pid="${p.id}">
                    <td><input type="color" class="pm-color" value="${p.color || "#e2e8f0"}" style="width:28px;height:24px;padding:0;border:none;" /></td>
                    <td><input type="text" class="pm-name input-sm" value="${escapeHtml(p.name)}" style="min-width:150px;" /></td>
                    <td><input type="text" class="pm-cat input-sm" value="${escapeHtml(p.category || "")}" style="width:92px;" /></td>
                    <td class="center"><input type="checkbox" class="pm-act" ${p.active ? "checked" : ""} /></td>
                    <td><input type="number" class="pm-danger input-sm" value="${p.dangerDays ?? 3}" min="0" max="60" style="width:54px;" /></td>
                    <td><input type="number" class="pm-warn input-sm" value="${p.warnDays ?? 7}" min="0" max="90" style="width:54px;" /></td>
                    <td><input type="number" class="pm-target input-sm" value="${p.targetDays ?? 14}" min="1" max="120" style="width:54px;" /></td>
                    <td><input type="number" class="pm-pack input-sm" value="${p.packUnit ?? 1}" min="1" max="999" style="width:58px;" /></td>
                    <td>
                      <button class="btn btn-xs pm-up" ${i === 0 ? "disabled" : ""}>▲</button>
                      <button class="btn btn-xs pm-dn" ${i === prods.length - 1 ? "disabled" : ""}>▼</button>
                    </td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `,
      footerHtml: `
        <button class="btn" id="pmCancel">취소</button>
        <button class="btn btn-primary" id="pmSave">변경사항 저장</button>
      `,
    });

    const b = bodyEl();
    const f = footerEl();
    b.querySelector("#pmAdd").addEventListener("click", () => {
      const name = prompt("추가할 품목명을 입력하세요 (예: 신메뉴 소스)");
      if (!name || !name.trim()) return;
      const clean = name.trim();
      const packM = clean.match(/\*(\d+)\s*$/);
      const id = `p${Date.now().toString(36).slice(-5)}`;
      store.mutate(
        (s) => {
          s.products.push({
            id,
            name: clean,
            color: "#FFC000",
            category: "기타/신규",
            active: true,
            eposCode: "",
            eposName: "",
            eposMultiplier: 1,
            packUnit: packM ? Number(packM[1]) : 1,
            dangerDays: 3,
            warnDays: 7,
            targetDays: 14,
            addedMonth: store.activeMonth,
            note: "",
          });
          const cur = ensureMonth(s, store.activeMonth);
          if (cur.productIds && !cur.productIds.includes(id)) cur.productIds.push(id);
        },
        { dirtyMeta: true, dirtyMonths: [store.activeMonth], log: { source: "manual", summary: `품목 추가: ${clean}` } }
      );
      render();
    });

    b.querySelectorAll(".pm-up, .pm-dn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.closest("tr").dataset.pid;
        const idx = store.state.products.findIndex((p) => p.id === pid);
        const dir = btn.classList.contains("pm-up") ? -1 : 1;
        const ni = idx + dir;
        if (ni < 0 || ni >= store.state.products.length) return;
        const [item] = store.state.products.splice(idx, 1);
        store.state.products.splice(ni, 0, item);
        store.markMetaDirty();
        render();
      });
    });

    f.querySelector("#pmCancel").addEventListener("click", closeModal);
    f.querySelector("#pmSave").addEventListener("click", () => {
      store.mutate(
        (s) => {
          b.querySelectorAll("tbody tr[data-pid]").forEach((tr) => {
            const p = s.products.find((x) => x.id === tr.dataset.pid);
            if (!p) return;
            p.color = tr.querySelector(".pm-color").value;
            p.name = tr.querySelector(".pm-name").value.trim() || p.name;
            p.category = tr.querySelector(".pm-cat").value.trim() || "기타";
            p.active = tr.querySelector(".pm-act").checked;
            p.dangerDays = Number(tr.querySelector(".pm-danger").value) || 0;
            p.warnDays = Number(tr.querySelector(".pm-warn").value) || 0;
            p.targetDays = Math.max(1, Number(tr.querySelector(".pm-target").value) || 14);
            p.packUnit = Math.max(1, Number(tr.querySelector(".pm-pack").value) || 1);
          });
        },
        { dirtyMeta: true, reason: "replaceAll", log: { source: "manual", summary: "품목/안전재고 설정 저장" } }
      );
      ctx.toast("품목 설정을 저장했습니다.", "ok");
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
            ? `<button class="btn btn-sm" id="stLoadSeed">⚡ 로컬 2026 시드(seed_2026.json) 다시 불러오기</button>`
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
          <label>로컬 데이터 초기화 (위험)</label>
          <button class="btn btn-danger btn-sm" id="stReset" style="width:fit-content;">이 기기의 로컬 데이터 비우기</button>
          <span class="form-hint">구글 시트 데이터는 지워지지 않습니다. 이 기기 브라우저 캐시만 초기화합니다.</span>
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
