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

// ---------------------------------------------------------------------------
// Windows：不再“搜索后盲按回车”。整套流程通过 UI Automation 精确定位控件：
// 1. 找到微信主窗口（支持最小化 / 最小化到托盘），必要时恢复并置前；
// 2. 聚焦搜索框，粘贴完整的群名，等待搜索结果；
// 3. 只点击“名称完全一致”的搜索结果；
// 4. 校验当前会话标题与群名一致后才粘贴图片、按回车发送；
// 5. 任意一步对不上就取消发送，避免发错群。
// ---------------------------------------------------------------------------
const WINDOWS_UI_SCRIPT=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName Microsoft.VisualBasic
  Add-Type -AssemblyName System.Drawing
} catch {
  throw 'ERR:UIA_FAILED'
}

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential)]
public struct W32RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}

public static class W32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out W32RECT rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);

  public static void Raise(IntPtr h) {
    SetForegroundWindow(h);
  }

  public static List<IntPtr> TopWindows(uint[] pids) {
    var result = new List<IntPtr>();
    var set = new HashSet<uint>(pids);
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (set.Contains(pid)) { result.Add(h); }
      return true;
    }, IntPtr.Zero);
    return result;
  }
}
'@

$AE=[System.Windows.Automation.AutomationElement]
$TS=[System.Windows.Automation.TreeScope]
$CT=[System.Windows.Automation.ControlType]
$editCond=[System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty,$CT::Edit)
$textCond=[System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty,$CT::Text)
$listCond=[System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty,$CT::List)
$cellCond=[System.Windows.Automation.PropertyCondition]::new($AE::ClassNameProperty,'mmui::ChatSessionCell')
$popoverCond=[System.Windows.Automation.PropertyCondition]::new($AE::ClassNameProperty,'mmui::SearchContentPopover')
$trueCond=[System.Windows.Automation.Condition]::TrueCondition
$searchNames=@('搜索','Search')
$sessionNames=@('会话','Session')
$inputNames=@('输入','Enter')
[void][W32]::SetProcessDPIAware()

function Same-El($a,$b) {
  if($null -eq $a -or $null -eq $b){ return $false }
  try {
    $ra=$a.GetRuntimeId()
    $rb=$b.GetRuntimeId()
    return ([string]::Join(',',$ra) -eq [string]::Join(',',$rb))
  } catch { return $false }
}

function Click-Point([int]$x,[int]$y) {
  $old=$null
  try { $old=[System.Windows.Forms.Cursor]::Position } catch {}
  [void][W32]::SetCursorPos($x,$y)
  Start-Sleep -Milliseconds 50
  [W32]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [W32]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 150
  if($null -ne $old){ try { [System.Windows.Forms.Cursor]::Position=$old } catch {} }
}

function Click-El($el) {
  if($null -eq $el){ throw 'ERR:ELEMENT_NOT_FOUND' }
  $r=$el.Current.BoundingRectangle
  if($r.Width -gt 0 -and $r.Height -gt 0) {
    Click-Point ([int]($r.X + $r.Width/2)) ([int]($r.Y + $r.Height/2))
    return
  }
  $p=$null
  try {
    if($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$p)) {
      $p.Invoke()
      Start-Sleep -Milliseconds 250
      return
    }
  } catch {}
  $p=$null
  try {
    if($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$p)) {
      $p.Select()
      Start-Sleep -Milliseconds 250
      return
    }
  } catch {}
  throw 'ERR:ELEMENT_NOT_VISIBLE'
}

function Test-Foreground($hwnd) {
  $fg=[W32]::GetForegroundWindow()
  return ($fg.ToInt64() -eq ([IntPtr]$hwnd).ToInt64())
}

function Force-Foreground($hwnd) {
  $h=[IntPtr]$hwnd
  if(Test-Foreground $h){ return $true }
  [W32]::Raise($h)
  [void][W32]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 120
  if(Test-Foreground $h){ return $true }
  $wpid=[uint32]0
  [void][W32]::GetWindowThreadProcessId($h,[ref]$wpid)
  try { [Microsoft.VisualBasic.Interaction]::AppActivate([int]$wpid) } catch {}
  Start-Sleep -Milliseconds 200
  if(Test-Foreground $h){ return $true }
  $fg=[W32]::GetForegroundWindow()
  $tpid=[uint32]0
  $fgThread=[W32]::GetWindowThreadProcessId($fg,[ref]$tpid)
  $cur=[W32]::GetCurrentThreadId()
  if($fgThread -ne 0) {
    try {
      [void][W32]::AttachThreadInput($cur,$fgThread,$true)
      [void][W32]::SetForegroundWindow($h)
      [void][W32]::BringWindowToTop($h)
    } finally {
      [void][W32]::AttachThreadInput($cur,$fgThread,$false)
    }
  }
  Start-Sleep -Milliseconds 150
  return (Test-Foreground $h)
}

function Test-FocusElement($el) {
  $f=$AE::FocusedElement
  for($i=0;$i -lt 8;$i++) {
    if($null -eq $f){ return $false }
    if(Same-El $f $el){ return $true }
    $f=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($f)
  }
  return $false
}

function Focus-El($el,$hwnd) {
  if($null -eq $el){ return $false }
  if(-not (Force-Foreground $hwnd)){ return $false }
  try { $el.SetFocus() } catch { try { Click-El $el } catch { return $false } }
  Start-Sleep -Milliseconds 220
  if(Test-FocusElement $el){ return $true }
  try { Click-El $el } catch { return $false }
  Start-Sleep -Milliseconds 280
  return (Test-FocusElement $el)
}

function Set-ClipboardText([string]$text) {
  for($i=0;$i -lt 5;$i++) {
    try {
      [System.Windows.Forms.Clipboard]::SetText($text)
      $check=[System.Windows.Forms.Clipboard]::GetText()
      if($check -ceq $text){ return }
    } catch {}
    Start-Sleep -Milliseconds 150
  }
  throw 'ERR:CLIPBOARD_FAILED'
}

