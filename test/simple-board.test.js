const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const simpleBoard = require('../simple-board');
const { parseSimpleBoard, shanghaiYesterday, parseReviewOverviewStar, parseRecentReviewStats } = simpleBoard;
const main = fs.readFileSync(require.resolve('../main'), 'utf8');
test('simple board missing people metrics never produce zero conversion rates', () => {
  const {summarize}=require('../analysis-core');
  const summary=summarize([{exposure:83,visits:11,orders:null,verify_uv:null,order_coupons:1}]);
  assert.equal(summary.visit_rate,11/83);assert.equal(summary.order_rate,1/11);assert.equal(summary.verify_rate,null);
  assert.equal(summarize([{exposure:83,visits:null}]).visit_rate,null);
  assert.equal(summarize([{visits:11,order_coupons:0}]).order_rate,0);
  assert.equal(summarize([{visits:11,orders:5}]).order_rate,null);
  assert.equal(summarize([{new_good_reviews:3,verify_coupons:4}]).good_review_rate,0.75);
  assert.equal(summarize([{new_good_reviews:3,verify_coupons:0}]).good_review_rate,null);
  assert.equal(summarize([{verify_coupons:4}]).good_review_rate,null);
  assert.equal(summarize([{orders:1,verify_uv:null}]).verify_rate,null);
});
const fixture = () => ({code:200,success:true,data:[
  {componentId:'simpleDataBoardOverview',body:[
    {name:'曝光人数',value:'73'},{name:'访问人数',value:'14'},
    {name:'下单券数',value:'0'},{name:'下单金额（原价）',value:'0'},
    {name:'核销券数',value:'1'},{name:'核销金额（原价）',value:'240'}]},
  {componentId:'simpleDataBoardFlowSummaryPC',body:[{name:'曝光次数',value:'101'},{name:'访问次数',value:'30'}]},
  {componentId:'simpleDataBoardStarSummaryPC',body:[{name:'大众点评星级',value:'4.6星'},{name:'美团星级',value:'4.8星'}]}
]});
test('simple board maps people, coupons, original amounts and platform-specific stars', () => {
  assert.deepEqual(parseSimpleBoard(fixture(),'点评'),{exposure:73,visits:14,order_coupons:0,order_amount:0,verify_coupons:1,verify_amount:240,star:4.6});
  assert.equal(parseSimpleBoard(fixture(),'美团').star,4.8);
  const data=fixture();
  data.data[0].body=[{name:'曝光人数',value:'--'},{name:'访问人数',value:''},{name:'核销金额（原价）',value:'1,240.50'},{name:'下单券数',value:'12oops'}];
  data.data[2].success=false;
  assert.deepEqual(parseSimpleBoard(data,'点评'),{verify_amount:1240.5});
});
async function sync({status=401,businessCode=401,simpleStatus=200,empty=false,noRightsShop=false,date='2026-11-07',statsStatus=200,statsResponse={code:200,success:true,data:{newReviewCount:0,newGoodReviewCount:0,newBadReviewCount:0,badReviewReplyPercent:'0.00%'}},reviewStatus=200,reviewResponse={code:200,success:true,data:{star:'4.9',totalReviewCount:69}},latestEndpoint='',overviewData=null,overviewSequence=null,statsSequence=null,customerData=null}={}) {
  const requests=[],saved=[],details=[],refunds=[],notices=[];
  const overviewCalls={},statsCalls={};
  const context=vm.createContext({console:{log(){},error(){},warn(){}},URLSearchParams,require:name=> {assert.equal(name,'./simple-board');return {...simpleBoard,shanghaiYesterday:()=> '2026-11-08'}},
    parseGradeModule:()=>({gradeName:'铜牌',gradeValue:1,gradeExpire:null}),parseScoreDetail:()=>64.7,
    abortRangeSync:false,shopService:{getAll:()=> [{name:'测试店'}]},mainWindow:null,setTimeout:fn=> fn(),
    reportTaskError:(_,notice)=> notices.push(notice),
    metricService:{saveBookingTotal(){},savePromoMetrics(){},saveCallTotal(){},saveRefundMetrics:row=> refunds.push(row),saveDetails:row=> details.push(row),saveGrowthMetrics(){},getLatestDetailEndpoint:()=>latestEndpoint,upsert:(row,options)=> saved.push({row,options})}});
  const tab={id:'test',view:{webContents:{executeJavaScript:async code=> {
    new vm.Script(code);
    if(code.includes('/gateway/merchant/general/shopinfo'))return [{shopId:42,shopName:'测试店'}];
    if(code.includes('/trade/order/orderlist.api'))return 0;
    if(code.includes('queryPromoCodeKPIsV2'))return {};
    if(code.includes('querycallrecordlist'))return 0;
    return vm.runInNewContext(code,{AbortSignal,fetch:async (url,options)=> {
      requests.push({url,options});
      if(url.startsWith('/gateway/merchant/review/recentStats?')){
        if(statsSequence){
          const platform=JSON.parse(options.body).platform;
          const idx=statsCalls[platform]||0;statsCalls[platform]=idx+1;
          const item=statsSequence[Math.min(idx,statsSequence.length-1)];
          return {ok:(item.status??200)===200,json:async()=>item.response};
        }
        return {ok:statsStatus===200,json:async()=>statsResponse};
      }
      if(url.startsWith('/gateway/merchant/review/overview?'))return {ok:reviewStatus===200,json:async()=>reviewResponse};
      if(url.startsWith('/mda/v5/overview')&&(overviewData||overviewSequence)){
        let body=overviewData;
        if(overviewSequence){
          const platform=new URLSearchParams(String(options?.body||'')).get('platform')||'0';
          const idx=overviewCalls[platform]||0;overviewCalls[platform]=idx+1;
          body=overviewSequence[Math.min(idx,overviewSequence.length-1)];
        }
        return {status:200,ok:true,json:async()=>body,text:async()=>JSON.stringify(body)};
      }
      if(url.startsWith('/mda/v5/trade')&&status===200&&businessCode===200){const body={code:200,success:true,data:[{componentId:'tradeOptionSummaryPC',body:[{name:'退款券数',value:'0'},{name:'退款金额（原价）',value:'0'}]}]};return {status:200,ok:true,json:async()=>body,text:async()=>JSON.stringify(body)};}
      const requestUrl=new URL(url,'https://e.dianping.com');
      const pageType=requestUrl.searchParams.get('pageType');
      if(pageType==='v5Trade'){
        const body=customerData||{code:10009,success:false,msg:'noRightsShop'};
        return {status:200,ok:true,json:async()=>body,text:async()=>JSON.stringify(body)};
      }
      const simple=pageType==='simpleDataBoard';
      const response=simple?(noRightsShop?{code:10009,success:false,msg:'noRightsShop.132230855'}:empty?{code:200,success:true,data:[]}:fixture()):{code:businessCode,success:false,msg:'无权限'};
      const http=simple?simpleStatus:status;
      return {status:http,ok:http===200,json:async()=> response,text:async()=> http===401?'Unauthorized':JSON.stringify(response)};
    }});
  }}}};
  vm.runInContext(main.slice(main.indexOf('async function fetchNewOldCustomerMetrics'),main.indexOf('// 同步开始时固定')),context);
  return {result:await context.executeDataAnalysis(tab,date),requests,saved,details,refunds,notices};
}
test('HTTP and business 401 fall back per platform using current shop and date',async()=> {
  for(const status of [401,200]) {
    const r=await sync({status});
    assert.equal(r.result.success,true);assert.equal(r.saved.length,2);assert.equal(r.refunds.length,0);assert.equal(r.notices.length,0);
    const requests=r.requests.filter(r=> r.url.includes('pageType=simpleDataBoard'));
    assert.equal(requests.length,2);
    for(const [i,request] of requests.entries()) {
      const url=new URL(request.url,'https://e.dianping.com');
      assert.equal(url.searchParams.get('platform'),String(i+1));
      assert.equal(url.searchParams.get('shopIds'),'42');
      assert.equal(url.searchParams.get('date'),'2026-11-07,2026-11-07');
      assert.equal(url.searchParams.get('pageType'),'simpleDataBoard');
      assert.equal(request.options.credentials,'include');
      assert.equal(r.saved[i].options.preserveMissing,true);
      assert.equal(r.saved[i].row.star,i===0?4.6:4.8);
      assert.equal(r.saved[i].row.orders,undefined);
      assert.equal(r.details[i].endpoint,'/gateway/adviser/data');
    }
    assert.match(r.result.message,/简版看板/);
  }
});
test('other failures do not fall back; invalid or denied simple boards never overwrite metrics',async()=> {
  for(const options of [{status:503,businessCode:503},{status:200,businessCode:403},{simpleStatus:401},{empty:true}]) {
    const r=await sync(options);assert.equal(r.result.success,false);assert.equal(r.saved.length,0);assert.equal(r.details.length,0);assert(r.notices.length>0);
    if(options.status)assert(!r.requests.some(r=> r.url.includes('pageType=simpleDataBoard')));
  }
});
test('transient overview failures are retried once before giving up',async()=>{
  const r=await sync({status:503,businessCode:503});
  assert.equal(r.result.success,false);
  assert.equal(r.requests.filter(request=>request.url.startsWith('/mda/v5/overview')).length,4);
  assert(!r.requests.some(request=>request.url.includes('pageType=simpleDataBoard')));
});
test('a shop with simple-board history falls back even when overview fails transiently',async()=>{
  const r=await sync({status:503,businessCode:503,latestEndpoint:'/gateway/adviser/data'});
  assert.equal(r.saved.length,2);assert.equal(r.details.length,2);
  assert.equal(r.details[0].endpoint,'/gateway/adviser/data');
  assert.equal(r.requests.filter(request=>request.url.startsWith('/mda/v5/overview')).length,4);
  assert.equal(r.requests.filter(request=>request.url.includes('pageType=simpleDataBoard')).length,2);
});
test('noRightsShop is retried once and then reported instead of silently skipping',async()=>{
  const r=await sync({noRightsShop:true});
  assert.equal(r.result.success,false);assert.equal(r.result.errorsReported,true);
  assert.equal(r.saved.length,0);assert.equal(r.details.length,0);
  assert(r.notices.length>0);
  assert.match(r.notices[0].message,/无门店权限/);
  assert.equal(r.requests.filter(request=>request.url.includes('pageType=simpleDataBoard')).length,4);
});

