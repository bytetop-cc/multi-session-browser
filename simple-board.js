function parseSimpleBoard(response, platform) {
  const metrics = {};
  const names = { '曝光人数': 'exposure', '访问人数': 'visits', '下单券数': 'order_coupons', '下单金额（原价）': 'order_amount', '核销券数': 'verify_coupons', '核销金额（原价）': 'verify_amount' };
  names[platform === '点评' ? '大众点评星级' : '美团星级'] = 'star';
  const allowed = ['simpleDataBoardOverview', 'simpleDataBoardTradeSummaryPC', 'simpleDataBoardFlowSummaryPC', 'simpleDataBoardStarSummaryPC'];
  for (const component of response?.data || []) {
    if (!allowed.includes(component?.componentId || component?.uniqueMarker) || component.success === false || component.canShow === false || component.noData === true || !Array.isArray(component.body)) continue;
    for (const item of component.body) {
      const field = names[item?.name];
      if (!field || item.value == null) continue;
      const value = String(item.value).trim().replace(/[,，\s]/g, '').replace(/星$/, '');
      if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) continue;
      if (Number.isFinite(Number(value))) metrics[field] = Number(value);
    }
  }
  return metrics;
}
function shanghaiYesterday(now = new Date()) {
  return new Date(now.getTime() - 16 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function parseReviewOverviewStar(response) {
  if (response?.success !== true || Number(response.code) !== 200) return null;
  const raw=response.data?.star;
  if (!['string','number'].includes(typeof raw) || String(raw).trim() === '') return null;
  const value=Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 5 ? value : null;
}
function parseRecentReviewStats(response) {
  const metrics={};
  if(response?.success !== true || Number(response.code) !== 200 || !response.data)return metrics;
  for(const [source,target] of [['newReviewCount','new_reviews'],['newGoodReviewCount','new_good_reviews'],['newBadReviewCount','new_bad_reviews']]){
    const raw=response.data[source];
    if(!['number','string'].includes(typeof raw)||String(raw).trim()==='')continue;
    const value=Number(raw);
    if(Number.isSafeInteger(value) && value >= 0)metrics[target]=value;
  }
  const raw=response.data.badReviewReplyPercent;
  if(typeof raw==='string' && raw.trim().endsWith('%')){
    const text=raw.trim().slice(0,-1).trim(),value=Number(text);
    if(text!=='' && Number.isFinite(value) && value >= 0 && value <= 100)metrics.bad_reply_rate=value/100;
  }
  return metrics;
}
// 解析经营概览里的评价组件：只返回接口真正给出的有效值，缺失或 "--" 不返回，
// 让上层 preserveMissing 合并时保留数据库里已有的评价数据，避免偶发空值把旧数据覆盖掉。
function parseOverviewReviewMetrics(data) {
  const metrics = {};
  if (!Array.isArray(data)) return metrics;
  const component = data.find(item => item?.componentId === 'reviewSummaryPC' && Array.isArray(item.body));
  if (!component) return metrics;
  const parseCount = raw => {
    const text = String(raw ?? '').trim().replace(/,/g, '');
    if (!/^\d+$/.test(text)) return null;
    const value = Number(text);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  };
  const parseRate = raw => {
    const text = String(raw ?? '').trim();
    if (!text || text === '--') return null;
    if (text.endsWith('%')) {
      const value = Number(text.slice(0, -1).trim());
      return Number.isFinite(value) && value >= 0 && value <= 100 ? value / 100 : null;
    }
    const value = Number(text.replace(/,/g, ''));
    if (!Number.isFinite(value) || value < 0) return null;
    if (value <= 1) return value;
    if (value <= 100) return value / 100;
    return null;
  };
  for (const item of component.body) {
    if (!item) continue;
    if (item.variable === 'review_new_cnt') {
      const value = parseCount(item.value);
      if (value !== null) metrics.new_reviews = value;
    } else if (item.variable === 'bad_review_new_cnt') {
      const value = parseCount(item.value);
      if (value !== null) metrics.new_bad_reviews = value;
    } else if (item.variable === 'bad_review_reply_rate') {
      const value = parseRate(item.value);
      if (value !== null) metrics.bad_reply_rate = value;
    }
  }
  return metrics;
}
// 概览响应缺少评价组件（或被截断成非数组 body）时视为偶发不完整，可重试一次。
function overviewReviewMissing(response) {
  const list = Array.isArray(response?.data) ? response.data : [];
  const component = list.find(item => item && (item.componentId === 'reviewSummaryPC' || item.uniqueMarker === 'reviewSummaryPC'));
  return !component || !Array.isArray(component.body);
}
module.exports = { parseSimpleBoard, shanghaiYesterday, parseReviewOverviewStar, parseRecentReviewStats, parseOverviewReviewMetrics, overviewReviewMissing };
