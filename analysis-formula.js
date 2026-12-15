// 经营报告公式：根据本地经营数据快照生成日报、周报、月报话术，不调用任何外部服务。
const FORMULA_VERSION = '经营公式 v1'
const MODE_LABEL = { daily: '日报', weekly: '周报', monthly: '月报' }

const num = value => {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
const fmtNum = value => {
  const n = num(value)
  return n == null ? '--' : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}
const fmtMoney = value => {
  const n = num(value)
  return n == null ? '--' : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' 元'
}
const pct = (value, digits = 1) => {
  const n = num(value)
  return n == null ? '--' : (n * 100).toFixed(digits) + '%'
}
const unique = list => [...new Set(list.filter(Boolean))]

function metricMap(comparison) {
  const map = {}
  for (const item of comparison?.metrics || []) if (item?.key) map[item.key] = item
  return map
}

function describeChange(metric, label, unit = '', { rate = false } = {}) {
  if (!metric) return null
  const before = num(metric.previous), after = num(metric.current)
  if (before == null || after == null) return null
  if (rate) {
    const diff = (after - before) * 100
    if (Math.abs(diff) < 0.05) return `${label}与上期基本持平（${pct(after)}）`
    return `${label} ${pct(after)}，较上期${diff > 0 ? '提升' : '下降'} ${Math.abs(diff).toFixed(1)} 个百分点`
  }
  const diff = after - before
  if (Math.abs(diff) < 1e-9) return `${label}与上期持平（${fmtNum(after)}${unit}）`
  const rateText = before !== 0 ? `（${diff > 0 ? '+' : ''}${(diff / Math.abs(before) * 100).toFixed(1)}%）` : ''
  return `${label} ${fmtNum(after)}${unit}，较上期${diff > 0 ? '增加' : '减少'} ${fmtNum(Math.abs(diff))}${unit}${rateText}`
}

const POSITIVE_KEYS = [
  ['visits', '访问人数', ' 人'],
  ['exposure', '曝光人数', ' 人'],
  ['order_coupons', '下单券数', ' 张'],
  ['order_amount', '下单金额', ' 元'],
  ['verify_coupons', '核销券数', ' 张'],
  ['verify_amount', '核销金额', ' 元'],
  ['good_reviews', '新增好评', ' 条'],
  ['new_buy_uv', '新客下单人数', ' 人'],
  ['old_buy_uv', '老客下单人数', ' 人'],
  ['promo_pay_orders', '优惠码支付订单', ' 单'],
  ['promo_scan_favorites', '扫码收藏', ' 次']
]

function positiveChanges(facts, limit = 3) {
  const items = []
  for (const [key, label, unit] of POSITIVE_KEYS) {
    const metric = facts.metrics[key]
    if (!metric) continue
    const before = num(metric.previous), after = num(metric.current)
    if (before == null || after == null) continue
    const delta = after - before
    if (delta <= 0) continue
    if (before > 0) {
      const relative = delta / Math.abs(before)
      if (relative < 0.05) continue
    } else if (key === 'good_reviews' && delta < 1) continue
    items.push({
      key, label, unit, before, after, delta,
      relative: before > 0 ? delta / Math.abs(before) : 1,
      sentence: describeChange(metric, label, unit)
    })
  }
  items.sort((a, b) => b.relative - a.relative)
  return items.slice(0, limit)
}

function shanghaiToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}
function addDays(value, days) {
  const d = new Date(value + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
function periodLabel(snapshot) {
  const p = snapshot?.period || {}, mode = snapshot?.mode
  if (mode === 'daily') {
    const today = shanghaiToday()
    return p.start === p.end && p.end === addDays(today, -1) ? '昨天的日报' : `${p.start || ''} 的日报`
  }
  if (mode === 'weekly') {
    const today = shanghaiToday()
    const day = new Date(today + 'T00:00:00Z').getUTCDay()
    const mondayOffset = (day + 6) % 7
    const lastSunday = addDays(today, -(mondayOffset + 1))
    const lastMonday = addDays(lastSunday, -6)
    return p.start === lastMonday && p.end === lastSunday ? '上周的周报' : `${p.start || ''} 至 ${p.end || ''} 的周报`
  }
  if (mode === 'monthly') {
    const month = parseInt(String(p.start || p.end || '').slice(5, 7), 10)
    return Number.isFinite(month) ? `咱们 ${month} 月份的月报` : '本月的月报'
  }
  return MODE_LABEL[mode] || '本期报告'
}
function greeting(snapshot) {
  return `老板，上面是${periodLabel(snapshot)}，请查收`
}
function nextMonthLabel(snapshot) {
  const end = String(snapshot?.period?.end || snapshot?.period?.start || '')
  const match = end.match(/^(\d{4})-(\d{2})/)
  if (!match) return '下月'
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]), 1))
  return `${d.getUTCMonth() + 1} 月份`
}
const periodWord = mode => mode === 'weekly' ? '上周' : mode === 'monthly' ? '本月' : '本期'