test('range sync retries failed days once and reports recovered days',()=>{
  assert.match(main, /const retryDates = retryCandidates\.slice\(0, 31\)/);
  assert.match(main, /missingOnlyDates/);
  assert.match(main, /everMatched/);
  assert.match(main, /正在自动重试/);
  assert.match(main, /recoveredDays/);
  assert.match(main, /自动重试补全/);
});
test('sync reports configured shops missing from every open tab',()=>{
  assert.match(main, /matchedShopNames/);
  assert.match(main, /未在任何已打开标签页中找到门店/);
  assert.match(main, /missingShops/);
});
test('tabs without configured shops are ignored when another tab covered them',()=>{
  assert.match(main, /noMatchedShops/);
  assert.match(main, /已忽略该标签页/);
});
test('single-day sync retries once after a failure',()=>{
  assert.match(main, /async function executeSingleSyncWithRetry/);
  assert.match(main, /setTimeout\(r, 2500\)/);
});
test('review overview parses only valid star, not cumulative review counts',()=>{
  assert.equal(parseReviewOverviewStar({code:200,success:true,data:{star:'4.6',totalReviewCount:69}}),4.6);
  for(const star of [null,'','--','6','-1','4.6星',{},true])assert.equal(parseReviewOverviewStar({code:200,success:true,data:{star}}),null);
  assert.equal(parseReviewOverviewStar({code:401,success:false,data:{star:'4.6'}}),null);
  assert.equal(shanghaiYesterday(new Date('2026-11-08T16:01:00Z')),'2026-11-08');
  assert.equal(shanghaiYesterday(new Date('2026-11-08T15:59:00Z')),'2026-11-07');
});
test('simple board supplements yesterday star by shop and platform only',async()=>{
  const r=await sync({date:'2026-11-08'});
  const reviews=r.requests.filter(r=>r.url.startsWith('/gateway/merchant/review/overview?'));
  assert.equal(reviews.length,2);
  for(const [i,request] of reviews.entries()){
    assert.equal(request.options.method,'POST');assert.equal(request.options.credentials,'include');
    assert.deepEqual(JSON.parse(request.options.body),{platform:i+1,shopIds:[42]});
    assert.equal(r.saved[i].row.star,4.9);
    assert.equal(r.saved[i].row.new_reviews,0);
    assert.equal(r.saved[i].row.new_bad_reviews,0);
  }
  assert.equal(r.result.success,true);assert.equal(r.notices.length,0);
  for(const date of ['2026-11-07','2026-11-09']){
    const historical=await sync({date});
    assert.equal(historical.requests.filter(r=>r.url.startsWith('/gateway/merchant/review/overview?')).length,0);
    assert.equal(historical.saved[0].row.star,4.6);
  }
});
test('supplemental review failure keeps simple board star and does not interrupt sync',async()=>{
  for(const options of [{reviewStatus:401},{reviewResponse:{code:10009,success:false}},{reviewResponse:{code:200,success:true,data:{star:'--'}}}]){
    const r=await sync({date:'2026-11-08',...options});
    assert.equal(r.result.success,true);assert.equal(r.saved.length,2);assert.equal(r.notices.length,0);
    assert.equal(r.saved[0].row.star,4.6);assert.equal(r.saved[1].row.star,4.8);
  }
});

