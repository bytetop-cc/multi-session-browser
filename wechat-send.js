const path=require('node:path')
const fs=require('node:fs/promises')
const os=require('node:os')
const {execFile}=require('node:child_process')
const {captureOverview}=require('./analysis-image')
const labels={daily:'日报',weekly:'周报',monthly:'月报'}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const quote=value=>String(value).replace(/\\/g,'\\\\').replace(/"/g,'\\"')
function friendlyError(error){
 const message=String(error?.message||error||'').trim()
 if(/-1728|assistive access|辅助访问/i.test(message))return Error('无法控制微信：请在 系统设置 → 隐私与安全性 → 辅助功能 中允许本应用控制电脑后重试')
 if(/-1743|not authorized|不允许/i.test(message))return Error('无法控制微信：请在 系统设置 → 隐私与安全性 → 自动化 中允许本应用控制“系统事件”后重试')
 if(/-600|isn't running|not running|不能获得/i.test(message))return Error('未能操作微信：请确认微信已安装并登录后重试')
 return Error('发送到微信群失败：'+message)
}
function runOsa(script,timeout=60000){
 return new Promise((resolve,reject)=>execFile('osascript',['-e',script],{timeout},(error,stdout,stderr)=>{
  if(error)return reject(friendlyError(stderr||error.message))
  resolve(String(stdout||'').trim())
 }))
}
function runPowerShell(script,timeout=60000){
 return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-Command',script],{timeout,windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}},(error,stdout,stderr)=>{
  if(error){
   const message=String(stderr||error.message||'').trim()
   if(error.killed)return reject(Error('操作微信超时：请确认微信主窗口可以正常打开后重试'))
   if(/AppActivate|MainWindowHandle|Get-Process|未能找到微信|未能启动微信|未能打开微信窗口|未能激活微信窗口/i.test(message))return reject(Error('未能打开微信窗口：请确认微信已登录，且微信主窗口可以正常显示后重试'))
   if(/SendKeys|SendWait/i.test(message))return reject(Error('无法模拟微信快捷键：请确认微信窗口可以正常输入后重试'))
   return reject(Error('发送到微信群失败：'+message))
  }
  resolve(String(stdout||'').trim())
 }))
}
function openApp(name){
 return new Promise((resolve,reject)=>execFile('open',['-a',name],error=>error?reject(error):resolve()))
}
async function activateWeChat(){
 try{await openApp('WeChat')}catch{await openApp('微信').catch(()=>{throw Error('未能启动微信，请确认已安装微信后重试')})}
}
async function detectWeChatProcess(){
 for(let attempt=0;attempt<20;attempt++){
  try{
   const name=await runOsa('tell application "System Events" to get name of first process whose bundle identifier is "com.tencent.xinWeChat"')
   if(name)return name.split(',')[0].trim()
  }catch(_){}
  await sleep(300)
 }
 return 'WeChat'
}
// Windows：SendKeys 只能打给当前前台窗口，所以发送前必须先确保微信主窗口已经
// 打开并置前（兼容最小化、关闭窗口后缩到托盘、微信未启动三种情况）。
const WIN_BOOTSTRAP=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential)]
public struct W32RECT { public int Left; public int Top; public int Right; public int Bottom; }

public static class WeChatWin {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out W32RECT rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

