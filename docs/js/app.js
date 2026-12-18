/** 담소 전산재고 PWA 메인 진입점 */

import { DEFAULT_GAS_URL, weekdayKo } from "./config.js";
import { store } from "./store.js";
import { checkBridgeHealth, fetchLocalSeed } from "./epos.js";
import { isSyncConfigured, pingCloud, pullAllFromCloud, scheduleAutoSync } from "./sync.js";
import { renderDashboard } from "./ui_dashboard.js";
import { renderLedger } from "./ui_ledger.js";
import { renderAnalytics, setAnalyticsTarget } from "./ui_analytics.js";
import {
  closeModal,
  handleQuickSyncClick,
  openBooksModal,
  openCompareModal,
  openEposModal,
  openExcelModal,
  openInboundModal,
  openProductsModal,
  openSettingsModal,
} from "./ui_modals.js";

let currentView = "dashboard";
let deferredInstallPrompt = null;

function toast(msg, type = "info", ms = 3200) {
  const stack = document.getElementById("toastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${type === "ok" ? "ok" : type === "warn" ? "warn" : type === "err" ? "err" : ""}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.2s";
    setTimeout(() => el.remove(), 220);
  }, ms);
}

function updateBrandSub() {
  const ref = store.getReferenceDate();
  const isAuto = !store.state.settings.referenceDate || store.state.settings.referenceDate === "auto";
  const el = document.getElementById("brandSub");
  if (el) el.textContent = `기준일 ${ref} (${weekdayKo(ref)})${isAuto ? "" : " · 고정"}`;
  updateBookSelector();
}

function updateBookSelector() {
  const sel = document.getElementById("bookSelect");
  if (!sel) return;
  const active = store.getActiveBook();
  sel.innerHTML = store.books
    .map(
      (b) =>
        `<option value="${b.id}" ${b.id === store.activeBookId ? "selected" : ""}>${b.isMain ? "☁ " : "💾 "}${b.name.replace(/</g, "&lt;")}</option>`
    )
    .join("");
  sel.classList.toggle("is-sub", !active?.isMain);
}

function updateSyncIndicator(state, detail = "") {
  const dot = document.getElementById("syncDot");
  const lbl = document.getElementById("syncLabel");
  if (!dot || !lbl) return;
  if (!isSyncConfigured()) {
    dot.className = "dot dot-off";
    lbl.textContent = "미연동";
    return;
  }
  if (state === "syncing") {
    dot.className = "dot dot-warn";
    lbl.textContent = "동기화중";
  } else if (state === "pending") {
    dot.className = "dot dot-warn";
    lbl.textContent = "저장대기";
  } else if (state === "conflict") {
    dot.className = "dot dot-err";
    lbl.textContent = "충돌";
    toast(`동기화 충돌(${detail}): 상단 동기화 버튼을 눌러 해결하세요.`, "warn", 5000);
  } else if (state === "error") {
    dot.className = "dot dot-err";
    lbl.textContent = "오류";
  } else {
    dot.className = "dot dot-ok";
    lbl.textContent = "동기화됨";
  }
}

function updateBridgeIndicator(health) {
  const dot = document.getElementById("bridgeDot");
  const btn = document.getElementById("btnEpos");
  if (!dot) return;
  if (health?.ok && health?.epos?.connected) {
    dot.className = "dot dot-ok";
    if (btn) btn.title = health.epos.message || "익스트림포스 연결됨";
  } else if (health?.ok) {
    dot.className = "dot dot-warn";
    if (btn) btn.title = "브리지 실행 중 (Edge 익스트림포스 창 미감지)";
  } else {
    dot.className = "dot dot-off";
    if (btn) btn.title = "PC 로컬 브리지 미실행 — 클릭해서 [PC 브리지 켜기]";
  }
}

