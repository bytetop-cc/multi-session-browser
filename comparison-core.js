// Pure period aggregation shared by the stored AI snapshot and the comparison table.
const valid=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value));
const total=(rows,key)=>{const values=rows.map(row=>row[key]).filter(valid);return values.length?values.reduce((sum,value)=>sum+Number(value),0):null};
const ratio=(a,b)=>a==null||b==null||b<=0?null:a/b;
// 响应时长接口原值可能带“秒”或“分秒”，对比汇总统一换算为秒后求平均。
const duration=value=>{if(value==null)return null;const text=String(value).trim();if(!text||text==='--')return null;const minutes=text.match(/([\d.]+)\s*分/),seconds=text.match(/([\d.]+)\s*秒/);if(minutes||seconds){const total=(minutes?parseFloat(minutes[1]):0)*60+(seconds?parseFloat(seconds[1]):0);return Number.isFinite(total)?total:null}const parsed=parseFloat(text.replace(/[^\d.]/g,''));return Number.isFinite(parsed)?parsed:null;};
const storeKeys=['promo_pay_orders','promo_scan_favorites','call_total','booking_total','booking_consumed','booking_refunded'];
// 门店指标按门店 + 日期只记一次；平台行会重复携带同一份每日值，不能逐行累加。
function storeTotal(rows){
 const days=new Map();
 for(const row of rows){
  const key=JSON.stringify([row.shop_id||row.shop_name||'',row.stat_date||'']);
  const values=days.get(key)||{};
  for(const field of storeKeys)if(values[field]==null&&valid(row[field]))values[field]=Number(row[field]);
  days.set(key,values);
 }
 return Object.fromEntries(storeKeys.map(key=>{const values=[...days.values()].map(day=>day[key]).filter(value=>value!=null);return [key,values.length?values.reduce((sum,value)=>sum+value,0):null]}));
}
function periodMetrics(rows){
 const result={};
 for(const key of ['exposure','visits','orders','order_coupons','order_amount','verify_coupons','verify_amount','refund_coupons','refund_amount'])result[key]=total(rows,key);
 Object.assign(result,storeTotal(rows));
 for(const key of ['new_buy_uv','new_buy_cnt','new_buy_amount_actual','old_buy_uv','old_buy_cnt','old_buy_amount_actual','ask_user_cnt'])result[key]=total(rows,key);
 const durations=rows.map(row=>({value:duration(row.avg_reply_duration),weight:valid(row.ask_user_cnt)&&Number(row.ask_user_cnt)>0?Number(row.ask_user_cnt):1})).filter(item=>item.value!=null);
 const durationWeight=durations.reduce((sum,item)=>sum+item.weight,0);
 result.avg_reply_duration=durations.length?durations.reduce((sum,item)=>sum+item.value*item.weight,0)/durationWeight:null;
 result.visit_rate=ratio(result.visits,result.exposure);
 result.order_rate=ratio(result.order_coupons,result.visits);
 result.coupon_verify_rate=ratio(result.verify_coupons,result.order_coupons);
 for(const [platform,prefix] of [['点评','dp'],['美团','mt']]){
  const data=rows.filter(row=>row.platform===platform);
  const latest=[...data].filter(row=>valid(row.star)).sort((a,b)=>String(b.stat_date).localeCompare(String(a.stat_date)))[0];
  result[prefix+'_star']=latest?Number(latest.star):null;
  for(const key of ['exposure','visits','order_coupons','verify_coupons'])result[prefix+'_'+key]=total(data,key);
  result[prefix+'_new_reviews']=total(data,'new_reviews');
  result[prefix+'_good_reviews']=total(data,'new_good_reviews');
  result[prefix+'_bad_reviews']=total(data,'new_bad_reviews');
 }
 result.new_reviews=total(rows,'new_reviews');result.good_reviews=total(rows,'new_good_reviews');result.bad_reviews=total(rows,'new_bad_reviews');
 result.good_review_rate=ratio(result.good_reviews,result.verify_coupons);
 return result;
}
// 等级/评分为门店快照：取时段内最后一条记录（周报/月报即当周/当月最后一条），不做平均。
function latestSnapshot(records){
 let latest=null;
 for(const row of records||[]){
  if(!row)continue;
  const date=String(row.stat_date||''),latestDate=latest?String(latest.stat_date||''):'';
  if(!latest||date>latestDate||(date===latestDate&&String(row.shop_name||'')<String(latest.shop_name||'')))latest=row;
 }
 return latest;
}
function snapshotMetrics(records){
 const latest=latestSnapshot(records),grade=latest?.grade_name;
 return {grade:grade!=null&&String(grade).trim()!==''?String(grade).trim():null,shop_score:latest&&valid(latest.score)?Number(latest.score):null};
}
const definitions=[
 ['等级 / 评分','grade','门店等级','等级','snapshot'],['等级 / 评分','shop_score','经营评分','分','snapshot'],
 ['流量数据','exposure','曝光人数','人'],['流量数据','dp_exposure','曝光人数 · 大众点评','人','platform-count'],['流量数据','mt_exposure','曝光人数 · 美团','人','platform-count'],
 ['流量数据','visits','访问人数','人'],['流量数据','dp_visits','访问人数 · 大众点评','人','platform-count'],['流量数据','mt_visits','访问人数 · 美团','人','platform-count'],
 ['交易数据','order_coupons','下单券数','张'],['交易数据','dp_order_coupons','下单券数 · 大众点评','张','platform-count'],['交易数据','mt_order_coupons','下单券数 · 美团','张','platform-count'],['交易数据','verify_coupons','核销券数','张'],['交易数据','dp_verify_coupons','核销券数 · 大众点评','张','platform-count'],['交易数据','mt_verify_coupons','核销券数 · 美团','张','platform-count'],['交易数据','refund_coupons','退款券数','张'],
 ['转化参考','visit_rate','曝光 → 访问人数转化率','rate'],['转化参考','order_rate','访问 → 下单转化率（下单券数 / 访问人数）','rate'],['转化参考','coupon_verify_rate','核销 / 下单券数（累计比值）','rate'],
 ['新老客','new_buy_uv','新客下单人数','人','customer'],['新老客','new_buy_cnt','新客下单券数','张','customer'],['新老客','new_buy_amount_actual','新客下单金额','元','customer'],['新老客','old_buy_uv','老客下单人数','人','customer'],['新老客','old_buy_cnt','老客下单券数','张','customer'],['新老客','old_buy_amount_actual','老客下单金额','元','customer'],
 ['在线咨询','ask_user_cnt','在线咨询人数','人','customer'],['在线咨询','avg_reply_duration','平均响应时长','秒','average'],
 ['优惠码','promo_pay_orders','优惠码支付订单','单'],
 ['扫码','promo_scan_favorites','扫码收藏','次'],
 ['虚拟话单','call_total','虚拟号话单总数','条'],
 ['预订订单','booking_total','预订订单','单'],['预订订单','booking_consumed','已消费','单'],['预订订单','booking_refunded','已退款','单'],
 ['星级 / 评价','dp_star','大众点评期末星级','星'],['星级 / 评价','mt_star','美团期末星级','星'],['星级 / 评价','dp_new_reviews','新增评价 · 点评','条'],['星级 / 评价','mt_new_reviews','新增评价 · 美团','条'],['星级 / 评价','new_reviews','新增评价合计','条'],['星级 / 评价','dp_good_reviews','新增好评 · 点评','条'],['星级 / 评价','mt_good_reviews','新增好评 · 美团','条'],['星级 / 评价','good_reviews','新增好评合计','条'],['星级 / 评价','good_review_rate','好评率（好评总数 / 核销券数）','rate'],['星级 / 评价','dp_bad_reviews','新增差评 · 点评','条'],['星级 / 评价','mt_bad_reviews','新增差评 · 美团','条'],['星级 / 评价','bad_reviews','新增差评合计','条']
];
function growthSnapshot(record){
 if(!record)return null;
 return {stat_date:record.stat_date||null,grade_name:record.grade_name==null?null:String(record.grade_name).trim()||null,score:valid(record.score)?Number(record.score):null};
}
function comparePeriods(previousRows,currentRows,previousPeriod,currentPeriod,growth={}){
 const previous={...periodMetrics(previousRows),...snapshotMetrics(growth.previous)},current={...periodMetrics(currentRows),...snapshotMetrics(growth.current)};
 return {previous_period:previousPeriod,current_period:currentPeriod,previous_observed_days:new Set(previousRows.map(r=>r.stat_date)).size,current_observed_days:new Set(currentRows.map(r=>r.stat_date)).size,growth_snapshot:growthSnapshot(latestSnapshot(growth.current)),
 metrics:definitions.map(([module,key,label,unit,kind])=>{const before=previous[key],after=current[key],numeric=typeof before==='number'&&typeof after==='number';return {key,module,label,unit,kind,previous:before,current:after,delta:numeric?after-before:null,change_rate:numeric&&before!==0?(after-before)/before:null}})};
}
function compareRangePeriods(rows,periods,growthRows=[]){
 const nullableKeys=new Set(definitions.filter(([module,,,,kind])=>kind==='snapshot'||kind==='platform-count'||kind==='customer'||kind==='average'||module==='星级 / 评价').map(([,key])=>key));
 const values=periods.map(period=>{const selected=rows.filter(row=>row.stat_date>=period.start&&row.stat_date<=period.end),metrics={...periodMetrics(selected),...snapshotMetrics(growthRows.filter(row=>row.stat_date<=period.end))};return {period,observed_days:new Set(selected.map(row=>row.stat_date)).size,metrics:Object.fromEntries(Object.entries(metrics).map(([key,value])=>[key,nullableKeys.has(key)?value:value??0]))}});
 const lastPeriod=periods[periods.length-1];
 return {periods:values.map(item=>({...item.period,observed_days:item.observed_days})),growth_snapshot:lastPeriod?growthSnapshot(latestSnapshot(growthRows.filter(row=>row.stat_date<=lastPeriod.end))):null,metrics:definitions.map(([module,key,label,unit,kind])=>({key,module,label,unit,kind,values:values.map(item=>item.metrics[key])}))};
}
module.exports={comparePeriods,compareRangePeriods,periodMetrics};
