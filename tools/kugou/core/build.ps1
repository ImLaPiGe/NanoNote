# 编译酷狗控制内核 KugouCore.exe（.NET Framework 自带的 csc.exe，无需额外依赖）
# 用法：在任意目录执行 powershell -File tools\kugou\core\build.ps1
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = 'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$src = Join-Path $here 'src\KugouCore.cs'
$res = Join-Path $here 'remote.html'
$out = Join-Path $here 'KugouCore.exe'
# 旧内核还在跑会锁住 exe，先结束（只是控制内核，不影响音乐播放）
Get-Process KugouCore -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 300
& $csc /nologo /target:exe /optimize+ /codepage:65001 /r:System.Web.Extensions.dll "/resource:$res,KugouCore.remote.html" "/out:$out" $src
if ($LASTEXITCODE -ne 0) { throw "编译失败 (exit $LASTEXITCODE)" }
Write-Host "已生成 $out"