test('yesterday review stats preserve zeros, parse percentages and reject missing or invalid values',()=>{
 assert.deepEqual(parseRecentReviewStats({code:200,success:true,data:{newReviewCount:0,newGoodReviewCount:0,newBadReviewCount:0,badReviewReplyPercent:'0.00%'}}),{new_reviews:0,new_good_reviews:0,new_bad_reviews:0,bad_reply_rate:0});
 assert.deepEqual(parseRecentReviewStats({code:200,success:true,data:{newReviewCount:7,newGoodReviewCount:5,newBadReviewCount:1,badReviewReplyPercent:'83.33%'}}),{new_reviews:7,new_good_reviews:5,new_bad_reviews:1,bad_reply_rate:83.33/100});
 for(const data of [{newReviewCount:null,newGoodReviewCount:'',newBadReviewCount:'--',badReviewReplyPercent:'--'},{newReviewCount:-1,newGoodReviewCount:1.5,newBadReviewCount:true,badReviewReplyPercent:'101%'},{newReviewCount:'bad',badReviewReplyPercent:'%'}])assert.deepEqual(parseRecentReviewStats({code:200,success:true,data}),{});
 assert.deepEqual(parseRecentReviewStats({code:401,success:false,data:{newReviewCount:1}}),{});
});
test('recentStats is platform-specific, uses dateScope 1, never fills historical dates and fails independently',async()=>{
 const r=await sync({date:'2026-11-08',reviewStatus:401});
 const requests=r.requests.filter(r=>r.url.startsWith('/gateway/merchant/review/recentStats?'));
 assert.equal(requests.length,2);
 for(const [i,request] of requests.entries()){assert.deepEqual(JSON.parse(request.options.body),{platform:i+1,dateScope:1,shopIds:[42]});assert.equal(r.saved[i].row.new_good_reviews,0);assert.equal(r.saved[i].row.bad_reply_rate,0);}
 assert.equal(r.saved[0].row.star,4.6);
 for(const date of ['2026-11-07','2026-11-09']){const historical=await sync({date});assert.equal(historical.requests.filter(r=>r.url.startsWith('/gateway/merchant/review/recentStats?')).length,0);assert.equal(historical.saved[0].row.new_reviews,undefined);}
 for(const options of [{statsStatus:401},{statsResponse:{code:10009,success:false}},{statsResponse:{code:200,success:true,data:{newReviewCount:'--'}}}]){
  const failed=await sync({date:'2026-11-08',...options});assert.equal(failed.result.success,true);assert.equal(failed.notices.length,0);assert.equal(failed.saved.length,2);assert.equal(failed.saved[0].row.new_reviews,undefined);assert.equal(failed.saved[0].row.star,4.9);
 }
});

