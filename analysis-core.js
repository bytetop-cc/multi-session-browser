const DAY = 86400000

function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw Error('请选择有效日期')
  const d = new Date(value + 'T00:00:00Z')
  if (isNaN(d) || d.toISOString().slice(0, 10) !== value) throw Error('无效日期')
  return d
}
const fmt = d => d.toISOString().slice(0, 10)
const shift = (value, days) => fmt(new Date(date(value).getTime() + days * DAY))
function periods(mode, anchor) {
  const d = date(anchor)
  if (!['daily', 'weekly', 'monthly'].includes(mode)) throw Error('无效报表周期')
  const bins = []
  const count = mode === 'monthly' ? 12 : 7
  for (let i = count - 1; i >= 0; i--) {
    let start, end, label
    if (mode === 'daily') { start = end = shift(anchor, -i); label = start.slice(5) }
    if (mode === 'weekly') {
      const monday = shift(anchor, -((d.getUTCDay() + 6) % 7))
      start = shift(monday, -i * 7); end = shift(start, 6); label = start.slice(5) + '～' + end.slice(5)
    }
    if (mode === 'monthly') {
      const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1))
      start = fmt(m); end = fmt(new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0))); label = start.slice(0, 7)
    }
    bins.push({ start, end, label })
  }
  return bins
}
const fields = ['exposure','visits','orders','order_coupons','order_amount','verify_uv','verify_coupons','verify_amount','new_reviews','new_good_reviews','new_bad_reviews','refund_coupons','refund_amount']
function summarize(rows) {
  const result = { count: rows.length }
  for (const key of fields) {
    const values = rows.map(r => r[key]).filter(v => typeof v === 'number' && Number.isFinite(v))
    result[key] = values.length ? values.reduce((a,b) => a+b,0) : null
  }
  result.visit_rate = result.visits != null && result.exposure > 0 ? result.visits / result.exposure : null
  // 访问→下单按下单券数（订单数）÷ 访问人数，简版看板也能计算；同一人可下多单，可能超过 100%。
  result.order_rate = result.order_coupons != null && result.visits > 0 ? result.order_coupons / result.visits : null
  // 好评率按好评总数 ÷ 核销券数，可能与评价数占比不同。
  result.good_review_rate = result.new_good_reviews != null && result.verify_coupons > 0 ? result.new_good_reviews / result.verify_coupons : null
  result.verify_rate = result.verify_uv != null && result.orders > 0 ? result.verify_uv / result.orders : null
  return result
}
module.exports = { periods, summarize, date, fmt, shift }
