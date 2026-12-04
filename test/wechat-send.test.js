const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {registerWechatSend,sendToWeChat,friendlyWindowsError,_windowsScripts}=require('../wechat-send');
const report={shop:{name:'测试店'},mode:'weekly',period:{start:'2026-11-16',end:'2026-11-22'}};
const comparison={periods:[{start:'2026-11-09',end:'2026-11-15'},{start:'2026-11-16',end:'2026-11-22'}],metrics:[{key:'exposure',module:'流量数据',label:'曝光人数',unit:'人',values:[100,200]}]};
function setup({tempDir,deliver}={}){
 const settings=new Map(),handlers={},owner={isDestroyed:()=>false,webContents:{id:7}};
 let delivered=null,rendered=null;
 registerWechatSend({
  ipcMain:{handle:(name,fn)=>{handlers[name]=fn}},
  BrowserWindow:class{},
  getWindow:()=>owner,
  settingService:{get:key=>settings.get(key)||'',set:(key,value)=>settings.set(key,value)},
  clipboard:{writeText:()=>{},writeImage:()=>{}},
  nativeImage:{createFromBuffer:()=>({isEmpty:()=>false})},
  renderImage:async input=>{rendered=input.comparison;return Buffer.from('PNG-DATA')},
  deliver:deliver||(async payload=>{delivered=payload}),
  tempDir
 });
 return {handlers,owner,settings,delivered:()=>delivered,rendered:()=>rendered};
}
test('wechat send saves the shop group mapping, renders the image and delivers it',async()=>{
 const tempDir=await fs.mkdtemp(path.join(os.tmpdir(),'wechat-send-'));
 try{
  const {handlers,owner,settings,delivered,rendered}=setup({tempDir});
  assert.equal(await handlers['wechat-group-get']({sender:owner.webContents},{shopName:'测试店'}),'');
  const result=await handlers['wechat-send-overview']({sender:owner.webContents},{shopName:'测试店',groupName:' 测试微信群 ',report,comparison});
  assert.equal(result.success,true);assert.equal(result.groupName,'测试微信群');
  assert.equal(settings.get('wechat_group:测试店'),'测试微信群');
  assert.equal(await handlers['wechat-group-get']({sender:owner.webContents},{shopName:'测试店'}),'测试微信群');
  assert.equal(rendered(),comparison);
  assert.equal(delivered().groupName,'测试微信群');
  assert.equal(delivered().image.isEmpty(),false);
  const info=await fs.stat(result.filePath);assert(info.size>0);
 }finally{await fs.rm(tempDir,{recursive:true,force:true})}
});
test('wechat send validates input and keeps the mapping when delivery fails',async()=>{
 const tempDir=await fs.mkdtemp(path.join(os.tmpdir(),'wechat-send-'));
 try{
  const {handlers,owner,settings}=setup({tempDir,deliver:async()=>{throw Error('未能操作微信')}});
  await assert.rejects(handlers['wechat-send-overview']({sender:{id:8}},{shopName:'测试店',groupName:'群',report,comparison}),/AI 分析页/);
  await assert.rejects(handlers['wechat-send-overview']({sender:owner.webContents},{shopName:'测试店',groupName:' ',report,comparison}),/微信群名称/);
  await assert.rejects(handlers['wechat-send-overview']({sender:owner.webContents},{shopName:'测试店',groupName:'群',report,comparison:{}}),/有效的对比总览/);
  await assert.rejects(handlers['wechat-send-overview']({sender:owner.webContents},{shopName:'测试店',groupName:'新群',report,comparison}),/未能操作微信/);
  assert.equal(settings.get('wechat_group:测试店'),'新群');
 }finally{await fs.rm(tempDir,{recursive:true,force:true})}
});

test('wechat send supports macOS and Windows shortcuts and rejects other platforms',async()=>{
 await assert.rejects(sendToWeChat({groupName:'群',image:null,clipboard:{writeText:()=>{},writeImage:()=>{}},platform:'linux'}),/macOS 和 Windows/);
});

test('windows send errors explain whether the group or the window was missing',()=>{
 const missingGroup=friendlyWindowsError({code:'TARGET_NOT_FOUND'},'测试福利群');
 assert.match(missingGroup.message,/测试福利群/);
 assert.match(missingGroup.message,/一字不差/);
 const noWindow=friendlyWindowsError({code:'WECHAT_NOT_FOUND'},'测试福利群');
 assert.match(noWindow.message,/打开并登录微信/);
 assert.match(noWindow.message,/最小化/);
 const fallback=friendlyWindowsError({code:'',message:'ERR:UNKNOWN\nstack'},'群');
 assert.match(fallback.message,/发送到微信群失败/);
});

test('windows scripts use exact search, title verification and no blind enter',()=>{
 for(const script of [_windowsScripts.open,_windowsScripts.send]){
  assert.match(script,/UIAutomationClient/);
  assert.match(script,/TryGetCurrentPattern/);
 }
 assert.match(_windowsScripts.open,/Wait-Verify/);
 assert.match(_windowsScripts.open,/CHAT_NOT_VERIFIED/);
 assert.match(_windowsScripts.open,/ShowWindow/);
 assert.match(_windowsScripts.open,/STATE:/);
 assert.match(_windowsScripts.send,/CHAT_CHANGED/);
 assert.match(_windowsScripts.send,/PASTE_FAILED/);
 assert.match(_windowsScripts.send,/\^v/);
});

test('mac chat title matching tolerates member counts but rejects similar groups',()=>{
 const {_macTitleMatches,_macListRowScore}=require('../wechat-send');
 assert.equal(_macTitleMatches('测试福利群（115）','测试福利群'),true);
 assert.equal(_macTitleMatches('测试福利群 (6)','测试福利群'),true);
 assert.equal(_macTitleMatches(' 测试 福利群（6） ','测试福利群'),true);
 assert.equal(_macTitleMatches('测试福利群2（115）','测试福利群'),false);
 assert.equal(_macTitleMatches('测试福利','测试福利群'),false);
 assert.equal(_macTitleMatches('理财规划助手','测试福利群'),false);
 assert.equal(_macListRowScore('测试福利群','测试福利群')>=1000,true);
 assert.equal(_macListRowScore('测试福利群…','测试福利群')>=1000,true);
 assert.equal(_macListRowScore('WeOPC社区交流群⋯.','WeOPC社区交流群16群')>=100,true);
 assert.equal(_macListRowScore('WeOPC社区交流群….','WeOPC社区交流群16群')>=100,true);
 assert.equal(_macListRowScore('测试福利','测试福利群')>=100,true);
 assert.equal(_macListRowScore('测试福利群2','测试福利群'),-1);
 assert.equal(_macListRowScore('理财规划助手','测试福利群'),-1);
});

test('mac send verifies the chat title with OCR before pasting and pressing enter',()=>{
 const {_macSend,_macScripts}=require('../wechat-send');
 assert.match(_macScripts.ocr,/VNRecognizeTextRequest/);
 assert.match(_macScripts.ocr,/recognitionLanguages/);
 assert.match(_macScripts.ui,/CGEventCreateMouseEvent/);
 assert.match(_macScripts.ui,/CGEventCreateScrollWheelEvent/);
 const source=String(_macSend);
 assert.match(source,/waitMacChatTitle/);
 assert.match(source,/INPUT_DIRTY/);
 assert.match(source,/PASTE_FAILED/);
 assert.match(source,/CHAT_CHANGED/);
 assert.match(source,/'36'/);
 assert.match(source,/SEND_UNVERIFIED/);
 assert.doesNotMatch(source,/keystroke "v"/);
});