function Find-WeChatWindow {
  $procs=@(Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue)
  if($procs.Count -eq 0){ return $null }
  $pids=[uint32[]]@($procs | ForEach-Object { [uint32]$_.Id })
  $wins=@([W32]::TopWindows($pids))
  $best=$null
  $bestScore=-1000000.0
  foreach($h in $wins) {
    $cls=''
    $title=''
    try {
      $sb=[System.Text.StringBuilder]::new(256)
      [void][W32]::GetClassName($h,$sb,256)
      $cls=$sb.ToString()
      $tb=[System.Text.StringBuilder]::new(256)
      [void][W32]::GetWindowText($h,$tb,256)
      $title=$tb.ToString()
    } catch {}
    $r=[W32RECT]::new()
    [void][W32]::GetWindowRect($h,[ref]$r)
    $w=$r.Right-$r.Left
    $ht=$r.Bottom-$r.Top
    if($w -le 40 -or $ht -le 40){ continue }
    $score=0.0
    if($cls -eq 'mmui::MainWindow'){ $score=1000 }
    elseif($cls -eq 'WeChatMainWndForPC'){ $score=900 }
    elseif($cls -like '*WeChatMainWnd*'){ $score=850 }
    elseif($cls -like '*WeixinMainWnd*'){ $score=850 }
    elseif($title -eq '微信' -or $title -eq 'WeChat' -or $title -eq 'Weixin'){ $score=700 }
    else { $score=100 }
    if($cls -like '*ChatWnd*'){ $score=-500 }
    if($cls -like '*Preview*'){ $score=-500 }
    if($cls -like '*Popover*'){ $score=-500 }
    if($cls -like '*SearchMsg*'){ $score=-500 }
    $score += ([double]($w * $ht)) / 1000000.0
    if($score -gt $bestScore) {
      $bestScore=$score
      $best=[pscustomobject]@{ Handle=$h; Class=$cls; Title=$title; Width=$w; Height=$ht }
    }
  }
  if($null -ne $best -and $bestScore -gt 0){ return $best }
  foreach($p in $procs) {
    if($p.MainWindowHandle -ne 0) {
      return [pscustomobject]@{ Handle=[IntPtr]$p.MainWindowHandle; Class=''; Title=$p.MainWindowTitle; Width=0; Height=0 }
    }
  }
  return $null
}

