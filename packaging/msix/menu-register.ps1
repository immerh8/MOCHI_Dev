# Register or remove MOCHI's Windows 11 menu package for the current user. Installed next
# to the app and run by packaging/nsis/hooks.nsh (per user, never elevated):
#
#   menu-register.ps1 -Action Register     (after install or update, Windows 11 only)
#   menu-register.ps1 -Action Unregister   (before uninstall, not on update)
#
# Register adds the shipped public certificate (mochi-menu.cer) to the user's Trusted
# People store, which is what lets Windows accept a self-signed package (owner choice
# 2026-12-17), then registers mochi-menu.msix with this folder as its external location.
# Unregister removes the package and that one certificate (by thumbprint), nothing else.
# Every failure is reported and the script exits non-zero; the installer logs it and goes
# on, so MOCHI is still installed and its entries stay under "Show more options".
param([Parameter(Mandatory = $true)][ValidateSet("Register", "Unregister")][string]$Action)
$ErrorActionPreference = "Stop"

$dir = $PSScriptRoot
$msix = Join-Path $dir "mochi-menu.msix"
$cer = Join-Path $dir "mochi-menu.cer"
$name = "MOCHI.ExplorerMenu"
$store = "Cert:\CurrentUser\TrustedPeople"

try {
  if ($Action -eq "Register") {
    if (-not (Test-Path $msix) -or -not (Test-Path $cer)) { Write-Host "No menu package here."; exit 0 }
    if ([Environment]::OSVersion.Version.Build -lt 22000) { Write-Host "Not Windows 11: the classic menu only."; exit 0 }
    Import-Certificate -FilePath $cer -CertStoreLocation $store | Out-Null
    # A newer MOCHI replaces the package; a reinstall of the same version refreshes it.
    Add-AppxPackage -Path $msix -ExternalLocation $dir -ForceUpdateFromAnyVersion -ForceApplicationShutdown
    Write-Host "Registered $name."
  } else {
    Get-AppxPackage -Name $name | Remove-AppxPackage
    if (Test-Path $cer) {
      $thumb = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($cer).Thumbprint
      $path = Join-Path $store $thumb
      if (Test-Path $path) { Remove-Item $path }
    }
    Write-Host "Removed $name."
  }
} catch {
  Write-Host "MOCHI Windows 11 menu: $Action failed: $_"
  if ($_.Exception.HResult) { Write-Host ("HRESULT 0x{0:X8}" -f $_.Exception.HResult) }
  exit 1
}
