# Pobiera najnowsze wydanie z GitHuba i podmienia pliki rozszerzenia.
param([string]$ZipUrl)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$ext = $PSScriptRoot
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('smd-' + [guid]::NewGuid())
try {
  $mine = Get-Content -LiteralPath (Join-Path $ext 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $ZipUrl) {
    if ($mine.homepage_url -notlike 'https://github.com/*') { throw 'Ta wersja nie ma ustawionego adresu aktualizacji.' }
    $ZipUrl = $mine.homepage_url + '/releases/latest/download/Social-Media-Downloader.zip'
  }
  Write-Host 'Sprawdzam najnowszą wersję...'
  New-Item -ItemType Directory -Path $tmp | Out-Null
  $zip = Join-Path $tmp 'paczka.zip'
  Invoke-WebRequest -Uri $ZipUrl -OutFile $zip -UseBasicParsing
  Expand-Archive -LiteralPath $zip -DestinationPath $tmp
  $root = Join-Path $tmp 'Social-Media-Downloader'
  $new = Join-Path $root 'rozszerzenie'
  $latest = Get-Content -LiteralPath (Join-Path $new 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($latest.name -ne $mine.name) { throw 'Pobrana paczka nie jest tym rozszerzeniem.' }
  if ([version]$latest.version -le [version]$mine.version) {
    Write-Host "Masz już najnowszą wersję ($($mine.version))." -ForegroundColor Green
  } else {
    # Manifest na końcu: jego zmiana jest dla Chrome sygnałem, że reszta jest gotowa.
    Get-ChildItem -LiteralPath $new -File | Where-Object Name -ne 'manifest.json' | Copy-Item -Destination $ext -Force
    Copy-Item -LiteralPath (Join-Path $new 'manifest.json') -Destination $ext -Force
    $guide = Join-Path (Split-Path $ext) 'INSTRUKCJA.pdf'
    if (Test-Path -LiteralPath $guide) {
      try { Copy-Item -LiteralPath (Join-Path $root 'INSTRUKCJA.pdf') -Destination $guide -Force } catch { Write-Host 'Instrukcja jest otwarta, więc jej nie podmieniono.' }
    }
    Write-Host "Zaktualizowano: $($mine.version) -> $($latest.version)" -ForegroundColor Green
    Write-Host 'Chrome wczyta nową wersję w ciągu około minuty. Potem odśwież otwarte strony (F5).'
  }
} catch {
  Write-Host "Nie udało się zaktualizować: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
