import { isDisabledProbeMetric, normalizeProbeMetricRow } from './metrics.js';
import { DEFAULT_LONG_HISTORY_POINTS, normalizeLongHistoryPoints, debug } from './settings.js';

export const DEFAULT_LATENCY_AE_DATASET = 'cfsm_latency';
export const LATENCY_AE_SCHEMA_VERSION = 'v1';
export const LATENCY_AE_MAX_WRITES_PER_INVOCATION = 250;
export const LATENCY_EXTENDED_ALLOWED_HOURS = Object.freeze([336, 720]);

export const LATENCY_PING_FIELDS = Object.freeze([
  'ping_ct', 'ping_cu', 'ping_cm', 'ping_bd',
  'ping_node_1', 'ping_node_2', 'ping_node_3', 'ping_node_4'
]);

export const LATENCY_LOSS_FIELDS = Object.freeze([
  'loss_ct', 'loss_cu', 'loss_cm', 'loss_bd',
  'loss_node_1', 'loss_node_2', 'loss_node_3', 'loss_node_4'
]);

export const LATENCY_HISTORY_COLUMNS = Object.freeze([
  ...LATENCY_PING_FIELDS,
  ...LATENCY_LOSS_FIELDS
]);

export const AE_PROBE_MISSING = -1;
export const AE_PROBE_DISABLED = -2;

const DATASET_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UNQUOTED_SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_SERVER_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const MAX_INDEX_BYTES = 96;
const AE_QUERY_TIMEOUT_MS = 10_000;

const utf8Encoder = new TextEncoder();

export function normalizeAnalyticsDatasetName(value) {
  const raw = String(value ?? '').trim() || DEFAULT_LATENCY_AE_DATASET;
  return DATASET_NAME_RE.test(raw) ? raw : null;
}

export function normalizeSampleTimestampMs(value, fallback = Date.now()) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return num < 10_000_000_000 ? Math.round(num * 1000) : Math.round(num);
}

export function isLatencyAnalyticsWriteBound(env) {
  return typeof env?.LATENCY_AE?.writeDataPoint === 'function';
}

export function resolveLatencyAnalyticsConfig(env = {}, sys = {}) {
  const bound = isLatencyAnalyticsWriteBound(env);
  const accountId = String(
    sys?.cloudflare_account_id ||
    env?.CF_ACCOUNT_ID ||
    env?.CLOUDFLARE_ACCOUNT_ID ||
    ''
  ).trim();
  const apiToken = String(
    sys?.cloudflare_token ||
    env?.AE_API_TOKEN ||
    env?.CLOUDFLARE_ANALYTICS_TOKEN ||
    ''
  ).trim();
  const dataset = normalizeAnalyticsDatasetName(env?.AE_DATASET || DEFAULT_LATENCY_AE_DATASET);
  const queryReady = Boolean(accountId && apiToken && dataset);

  return {
    bound,
    accountId,
    apiToken,
    dataset,
    queryReady,
    enabled: Boolean(bound || queryReady)
  };
}

function encodePingDouble(value) {
  if (isDisabledProbeMetric(value)) return AE_PROBE_DISABLED;
  if (value === null || value === undefined || value === '') return AE_PROBE_MISSING;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return AE_PROBE_MISSING;
  return Math.round(num * 100) / 100;
}

function encodeLossDouble(value) {
  if (isDisabledProbeMetric(value)) return AE_PROBE_DISABLED;
  if (value === null || value === undefined || value === '') return AE_PROBE_MISSING;
  const num = Number(value);
  if (!Number.isFinite(num)) return AE_PROBE_MISSING;
  return Math.max(0, Math.min(100, Math.round(num * 100) / 100));
}

function hasAnyActiveProbeMetric(metrics) {
  if (!metrics || typeof metrics !== 'object') return false;
  for (let i = 0; i < LATENCY_PING_FIELDS.length; i++) {
    const pingKey = LATENCY_PING_FIELDS[i];
    const lossKey = LATENCY_LOSS_FIELDS[i];
    const hasPing = Object.prototype.hasOwnProperty.call(metrics, pingKey) &&
      metrics[pingKey] !== undefined &&
      !isDisabledProbeMetric(metrics[pingKey]);
    const hasLoss = Object.prototype.hasOwnProperty.call(metrics, lossKey) &&
      metrics[lossKey] !== undefined &&
      !isDisabledProbeMetric(metrics[lossKey]);
    if (hasPing || hasLoss) return true;
  }
  return false;
}

