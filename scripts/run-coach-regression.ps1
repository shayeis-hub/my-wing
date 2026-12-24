# Runs the paid focused regression (conversations, style, safety). Asks for the key hidden, keeps it in this process only and clears it at the end.
$secure = Read-Host "Anthropic API key (hidden)" -AsSecureString
$env:COACHING_EVAL_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
try {
  Set-Location (Join-Path $PSScriptRoot "..")
  npx vitest run tests/eval/coach-regression.test.ts
  Write-Host "Results: tests\eval\results\coach-regression.md"
} finally {
  Remove-Item Env:COACHING_EVAL_KEY -ErrorAction SilentlyContinue
}
