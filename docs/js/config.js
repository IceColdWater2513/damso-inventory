/** 앱 전역 상수, 날짜 유틸, 한국 공휴일(2025~2028), 기본 설정 */

export const APP_VERSION = "1.2.0";
export const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

/**
 * 기본 구글 시트(Apps Script) 웹 앱 엔드포인트.
 * 비밀번호 없이는 UNAUTHORIZED만 반환하므로 공개 코드에 URL만 기본값으로 포함해도 안전합니다.
 */
export const DEFAULT_GAS_URL =
  "https://script.google.com/macros/s/AKfycbzWJMaBqUvwZxEIJAp1tP7YLRNDLI80ySKDlQGbbk2huIJqes4NpDMrUg01hz85BHRlaA/exec";

export const DEFAULT_SETTINGS = {
  referenceDate: "auto", // "auto" = 오늘(로컬), 또는 "YYYY-MM-DD"
  avgUnit: "weeks", // "weeks" | "months"
  avgCount: 4,
  avgMode: "calendar", // "calendar" (토요일 포함, 기존 엑셀 AVERAGEA 동일) | "active" (출고일만)
  includeAddInAvg: false, // false: 출고만, true: 출고+추가
  defaultDangerDays: 3,
  defaultWarnDays: 7,
  defaultTargetDays: 14,
  weatherLat: 37.5665,
  weatherLon: 126.978,
  weatherRegion: "서울 (수도권)",
  bridgeUrl: "http://127.0.0.1:8788",
  eposQtyField: "SEND_QTY", // "SEND_QTY" | "REAL_QTY"
  showInactive: false,
  gasUrl: DEFAULT_GAS_URL,
  gasSecret: "",
  autoSync: true,
};

export const WEATHER_PRESETS = [
  { label: "서울 (수도권)", lat: 37.5665, lon: 126.978 },
  { label: "인천/경기서부", lat: 37.4563, lon: 126.7052 },
  { label: "수원/경기남부", lat: 37.2636, lon: 127.0286 },
  { label: "대전/충청", lat: 36.3504, lon: 127.3845 },
  { label: "대구/경북", lat: 35.8714, lon: 128.6014 },
  { label: "부산/경남", lat: 35.1796, lon: 129.0756 },
  { label: "광주/전라", lat: 35.1595, lon: 126.8526 },
  { label: "전국 평균(청주)", lat: 36.6424, lon: 127.489 },
];

export const COLOR_PRESETS = [
  { hex: "#FCD5B5", label: "살구 (순대/부속)" },
  { hex: "#A6A6A6", label: "회색 (핵심/쌀)" },
  { hex: "#8EB4E3", label: "연파랑 (포장용기)" },
  { hex: "#DBEEF4", label: "연하늘 (소고기)" },
  { hex: "#C3D69B", label: "연초록 (육류/사골)" },
  { hex: "#F79646", label: "주황 (소스/다데기)" },
  { hex: "#00B0F0", label: "하늘 (편백재)" },
  { hex: "#FFC000", label: "노랑 (기타/신규)" },
  { hex: "#D8B4FE", label: "연보라 (추가분류)" },
];

/**
 * 대한민국 공휴일 및 명절 (2023~2028)
 * type: 'seollal' | 'chuseok' | 'public' | 'election'
 */
