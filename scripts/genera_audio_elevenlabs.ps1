<#
  Genera i commenti audio degli itinerari con ElevenLabs, usando il TUO account.

  - Legge i testi da public\data\audio.json
  - Salva un MP3 per tappa in public\audio\<id>.mp3
  - Salta i file già generati (usa -Force per rigenerarli tutti, o cancella il singolo MP3)
  - La chiave API non viene salvata da nessuna parte: la chiede a ogni avvio
    (oppure la legge dalla variabile d'ambiente ELEVENLABS_API_KEY).

  Uso (dalla cartella webapp):
    powershell -ExecutionPolicy Bypass -File scripts\genera_audio_elevenlabs.ps1 -ElencoVoci
    powershell -ExecutionPolicy Bypass -File scripts\genera_audio_elevenlabs.ps1 -VoiceId <ID della voce>
    powershell -ExecutionPolicy Bypass -File scripts\genera_audio_elevenlabs.ps1 -VoiceId <ID> -Solo itinerario-1-saccol
    powershell -ExecutionPolicy Bypass -File scripts\genera_audio_elevenlabs.ps1 -VoiceId <ID> -Contiene "Valdobbiadene,Saccol"

  Pronuncia: in public\data\pronuncia.json metti la parola e la grafia con l'accento
  (es. "Valdobbiadene": "Valdobbiàdene"). La voce legge la grafia accentata, i sottotitoli restano normali.
  Con -Contiene rigeneri solo i commenti che contengono quelle parole.
#>
param(
  [string]$VoiceId = '',
  [string]$Modello = 'eleven_multilingual_v2',
  [double]$Velocita = 0.95,
  [string]$Solo = '',
  [string]$Contiene = '',
  [switch]$ElencoVoci,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = Split-Path -Parent $PSScriptRoot
$api = 'https://api.elevenlabs.io/v1'

# --- chiave API (mai scritta su disco) ---
$key = $env:ELEVENLABS_API_KEY
if (-not $key) {
  $sec = Read-Host 'Incolla la chiave API di ElevenLabs (non verra mostrata ne salvata)' -AsSecureString
  $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
if (-not $key) { throw 'Chiave API mancante.' }
$headers = @{ 'xi-api-key' = $key; 'Accept' = 'audio/mpeg' }

# --- elenco delle voci del tuo account ---
if ($ElencoVoci) {
  $v = Invoke-RestMethod -Uri "$api/voices" -Headers @{ 'xi-api-key' = $key }
  $v.voices | Sort-Object name | ForEach-Object {
    $lang = ($_.labels.language, $_.labels.accent | Where-Object { $_ }) -join ' / '
    '{0,-28} {1,-24} {2}' -f $_.name, $_.voice_id, $lang
  }
  Write-Host "`nCopia l'ID della voce scelta e rilancia con -VoiceId <ID>."
  exit
}
if (-not $VoiceId) { $VoiceId = Read-Host 'ID della voce ElevenLabs da usare' }

# --- testi ---
$json = Get-Content -Raw -Encoding UTF8 (Join-Path $root 'public\data\audio.json') | ConvertFrom-Json
$dizFile = Join-Path $root 'public\data\pronuncia.json'
$diz = @{}
if (Test-Path $dizFile) {
  (Get-Content -Raw -Encoding UTF8 $dizFile | ConvertFrom-Json).PSObject.Properties |
    Where-Object { -not $_.Name.StartsWith('_') } | ForEach-Object { $diz[$_.Name] = $_.Value }
}
$parole = @($Contiene -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$out = Join-Path $root 'public\audio'
New-Item -ItemType Directory -Force -Path $out | Out-Null

$fatti = 0; $saltati = 0; $caratteri = 0
foreach ($a in $json) {
  if (-not $a.testo) { continue }
  if ($Solo -and $a.id -ne $Solo) { continue }
  $sceltoPerParola = $false
  if ($parole.Count) {
    $trovata = $parole | Where-Object { $a.testo -match ('\b' + [regex]::Escape($_) + '\b') }
    if (-not $trovata) { continue }
    $sceltoPerParola = $true
  }
  $file = Join-Path $out ($a.id + '.mp3')
  if ((Test-Path $file) -and -not $Force -and -not $sceltoPerParola -and -not $Solo) { $saltati++; continue }

  $testo = $a.testo
  foreach ($k in $diz.Keys) { $testo = [regex]::Replace($testo, '\b' + [regex]::Escape($k) + '\b', $diz[$k]) }

  $body = @{
    text           = $testo
    model_id       = $Modello
    voice_settings = @{ stability = 0.5; similarity_boost = 0.75; style = 0.15; use_speaker_boost = $true; speed = $Velocita }
  } | ConvertTo-Json -Depth 4
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)

  Write-Host ("Genero {0} ..." -f $a.id) -NoNewline
  try {
    Invoke-WebRequest -Uri "$api/text-to-speech/$($VoiceId)?output_format=mp3_44100_128" -Method Post `
      -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bytes -OutFile $file -UseBasicParsing
    $fatti++; $caratteri += $testo.Length
    Write-Host ' ok'
  } catch {
    Write-Host ' ERRORE'
    if (Test-Path $file) { Remove-Item $file }
    Write-Host $_.Exception.Message
    if ($_.ErrorDetails) { Write-Host $_.ErrorDetails.Message }
    break
  }
}
Write-Host ("`nGenerati: {0}  (circa {1} caratteri/crediti)   Gia presenti: {2}" -f $fatti, $caratteri, $saltati)
Write-Host "I file sono in: $out"