const ctx = {
  bridgeHealth: null,
  toast,
  updateSyncIndicator,
  updateBridgeIndicator,
  switchView(name) {
    currentView = name;
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    document.getElementById(`view-${name}`)?.classList.add("active");
    document.querySelectorAll("[data-view]").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === name);
    });
    renderCurrentView();
  },
  focusProductInAnalytics(pid) {
    setAnalyticsTarget(pid);
    ctx.switchView("analytics");
  },
  openExcelModal(tab) {
    openExcelModal(ctx, tab);
  },
  openEposModal(s, e) {
    openEposModal(ctx, s, e);
  },
  openProductsModal(subTab) {
    openProductsModal(ctx, subTab);
  },
  openSettingsModal(tab) {
    openSettingsModal(ctx, tab);
  },
  openBooksModal() {
    openBooksModal(ctx);
  },
  openCompareModal(a, b) {
    openCompareModal(ctx, a, b);
  },
  openInboundModal(defaultDate) {
    openInboundModal(ctx, defaultDate);
  },
  async onLoadLocalSeed() {
    try {
      toast("메인 전산재고 불러오는 중...", "info");
      const data = await fetchLocalSeed();
      store.replaceAllData(data, {
        markAllDirty: true,
        targetBookId: "main",
        logSummary: `메인 전산재고 불러오기 (${Object.keys(data.months || {}).length}개월, ${data.products?.length || 0}품목)`,
      });
      toast("메인 전산재고(2026년 1~12월)를 불러왔습니다!", "ok");
    } catch (err) {
      toast(err.message, "err");
    }
  },
};

function renderCurrentView() {
  updateBrandSub();
  if (currentView === "dashboard") {
    renderDashboard(document.getElementById("view-dashboard"), ctx);
  } else if (currentView === "ledger") {
    // Preserve scroll position when editing a cell
    const wrap = document.getElementById("ledgerGridWrap");
    const st = wrap ? wrap.scrollTop : 0;
    const sl = wrap ? wrap.scrollLeft : 0;
    renderLedger(document.getElementById("view-ledger"), ctx);
    const wrap2 = document.getElementById("ledgerGridWrap");
    if (wrap2 && (st || sl)) {
      wrap2.scrollTop = st;
      wrap2.scrollLeft = sl;
    }
  } else if (currentView === "analytics") {
    renderAnalytics(document.getElementById("view-analytics"), ctx);
  }
}

async function bootstrap() {
  // Register Service Worker for PWA install & offline
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("SW register failed:", e));
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    document.getElementById("btnInstall")?.classList.remove("hidden");
  });

  document.getElementById("btnInstall")?.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.getElementById("btnInstall")?.classList.add("hidden");
    if (outcome === "accepted") toast("앱이 설치되었습니다!", "ok");
  });

  // Navigation & header actions
  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => ctx.switchView(btn.dataset.view));
  });
  document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.action === "products") openProductsModal(ctx);
      if (btn.dataset.action === "compare") openCompareModal(ctx);
      if (btn.dataset.action === "settings") openSettingsModal(ctx, "cloud");
    });
  });

  document.getElementById("bookSelect")?.addEventListener("change", (e) => {
    store.switchBook(e.target.value);
    toast(`[${store.getActiveBook().name}]로 전환했습니다.`);
  });
  document.getElementById("btnBooks")?.addEventListener("click", () => openBooksModal(ctx));
  document.getElementById("btnInbound")?.addEventListener("click", () => openInboundModal(ctx));
  document.getElementById("btnCompare")?.addEventListener("click", () => openCompareModal(ctx));
  document.getElementById("btnEpos")?.addEventListener("click", () => openEposModal(ctx));
  document.getElementById("btnExcel")?.addEventListener("click", () => openExcelModal(ctx, "export"));
  document.getElementById("btnProducts")?.addEventListener("click", () => openProductsModal(ctx));
  document.getElementById("btnSync")?.addEventListener("click", () => handleQuickSyncClick(ctx));
  document.getElementById("btnSettings")?.addEventListener("click", () => openSettingsModal(ctx, "cloud"));

  // Modal close handlers
  document.getElementById("modalClose")?.addEventListener("click", closeModal);
  document.getElementById("modalBackdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modalBackdrop") closeModal();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.getElementById("modalBackdrop").classList.contains("hidden")) {
      closeModal();
    }
  });

  // Load state from IndexedDB
  await store.init();
  // Ensure default Apps Script URL is always set unless user explicitly changed it
  if (!store.state.settings.gasUrl && DEFAULT_GAS_URL) {
    store.state.settings.gasUrl = DEFAULT_GAS_URL;
  }

  // Check local bridge (non-blocking)
  const health = await checkBridgeHealth(1500);
  ctx.bridgeHealth = health;
  updateBridgeIndicator(health);
  updateSyncIndicator(isSyncConfigured() ? "synced" : "off");

  // Subscribe to state changes
  store.subscribe((_state, reason) => {
    renderCurrentView();
    if (["cell", "note", "data", "undo", "redo", "replaceAll", "weather", "settings"].includes(reason)) {
      const sm = store.state.syncMeta;
      if (sm.dirtyMeta || sm.dirtyMonths.length || sm.dirtyWeatherYears.length) {
        scheduleAutoSync(updateSyncIndicator);
      }
    }
  });

  // Setup password-only login gate when not yet authenticated on this device
  setupLoginGate();

  if (!isSyncConfigured()) {
    showLoginGate();
  } else {
    renderCurrentView();
    const sm = store.state.syncMeta;
    const hasDirty = sm.dirtyMeta || sm.dirtyMonths.length || sm.dirtyWeatherYears.length;
    if (!hasDirty) {
      updateSyncIndicator("syncing");
      pullAllFromCloud()
        .then(() => updateSyncIndicator("synced"))
        .catch((err) => {
          updateSyncIndicator("error");
          if (String(err?.message || "").includes("비밀번호")) {
            store.updateSettings({ gasSecret: "" }, { markDirty: false });
            showLoginGate("비밀번호가 변경되었습니다. 새 비밀번호를 입력해 주세요.");
          }
        });
    } else {
      scheduleAutoSync(updateSyncIndicator);
    }
  }

  // Re-render ledger when switching between mobile/desktop widths
  let lastMobile = window.innerWidth <= 820;
  window.addEventListener("resize", () => {
    const m = window.innerWidth <= 820;
    if (m !== lastMobile) {
      lastMobile = m;
      if (currentView === "ledger") renderCurrentView();
    }
  });
}

