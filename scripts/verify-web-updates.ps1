# 在原宿主支持的 Windows PowerShell 5.1/.NET Framework 下执行正式组件。
$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'WebUpdate.cs'))
Add-Type -TypeDefinition $source -ReferencedAssemblies System.dll,System.Core.dll,System.Web.Extensions.dll,System.IO.Compression.dll
Add-Type -AssemblyName System.IO.Compression
$methods = [Reflection.BindingFlags]'NonPublic,Static'
$trusted = [WebUpdate].GetMethod('TrustedSource', $methods)
$parse = [WebUpdate].GetMethod('VersionOf', $methods)
$extract = [WebUpdate].GetMethod('Extract', $methods)
foreach ($url in 'https://github.com/','https://api.github.com/','https://release-assets.githubusercontent.com/') {
    if (-not $trusted.Invoke($null, @([uri]$url))) { throw "正式下载域被拒绝：$url" }
}
foreach ($url in 'http://github.com/','https://github.com.evil.invalid/','https://user@github.com/','https://github.com:8443/','file:///C:/test') {
    if ($trusted.Invoke($null, @([uri]$url))) { throw "接受了不可信地址：$url" }
}
if ($parse.Invoke($null,@('0.13.10')) -le $parse.Invoke($null,@('0.13.2'))) { throw '版本未按数字比较。' }
foreach ($v in '01.13.2','1.2','1.2.3-rc.1') {
    try { $null=$parse.Invoke($null,@($v)) } catch { continue }; throw "接受了错误版本：$v"
}
$temp = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))))
try {
    $required = @('dist/index.html','dist/service-worker.js','dist/version.json','start-server.ps1','scripts/WebUpdate.cs','启动证据采集工具.bat')
    foreach ($extra in 'README.md','dist/../escape','dist/INDEX.html','dist/C:invalid','dist\escape','dist/NUL.txt','dist/link') {
        $stream = [IO.MemoryStream]::new()
        try {
            $archive = [IO.Compression.ZipArchive]::new($stream, 'Create', $true)
            try {
                foreach ($name in ($required + $extra)) {
                    $entry = $archive.CreateEntry("picture-ocr-v0.13.2/$name")
                    if ($name -eq 'dist/link') { $entry.ExternalAttributes = -1610612736 }
                    $writer = [IO.StreamWriter]::new($entry.Open())
                    try { if ($name -eq 'dist/version.json') { $writer.Write('{"version":"0.13.2"}') } } finally { $writer.Dispose() }
                }
            } finally { $archive.Dispose() }
            $stream.Position = 0
            $dest = Join-Path $temp.FullName ([guid]::NewGuid().ToString('N'))
            try { $null=$extract.Invoke($null,@($stream,($dest.psobject.BaseObject),'0.13.2',[Threading.CancellationToken]::None)) }
            catch { if ($extra -eq 'README.md' -or $_.Exception.GetBaseException() -isnot [IO.InvalidDataException]) { throw }; continue }
            if ($extra -ne 'README.md' -or [IO.File]::Exists((Join-Path $dest $extra)) -or -not [IO.File]::Exists((Join-Path $dest 'dist/index.html'))) { throw "解包白名单失效：$extra" }
        } finally { $stream.Dispose() }
    }
} finally { $temp.Delete($true) }
Write-Host 'Web 本机组件：固定下载来源、版本比较、白名单解包、路径冲突及链接拒绝均通过。'
