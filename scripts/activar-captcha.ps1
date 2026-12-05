# Carga las claves de Turnstile en Vercel (produccion). Vercel pide cada valor: se escribe aqui, nunca en el chat.
# No publica: despues hay que ejecutar "npm run release".
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
function Add-Variable($nombre, $indicacion) {
  Write-Host "`n== $nombre : $indicacion" -ForegroundColor Cyan
  npx vercel env add $nombre production --force
  if ($LASTEXITCODE -ne 0) { throw "No se pudo guardar $nombre; no continue." }
}
Add-Variable 'TURNSTILE_SITE_KEY' 'pegue la clave del sitio (Site Key)'
Add-Variable 'TURNSTILE_SECRET_KEY' 'pegue la clave secreta (Secret Key)'
# Al final: exigir el CAPTCHA sin las claves impediria arrancar.
Add-Variable 'CAPTCHA_MODE' 'escriba exactamente: required'
Write-Host "`nListo. Avise para publicar y comprobar." -ForegroundColor Green
