import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLatencyAnalyticsDataPoint,
  buildLatencyAnalyticsSql,
  normalizeLatencyAnalyticsRows,
  queryExtendedLatencyHistory,
  resolveLatencyAnalyticsConfig,
  writeLatencyAnalyticsPoint
} from '../src/utils/latencyAnalytics.js';

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

test('data point encodes ping/loss with -1 missing and -2 disabled', () => {
  const point = buildLatencyAnalyticsDataPoint('srv-1', {
    ping_ct: 23.456, ping_cu: null, ping_cm: false, loss_ct: 5, loss_cu: undefined, loss_cm: 'false'
  }, NOW);
  assert.deepEqual(point.indexes, ['srv-1']);
  assert.deepEqual(point.blobs, ['v1', 'srv-1']);
  assert.equal(point.doubles.length, 17);
  assert.equal(point.doubles[0], 23.46);
  assert.equal(point.doubles[1], -1);
  assert.equal(point.doubles[2], -2);
  assert.equal(point.doubles[8], 5);
  assert.equal(point.doubles[9], -1);
  assert.equal(point.doubles[10], -2);
  assert.equal(point.doubles[16], NOW);
});

test('data point is skipped without probes or with unsafe ids', () => {
  assert.equal(buildLatencyAnalyticsDataPoint('srv-1', { cpu: 1 }, NOW), null);
  assert.equal(buildLatencyAnalyticsDataPoint("a'b", { ping_ct: 1 }, NOW), null);
  assert.equal(buildLatencyAnalyticsDataPoint('x'.repeat(65), { ping_ct: 1 }, NOW), null);
});

test('write is a no-op without binding and writes once when bound', () => {
  assert.equal(writeLatencyAnalyticsPoint({}, 's', { ping_ct: 1 }, NOW).reason, 'not_bound');
  const calls = [];
  const env = { LATENCY_AE: { writeDataPoint: p => calls.push(p) } };
  assert.equal(writeLatencyAnalyticsPoint(env, 's', { ping_ct: 10 }, NOW).written, true);
  assert.equal(calls.length, 1);
});

test('config resolves credentials from settings then env', () => {
  assert.equal(resolveLatencyAnalyticsConfig({}, {}).queryReady, false);
  const cfg = resolveLatencyAnalyticsConfig({ AE_DATASET: 'my-ds' }, { cloudflare_account_id: 'acc', cloudflare_token: 'tok' });
  assert.equal(cfg.queryReady, true);
  assert.equal(cfg.dataset, 'my-ds');
  assert.equal(resolveLatencyAnalyticsConfig({ AE_DATASET: 'bad name!' }, { cloudflare_account_id: 'a', cloudflare_token: 't' }).queryReady, false);
});

test('SQL is parameter-safe and quotes dataset names', () => {
  const sql = buildLatencyAnalyticsSql({ dataset: 'cfsm_latency', serverId: 'srv-1', startMs: NOW - 3600e3, endMs: NOW, bucketMs: 60000, hours: 720 });
  assert.match(sql, /FROM cfsm_latency/);
  assert.match(sql, /index1 = 'srv-1'/);
  assert.match(sql, /double1 > 0/);
  assert.match(sql, /max\(double9\) AS loss_ct/);
  assert.match(sql, /FORMAT JSON/);
  assert.match(buildLatencyAnalyticsSql({ dataset: 'my-ds', serverId: 's', startMs: 0, endMs: 1000, bucketMs: 60000, hours: 1 }), /FROM "my-ds"/);
  assert.throws(() => buildLatencyAnalyticsSql({ serverId: "x' OR 1=1 --", startMs: 0, endMs: 1000, bucketMs: 60000, hours: 1 }));
});

test('rows decode sentinels', () => {
  const rows = normalizeLatencyAnalyticsRows([
    { bucket_sec: 200, ping_ct: 12.4, ping_cu: -1, ping_cm: -2, loss_ct: 3, loss_cu: -1, loss_cm: -2 },
    { bucket_sec: 100, ping_ct: 5 }
  ]);
  assert.equal(rows[0].timestamp, 100000);
  assert.equal(rows[1].ping_ct, 12);
  assert.equal(rows[1].ping_cu, null);
  assert.equal(rows[1].ping_cm, false);
  assert.equal(rows[1].loss_ct, 3);
  assert.equal(rows[1].loss_cm, false);
});

test('extended query requires credentials, calls SQL API and handles auth failure', async () => {
  await assert.rejects(
    queryExtendedLatencyHistory({ env: {}, sys: {}, serverId: 's', hours: 720, now: NOW }),
    e => e.code === 'LATENCY_AE_AUTH_REQUIRED'
  );
  const sys = { cloudflare_account_id: 'acc', cloudflare_token: 'tok' };
  let seen;
  const rows = await queryExtendedLatencyHistory({
    env: {}, sys, serverId: 'srv-1', hours: 720, now: NOW,
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ data: [{ bucket_sec: NOW / 1000 - 600, ping_ct: 20, loss_ct: 0 }] }), { status: 200 });
    }
  });
  assert.match(seen.url, /accounts\/acc\/analytics_engine\/sql$/);
  assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ping_ct, 20);
  await assert.rejects(
    queryExtendedLatencyHistory({ env: {}, sys, serverId: 's', hours: 720, now: NOW, fetchImpl: async () => new Response('no', { status: 403 }) }),
    e => e.code === 'LATENCY_AE_AUTH_FAILED'
  );
});

test('extended query backfills missing prefix from D1 rows', async () => {
  const sys = { cloudflare_account_id: 'acc', cloudflare_token: 'tok' };
  const aeTs = NOW - 24 * 3600e3;
  const rows = await queryExtendedLatencyHistory({
    env: {}, sys, serverId: 's', hours: 720, now: NOW,
    fetchImpl: async () => new Response(JSON.stringify({ data: [{ bucket_sec: aeTs / 1000, ping_ct: 9 }] }), { status: 200 }),
    d1FallbackLoader: async () => [{ timestamp: NOW - 3 * 24 * 3600e3, ping_ct: 11, cpu: 50 }]
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ping_ct, 11);
  assert.equal('cpu' in rows[0], false);
});
