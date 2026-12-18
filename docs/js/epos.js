/** PC 전용 익스트림포스 로컬 브리지(127.0.0.1:8788) 클라이언트 & 품목 매핑 */

import { normName } from "./config.js";
import { store } from "./store.js";

function baseUrl() {
  return String(store.state.settings.bridgeUrl || "http://127.0.0.1:8788").replace(/\/+$/, "");
}

export async function checkBridgeHealth(timeoutMs = 2500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${baseUrl()}/api/health`, {
      signal: ctrl.signal,
      targetAddressSpace: "loopback",
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "연결 시간 초과" : e.message };
  } finally {
    clearTimeout(t);
  }
}

/** damso-inv:// 커스텀 프로토콜로 PC 로컬 브리지 실행 (현재 페이지 유지) */
export function launchBridgeProtocol() {
  const a = document.createElement("a");
  a.href = "damso-inv://start";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 500);
}

/** 실행 중인 PC 로컬 브리지 종료 요청 */
export async function shutdownBridge() {
  const resp = await fetch(`${baseUrl()}/api/shutdown`, {
    method: "POST",
    targetAddressSpace: "loopback",
  });
  return await resp.json().catch(() => ({ ok: true }));
}

export async function fetchLocalSeed() {
  const resp = await fetch(`${baseUrl()}/api/local-seed`);
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`로컬 시드 불러오기 실패 (${resp.status}): ${txt}`);
  }
  return await resp.json();
}

export async function queryEposDay(invDate, offsetDays = 1, force = false, includeOrderPrep = true) {
  const resp = await fetch(`${baseUrl()}/api/epos/query-day`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ invDate, offsetDays, force, includeOrderPrep }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) throw new Error(data.detail || `조회 실패 (${resp.status})`);
  return data;
}

export async function startEposRangeJob(
  startInvDate,
  endInvDate,
  { offsetDays = 1, skipSaturdays = false, force = false, includeOrderPrep = true } = {}
) {
  const resp = await fetch(`${baseUrl()}/api/epos/query-range`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ startInvDate, endInvDate, offsetDays, skipSaturdays, force, includeOrderPrep }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) throw new Error(data.detail || `구간 조회 시작 실패 (${resp.status})`);
  return data;
}

export async function getEposJob(jobId) {
  const resp = await fetch(`${baseUrl()}/api/epos/jobs/${encodeURIComponent(jobId)}`);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) throw new Error(data.detail || "작업 상태 조회 실패");
  return data;
}

export async function cancelEposJob(jobId) {
  const resp = await fetch(`${baseUrl()}/api/epos/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
  });
  return await resp.json().catch(() => ({ ok: false }));
}

export async function fetchEposCatalog(days = 30) {
  const resp = await fetch(`${baseUrl()}/api/epos/catalog`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ days }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) throw new Error(data.detail || "상품 목록 조회 실패");
  return data;
}

/**
 * 익스트림포스 단일 일자 rows(출고반품현황) + orderRows(출고준비-총상품) → 전산재고 품목별 수량 매핑
 */
export function mapEposDayRows(rows, products, existingDayMap = {}, qtyField = "SEND_QTY", orderRows = []) {
  const byCodeSend = new Map();
  for (const r of rows || []) {
    if (r.code) byCodeSend.set(String(r.code).trim(), r);
  }
  const byCodeOrd = new Map();
  for (const r of orderRows || []) {
    if (r.code) byCodeOrd.set(String(r.code).trim(), r);
  }

  const matched = [];
  const skippedInactive = [];
  const returns = [];
  const zeroActive = [];
  const usedSendCodes = new Set();

  for (const p of products) {
    const code = String(p.eposCode || "").trim();
    if (!code) continue;
    const isOrd = p.eposSource === "ord_prep";
    const row = isOrd ? byCodeOrd.get(code) : byCodeSend.get(code);
    if (!p.active) {
      if (row) {
        if (!isOrd) usedSendCodes.add(code);
        skippedInactive.push({ product: p, eposRow: row });
      }
      continue;
    }
    const existing = existingDayMap?.[p.id]?.[1] ?? null;
    if (!row) {
      zeroActive.push({ product: p, existing, sourceTag: isOrd ? "발주량" : "출고량" });
      continue;
    }
    if (!isOrd) usedSendCodes.add(code);
    const mult = Number(p.eposMultiplier) || 1;
    const rawQty = isOrd
      ? Number(row.orderQty || 0)
      : qtyField === "REAL_QTY"
        ? Number(row.realQty || 0)
        : Number(row.sendQty || 0);
    const qty =
      Math.abs(rawQty * mult - Math.round(rawQty * mult)) < 1e-9
        ? Math.round(rawQty * mult)
        : Math.round(rawQty * mult * 10000) / 10000;
    const retQty = isOrd ? 0 : Number(row.returnQty || 0);
    const item = {
      product: p,
      qty,
      sendQty: isOrd ? row.orderQty : row.sendQty,
      returnQty: retQty,
      realQty: isOrd ? row.orderQty : row.realQty,
      sourceTag: isOrd ? "발주량(총상품)" : "출고량",
      eposRow: row,
      existing,
      changed: existing !== qty,
    };
    matched.push(item);
    if (retQty > 0) returns.push(item);
  }

  const unmatchedEpos = (rows || []).filter((r) => !usedSendCodes.has(String(r.code).trim()));
  return { matched, skippedInactive, returns, zeroActive, unmatchedEpos };
}

/** 미매핑 품목 자동 추천 (카탈로그 상품명 정규화 비교) */
export function suggestEposMatches(products, catalogItems) {
  const suggestions = {};
  const clean = (s) =>
    normName(s)
      .replace(/\*[\d]+$/g, "")
      .replace(/\(시세변동\)|\(포장변경\)|\(숙성됨,자주발주\)|\(엑기스\)|기존|신규/g, "")
      .replace(/\/.*$/g, "");

  for (const p of products) {
    if (p.eposCode) continue;
    const target = clean(p.name);
    if (!target) continue;
    let best = null;
    let bestScore = 0;
    for (const it of catalogItems) {
      const cand = clean(it.name);
      if (!cand) continue;
      let score = 0;
      if (cand === target) score = 100;
      else if (cand.includes(target) || target.includes(cand)) {
        score = Math.round((Math.min(cand.length, target.length) / Math.max(cand.length, target.length)) * 85);
      }
      // Bonus for matching packaging numbers like 02, 03, 05, 314, B-1000
      const pNums = p.name.match(/\d{2,}/g) || [];
      if (pNums.length && pNums.every((n) => it.name.includes(n))) score += 10;
      if (score > bestScore && score >= 55) {
        bestScore = score;
        best = { ...it, score };
      }
    }
    if (best) suggestions[p.id] = best;
  }
  return suggestions;
}