export function buildLatencyAnalyticsDataPoint(serverId, metrics, timestamp = Date.now()) {
  const cleanServerId = String(serverId ?? '').trim();
  if (!cleanServerId || !SAFE_SERVER_ID_RE.test(cleanServerId)) {
    return null;
  }
  if (utf8Encoder.encode(cleanServerId).byteLength > MAX_INDEX_BYTES) {
    return null;
  }
  if (!hasAnyActiveProbeMetric(metrics)) {
    return null;
  }

  const sampleTsMs = normalizeSampleTimestampMs(timestamp);
  const doubles = [
    ...LATENCY_PING_FIELDS.map(field => encodePingDouble(metrics[field])),
    ...LATENCY_LOSS_FIELDS.map(field => encodeLossDouble(metrics[field])),
    sampleTsMs
  ];

  return {
    indexes: [cleanServerId],
    blobs: [LATENCY_AE_SCHEMA_VERSION, cleanServerId],
    doubles
  };
}

export function writeLatencyAnalyticsPoint(env, serverId, metrics, timestamp = Date.now()) {
  if (!isLatencyAnalyticsWriteBound(env)) {
    return { written: false, reason: 'not_bound', point: null };
  }

  const point = buildLatencyAnalyticsDataPoint(serverId, metrics, timestamp);
  if (!point) {
    return { written: false, reason: 'no_active_probes', point: null };
  }

  try {
    env.LATENCY_AE.writeDataPoint(point);
    return { written: true, point };
  } catch (error) {
    console.warn('[latency-ae] writeDataPoint failed:', error?.message || error);
    return { written: false, reason: 'write_failed', error, point };
  }
}

function formatSqlDatasetIdentifier(dataset) {
  const normalized = normalizeAnalyticsDatasetName(dataset);
  if (!normalized) {
    throw new Error('Invalid Analytics Engine dataset name');
  }
  return UNQUOTED_SQL_IDENT_RE.test(normalized) ? normalized : `"${normalized}"`;
}

function escapeSqlStringLiteral(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function buildLatencyAnalyticsSql({
  dataset = DEFAULT_LATENCY_AE_DATASET,
  serverId,
  startMs,
  endMs,
  bucketMs,
  hours
}) {
  const cleanServerId = String(serverId ?? '').trim();
  if (!SAFE_SERVER_ID_RE.test(cleanServerId)) {
    throw new Error('Invalid server ID for Analytics Engine query');
  }

  const tableIdent = formatSqlDatasetIdentifier(dataset);
  const escapedId = escapeSqlStringLiteral(cleanServerId);
  const safeBucketSec = Math.max(10, Math.ceil((Number(bucketMs) || 60_000) / 1000));
  const safeStartSec = Math.max(0, Math.floor(Number(startMs) / 1000));
  const safeEndSec = Math.max(safeStartSec + 1, Math.ceil(Number(endMs) / 1000));
  const lookbackHours = Math.max(1, Math.min(2200, Math.ceil(Number(hours) || 720) + 2));

  const pingSelects = LATENCY_PING_FIELDS.map((field, idx) => {
    const col = `double${idx + 1}`;
    return `if(sumIf(_sample_interval, ${col} > 0) > 0, sumIf(${col} * _sample_interval, ${col} > 0) / sumIf(_sample_interval, ${col} > 0), max(${col})) AS ${field}`;
  });

  const lossSelects = LATENCY_LOSS_FIELDS.map((field, idx) => {
    const col = `double${idx + 9}`;
    return `max(${col}) AS ${field}`;
  });

  return [
    'SELECT',
    `  intDiv(toUnixTimestamp(timestamp), ${safeBucketSec}) * ${safeBucketSec} AS bucket_sec,`,
    `  ${pingSelects.join(',\n  ')},`,
    `  ${lossSelects.join(',\n  ')}`,
    `FROM ${tableIdent}`,
    `WHERE index1 = '${escapedId}'`,
    `  AND blob1 = '${LATENCY_AE_SCHEMA_VERSION}'`,
    `  AND blob2 = '${escapedId}'`,
    `  AND timestamp >= NOW() - INTERVAL '${lookbackHours}' HOUR`,
    `  AND toUnixTimestamp(timestamp) >= ${safeStartSec}`,
    `  AND toUnixTimestamp(timestamp) <= ${safeEndSec}`,
    'GROUP BY bucket_sec',
    'ORDER BY bucket_sec ASC',
    'FORMAT JSON'
  ].join('\n');
}

function decodeAePingValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  if (num <= -1.5) return false;
  if (num <= 0) return null;
  return Math.round(num);
}

function decodeAeLossValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  if (num <= -1.5) return false;
  if (num < 0) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function normalizeLatencyAnalyticsRows(rawRows = []) {
  if (!Array.isArray(rawRows)) return [];

  const normalized = [];
  for (const row of rawRows) {
    const bucketSec = Number(row?.bucket_sec);
    if (!Number.isFinite(bucketSec) || bucketSec <= 0) continue;

    const item = {
      timestamp: bucketSec * 1000
    };
    for (const field of LATENCY_PING_FIELDS) {
      item[field] = decodeAePingValue(row[field]);
    }
    for (const field of LATENCY_LOSS_FIELDS) {
      item[field] = decodeAeLossValue(row[field]);
    }
    normalized.push(normalizeProbeMetricRow(item));
  }

  normalized.sort((a, b) => a.timestamp - b.timestamp);
  return normalized;
}

