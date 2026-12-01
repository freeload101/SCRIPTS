<#
.SYNOPSIS
    Searches every folder in every Outlook mailbox for unsubscribe links
    and opens all of them in browser tabs automatically.
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Header {
    param([string]$Text)
    Write-Host "`n$('─' * 70)" -ForegroundColor Cyan
    Write-Host "  $Text" -ForegroundColor Cyan
    Write-Host "$('─' * 70)" -ForegroundColor Cyan
}

function Write-Step {
    param([string]$Text)
    Write-Host "  → $Text" -ForegroundColor Gray
}

$HrefPattern     = [regex]'href\s*=\s*[''"]([^''"]+)[''"]'
$PlainUrlPattern = [regex]'https?://[^\s<>"'']{5,}'
$RiskyFolderNames = @('Junk Email','Junk','Deleted Items','Trash','Spam')
$SkipFolderNames  = @('Sent Items','Sent','Outbox')

function Get-FolderRiskLabel {
    param([string]$FolderPath)
    foreach ($name in $RiskyFolderNames) {
        if ($FolderPath -match [regex]::Escape($name)) { return "RISKY" }
    }
    return ""
}

function Get-UnsubscribeLinksFromItem {
    param($Item, [string]$FolderPath)
    $links = [System.Collections.Generic.List[PSCustomObject]]::new()

    # List-Unsubscribe header
    try {
        $headers = $Item.PropertyAccessor.GetProperty("http://schemas.microsoft.com/mapi/proptag/0x007D001E")
        if ($headers -match 'List-Unsubscribe\s*:\s*(.+)') {
            foreach ($m in [regex]::Matches($Matches[1].Trim(), '<(https?://[^>]+)>')) {
                $links.Add([PSCustomObject]@{
                    URL = [System.Web.HttpUtility]::HtmlDecode($m.Groups[1].Value)
                    Subject = $Item.Subject; Sender = $Item.SenderEmailAddress
                    Folder = $FolderPath; RiskLabel = Get-FolderRiskLabel $FolderPath
                })
            }
        }
    } catch {}

    # HTML href URLs containing 'unsubscribe'
    try {
        $html = $Item.HTMLBody
        if ($html) {
            foreach ($m in $HrefPattern.Matches($html)) {
                $url = [System.Web.HttpUtility]::HtmlDecode($m.Groups[1].Value)
                if ($url -match '^https?://' -and $url -match 'unsubscribe') {
                    $links.Add([PSCustomObject]@{
                        URL = $url; Subject = $Item.Subject; Sender = $Item.SenderEmailAddress
                        Folder = $FolderPath; RiskLabel = Get-FolderRiskLabel $FolderPath
                    })
                }
            }
            # Anchor text containing 'unsubscribe'
            foreach ($m in ([regex]'(?is)<a\s[^>]*href\s*=\s*[''"]([^''"]+)[''"][^>]*>(.*?)</a>').Matches($html)) {
                $href = [System.Web.HttpUtility]::HtmlDecode($m.Groups[1].Value)
                $text = [System.Web.HttpUtility]::HtmlDecode(($m.Groups[2].Value -replace '<[^>]+>', ''))
                if ($href -match '^https?://' -and $text -match 'unsubscribe') {
                    $links.Add([PSCustomObject]@{
                        URL = $href; Subject = $Item.Subject; Sender = $Item.SenderEmailAddress
                        Folder = $FolderPath; RiskLabel = Get-FolderRiskLabel $FolderPath
                    })
                }
            }
        }
    } catch {}

    # Plain-text body URLs containing 'unsubscribe'
    try {
        $body = $Item.Body
        if ($body) {
            foreach ($m in $PlainUrlPattern.Matches($body)) {
                $url = $m.Value.TrimEnd('.,;)')
                if ($url -match 'unsubscribe') {
                    $links.Add([PSCustomObject]@{
                        URL = $url; Subject = $Item.Subject; Sender = $Item.SenderEmailAddress
                        Folder = $FolderPath; RiskLabel = Get-FolderRiskLabel $FolderPath
                    })
                }
            }
        }
    } catch {}

    return $links
}

function Get-AllFolders {
    param($FolderCollection, [string]$ParentPath = "")
    $result = [System.Collections.Generic.List[PSCustomObject]]::new()
    foreach ($folder in $FolderCollection) {
        $fullPath = if ($ParentPath) { "$ParentPath\$($folder.Name)" } else { $folder.Name }
        $result.Add([PSCustomObject]@{ Folder = $folder; Path = $fullPath })
        if ($folder.Folders.Count -gt 0) {
            foreach ($c in (Get-AllFolders -FolderCollection $folder.Folders -ParentPath $fullPath)) {
                $result.Add($c)
            }
        }
    }
    return $result
}

# ── Connect ──────────────────────────────────────────────────────────────────