function showLoginGate(message = "") {
  const gate = document.getElementById("loginGate");
  const inp = document.getElementById("loginPassword");
  const errEl = document.getElementById("loginError");
  if (!gate) return;
  if (message && errEl) {
    errEl.textContent = message;
    errEl.classList.remove("hidden");
  } else if (errEl) {
    errEl.classList.add("hidden");
  }
  gate.classList.remove("hidden");
  setTimeout(() => inp?.focus(), 60);
}

function setupLoginGate() {
  const form = document.getElementById("loginForm");
  const inp = document.getElementById("loginPassword");
  const btn = document.getElementById("loginSubmit");
  const errEl = document.getElementById("loginError");
  const toggleBtn = document.getElementById("loginTogglePw");
  const gate = document.getElementById("loginGate");
  if (!form || !inp || !btn) return;

  toggleBtn?.addEventListener("click", () => {
    inp.type = inp.type === "password" ? "text" : "password";
    inp.focus();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = inp.value.trim();
    if (!pw) return;
    errEl?.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "비밀번호 확인 · 데이터 불러오는 중...";
    const gasUrl = store.state.settings.gasUrl || DEFAULT_GAS_URL;
    try {
      await pingCloud({ gasUrl, gasSecret: pw });
      store.updateSettings({ gasUrl, gasSecret: pw }, { markDirty: false });
      updateSyncIndicator("syncing");
      const res = await pullAllFromCloud();
      updateSyncIndicator("synced");
      gate.classList.add("hidden");
      inp.value = "";
      renderCurrentView();
      toast(
        res.empty ? "로그인 완료!" : `로그인 완료! (${res.months}개월 전산재고 불러옴)`,
        "ok"
      );
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || "로그인에 실패했습니다.";
        errEl.classList.remove("hidden");
      }
      inp.select();
    } finally {
      btn.disabled = false;
      btn.textContent = "로그인 · 데이터 불러오기";
    }
  });
}

ctx.logoutAndLock = async () => {
  store.updateSettings({ gasSecret: "" }, { markDirty: false });
  store.replaceAllData({ products: [], months: {}, weather: {} }, { markAllDirty: false, logSummary: "", targetBookId: "main" });
  updateSyncIndicator("off");
  showLoginGate();
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