function summaryStatus(snapshot) {
  const s = snapshot?.summary || {}, parts = []
  if (num(s.exposure) != null) parts.push(`曝光 ${fmtNum(s.exposure)} 人`)
  if (num(s.visits) != null) parts.push(`访问 ${fmtNum(s.visits)} 人`)
  if (num(s.order_coupons) != null) parts.push(`下单券数 ${fmtNum(s.order_coupons)} 张`)
  if (num(s.order_amount) != null) parts.push(`下单金额 ${fmtMoney(s.order_amount)}`)
  if (num(s.verify_coupons) != null) parts.push(`核销券数 ${fmtNum(s.verify_coupons)} 张`)
  return parts.length ? `${periodWord(snapshot?.mode)}${parts.join('、')}` : `${periodWord(snapshot?.mode)}经营数据已同步`
}

function coverageCaveat(snapshot) {
  const c = snapshot?.coverage
  if (!c || !(c.observed_shop_days < c.expected_shop_days || c.partial_period)) return ''
  const bits = []
  if (c.observed_shop_days < c.expected_shop_days) bits.push(`当前周期已同步 ${c.observed_shop_days}/${c.expected_shop_days} 天`)
  if (c.partial_period) bits.push('当前周期尚未结束')
  return `注：${bits.join('，')}，以上结论仅基于已同步数据。`
}

function volatility(snapshot) {
  const series = Array.isArray(snapshot?.recent_daily) && snapshot.recent_daily.length
    ? snapshot.recent_daily
    : Array.isArray(snapshot?.trend) ? snapshot.trend : []
  if (series.length < 4) return null
  const spanLabel = Array.isArray(snapshot?.recent_daily) && snapshot.recent_daily.length ? '近30天' : '近期'
  let best = null
  for (const [key, label] of [['visits', '访问人数'], ['order_coupons', '下单券数'], ['exposure', '曝光人数']]) {
    const values = series.map(item => num(item?.[key])).filter(v => v != null)
    if (values.length < 4) continue
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    if (!(mean > 0)) continue
    const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
    const cv = Math.sqrt(variance) / mean
    if (cv >= 0.4 && (!best || cv > best.cv)) best = { key, label, cv, min: Math.min(...values), max: Math.max(...values), count: values.length, spanLabel }
  }
  return best
}

