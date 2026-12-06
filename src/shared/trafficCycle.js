/**
 * 周期流量重置计算引擎（前后端共用纯函数模块）
 *
 * 支持 4 种流量重置周期模式：
 * - monthly : 按自然月固定日期重置（1-31 号，0 表示不重置）—— 兼容原有 Agent 逻辑
 * - days    : 按固定天数滚动重置（例如每 30 天重置，支持基准日期或自动回退到期时间）
 * - yearly  : 按年重置（按基准日期或到期时间的 月-日 每年重置）
 * - billing : 随计费周期重置（按 billing_cycle 月数与基准日/到期日对齐重置）
 */

export const TRAFFIC_RESET_MODE_MONTHLY = 'monthly';
export const TRAFFIC_RESET_MODE_DAYS = 'days';
export const TRAFFIC_RESET_MODE_YEARLY = 'yearly';
export const TRAFFIC_RESET_MODE_BILLING = 'billing';

export const TRAFFIC_RESET_MODES = Object.freeze([
  TRAFFIC_RESET_MODE_MONTHLY,
  TRAFFIC_RESET_MODE_DAYS,
  TRAFFIC_RESET_MODE_YEARLY,
  TRAFFIC_RESET_MODE_BILLING
]);

export const DEFAULT_TRAFFIC_RESET_MODE = TRAFFIC_RESET_MODE_MONTHLY;
export const DEFAULT_TRAFFIC_RESET_DAYS = 30;
export const MIN_TRAFFIC_RESET_DAYS = 1;
export const MAX_TRAFFIC_RESET_DAYS = 3650;

const DAY_MS = 24 * 60 * 60 * 1000;

const BILLING_CYCLE_MONTHS = Object.freeze({
  month: 1,
  quarter: 3,
  half_year: 6,
  year: 12,
  two_years: 24,
  three_years: 36,
  four_years: 48,
  five_years: 60
});

const dateFormatterCache = new Map();

function getDateFormatter(timezone) {
  const tz = String(timezone || '').trim() || 'UTC';
  let formatter = dateFormatterCache.get(tz);
  if (formatter) return formatter;

  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    if (dateFormatterCache.size >= 32) {
      dateFormatterCache.delete(dateFormatterCache.keys().next().value);
    }
    dateFormatterCache.set(tz, formatter);
    return formatter;
  } catch (_) {
    if (!dateFormatterCache.has('UTC')) {
      dateFormatterCache.set('UTC', new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }));
    }
    return dateFormatterCache.get('UTC');
  }
}

export function daysInUtcMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function formatTrafficDateOnly(year, month, day) {
  return [
    String(year).padStart(4, '0'),
    String(month).padStart(2, '0'),
    String(day).padStart(2, '0')
  ].join('-');
}

export function serialToTrafficDateString(serial) {
  const date = new Date(serial * DAY_MS);
  return formatTrafficDateOnly(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate()
  );
}

export function parseTrafficDateOnly(value) {
  const raw = String(value ?? '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const date = new Date(utcMs);

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return {
    year,
    month,
    day,
    serial: Math.floor(utcMs / DAY_MS),
    text: formatTrafficDateOnly(year, month, day)
  };
}

export function getZonedCalendarDate(now = Date.now(), timezone = 'UTC') {
  const timestamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return parseTrafficDateOnly('1970-01-01');
  }

  const formatter = getDateFormatter(timezone);
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    parts[part.type] = part.value;
  }

  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const utcMs = Date.UTC(year, month - 1, day);
  return {
    year,
    month,
    day,
    serial: Math.floor(utcMs / DAY_MS),
    text: formatTrafficDateOnly(year, month, day)
  };
}

export function isValidTrafficResetMode(value) {
  if (value === null || value === undefined || value === '') return true;
  const normalized = String(value).trim().toLowerCase();
  return TRAFFIC_RESET_MODES.includes(normalized);
}

export function normalizeTrafficResetMode(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (TRAFFIC_RESET_MODES.includes(normalized)) {
    return normalized;
  }
  return DEFAULT_TRAFFIC_RESET_MODE;
}