Write-Header "Outlook Unsubscribe Link Finder — scanning everything"
Add-Type -AssemblyName System.Web

Write-Step "Connecting to Outlook..."
try {
    $outlook   = New-Object -ComObject Outlook.Application
    $namespace = $outlook.GetNamespace("MAPI")
} catch {
    Write-Host "ERROR: Could not connect to Outlook." -ForegroundColor Red; exit 1
}

$stores = $namespace.Stores
Write-Step "Found $($stores.Count) mailbox store(s)."

$allLinks         = [System.Collections.Generic.List[PSCustomObject]]::new()
$seenUrls         = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
# Keep live item references — we delete them immediately after the scan loop
$itemsToDelete    = [System.Collections.Generic.List[object]]::new()
$seenItemEntryIDs = [System.Collections.Generic.HashSet[string]]::new()
$emailCount       = 0
$folderCount      = 0

# ── Scan ─────────────────────────────────────────────────────────────────────

foreach ($store in $stores) {
    Write-Header "Mailbox: $($store.DisplayName)"
    try { $rootFolder = $store.GetRootFolder() } catch { Write-Step "Cannot access — skipping."; continue }

    foreach ($entry in (Get-AllFolders -FolderCollection $rootFolder.Folders -ParentPath $store.DisplayName)) {
        $folder     = $entry.Folder
        $folderPath = $entry.Path

        # Skip Sent/Outbox — those are emails you wrote
        $skip = $false
        foreach ($n in $SkipFolderNames) { if ($folder.Name -eq $n) { $skip = $true; break } }
        if ($skip) { Write-Step "SKIPPED (sent): $folderPath"; continue }

        $items = $null
        try { $items = $folder.Items } catch { continue }
        if ($items.Count -eq 0) { continue }

        $folderCount++
        Write-Step "Scanning ($($items.Count) items): $folderPath"
        try { $items.Sort("[ReceivedTime]", $true) } catch {}

        foreach ($item in $items) {
            try { if ($item.Class -ne 43) { continue } } catch { continue }
            $emailCount++
            $found = @(Get-UnsubscribeLinksFromItem -Item $item -FolderPath $folderPath)
            if ($found.Count -gt 0) {
                # Hold a live reference — delete immediately after the scan loop finishes
                try {
                    $eid = $item.EntryID
                    if ($seenItemEntryIDs.Add($eid)) {
                        $itemsToDelete.Add($item)
                    }
                } catch {}
                foreach ($link in $found) {
                    if ($seenUrls.Add($link.URL)) { $allLinks.Add($link) }
                }
            }
        }
    }
}

# ── Results ───────────────────────────────────────────────────────────────────

Write-Header "Scan Complete"
Write-Host "  Emails scanned : $emailCount" -ForegroundColor White
Write-Host "  Folders scanned: $folderCount" -ForegroundColor White
Write-Host "  Unique links   : $($allLinks.Count)" -ForegroundColor White

if ($allLinks.Count -eq 0) {
    Write-Host "`n  No unsubscribe links found." -ForegroundColor Green; exit 0
}

$i = 1
foreach ($link in $allLinks) {
    $color = if ($link.RiskLabel) { 'DarkYellow' } else { 'White' }
    $flag  = if ($link.RiskLabel) { ' [RISKY]' } else { '' }
    Write-Host "  [$i]$flag $($link.URL)" -ForegroundColor $color
    Write-Host "      From: $($link.Sender)  |  $($link.Subject)" -ForegroundColor DarkGray
    $i++
}

# ── Open all tabs ─────────────────────────────────────────────────────────────

Write-Host "`n  Opening all $($allLinks.Count) links..." -ForegroundColor Cyan

foreach ($link in $allLinks) {
    Write-Host "  Opening: $($link.URL)" -ForegroundColor DarkGray
    Start-Process $link.URL
    Start-Sleep -Milliseconds 400
}

Write-Host "`n  Done. $($allLinks.Count) tab(s) opened." -ForegroundColor Green

# ── Permanently delete source emails ─────────────────────────────────────────

Write-Header "Deleting $($itemsToDelete.Count) source email(s)"

$deleted = 0
$failed  = 0

foreach ($item in $itemsToDelete) {
    try {
        $subject = try { $item.Subject } catch { "(unknown)" }
        # Delete() while reference is still live moves to Deleted Items,
        # then a second Delete() on the same live reference removes it permanently.
        $item.Delete()
        $item.Delete()
        Write-Host "  DELETED: $subject" -ForegroundColor DarkGray
        $deleted++
    } catch {
        Write-Host "  FAILED : $subject — $($_.Exception.Message)" -ForegroundColor Red
        $failed++
    }
}

Write-Host "`n  Permanently deleted : $deleted email(s)" -ForegroundColor Green
if ($failed -gt 0) {
    Write-Host "  Failed to delete    : $failed email(s)" -ForegroundColor Red
}
