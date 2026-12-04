const test=require('node:test');
const assert=require('node:assert/strict');
const {SCHEDULE_TIME,WINDOW_MINUTES,shanghaiNow,yesterday,inScheduleWindow}=require('../sync-schedule');
test('schedule time is 08:30 Shanghai with a five minute window',()=>{
 assert.equal(SCHEDULE_TIME,'08:30');assert.equal(WINDOW_MINUTES,5);
 for(const [time,expected] of [['08:29',false],['08:30',true],['08:33',true],['08:34',true],['08:35',false],['07:59',false],['09:00',false]])assert.equal(inScheduleWindow(time),expected,time);
});
test('shanghai now converts UTC timestamps and yesterday handles month and leap boundaries',()=>{
 assert.deepEqual(shanghaiNow(new Date('2026-11-26T00:30:00Z')),{date:'2026-11-26',time:'08:30'});
 assert.deepEqual(shanghaiNow(new Date('2026-11-25T16:30:00Z')),{date:'2026-11-26',time:'00:30'});
 assert.equal(yesterday('2026-11-26'),'2026-11-25');
 assert.equal(yesterday('2026-03-01'),'2026-02-28');
 assert.equal(yesterday('2028-03-01'),'2028-02-29');
});
