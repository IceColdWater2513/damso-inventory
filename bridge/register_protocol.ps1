param(
    [ValidateSet('register', 'unregister', 'shutdown')]
    [string]$Action = 'register'
)

$ErrorActionPreference = 'Stop'
$base = 'HKCU:\Software\Classes\damso-inv'

if ($Action -eq 'unregister') {
    if (Test-Path $base) {
        Remove-Item -Path $base -Recurse -Force
        Write-Host '[완료] damso-inv:// 프로토콜 등록을 해제했습니다.' -ForegroundColor Green
    } else {
        Write-Host '[안내] 등록된 damso-inv:// 프로토콜이 없습니다.'
    }
    exit 0
}

if ($Action -eq 'shutdown') {
    try {
        Invoke-RestMethod -Uri 'http://127.0.0.1:8788/api/shutdown' -Method Post -TimeoutSec 2 | Out-Null
        Write-Host '[완료] 백그라운드 브리지를 종료했습니다.' -ForegroundColor Green
    } catch {
        Write-Host '[안내] 실행 중인 브리지가 없습니다.'
    }
    exit 0
}

$dir = $PSScriptRoot
$exe = Join-Path $dir 'dist\담소_전산재고_브리지.exe'
$runPy = Join-Path $dir 'run_bridge.py'

if (Test-Path $exe) {
    $cmd = '"' + $exe + '" --silent'
} else {
    $pywCandidates = @(
        (Join-Path $dir '..\.venv\Scripts\pythonw.exe'),
        (Join-Path $dir '..\..\damso_credit_deposit\.venv\Scripts\pythonw.exe')
    )
    $pyw = $null
    foreach ($c in $pywCandidates) {
        if (Test-Path $c) {
            $pyw = (Resolve-Path $c).Path
            break
        }
    }
    if (-not $pyw) {
        $pyw = (Get-Command pythonw.exe -ErrorAction Stop).Source
    }
    $cmd = '"' + $pyw + '" "' + $runPy + '" --silent'
}

New-Item -Path $base -Force | Out-Null
Set-ItemProperty -Path $base -Name '(default)' -Value 'URL:Damso Inventory Bridge'
Set-ItemProperty -Path $base -Name 'URL Protocol' -Value ''

$cmdKey = Join-Path $base 'shell\open\command'
New-Item -Path $cmdKey -Force | Out-Null
Set-ItemProperty -Path $cmdKey -Name '(default)' -Value $cmd

Write-Host '===================================================================='
Write-Host '  [완료] damso-inv:// 웹 실행 버튼이 등록되었습니다!' -ForegroundColor Green
Write-Host "  실행 명령: $cmd"
Write-Host '  이제 웹사이트 [익스트림포스] 창에서 [PC 브리지 켜기]를 누르면'
Write-Host '  검은 창 없이 바로 실행됩니다. (최초 1회 팝업에서 [열기] 클릭)'
Write-Host '===================================================================='