function detectAnomalies(snapshot, facts) {
  const s = snapshot?.summary || {}, m = facts.metrics, list = []
  const orderCoupons = facts.orderCoupons, verifyCoupons = facts.verifyCoupons

  if (orderCoupons > 0 && verifyCoupons != null && orderCoupons > verifyCoupons) {
    const ratio = verifyCoupons / orderCoupons, gap = orderCoupons - verifyCoupons
    if (ratio < 0.7 || gap >= 10) list.push({
      key: 'orderVerifyGap', priority: 10,
      text: `下单券数 ${fmtNum(orderCoupons)} 张、核销券数 ${fmtNum(verifyCoupons)} 张，核销/下单约 ${pct(ratio)}，核销进度偏慢`,
      action: '提醒顾客到店后及时核销，尽量把核销跟进到位'
    })
  }
  if (verifyCoupons > 0 && facts.goodReviews != null && facts.goodReviews === 0) list.push({
    key: 'verifiedNoGoodReviews', priority: 20,
    text: `本期核销 ${fmtNum(verifyCoupons)} 张券，但没有新增好评`,
    action: '辛苦前台在客人到店时多引导好评，尽量做到 3 张图片 + 15 字以上'
  })
  const calls = facts.calls
  if (calls != null && calls >= 3 && verifyCoupons != null && verifyCoupons < calls) list.push({
    key: 'callsHighVerifyLow', priority: 40,
    text: `虚拟话单 ${fmtNum(calls)} 条、核销券数 ${fmtNum(verifyCoupons)} 张，电话线索到店转化还有提升空间`,
    action: '及时回访跟进虚拟电话线索，尽量引导到店核销'
  })
  const promo = facts.promo
  if (promo && (promo.synced_records == null || promo.synced_records > 0) && orderCoupons > 0) {
    const scanValues = [promo.scan_users, promo.scan_favorites, promo.scan_reviews].map(num)
    const knownScans = scanValues.filter(v => v != null)
    if (knownScans.length && knownScans.every(v => v === 0)) list.push({
      key: 'ordersNoScan', priority: 35,
      text: `本期有 ${fmtNum(orderCoupons)} 张下单券，但扫码数据为 0`,
      action: '客人到店时顺便引导扫码、收藏和打卡，提升门店平台热度'
    })
    else if (num(promo.scan_users) > 0 && num(promo.scan_favorites) === 0) facts.scanFavoriteZero = true
  }
  const scoreMetric = m.shop_score
  if (scoreMetric && num(scoreMetric.previous) != null && num(scoreMetric.current) != null && num(scoreMetric.current) < num(scoreMetric.previous) - 0.05) {
    list.push({
      key: 'scoreDrop', priority: 30,
      text: `经营评分 ${fmtNum(scoreMetric.current)} 分，较上期下降 ${fmtNum(num(scoreMetric.previous) - num(scoreMetric.current))} 分`,
      action: '重点看看经营评分里还能提分的项目，把能补的分数补上'
    })
  }
  if (facts.grade && facts.prevGrade && facts.grade !== facts.prevGrade) list.push({
    key: 'gradeChanged', priority: 30,
    text: `门店等级由上期${facts.prevGrade}变为${facts.grade}`,
    action: '关注等级变化，保持日常经营和好评、核销节奏'
  })
  if (facts.badReviews != null && facts.badReviews > 0) list.push({
    key: 'badReviews', priority: 45,
    text: `本期新增差评 ${fmtNum(facts.badReviews)} 条`,
    action: '及时回复差评并跟进顾客体验，尽量避免差评影响门店评分'
  })
  if (facts.goodReviewRate != null && facts.goodReviewRate > 0 && facts.goodReviewRate < 0.1 && verifyCoupons > 0) list.push({
    key: 'lowGoodReviewRate', priority: 55,
    text: `好评率约 ${pct(facts.goodReviewRate)}（好评 / 核销券数），还有提升空间`,
    action: '继续引导顾客好评，尽量带 3 张图片 + 15 字以上'
  })

  const orderRate = m.order_rate
  const orderCur = num(orderRate?.current), orderPrev = num(orderRate?.previous)
  if (orderCur != null && (orderCur < 0.1 || (orderPrev != null && orderPrev > 0 && (orderPrev - orderCur) >= 0.02))) {
    list.push({
      key: 'orderRate', priority: 15,
      text: `访问→下单转化率 ${pct(orderCur)}${orderPrev != null ? `（上期 ${pct(orderPrev)}）` : ''}，访问 ${fmtNum(s.visits)} 人、下单券数 ${fmtNum(orderCoupons)} 张`,
      action: '提升顾客体验和服务质量，优化门店页面和券品信息，有条件的可以加顾客微信做老客维护'
    })
  }
  const visitRate = m.visit_rate
  const visitCur = num(visitRate?.current), visitPrev = num(visitRate?.previous)
  if (visitCur != null && (visitCur < 0.1 || (visitPrev != null && visitPrev > 0 && (visitPrev - visitCur) >= 0.02))) {
    list.push({
      key: 'visitRate', priority: 16,
      text: `曝光→访问转化率 ${pct(visitCur)}${visitPrev != null ? `（上期 ${pct(visitPrev)}）` : ''}，曝光 ${fmtNum(s.exposure)} 人、访问 ${fmtNum(s.visits)} 人`,
      action: '优化门店展示和曝光渠道，把曝光到访问的转化提上来'
    })
  }

  const declineKeys = [['exposure', '曝光人数', ' 人'], ['visits', '访问人数', ' 人'], ['order_coupons', '下单券数', ' 张'], ['verify_coupons', '核销券数', ' 张']]
  for (const [key, label, unit] of declineKeys) {
    const metric = m[key], before = num(metric?.previous), after = num(metric?.current)
    if (before == null || after == null || before <= 0 || after >= before) continue
    const drop = (before - after) / before
    if (drop < 0.1) continue
    const action = key === 'exposure' || key === 'visits'
      ? '检查并调整曝光渠道和门店展示，先把曝光和访问提上来'
      : key === 'verify_coupons'
        ? '提醒到店顾客及时核销，关注核销转化'
        : '检查券品和门店页面展示，加强老客回访和下单引导'
    list.push({
      key: `decline_${key}`, priority: 25,
      text: `${label} ${fmtNum(after)}${unit}，较上期下降 ${fmtNum(before - after)}${unit}（${(drop * 100).toFixed(1)}%）`,
      action
    })
  }

  const vol = volatility(snapshot)
  if (vol) list.push({
    key: 'volatility', priority: 50,
    text: `${vol.spanLabel}${vol.label}波动偏大（最低 ${fmtNum(vol.min)}，最高 ${fmtNum(vol.max)}）`,
    action: '关注流量和下单的稳定性，及时调整曝光渠道和门店活动'
  })

  list.sort((a, b) => a.priority - b.priority)
  return list
}

