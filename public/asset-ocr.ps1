param([byte[]]$Bytes)
$ErrorActionPreference = 'Stop'
if (!$Bytes) { $Bytes = [Convert]::FromBase64String([Console]::ReadLine()) }
if ($Bytes.Length -gt 10MB) { throw 'Image too large' }
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Foundation,ContentType=WindowsRuntime]
$taskMethod = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and $_.GetGenericArguments().Length -eq 1 } | Select-Object -First 1
function Wait-Result($op, $type) {
    $task = $taskMethod.MakeGenericMethod($type).Invoke($null,@($op))
    if (!$task.Wait(10000)) { throw 'OCR timeout' }
    $task.Result
}
$lang = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Where-Object LanguageTag -like 'zh-Hans*' | Select-Object -First 1
if (!$lang) { throw 'Missing Chinese OCR' }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
$stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
try {
    $output = [IO.WindowsRuntimeStreamExtensions]::AsStreamForWrite($stream)
    $output.Write($Bytes,0,$Bytes.Length)
    $output.Flush()
    $stream.Seek(0)
    $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    if ([Math]::Max($decoder.PixelWidth,$decoder.PixelHeight) -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) { throw 'Image too large' }
    $bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $words = foreach ($line in $result.Lines) { foreach ($word in $line.Words) {
        $r = $word.BoundingRect
        @{text=$word.Text;x=$r.X;y=$r.Y;w=$r.Width;h=$r.Height}
    }}
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @($words) -Compress)))
} finally {
    if ($bitmap) { $bitmap.Dispose() }
    $stream.Dispose()
}