test('overview saves online consultation users and average reply duration per platform', async () => {
  const overviewData={code:200,success:true,data:[
    {componentId:'trafficSummaryLineTrade',body:[{variable:'view_uv',value:'10'}]},
    {componentId:'imSummaryPC',body:[{variable:'ask_user_cnt',value:'1,234'},{variable:'avg_reply_duration',value:'14.7秒'}]}
  ]};
  const r=await sync({status:200,businessCode:200,overviewData,date:'2026-11-03'});
  assert.equal(r.result.success,true);
  assert.equal(r.saved.length,2);
  for(const item of r.saved){
    assert.equal(item.row.ask_user_cnt,1234);
    assert.equal(item.row.avg_reply_duration,'14.7秒');
    assert.equal(item.options.preserveMissing,true);
  }
  // 缺少评价组件会触发一次重试，因此每个平台 2 次 overview 请求。
  assert.equal(r.requests.filter(request=>request.url.startsWith('/mda/v5/overview')).length,4);
});

test('overview consultation unknowns are null and a missing component omits the fields', async () => {
  const withDash={code:200,success:true,data:[
    {componentId:'trafficSummaryLineTrade',body:[{variable:'view_uv',value:'10'}]},
    {componentId:'imSummaryPC',body:[{variable:'ask_user_cnt',value:'--'},{variable:'avg_reply_duration',value:'--'}]}
  ]};
  const dash=await sync({status:200,businessCode:200,overviewData:withDash,date:'2026-11-03'});
  assert.equal(dash.saved[0].row.ask_user_cnt,null);
  assert.equal(dash.saved[0].row.avg_reply_duration,null);
  const noIm={code:200,success:true,data:[{componentId:'trafficSummaryLineTrade',body:[{variable:'view_uv',value:'10'}]}]};
  const missing=await sync({status:200,businessCode:200,overviewData:noIm,date:'2026-11-03'});
  assert.equal(Object.hasOwn(missing.saved[0].row,'ask_user_cnt'),false);
  assert.equal(Object.hasOwn(missing.saved[0].row,'avg_reply_duration'),false);
});