function scoreSentence(facts) {
  if (facts.score == null) return null
  const score = fmtNum(facts.score)
  if (facts.prevScore != null && facts.score > facts.prevScore + 0.05) {
    return `经营评分 ${score} 分，较上期提升 ${fmtNum(facts.score - facts.prevScore)} 分，可以继续看看还有哪些评分项能再提一提。`
  }
  if (facts.prevScore != null && facts.score < facts.prevScore - 0.05) {
    return `经营评分 ${score} 分，建议重点看看哪些评分项还能补上来。`
  }
  return `经营评分 ${score} 分，可以继续看看还有哪些评分项能再提一提。`
}

function starSentence(facts) {
  const describe = (star, prev) => {
    if (star == null) return null
    if (prev != null && Math.abs(star - prev) >= 0.05) return `星级 ${fmtNum(star)}（较上期${star > prev ? '提升' : '下降'} ${fmtNum(Math.abs(star - prev))}）`
    return `星级 ${fmtNum(star)}`
  }
  const parts = []
  if (facts.dpStar != null) parts.push('点评' + describe(facts.dpStar, facts.dpStarPrev))
  if (facts.mtStar != null) parts.push('美团' + describe(facts.mtStar, facts.mtStarPrev))
  if (!parts.length) return ''
  const high = parts.length > 0 && (facts.dpStar == null || facts.dpStar >= 4.7) && (facts.mtStar == null || facts.mtStar >= 4.7)
  return `${parts.join('、')}${high ? '，星级保持得不错' : ''}。`
}

