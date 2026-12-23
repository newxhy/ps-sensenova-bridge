param(
    [string]$Endpoint,
    [string]$Path,
    [string]$BodyFile,
    [string]$OutFile,
    [string]$Url
)

# CEP 进程的直连可能被本机安全软件拦掉（connect EACCES）。
# 这个脚本作为备用通道：由 powershell 子进程发请求，Key 只从环境变量读，不进命令行。
# 响应一律用 -OutFile 原样落盘，不在 PowerShell 里转字符串，避免编码/类型问题。
$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
if ([string]::IsNullOrWhiteSpace($OutFile)) {
    [Console]::Error.WriteLine('缺少 -OutFile')
    exit 2
}

# 老版本 PowerShell 默认可能不走 TLS 1.2，显式指定，避免「基础连接已关闭」
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch { }

function Fail($code, $text) {
    try {
        if (Test-Path $OutFile) { Remove-Item $OutFile -Force -ErrorAction SilentlyContinue }
    } catch { }
    [System.IO.File]::WriteAllText($OutFile + '.err', ($code.ToString() + '|' + $text), $utf8NoBom)
    exit 1
}

# 参数校验：不要等 Invoke-WebRequest / WriteAllText 才抛出难懂的底层异常
if ([string]::IsNullOrWhiteSpace($Url)) {
    if (([string]::IsNullOrWhiteSpace($Endpoint) -and [string]::IsNullOrWhiteSpace($Path)) -or [string]::IsNullOrWhiteSpace($BodyFile)) {
        Fail 0 '缺少 -Endpoint/-Path 或 -BodyFile'
    }
    if (-not (Test-Path -LiteralPath $BodyFile)) {
        Fail 0 'BodyFile 不存在'
    }
}

# 纯下载模式（成片只给了临时链接时用）
if ($Url) {
    try {
        Invoke-WebRequest -Uri $Url -OutFile $OutFile -TimeoutSec 300 -UseBasicParsing
        exit 0
    } catch {
        Fail 0 $_.Exception.Message
    }
}

$key = $env:SNB_KEY
if (-not $key) { Fail 0 '缺少 Key' }

$body = [System.IO.File]::ReadAllText($BodyFile, [System.Text.Encoding]::UTF8)

# -Path 是完整路径（如 /v1/chat/completions）；老调用只给 -Endpoint 时仍走图片接口
$target = if ($Path) { 'https://token.sensenova.cn' + $Path } else { 'https://token.sensenova.cn/v1/images/' + $Endpoint }

try {
    Invoke-WebRequest -Uri $target `
        -Method Post `
        -Headers @{ Authorization = ('Bearer ' + $key) } `
        -ContentType 'application/json; charset=utf-8' `
        -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) `
        -TimeoutSec 300 `
        -UseBasicParsing `
        -OutFile $OutFile
    exit 0
} catch {
    $code = 0
    try {
        if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    } catch { }
    Fail $code $_.Exception.Message
}