export function isWorkerManagedTrafficResetMode(value) {
  const mode = normalizeTrafficResetMode(value);
  return mode !== TRAFFIC_RESET_MODE_MONTHLY;
}

export function validateTrafficResetDays(value) {
  if (value === null || value === undefined || value === '') {
    return { valid: true, value: DEFAULT_TRAFFIC_RESET_DAYS };
  }
  const n = typeof value === 'number'
    ? value
    : (/^\d+$/.test(String(value).trim()) ? Number(String(value).trim()) : NaN);
  if (
    !Number.isInteger(n) ||
    n < MIN_TRAFFIC_RESET_DAYS ||
    n > MAX_TRAFFIC_RESET_DAYS
  ) {
    return { valid: false, value: DEFAULT_TRAFFIC_RESET_DAYS };
  }
  return { valid: true, value: n };
}

export function normalizeTrafficResetDays(value, fallback = DEFAULT_TRAFFIC_RESET_DAYS) {
  const result = validateTrafficResetDays(value);
  return result.valid ? result.value : fallback;
}

export function validateTrafficAnchorDate(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return { valid: true, value: '' };
  const parsed = parseTrafficDateOnly(raw);
  if (!parsed) return { valid: false, value: '' };
  return { valid: true, value: parsed.text };
}

export function normalizeTrafficAnchorDate(value) {
  const result = validateTrafficAnchorDate(value);
  return result.valid ? result.value : '';
}

export function resolveEffectiveTrafficAnchor(server = {}) {
  const explicitAnchor = parseTrafficDateOnly(server?.traffic_reset_anchor);
  if (explicitAnchor) {
    return { ...explicitAnchor, source: 'anchor' };
  }
  const expireAnchor = parseTrafficDateOnly(server?.expire_date);
  if (expireAnchor) {
    return { ...expireAnchor, source: 'expire_date' };
  }
  return null;
}

export function getBillingCycleMonthsForTraffic(billingCycle) {
  const raw = String(billingCycle ?? '').trim().toLowerCase();
  return BILLING_CYCLE_MONTHS[raw] || 1;
}

export function validateServerTrafficResetConfig(input = {}) {
  if (!isValidTrafficResetMode(input.traffic_reset_mode)) {
    return { valid: false, error: 'invalidTrafficResetMode' };
  }

  const mode = normalizeTrafficResetMode(input.traffic_reset_mode);
  const anchorResult = validateTrafficAnchorDate(input.traffic_reset_anchor);
  if (!anchorResult.valid) {
    return { valid: false, error: 'invalidTrafficResetAnchor' };
  }

  let resetDays = DEFAULT_TRAFFIC_RESET_DAYS;
  if (mode === TRAFFIC_RESET_MODE_DAYS) {
    const daysResult = validateTrafficResetDays(input.traffic_reset_days);
    if (!daysResult.valid) {
      return { valid: false, error: 'invalidTrafficResetDays' };
    }
    resetDays = daysResult.value;
  } else if (input.traffic_reset_days !== undefined && input.traffic_reset_days !== null && input.traffic_reset_days !== '') {
    resetDays = normalizeTrafficResetDays(input.traffic_reset_days);
  }

  if (mode !== TRAFFIC_RESET_MODE_MONTHLY) {
    const hasExplicitAnchor = Boolean(anchorResult.value);
    const hasValidExpire = Boolean(parseTrafficDateOnly(input.expire_date));
    if (!hasExplicitAnchor && !hasValidExpire) {
      return { valid: false, error: 'trafficResetAnchorOrExpireRequired' };
    }
  }

  return {
    valid: true,
    mode,
    resetDays,
    anchorDate: anchorResult.value
  };
}

function addMonthsClampedToAnchor(anchorYear, anchorMonth, anchorDay, monthsOffset) {
  const totalZeroBasedMonths = anchorYear * 12 + (anchorMonth - 1) + monthsOffset;
  const year = Math.floor(totalZeroBasedMonths / 12);
  const month = ((totalZeroBasedMonths % 12) + 12) % 12 + 1;
  const day = Math.min(anchorDay, daysInUtcMonth(year, month));
  return formatTrafficDateOnly(year, month, day);
}

