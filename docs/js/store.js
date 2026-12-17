/** IndexedDB 기반 영구 로컬 저장소 + 다중 전산재고(메인 + 서브) + Undo/Redo + 감사 로그 */

import { DEFAULT_SETTINGS, todayIso, monthKeyFromIso } from "./config.js";

const DB_NAME = "damso_inventory_db";
const DB_VERSION = 1;
const STORE_KV = "kv";
const STATE_KEY = "app_state_v1";
const BOOKS_KEY = "app_books_v2";
const CLIENT_ID_KEY = "damso_inv_client_id";

export const MAIN_BOOK_ID = "main";
export const DEFAULT_MAIN_NAME = "메인 전산재고";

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
    schemaVersion: 2,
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

function nowStamp() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

class Store {
  constructor() {
    this.state = createEmptyState();
    this.books = [
      {
        id: MAIN_BOOK_ID,
        name: DEFAULT_MAIN_NAME,
        isMain: true,
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
        products: [],
        months: {},
      },
    ];
    this.activeBookId = MAIN_BOOK_ID;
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
      const savedBooks = await idbGet(BOOKS_KEY);
      if (savedBooks && Array.isArray(savedBooks.books) && savedBooks.books.length) {
        this.books = savedBooks.books;
        this.activeBookId = savedBooks.activeBookId || MAIN_BOOK_ID;
        if (!this.books.some((b) => b.id === MAIN_BOOK_ID)) {
          this.books.unshift({
            id: MAIN_BOOK_ID,
            name: DEFAULT_MAIN_NAME,
            isMain: true,
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
            products: structuredClone(this.state.products),
            months: structuredClone(this.state.months),
          });
        }
        // Keep activeBook in sync with this.state
        const active = this.getActiveBook();
        this.state.products = active.products || [];
        this.state.months = active.months || {};
      } else {
        // Migrate v1 single-book state into books[0] (메인 전산재고)
        this.books = [
          {
            id: MAIN_BOOK_ID,
            name: DEFAULT_MAIN_NAME,
            isMain: true,
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
            products: this.state.products,
            months: this.state.months,
          },
        ];
        this.activeBookId = MAIN_BOOK_ID;
      }
    } catch (e) {
      console.warn("IndexedDB load failed, starting fresh:", e);
    }
    this._ensureValidActiveMonth();
    return this.state;
  }

  _ensureValidActiveMonth() {
    const keys = Object.keys(this.state.months).sort();
    if (keys.length && !this.state.months[this.activeMonth]) {
      this.activeMonth = keys[keys.length - 1];
    }
  }

  getActiveBook() {
    let b = this.books.find((x) => x.id === this.activeBookId);
    if (!b) {
      this.activeBookId = MAIN_BOOK_ID;
      b = this.books[0];
    }
    return b;
  }

  getBook(id) {
    this._syncActiveBookRef();
    return this.books.find((x) => x.id === id) || null;
  }

  getMainBook() {
    this._syncActiveBookRef();
    return this.books.find((x) => x.id === MAIN_BOOK_ID) || this.books[0];
  }

  isMainActive() {
    return this.activeBookId === MAIN_BOOK_ID;
  }

  _syncActiveBookRef() {
    const b = this.getActiveBook();
    if (b) {
      b.products = this.state.products;
      b.months = this.state.months;
    }
  }

  /** 다른 전산재고 장부로 전환 */
  switchBook(bookId) {
    const target = this.books.find((b) => b.id === bookId);
    if (!target) return false;
    if (bookId === this.activeBookId) return true;
    this._syncActiveBookRef();
    this.activeBookId = bookId;
    this.state.products = target.products || [];
    this.state.months = target.months || {};
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this._ensureValidActiveMonth();
    this.saveNow();
    this.emit("bookSwitch", { bookId });
    return true;
  }

  /** 새 서브 전산재고 생성 (빈 장부 / 복제 / 외부 파싱 데이터) */
  createSubBook(name, { products = [], months = {}, switchTo = true } = {}) {
    this._syncActiveBookRef();
    const clean = String(name || "").trim() || `서브 전산재고 ${this.books.length}`;
    const id = "sub_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 5);
    const book = {
      id,
      name: clean,
      isMain: false,
      createdAt: nowStamp(),
      updatedAt: nowStamp(),
      products: structuredClone(products),
      months: structuredClone(months),
    };
    this.books.push(book);
    this.addLog("book", `서브 전산재고 생성: ${clean}`);
    if (switchTo) {
      this.activeBookId = id;
      this.state.products = book.products;
      this.state.months = book.months;
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      this._ensureValidActiveMonth();
    }
    this.saveNow();
    this.emit("bookChange", { action: "create", bookId: id });
    return book;
  }

  renameBook(bookId, newName) {
    const b = this.books.find((x) => x.id === bookId);
    const clean = String(newName || "").trim();
    if (!b || !clean) return false;
    const old = b.name;
    b.name = clean;
    b.updatedAt = nowStamp();
    this.addLog("book", `장부 이름 변경: ${old} → ${clean}`);
    this.saveNow();
    this.emit("bookChange", { action: "rename", bookId });
    return true;
  }

  deleteSubBook(bookId) {
    if (bookId === MAIN_BOOK_ID) return false;
    const idx = this.books.findIndex((x) => x.id === bookId);
    if (idx < 0) return false;
    const [removed] = this.books.splice(idx, 1);
    if (this.activeBookId === bookId) {
      this.activeBookId = MAIN_BOOK_ID;
      const main = this.getMainBook();
      this.state.products = main.products || [];
      this.state.months = main.months || {};
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      this._ensureValidActiveMonth();
    }
    this.addLog("book", `서브 전산재고 삭제: ${removed.name}`);
    this.saveNow();
    this.emit("bookChange", { action: "delete", bookId });
    return true;
  }

  /** 특정 장부(메인 또는 서브)의 독립적인 state 객체 스냅샷 반환 (엑셀/JSON 내보내기, 대조용) */
  getBookStateSnapshot(bookId) {
    const b = this.getBook(bookId);
    if (!b) return null;
    return {
      schemaVersion: 2,
      bookId: b.id,
      bookName: b.name,
      isMain: !!b.isMain,
      exportedAt: new Date().toISOString(),
      settings: {
        ...this.state.settings,
        gasUrl: "",
        gasSecret: "",
      },
      products: structuredClone(b.products || []),
      months: structuredClone(b.months || {}),
      weather: structuredClone(this.state.weather || {}),
    };
  }

  /** 특정 장부에 직접 변이 적용 (대조 모달에서 A→B 또는 B→A 반영 시 사용) */
  mutateBook(bookId, mutator, { dirtyMonths = [], dirtyMeta = false, log = null } = {}) {
    this._syncActiveBookRef();
    const b = this.books.find((x) => x.id === bookId);
    if (!b) return;
    if (bookId === this.activeBookId) {
      this.mutate(mutator, {
        undoable: true,
        reason: "replaceAll",
        dirtyMonths: bookId === MAIN_BOOK_ID ? dirtyMonths : [],
        dirtyMeta: bookId === MAIN_BOOK_ID ? dirtyMeta : false,
        log,
      });
      b.updatedAt = nowStamp();
      return;
    }
    mutator(b);
    b.updatedAt = nowStamp();
    if (bookId === MAIN_BOOK_ID) {
      for (const mk of dirtyMonths) this.markMonthDirty(mk);
      if (dirtyMeta) this.markMetaDirty();
    }
    if (log) this.addLog(log.source || "compare", log.summary);
    this.saveNow();
    this.emit("bookChange", { action: "mutate", bookId });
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
    this._syncActiveBookRef();
    try {
      const main = this.getMainBook();
      // Keep v1 STATE_KEY updated with main book for backward compatibility
      await idbSet(STATE_KEY, {
        ...this.state,
        products: main.products || [],
        months: main.months || {},
      });
      await idbSet(BOOKS_KEY, {
        activeBookId: this.activeBookId,
        books: this.books,
      });
    } catch (e) {
      console.error("IndexedDB save error:", e);
    }
  }

  markMonthDirty(mk) {
    if (!this.isMainActive()) return;
    const arr = this.state.syncMeta.dirtyMonths;
    if (!arr.includes(mk)) arr.push(mk);
  }

  markMetaDirty() {
    if (!this.isMainActive()) return;
    this.state.syncMeta.dirtyMeta = true;
  }

  markWeatherYearDirty(yr) {
    const arr = this.state.syncMeta.dirtyWeatherYears;
    if (!arr.includes(yr)) arr.push(yr);
  }

  addLog(source, summary) {
    if (!summary) return;
    this.state.auditLog.unshift({
      ts: nowStamp(),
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
    const active = this.getActiveBook();
    if (active) {
      active.products = this.state.products;
      active.months = this.state.months;
      active.updatedAt = nowStamp();
    }
    if (this.isMainActive()) {
      for (const mk of dirtyMonths) this.markMonthDirty(mk);
      if (dirtyMeta) this.markMetaDirty();
    }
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
    this._syncActiveBookRef();
    if (this.isMainActive()) {
      Object.keys(this.state.months).forEach((mk) => this.markMonthDirty(mk));
      this.markMetaDirty();
    }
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
    this._syncActiveBookRef();
    if (this.isMainActive()) {
      Object.keys(this.state.months).forEach((mk) => this.markMonthDirty(mk));
      this.markMetaDirty();
    }
    this.scheduleSave();
    this.emit("redo");
    return true;
  }

  setCell(monthKey, rowType, pid, field, value, { source = "manual", recordUndo = true } = {}) {
    const m = ensureMonth(this.state, monthKey);
    const prod = this.state.products.find((p) => p.id === pid);
    const pname = prod ? prod.name : pid;
    const bookTag = this.isMainActive() ? "" : `[${this.getActiveBook().name}] `;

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
              summary: `${bookTag}${monthKey}${rowType === "prev" ? " 전월" : rowType === "settle" ? " 정산" : "." + rowType} ${pname} ${fieldLabel(field)} → ${value === null ? "빈칸" : value}`,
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
      if (remoteKeys.length) this.state.syncMeta.dirtyMeta = true;
    }
    this.scheduleSave();
    this.emit("settings", patch);
  }

  /** 클라우드 pull / 메인 시드 복원 시 항상 메인 전산재고(또는 targetBookId)에 반영 */
  replaceAllData(payload, { markAllDirty = true, logSummary = "전체 데이터 교체", targetBookId = null } = {}) {
    const keepGasUrl = this.state.settings.gasUrl;
    const keepGasSecret = this.state.settings.gasSecret;
    const keepBridge = this.state.settings.bridgeUrl;
    const keepWeather = { ...this.state.weather };
    const destId = targetBookId || this.activeBookId || MAIN_BOOK_ID;

    this._syncActiveBookRef();
    const dest = this.books.find((b) => b.id === destId) || this.getMainBook();
    dest.products = structuredClone(payload.products || []);
    dest.months = structuredClone(payload.months || {});
    dest.updatedAt = nowStamp();

    if (dest.id === this.activeBookId) {
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      this.state.products = dest.products;
      this.state.months = dest.months;
    }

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
    if (dest.id === MAIN_BOOK_ID) {
      if (markAllDirty) {
        this.state.syncMeta.dirtyMeta = true;
        this.state.syncMeta.dirtyMonths = Object.keys(dest.months).sort();
        const yrs = new Set(Object.keys(this.state.weather).map((d) => d.slice(0, 4)));
        this.state.syncMeta.dirtyWeatherYears = [...yrs];
      } else {
        this.state.syncMeta.dirtyMeta = false;
        this.state.syncMeta.dirtyMonths = [];
        this.state.syncMeta.dirtyWeatherYears = [];
      }
    }
    if (logSummary) this.addLog("import", logSummary);
    this._ensureValidActiveMonth();
    this.saveNow();
    this.emit("replaceAll");
  }
}

export function fieldLabel(f) {
  return f === "in" ? "입고" : f === "out" ? "출고" : f === "add" ? "추가" : "재고";
}

export const store = new Store();
