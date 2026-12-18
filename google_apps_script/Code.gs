/**
 * 담소 전산재고 PWA - 구글 시트 클라우드 동기화 서버 (Google Apps Script 웹 앱)
 *
 * [설치 방법]
 * 1. 새 Google 스프레드시트를 만듭니다. (예: "담소 전산재고 DB")
 * 2. 상단 메뉴 [확장 프로그램 > Apps Script] 클릭
 * 3. 기존 코드를 모두 지우고 이 파일 내용을 그대로 붙여넣은 뒤 저장(Ctrl+S)
 * 4. 아래 SECRET_TOKEN 값을 본인이 사용할 비밀번호로 변경하세요.
 * 5. 우측 상단 [배포 > 새 배포] > 유형: [웹 앱]
 *    - 다음 사용자 권한으로 실행: 나
 *    - 액세스 권한이 있는 사용자: 모든 사용자
 *    (비밀번호 SECRET_TOKEN 없이는 어떤 데이터도 조회/수정할 수 없습니다.)
 * 6. 생성된 웹 앱 URL(.../exec)을 전산재고 웹사이트 [설정 > 구글 시트 연동]에 입력!
 *
 * [CORS 안내]
 * 브라우저는 Content-Type: text/plain;charset=utf-8 로 JSON 문자열을 POST합니다.
 * (Apps Script가 OPTIONS preflight를 지원하지 않기 위한 표준 우회 방식)
 */

const SECRET_TOKEN = "CHANGE_ME_SECRET_TOKEN"; // 배포 시 반드시 본인만의 비밀번호로 변경하세요!

const SHEET_META = "META";
const SHEET_MONTHS = "MONTHS";
const SHEET_WEATHER = "WEATHER";
const SHEET_LOG = "AUDIT_LOG";
const SHEET_SUMMARY = "재고요약(읽기전용)";

const CHUNK_SIZE = 44000; // 구글 시트 단일 셀 한도(50,000자) 여유 확보
const MAX_CHUNKS = 8;
const MAX_LOGS = 500;

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu("담소 전산재고")
      .addItem("시트 초기화", "initAllSheets")
      .addItem("재고요약 시트 새로고침", "rebuildSummarySheet")
      .addToUi();
  } catch (e) {}
}

function initAllSheets() {
  _getSheet(SHEET_META, ["key", "updated_at", "revision", "hash", ..._chunkHeaders()]);
  _getSheet(SHEET_MONTHS, ["month_key", "updated_at", "revision", "hash", ..._chunkHeaders()]);
  _getSheet(SHEET_WEATHER, ["year", "updated_at", "revision", "hash", ..._chunkHeaders()]);
  _getSheet(SHEET_LOG, ["ts", "client", "source", "summary"]);
}

function _chunkHeaders() {
  const arr = [];
  for (let i = 0; i < MAX_CHUNKS; i++) arr.push("chunk_" + i);
  return arr;
}

function _nowKst() {
  return Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm:ss");
}

function _jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function _sha256(str) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    str || "",
    Utilities.Charset.UTF_8
  );
  return bytes
    .map(function (b) {
      const v = b < 0 ? b + 256 : b;
      return ("0" + v.toString(16)).slice(-2);
    })
    .join("")
    .slice(0, 16);
}

function _checkSecret(secret) {
  return String(secret || "").trim() === String(SECRET_TOKEN).trim();
}

function _getSheet(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
  }
  if (sh.getLastRow() === 0 && headers && headers.length) {
    sh.appendRow(headers);
    sh.getRange(1, 1, 1, headers.length)
      .setFontWeight("bold")
      .setBackground("#162B4D")
      .setFontColor("#FFFFFF");
    sh.setFrozenRows(1);
  }
  return sh;
}

function _splitChunks(str) {
  const s = String(str || "");
  const out = [];
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const start = i * CHUNK_SIZE;
    out.push(start < s.length ? s.slice(start, start + CHUNK_SIZE) : "");
  }
  if (s.length > MAX_CHUNKS * CHUNK_SIZE) {
    throw new Error("데이터 크기가 최대 허용치(" + MAX_CHUNKS * CHUNK_SIZE + "자)를 초과했습니다.");
  }
  return out;
}

function _joinChunks(row, startIdx) {
  let s = "";
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const v = row[startIdx + i];
    if (v) s += String(v);
  }
  return s;
}

function _normalizeMonthKey(sheetName, raw) {
  let s = String(raw || "").trim();
  // 구글 시트가 일반 서식 셀에 "2026.10"을 숫자 2026.1로 자동 변환하는 문제 방어
  if (sheetName === SHEET_MONTHS && /^\d{4}\.\d$/.test(s)) {
    s = s + "0";
  }
  return s;
}