test('overview review metrics omit missing or placeholder values so existing DB values are kept',()=>{
  const {parseOverviewReviewMetrics,overviewReviewMissing}=simpleBoard;
  assert.deepEqual(parseOverviewReviewMetrics([{componentId:'reviewSummaryPC',body:[
    {variable:'review_new_cnt',value:'1,234'},
    {variable:'bad_review_new_cnt',value:'2'},
    {variable:'bad_review_reply_rate',value:'50.00%'}
  ]}]),{new_reviews:1234,new_bad_reviews:2,bad_reply_rate:0.5});
  assert.deepEqual(parseOverviewReviewMetrics([{componentId:'reviewSummaryPC',body:[
    {variable:'review_new_cnt',value:'--'},
    {variable:'bad_review_new_cnt',value:'--'},
    {variable:'bad_review_reply_rate',value:'--'}
  ]}]),{});
  assert.deepEqual(parseOverviewReviewMetrics([{componentId:'imSummaryPC',body:[]}]),{});
  assert.equal(overviewReviewMissing({code:200,success:true,data:[{componentId:'trafficSummaryLineTrade',body:[]}]}),true);
  assert.equal(overviewReviewMissing({code:200,success:true,data:[{componentId:'reviewSummaryPC',body:[{variable:'review_new_cnt',value:'--'}]}]}),false);
});

test('overview retries when the review component is missing and keeps the recovered metrics',async()=>{
  const missing={code:200,success:true,data:[{componentId:'trafficSummaryLineTrade',body:[{variable:'view_uv',value:'10'}]}]};
  const good={code:200,success:true,data:[
    {componentId:'trafficSummaryLineTrade',body:[{variable:'view_uv',value:'10'}]},
    {componentId:'reviewSummaryPC',body:[{variable:'review_new_cnt',value:'3'},{variable:'bad_review_new_cnt',value:'1'},{variable:'bad_review_reply_rate',value:'100%'}]}
  ]};
  const r=await sync({status:200,businessCode:200,overviewSequence:[missing,good],date:'2026-11-03'});
  assert.equal(r.result.success,true);
  assert.equal(r.requests.filter(request=>request.url.startsWith('/mda/v5/overview')).length,4);
  for(const item of r.saved){
    assert.equal(item.row.new_reviews,3);
    assert.equal(item.row.new_bad_reviews,1);
    assert.equal(item.row.bad_reply_rate,1);
  }
});

