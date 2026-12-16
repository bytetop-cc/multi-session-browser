const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createTaskErrorReporter}=require('../task-error-notice');
const main=fs.readFileSync(require.resolve('../main.js'),'utf8');
function reviewContext(responses){
 const notices=[],events=[];
 const tab={id:'tab-7',view:{webContents:{getURL:()=> 'https://e.dianping.com',executeJavaScript:async code=>{new vm.Script(code);const next=responses.shift();if(next instanceof Error)throw next;return next}}}};
 const context=vm.createContext({console:{log(){},error(){},warn(){}},Buffer,taskAbortFlags:{},shopService:{getAll:()=>[{id:1,name:'测试店'}]},templateService:{getAllWithShop:()=>[{shop_id:1,content:'谢谢'}],reserveReplies:()=>['谢谢']},mainWindow:{webContents:{send:(...args)=>events.push(args)}},shouldAbort:()=>false,sleep:async()=>{},reportTaskError:(tab,notice)=>notices.push({...notice,tabId:tab.id}),settingService:{get:()=>null},Notification:{isSupported:()=>false}});
 vm.runInContext(main.slice(main.indexOf('async function executeReviewTask'),main.indexOf('// 差评监控\nipcMain.handle')),context);
 return {run:(mode='good')=>context.executeReviewTask(tab,mode,1),notices,events};
}
test('error notice identifies tab, task and safe endpoint without query credentials',()=>{const notices=[];const report=createTaskErrorReporter({send:v=>notices.push(v)});report({id:'tab-2'},{task:'同步数据',endpoint:'/api/test?key=secret',message:'HTTP 503',date:'2026-11-04'});assert.equal(notices[0].endpoint,'/api/test');assert.equal(notices[0].tabId,'tab-2');report(null,{});assert.equal(notices.length,1)});
function sharedGoodReplyContext({ failFirstPlatform1 = false } = {}) {
 let shouldFail = failFirstPlatform1;
 const notices = [], replyCalls = [];
 const context = vm.createContext({
  console: { log() {}, error() {}, warn() {} }, Buffer, taskAbortFlags: {},
  shopService: { getAll: () => [{ id: 1, name: '测试店' }] },
  templateService: { getAllWithShop: () => [{ shop_id: 1, content: '谢谢' }], reserveReplies: (_, count) => Array.from({ length: count }, () => '谢谢') },
  mainWindow: { webContents: { send() {} } }, shouldAbort: () => false, sleep: async () => {},
  reportTaskError: (tab, notice) => notices.push({ ...notice, tabId: tab.id }),
  settingService: { get: () => null }, Notification: { isSupported: () => false }
 });
 vm.runInContext(main.slice(main.indexOf('async function executeReviewTask'), main.indexOf('// 差评监控\nipcMain.handle')), context);
 const makeTab = id => ({ id, view: { webContents: { getURL: () => 'https://e.dianping.com', executeJavaScript: async code => {
  new vm.Script(code);
  if (code.includes('/gateway/merchant/general/shopinfo')) return [{ shopId: 1, shopName: '测试店' }];
  if (code.includes('/gateway/merchant/review/list')) {
   const platform = Number(/platform: (\d+),/.exec(code)?.[1]);
   const ids = platform === 1 ? [101, 102] : [101];
   return { reviewDetails: ids.map(reviewId => ({ reviewDetail: { reviewInfo: { reviewId, star: 5 }, replyList: [] } })), errors: [] };
  }
  if (code.includes('/review/app/reply/ajax/reviewreply')) {
   const platformVal = Number(/const replyPlatform = (\d+) === 1/.exec(code)?.[1]);
   const b64 = /const replies = JSON\.parse\(decodeUtf8Base64\("([^"]+)"\)\)/.exec(code)?.[1];
   const ids = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')).map(r => r.reviewDetail.reviewInfo.reviewId);
   replyCalls.push({ tabId: id, platformVal, reviewIds: ids });
   const fail = platformVal === 1 && shouldFail;
   if (fail) shouldFail = false;
   return fail
    ? { count: 0, debugLogs: ids.map(reviewId => ({ reviewId, success: false, status: 429, text: '{"code":429,"message":"请求过于频繁"}' })) }
    : { count: ids.length, debugLogs: ids.map(reviewId => ({ reviewId, success: true, status: 200, text: '{"code":200}' })) };
  }
  throw new Error('unexpected script');
 } } } });
 return { makeTab, replyCalls, notices, run: (tabs, runId = 1) => Promise.all(tabs.map(tab => context.executeReviewTask(tab, 'good', runId))) };
}
test('parallel tabs reply to each shop/platform/review only once', async () => {
 const ctx = sharedGoodReplyContext();
 const [a, b] = await ctx.run([ctx.makeTab('tab-1'), ctx.makeTab('tab-2')]);
 const replied = ctx.replyCalls.flatMap(call => call.reviewIds.map(reviewId => `${call.platformVal}:${reviewId}`)).sort();
 assert.deepEqual(replied, ['1:101', '1:102', '2:101']);
 assert.equal((a.count || 0) + (b.count || 0), 3);
 assert.equal(ctx.notices.length, 0);
});
test('claims are isolated per task run batch', async () => {
 const ctx = sharedGoodReplyContext();
 await ctx.run([ctx.makeTab('tab-1')], 1);
 await ctx.run([ctx.makeTab('tab-2')], 2);
 assert.equal(ctx.replyCalls.flatMap(call => call.reviewIds).length, 6);
 assert.equal(ctx.notices.length, 0);
});
test('failed reply releases its claim so a later tab can retry, while successful ones stay claimed', async () => {
 const ctx = sharedGoodReplyContext({ failFirstPlatform1: true });
 const [first] = await ctx.run([ctx.makeTab('tab-1')]);
 assert.equal(first.hasErrors, true);
 assert.equal(first.count, 1);
 const [second] = await ctx.run([ctx.makeTab('tab-2')]);
 assert.equal(second.hasErrors, false);
 assert.equal(second.count, 2);
 assert.deepEqual(ctx.replyCalls.map(call => `${call.tabId}:${call.platformVal}`), ['tab-1:1', 'tab-1:2', 'tab-2:1']);
});
test('good-reply list failure reports its endpoint even when the injected script returns normally',async()=>{const ctx=reviewContext([[{shopId:1,shopName:'测试店'}],{reviewDetails:[],errors:['HTTP 503，服务暂不可用']},{reviewDetails:[],errors:[]}]);const result=await ctx.run();assert.equal(ctx.notices.length,1);assert.equal(ctx.notices[0].endpoint,'/gateway/merchant/review/list');assert.equal(result.hasErrors,true)});
test('failed good reply includes reply endpoint and HTTP status; successful reply does not alert',async()=>{
 for(const failed of [true,false]){const ctx=reviewContext([[{shopId:1,shopName:'测试店'}],{reviewDetails:[{reviewDetail:{reviewInfo:{reviewId:1,star:5},replyList:[]}}]}, {count:failed?0:1,debugLogs:[{success:!failed,status:failed?429:200,text:JSON.stringify({code:failed?429:200,message:'请求过于频繁'})}]},{reviewDetails:[],errors:[]}]);const result=await ctx.run();assert.equal(ctx.notices.length,failed?1:0);if(failed){assert.equal(ctx.notices[0].endpoint,'/review/app/reply/ajax/reviewreply');assert.match(ctx.notices[0].message,/429/)}assert.equal(result.hasErrors,failed)}
});
test('sync tabs remain parallel and report early failures and thrown errors against the correct tab',async()=>{const notices=[],started=[];let release;const gate=new Promise(r=>release=r);const context=vm.createContext({abortRangeSync:false,executeDataAnalysis:async tab=>{started.push(tab.id);await gate;if(tab.id==='tab-3')throw Error('closed');return {success:tab.id==='tab-1',message:'登录失效'}},reportTaskError:(tab,notice)=>notices.push({tabId:tab.id,...notice})});vm.runInContext(main.slice(main.indexOf('async function executeAllTabsDataAnalysis'),main.indexOf('// ========== 定时同步')),context);const promise=context.executeAllTabsDataAnalysis([{id:'tab-1'},{id:'tab-2'},{id:'tab-3'}],'2026-11-04');assert.deepEqual(started,['tab-1','tab-2','tab-3']);release();const result=await promise;assert.equal(result.results.length,3);assert.equal(result.success,false);assert.deepEqual(notices.map(n=>n.tabId),['tab-2','tab-3'])});
test('partial sync errors immediately report the failing interface, preserve good platform saves, and fail the result',async()=>{
 const notices=[],saved=[],context=vm.createContext({console:{log(){},error(){},warn(){}},URLSearchParams,abortRangeSync:false,shopService:{getAll:()=>[{name:'测试店'}]},mainWindow:{isDestroyed:()=>false,webContents:{send(){}}},setTimeout:callback=>callback(),reportTaskError:(tab,notice)=>notices.push({tabId:tab.id,...notice}),require:()=>({...require('../simple-board'),shanghaiYesterday:()=>'2026-11-04'}),parseGradeModule:()=>({gradeName:'铜牌',gradeValue:1,gradeExpire:null}),parseScoreDetail:()=>64.7,metricService:{saveBookingTotal(){},savePromoMetrics(){},saveCallTotal(){},saveRefundMetrics(){},saveDetails(){},saveGrowthMetrics(){},upsert:row=>saved.push(row)}});
 const tab={id:'tab-5',view:{webContents:{executeJavaScript:async code=>{new vm.Script(code);if(code.includes('/gateway/merchant/general/shopinfo'))return [{shopId:1,shopName:'测试店'}];if(code.includes('/trade/order/orderlist.api'))return 0;if(code.includes('queryPromoCodeKPIsV2'))return null;if(code.includes('querycallrecordlist'))return 0;if(code.includes('/mda/v5/trade'))return {coupons:0,amount:0};return {data:[{componentId:'trafficSummaryLineTrade',body:[{variable:'view_uv',value:'10'}]}]}}}}};
 vm.runInContext(main.slice(main.indexOf('async function fetchNewOldCustomerMetrics'),main.indexOf('// 同步开始时固定')),context);
 const result=await context.executeDataAnalysis(tab,'2026-11-04');assert.equal(result.success,false);assert.equal(result.errorsReported,true);assert.equal(saved.length,2);assert.equal(notices.length,1);assert.equal(notices[0].endpoint,'/gateway/qrcode/b/promocode/queryPromoCodeKPIsV2');assert.equal(notices[0].tabId,'tab-5');assert.equal(notices[0].date,'2026-11-04');
});

