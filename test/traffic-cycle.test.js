import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { Miniflare } from 'miniflare';

import { initDatabase, getLatestMetrics } from '../src/database/schema.js';
import { insertServerWithPartition } from '../src/database/indexOptimization.js';
import { handleAdminAPI } from '../src/handlers/admin.js';
import { handleUpdate } from '../src/handlers/update.js';
import { generateToken } from '../src/middleware/auth.js';
import { checkExpiringServers } from '../src/services/notification.js';
import { buildAgentConfig, describeAgentConfig } from '../src/utils/agentConfig.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { clearSiteSettingsCache, saveSiteOptions } from '../src/utils/settings.js';
import {
  GB,
  checkPeriodicTrafficResets,
  ensureServerTrafficPeriod,
  resolveTrafficCycleWindow,
  validateServerTrafficResetConfig
} from '../src/utils/traffic.js';

const miniflare = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("OK"); } }',
  d1Databases: { DB: 'traffic-cycle-test-db' }
});
const db = await miniflare.getD1Database('DB');
await initDatabase(db);

after(async () => {
  await miniflare.dispose();
});

test('resolveTrafficCycleWindow: monthly 模式按自然月固定日计算，0 表示不重置', () => {
  assert.equal(resolveTrafficCycleWindow({ traffic_reset_mode: 'monthly', reset_day: 0 }), null);

  const beforeReset = resolveTrafficCycleWindow(
    { traffic_reset_mode: 'monthly', reset_day: 15 },
    { now: Date.UTC(2026, 11, 6, 10, 0, 0) }
  );
  assert.equal(beforeReset.periodStart, '2026-11-15');
  assert.equal(beforeReset.nextResetDate, '2026-12-15');
  assert.equal(beforeReset.workerManaged, false);

  const onResetDay = resolveTrafficCycleWindow(
    { traffic_reset_mode: 'monthly', reset_day: 15 },
    { now: Date.UTC(2026, 11, 15, 0, 0, 0) }
  );
  assert.equal(onResetDay.periodStart, '2026-12-15');
  assert.equal(onResetDay.nextResetDate, '2027-01-15');

  // 31 号在 2 月自动收敛到月末，3 月恢复 31 号
  const febClamped = resolveTrafficCycleWindow(
    { traffic_reset_mode: 'monthly', reset_day: 31 },
    { now: Date.UTC(2026, 2, 10, 0, 0, 0) }
  );
  assert.equal(febClamped.periodStart, '2026-02-28');
  assert.equal(febClamped.nextResetDate, '2026-03-31');
});

test('resolveTrafficCycleWindow: days 模式支持每 30 天滚动（支持过去基准日与未来到期日反推）', () => {
  // 未来到期日 2027-01-05，30 天一周期：2026-12-06 刚好是上一个周期首日（相差 -30 天）
  const fromFutureExpire = resolveTrafficCycleWindow(
    {
      traffic_reset_mode: 'days',
      traffic_reset_days: 30,
      traffic_reset_anchor: '',
      expire_date: '2027-01-05'
    },
    { now: Date.UTC(2026, 11, 6, 12, 0, 0), timezone: 'UTC' }
  );
  assert.equal(fromFutureExpire.periodStart, '2026-12-06');
  assert.equal(fromFutureExpire.nextResetDate, '2027-01-05');
  assert.equal(fromFutureExpire.anchorSource, 'expire_date');

  // 2027-01-04 仍在同一周期
  const dayBeforeExpire = resolveTrafficCycleWindow(
    {
      traffic_reset_mode: 'days',
      traffic_reset_days: 30,
      expire_date: '2027-01-05'
    },
    { now: Date.UTC(2027, 0, 4, 23, 59, 59), timezone: 'UTC' }
  );
  assert.equal(dayBeforeExpire.periodStart, '2026-12-06');
  assert.equal(dayBeforeExpire.nextResetDate, '2027-01-05');

  // 2027-01-05 零点精准进入下一 30 天周期（2027-01-05 -> 2027-02-04）
  const onExpire = resolveTrafficCycleWindow(
    {
      traffic_reset_mode: 'days',
      traffic_reset_days: 30,
      expire_date: '2027-01-05'
    },
    { now: Date.UTC(2027, 0, 5, 0, 0, 0), timezone: 'UTC' }
  );
  assert.equal(onExpire.periodStart, '2027-01-05');
  assert.equal(onExpire.nextResetDate, '2027-02-04');
});

