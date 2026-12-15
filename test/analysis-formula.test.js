const test = require('node:test')
const assert = require('node:assert/strict')
const { generateReport, buildFacts, FORMULA_VERSION, periodLabel } = require('../analysis-formula')

function metric(key, previous, current) {
  return {
    key, previous, current,
    delta: previous != null && current != null ? current - previous : null,
    change_rate: previous ? (current - previous) / previous : null
  }
}
function baseSnapshot(overrides = {}) {
  return {
    mode: 'daily',
    period: { start: '2026-11-04', end: '2026-11-04' },
    coverage: { observed_shop_days: 1, expected_shop_days: 1, partial_period: false },
    summary: {
      count: 2, exposure: 100, visits: 20, order_coupons: 10, order_amount: 500,
      verify_coupons: 2, verify_amount: 200, new_good_reviews: 0, new_bad_reviews: 0,
      good_review_rate: 0
    },
    comparison: {
      metrics: [
        metric('exposure', 80, 100), metric('visits', 15, 20),
        metric('order_coupons', 8, 10), metric('order_amount', 400, 500),
        metric('verify_coupons', 5, 2), metric('verify_amount', 500, 200),
        metric('order_rate', 0.4, 0.5), metric('visit_rate', 0.2, 0.2),
        metric('good_reviews', 0, 0), metric('bad_reviews', 0, 0),
        metric('shop_score', 80, 75), metric('grade', '银牌', '铜牌'),
        metric('dp_star', 4.8, 4.8), metric('mt_star', 4.8, 4.6)
      ]
    },
    growth: [{ grade_name: '铜牌', score: 75 }],
    shop_metrics: {
      shop_promo_metrics: { synced_records: 1, scan_users: 0, scan_favorites: 0, scan_reviews: 0 },
      shop_call_totals: { synced_records: 1, total: 6 },
      bookings: []
    },
    recent_daily: Array.from({ length: 10 }, (_, i) => ({
      visits: i % 2 ? 20 : 2,
      order_coupons: i % 2 ? 10 : 1,
      exposure: 100
    })),
    ...overrides
  }
}

test('daily formula detects anomalies and builds structured report text', () => {
  const snapshot = baseSnapshot()
  const facts = buildFacts(snapshot)
  const keys = facts.anomalies.map(item => item.key)
  for (const key of ['orderVerifyGap', 'verifiedNoGoodReviews', 'callsHighVerifyLow', 'ordersNoScan', 'scoreDrop', 'gradeChanged', 'decline_verify_coupons', 'volatility']) {
    assert.ok(keys.includes(key), `missing anomaly ${key}`)
  }
  const text = generateReport(snapshot)
  assert.match(text, /^老板，上面是/)
  assert.match(text, /日报/)
  assert.match(text, /经营评分 75 分/)
  assert.match(text, /需要重点关注/)
  assert.match(text, /下单券数 10 张、核销券数 2 张/)
  assert.match(text, /没有新增好评/)
  assert.match(text, /虚拟话单 6 条/)
  assert.match(text, /扫码数据为 0/)
  assert.match(text, /门店等级由上期银牌变为铜牌/)
  assert.match(text, /波动偏大/)
  assert.match(text, /辛苦门店小伙伴啦/)
})