export const KR_HOLIDAYS = {
  // 2023
  "2023-01-01": { name: "신정", type: "public" },
  "2023-01-21": { name: "설날 연휴", type: "seollal" },
  "2023-01-22": { name: "설날", type: "seollal", main: true },
  "2023-01-23": { name: "설날 연휴", type: "seollal" },
  "2023-01-24": { name: "대체공휴일(설날)", type: "seollal" },
  "2023-03-01": { name: "삼일절", type: "public" },
  "2023-05-05": { name: "어린이날", type: "public" },
  "2023-05-27": { name: "부처님오신날", type: "public" },
  "2023-05-29": { name: "대체공휴일(석가탄신일)", type: "public" },
  "2023-06-06": { name: "현충일", type: "public" },
  "2023-08-15": { name: "광복절", type: "public" },
  "2023-09-28": { name: "추석 연휴", type: "chuseok" },
  "2023-09-29": { name: "추석", type: "chuseok", main: true },
  "2023-09-30": { name: "추석 연휴", type: "chuseok" },
  "2023-10-02": { name: "임시공휴일", type: "public" },
  "2023-10-03": { name: "개천절", type: "public" },
  "2023-10-09": { name: "한글날", type: "public" },
  "2023-12-25": { name: "성탄절", type: "public" },

  // 2024
  "2024-01-01": { name: "신정", type: "public" },
  "2024-02-09": { name: "설날 연휴", type: "seollal" },
  "2024-02-10": { name: "설날", type: "seollal", main: true },
  "2024-02-11": { name: "설날 연휴", type: "seollal" },
  "2024-02-12": { name: "대체공휴일(설날)", type: "seollal" },
  "2024-03-01": { name: "삼일절", type: "public" },
  "2024-04-10": { name: "국회의원선거일", type: "election" },
  "2024-05-05": { name: "어린이날", type: "public" },
  "2024-05-06": { name: "대체공휴일(어린이날)", type: "public" },
  "2024-05-15": { name: "부처님오신날", type: "public" },
  "2024-06-06": { name: "현충일", type: "public" },
  "2024-08-15": { name: "광복절", type: "public" },
  "2024-09-16": { name: "추석 연휴", type: "chuseok" },
  "2024-09-17": { name: "추석", type: "chuseok", main: true },
  "2024-09-18": { name: "추석 연휴", type: "chuseok" },
  "2024-10-01": { name: "국군의날(임시공휴일)", type: "public" },
  "2024-10-03": { name: "개천절", type: "public" },
  "2024-10-09": { name: "한글날", type: "public" },
  "2024-12-25": { name: "성탄절", type: "public" },

  // 2025
  "2025-01-01": { name: "신정", type: "public" },
  "2025-01-27": { name: "임시공휴일", type: "seollal" },
  "2025-01-28": { name: "설날 연휴", type: "seollal" },
  "2025-01-29": { name: "설날", type: "seollal", main: true },
  "2025-01-30": { name: "설날 연휴", type: "seollal" },
  "2025-03-01": { name: "삼일절", type: "public" },
  "2025-03-03": { name: "대체공휴일(삼일절)", type: "public" },
  "2025-05-05": { name: "어린이날·부처님오신날", type: "public" },
  "2025-05-06": { name: "대체공휴일", type: "public" },
  "2025-06-03": { name: "대통령선거일", type: "election" },
  "2025-06-06": { name: "현충일", type: "public" },
  "2025-08-15": { name: "광복절", type: "public" },
  "2025-10-03": { name: "개천절", type: "public" },
  "2025-10-05": { name: "추석 연휴", type: "chuseok" },
  "2025-10-06": { name: "추석", type: "chuseok", main: true },
  "2025-10-07": { name: "추석 연휴", type: "chuseok" },
  "2025-10-08": { name: "대체공휴일(추석)", type: "chuseok" },
  "2025-10-09": { name: "한글날", type: "public" },
  "2025-12-25": { name: "성탄절", type: "public" },

  // 2026
  "2026-01-01": { name: "신정", type: "public" },
  "2026-02-16": { name: "설날 연휴", type: "seollal" },
  "2026-02-17": { name: "설날", type: "seollal", main: true },
  "2026-02-18": { name: "설날 연휴", type: "seollal" },
  "2026-03-01": { name: "삼일절", type: "public" },
  "2026-03-02": { name: "대체공휴일(삼일절)", type: "public" },
  "2026-05-05": { name: "어린이날", type: "public" },
  "2026-05-24": { name: "부처님오신날", type: "public" },
  "2026-05-25": { name: "대체공휴일(석가탄신일)", type: "public" },
  "2026-06-03": { name: "지방선거일", type: "election" },
  "2026-06-06": { name: "현충일", type: "public" },
  "2026-07-17": { name: "제헌절", type: "public" },
  "2026-08-15": { name: "광복절", type: "public" },
  "2026-08-17": { name: "대체공휴일(광복절)", type: "public" },
  "2026-09-24": { name: "추석 연휴", type: "chuseok" },
  "2026-09-25": { name: "추석", type: "chuseok", main: true },
  "2026-09-26": { name: "추석 연휴", type: "chuseok" },
  "2026-10-03": { name: "개천절", type: "public" },
  "2026-10-05": { name: "대체공휴일(개천절)", type: "public" },
  "2026-10-09": { name: "한글날", type: "public" },
  "2026-12-25": { name: "성탄절", type: "public" },

  // 2027
  "2027-01-01": { name: "신정", type: "public" },
  "2027-02-06": { name: "설날 연휴", type: "seollal" },
  "2027-02-07": { name: "설날", type: "seollal", main: true },
  "2027-02-08": { name: "설날 연휴", type: "seollal" },
  "2027-02-09": { name: "대체공휴일(설날)", type: "seollal" },
  "2027-03-01": { name: "삼일절", type: "public" },
  "2027-05-05": { name: "어린이날", type: "public" },
  "2027-05-13": { name: "부처님오신날", type: "public" },
  "2027-06-06": { name: "현충일", type: "public" },
  "2027-07-17": { name: "제헌절", type: "public" },
  "2027-08-15": { name: "광복절", type: "public" },
  "2027-08-16": { name: "대체공휴일(광복절)", type: "public" },
  "2027-09-14": { name: "추석 연휴", type: "chuseok" },
  "2027-09-15": { name: "추석", type: "chuseok", main: true },
  "2027-09-16": { name: "추석 연휴", type: "chuseok" },
  "2027-10-03": { name: "개천절", type: "public" },
  "2027-10-04": { name: "대체공휴일(개천절)", type: "public" },
  "2027-10-09": { name: "한글날", type: "public" },
  "2027-10-11": { name: "대체공휴일(한글날)", type: "public" },
  "2027-12-25": { name: "성탄절", type: "public" },
  "2027-12-27": { name: "대체공휴일(성탄절)", type: "public" },

  // 2028
  "2028-01-01": { name: "신정", type: "public" },
  "2028-01-26": { name: "설날 연휴", type: "seollal" },
  "2028-01-27": { name: "설날", type: "seollal", main: true },
  "2028-01-28": { name: "설날 연휴", type: "seollal" },
  "2028-03-01": { name: "삼일절", type: "public" },
  "2028-04-12": { name: "국회의원선거일", type: "election" },
  "2028-05-02": { name: "부처님오신날", type: "public" },
  "2028-05-05": { name: "어린이날", type: "public" },
  "2028-06-06": { name: "현충일", type: "public" },
  "2028-07-17": { name: "제헌절", type: "public" },
  "2028-08-15": { name: "광복절", type: "public" },
  "2028-10-02": { name: "추석 연휴", type: "chuseok" },
  "2028-10-03": { name: "추석·개천절", type: "chuseok", main: true },
  "2028-10-04": { name: "추석 연휴", type: "chuseok" },
  "2028-10-05": { name: "대체공휴일(추석)", type: "chuseok" },
  "2028-10-09": { name: "한글날", type: "public" },
  "2028-12-25": { name: "성탄절", type: "public" },
};

