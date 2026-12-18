/** Google Apps Script 웹 앱 클라우드 양방향 동기화 클라이언트 */

import { getClientId, store } from "./store.js";

function getCreds(override) {
  const s = store.state.settings;
  const url = String(override?.gasUrl ?? s.gasUrl ?? "").trim();
  const secret = String(override?.gasSecret ?? s.gasSecret ?? "").trim();
  return { url, secret };
}

export function isSyncConfigured() {
  const { url, secret } = getCreds();
  return Boolean(url && secret);
}

async function gasGet(action, params = {}, credsOverride = null) {
  const { url, secret } = getCreds(credsOverride);
  if (!url || !secret) throw new Error("구글 시트 웹 앱 URL과 비밀번호가 설정되지 않았습니다.");
  const u = new URL(url);
  u.searchParams.set("action", action);
  u.searchParams.set("secret", secret);
  for (const [k, v] of Object.entries(params)) {
    u.searchParams.set(k, String(v));
  }
  const resp = await fetch(u.toString(), { method: "GET", redirect: "follow" });
  if (!resp.ok) throw new Error(`HTTP 오류 (${resp.status})`);
  const data = await resp.json();
  if (!data || !data.ok) {
    if (data?.error === "UNAUTHORIZED") throw new Error("비밀번호(SECRET_TOKEN)가 일치하지 않습니다.");
    throw new Error(data?.error || "구글 시트 응답 오류");
  }
  return data;
}

async function gasPost(action, payload = {}, credsOverride = null) {
  const { url, secret } = getCreds(credsOverride);
  if (!url || !secret) throw new Error("구글 시트 웹 앱 URL과 비밀번호가 설정되지 않았습니다.");
  const body = JSON.stringify({ action, secret, client: getClientId(), ...payload });
  // text/plain avoids CORS OPTIONS preflight (Google Apps Script limitation)
  const resp = await fetch(url, {
    method: "POST",
    redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body,
  });
  if (!resp.ok) throw new Error(`HTTP 오류 (${resp.status})`);
  const data = await resp.json();
  if (!data || !data.ok) {
    if (data?.error === "UNAUTHORIZED") throw new Error("비밀번호(SECRET_TOKEN)가 일치하지 않습니다.");
    const err = new Error(data?.error || "구글 시트 저장 오류");
    err.payload = data;
    throw err;
  }
  return data;
}

export async function pingCloud(credsOverride = null) {
  return gasGet("ping", {}, credsOverride);
}

function normalizeMonthMap(monthsObj) {
  const out = {};
  for (const [rawK, val] of Object.entries(monthsObj || {})) {
    const k = /^\d{4}\.\d$/.test(rawK) ? rawK + "0" : rawK;
    if (/^\d{4}\.\d{2}$/.test(k)) out[k] = val;
  }
  return out;
}

export async function pullAllFromCloud() {
  const data = await gasGet("pull_all");
  const normMonths = normalizeMonthMap(data.months);
  const hasRemoteData =
    (Array.isArray(data.products) && data.products.length > 0) ||
    Object.keys(normMonths).length > 0;
  if (!hasRemoteData) {
    return { empty: true, serverTime: data.serverTime };
  }
  store.replaceAllData(
    {
      products: data.products || store.getMainBook().products,
      settings: data.settings || {},
      months: normMonths,
      weather: data.weather || {},
      auditLog: data.auditLog || [],
    },
    { markAllDirty: false, logSummary: "", targetBookId: "main" }
  );
  const normHashes = {};
  for (const [rawK, h] of Object.entries(data.monthHashes || {})) {
    const k = /^\d{4}\.\d$/.test(rawK) ? rawK + "0" : rawK;
    normHashes[k] = h;
  }
  store.state.syncMeta.monthHashes = normHashes;
  store.state.syncMeta.lastSyncAt = data.serverTime || new Date().toISOString();
  await store.saveNow();
  return { empty: false, serverTime: data.serverTime, months: Object.keys(normMonths).length };
}

