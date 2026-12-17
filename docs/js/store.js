/** IndexedDB 기반 영구 로컬 저장소 + 전역 상태 + Undo/Redo + 감사 로그 */

import { DEFAULT_SETTINGS, todayIso, monthKeyFromIso } from "./config.js";

const DB_NAME = "damso_inventory_db";
const DB_VERSION = 1;
const STORE_KV = "kv";
const STATE_KEY = "app_state_v1";
const CLIENT_ID_KEY = "damso_inv_client_id";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, "readonly");
    const req = tx.objectStore(STORE_KV).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, val) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, "readwrite");
    tx.objectStore(STORE_KV).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function getClientId() {
  try {
    let id = localStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      const isMobile = /Mobi|Android|iPhone/i.test(navigator.userAgent);
      id = (isMobile ? "mobile-" : "pc-") + Math.random().toString(36).slice(2, 8);
      localStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return "web";
  }
}

export function createEmptyState() {
  return {
    schemaVersion: 1,
    settings: { ...DEFAULT_SETTINGS },
    products: [],
    months: {},
    weather: {},
    auditLog: [],
    syncMeta: {
      monthHashes: {},
      dirtyMonths: [],
      dirtyMeta: false,
      dirtyWeatherYears: [],
      lastSyncAt: "",
    },
  };
}

export function ensureMonth(state, monthKey) {
  if (!state.months[monthKey]) {
    state.months[monthKey] = {
      productIds: state.products.map((p) => p.id),
      prevOverride: {},
      days: {},
      settlement: {},
      notes: {},
    };
  }
  const m = state.months[monthKey];
  if (!m.prevOverride) m.prevOverride = {};
  if (!m.days) m.days = {};
  if (!m.settlement) m.settlement = {};
  if (!m.notes) m.notes = {};
  return m;
}

class Store {
  constructor() {
    this.state = createEmptyState();
    this.listeners = new Set();
    this.undoStack = [];
    this.redoStack = [];
    this.maxUndo = 60;
    this._saveTimer = null;
    this.activeMonth = monthKeyFromIso(todayIso());
  }

  async init() {
    try {
      const saved = await idbGet(STATE_KEY);
      if (saved && typeof saved === "object") {
        this.state = {
          ...createEmptyState(),
          ...saved,
          settings: { ...DEFAULT_SETTINGS, ...(saved.settings || {}) },
          syncMeta: {
            ...createEmptyState().syncMeta,
            ...(saved.syncMeta || {}),
          },
        };
      }
    } catch (e) {
      console.warn("IndexedDB load failed, starting fresh:", e);
    }
    const keys = Object.keys(this.state.months).sort();
    if (keys.length && !this.state.months[this.activeMonth]) {
      this.activeMonth = keys[keys.length - 1];
    }
    return this.state;
  }

  getReferenceDate() {
    const ref = this.state.settings.referenceDate;
    if (ref && ref !== "auto" && /^\d{4}-\d{2}-\d{2}$/.test(ref)) return ref;
    return todayIso();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = "change", detail = null) {
    for (const fn of this.listeners) {
      try {
        fn(this.state, reason, detail);
      } catch (e) {
        console.error("Store listener error:", e);
      }
    }
  }

  scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 180);
  }

  async saveNow() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    try {
      await idbSet(STATE_KEY, this.state);
    } catch (e) {
      console.error("IndexedDB save error:", e);
    }
  }

  markMonthDirty(mk) {
    const arr = this.state.syncMeta.dirtyMonths;
    if (!arr.includes(mk)) arr.push(mk);
  }

  markMetaDirty() {
    this.state.syncMeta.dirtyMeta = true;
  }

  markWeatherYearDirty(yr) {
    const arr = this.state.syncMeta.dirtyWeatherYears;
    if (!arr.includes(yr)) arr.push(yr);
  }

  addLog(source, summary) {
    if (!summary) return;
    this.state.auditLog.unshift({
      ts: new Date().toISOString().replace("T", " ").slice(0, 19),
      client: getClientId(),
      source,
      summary,
    });
    if (this.state.auditLog.length > 300) {
      this.state.auditLog.length = 300;
    }
  }

  /** 스냅샷 기반 변이 (Undo 지원) */
  mutate(mutator, { undoable = true, reason = "data", detail = null, dirtyMonths = [], dirtyMeta = false, log = null } = {}) {
    if (undoable) {
      const snap = structuredClone({
        products: this.state.products,
        months: this.state.months,
      });
      this.undoStack.push(snap);
      if (this.undoStack.length > this.maxUndo) this.undoStack.shift();
      this.redoStack.length = 0;
    }
    mutator(this.state);
    for (const mk of dirtyMonths) this.markMonthDirty(mk);
    if (dirtyMeta) this.markMetaDirty();
    if (log) this.addLog(log.source || "manual", log.summary);
    this.scheduleSave();
    this.emit(reason, detail);
  }

  undo() {
    if (!this.undoStack.length) return false;
    const cur = structuredClone({ products: this.state.products, months: this.state.months });
    const prev = this.undoStack.pop();
    this.redoStack.push(cur);
    this.state.products = prev.products;
    this.state.months = prev.months;
    // Mark all months dirty to keep cloud sync consistent after undo
    Object.keys(this.state.months).forEach((mk) => this.markMonthDirty(mk));
    this.markMetaDirty();
    this.scheduleSave();
    this.emit("undo");
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    const cur = structuredClone({ products: this.state.products, months: this.state.months });
    const next = this.redoStack.pop();
    this.undoStack.push(cur);
    this.state.products = next.products;
    this.state.months = next.months;
    Object.keys(this.state.months).forEach((mk) => this.markMonthDirty(mk));
    this.markMetaDirty();
    this.scheduleSave();
    this.emit("redo");
    return true;
  }

  setCell(monthKey, rowType, pid, field, value, { source = "manual", recordUndo = true } = {}) {
    // rowType: "DD" (01..31), "prev", "settle"
    // field: "in" | "out" | "add" | "stk"
    const m = ensureMonth(this.state, monthKey);
    const prod = this.state.products.find((p) => p.id === pid);
    const pname = prod ? prod.name : pid;

    let changed = false;
    this.mutate(
      () => {
        if (rowType === "prev") {
          const old = m.prevOverride[pid] ?? null;
          if (old === value) return;
          if (value === null) delete m.prevOverride[pid];
          else m.prevOverride[pid] = value;
          changed = true;
        } else if (rowType === "settle") {
          const idx = field === "in" ? 0 : field === "add" ? 1 : -1;
          if (idx < 0) return;
          const cur = m.settlement[pid] ? [...m.settlement[pid]] : [null, null];
          if (cur[idx] === value) return;
          cur[idx] = value;
          if (cur[0] === null && cur[1] === null) delete m.settlement[pid];
          else m.settlement[pid] = cur;
          changed = true;
        } else {
          const idx = field === "in" ? 0 : field === "out" ? 1 : field === "add" ? 2 : -1;
          if (idx < 0) return;
          if (!m.days[rowType]) m.days[rowType] = {};
          const cur = m.days[rowType][pid] ? [...m.days[rowType][pid]] : [null, null, null];
          if (cur[idx] === value) return;
          cur[idx] = value;
          if (cur[0] === null && cur[1] === null && cur[2] === null) {
            delete m.days[rowType][pid];
            if (!Object.keys(m.days[rowType]).length) delete m.days[rowType];
          } else {
            m.days[rowType][pid] = cur;
          }
          changed = true;
        }
        // Ensure product is listed in month's productIds if active edit occurs
        if (changed && m.productIds && !m.productIds.includes(pid)) {
          m.productIds.push(pid);
        }
      },
      {
        undoable: recordUndo,
        reason: "cell",
        detail: { monthKey, rowType, pid, field, value, changed },
        dirtyMonths: changed ? [monthKey] : [],
        log: changed
          ? {
              source,
              summary: `${monthKey}${rowType === "prev" ? " 전월" : rowType === "settle" ? " 정산" : "." + rowType} ${pname} ${fieldLabel(field)} → ${value === null ? "빈칸" : value}`,
            }
          : null,
      }
    );
    if (!changed && recordUndo && this.undoStack.length) {
      this.undoStack.pop();
    }
    return changed;
  }

  setNote(monthKey, rowType, pid, field, text) {
    const m = ensureMonth(this.state, monthKey);
    const key = `${rowType}:${pid}:${field}`;
    const clean = String(text || "").trim();
    const old = m.notes[key] || "";
    if (old === clean) return false;
    this.mutate(
      () => {
        if (!clean) delete m.notes[key];
        else m.notes[key] = clean;
      },
      {
        dirtyMonths: [monthKey],
        reason: "note",
        log: { source: "manual", summary: `${monthKey}.${rowType} 메모 ${clean ? "저장" : "삭제"}` },
      }
    );
    return true;
  }

  updateSettings(patch, { markDirty = true } = {}) {
    this.state.settings = { ...this.state.settings, ...patch };
    if (markDirty) {
      const remoteKeys = Object.keys(patch).filter(
        (k) => k !== "gasUrl" && k !== "gasSecret" && k !== "bridgeUrl"
      );
      if (remoteKeys.length) this.markMetaDirty();
    }
    this.scheduleSave();
    this.emit("settings", patch);
  }

  replaceAllData(payload, { markAllDirty = true, logSummary = "전체 데이터 교체" } = {}) {
    const keepGasUrl = this.state.settings.gasUrl;
    const keepGasSecret = this.state.settings.gasSecret;
    const keepBridge = this.state.settings.bridgeUrl;
    const keepWeather = { ...this.state.weather };
    this.undoStack.length = 0;
    this.redoStack.length = 0;

    this.state.products = structuredClone(payload.products || []);
    this.state.months = structuredClone(payload.months || {});
    this.state.settings = {
      ...DEFAULT_SETTINGS,
      ...(payload.settings || {}),
      gasUrl: keepGasUrl || payload.settings?.gasUrl || "",
      gasSecret: keepGasSecret || payload.settings?.gasSecret || "",
      bridgeUrl: keepBridge || payload.settings?.bridgeUrl || DEFAULT_SETTINGS.bridgeUrl,
    };
    if (payload.weather && Object.keys(payload.weather).length) {
      this.state.weather = { ...keepWeather, ...payload.weather };
    }
    if (Array.isArray(payload.auditLog) && payload.auditLog.length) {
      this.state.auditLog = payload.auditLog.slice(0, 300);
    }
    if (markAllDirty) {
      this.state.syncMeta.dirtyMeta = true;
      this.state.syncMeta.dirtyMonths = Object.keys(this.state.months).sort();
      const yrs = new Set(Object.keys(this.state.weather).map((d) => d.slice(0, 4)));
      this.state.syncMeta.dirtyWeatherYears = [...yrs];
    } else {
      this.state.syncMeta.dirtyMeta = false;
      this.state.syncMeta.dirtyMonths = [];
      this.state.syncMeta.dirtyWeatherYears = [];
    }
    if (logSummary) this.addLog("import", logSummary);
    const keys = Object.keys(this.state.months).sort();
    if (keys.length && !this.state.months[this.activeMonth]) {
      this.activeMonth = keys[keys.length - 1];
    }
    this.saveNow();
    this.emit("replaceAll");
  }
}

export function fieldLabel(f) {
  return f === "in" ? "입고" : f === "out" ? "출고" : f === "add" ? "추가" : "재고";
}

export const store = new Store();