test('resolveTrafficCycleWindow: yearly 与 billing 模式严格对齐到期日与时区', () => {
  // 年付机器：到期日 2027-05-18
  const yearlyBefore = resolveTrafficCycleWindow(
    {
      traffic_reset_mode: 'yearly',
      expire_date: '2027-05-18'
    },
    { now: Date.UTC(2026, 11, 6, 0, 0, 0), timezone: 'UTC' }
  );
  assert.equal(yearlyBefore.periodStart, '2026-05-18');
  assert.equal(yearlyBefore.nextResetDate, '2027-05-18');

  // 东八区 2027-05-18 00:30（即 UTC 2027-05-17 16:30）：在 Asia/Shanghai 已跨入新年度周期，在 UTC 尚未跨入
  const shanghaiCrossed = Date.UTC(2027, 4, 17, 16, 30, 0);
  assert.equal(
    resolveTrafficCycleWindow(
      { traffic_reset_mode: 'yearly', expire_date: '2027-05-18' },
      { now: shanghaiCrossed, timezone: 'Asia/Shanghai' }
    ).periodStart,
    '2027-05-18'
  );
  assert.equal(
    resolveTrafficCycleWindow(
      { traffic_reset_mode: 'yearly', expire_date: '2027-05-18' },
      { now: shanghaiCrossed, timezone: 'UTC' }
    ).periodStart,
    '2026-05-18'
  );

  // 季付整包流量：billing_cycle = quarter (3个月)，到期 2027-02-10
  const quarterly = resolveTrafficCycleWindow(
    {
      traffic_reset_mode: 'billing',
      billing_cycle: 'quarter',
      expire_date: '2027-02-10'
    },
    { now: Date.UTC(2026, 11, 6, 0, 0, 0), timezone: 'UTC' }
  );
  assert.equal(quarterly.periodStart, '2026-11-10');
  assert.equal(quarterly.nextResetDate, '2027-02-10');

  // 三年付整包流量：billing_cycle = three_years (36个月)，到期 2029-06-01
  const threeYears = resolveTrafficCycleWindow(
    {
      traffic_reset_mode: 'billing',
      billing_cycle: 'three_years',
      expire_date: '2029-06-01'
    },
    { now: Date.UTC(2027, 8, 1, 0, 0, 0), timezone: 'UTC' }
  );
  assert.equal(threeYears.periodStart, '2026-06-01');
  assert.equal(threeYears.nextResetDate, '2029-06-01');
});

test('validateServerTrafficResetConfig 與 buildAgentConfig 行為一致', async () => {
  assert.equal(
    validateServerTrafficResetConfig({
      traffic_reset_mode: 'days',
      traffic_reset_days: 30,
      traffic_reset_anchor: '',
      expire_date: ''
    }).valid,
    false
  );
  assert.equal(
    validateServerTrafficResetConfig({
      traffic_reset_mode: 'days',
      traffic_reset_days: 30,
      traffic_reset_anchor: '',
      expire_date: '2027-01-10'
    }).valid,
    true
  );

  // 非 monthly 模式自动向 Agent 下发 reset_day=0，避免探针按自然月误清零
  assert.equal(buildAgentConfig({ reset_day: 15, traffic_reset_mode: 'monthly' }).reset_day, 15);
  assert.equal(buildAgentConfig({ reset_day: 15, traffic_reset_mode: 'days' }).reset_day, 0);
  assert.equal(buildAgentConfig({ reset_day: 15, traffic_reset_mode: 'yearly' }).reset_day, 0);
  assert.equal(buildAgentConfig({ reset_day: 15, traffic_reset_mode: 'billing' }).reset_day, 0);

  const desc = await describeAgentConfig({ reset_day: 12, traffic_reset_mode: 'days' });
  assert.match(desc.serialized, /(?:^|&)reset_day=0(?:&|$)/);
});

