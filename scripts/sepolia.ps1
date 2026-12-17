$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$walletDir = Join-Path $env:LOCALAPPDATA 'ReplayReceipt'
$keys = foreach ($role in @('merchant', 'buyer')) {
    $file = Join-Path $walletDir "$role.dpapi"
    $secured = Get-Content -LiteralPath $file -Raw | ConvertTo-SecureString
    [Net.NetworkCredential]::new('', $secured).Password
}
$keys | node scripts/sepolia.js
exit $LASTEXITCODE