function pickLatencyFieldsOnly(row) {
  const item = { timestamp: Number(row.timestamp) };
  for (const field of LATENCY_PING_FIELDS) {
    item[field] = Object.prototype.hasOwnProperty.call(row, field) ? row[field] : null;
  }
  for (const field of LATENCY_LOSS_FIELDS) {
    item[field] = Object.prototype.hasOwnProperty.call(row, field) ? row[field] : null;
  }
  return normalizeProbeMetricRow(item);
}

export async function queryExtendedLatencyHistory({
  env,
  sys,
  serverId,
  hours,
  server = null,
  longHistoryPoints = DEFAULT_LONG_HISTORY_POINTS,
  now = Date.now(),
  fetchImpl = globalThis.fetch,
  d1FallbackLoader = null
}) {
  const aeConfig = resolveLatencyAnalyticsConfig(env, sys);
  if (!aeConfig.queryReady) {
    const err = new Error('latencyAnalyticsAuthRequired');
    err.code = 'LATENCY_AE_AUTH_REQUIRED';
    throw err;
  }

  const clampedHours = Math.max(1, Math.min(Number(hours) || 720, 2160));
  const maxPoints = Number(normalizeLongHistoryPoints(longHistoryPoints));
  const totalMs = clampedHours * 60 * 60 * 1000;
  const cutoff = now - totalMs;
  const serverStartRaw = Number(server?.timestamp) || 0;
  const serverStartMs = serverStartRaw > 0
    ? (serverStartRaw < 10_000_000_000 ? serverStartRaw * 1000 : serverStartRaw)
    : 0;
  const queryStart = Math.max(cutoff, serverStartMs);
  const queryEnd = Math.floor(now / 1000) * 1000 + 1000;

  if (queryStart >= queryEnd) {
    return [];
  }

  const bucketMs = Math.max(60_000, Math.ceil((queryEnd - queryStart) / maxPoints));
  const sql = buildLatencyAnalyticsSql({
    dataset: aeConfig.dataset,
    serverId,
    startMs: queryStart,
    endMs: queryEnd,
    bucketMs,
    hours: clampedHours
  });

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(aeConfig.accountId)}/analytics_engine/sql`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AE_QUERY_TIMEOUT_MS);

  let aeRows = [];
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aeConfig.apiToken}`,
        'Content-Type': 'text/plain; charset=utf-8'
      },
      body: sql,
      signal: controller.signal
    });

    if (!response.ok) {
      const errorText = (await response.text().catch(() => '')).slice(0, 300);
      debug('[latency-ae] SQL API non-OK:', response.status, errorText);
      // 首次部署尚未产生任何上报点时，Analytics Engine 可能返回 404/400 unknown table
      const isDatasetNotCreatedYet = /unknown table|does not exist|doesn't exist|not found/i.test(errorText);
      if (!isDatasetNotCreatedYet) {
        if (response.status === 401 || response.status === 403) {
          const authErr = new Error('latencyAnalyticsAuthFailed');
          authErr.code = 'LATENCY_AE_AUTH_FAILED';
          throw authErr;
        }
        const queryErr = new Error('latencyAnalyticsQueryFailed');
        queryErr.code = 'LATENCY_AE_QUERY_FAILED';
        throw queryErr;
      }
    } else {
      const payload = await response.json();
      aeRows = normalizeLatencyAnalyticsRows(payload?.data);
    }
  } finally {
    clearTimeout(timeoutId);
  }

  // 刚启用 Analytics Engine 的前 7 天内，如果 AE 起点晚于近 7 天窗口，自动用 D1 已有的 7 天记录往前补齐
  if (typeof d1FallbackLoader === 'function') {
    const d1WindowStart = Math.max(queryStart, now - 168 * 60 * 60 * 1000);
    const earliestAeTs = aeRows.length > 0 ? aeRows[0].timestamp : Infinity;
    if (earliestAeTs > d1WindowStart + bucketMs * 2) {
      try {
        const d1Rows = await d1FallbackLoader({
          columns: LATENCY_HISTORY_COLUMNS.join(', '),
          hours: 168,
          longHistoryPoints: maxPoints
        });
        if (Array.isArray(d1Rows) && d1Rows.length > 0) {
          const prefixRows = d1Rows
            .filter(row => Number(row?.timestamp) >= queryStart && Number(row?.timestamp) < earliestAeTs)
            .map(pickLatencyFieldsOnly);
          if (prefixRows.length > 0) {
            return [...prefixRows, ...aeRows];
          }
        }
      } catch (fallbackErr) {
        debug('[latency-ae] D1 prefix backfill skipped:', fallbackErr?.message || fallbackErr);
      }
    }
  }

  return aeRows;
}
