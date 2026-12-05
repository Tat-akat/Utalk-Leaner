# Utalk 口语自动跑 —— 一键部署（Windows 10/11，免安装）
# 用法：右键「使用 PowerShell 运行」，或在 一键部署.bat 里双击。
# 可选参数：-Port 8787  -SkipLogin  -SkipOpen  -ForceRuntime（强制重新下载便携 Node）
param(
  [int]$Port = 8787,
  [switch]$SkipLogin,
  [switch]$SkipOpen,
  [switch]$ForceRuntime
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Root = Split-Path -Parent $PSScriptRoot          # utalk\ 目录
$NodeVer = 'v24.21.0'

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }

Say "== Utalk 口语自动跑 · 一键部署 ==" 'Cyan'
Say "目录: $Root"

# 1) Node 运行时（便携优先 → PATH → 自动下载）
$node = Join-Path $Root 'runtime\node.exe'
if ($ForceRuntime -or -not (Test-Path $node)) {
  if (-not $ForceRuntime) { $node = (Get-Command node -ErrorAction SilentlyContinue).Source }
  if (-not $node -or -not (Test-Path $node)) {
    Say "未找到 Node，下载便携版 $NodeVer …" 'Yellow'
    $zip = Join-Path $env:TEMP "node-$NodeVer-win-x64.zip"
    $url = "https://nodejs.org/dist/$NodeVer/node-$NodeVer-win-x64.zip"
    if (-not (Test-Path $zip)) { Invoke-WebRequest $url -OutFile $zip -UseBasicParsing }
    Say "解压到 $Root\runtime …"
    $tmp = Join-Path $env:TEMP "node-$NodeVer-extract"
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    Expand-Archive $zip -DestinationPath $tmp -Force
    New-Item -ItemType Directory -Force -Path (Join-Path $Root 'runtime') | Out-Null
    Copy-Item (Join-Path $tmp "node-$NodeVer-win-x64\*") (Join-Path $Root 'runtime') -Recurse -Force
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    $node = Join-Path $Root 'runtime\node.exe'
  }
}
if (-not (Test-Path $node)) { throw "Node 运行时不可用：$node" }
Say "Node: $node  ($(& $node -v))" 'Green'

# 1.5) ffmpeg（语音题必需：把 TTS 的 wav 转成 16k 单声道 PCM）
$ff = $env:UTALK_FFMPEG
if (-not $ff -or -not (Test-Path $ff)) { $c = Join-Path $Root 'bin\ffmpeg.exe'; if (Test-Path $c) { $ff = $c } }
if (-not $ff -or -not (Test-Path $ff)) { $g = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source; if ($g) { $ff = $g } }
if ($ff) {
  Say "ffmpeg: $ff" 'Green'
} else {
  Say "警告：没找到 ffmpeg。选择题/内容课不受影响，但所有口语题会在转码这一步失败。" 'Yellow'
  Say "  三种修法任选：① 把 ffmpeg.exe 放到 $Root\bin\；② 设环境变量 UTALK_FFMPEG 指向 ffmpeg.exe；③ 把 ffmpeg 加进 PATH。" 'Yellow'
}

# 2) 登录态（cookie）
$ck = Join-Path $Root 'cookies.json'
$needLogin = $true
if (Test-Path $ck) {
  try {
    $j = Get-Content $ck -Raw | ConvertFrom-Json
    $exp = [int64]$j.SSOExpireTime
    $needLogin = (-not $j.jwt) -or ($exp -gt 0 -and $exp -lt [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() + 3600)
    if (-not $needLogin) { Say "登录态有效（openId $($j.openId)）" 'Green' }
  } catch { $needLogin = $true }
}
if ($needLogin -and -not $SkipLogin) {
  Say "需要登录：接下来会打开浏览器，请在其中登录 Utalk（登录完成脚本会自动抓取）…" 'Yellow'
  & $node (Join-Path $Root 'login.mjs') --out $ck --profile (Join-Path $Root '.browser') --wait 300
  if ($LASTEXITCODE -ne 0) { Say "登录未完成，先跳过；稍后可再运行 deploy.ps1 或 node login.mjs" 'Yellow' }
}

# 3) 启动本地控制台
$health = "http://127.0.0.1:$Port/api/health"
$alive = $false
try { $h = Invoke-RestMethod $health -TimeoutSec 3; $alive = $h.ok } catch { }
if (-not $alive) {
  Say "启动控制台 (端口 $Port) …" 'Yellow'
  Start-Process -FilePath $node -ArgumentList @((Join-Path $Root 'server.mjs'), "$Port") -WorkingDirectory $Root -WindowStyle Hidden
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    try { $h = Invoke-RestMethod $health -TimeoutSec 2; if ($h.ok) { $alive = $true; break } } catch { }
  }
}
if (-not $alive) { throw "控制台没起来（端口 $Port 被占用？换 -Port）" }
Say "控制台就绪: http://127.0.0.1:$Port" 'Green'

# 4) 带插件的浏览器启动器
$bat = Join-Path $Root '打开Utalk(带插件).bat'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path $edge)) { $edge = 'C:\Program Files\Microsoft\Edge\Application\msedge.exe' }
$batBody = @"
@echo off
chcp 65001 >nul
start "" "$edge" --user-data-dir="%~dp0.browser-utalk" --load-extension="%~dp0extension" --disable-extensions-except="%~dp0extension" https://utalk.unipus.cn
"@
Set-Content -Path $bat -Value $batBody -Encoding UTF8
Say "已生成: $bat" 'Green'

if (-not $SkipOpen) { Start-Process "http://127.0.0.1:$Port" }

Say ""
Say "================ 下一步 ================" 'Cyan'
Say "1. 双击「打开Utalk(带插件).bat」登录 Utalk（插件已预加载）"
Say "2. 打开任一课时 → 右下角出现「Utalk 自动作答」面板"
Say "3. 点「跑当前组」或「全部未完成」"
Say "----------------------------------------"
Say "插件手动安装：edge://extensions → 开发人员模式 → 加载解压缩的扩展 → 选 $Root\extension"
Say "控制台地址：http://127.0.0.1:$Port"
Say "日志/结果：$Root\results  $Root\run_report.json"