function Start-WeChatExe {
  $roots=@()
  if($env:ProgramFiles){ $roots += $env:ProgramFiles }
  $pf86=[Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if($pf86){ $roots += $pf86 }
  if($env:LOCALAPPDATA){ $roots += $env:LOCALAPPDATA }
  $relatives=@(
    'Tencent\WeChat\WeChat.exe',
    'Tencent\Weixin\Weixin.exe',
    'Tencent\WeChat\Weixin.exe',
    'Programs\Tencent\WeChat\WeChat.exe',
    'Programs\Tencent\Weixin\Weixin.exe'
  )
  foreach($root in $roots) {
    if([string]::IsNullOrWhiteSpace($root)){ continue }
    foreach($rel in $relatives) {
      $p=Join-Path $root $rel
      if(Test-Path -LiteralPath $p) {
        try { Start-Process -FilePath $p | Out-Null } catch {}
        return
      }
    }
  }
}

function Wake-WeChat {
  try { [System.Windows.Forms.SendKeys]::SendWait('^%w') } catch {}
  Start-Sleep -Milliseconds 1200
}

function Get-WeChatWindow {
  $win=Find-WeChatWindow
  if($null -ne $win){ return $win }
  $procs=@(Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue)
  if($procs.Count -eq 0){ Start-WeChatExe }
  for($i=0;$i -lt 40;$i++) {
    Start-Sleep -Milliseconds 500
    $win=Find-WeChatWindow
    if($null -ne $win){ return $win }
    if($i -eq 4 -or $i -eq 12){ Wake-WeChat }
  }
  return $null
}

function Get-WinElement($hwnd) {
  $el=$null
  try { $el=$AE::FromHandle([IntPtr]$hwnd) } catch { $el=$null }
  if($null -eq $el){ throw 'ERR:UIA_FAILED' }
  return $el
}

function Restore-WeChatWindow($meta) {
  $h=[IntPtr]$meta.Handle
  $hidden=-not ([W32]::IsWindowVisible($h))
  $min=[W32]::IsIconic($h)
  if($min){ [void][W32]::ShowWindow($h,9) }
  elseif($hidden){ [void][W32]::ShowWindow($h,5) }
  Start-Sleep -Milliseconds 350
  [W32]::Raise($h)
  $ok=Force-Foreground $h
  if(-not $ok){ throw 'ERR:FOCUS_FAILED' }
  Start-Sleep -Milliseconds 250
  if($hidden){ return 'HIDDEN' }
  if($min){ return 'MINIMIZED' }
  return 'NORMAL'
}

function Restore-UserWindow($prev,$hwnd,$state) {
  if($state -eq 'MINIMIZED'){ [void][W32]::ShowWindow([IntPtr]$hwnd,6) }
  elseif($state -eq 'HIDDEN'){ [void][W32]::ShowWindow([IntPtr]$hwnd,0) }
  $p=([IntPtr]$prev).ToInt64()
  $h=([IntPtr]$hwnd).ToInt64()
  if($p -ne 0 -and $p -ne $h) {
    try { [void][W32]::SetForegroundWindow([IntPtr]$prev) } catch {}
  }
}

function Find-SearchEdit($winEl) {
  $wr=$winEl.Current.BoundingRectangle
  $candidates=@()
  $edits=$winEl.FindAll($TS::Descendants,$editCond)
  foreach($e in $edits) {
    $n=[string]$e.Current.Name
    $cls=[string]$e.Current.ClassName
    $isName=($searchNames -contains $n)
    $isClass=($cls -like '*XValidatorTextEdit*')
    if($isName -or $isClass) {
      $r=$e.Current.BoundingRectangle
      if($r.Width -gt 0 -and $r.Height -gt 0) {
        $left=($r.X -lt ($wr.X + $wr.Width*0.6))
        $candidates += [pscustomobject]@{ El=$e; Left=$left; Class=$isClass }
      }
    }
  }
  if($candidates.Count -gt 0) {
    $pref=$candidates | Where-Object { $_.Left -and $_.Class } | Select-Object -First 1
    if($null -eq $pref){ $pref=$candidates | Where-Object { $_.Left } | Select-Object -First 1 }
    if($null -eq $pref){ $pref=$candidates[0] }
    return $pref.El
  }
  $all=$winEl.FindAll($TS::Descendants,$trueCond)
  foreach($e in $all) {
    $n=[string]$e.Current.Name
    $cls=[string]$e.Current.ClassName
    if(($searchNames -contains $n) -and ($cls -like '*XButton*')) {
      try { Click-El $e } catch {}
      Start-Sleep -Milliseconds 500
      $edits=$winEl.FindAll($TS::Descendants,$editCond)
      foreach($x in $edits) {
        if(($searchNames -contains [string]$x.Current.Name) -or ([string]$x.Current.ClassName -like '*XValidatorTextEdit*')){ return $x }
      }
      return $null
    }
  }
  return $null
}

function Find-SessionPane($winEl) {
  $lists=$winEl.FindAll($TS::Descendants,$listCond)
  $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker
  foreach($l in $lists) {
    if($sessionNames -contains [string]$l.Current.Name) {
      $box=$walker.GetParent($l)
      $main=$null
      if($null -ne $box){ $main=$walker.GetParent($box) }
      return [pscustomobject]@{ List=$l; Box=$box; Main=$main }
    }
  }
  return $null
}

function Find-ChatInput($winEl) {
  $edits=$winEl.FindAll($TS::Descendants,$editCond)
  $named=$null
  foreach($e in $edits) {
    $id=[string]$e.Current.AutomationId
    $cls=[string]$e.Current.ClassName
    if($id -ceq 'chat_input_field' -or $cls -like '*ChatInputField*'){ return $e }
    if(($inputNames -contains [string]$e.Current.Name) -and $null -eq $named){ $named=$e }
  }
  return $named
}

function Normalize-Title([string]$title) {
  if($null -eq $title){ return '' }
  $t=$title
  $t=$t -replace '按住鼠标.*$',''
  $t=$t -replace '长按鼠标.*$',''
  return $t.Trim()
}

function Test-NameMatch([string]$title,[string]$target) {
  if([string]::IsNullOrWhiteSpace($title)){ return $false }
  $t=(Normalize-Title $title) -replace '\s+',' '
  $g=($target -replace '\s+',' ').Trim()
  if($t -ceq $g){ return $true }
  if($t -ceq ('<em>'+$g+'</em>')){ return $true }
  if($t -match ('^'+[regex]::Escape($g)+'\s*[（(]\d+[)）]\s*$')){ return $true }
  return $false
}

function Get-ChatPane($winEl) {
  $sp=Find-SessionPane $winEl
  if($null -eq $sp -or $null -eq $sp.Main){ return $null }
  $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker
  $child=$walker.GetFirstChild($sp.Main)
  $seen=$false
  while($null -ne $child) {
    if(Same-El $child $sp.Box) { $seen=$true }
    elseif($seen) { return $child }
    $child=$walker.GetNextSibling($child)
  }
  return $null
}

function Get-ChatTitle($winEl) {
  $input=Find-ChatInput $winEl
  if($null -ne $input) {
    $id=[string]$input.Current.AutomationId
    $cls=[string]$input.Current.ClassName
    $is4x=($id -ceq 'chat_input_field') -or ($cls -like '*ChatInputField*')
    if($is4x) {
      $n=Normalize-Title ([string]$input.Current.Name)
      if($n.Length -gt 0 -and ($inputNames -notcontains $n)){ return $n }
      $texts=$winEl.FindAll($TS::Descendants,$textCond)
      foreach($t in $texts) {
        $tid=[string]$t.Current.AutomationId
        if($tid.Length -gt 0 -and $tid.EndsWith('current_chat_name_label')) {
          $tn=Normalize-Title ([string]$t.Current.Name)
          if($tn.Length -gt 0){ return $tn }
        }
      }
      return $null
    }
  }
  $pane=Get-ChatPane $winEl
  if($null -ne $pane) {
    $t=$pane.FindFirst($TS::Descendants,$textCond)
    if($null -ne $t) {
      $tn=Normalize-Title ([string]$t.Current.Name)
      if($tn.Length -gt 0 -and $tn.Length -le 120){ return $tn }
    }
  }
  return $null
}

function Test-ChatHeaderName($winEl,$groupName) {
  # 3.x 兜底：在聊天面板顶部区域查找与群名完全一致的标题文本
  $pane=Get-ChatPane $winEl
  if($null -eq $pane){ return $false }
  $paneRect=$pane.Current.BoundingRectangle
  if($paneRect.Height -le 0){ return $false }
  $limit=$paneRect.Y + [Math]::Max(72.0,($paneRect.Height*0.08))
  try { $texts=$pane.FindAll($TS::Descendants,$textCond) } catch { return $false }
  foreach($t in $texts) {
    $r=$t.Current.BoundingRectangle
    if($r.Height -le 0){ continue }
    if($r.Y -gt $limit){ continue }
    if(Test-NameMatch ([string]$t.Current.Name) $groupName){ return $true }
  }
  return $false
}

function Wait-Verify($winEl,$groupName) {
  $sawMismatch=$false
  for($i=0;$i -lt 10;$i++) {
    $t=$null
    try { $t=Get-ChatTitle $winEl } catch { $t=$null }
    if(-not [string]::IsNullOrWhiteSpace($t)) {
      if(Test-NameMatch $t $groupName){ return 'VERIFIED' }
      $sawMismatch=$true
    }
    try { if(Test-ChatHeaderName $winEl $groupName){ return 'VERIFIED' } } catch {}
    Start-Sleep -Milliseconds 250
  }
  if($sawMismatch){ return 'MISMATCH' }
  return 'UNVERIFIED'
}

function Find-ResultItem($scope,$groupName,$wr,$leftOnly) {
  if($null -eq $scope){ return $null }
  $target=$groupName.Trim()
  $items=$scope.FindAll($TS::Descendants,$trueCond)
  $nameMatch=$null
  $strongMatch=$null
  foreach($it in $items) {
    if($null -eq $it){ continue }
    $cls=[string]$it.Current.ClassName
    if($cls -like '*SearchMessageCellView*'){ continue }
    $n=[string]$it.Current.Name
    $id=[string]$it.Current.AutomationId
    $r=$it.Current.BoundingRectangle
    if($r.Width -le 0 -or $r.Height -le 0){ continue }
    if($leftOnly -and $r.X -ge ($wr.X + $wr.Width*0.6)){ continue }
    if($id.Length -gt 0 -and $id.EndsWith('_'+$target)) {
      if((Test-NameMatch $n $target) -or ($id -like '*search_item_*')) {
        if($id -like '*_group_*'){ return $it }
        if($null -eq $strongMatch){ $strongMatch=$it }
      }
    }
    if(Test-NameMatch $n $target) {
      if($n.Trim() -ceq ('<em>'+$target+'</em>')){ return $it }
      if($id -like '*search_item_group_*'){ return $it }
      if($null -eq $nameMatch){ $nameMatch=$it }
    }
  }
  if($null -ne $strongMatch){ return $strongMatch }
  return $nameMatch
}

function Find-SearchResult($winEl,$groupName) {
  $wr=$winEl.Current.BoundingRectangle
  $target=$groupName.Trim()
  $pop=$winEl.FindFirst($TS::Descendants,$popoverCond)
  if($null -ne $pop) {
    # 4.x 搜索浮层存在时只认浮层内的精确结果，避免点到底下被遮住的会话列表
    return (Find-ResultItem $pop $groupName $wr $false)
  }
  try {
    $top=$AE::RootElement.FindFirst($TS::Children,$popoverCond)
    if($null -ne $top){ return (Find-ResultItem $top $groupName $wr $false) }
  } catch {}
  $cells=$winEl.FindAll($TS::Descendants,$cellCond)
  foreach($c in $cells) {
    if([string]$c.Current.AutomationId -ceq ('session_item_'+$target)){ return $c }
  }
  $sp=Find-SessionPane $winEl
  if($null -ne $sp -and $null -ne $sp.Box) {
    $found=Find-ResultItem $sp.Box $groupName $wr $true
    if($null -ne $found){ return $found }
  }
  return (Find-ResultItem $winEl $groupName $wr $true)
}

function Wait-Result($winEl,$groupName,$tries) {
  for($i=0;$i -lt $tries;$i++) {
    $r=$null
    try { $r=Find-SearchResult $winEl $groupName } catch { $r=$null }
    if($null -ne $r){ return $r }
    Start-Sleep -Milliseconds 300
  }
  return $null
}

function Paste-SearchName($search,$hwnd,$groupName) {
  if(-not (Focus-El $search $hwnd)){ throw 'ERR:SEARCH_FOCUS_FAILED' }
  try { [System.Windows.Forms.SendKeys]::SendWait('^a') } catch {}
  Start-Sleep -Milliseconds 120
  Set-ClipboardText $groupName
  try { [System.Windows.Forms.SendKeys]::SendWait('^v') } catch { throw 'ERR:SEARCH_INPUT_FAILED' }
  Start-Sleep -Milliseconds 900
}

function Search-And-Open($winEl,$hwnd,$groupName,$winClass) {
  $search=Find-SearchEdit $winEl
  if($null -eq $search){ throw 'ERR:SEARCH_BOX_NOT_FOUND' }
  Paste-SearchName $search $hwnd $groupName
  $result=Wait-Result $winEl $groupName 10
  if($null -eq $result -and $winClass -eq 'WeChatMainWndForPC') {
    # 3.x 某些版本需要先按 Ctrl+F 才会进入全局搜索
    try { [System.Windows.Forms.SendKeys]::SendWait('{ESC}') } catch {}
    Start-Sleep -Milliseconds 200
    try { [System.Windows.Forms.SendKeys]::SendWait('^f') } catch {}
    Start-Sleep -Milliseconds 350
    $search=Find-SearchEdit $winEl
    if($null -ne $search) {
      Paste-SearchName $search $hwnd $groupName
      $result=Wait-Result $winEl $groupName 10
    }
  }
  if($null -ne $result) {
    if(-not (Force-Foreground $hwnd)){ throw 'ERR:FOCUS_FAILED' }
    Click-El $result
    Start-Sleep -Milliseconds 800
    return 'CLICKED'
  }
  # 找不到“完全同名”的搜索结果时，只有在搜索框确实保持焦点的情况下才按回车，
  # 且随后必须通过会话标题校验，绝不盲发。
  if(-not (Test-FocusElement $search)) {
    if(-not (Focus-El $search $hwnd)){ throw 'ERR:SEARCH_FOCUS_FAILED' }
  }
  if(-not (Force-Foreground $hwnd)){ throw 'ERR:FOCUS_FAILED' }
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Milliseconds 800
  return 'ENTERED'
}
`

const WINDOWS_OPEN_SCRIPT=WINDOWS_UI_SCRIPT+String.raw`
$groupName=$env:WECHAT_GROUP
if($null -eq $groupName){ throw 'ERR:NO_GROUP' }
$groupName=$groupName.Trim()
if($groupName.Length -eq 0){ throw 'ERR:NO_GROUP' }

$prev=[W32]::GetForegroundWindow()
$meta=Get-WeChatWindow
if($null -eq $meta){ throw 'ERR:WECHAT_NOT_FOUND' }
$hwnd=[IntPtr]$meta.Handle
$state='NORMAL'
try {
  $state=Restore-WeChatWindow $meta
  $winEl=Get-WinElement $hwnd
  $mode=Search-And-Open $winEl $hwnd $groupName $meta.Class
  $ver=Wait-Verify $winEl $groupName
  if($mode -eq 'ENTERED') {
    if($ver -ne 'VERIFIED'){ throw 'ERR:TARGET_NOT_FOUND' }
  } elseif($ver -ne 'VERIFIED') {
    throw 'ERR:CHAT_NOT_VERIFIED'
  }
  Write-Output ('STATE:'+$state)
} catch {
  Restore-UserWindow $prev $hwnd $state
  throw
}
if($prev.ToInt64() -ne 0 -and $prev.ToInt64() -ne $hwnd.ToInt64()) {
  try { [void][W32]::SetForegroundWindow($prev) } catch {}
}
`

const WINDOWS_SEND_SCRIPT=WINDOWS_UI_SCRIPT+String.raw`
$groupName=$env:WECHAT_GROUP
if($null -eq $groupName){ throw 'ERR:NO_GROUP' }
$groupName=$groupName.Trim()
if($groupName.Length -eq 0){ throw 'ERR:NO_GROUP' }
$restore=$env:WECHAT_RESTORE

$prev=[W32]::GetForegroundWindow()
$meta=Get-WeChatWindow
if($null -eq $meta){ throw 'ERR:WECHAT_NOT_FOUND' }
$hwnd=[IntPtr]$meta.Handle
try {
  $null=Restore-WeChatWindow $meta
  $winEl=Get-WinElement $hwnd
  $ver=Wait-Verify $winEl $groupName
  if($ver -ne 'VERIFIED'){ throw 'ERR:CHAT_CHANGED' }

  $input=Find-ChatInput $winEl
  if($null -eq $input){ throw 'ERR:INPUT_NOT_FOUND' }
  if(-not (Focus-El $input $hwnd)){ throw 'ERR:INPUT_FOCUS_FAILED' }
  if(-not (Force-Foreground $hwnd)){ throw 'ERR:FOCUS_FAILED' }

  $is4x=([string]$input.Current.AutomationId -ceq 'chat_input_field') -or ([string]$input.Current.ClassName -like '*ChatInputField*')

  [System.Windows.Forms.SendKeys]::SendWait('^v')
  Start-Sleep -Milliseconds 1200

  if($is4x) {
    $after=$null
    $vp2=$null
    try {
      if($input.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$vp2)){ $after=$vp2.Current.Value }
    } catch {}
    if($null -ne $after -and [string]::IsNullOrEmpty($after)) {
      try { [System.Windows.Forms.SendKeys]::SendWait('^v') } catch {}
      Start-Sleep -Milliseconds 1000
      try { if($null -ne $vp2){ $after=$vp2.Current.Value } } catch {}
    }
    if($null -ne $after -and [string]::IsNullOrEmpty($after)){ throw 'ERR:PASTE_FAILED' }
  }

  $ver2=Wait-Verify $winEl $groupName
  if($ver2 -ne 'VERIFIED'){ throw 'ERR:CHAT_CHANGED' }
  if(-not (Force-Foreground $hwnd)){ throw 'ERR:FOCUS_FAILED' }
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Milliseconds 500
} catch {
  Restore-UserWindow $prev $hwnd $restore
  throw
}
Restore-UserWindow $prev $hwnd $restore
Write-Output 'OK'
`

const WINDOWS_ERRORS={
 NO_GROUP:'微信群名称不能为空',
 WECHAT_NOT_FOUND:'未能找到微信窗口：请先打开并登录微信（可以最小化到托盘，但不能退出登录）',
 WECHAT_START_FAILED:'未能启动微信：请手动打开并登录微信后重试',
 UIA_FAILED:'无法读取微信界面控件：请确认微信已正常登录后重试',
 SEARCH_BOX_NOT_FOUND:'未能定位微信搜索框：请确认微信已登录且主窗口已打开后重试',
 SEARCH_FOCUS_FAILED:'微信搜索框未能获得焦点，已取消发送',
 SEARCH_INPUT_FAILED:'未能把群名输入微信搜索框，已取消发送',
 CLIPBOARD_FAILED:'无法写入剪贴板：请关闭占用剪贴板的程序后重试',
 CHAT_NOT_VERIFIED:'无法确认已打开目标群，已取消发送',
 CHAT_CHANGED:'发送前目标会话被切换，已取消发送',
 INPUT_NOT_FOUND:'未能定位群聊输入框，已取消发送',
 INPUT_FOCUS_FAILED:'群聊输入框未能获得焦点，已取消发送',
 FOCUS_FAILED:'微信窗口未能获得焦点，已取消发送',
 ELEMENT_NOT_FOUND:'微信界面元素不存在，已取消发送',
 ELEMENT_NOT_VISIBLE:'微信界面元素不可见，已取消发送',
 PASTE_FAILED:'图片没有粘贴进微信群输入框，已取消发送',
 TIMEOUT:'操作微信超时，已取消发送'
}
function friendlyWindowsError(error,groupName){
 const code=String(error?.code||'')
 if(code==='TARGET_NOT_FOUND')return Error(`未能打开群「${groupName}」：请检查群名是否与微信中一字不差（已取消发送）`)
 if(code&&WINDOWS_ERRORS[code])return Error(WINDOWS_ERRORS[code])
 const detail=String(error?.message||error||'').replace(/ERR:[A-Z_]+/g,'').replace(/\s+/g,' ').trim()
 return Error('发送到微信群失败'+(detail?`：${detail.slice(0,180)}`:'，请重试'))
}
async function writePowerShell(file,script){
 const bom=Buffer.from([0xef,0xbb,0xbf])
 await fs.writeFile(file,Buffer.concat([bom,Buffer.from(script,'utf8')]))
}
async function ensureWindowsScripts(){
 const dir=path.join(os.tmpdir(),'meituan-helper-wechat')
 await fs.mkdir(dir,{recursive:true})
 const openPath=path.join(dir,'open-chat.ps1')
 const sendPath=path.join(dir,'send-image.ps1')
 await Promise.all([writePowerShell(openPath,WINDOWS_OPEN_SCRIPT),writePowerShell(sendPath,WINDOWS_SEND_SCRIPT)])
 return {openPath,sendPath}
}
function runPowerShellFile(file,env={},timeout=40000){
 return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',file],{timeout,windowsHide:true,env:{...process.env,...env}},(error,stdout,stderr)=>{
  if(error){
   const message=String(stderr||error.message||'').trim()
   const wrapped=Error(message||'发送到微信群失败')
   const match=message.match(/ERR:([A-Z_]+)/)
   wrapped.code=match?match[1]:(error.killed?'TIMEOUT':'')
   return reject(wrapped)
  }
  resolve(String(stdout||'').trim())
 }))
}
async function sendWindows({groupName,image,clipboard}){
 const scripts=await ensureWindowsScripts()
 let state=''
 try{
  state=await runPowerShellFile(scripts.openPath,{WECHAT_GROUP:groupName},60000)
 }catch(error){
  throw friendlyWindowsError(error,groupName)
 }
 const restore=/STATE:(MINIMIZED|HIDDEN|NORMAL)/.exec(state)?.[1]||'NORMAL'
 clipboard.writeImage(image)
 try{
  await runPowerShellFile(scripts.sendPath,{WECHAT_GROUP:groupName,WECHAT_RESTORE:restore},40000)
 }catch(error){
  throw friendlyWindowsError(error,groupName)
 }
}
// ---------------------------------------------------------------------------
// macOS：微信 4.x 主界面是自绘 UI，无障碍(AX)只能拿到窗口本身。因此改用
// “截图 → macOS Vision OCR → 合成鼠标/键盘事件”：
// 1. 先恢复并置前微信主窗口（支持关闭窗口后只剩菜单栏图标、最小化等情况）；
// 2. 先看当前会话标题是否已经是目标群；
// 3. 否则在左侧会话列表逐屏查找，再退到 通讯录 → 群聊 查找；
// 4. 点击后必须再次 OCR 确认会话标题一致，才允许粘贴图片；
// 5. 粘贴后确认输入框已有内容才按回车；任何一步确认不了就取消发送。
// ---------------------------------------------------------------------------
const MAC_OCR_SCRIPT=String.raw`function run(argv) {
  ObjC.import('Vision');
  ObjC.import('Foundation');
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $());
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = 0;
  req.usesLanguageCorrection = true;
  req.recognitionLanguages = $(['zh-Hans', 'en-US']);
  const ok = handler.performRequestsError($([req]), $());
  if (!ok) return '[]';
  const out = [];
  const results = req.results;
  for (let i = 0; i < results.count; i++) {
    const obs = results.objectAtIndex(i);
    const cands = obs.topCandidates(1);
    if (cands.count === 0) continue;
    const c = cands.objectAtIndex(0);
    const b = obs.boundingBox;
    out.push({text: c.string.js, x: b.origin.x, y: b.origin.y, w: b.size.width, h: b.size.height, conf: c.confidence});
  }
  return JSON.stringify(out);
}`;
const MAC_UI_SCRIPT=String.raw`function run(argv) {
  ObjC.import('CoreGraphics');
  ObjC.import('Foundation');
  const cmd = argv[0];
  const pump = 0.05;
  if (cmd === 'click') {
    const x = Number(argv[1]);
    const y = Number(argv[2]);
    $.CGEventPost(0, $.CGEventCreateMouseEvent($(), 5, $.CGPointMake(x, y), 0));
    $.NSThread.sleepForTimeInterval(pump);
    $.CGEventPost(0, $.CGEventCreateMouseEvent($(), 1, $.CGPointMake(x, y), 0));
    $.NSThread.sleepForTimeInterval(pump);
    $.CGEventPost(0, $.CGEventCreateMouseEvent($(), 2, $.CGPointMake(x, y), 0));
    return 'ok';
  }
  if (cmd === 'scroll') {
    const x = Number(argv[1]);
    const y = Number(argv[2]);
    const amount = Number(argv[3]);
    const count = Math.max(1, Number(argv[4] || 1));
    $.CGEventPost(0, $.CGEventCreateMouseEvent($(), 5, $.CGPointMake(x, y), 0));
    $.NSThread.sleepForTimeInterval(pump);
    for (let i = 0; i < count; i++) {
      $.CGEventPost(0, $.CGEventCreateScrollWheelEvent($(), 1, 1, amount));
      $.NSThread.sleepForTimeInterval(pump);
    }
    return 'ok';
  }
  if (cmd === 'key') {
    const code = Number(argv[1]);
    const flags = Number(argv[2] || 0);
    const down = $.CGEventCreateKeyboardEvent($(), code, true);
    const up = $.CGEventCreateKeyboardEvent($(), code, false);
    if (flags) {
      $.CGEventSetFlags(down, flags);
      $.CGEventSetFlags(up, flags);
    }
    $.CGEventPost(0, down);
    $.NSThread.sleepForTimeInterval(pump);
    $.CGEventPost(0, up);
    return 'ok';
  }
  return 'unknown';
}`;
let macScripts=null
async function ensureMacScripts(){
 if(macScripts)return macScripts
 const dir=path.join(os.tmpdir(),'meituan-helper-wechat-mac')
 await fs.mkdir(dir,{recursive:true})
 const ocrPath=path.join(dir,'ocr.js')
 const uiPath=path.join(dir,'ui.js')
 await Promise.all([fs.writeFile(ocrPath,MAC_OCR_SCRIPT,'utf8'),fs.writeFile(uiPath,MAC_UI_SCRIPT,'utf8')])
 macScripts={dir,ocrPath,uiPath}
 return macScripts
}
function runJxaFile(file,args=[],timeout=30000){
 return new Promise((resolve,reject)=>execFile('osascript',['-l','JavaScript',file,...args],{timeout},(error,stdout,stderr)=>{
  if(error){
   const wrapped=Error(String(stderr||error.message||'').trim()||'macOS 自动化脚本执行失败')
   wrapped.code=error.killed?'TIMEOUT':'MAC_SCRIPT_FAILED'
   return reject(wrapped)
  }
  resolve(String(stdout||'').trim())
 }))
}
async function macRunUI(args,timeout=20000){
 const scripts=await ensureMacScripts()
 return runJxaFile(scripts.uiPath,args,timeout)
}
function macError(message,code){
 const error=Error(message)
 error.macMessage=true
 if(code)error.code=code
 return error
}
let macShotSeq=0
async function macCapture(region,timeout=20000){
 const scripts=await ensureMacScripts()
 const file=path.join(scripts.dir,`shot-${process.pid}-${Date.now()}-${++macShotSeq}.png`)
 await new Promise((resolve,reject)=>execFile('/usr/sbin/screencapture',['-x','-R',`${Math.round(region.x)},${Math.round(region.y)},${Math.round(region.w)},${Math.round(region.h)}`,file],{timeout},error=>error?reject(error):resolve()))
 return file
}
async function macOcr(region){
 const file=await macCapture(region)
 try{
  const scripts=await ensureMacScripts()
  let list=[]
  try{list=JSON.parse(await runJxaFile(scripts.ocrPath,[file])||'[]')}catch(_){list=[]}
  if(!Array.isArray(list))return []
  return list.map(item=>{
   const nx=Number(item.x),ny=Number(item.y),nw=Number(item.w),nh=Number(item.h)
   return {
    text:String(item.text||'').trim(),
    conf:Number(item.conf||0),
    x:region.x+(nx+nw/2)*region.w,
    y:region.y+(1-ny-nh/2)*region.h,
    left:region.x+nx*region.w,
    top:region.y+(1-ny-nh)*region.h,
    right:region.x+(nx+nw)*region.w,
    bottom:region.y+(1-ny)*region.h
   }
  }).filter(item=>item.text)
 }finally{
  fs.unlink(file).catch(()=>{})
 }
}
function normalizeWeChatName(value){
 return String(value||'').replace(/[​-‍﻿]/g,'').normalize('NFKC').replace(/\s+/g,'').replace(/[.…⋯‥·•‧]+$/g,'')
}
function chatTitleMatches(title,groupName){
 const target=normalizeWeChatName(groupName),value=normalizeWeChatName(title)
 if(!target||!value||value.length<target.length)return false
 if(value===target)return true
 return value.slice(0,target.length)===target&&/^\(\d+\)$/.test(value.slice(target.length))
}
function listRowScore(text,groupName){
 const target=normalizeWeChatName(groupName),value=normalizeWeChatName(text)
 if(!target||!value)return -1
 if(value===target)return 1000+Math.min(value.length,80)
 if(value.length>=4&&value.length<target.length&&target.startsWith(value))return 100+Math.min(value.length,80)
 return -1
}
async function macPrepareWindow(){
 const processName=quote(await detectWeChatProcess())
 let previous={running:false,visible:false,minimized:false,prevApp:''}
 try{
  const state=await runOsa(`tell application "System Events"
   set prevApp to ""
   try
    set prevApp to name of first application process whose frontmost is true
   end try
   if exists process "${processName}" then
    tell process "${processName}"
     set wasVisible to visible
     set wasMin to false
     repeat with x in windows
      try
       if (name of x) is "微信" or (name of x) is "WeChat" then set wasMin to (value of attribute "AXMinimized" of x)
      end try
     end repeat
     return "RUNNING|" & wasVisible & "|" & wasMin & "|" & prevApp
    end tell
   else
    return "STOPPED|" & prevApp
   end if
  end tell`)
  const parts=state.split('|')
  if(parts[0]==='RUNNING')previous={running:true,visible:parts[1]==='true',minimized:parts[2]==='true',prevApp:parts.slice(3).join('|')}
  else previous.prevApp=parts.slice(1).join('|')
 }catch(_){}
 await activateWeChat()
 await sleep(600)
 let meta=''
 for(let attempt=0;attempt<4;attempt++){
  try{
   meta=await runOsa(`tell application "System Events"
    tell process "${processName}"
     set w to missing value
     repeat with x in windows
      try
       if (name of x) is "微信" or (name of x) is "WeChat" then set w to x
      end try
     end repeat
     if w is missing value then return "MISSING"
     try
      set value of attribute "AXMinimized" of w to false
     end try
     try
      set frontmost to true
     end try
     try
      perform action "AXRaise" of w
     end try
     delay 0.4
     set p to position of w
     set s to size of w
     return "OK|" & (item 1 of p) & "|" & (item 2 of p) & "|" & (item 1 of s) & "|" & (item 2 of s)
    end tell
   end tell`)
  }catch(_){meta=''}
  if(meta&&meta!=='MISSING')break
  await sleep(400)
 }
 if(!meta||meta==='MISSING')throw macError('未能打开微信主窗口：请先打开并登录微信后重试','WINDOW_NOT_FOUND')
 const parts=meta.split('|')
 const bounds={x:Number(parts[1]),y:Number(parts[2]),w:Number(parts[3]),h:Number(parts[4])}
 if(!(bounds.w>=560&&bounds.h>=420))throw macError('微信主窗口太小，请把窗口放大后重试','WINDOW_TOO_SMALL')
 return {processName,bounds,previous}
}
async function restoreMacWindow(state){
 if(!state)return
 const {processName,previous}=state
 const actions=[]
 if(previous.minimized)actions.push(`try
   tell process "${processName}"
    repeat with x in windows
     try
      if (name of x) is "微信" or (name of x) is "WeChat" then set value of attribute "AXMinimized" of x to true
     end try
    end repeat
   end tell
  end try`)
 if(previous.running&&!previous.visible)actions.push(`try
   set visible of process "${processName}" to false
  end try`)
 if(previous.prevApp&&previous.prevApp!=='WeChat'&&previous.prevApp!=='微信')actions.push(`try
   set frontmost of first process whose name is "${quote(previous.prevApp)}" to true
  end try`)
 if(!actions.length)return
 await runOsa(`tell application "System Events"
  ${actions.join('\n')}
 end tell`).catch(()=>{})
}
async function readMacChatTitle(bounds){
 const paneW=macPaneWidth(bounds)
 const region={x:bounds.x+paneW+2,y:bounds.y,w:bounds.w-paneW-8,h:80}
 const observations=await macOcr(region)
 return observations.filter(item=>item.y<=bounds.y+50).map(item=>item.text)
}
async function waitMacChatTitle(bounds,groupName,attempts=4,delay=350){
 for(let attempt=0;attempt<attempts;attempt++){
  const texts=await readMacChatTitle(bounds)
  if(texts.some(text=>chatTitleMatches(text,groupName)))return texts
  if(attempt<attempts-1)await sleep(delay)
 }
 return null
}
function macPaneWidth(bounds){
 return Math.min(306,Math.max(200,Math.round(bounds.w*0.37)))
}
function macPaneRegion(bounds){
 return {x:bounds.x,y:bounds.y+52,w:macPaneWidth(bounds),h:bounds.h-70}
}
function macScrollPoint(bounds){
 return {x:bounds.x+Math.round(macPaneWidth(bounds)/2),y:bounds.y+Math.round(bounds.h/2)}
}
function macInputRegion(bounds){
 const paneW=macPaneWidth(bounds)
 return {x:bounds.x+paneW+3,y:bounds.y+bounds.h-202,w:bounds.w-paneW-13,h:180}
}
const macDigest=value=>require('node:crypto').createHash('md5').update(value).digest('hex')
async function macPaneHash(region){
 const file=await macCapture(region)
 try{return macDigest(await fs.readFile(file))}
 finally{fs.unlink(file).catch(()=>{})}
}
async function macScrollToTop(bounds){
 const region=macPaneRegion(bounds),point=macScrollPoint(bounds)
 let previous=''
 for(let attempt=0;attempt<14;attempt++){
  const hash=await macPaneHash(region)
  if(attempt>0&&hash===previous)return
  previous=hash
  await macRunUI(['scroll',String(point.x),String(point.y),'55','12'])
  await sleep(220)
 }
}
function macPageCandidates(observations,region,groupName){
 const candidates=new Map()
 for(const item of observations){
  if(item.x<region.x+60||item.x>region.x+region.w-4)continue
  const score=listRowScore(item.text,groupName)
  if(score<0)continue
  const key=`${Math.round(item.x/10)}:${Math.round(item.y/10)}`
  const current=candidates.get(key)
  if(!current||current.score<score)candidates.set(key,{x:item.x,y:item.y,score,text:item.text})
 }
 return [...candidates.values()].sort((a,b)=>b.score-a.score)
}
async function macScanAndOpen(bounds,groupName,{maxPages=12,open}){
 await macScrollToTop(bounds)
 const region=macPaneRegion(bounds),point=macScrollPoint(bounds)
 let previous=''
 for(let page=0;page<maxPages;page++){
  const observations=await macOcr(region)
  const candidates=macPageCandidates(observations,region,groupName)
  if(candidates.length){
   const result=await open(candidates)
   if(result===true)return true
   if(result==='abort')return false
  }
  const signature=observations.map(item=>`${Math.round(item.x)}:${Math.round(item.y)}:${item.text}`).join('|')
  if(page>0&&signature===previous)break
  previous=signature
  await macRunUI(['scroll',String(point.x),String(point.y),'-55','12'])
  await sleep(300)
 }
 return false
}
async function macTryListCandidates(bounds,candidates,groupName){
 for(const candidate of candidates.slice(0,3)){
  try{await macRunUI(['click',String(Math.round(candidate.x)),String(Math.round(candidate.y))])}catch(_){continue}
  await sleep(500)
  if(await waitMacChatTitle(bounds,groupName,3,350))return true
 }
 return false
}
async function macClickRail(bounds,offsetY){
 await macRunUI(['click',String(bounds.x+28),String(bounds.y+offsetY)])
 await sleep(650)
}
async function macReadGroupCard(bounds,groupName){
 const paneW=macPaneWidth(bounds)
 const region={x:bounds.x+paneW+10,y:bounds.y+60,w:bounds.w-paneW-20,h:Math.round(bounds.h*0.65)}
 const observations=await macOcr(region)
 const title=observations.find(item=>chatTitleMatches(item.text,groupName))
 const button=observations.find(item=>item.text.replace(/\s+/g,'')==='进入群聊')
 if(!title||!button)return null
 return button
}
function macFindGroupEntry(observations,pane){
 const matches=observations.filter(item=>{
  const label=item.text.replace(/^[^0-9A-Za-z一-鿿]+/,'').replace(/\s+/g,'').replace(/^[vV](?=群聊)/,'')
  return label==='群聊'||/^群聊\d+$/.test(label)
 })
 const right=pane.x+pane.w*0.75
 return matches.find(item=>observations.some(other=>/^\d{1,4}$/.test(other.text.replace(/\s+/g,''))&&Math.abs(other.y-item.y)<14&&other.x>right))||matches.find(item=>item.y<pane.y+300)||null
}
async function macOpenContactsGroup(bounds,groupName){
 const pane=macPaneRegion(bounds)
 try{
  await macClickRail(bounds,173)
  await sleep(300)
  await macScrollToTop(bounds)
  let entry=null,observations=[]
  for(let attempt=0;attempt<3&&!entry;attempt++){
   observations=await macOcr(pane)
   entry=macFindGroupEntry(observations,pane)
   if(!entry)await sleep(400)
  }
  if(!entry)return false
  const leading=(entry.text.match(/^[^\p{L}\p{N}]+/u)||[''])[0]
  let collapsed=false
  if(/[>〉›»＞]/.test(leading))collapsed=true
  else if(!/[∨⌄▼vV♥♦◆•]/.test(leading))collapsed=observations.some(item=>/公众号、服务号|企业微信联系人/.test(item.text)&&item.y>entry.y&&item.y<entry.y+320)
  if(collapsed){
   await macRunUI(['click',String(Math.round(entry.x)),String(Math.round(entry.y))])
   await sleep(700)
  }
  return await macScanAndOpen(bounds,groupName,{maxPages:8,open:async candidates=>{
   for(const candidate of candidates.slice(0,3)){
    await macRunUI(['click',String(Math.round(candidate.x)),String(Math.round(candidate.y))])
    await sleep(700)
    const button=await macReadGroupCard(bounds,groupName)
    if(!button)continue
    await macRunUI(['click',String(Math.round(button.x)),String(Math.round(button.y))])
    await sleep(700)
    if(await waitMacChatTitle(bounds,groupName,4,350))return true
    // 已经离开通讯录进入了会话页，无法继续换候选，直接结束这次尝试。
    return 'abort'
   }
   return false
  }})
 }finally{
  // 无论成功、失败都回到左侧聊天列表，避免把用户的界面留在通讯录。
  await macClickRail(bounds,127).catch(()=>{})
 }
}
async function sendMac({groupName,image,clipboard}){
 const {systemPreferences}=require('electron')
 if(!systemPreferences.isTrustedAccessibilityClient(false)){
  systemPreferences.isTrustedAccessibilityClient(true)
  throw macError('请在 系统设置 → 隐私与安全性 → 辅助功能 中勾选本应用后重试','ACCESSIBILITY')
 }
 let screen='unknown'
 try{screen=systemPreferences.getMediaAccessStatus('screen')}catch(_){}
 if(screen!=='granted'){
  // not-determined 时先触发一次系统授权提示，再给出明确指引。
  if(screen==='not-determined'){try{await macCapture({x:0,y:0,w:16,h:16},8000)}catch(_){}}
  throw macError('无法读取微信窗口：请在 系统设置 → 隐私与安全性 → 屏幕录制 中允许本应用，然后重新打开本应用再试','SCREEN_PERMISSION')
 }
 await ensureMacScripts()
 const state=await macPrepareWindow()
 const {bounds}=state
 try{
  let opened=Boolean(await waitMacChatTitle(bounds,groupName,3,400))
  if(!opened){
   opened=await macScanAndOpen(bounds,groupName,{maxPages:12,open:candidates=>macTryListCandidates(bounds,candidates,groupName)})
  }
  if(!opened)opened=await macOpenContactsGroup(bounds,groupName)
  if(!opened)throw macError(`未能找到或打开群「${groupName}」：请确认群名与微信中一字不差、关闭微信中打开的弹窗，或先在微信里手动打开该群一次后重试（已取消发送）`,'TARGET_NOT_FOUND')
  const inputX=bounds.x+Math.round(bounds.w*0.55)
  const inputY=bounds.y+bounds.h-100
  await macRunUI(['click',String(inputX),String(inputY)])
  await sleep(350)
  const inputRegion=macInputRegion(bounds)
  const before=await macOcr(inputRegion)
  const placeholder=/长按鼠标|语音输入|输入消息|发送消息/
  if(!before.some(item=>placeholder.test(item.text)))throw macError('微信输入框里还有未发送的内容，请先清空后重试（已取消发送）','INPUT_DIRTY')
  if(!(await waitMacChatTitle(bounds,groupName,2,300)))throw macError('发送前会话发生了变化，已取消发送','CHAT_CHANGED')
  clipboard.writeImage(image)
  await macRunUI(['key','9',String(1<<20)])
  await sleep(1200)
  const after=await macOcr(inputRegion)
  if(!after.length)throw macError('未能读取微信输入框：请确认微信窗口没有被其他窗口遮挡后重试（已取消发送）','INPUT_UNREADABLE')
  if(after.some(item=>placeholder.test(item.text)))throw macError('图片没能粘贴到微信输入框，已取消发送，请重试','PASTE_FAILED')
  if(!(await waitMacChatTitle(bounds,groupName,2,300)))throw macError('发送前会话发生了变化，已取消发送','CHAT_CHANGED')
  await macRunUI(['key','36','0'])
  await sleep(900)
  let sent=false
  for(let attempt=0;attempt<3&&!sent;attempt++){
   const check=await macOcr(inputRegion)
   sent=check.some(item=>placeholder.test(item.text))
   if(!sent)await sleep(500)
  }
  if(!sent)throw macError('已按下回车，但未能确认消息已发送，请打开微信检查，避免重复发送','SEND_UNVERIFIED')
 }finally{
  await restoreMacWindow(state)
 }
}
async function sendToWeChat({groupName,image,clipboard,platform=process.platform}){
 if(platform==='win32')return sendWindows({groupName,image,clipboard})
 if(platform!=='darwin')throw Error('发送微信群目前支持 macOS 和 Windows')
 try{
  return await sendMac({groupName,image,clipboard})
 }catch(error){
  if(error?.macMessage)throw error
  throw friendlyError(error)
 }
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
  if(/[\u0000-\u001f]/.test(groupName))throw Error('微信群名称包含非法字符')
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
module.exports={registerWechatSend,sendToWeChat,friendlyWindowsError,_windowsScripts:{open:WINDOWS_OPEN_SCRIPT,send:WINDOWS_SEND_SCRIPT},_macScripts:{ocr:MAC_OCR_SCRIPT,ui:MAC_UI_SCRIPT},_macTitleMatches:chatTitleMatches,_macListRowScore:listRowScore,_macSend:sendMac,_macDebug:{macOcr,macPaneRegion,macScrollToTop,macScanAndOpen,macPageCandidates,macPrepareWindow,restoreMacWindow,macRunUI,waitMacChatTitle,macOpenContactsGroup}}