test('端到端：后台保存周期配置 -> 跨周期自动下发清零 -> 屏蔽旧账期残留 -> 确认后恢复新账期累计', async () => {
  await db.prepare('DELETE FROM servers').run();
  await db.prepare('DELETE FROM metrics_history').run();
  await saveSiteOptions(db, {
    jwt_secret: 'z'.repeat(64),
    notification_timezone: 'UTC'
  });
  clearAllCaches();

  const serverId = '11111111-2222-4333-8444-555555555555';
  await insertServerWithPartition(db, { id: serverId, name: 'Rolling-30D-VPS' });

  const env = { API_SECRET: 'sec-123', DB: db };
  const sys = { password: 'hashed-password', jwt_secret: 'z'.repeat(64), notification_timezone: 'UTC' };
  const token = await generateToken(env, sys);

  // 1) 通过后台编辑为每 30 天滚动，基准日设为过去 30 天前的昨天，方便模拟跨周期
  const editRes = await handleAdminAPI(
    new Request('https://example.com/admin/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        action: 'edit',
        id: serverId,
        name: 'Rolling-30D-VPS',
        server_group: 'Default',
        region: 'HK',
        price: '10.00',
        billing_cycle: 'year',
        auto_renewal: '0',
        currency: '$',
        expire_date: '2027-11-06',
        traffic_limit: '1000',
        traffic_calc_type: 'total',
        traffic_reset_mode: 'days',
        traffic_reset_days: 30,
        traffic_reset_anchor: '2026-11-06',
        reset_day: 1,
        collect_interval: 0,
        report_interval: 60,
        wss_report_interval: 2,
        connection_mode: 'http',
        ping_mode: 'tcp'
      })
    }),
    env,
    sys,
    null,
    { waitUntil() {} }
  );
  assert.equal(editRes.status, 200);

  // 强制把库里的周期起点拨回上一周期 2026-11-06，模拟今天刚跨入新周期
  await db.prepare(`UPDATE servers SET traffic_period_start = '2026-11-06', traffic_alert_state = ? WHERE id = ?`)
    .bind(JSON.stringify({ u: 850 * GB, th: 80, lim: 1000 }), serverId)
    .run();
  clearAllCaches();

  const waitPromises = [];
  const ctx = { waitUntil(p) { waitPromises.push(p); } };

  // 2) Agent 在跨周期后的首次上报仍携带旧周期 500GB 累计值
  const report1 = await handleUpdate(
    new Request('https://example.com/update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Agent-Config-Schema': '7',
        'X-Agent-Config-Md5': 'none'
      },
      body: JSON.stringify({
        id: serverId,
        secret: 'sec-123',
        metrics: {
          cpu: 10,
          net_rx: 900 * GB,
          net_tx: 100 * GB,
          net_rx_monthly: 500 * GB,
          net_tx_monthly: 120 * GB
        }
      })
    }),
    env,
    ctx
  );
  await Promise.all(waitPromises);
  assert.equal(report1.status, 200);
  const body1 = await report1.text();
  // 响应体应同时携带 reset_day=0 与清零校正 rx_correction=0&tx_correction=0
  assert.match(body1, /reset_day=0/);
  assert.match(body1, /rx_correction=0&tx_correction=0/);

  // 落库指标中的当期流量已被屏蔽为 0，不会残留旧周期 500GB
  const latestAfterRollover = await getLatestMetrics(db, serverId);
  assert.equal(latestAfterRollover.net_rx_monthly, 0);
  assert.equal(latestAfterRollover.net_tx_monthly, 0);

  const serverRowPending = await db.prepare('SELECT * FROM servers WHERE id = ?').bind(serverId).first();
  assert.equal(serverRowPending.traffic_reset_pending, 1);
  assert.equal(serverRowPending.traffic_alert_state, null);

  // 3) Agent 应用清零后回传确认帧
  const ackRes = await handleUpdate(
    new Request('https://example.com/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: serverId,
        secret: 'sec-123',
        rx_correction: 0,
        tx_correction: 0
      })
    }),
    env,
    ctx
  );
  assert.equal(ackRes.status, 200);
  const serverRowCleared = await db.prepare('SELECT * FROM servers WHERE id = ?').bind(serverId).first();
  assert.equal(serverRowCleared.rx_correction, null);
  assert.equal(serverRowCleared.tx_correction, null);
  assert.equal(serverRowCleared.traffic_reset_pending, 0);

  // 4) 确认后新上报的 3GB 流量正常落库
  clearAllCaches();
  const report2 = await handleUpdate(
    new Request('https://example.com/update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Agent-Config-Schema': '7',
        'X-Agent-Config-Md5': report1.headers.get('X-Agent-Config-Md5')
      },
      body: JSON.stringify({
        id: serverId,
        secret: 'sec-123',
        metrics: {
          cpu: 12,
          net_rx: 903 * GB,
          net_tx: 101 * GB,
          net_rx_monthly: 3 * GB,
          net_tx_monthly: 1 * GB
        }
      })
    }),
    env,
    ctx
  );
  assert.equal(report2.status, 204);
  const latestNewCycle = await getLatestMetrics(db, serverId);
  assert.equal(latestNewCycle.net_rx_monthly, 3 * GB);
  assert.equal(latestNewCycle.net_tx_monthly, 1 * GB);
});