function buildHighlights(snapshot, facts, limit = 3) {
  const parts = []
  const positives = positiveChanges(facts, limit)
  for (const item of positives) if (item.sentence) parts.push(item.sentence + '。')
  if (facts.grade && facts.prevGrade && facts.grade === facts.prevGrade) parts.push(`门店等级保持${facts.grade}。`)
  else if (facts.grade && !facts.prevGrade) parts.push(`门店等级${facts.grade}。`)
  const stars = starSentence(facts)
  if (stars) parts.push(stars)
  if (facts.goodReviews != null && facts.goodReviews > 0 && !positives.some(item => item.key === 'good_reviews')) {
    parts.push(`本期新增好评 ${fmtNum(facts.goodReviews)} 条。`)
  }
  if (facts.badReviews === 0) parts.push('本期没有新增差评。')
  return parts
}

function buildFacts(snapshot) {
  const summary = snapshot?.summary || {}
  const metrics = metricMap(snapshot?.comparison)
  const growth = Array.isArray(snapshot?.growth) ? snapshot.growth : []
  const latestGrowth = growth[0] || null
  const shopMetrics = snapshot?.shop_metrics || {}
  const promo = shopMetrics.shop_promo_metrics || {}
  const orderCoupons = summary.order_coupons ?? metrics.order_coupons?.current ?? null
  const verifyCoupons = summary.verify_coupons ?? metrics.verify_coupons?.current ?? null
  const goodReviews = summary.new_good_reviews != null ? summary.new_good_reviews : (metrics.good_reviews?.current ?? null)
  const goodReviewRate = summary.good_review_rate != null
    ? summary.good_review_rate
    : (goodReviews != null && verifyCoupons > 0 ? goodReviews / verifyCoupons : null)
  const badReviews = summary.new_bad_reviews != null ? summary.new_bad_reviews : (metrics.bad_reviews?.current ?? null)
  const score = metrics.shop_score?.current != null ? metrics.shop_score.current : latestGrowth?.score ?? null
  const prevScore = metrics.shop_score?.previous != null ? metrics.shop_score.previous : null
  const grade = metrics.grade?.current ?? latestGrowth?.grade_name ?? null
  const prevGrade = metrics.grade?.previous ?? null
  const cleanText = value => value != null && String(value).trim() ? String(value).trim() : null
  const facts = {
    summary, metrics, growth, latestGrowth, shopMetrics, promo,
    orderCoupons, verifyCoupons, goodReviews, goodReviewRate, badReviews,
    score: num(score), prevScore: num(prevScore),
    grade: cleanText(grade), prevGrade: cleanText(prevGrade),
    dpStar: num(metrics.dp_star?.current ?? null), mtStar: num(metrics.mt_star?.current ?? null),
    dpStarPrev: num(metrics.dp_star?.previous ?? null), mtStarPrev: num(metrics.mt_star?.previous ?? null),
    scan: num(promo.scan_users), favorites: num(promo.scan_favorites), scanReviews: num(promo.scan_reviews),
    calls: num(shopMetrics.shop_call_totals?.total),
    scanFavoriteZero: false
  }
  facts.anomalies = detectAnomalies(snapshot, facts)
  facts.chosenComparison = chooseMonthlyComparison(snapshot)
  return facts
}

function growthScore(comparison) {
  const map = metricMap(comparison)
  const keys = ['exposure', 'visits', 'order_coupons', 'order_amount', 'verify_coupons', 'verify_amount', 'good_reviews']
  let total = 0, count = 0
  for (const key of keys) {
    const metric = map[key], before = num(metric?.previous), after = num(metric?.current)
    if (before == null || after == null || before <= 0) continue
    total += (after - before) / before
    count += 1
  }
  return count ? total / count : null
}
function chooseMonthlyComparison(snapshot) {
  const mom = snapshot?.comparison ? { type: 'mom', comparison: snapshot.comparison, score: growthScore(snapshot.comparison) } : null
  const yoy = snapshot?.year_ago_comparison ? { type: 'yoy', comparison: snapshot.year_ago_comparison, score: growthScore(snapshot.year_ago_comparison) } : null
  if (mom && yoy) {
    if (yoy.score != null && (mom.score == null || yoy.score > mom.score)) return yoy
    return mom
  }
  return yoy || mom
}

