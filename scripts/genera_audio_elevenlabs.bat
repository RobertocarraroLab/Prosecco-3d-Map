@echo off
rem Doppio clic: genera i commenti audio con ElevenLabs (chiede chiave API e ID della voce).
rem Per vedere le voci del tuo account:  genera_audio_elevenlabs.bat -ElencoVoci
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\genera_audio_elevenlabs.ps1" %*
pause