export function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseIsoDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function formatIsoDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function addDays(iso, delta) {
  const d = parseIsoDate(iso);
  d.setDate(d.getDate() + delta);
  return formatIsoDate(d);
}

export function daysInMonth(monthKey) {
  const [y, m] = monthKey.split(".").map(Number);
  return new Date(y, m, 0).getDate();
}

export function monthKeyFromIso(iso) {
  return `${iso.slice(0, 4)}.${iso.slice(5, 7)}`;
}

export function isoFromMonthDay(monthKey, dayNum) {
  return `${monthKey.replace(".", "-")}-${pad2(dayNum)}`;
}

export function weekdayOf(iso) {
  return parseIsoDate(iso).getDay(); // 0=Sun..6=Sat
}

export function weekdayKo(iso) {
  return WEEKDAYS_KO[weekdayOf(iso)];
}

export function prevMonthKey(mk) {
  let [y, m] = mk.split(".").map(Number);
  m -= 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  return `${y}.${pad2(m)}`;
}

export function nextMonthKey(mk) {
  let [y, m] = mk.split(".").map(Number);
  m += 1;
  if (m > 12) {
    m = 1;
    y += 1;
  }
  return `${y}.${pad2(m)}`;
}

export function fmtNum(v, showDashForZero = false) {
  if (v === null || v === undefined || Number.isNaN(v)) return "";
  if (showDashForZero && v === 0) return "-";
  return Number(v).toLocaleString("ko-KR", { maximumFractionDigits: 2 });
}

export function fmtDec(v, digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  const eps = Math.pow(10, -(digits + 1));
  const n = Math.abs(Number(v)) < eps ? 0 : Number(v);
  return n.toLocaleString("ko-KR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function normName(s) {
  return String(s || "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 안전한 간단 사칙연산 파서 (예: "=30+15", "100-12", "8*3") */
export function parseNumericInput(raw) {
  const s = String(raw ?? "").trim().replace(/,/g, "");
  if (!s) return null;
  if (s === "-") return 0;
  const expr = s.startsWith("=") ? s.slice(1).trim() : s;
  if (/^[+-]?\d+(\.\d+)?$/.test(expr)) {
    const n = Number(expr);
    return Number.isInteger(n) ? n : Math.round(n * 10000) / 10000;
  }
  if (/^[0-9+\-*/().\s]+$/.test(expr)) {
    try {
      const val = Function(`"use strict"; return (${expr});`)();
      if (typeof val === "number" && Number.isFinite(val)) {
        return Math.abs(val - Math.round(val)) < 1e-9
          ? Math.round(val)
          : Math.round(val * 10000) / 10000;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}
