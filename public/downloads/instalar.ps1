# Kukylink: instala o app nativo (sem Node.js) no Windows.
#   irm __BASE__/instalar.ps1 | iex
$ErrorActionPreference = 'Stop'
$Base = '__BASE__'
$T = 'x86_64-pc-windows-gnu'
$F = "kukylink-$T.exe"
$Tmp = Join-Path $env:TEMP ("kukylink-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Tmp | Out-Null
try {
  Write-Host 'Baixando o Kukylink...'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $m = Invoke-RestMethod "$Base/kukylink/rs/manifest.json"
  $sha = $m.targets.$T.sha256
  if (-not $sha) { throw "Versão para Windows não encontrada no servidor." }
  $exe = Join-Path $Tmp 'kukylink.exe'
  Invoke-WebRequest "$Base/kukylink/rs/$F" -OutFile $exe -UseBasicParsing
  $got = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
  if ($got -ne $sha) { throw 'O arquivo baixado não confere (SHA-256). Nada foi instalado.' }
  & $exe instalar --servidor $Base @args
} finally { Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue }
