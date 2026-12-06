/**
 * 流量计量、告警与自定义周期自动重置工具
 * - 规范化：limit(GB) 与阈值百分比，读写两侧唯一入口，避免 "1000"/"1000.0"/1000 之类
 *   字符串/浮点格式差异导致相等判定失真。
 * - getTrafficUsageBytes：与前端 useServerCardData.getTrafficUsageBytes 算法逐一对齐
 *   （total/ul/dl/max，GB = 1024³）。
 * - ensureServerTrafficPeriod / checkPeriodicTrafficResets：为 days / yearly / billing
 *   模式维护周期起点并在跨周期时通过 rx_correction=0 / tx_correction=0 自动清零探针流量。
 */

import { addServerColumns } from '../database/updateDatabase.js';
import { scheduleAgentConfigChanged } from './agentConfigNotify.js';
import { clearServersListCache, getAllServers, patchServerDetailCache } from './cache.js';
import { debug, loadSiteSettings } from './settings.js';
import {
  DEFAULT_TRAFFIC_RESET_DAYS,
  DEFAULT_TRAFFIC_RESET_MODE,
  MAX_TRAFFIC_RESET_DAYS,
  MIN_TRAFFIC_RESET_DAYS,
  TRAFFIC_RESET_MODES,
  TRAFFIC_RESET_MODE_BILLING,
  TRAFFIC_RESET_MODE_DAYS,
  TRAFFIC_RESET_MODE_MONTHLY,
  TRAFFIC_RESET_MODE_YEARLY,
  daysInUtcMonth,
  formatTrafficDateOnly,
  getBillingCycleMonthsForTraffic,
  getZonedCalendarDate,
  isValidTrafficResetMode,
  isWorkerManagedTrafficResetMode,
  normalizeTrafficAnchorDate,
  normalizeTrafficResetDays,
  normalizeTrafficResetMode,
  parseTrafficDateOnly,
  resolveEffectiveTrafficAnchor,
  resolveTrafficCycleWindow,
  serialToTrafficDateString,
  validateServerTrafficResetConfig,
  validateTrafficAnchorDate,
  validateTrafficResetDays
} from '../shared/trafficCycle.js';

export {
  DEFAULT_TRAFFIC_RESET_DAYS,
  DEFAULT_TRAFFIC_RESET_MODE,
  MAX_TRAFFIC_RESET_DAYS,
  MIN_TRAFFIC_RESET_DAYS,
  TRAFFIC_RESET_MODES,
  TRAFFIC_RESET_MODE_BILLING,
  TRAFFIC_RESET_MODE_DAYS,
  TRAFFIC_RESET_MODE_MONTHLY,
  TRAFFIC_RESET_MODE_YEARLY,
  daysInUtcMonth,
  formatTrafficDateOnly,
  getBillingCycleMonthsForTraffic,
  getZonedCalendarDate,
  isValidTrafficResetMode,
  isWorkerManagedTrafficResetMode,
  normalizeTrafficAnchorDate,
  normalizeTrafficResetDays,
  normalizeTrafficResetMode,
  parseTrafficDateOnly,
  resolveEffectiveTrafficAnchor,
  resolveTrafficCycleWindow,
  serialToTrafficDateString,
  validateServerTrafficResetConfig,
  validateTrafficAnchorDate,
  validateTrafficResetDays
};

export const GB = 1024 * 1024 * 1024;

// 规范化 traffic_limit（单位 GB）：有限正数否则 0
export function normalizeTrafficLimitGb(value) {
  const n = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// 规范化阈值百分比：整数并夹取到 0..100
export function normalizePct(value) {
  const n = typeof value === 'number' ? value : parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
}

// 逐台月流量告警阈值三态规范化：
// - null / undefined / ''（未设置）→ null：跟随全局阈值
// - 其余（含显式 0）→ 夹取到 0..100 的整数：0 = 该服务器显式关闭告警
export function normalizePctOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : parseInt(value, 10);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

// 按计算类型取当期已用字节
export function getTrafficUsageBytes(rxMonthly, txMonthly, calcType) {
  const rx = parseFloat(rxMonthly) || 0;
  const tx = parseFloat(txMonthly) || 0;
  switch (calcType) {
    case 'dl': return rx;
    case 'ul': return tx;
    case 'max': return Math.max(rx, tx);
    default: return rx + tx; // total
  }
}

export function isPendingAutoTrafficReset(server) {
  if (!server || Number(server.traffic_reset_pending) !== 1) return false;
  return server.rx_correction !== null && server.rx_correction !== undefined ||
    server.tx_correction !== null && server.tx_correction !== undefined;
}

export function maskMetricsMonthlyTraffic(metrics) {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return metrics;
  return {
    ...metrics,
    net_rx_monthly: 0,
    net_tx_monthly: 0
  };
}

export function maskSamplesMonthlyTraffic(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return samples;
  return samples.map(sample => {
    if (!sample || typeof sample !== 'object') return sample;
    if (sample.metrics && typeof sample.metrics === 'object') {
      return {
        ...sample,
        metrics: maskMetricsMonthlyTraffic(sample.metrics)
      };
    }
    return maskMetricsMonthlyTraffic(sample);
  });
}

function isMissingColumnError(error) {
  const message = error?.message || String(error || '');
  return /no such column|has no column/i.test(message);
}

async function runServerPeriodStatement(db, buildStatement) {
  try {
    return await buildStatement().run();
  } catch (e) {
    if (isMissingColumnError(e)) {
      await addServerColumns(db);
      return await buildStatement().run();
    }
    throw e;
  }
}

export async function ensureServerTrafficPeriod(env, server, options = {}) {
  if (!env?.DB || !server || !isWorkerManagedTrafficResetMode(server.traffic_reset_mode)) {
    return { rolledOver: false, maskPendingReset: false, periodStart: '' };
  }

  try {
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
    let timezone = options.timezone;
    if (!timezone) {
      const settings = options.siteSettings ?? await loadSiteSettings(env.DB);
      timezone = settings?.notification_timezone || 'UTC';
    }

    const window = resolveTrafficCycleWindow(server, { now, timezone });
    if (!window) {
      return { rolledOver: false, maskPendingReset: false, periodStart: '' };
    }

    const savedStart = String(server.traffic_period_start || '').trim();
    if (savedStart === window.periodStart) {
      return {
        rolledOver: false,
        maskPendingReset: isPendingAutoTrafficReset(server),
        periodStart: window.periodStart
      };
    }

    if (!savedStart) {
      const initResult = await runServerPeriodStatement(env.DB, () =>
        env.DB.prepare(
          `UPDATE servers SET traffic_period_start = ? WHERE id = ? AND COALESCE(traffic_period_start, '') = ''`
        ).bind(window.periodStart, server.id)
      );
      server.traffic_period_start = window.periodStart;
      const changes = Number(initResult?.meta?.changes ?? 0);
      if (changes > 0) {
        patchServerDetailCache(server.id, { traffic_period_start: window.periodStart });
        options.patchCache?.(server.id, { traffic_period_start: window.periodStart });
      }
      return {
        rolledOver: false,
        maskPendingReset: isPendingAutoTrafficReset(server),
        periodStart: window.periodStart
      };
    }

    const rolloverResult = await runServerPeriodStatement(env.DB, () =>
      env.DB.prepare(`
        UPDATE servers
        SET traffic_period_start = ?,
            rx_correction = 0,
            tx_correction = 0,
            traffic_reset_pending = 1,
            traffic_alert_state = NULL
        WHERE id = ?
          AND COALESCE(traffic_period_start, '') = ?
      `).bind(window.periodStart, server.id, savedStart)
    );

    const updatedFields = {
      traffic_period_start: window.periodStart,
      rx_correction: 0,
      tx_correction: 0,
      traffic_reset_pending: 1,
      traffic_alert_state: null
    };
    Object.assign(server, updatedFields);

    const changes = Number(rolloverResult?.meta?.changes ?? 0);
    if (changes > 0) {
      debug(`[TrafficCycle] 服务器 ${server.name || server.id} 进入新流量周期: ${savedStart} -> ${window.periodStart}`);
      clearServersListCache();
      options.patchCache?.(server.id, updatedFields);
      if (options.notifyAgent !== false) {
        scheduleAgentConfigChanged(env, options.ctx ?? null, server.id);
      }
    }

    return {
      rolledOver: true,
      maskPendingReset: true,
      periodStart: window.periodStart
    };
  } catch (e) {
    console.error('[TrafficCycle] ensureServerTrafficPeriod failed:', e);
    return {
      rolledOver: false,
      maskPendingReset: isPendingAutoTrafficReset(server),
      periodStart: String(server.traffic_period_start || '').trim()
    };
  }
}

export async function checkPeriodicTrafficResets(env, options = {}) {
  if (!env?.DB) return { checked: 0, rolledOver: 0 };

  try {
    const servers = options.servers ?? await getAllServers(env.DB);
    const managedServers = (Array.isArray(servers) ? servers : [])
      .filter(s => isWorkerManagedTrafficResetMode(s?.traffic_reset_mode));
    if (managedServers.length === 0) {
      return { checked: 0, rolledOver: 0 };
    }

    const siteSettings = options.siteSettings ?? await loadSiteSettings(env.DB);
    const timezone = siteSettings?.notification_timezone || 'UTC';
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
    let rolledOver = 0;

    for (const server of managedServers) {
      const result = await ensureServerTrafficPeriod(env, server, {
        now,
        timezone,
        siteSettings,
        ctx: options.ctx ?? null,
        notifyAgent: true
      });
      if (result.rolledOver) {
        rolledOver += 1;
      }
    }

    return { checked: managedServers.length, rolledOver };
  } catch (e) {
    console.error('[TrafficCycle] checkPeriodicTrafficResets failed:', e);
    return { checked: 0, rolledOver: 0 };
  }
}
