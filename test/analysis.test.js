const test=require('node:test'),assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module')
const core=require('../analysis-core')
const {FORMULA_VERSION}=require('../analysis-formula')
test('period boundaries and missing data',()=>{
 const weeks=core.periods('weekly','2026-01-01');assert.equal(weeks.length,7);assert.equal(weeks[6].start,'2025-12-29');assert.equal(weeks[6].end,'2026-01-04')
 const months=core.periods('monthly','2024-02-10');assert.equal(months.length,12);assert.equal(months[11].end,'2024-02-29');assert.equal(months[0].start,'2023-03-01')
 assert.equal(core.summarize([]).order_amount,null);assert.equal(core.summarize([{order_amount:0}]).order_amount,0)
 assert.throws(()=>core.periods('daily','2026-02-30'))
 assert.equal(core.endpoint,undefined);assert.equal(core.requestAnalysis,undefined);assert.equal(core.analysisRequestBody,undefined);assert.equal(core.DEFAULT_PROMPT,undefined)
})
test('single-shop report, formula run, immutable snapshots, retry and persistence',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'analysis-test-'));const original=Module._load
 Module._load=function(name,...args){if(name==='electron')return {app:{getPath:()=>dir}};return original.call(this,name,...args)}
 let data
 try{data=require('../db');data.initDatabase()}finally{Module._load=original}
 const {db,metricService}=data
 try{
 const {createAnalysisService}=require('../analysis-service');let service=createAnalysisService({db})
 assert.equal(service.config,undefined);assert.equal(service.saveConfig,undefined)
 const groupId=service.saveGroup({name:'区域一',shops:['门店甲']})
 const metric={shop_id:'101',shop_name:'门店甲',stat_date:'2026-11-04',exposure:17,visits:2,orders:0,order_amount:0,verify_uv:0,verify_amount:0,order_coupons:0,verify_coupons:0,star:4.2,new_reviews:0,new_good_reviews:0,new_bad_reviews:0,bad_reply_rate:0}
 const previous={...metric,stat_date:'2026-11-03',exposure:30,visits:5,orders:2,order_amount:200,verify_uv:2,verify_amount:180,order_coupons:2,verify_coupons:2}
 metricService.upsert({...previous,platform:'点评'})
 metricService.upsert({...previous,platform:'美团',exposure:40,visits:8,orders:3,order_amount:300,verify_uv:3,verify_amount:260,order_coupons:3,verify_coupons:3})
 metricService.upsert({...metric,platform:'点评'})
 metricService.upsert({...metric,platform:'美团',exposure:61,visits:12,orders:5,order_amount:750,verify_uv:5,verify_amount:750,order_coupons:5,verify_coupons:3,new_reviews:2,new_good_reviews:2})
 metricService.saveCallTotal({shopId:'101',shopName:'门店甲',date:metric.stat_date,total:3})
 metricService.saveRefundMetrics({shopId:'101',platform:'美团',date:metric.stat_date,coupons:0,amount:0})
 const aliasGroup=service.saveGroup({name:'括号映射',shops:['门店（甲）']});assert.equal(service.report({groupId:aliasGroup,mode:'daily',anchor:'2026-11-04'}).summary.exposure,78)
 const query={groupId,mode:'daily',anchor:'2026-11-04'},snapshot=service.report(query)
 assert.equal(snapshot.summary.exposure,78);assert.equal(snapshot.shop_metrics.shop_call_totals.total,3);assert.equal(snapshot.trend.length,7);assert.equal(snapshot.trend.at(-1).order_amount,snapshot.summary.order_amount);assert.equal(snapshot.trend[0].order_amount,null);assert.equal(snapshot.coverage.observed_shop_days,1);assert.equal(snapshot.recent_daily.length,30)
 const first=await service.run(query)
 assert.equal(first.status,'success');assert.equal(first.model,FORMULA_VERSION);assert.equal(first.prompt,'');assert.match(first.result,/老板，上面是/);assert.match(first.result,/日报/);assert.equal(first.snapshot.summary.exposure,78)
 metricService.upsert({...metric,platform:'美团',exposure:200})
 const retry=await service.run({retryId:first.id})
 assert.equal(retry.status,'success');assert.equal(retry.retry_of,first.id);assert.equal(retry.snapshot.summary.exposure,78);assert.equal(service.report(query).summary.exposure,217);assert.equal(service.history(groupId).length,2)
 assert.equal(service.runRecord(first.id).result,first.result)
 await assert.rejects(service.run({...query,anchor:'2026-11-06'}),/没有已同步数据/)
 db.prepare("INSERT INTO analysis_runs(group_id,group_name,mode,anchor,start_date,end_date,prompt,snapshot_json,model,status) VALUES(1,'组','daily','2026-11-04','2026-11-04','2026-11-04','x','{}','x','running')").run();service=createAnalysisService({db});assert.equal(service.history(groupId)[0].status,'failed')
 const Database=require('better-sqlite3'),reopened=new Database(db.name);try{const restored=createAnalysisService({db:reopened});assert.equal(restored.runRecord(retry.id).result,retry.result)}finally{reopened.close()}
 }finally{db.close();fs.rmSync(dir,{recursive:true,force:true})}
})