test('failed bad-review list does not immediately clear the shared error dot',async()=>{const ctx=reviewContext([[{shopId:1,shopName:'测试店'}],{reviewDetails:[],errors:['HTTP 503']},{reviewDetails:[],errors:[]}]);await ctx.run('bad');assert.equal(ctx.notices.length,1);assert.equal(ctx.events.some(([channel])=>channel==='bad-review-cleared'),false)});

test('review startup waits quietly for login for both tasks and preserves real interface errors',async()=>{
 for(const mode of ['bad','good']){
  for(const response of [[],{waitingLogin:true,shops:[]},{shops:[]}]){const ctx=reviewContext([response]);const result=await ctx.run(mode);assert.equal(result.waitingLogin,true);assert.equal(result.hasErrors,false);assert.equal(ctx.notices.length,0);assert(ctx.events.some(([channel,payload])=>channel==='task-progress-update'&&payload.text==='等待登录商户后台'))}
  const ctx=reviewContext([{error:'HTTP 503',shops:[]}]);assert.equal((await ctx.run(mode)).hasErrors,true);assert.equal(ctx.notices.length,1);assert.match(ctx.notices[0].message,/503/);
 }
});

test('merchant routing and page readiness are normal waiting states, not task errors',async()=>{
 for(const mode of ['bad','good'])for(const response of [{waitingReady:true,shops:[]},{error:'路由信息未找到',shops:[]}]){const ctx=reviewContext([response]),result=await ctx.run(mode);assert.equal(result.waitingReady,true);assert.equal(result.hasErrors,false);assert.equal(ctx.notices.length,0)}
});

