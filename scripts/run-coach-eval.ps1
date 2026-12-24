# Runs the paid coach evaluation. Asks for the key hidden, keeps it in this process only and clears it at the end.
$secure = Read-Host "Anthropic API key (hidden)" -AsSecureString
$env:COACHING_EVAL_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
try {
  Set-Location (Join-Path $PSScriptRoot "..")
  npx vitest run tests/eval/coach-live.test.ts
  Write-Host "Results: tests\eval\results\coach-live.md"
} finally {
  Remove-Item Env:COACHING_EVAL_KEY -ErrorAction SilentlyContinue
}