function _readKeyedTable(sheetName, headers) {
  const sh = _getSheet(sheetName, headers);
  const lastRow = sh.getLastRow();
  const result = {};
  if (lastRow < 2) return result;
  const values = sh.getRange(2, 1, lastRow - 1, 4 + MAX_CHUNKS).getValues();
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const key = _normalizeMonthKey(sheetName, row[0]);
    if (!key) continue;
    const raw = _joinChunks(row, 4);
    let parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch (e) {
      parsed = null;
    }
    result[key] = {
      rowIdx: i + 2,
      updatedAt: String(row[1] || ""),
      revision: Number(row[2] || 0),
      hash: String(row[3] || ""),
      data: parsed,
    };
  }
  return result;
}

function _upsertKeyedRow(sheetName, headers, key, dataObj, expectedHash) {
  const sh = _getSheet(sheetName, headers);
  const normKey = _normalizeMonthKey(sheetName, key);
  const jsonStr = JSON.stringify(dataObj);
  const hash = _sha256(jsonStr);
  const now = _nowKst();
  const chunks = _splitChunks(jsonStr);

  // 컬럼 A를 항상 일반 텍스트로 유지 ("2026.10" -> 2026.1 숫자 변환 방지)
  sh.getRange("A:A").setNumberFormat("@");

  const lastRow = sh.getLastRow();
  const matchingRows = [];
  let prevRev = 0;
  let prevHash = "";
  if (lastRow >= 2) {
    const keys = sh.getRange(2, 1, lastRow - 1, 4).getValues();
    for (let i = 0; i < keys.length; i++) {
      if (_normalizeMonthKey(sheetName, keys[i][0]) === normKey) {
        matchingRows.push(i + 2);
        prevRev = Math.max(prevRev, Number(keys[i][2] || 0));
        prevHash = String(keys[i][3] || "");
      }
    }
  }

  if (expectedHash && prevHash && expectedHash !== prevHash && expectedHash !== hash) {
    return { conflict: true, serverHash: prevHash, serverRevision: prevRev };
  }

  const nextRev = prevRev + 1;
  const rowValues = [normKey, now, nextRev, hash].concat(chunks);
  if (matchingRows.length === 0) {
    const newRow = sh.getLastRow() + 1;
    sh.getRange(newRow, 1).setNumberFormat("@");
    sh.getRange(newRow, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    const targetRow = matchingRows[0];
    sh.getRange(targetRow, 1).setNumberFormat("@");
    sh.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
    // 과거 2026.1 중복 행이 남아 있으면 아래부터 정리
    for (let j = matchingRows.length - 1; j >= 1; j--) {
      sh.deleteRow(matchingRows[j]);
    }
  }
  return { conflict: false, revision: nextRev, hash: hash, updatedAt: now };
}

function _appendLog(client, source, summary) {
  if (!summary) return;
  const sh = _getSheet(SHEET_LOG, ["ts", "client", "source", "summary"]);
  sh.appendRow([_nowKst(), String(client || "web"), String(source || "manual"), String(summary)]);
  const lastRow = sh.getLastRow();
  if (lastRow > MAX_LOGS + 50) {
    sh.deleteRows(2, lastRow - MAX_LOGS - 1);
  }
}

function _readLogs(limit) {
  const sh = _getSheet(SHEET_LOG, ["ts", "client", "source", "summary"]);
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const take = Math.min(limit || 100, lastRow - 1);
  const start = lastRow - take + 1;
  const vals = sh.getRange(start, 1, take, 4).getValues();
  const out = [];
  for (let i = vals.length - 1; i >= 0; i--) {
    out.push({
      ts: String(vals[i][0] || ""),
      client: String(vals[i][1] || ""),
      source: String(vals[i][2] || ""),
      summary: String(vals[i][3] || ""),
    });
  }
  return out;
}

function _sanitizeSettings(settings) {
  if (!settings || typeof settings !== "object") return {};
  const copy = Object.assign({}, settings);
  delete copy.gasUrl;
  delete copy.gasSecret;
  return copy;
}

function _buildManifest() {
  const metaHdr = ["key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
  const monthHdr = ["month_key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
  const wxHdr = ["year", "updated_at", "revision", "hash"].concat(_chunkHeaders());

  function scanMeta(name, hdr) {
    const sh = _getSheet(name, hdr);
    const lastRow = sh.getLastRow();
    const out = {};
    if (lastRow < 2) return out;
    const vals = sh.getRange(2, 1, lastRow - 1, 4).getValues();
    for (let i = 0; i < vals.length; i++) {
      const k = _normalizeMonthKey(name, vals[i][0]);
      if (!k) continue;
      out[k] = { updatedAt: String(vals[i][1] || ""), revision: Number(vals[i][2] || 0), hash: String(vals[i][3] || "") };
    }
    return out;
  }

  return {
    meta: scanMeta(SHEET_META, metaHdr),
    months: scanMeta(SHEET_MONTHS, monthHdr),
    weather: scanMeta(SHEET_WEATHER, wxHdr),
  };
}

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const action = String(p.action || "ping").trim();
    if (!_checkSecret(p.secret)) {
      return _jsonOut({ ok: false, error: "UNAUTHORIZED" });
    }

    if (action === "ping" || action === "status") {
      return _jsonOut({
        ok: true,
        serverTime: _nowKst(),
        manifest: _buildManifest(),
        sheetUrl: SpreadsheetApp.getActiveSpreadsheet().getUrl(),
      });
    }

    const metaHdr = ["key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
    const monthHdr = ["month_key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
    const wxHdr = ["year", "updated_at", "revision", "hash"].concat(_chunkHeaders());

    if (action === "pull_month") {
      const mk = String(p.month || "").trim();
      const tbl = _readKeyedTable(SHEET_MONTHS, monthHdr);
      const entry = tbl[mk];
      return _jsonOut({
        ok: true,
        month: mk,
        data: entry ? entry.data : null,
        hash: entry ? entry.hash : "",
        revision: entry ? entry.revision : 0,
        updatedAt: entry ? entry.updatedAt : "",
      });
    }

    if (action === "pull_all") {
      const meta = _readKeyedTable(SHEET_META, metaHdr);
      const monthsTbl = _readKeyedTable(SHEET_MONTHS, monthHdr);
      const wxTbl = _readKeyedTable(SHEET_WEATHER, wxHdr);

      const months = {};
      const monthHashes = {};
      Object.keys(monthsTbl).forEach(function (k) {
        if (monthsTbl[k].data) {
          months[k] = monthsTbl[k].data;
          monthHashes[k] = monthsTbl[k].hash;
        }
      });

      const weather = {};
      Object.keys(wxTbl).forEach(function (yr) {
        const d = wxTbl[yr].data;
        if (d && typeof d === "object") {
          Object.keys(d).forEach(function (dk) {
            weather[dk] = d[dk];
          });
        }
      });

      return _jsonOut({
        ok: true,
        serverTime: _nowKst(),
        products: meta.products ? meta.products.data : null,
        settings: meta.settings ? meta.settings.data : null,
        months: months,
        weather: weather,
        auditLog: _readLogs(150),
        manifest: _buildManifest(),
        monthHashes: monthHashes,
      });
    }

    return _jsonOut({ ok: false, error: "UNKNOWN_ACTION", action: action });
  } catch (err) {
    return _jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const raw = (e && e.postData && e.postData.contents) || "{}";
    const body = JSON.parse(raw);
    if (!_checkSecret(body.secret)) {
      return _jsonOut({ ok: false, error: "UNAUTHORIZED" });
    }

    const action = String(body.action || "").trim();
    const client = String(body.client || "web");
    const source = String(body.source || "manual");
    const metaHdr = ["key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
    const monthHdr = ["month_key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
    const wxHdr = ["year", "updated_at", "revision", "hash"].concat(_chunkHeaders());

    if (action === "save_month") {
      const mk = String(body.month || "").trim();
      if (!/^\d{4}\.\d{2}$/.test(mk)) {
        return _jsonOut({ ok: false, error: "INVALID_MONTH_KEY" });
      }
      const res = _upsertKeyedRow(
        SHEET_MONTHS,
        monthHdr,
        mk,
        body.data || {},
        body.force ? "" : body.expectedHash
      );
      if (res.conflict) {
        return _jsonOut({ ok: false, error: "CONFLICT", month: mk, serverHash: res.serverHash, serverRevision: res.serverRevision });
      }
      if (body.summary) _appendLog(client, source, body.summary);
      return _jsonOut({ ok: true, month: mk, revision: res.revision, hash: res.hash, updatedAt: res.updatedAt });
    }

    if (action === "save_meta") {
      const out = {};
      if (Array.isArray(body.products)) {
        out.products = _upsertKeyedRow(SHEET_META, metaHdr, "products", body.products, "");
      }
      if (body.settings && typeof body.settings === "object") {
        out.settings = _upsertKeyedRow(SHEET_META, metaHdr, "settings", _sanitizeSettings(body.settings), "");
      }
      if (body.summary) _appendLog(client, source, body.summary);
      return _jsonOut({ ok: true, result: out, serverTime: _nowKst() });
    }

    if (action === "save_weather") {
      const yr = String(body.year || "").trim();
      if (!/^\d{4}$/.test(yr)) {
        return _jsonOut({ ok: false, error: "INVALID_YEAR" });
      }
      const res = _upsertKeyedRow(SHEET_WEATHER, wxHdr, yr, body.data || {}, "");
      return _jsonOut({ ok: true, year: yr, hash: res.hash, updatedAt: res.updatedAt });
    }

    if (action === "save_all") {
      if (Array.isArray(body.products)) {
        _upsertKeyedRow(SHEET_META, metaHdr, "products", body.products, "");
      }
      if (body.settings && typeof body.settings === "object") {
        _upsertKeyedRow(SHEET_META, metaHdr, "settings", _sanitizeSettings(body.settings), "");
      }
      const savedMonths = [];
      if (body.months && typeof body.months === "object") {
        Object.keys(body.months)
          .sort()
          .forEach(function (mk) {
            if (/^\d{4}\.\d{2}$/.test(mk)) {
              _upsertKeyedRow(SHEET_MONTHS, monthHdr, mk, body.months[mk], "");
              savedMonths.push(mk);
            }
          });
      }
      if (body.weather && typeof body.weather === "object") {
        const byYear = {};
        Object.keys(body.weather).forEach(function (dk) {
          const yr = dk.slice(0, 4);
          if (/^\d{4}$/.test(yr)) {
            if (!byYear[yr]) byYear[yr] = {};
            byYear[yr][dk] = body.weather[dk];
          }
        });
        Object.keys(byYear).forEach(function (yr) {
          _upsertKeyedRow(SHEET_WEATHER, wxHdr, yr, byYear[yr], "");
        });
      }
      _appendLog(client, source, body.summary || "전체 데이터 일괄 저장 (" + savedMonths.length + "개월)");
      return _jsonOut({
        ok: true,
        savedMonths: savedMonths,
        manifest: _buildManifest(),
        serverTime: _nowKst(),
      });
    }

    return _jsonOut({ ok: false, error: "UNKNOWN_ACTION", action: action });
  } catch (err) {
    return _jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try {
      lock.releaseLock();
    } catch (e) {}
  }
}

/**
 * 구글 시트 상단 메뉴 [담소 전산재고 > 재고요약 시트 새로고침]으로 실행하는 읽기전용 요약표.
 */
function rebuildSummarySheet() {
  const metaHdr = ["key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
  const monthHdr = ["month_key", "updated_at", "revision", "hash"].concat(_chunkHeaders());
  const meta = _readKeyedTable(SHEET_META, metaHdr);
  const monthsTbl = _readKeyedTable(SHEET_MONTHS, monthHdr);
  const products = (meta.products && meta.products.data) || [];
  const monthKeys = Object.keys(monthsTbl).sort();
  if (!products.length || !monthKeys.length) return;

  const today = Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd");
  const curMonth = today.slice(0, 7).replace("-", ".");
  const curDay = Number(today.slice(8, 10));

  const running = {};
  const todayStock = {};
  monthKeys.forEach(function (mk) {
    const md = monthsTbl[mk].data || {};
    const prevOv = md.prevOverride || {};
    const days = md.days || {};
    const settle = md.settlement || {};
    const parts = mk.split(".");
    const dim = new Date(Number(parts[0]), Number(parts[1]), 0).getDate();

    products.forEach(function (p) {
      let stk = prevOv[p.id] !== undefined ? Number(prevOv[p.id]) : (running[p.id] || 0);
      for (let d = 1; d <= dim; d++) {
        const dk = d < 10 ? "0" + d : String(d);
        const rec = days[dk] && days[dk][p.id];
        if (rec) {
          stk += (Number(rec[0]) || 0) - (Number(rec[1]) || 0) - (Number(rec[2]) || 0);
        }
        if (mk === curMonth && d === curDay) {
          todayStock[p.id] = stk;
        }
      }
      const sr = settle[p.id];
      if (sr) {
        stk += (Number(sr[0]) || 0) - (Number(sr[1]) || 0);
      }
      running[p.id] = stk;
    });
  });

  const sh = _getSheet(SHEET_SUMMARY, []);
  sh.clear();
  const rows = [["갱신시각: " + _nowKst(), "기준일: " + today, "", "", ""]];
  rows.push(["분류", "품목명", "추적여부", "기준일 재고", "최종(입고예정 포함)"]);
  products.forEach(function (p) {
    rows.push([
      p.category || "",
      p.name,
      p.active ? "Y" : "중단",
      todayStock[p.id] !== undefined ? todayStock[p.id] : (running[p.id] || 0),
      running[p.id] || 0,
    ]);
  });
  sh.getRange(1, 1, rows.length, 5).setValues(rows);
  sh.getRange(2, 1, 1, 5).setFontWeight("bold").setBackground("#162B4D").setFontColor("#FFFFFF");
  sh.setFrozenRows(2);
  sh.autoResizeColumns(1, 5);
}