test('MDA business failures surface the actual reason and never overwrite saved records',async()=>{
 const notices=[],saved=[];const context=vm.createContext({console:{log(){},error(){},warn(){}},URLSearchParams,abortRangeSync:false,shopService:{getAll:()=>[{name:'测试店'}]},mainWindow:{isDestroyed:()=>false,webContents:{send(){}}},setTimeout:fn=>fn(),reportTaskError:(_,notice)=>notices.push(notice),require:()=>({...require('../simple-board'),shanghaiYesterday:()=>'2026-11-04'}),parseGradeModule:()=>null,parseScoreDetail:()=>null,metricService:{saveBookingTotal(){},savePromoMetrics(){},saveCallTotal(){},saveRefundMetrics:row=>saved.push(row),saveDetails:row=>saved.push(row),saveGrowthMetrics(){},upsert:row=>saved.push(row)}});
 const tab={id:'tab-mda',view:{webContents:{executeJavaScript:async code=>{new vm.Script(code);if(code.includes('/gateway/merchant/general/shopinfo'))return [{shopId:1,shopName:'测试店'}];if(code.includes('/trade/order/orderlist.api'))return 0;if(code.includes('queryPromoCodeKPIsV2'))return {};if(code.includes('querycallrecordlist'))return 0;return {_syncError:'HTTP 200，业务码 403：无数据权限'};}}}};
 vm.runInContext(main.slice(main.indexOf('async function fetchNewOldCustomerMetrics'),main.indexOf('// 同步开始时固定')),context);const result=await context.executeDataAnalysis(tab,'2026-11-03');assert.equal(result.success,false);assert.equal(saved.length,0);assert.equal(notices.length,4);assert(notices.every(n=>n.message.includes('无数据权限')));
});

