const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
test('partial board saves preserve full metrics, keep zeros, isolate platforms and store unknowns as null',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'simple-board-')),original=Module._load;
  let data;
  try {
    Module._load=function(name,...args){if(name==='electron')return {app:{getPath:()=>dir}};return original.call(this,name,...args)};
    data=require('../db');data.initDatabase();
  } finally {Module._load=original}
  const {db,metricService}=data;
  try {
    const base={shop_id:'42',shop_name:'测试店',platform:'点评',stat_date:'2026-11-07'};
    metricService.upsert({...base,orders:7,verify_uv:9,new_reviews:3,new_good_reviews:2,star:4.6,exposure:100,ask_user_cnt:3,avg_reply_duration:'12.5秒',new_buy_uv:2,new_buy_cnt:3,new_buy_amount:1146,new_buy_amount_actual:1095.6,old_buy_uv:4,old_buy_cnt:5,old_buy_amount:1342,old_buy_amount_actual:1186.3});
    metricService.upsert({...base,exposure:73,order_amount:0},{preserveMissing:true});
    let row=db.prepare('SELECT * FROM daily_metrics WHERE platform = ?').get('点评');
    assert.equal(row.exposure,73);assert.equal(row.orders,7);assert.equal(row.verify_uv,9);assert.equal(row.new_reviews,3);assert.equal(row.new_good_reviews,2);assert.equal(row.order_amount,0);
    assert.equal(row.ask_user_cnt,3);assert.equal(row.avg_reply_duration,'12.5秒');
    assert.equal(row.new_buy_uv,2);assert.equal(row.new_buy_cnt,3);assert.equal(row.new_buy_amount,1146);assert.equal(row.new_buy_amount_actual,1095.6);
    assert.equal(row.old_buy_uv,4);assert.equal(row.old_buy_cnt,5);assert.equal(row.old_buy_amount,1342);assert.equal(row.old_buy_amount_actual,1186.3);
    metricService.upsert({...base,platform:'美团',exposure:5},{preserveMissing:true});
    row=db.prepare('SELECT * FROM daily_metrics WHERE platform = ?').get('美团');
    assert.equal(row.exposure,5);assert.equal(row.new_good_reviews,null);assert.equal(row.orders,null);assert.equal(row.star,null);assert.equal(row.verify_uv,null);
    metricService.upsert({...base,new_reviews:0,new_good_reviews:0,new_bad_reviews:0,bad_reply_rate:0,star:4.9},{preserveMissing:true});
    row=db.prepare('SELECT * FROM daily_metrics WHERE platform = ?').get('点评');
    assert.equal(row.new_reviews,0);assert.equal(row.new_good_reviews,0);assert.equal(row.new_bad_reviews,0);assert.equal(row.bad_reply_rate,0);assert.equal(row.star,4.9);assert.equal(row.orders,7);
    metricService.saveDetails({shopId:'42',shopName:'测试店',platform:'点评',date:base.stat_date,requestBody:'pageType=simpleDataBoard',response:{data:[]},endpoint:'/gateway/adviser/data'});
    assert.equal(metricService.getDetails({shopId:'42',platform:'点评',startDate:base.stat_date,endDate:base.stat_date})[0].endpoint,'/gateway/adviser/data');
    assert.equal(metricService.getLatestDetailEndpoint('42','点评'),'/gateway/adviser/data');
    assert.equal(metricService.getLatestDetailEndpoint('42','美团'),'');
    const weekly=metricService.getWeeklyData({startDate:base.stat_date,endDate:base.stat_date});
    const detail=weekly.records.find(item=>item.platform==='点评');
    assert.equal(detail.ask_user_cnt,3);assert.equal(detail.avg_reply_duration,'12.5秒');
    assert.equal(detail.new_buy_uv,2);assert.equal(detail.new_buy_amount_actual,1095.6);
    assert.equal(detail.old_buy_uv,4);assert.equal(detail.old_buy_amount_actual,1186.3);
    metricService.upsert({...base,is_mock:1,orders:999});
    metricService.upsert({...base,exposure:73},{preserveMissing:true});
    row=db.prepare('SELECT * FROM daily_metrics WHERE platform = ?').get('点评');
    assert.equal(row.orders,null);assert.equal(row.is_mock,0);
    db.exec('ALTER TABLE daily_metrics DROP COLUMN new_good_reviews');
    data.initDatabase();
    row=db.prepare('SELECT * FROM daily_metrics WHERE platform = ?').get('点评');
    assert.equal(row.new_good_reviews,null);assert.equal(row.exposure,73);
    db.exec('ALTER TABLE daily_metrics DROP COLUMN ask_user_cnt');
    db.exec('ALTER TABLE daily_metrics DROP COLUMN avg_reply_duration');
    data.initDatabase();
    const columns=db.prepare('PRAGMA table_info(daily_metrics)').all().map(c=>c.name);
    assert(columns.includes('ask_user_cnt'));assert(columns.includes('avg_reply_duration'));
    row=db.prepare('SELECT * FROM daily_metrics WHERE platform = ?').get('点评');
    assert.equal(row.ask_user_cnt,null);assert.equal(row.avg_reply_duration,null);
    const customerColumns=['new_buy_uv','new_buy_cnt','new_buy_amount','new_buy_amount_actual','old_buy_uv','old_buy_cnt','old_buy_amount','old_buy_amount_actual'];
    for(const column of customerColumns)db.exec(`ALTER TABLE daily_metrics DROP COLUMN ${column}`);
    data.initDatabase();
    const migratedColumns=db.prepare('PRAGMA table_info(daily_metrics)').all().map(c=>c.name);
    for(const column of customerColumns)assert(migratedColumns.includes(column));
    row=db.prepare('SELECT * FROM daily_metrics WHERE platform = ?').get('点评');
    assert.equal(row.new_buy_uv,null);assert.equal(row.old_buy_amount_actual,null);
    data.initDatabase();
  } finally {db.close();fs.rmSync(dir,{recursive:true,force:true})}
});