test('positive daily formula highlights strengths and keeps the review target', () => {
  const snapshot = baseSnapshot({
    summary: {
      count: 2, exposure: 120, visits: 30, order_coupons: 12, order_amount: 600,
      verify_coupons: 10, verify_amount: 500, new_good_reviews: 4, new_bad_reviews: 0,
      good_review_rate: 0.4
    },
    comparison: {
      metrics: [
        metric('exposure', 100, 120), metric('visits', 20, 30),
        metric('order_coupons', 10, 12), metric('order_amount', 500, 600),
        metric('verify_coupons', 8, 10), metric('verify_amount', 400, 500),
        metric('order_rate', 0.4, 0.4), metric('visit_rate', 0.2, 0.2),
        metric('good_reviews', 2, 4), metric('bad_reviews', 0, 0),
        metric('shop_score', 70, 72), metric('grade', '金牌', '金牌'),
        metric('dp_star', 4.9, 4.9), metric('mt_star', 4.8, 4.8)
      ]
    },
    growth: [{ grade_name: '金牌', score: 72 }],
    shop_metrics: {
      shop_promo_metrics: { synced_records: 1, scan_users: 20, scan_favorites: 5, scan_reviews: 1 },
      shop_call_totals: { synced_records: 1, total: 1 },
      bookings: []
    },
    recent_daily: Array.from({ length: 30 }, () => ({ visits: 30, order_coupons: 12, exposure: 120 }))
  })
  assert.equal(buildFacts(snapshot).anomalies.length, 0)
  const text = generateReport(snapshot)
  assert.match(text, /访问人数 30 人，较上期增加 10 人/)
  assert.match(text, /经营评分 72 分/)
  assert.match(text, /门店等级保持金牌/)
  assert.match(text, /本期没有新增差评/)
  assert.match(text, /今天咱们重点继续做好评引导/)
  assert.match(text, /辛苦前台小伙伴啦/)
})

test('weekly and monthly formulas include targets and pick the higher growth comparison', () => {
  const weekly = baseSnapshot({
    mode: 'weekly',
    period: { start: '2026-11-02', end: '2026-11-08' },
    coverage: { observed_shop_days: 1, expected_shop_days: 7, partial_period: false }
  })
  const weeklyText = generateReport(weekly)
  assert.match(weeklyText, /周报/)
  assert.match(weeklyText, /本周周目标重点抓/)
  assert.match(weeklyText, /扫码量/)
  assert.match(weeklyText, /好评率/)
  assert.match(weeklyText, /收藏打卡/)
  assert.match(weeklyText, /曝光渠道/)
  assert.match(weeklyText, /注：当前周期已同步 1\/7 天/)

  const monthlyBase = {
    mode: 'monthly',
    period: { start: '2026-11-01', end: '2026-11-30' },
    coverage: { observed_shop_days: 30, expected_shop_days: 30, partial_period: false }
  }
  const yearAgoWins = baseSnapshot({
    ...monthlyBase,
    comparison: { metrics: [metric('exposure', 100, 101), metric('order_coupons', 10, 10), metric('order_amount', 500, 510)] },
    year_ago_comparison: { metrics: [metric('exposure', 100, 150), metric('order_coupons', 10, 15), metric('order_amount', 500, 750)] }
  })
  const yoyText = generateReport(yearAgoWins)
  assert.match(yoyText, /咱们 11 月份的月报/)
  assert.match(yoyText, /和去年同月相比/)
  assert.match(yoyText, /下月运营计划/)
  assert.match(yoyText, /12 月份需要门店配合完成的运营目标/)
  assert.match(yoyText, /美团点评星级/)
  assert.match(yoyText, /扫码.*收藏打卡/)
  assert.match(yoyText, /好评/)

  const recentWins = baseSnapshot({
    ...monthlyBase,
    comparison: { metrics: [metric('exposure', 100, 130), metric('order_coupons', 10, 13), metric('order_amount', 500, 650)] },
    year_ago_comparison: { metrics: [metric('exposure', 100, 101), metric('order_coupons', 10, 10), metric('order_amount', 500, 500)] }
  })
  assert.match(generateReport(recentWins), /和上月相比/)
})

test('empty data, period labels and formula version stay stable', () => {
  assert.equal(FORMULA_VERSION, '经营公式 v1')
  assert.equal(periodLabel({ mode: 'monthly', period: { start: '2026-03-01', end: '2026-03-31' } }), '咱们 3 月份的月报')
  assert.match(generateReport(baseSnapshot({ summary: { count: 0 } })), /暂无已同步经营数据/)
})