function comparisonSentences(comparison, limit = 4) {
  const map = metricMap(comparison)
  const keys = [
    ['exposure', '曝光人数', ' 人'], ['visits', '访问人数', ' 人'], ['order_coupons', '下单券数', ' 张'],
    ['order_amount', '下单金额', ' 元'], ['verify_coupons', '核销券数', ' 张'], ['verify_amount', '核销金额', ' 元'],
    ['good_reviews', '新增好评', ' 条'], ['bad_reviews', '新增差评', ' 条']
  ]
  const all = []
  for (const [key, label, unit] of keys) {
    const sentence = describeChange(map[key], label, unit)
    if (sentence) all.push({ changed: !sentence.includes('持平'), sentence: sentence + '。' })
  }
  const changed = all.filter(item => item.changed)
  return (changed.length ? changed : all).slice(0, limit).map(item => item.sentence)
}

function dailyParagraphs(snapshot, facts) {
  const anomalies = facts.anomalies
  const highlights = buildHighlights(snapshot, facts, 2)
  const greetingText = greeting(snapshot) + '～'
  const positiveParts = highlights.length ? highlights.slice() : [summaryStatus(snapshot) + '。']
  const score = scoreSentence(facts)
  if (score) positiveParts.push(score)
  positiveParts.push('辛苦前台小伙伴啦，做得不错，继续保持[强]。')
  const focusParts = []
  if (anomalies.length) {
    const shown = anomalies
    focusParts.push('需要重点关注：' + shown.map(item => item.text).join('；') + '。')
    focusParts.push('这些问题可能会影响门店权重，后续尽量避免。')
    const actions = unique(shown.map(item => item.action))
    focusParts.push('今天咱们重点：' + actions.join('；') + '。')
  } else {
    focusParts.push('今天咱们重点继续做好评引导（建议 3 张图片 + 15 字以上），有客人到店也引导扫码、收藏和打卡，保持门店热度。')
  }
  if (facts.scanFavoriteZero && !focusParts.some(part => part.includes('收藏'))) {
    focusParts.push('客人扫码后也提醒一下收藏和打卡，增加门店平台热度。')
  }
  focusParts.push('辛苦门店小伙伴啦，感谢配合！')
  return [greetingText, positiveParts.join(''), focusParts.join('')]
}

function weeklyParagraphs(snapshot, facts) {
  const anomalies = facts.anomalies
  const highlights = buildHighlights(snapshot, facts, 3)
  const greetingText = greeting(snapshot) + '～'
  const issueParts = []
  if (anomalies.length) {
    const shown = anomalies
    issueParts.push('上周需要关注：' + shown.map(item => `${item.text}，${item.action}`).join('；') + '。')
  } else {
    issueParts.push('上周整体数据比较平稳，没有特别突出的异常项。')
  }
  const positiveParts = highlights.length ? highlights.slice() : [summaryStatus(snapshot) + '。']
  positiveParts.push('本周我们会重点给咱调整/更换曝光渠道，帮助把曝光提上来，也会持续关注门店数据变化。')
  const scan = facts.scan, fav = facts.favorites, rate = facts.goodReviewRate
  const targets = [
    `扫码量${scan != null ? `（上周扫码 ${fmtNum(scan)} 人）` : ''}`,
    `好评率${rate != null ? `（上周约 ${pct(rate)}）` : ''}`,
    `收藏打卡${fav != null ? `（上周扫码收藏 ${fmtNum(fav)} 次）` : ''}`
  ]
  positiveParts.push(`本周周目标重点抓：${targets.join('、')}，辛苦前台小姐姐/小伙伴协助配合啦，超级优秀，感谢！`)
  return [greetingText, issueParts.join(''), positiveParts.join('')]
}