function resolveCalendarMonthsCycleWindow(anchor, cycleMonths, today) {
  const approxMonths = (today.year - anchor.year) * 12 + (today.month - anchor.month);
  let cycleIndex = Math.floor(approxMonths / cycleMonths);

  let guard = 0;
  while (
    addMonthsClampedToAnchor(anchor.year, anchor.month, anchor.day, (cycleIndex + 1) * cycleMonths) <= today.text &&
    guard < 24
  ) {
    cycleIndex += 1;
    guard += 1;
  }
  while (
    addMonthsClampedToAnchor(anchor.year, anchor.month, anchor.day, cycleIndex * cycleMonths) > today.text &&
    guard < 48
  ) {
    cycleIndex -= 1;
    guard += 1;
  }

  const periodStart = addMonthsClampedToAnchor(anchor.year, anchor.month, anchor.day, cycleIndex * cycleMonths);
  const nextResetDate = addMonthsClampedToAnchor(anchor.year, anchor.month, anchor.day, (cycleIndex + 1) * cycleMonths);
  return { periodStart, nextResetDate };
}

export function resolveTrafficCycleWindow(server = {}, options = {}) {
  const mode = normalizeTrafficResetMode(server?.traffic_reset_mode);
  const now = options.now ?? Date.now();
  const timezone = options.timezone || 'UTC';

  if (mode === TRAFFIC_RESET_MODE_MONTHLY) {
    const rawResetDay = server?.reset_day;
    const parsedResetDay = rawResetDay === undefined || rawResetDay === null || rawResetDay === ''
      ? 1
      : Number(rawResetDay);
    const resetDay = Number.isInteger(parsedResetDay) && parsedResetDay >= 0 && parsedResetDay <= 31
      ? parsedResetDay
      : 1;
    if (resetDay === 0) return null;

    // 原生按月固定日由 Agent 按 UTC+0 判定周期边界
    const utcToday = getZonedCalendarDate(now, 'UTC');
    const clampedThisMonth = Math.min(resetDay, daysInUtcMonth(utcToday.year, utcToday.month));
    let periodStart;
    let nextResetDate;
    if (utcToday.day >= clampedThisMonth) {
      periodStart = formatTrafficDateOnly(utcToday.year, utcToday.month, clampedThisMonth);
      nextResetDate = addMonthsClampedToAnchor(utcToday.year, utcToday.month, resetDay, 1);
    } else {
      periodStart = addMonthsClampedToAnchor(utcToday.year, utcToday.month, resetDay, -1);
      nextResetDate = formatTrafficDateOnly(utcToday.year, utcToday.month, clampedThisMonth);
    }

    return {
      mode,
      workerManaged: false,
      periodStart,
      nextResetDate,
      anchorDate: '',
      anchorSource: '',
      intervalDays: null,
      cycleMonths: 1
    };
  }

  const anchor = resolveEffectiveTrafficAnchor(server);
  if (!anchor) return null;

  const today = getZonedCalendarDate(now, timezone);

  if (mode === TRAFFIC_RESET_MODE_DAYS) {
    const intervalDays = normalizeTrafficResetDays(server?.traffic_reset_days);
    const diffDays = today.serial - anchor.serial;
    const cycleIndex = Math.floor(diffDays / intervalDays);
    const startSerial = anchor.serial + cycleIndex * intervalDays;
    const nextSerial = startSerial + intervalDays;

    return {
      mode,
      workerManaged: true,
      periodStart: serialToTrafficDateString(startSerial),
      nextResetDate: serialToTrafficDateString(nextSerial),
      anchorDate: anchor.text,
      anchorSource: anchor.source,
      intervalDays,
      cycleMonths: null
    };
  }

  const cycleMonths = mode === TRAFFIC_RESET_MODE_YEARLY
    ? 12
    : getBillingCycleMonthsForTraffic(server?.billing_cycle);
  const { periodStart, nextResetDate } = resolveCalendarMonthsCycleWindow(anchor, cycleMonths, today);

  return {
    mode,
    workerManaged: true,
    periodStart,
    nextResetDate,
    anchorDate: anchor.text,
    anchorSource: anchor.source,
    intervalDays: null,
    cycleMonths
  };
}