export async function pushAllToCloud(summary = "메인 전산재고 전체 클라우드 업로드") {
  const st = store.state;
  const main = store.getMainBook();
  const res = await gasPost("save_all", {
    products: main.products || [],
    settings: st.settings,
    months: main.months || {},
    weather: st.weather,
    source: "bulk",
    summary,
  });
  const hashes = {};
  if (res.manifest?.months) {
    for (const [mk, info] of Object.entries(res.manifest.months)) {
      hashes[mk] = info.hash || "";
    }
  }
  st.syncMeta.monthHashes = hashes;
  st.syncMeta.dirtyMonths = [];
  st.syncMeta.dirtyMeta = false;
  st.syncMeta.dirtyWeatherYears = [];
  st.syncMeta.lastSyncAt = res.serverTime || new Date().toISOString();
  await store.saveNow();
  return res;
}

let _pushing = false;
let _pushTimer = null;

export async function pushDirtyToCloud({ force = false, source = "manual", summary = "" } = {}) {
  if (!isSyncConfigured() || _pushing) return { skipped: true };
  const sm = store.state.syncMeta;
  if (!sm.dirtyMeta && !sm.dirtyMonths.length && !sm.dirtyWeatherYears.length) {
    return { skipped: true, clean: true };
  }
  _pushing = true;
  const conflicts = [];
  try {
    const main = store.getMainBook();
    if (sm.dirtyMeta) {
      await gasPost("save_meta", {
        products: main.products || [],
        settings: store.state.settings,
        source,
        summary: summary || "품목/설정 변경",
      });
      sm.dirtyMeta = false;
    }

    const monthsTodo = [...sm.dirtyMonths];
    for (const mk of monthsTodo) {
      const mdata = main.months?.[mk];
      if (!mdata) {
        sm.dirtyMonths = sm.dirtyMonths.filter((x) => x !== mk);
        continue;
      }
      try {
        const res = await gasPost("save_month", {
          month: mk,
          data: mdata,
          expectedHash: sm.monthHashes[mk] || "",
          force,
          source,
          summary: summary || `${mk} 데이터 저장`,
        });
        sm.monthHashes[mk] = res.hash || "";
        sm.dirtyMonths = sm.dirtyMonths.filter((x) => x !== mk);
        sm.lastSyncAt = res.updatedAt || new Date().toISOString();
      } catch (err) {
        if (err.payload?.error === "CONFLICT") {
          conflicts.push(mk);
        } else {
          throw err;
        }
      }
    }

    const yrsTodo = [...sm.dirtyWeatherYears];
    for (const yr of yrsTodo) {
      const yrData = {};
      for (const [dk, val] of Object.entries(store.state.weather)) {
        if (dk.startsWith(yr + "-")) yrData[dk] = val;
      }
      await gasPost("save_weather", { year: yr, data: yrData });
      sm.dirtyWeatherYears = sm.dirtyWeatherYears.filter((x) => x !== yr);
    }

    await store.saveNow();
    return { ok: true, conflicts };
  } finally {
    _pushing = false;
  }
}

export function scheduleAutoSync(onStatus) {
  if (!isSyncConfigured() || !store.state.settings.autoSync) return;
  if (_pushTimer) clearTimeout(_pushTimer);
  if (onStatus) onStatus("pending");
  _pushTimer = setTimeout(async () => {
    try {
      if (onStatus) onStatus("syncing");
      const res = await pushDirtyToCloud({ force: false });
      if (res.conflicts?.length) {
        if (onStatus) onStatus("conflict", res.conflicts);
      } else {
        if (onStatus) onStatus("synced");
      }
    } catch (e) {
      console.warn("Auto-sync failed:", e);
      if (onStatus) onStatus("error", e.message);
    }
  }, 1600);
}