function monthlyParagraphs(snapshot, facts) {
  const anomalies = facts.anomalies
  const highlights = buildHighlights(snapshot, facts, 4)
  const greetingText = greeting(snapshot) + '～'
  const summaryParts = highlights.length ? highlights.slice() : [summaryStatus(snapshot) + '。']
  if (anomalies.length) {
    const shown = anomalies
    summaryParts.push('本月需要关注：' + shown.map(item => item.text).join('；') + '。')
    summaryParts.push('改进方向：' + unique(shown.map(item => item.action)).join('；') + '。')
  }
  const compareParts = []
  const chosen = facts.chosenComparison
  if (chosen?.comparison) {
    const label = chosen.type === 'yoy' ? '和去年同月相比' : '和上月相比'
    const sentences = comparisonSentences(chosen.comparison, 4)
    if (sentences.length) compareParts.push(`${label}，${sentences.join('')}`)
    else compareParts.push(`${label}暂无可对比的上期数据。`)
  }
  if (chosen?.score != null) {
    const direction = chosen.score > 0.03 ? '整体呈增长趋势' : chosen.score < -0.03 ? '部分指标有所回落' : '整体数据比较平稳'
    compareParts.push(`综合看，本月数据${direction}。`)
  }
  const nextMonth = nextMonthLabel(snapshot)
  const plan = []
  if (anomalies.some(item => ['orderRate', 'decline_order_coupons', 'orderVerifyGap'].includes(item.key))) plan.push('重点优化下单转化和券品展示，关注客人进店后在哪一步流失')
  if (anomalies.some(item => ['decline_exposure', 'decline_visits', 'volatility', 'visitRate'].includes(item.key))) plan.push('调整曝光渠道和门店展示，保持流量稳定')
  if (anomalies.some(item => ['verifiedNoGoodReviews', 'lowGoodReviewRate', 'badReviews'].includes(item.key)) || facts.goodReviews === 0) plan.push('持续做好好评引导（3 张图片 + 15 字以上）')
  if (anomalies.some(item => item.key === 'ordersNoScan') || facts.scanFavoriteZero || facts.scan === 0) plan.push('加强扫码、收藏和打卡引导')
  if (!plan.length) plan.push('持续做好曝光、下单转化和口碑维护')
  const starBits = []
  if (facts.dpStar != null) starBits.push(`点评星级 ${fmtNum(facts.dpStar)}`)
  if (facts.mtStar != null) starBits.push(`美团星级 ${fmtNum(facts.mtStar)}`)
  const targets = [
    `美团点评星级${starBits.length ? `（${starBits.join('、')}）` : ''}`,
    `扫码${facts.scan != null ? `（本月扫码 ${fmtNum(facts.scan)} 人）` : ''}`,
    `收藏打卡${facts.favorites != null ? `（本月扫码收藏 ${fmtNum(facts.favorites)} 次）` : ''}`,
    `好评${facts.goodReviews != null ? `（本月新增好评 ${fmtNum(facts.goodReviews)} 条${facts.goodReviewRate != null ? `，好评率 ${pct(facts.goodReviewRate)}` : ''}）` : ''}`
  ]
  const planParts = [
    `下月运营计划：${unique(plan).join('；')}。`,
    `${nextMonth}需要门店配合完成的运营目标：${targets.join('、')}。希望在 ${nextMonth} 我们双方共同努力，让数据再接再厉；期间有任何问题您随时找我，我来给咱提供解决方案，辛苦门店协助配合了哈，感谢！`
  ]
  return [greetingText, summaryParts.join(''), compareParts.join(''), planParts.join('')]
}

function generateReport(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') throw Error('经营数据快照无效')
  const summary = snapshot.summary || {}
  if (!summary.count) return '当前统计周期暂无已同步经营数据，请先同步后再生成分析。'
  const facts = buildFacts(snapshot)
  let paragraphs
  if (snapshot.mode === 'weekly') paragraphs = weeklyParagraphs(snapshot, facts)
  else if (snapshot.mode === 'monthly') paragraphs = monthlyParagraphs(snapshot, facts)
  else paragraphs = dailyParagraphs(snapshot, facts)
  const caveat = coverageCaveat(snapshot)
  if (caveat) paragraphs = [...paragraphs, caveat]
  return paragraphs.filter(Boolean).join('\n\n')
}

module.exports = { generateReport, buildFacts, detectAnomalies, FORMULA_VERSION, periodLabel }