  public static List<IntPtr> TopWindows(uint[] pids) {
    var set = new HashSet<uint>(pids);
    var list = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (set.Contains(pid)) { list.Add(h); }
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
'@

function Get-WeChatProcess {
 Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue | Select-Object -First 1
}

function Resolve-WeChatExe([string]$path) {
 if([string]::IsNullOrWhiteSpace($path)){ return $null }
 $path=$path.Trim().Trim('"')
 try {
  if(Test-Path -LiteralPath $path -PathType Leaf){ return $path }
  if(Test-Path -LiteralPath $path -PathType Container) {
   foreach($name in @('WeChat.exe','Weixin.exe')) {
    $file=Join-Path $path $name
    if(Test-Path -LiteralPath $file){ return $file }
   }
  }
 } catch {}
 return $null
}

function Find-WeChatExe {
 $paths=@()
 try {
  foreach($key in @(
   'HKCU:\Software\Tencent\WeChat','HKCU:\Software\Tencent\Weixin',
   'HKLM:\SOFTWARE\Tencent\WeChat','HKLM:\SOFTWARE\Tencent\Weixin',
   'HKLM:\SOFTWARE\WOW6432Node\Tencent\WeChat','HKLM:\SOFTWARE\WOW6432Node\Tencent\Weixin'
  )) {
   if(-not (Test-Path -LiteralPath $key)){ continue }
   $item=Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
   if($null -eq $item){ continue }
   foreach($name in @('InstallPath','Path')) {
    if($item.$name){ $paths += [string]$item.$name }
   }
  }
  foreach($key in @(
   'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WeChat.exe',
   'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\WeChat.exe',
   'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WeChat.exe',
   'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Weixin.exe',
   'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\Weixin.exe',
   'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Weixin.exe'
  )) {
   if(-not (Test-Path -LiteralPath $key)){ continue }
   $item=Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
   if($null -eq $item){ continue }
   if($item.'(default)'){ $paths += [string]$item.'(default)' }
  }
 } catch {}
 foreach($root in @($env:ProgramFiles,[Environment]::GetEnvironmentVariable('ProgramFiles(x86)'),$env:LOCALAPPDATA)) {
  if([string]::IsNullOrWhiteSpace($root)){ continue }
  foreach($rel in @('Tencent\WeChat\WeChat.exe','Tencent\Weixin\Weixin.exe','Tencent\WeChat\Weixin.exe','Programs\Tencent\WeChat\WeChat.exe','Programs\Tencent\Weixin\Weixin.exe')) {
   $paths += (Join-Path $root $rel)
  }
 }
 foreach($path in $paths) {
  $exe=Resolve-WeChatExe $path
  if($exe){ return $exe }
 }
 return $null
}

function Find-WeChatWindow([uint32[]]$pids) {
 $best=$null
 $bestScore=-1
 foreach($h in [WeChatWin]::TopWindows($pids)) {
  $cls=''
  try {
   $sb=[System.Text.StringBuilder]::new(256)
   [void][WeChatWin]::GetClassName($h,$sb,256)
   $cls=$sb.ToString()
  } catch {}
  if($cls -like '*ChatWnd*' -or $cls -like '*Preview*' -or $cls -like '*Popover*' -or $cls -like '*SearchMsg*' -or $cls -like '*Login*'){ continue }
  $rect=[W32RECT]::new()
  if(-not [WeChatWin]::GetWindowRect($h,[ref]$rect)){ continue }
  $w=$rect.Right-$rect.Left
  $ht=$rect.Bottom-$rect.Top
  if($w -le 300 -or $ht -le 300){ continue }
  $score=0
  if($cls -eq 'mmui::MainWindow'){ $score=10000 }
  elseif($cls -eq 'WeChatMainWndForPC'){ $score=9000 }
  elseif($cls -like '*WeChatMainWnd*' -or $cls -like '*WeixinMainWnd*'){ $score=8500 }
  elseif($cls -like '*MainWnd*'){ $score=8000 }
  if([WeChatWin]::IsWindowVisible($h)){ $score+=2000 }
  $score+=($w*$ht)/1000000.0
  if($score -gt $bestScore){ $bestScore=$score; $best=$h }
 }
 return $best
}

function Show-WeChat {
 $proc=Get-WeChatProcess
 if($null -eq $proc) {
  $exe=Find-WeChatExe
  if($exe){ Start-Process -FilePath $exe | Out-Null }
  else {
   try { Start-Process 'weixin://' | Out-Null } catch { throw '未能找到微信安装目录' }
  }
  for($i=0;$i -lt 40;$i++) {
   Start-Sleep -Milliseconds 500
   $proc=Get-WeChatProcess
   if($null -ne $proc){ break }
  }
 }
 if($null -eq $proc){ throw '未能启动微信' }
 $pids=[uint32[]]@(Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
 $hwnd=$null
 for($i=0;$i -lt 40;$i++) {
  $hwnd=Find-WeChatWindow $pids
  if($null -ne $hwnd){ break }
  # 窗口被最小化到托盘时，部分版本连隐藏的主窗口都枚举不到，尝试微信的显示/隐藏热键
  if($i -eq 4 -or $i -eq 12){ try { [System.Windows.Forms.SendKeys]::SendWait('^%w') } catch {} }
  Start-Sleep -Milliseconds 500
 }
 if($null -eq $hwnd){ throw '未能打开微信窗口' }
 if([WeChatWin]::IsIconic($hwnd)){ [void][WeChatWin]::ShowWindow($hwnd,9) }
 elseif(-not [WeChatWin]::IsWindowVisible($hwnd)){ [void][WeChatWin]::ShowWindow($hwnd,5) }
 Start-Sleep -Milliseconds 300
 [void][WeChatWin]::SetForegroundWindow($hwnd)
 [void][WeChatWin]::BringWindowToTop($hwnd)
 $hwndPid=[uint32]0
 [void][WeChatWin]::GetWindowThreadProcessId($hwnd,[ref]$hwndPid)
 try { [Microsoft.VisualBasic.Interaction]::AppActivate([int]$hwndPid) } catch {}
 Start-Sleep -Milliseconds 600
 if([WeChatWin]::GetForegroundWindow() -ne $hwnd) {
  $fg=[WeChatWin]::GetForegroundWindow()
  $fgPid=[uint32]0
  $fgThread=[WeChatWin]::GetWindowThreadProcessId($fg,[ref]$fgPid)
  $current=[WeChatWin]::GetCurrentThreadId()
  if($fgThread -ne 0 -and $fgThread -ne $current) {
   try {
    [void][WeChatWin]::AttachThreadInput($current,$fgThread,$true)
    [void][WeChatWin]::ShowWindow($hwnd,9)
    [void][WeChatWin]::SetForegroundWindow($hwnd)
   } catch {
   } finally {
    [void][WeChatWin]::AttachThreadInput($current,$fgThread,$false)
   }
  }
  Start-Sleep -Milliseconds 300
 }
 if([WeChatWin]::GetForegroundWindow() -ne $hwnd){ throw '未能激活微信窗口' }
}
`
const WIN_ACTIVATE=WIN_BOOTSTRAP+String.raw`
Show-WeChat
Start-Sleep -Milliseconds 800
[System.Windows.Forms.SendKeys]::SendWait('^f')
Start-Sleep -Milliseconds 800
[System.Windows.Forms.SendKeys]::SendWait('^a')
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 1400
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
`
const WIN_PASTE=WIN_BOOTSTRAP+String.raw`
Show-WeChat
Start-Sleep -Milliseconds 400
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 1200
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
`
async function sendWindows({groupName,image,clipboard}){
 clipboard.writeText(groupName)
 await runPowerShell(WIN_ACTIVATE)
 await sleep(1600)
 clipboard.writeImage(image)
 await runPowerShell(WIN_PASTE)
}
// 搜索群名 → 打开会话 → 粘贴图片 → 发送。
async function sendToWeChat({groupName,image,clipboard,platform=process.platform}){
 if(platform==='win32')return sendWindows({groupName,image,clipboard})
 if(platform!=='darwin')throw Error('发送微信群目前支持 macOS 和 Windows')
 const {systemPreferences}=require('electron')
 if(!systemPreferences.isTrustedAccessibilityClient(false)){
  systemPreferences.isTrustedAccessibilityClient(true)
  throw Error('请在 系统设置 → 隐私与安全性 → 辅助功能 中勾选本应用后重试')
 }
 await activateWeChat()
 const processName=quote(await detectWeChatProcess())
 clipboard.writeText(groupName)
 await runOsa(`tell application "System Events"
  tell process "${processName}"
   set frontmost to true
   delay 0.8
   keystroke "f" using command down
   delay 0.8
   keystroke "a" using command down
   keystroke "v" using command down
   delay 1.4
   key code 36
  end tell
 end tell`)
 await sleep(1600)
 clipboard.writeImage(image)
 await runOsa(`tell application "System Events"
  tell process "${processName}"
   delay 0.4
   keystroke "v" using command down
   delay 1.2
   key code 36
  end tell
 end tell`)
}
function sanitizeName(value){
 return Array.from(String(value||'')).map(c=>c.charCodeAt(0)<32||'<>:"/\\|?*'.includes(c)?'_':c).join('').slice(0,120)||'对比总览'
}
function registerWechatSend({ipcMain,BrowserWindow,getWindow,settingService,clipboard,nativeImage,renderImage=captureOverview,deliver=sendToWeChat,tempDir=os.tmpdir()}){
 const active=new Set()
 const groupKey=shopName=>'wechat_group:'+shopName
 ipcMain.handle('wechat-group-get',(event,args)=>{
  const owner=getWindow()
  if(!owner||owner.isDestroyed()||event.sender!==owner.webContents)throw Error('请从 AI 分析页发送微信群')
  const shopName=String(args?.shopName||'').trim()
  if(!shopName)return ''
  return settingService.get(groupKey(shopName))||''
 })
 ipcMain.handle('wechat-send-overview',async(event,args)=>{
  const owner=getWindow()
  if(!owner||owner.isDestroyed()||event.sender!==owner.webContents)throw Error('请从 AI 分析页发送微信群')
  if(active.has(event.sender.id))throw Error('正在发送微信群，请稍候')
  const shopName=String(args?.shopName||'').trim(),groupName=String(args?.groupName||'').trim(),comparison=args?.comparison,report=args?.report
  if(!shopName)throw Error('请先选择门店')
  if(!groupName)throw Error('请填写微信群名称')
  if(groupName.length>80)throw Error('微信群名称过长')
  if(!report?.shop?.name||!labels[report.mode]||!comparison||!Array.isArray(comparison.metrics))throw Error('请先查询有效的对比总览')
  if(JSON.stringify(comparison).length>20*1024*1024)throw Error('报表数据过大，请缩短统计周期')
  active.add(event.sender.id)
  try{
   // 先记住门店与微信群的映射，即使发送失败下次也能自动带出。
   settingService.set(groupKey(shopName),groupName)
   const png=await renderImage({BrowserWindow,comparison})
   if(!png?.length)throw Error('对比总览图片生成失败')
   const image=nativeImage.createFromBuffer(png)
   if(!image||image.isEmpty())throw Error('对比总览图片生成失败')
   const periods=comparison.periods||[comparison.previous_period,comparison.current_period]
   const filePath=path.join(tempDir,'meituan-helper-overview',`${sanitizeName(shopName)}_${labels[report.mode]}_${periods.at(-1)?.end||report.period?.end||Date.now()}.png`)
   await fs.mkdir(path.dirname(filePath),{recursive:true})
   await fs.writeFile(filePath,png)
   await deliver({groupName,image,clipboard})
   return {success:true,groupName,filePath}
  }catch(error){
   throw error instanceof Error?error:friendlyError(error)
  }finally{active.delete(event.sender.id)}
 })
}
module.exports={registerWechatSend,sendToWeChat,_windowsScripts:{activate:WIN_ACTIVATE,paste:WIN_PASTE}}
