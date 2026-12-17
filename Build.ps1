[CmdletBinding()]
param([switch]$SelfTest)
$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitProcess) { throw 'Use a 64-bit PowerShell process.' }
$root = $PSScriptRoot
$native = Join-Path $root 'native'
$WorkDir = Join-Path $root 'build'
$OutDir = Join-Path $root 'dist'
$IconPath = Join-Path $root 'src\assets\inkdesk.ico'
$HtmlPath = Join-Path $WorkDir 'index.html'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw '.NET Framework x64 compiler not found.' }
Push-Location -LiteralPath $root
try {
    if (!(Test-Path -LiteralPath (Join-Path $root 'node_modules\pdfjs-dist\package.json') -PathType Leaf)) {
        & npm.cmd ci --omit=optional --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'npm dependency installation failed.' }
    }
    if ($SelfTest) {
        & node --test 'test/core.test.cjs'
        if ($LASTEXITCODE -ne 0) { throw 'Core tests failed.' }
    }
    & node 'src/pdf/build.cjs'
    if ($LASTEXITCODE -ne 0) { throw 'PDF.js bundling failed. Run npm ci --omit=optional --ignore-scripts first.' }
    & node 'scripts/build-web.cjs'
    if ($LASTEXITCODE -ne 0) { throw 'Web build failed.' }
} finally { Pop-Location }

$sdk = Join-Path $WorkDir 'sdk'
$html = (Resolve-Path -LiteralPath $HtmlPath).Path
if (!(Test-Path -LiteralPath $html -PathType Leaf)) { throw 'Missing HTML input.' }
$sourceHash = (Get-FileHash -LiteralPath $html -Algorithm SHA256).Hash
$resource = 'InkDesk.index.html'
$null = New-Item -ItemType Directory -Force -Path $sdk,$outDir
$version = '1.0.4370.26'
$sha = '1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4'
$package = Join-Path $sdk 'webview2.nupkg'
if (-not (Test-Path -LiteralPath $package)) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $download = Join-Path $sdk 'webview2.nupkg.download'
    Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $download
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $download).Hash -ne $sha) { throw 'WebView2 SDK download hash mismatch.' }
    Move-Item -LiteralPath $download -Destination $package
}
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $package).Hash -ne $sha) { throw 'WebView2 SDK package hash mismatch.' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($package)
try {
    foreach ($item in $zip.Entries) {
        if ($item.FullName -notmatch '^lib/net462/Microsoft\.Web\.WebView2\.(Core|WinForms)\.(dll|xml)$|^runtimes/win-x64/native/WebView2Loader\.dll$|^(LICENSE|NOTICE)\.txt$') { continue }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($item, (Join-Path $sdk $item.Name), $true)
    }
} finally { $zip.Dispose() }
$deps = @('Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','LICENSE.txt','NOTICE.txt')
foreach ($name in $deps) {
    $file = Join-Path $sdk $name
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing SDK file: $name" }
    if ($name.EndsWith('.dll')) {
        $signed = Get-AuthenticodeSignature -LiteralPath $file
        if ($signed.Status -ne 'Valid' -or $signed.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') { throw "Signature invalid: $name" }
    }
}
$ico = $IconPath
$exe = Join-Path $WorkDir 'InkDesk.exe'
$flags = @('/nologo','/codepage:65001','/target:winexe','/platform:x64','/optimize+','/warn:4','/warnaserror+',
           "/win32manifest:$native\InkDesk.manifest","/out:$exe",("/resource:" + $html + "," + $resource + ",private"),
           '/r:System.dll','/r:System.Core.dll','/r:System.Drawing.dll','/r:System.Windows.Forms.dll',
           '/r:System.Web.Extensions.dll','/r:System.IO.Compression.dll','/r:System.Xml.dll','/r:System.Xml.Linq.dll','/r:Microsoft.CSharp.dll',
           '/r:System.Security.dll',"/r:$sdk\Microsoft.Web.WebView2.Core.dll","/r:$sdk\Microsoft.Web.WebView2.WinForms.dll")
# Keep the compilation inputs explicit so local C# files cannot enter a public build.
$sources = @('Program.cs', 'DeskWindow.cs', 'SmokeTest.cs', 'ExportSettings.cs', 'A1Bridge.cs', 'A1Pairing.cs',
                     'A1Guard.cs','A1Ftps.cs','DocxBridge.cs','DocxPackage.cs','DocxConverter.cs','ExportFolderPicker.cs')
foreach ($name in $sources) { $flags += (Join-Path $native $name) }
$flags += "/win32icon:$ico"
& $compiler @flags
if ($LASTEXITCODE -ne 0) { throw 'InkDesk compilation failed.' }
# Load from a buffer to avoid locking the published EXE during a rebuild.
$compiled = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
$page = $compiled.GetManifestResourceStream($resource)
if ($null -eq $page) { throw 'Compiled EXE has no embedded page.' }
try { $actualHash = (Get-FileHash -InputStream $page -Algorithm SHA256).Hash }
finally { $page.Dispose() }
if ($sourceHash -ne $actualHash -or $sourceHash -ne (Get-FileHash -LiteralPath $html -Algorithm SHA256).Hash) {
    throw 'The embedded HTML and source HTML differ. Check the current page and rebuild.'
}
Write-Output "Embedded page SHA-256 $actualHash"
foreach ($name in $deps) {
    $src = Join-Path $sdk $name
    $dest = Join-Path $outDir $name
    if ((Test-Path -LiteralPath $dest) -and ((Get-FileHash -LiteralPath $src).Hash -eq (Get-FileHash -LiteralPath $dest).Hash)) {continue}
    Copy-Item -LiteralPath $src -Destination $dest -Force
}
Copy-Item -LiteralPath $exe -Destination (Join-Path $outDir 'InkDesk.exe') -Force
$sealed = Join-Path $outDir 'InkDesk.exe'
if ((Get-FileHash -LiteralPath $sealed).Hash -ne (Get-FileHash -LiteralPath $exe).Hash) { throw 'The published executable differs from the verified build.' }
Copy-Item -LiteralPath (Join-Path $WorkDir 'THIRD-PARTY-NOTICES.txt') -Destination $OutDir -Force
Copy-Item -LiteralPath (Join-Path $root 'docs\guide.txt') -Destination $OutDir -Force
if (Test-Path -LiteralPath (Join-Path $root 'LICENSE') -PathType Leaf) {
    Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $outDir 'INKDESK-LICENSE.txt') -Force
}
if ($SelfTest) {
    $runDir = Join-Path $WorkDir ('smoke-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $runDir
    $proc = Start-Process -FilePath $sealed -WorkingDirectory $runDir -ArgumentList '--self-test' -WindowStyle Hidden -Wait -PassThru
    if ($proc.ExitCode -ne 0) { throw "Self-test failed with exit code $($proc.ExitCode). See $runDir\qa\self-test.json" }
    $report = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $runDir 'qa\self-test.json') | ConvertFrom-Json
    if (!$report.ok -or $report.step -ne 'complete') { throw 'Incomplete self-test.' }
    Write-Output 'WebView2 self-test passed.'
}
Get-ChildItem -LiteralPath $outDir | Select-Object Name,Length