test('overview placeholder reviews are omitted so preserveMissing keeps existing values',async()=>{
  const overviewData={code:200,success:true,data:[
    {componentId:'trafficSummaryLineTrade',body:[{variable:'view_uv',value:'10'}]},
    {componentId:'reviewSummaryPC',body:[
      {variable:'review_new_cnt',value:'--'},
      {variable:'bad_review_new_cnt',value:'--'},
      {variable:'bad_review_reply_rate',value:'--'}
    ]}
  ]};
  const r=await sync({status:200,businessCode:200,overviewData,date:'2026-11-03'});
  assert.equal(r.requests.filter(request=>request.url.startsWith('/mda/v5/overview')).length,2);
  for(const item of r.saved){
    assert.equal(Object.hasOwn(item.row,'new_reviews'),false);
    assert.equal(Object.hasOwn(item.row,'new_bad_reviews'),false);
    assert.equal(Object.hasOwn(item.row,'bad_reply_rate'),false);
  }
});

test('yesterday review stats retry once after a transient failure',async()=>{
  const statsSequence=[
    {status:500,response:{}},
    {status:200,response:{code:200,success:true,data:{newReviewCount:4,newGoodReviewCount:3,newBadReviewCount:1,badReviewReplyPercent:'50%'}}}
  ];
  const r=await sync({date:'2026-11-08',statsSequence});
  assert.equal(r.result.success,true);
  assert.equal(r.requests.filter(request=>request.url.startsWith('/gateway/merchant/review/recentStats?')).length,4);
  for(const item of r.saved){
    assert.equal(item.row.new_reviews,4);
    assert.equal(item.row.new_good_reviews,3);
    assert.equal(item.row.new_bad_reviews,1);
    assert.equal(item.row.bad_reply_rate,0.5);
  }
});

test('new and old customer metrics are saved per platform and permission failures are ignored', async () => {
  const customerData={code:200,success:true,data:[{componentId:'newAndOldUserTable',body:{tr:[
    {userType:1,userName:'新客',buy_uv_sum:2,buy_cnt_sum:3,buy_amt_sum:1146,buy_amt_no_shop_share_sum:1095.6},
    {userType:2,userName:'老客',buy_uv_sum:4,buy_cnt_sum:5,buy_amt_sum:1342,buy_amt_no_shop_share_sum:1186.3}
  ]}}]};
  const r=await sync({customerData});
  assert.equal(r.result.success,true);
  assert.equal(r.saved.length,2);
  for(const item of r.saved){
    assert.equal(item.row.new_buy_uv,2);assert.equal(item.row.new_buy_cnt,3);
    assert.equal(item.row.new_buy_amount,1146);assert.equal(item.row.new_buy_amount_actual,1095.6);
    assert.equal(item.row.old_buy_uv,4);assert.equal(item.row.old_buy_cnt,5);
    assert.equal(item.row.old_buy_amount,1342);assert.equal(item.row.old_buy_amount_actual,1186.3);
  }
  const requests=r.requests.filter(request=>request.url.includes('pageType=v5Trade'));
  assert.equal(requests.length,2);
  for(const [i,request] of requests.entries()){
    const url=new URL(request.url,'https://e.dianping.com');
    assert.equal(url.searchParams.get('date'),'2026-11-07,2026-11-07');
    assert.equal(url.searchParams.get('shopIds'),'42');
    assert.equal(url.searchParams.get('platform'),String(i+1));
  }
  const denied=await sync({});
  assert.equal(denied.result.success,true);
  assert.equal(Object.hasOwn(denied.saved[0].row,'new_buy_uv'),false);
});
