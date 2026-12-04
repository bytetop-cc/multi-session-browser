// 定时同步的纯时间工具：统一按亚洲/上海时区计算，避免系统时区不同导致跑错日期。
// 只在每天 08:30 执行；给 5 分钟窗口以兼容休眠唤醒或启动稍晚。
const SCHEDULE_TIME='08:30'
const WINDOW_MINUTES=5
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,hourCycle:'h23'})
function shanghaiNow(now=new Date()){
 const parts=Object.fromEntries(formatter.formatToParts(now).filter(part=>part.type!=='literal').map(part=>[part.type,part.value]))
 return {date:`${parts.year}-${parts.month}-${parts.day}`,time:`${parts.hour}:${parts.minute}`}
}
function yesterday(date){
 const value=new Date(date+'T00:00:00Z')
 value.setUTCDate(value.getUTCDate()-1)
 return value.toISOString().slice(0,10)
}
function inScheduleWindow(time){
 const [hour,minute]=String(time).split(':').map(Number),start=SCHEDULE_TIME.split(':').reduce((sum,value,index)=>sum+Number(value)*(index===0?60:1),0)
 const current=hour*60+minute
 return current>=start&&current<start+WINDOW_MINUTES
}
module.exports={SCHEDULE_TIME,WINDOW_MINUTES,shanghaiNow,yesterday,inScheduleWindow}