function syncRetryContext(attempts){
 const notices=[],calls=[];
 const context=vm.createContext({abortRangeSync:false,setTimeout:fn=>fn(),tabs:new Map([['tab-1',{id:'tab-1'}]]),shopService:{getAll:()=>[{name:'测试店'}]},reportTaskError:(tab,notice)=>notices.push({tabId:tab.id,...notice}),executeDataAnalysis:async(tab,date,options)=>{calls.push({tabId:tab.id,date,options});return attempts.shift()}});
 vm.runInContext(main.slice(main.indexOf('async function executeAllTabsDataAnalysis'),main.indexOf('// ========== 定时同步'))+main.slice(main.indexOf('function reportSyncNotices'),main.indexOf('async function runScheduledSync')),context);
 return {run:()=>context.executeSingleSyncWithRetry([{id:'tab-1'}],'2026-11-04'),notices,calls};
}
const dayOutcome=(success,savedCount,message,notices=[])=>({success,savedCount,message,notices,errorsReported:notices.length>0,shopListLoaded:true,matchedShopNames:['测试店']});
test('single-day retry keeps recovered errors out of the UI',async()=>{
 const ctx=syncRetryContext([dayOutcome(false,1,'第一轮失败',[{task:'同步数据',endpoint:'/mda/v5/overview',message:'HTTP 503',date:'2026-11-04'}]),dayOutcome(true,2,'第二轮成功')]);
 const result=await ctx.run();
 assert.equal(result.success,true);assert.equal(ctx.calls.length,2);
 assert(ctx.calls.every(call=>call.options.reportErrors===false));
 assert.equal(ctx.notices.length,0);
});
test('single-day retry reports only the final failed attempt',async()=>{
 const first=[{task:'同步数据',endpoint:'/mda/v5/overview',message:'第一次 503',date:'2026-11-04'}];
 const second=[{task:'同步数据',endpoint:'/mda/v5/overview',message:'第二次 503',date:'2026-11-04'}];
 const ctx=syncRetryContext([dayOutcome(false,1,'第一轮失败',first),dayOutcome(false,3,'第二轮失败',second)]);
 const result=await ctx.run();
 assert.equal(result.success,false);assert.equal(ctx.notices.length,1);
 assert.equal(ctx.notices[0].message,'第二次 503');
});
test('single-day retry keeps the better first attempt and its errors',async()=>{
 const first=[{task:'同步数据',endpoint:'/mda/v5/overview',message:'第一轮明细报错',date:'2026-11-04'}];
 const ctx=syncRetryContext([dayOutcome(false,5,'第一轮部分成功',first),dayOutcome(false,0,'第二轮更差',[])]);
 const result=await ctx.run();
 assert.equal(result.success,false);assert.equal(result.savedCount,5);
 assert.equal(ctx.notices.length,1);assert.match(ctx.notices[0].message,/第一轮明细报错/);
});
test('range sync defers notices until automatic retries finish',()=>{
 assert.match(main,/executeAllTabsDataAnalysis\(syncTabs, currentDate, \{ reportErrors: false \}\)/);
 assert.match(main,/executeAllTabsDataAnalysis\(syncTabs, retryDate, \{ reportErrors: false \}\)/);
 assert.match(main,/if \(outcome && !outcome\.success\) reportSyncNotices\(syncTabs, outcome\.notices\)/);
});
test('range and retry syncs refresh opened tabs so newly logged-in shops are picked up',()=>{
 assert.match(main,/const refreshSyncTabs = \(\) => \{[\s\S]*?syncTabs = openTabs/);
 assert.match(main,/refreshSyncTabs\(\);\s*const progressPayload/);
 assert.match(main,/refreshSyncTabs\(\);\s*const retryDate/);
 assert.match(main,/const openTabs = \[\.\.\.tabs\.values\(\)\];\s*const retryTabs/);
});