test('自动续费推进自然月到期日时，固定天数模式自动固化原锚点防止偏移，且定时任务支持跨期清零', async () => {
  await db.prepare('DELETE FROM servers').run();
  clearSiteSettingsCache();
  await saveSiteOptions(db, {
    jwt_secret: 'z'.repeat(64),
    notification_timezone: 'UTC',
    expire_reminder: '5'
  });
  clearAllCaches();

  const serverId = '22222222-3333-4444-8555-666666666666';
  await insertServerWithPartition(db, { id: serverId, name: 'AutoRenew-30D' });
  await db.prepare(`
    UPDATE servers
    SET expire_date = '2026-12-20',
        billing_cycle = 'month',
        auto_renewal = '1',
        traffic_reset_mode = 'days',
        traffic_reset_days = 30,
        traffic_reset_anchor = '',
        traffic_period_start = '2026-11-20'
    WHERE id = ?
  `).bind(serverId).run();
  clearAllCaches();

  // 2026-12-16 触发提前 5 天自动续费（expire_date 从 2026-12-20 推进到 2027-01-20，相差 31 天）
  await checkExpiringServers(db, { now: Date.UTC(2026, 11, 16, 12, 0, 0) });
  const afterRenew = await db.prepare('SELECT * FROM servers WHERE id = ?').bind(serverId).first();
  assert.equal(afterRenew.expire_date, '2027-01-20');
  // 原先留空的 traffic_reset_anchor 被自动固化为 2026-12-20，保证 30 天滚动周期不会因大月 31 天偏移
  assert.equal(afterRenew.traffic_reset_anchor, '2026-12-20');

  clearAllCaches();
  // 在 2026-12-19 执行周期检测：尚未到达 2026-12-20，不触发重置
  const beforeDue = await checkPeriodicTrafficResets(
    { DB: db },
    { now: Date.UTC(2026, 11, 19, 23, 0, 0) }
  );
  assert.equal(beforeDue.rolledOver, 0);

  // 在 2026-12-20 00:00 执行周期检测：精准触发跨期清零
  const onDue = await checkPeriodicTrafficResets(
    { DB: db },
    { now: Date.UTC(2026, 11, 20, 0, 0, 0) }
  );
  assert.equal(onDue.rolledOver, 1);

  const afterRollover = await db.prepare('SELECT * FROM servers WHERE id = ?').bind(serverId).first();
  assert.equal(afterRollover.traffic_period_start, '2026-12-20');
  assert.equal(afterRollover.rx_correction, 0);
  assert.equal(afterRollover.tx_correction, 0);
  assert.equal(afterRollover.traffic_reset_pending, 1);
});

test('ensureServerTrafficPeriod 对默认 monthly 服务器零查询零写入', async () => {
  let dbTouched = false;
  const fakeEnv = {
    DB: {
      prepare() {
        dbTouched = true;
        throw new Error('should not touch DB for monthly server');
      }
    }
  };
  const res = await ensureServerTrafficPeriod(fakeEnv, {
    id: 'srv-monthly',
    reset_day: 1,
    traffic_reset_mode: 'monthly'
  });
  assert.equal(dbTouched, false);
  assert.deepEqual(res, { rolledOver: false, maskPendingReset: false, periodStart: '' });
});
