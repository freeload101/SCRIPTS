#Requires AutoHotkey v2.0
#SingleInstance Force

InstallKeybdHook
SetCapsLockState "AlwaysOff"

global HiddenWindows := []
global AntiIdleOn := false

AppsKey::
{
    Sleep 500
    Send "{Alt}i"
    Sleep 200
    Send "r"
}

CapsLock & t::
{
    Send "{LCtrl Down}t{LCtrl Up}"
}

CapsLock & w::
{
    Send "{LCtrl Down}w{LCtrl Up}"
}

CapsLock & a::
{
    Copy()
}

CapsLock & s::
{
    Paste()
}

XButton1::
{
    Copy()
}

XButton2::
{
    Paste()
}

^!r::ReloadScript()

!0::Run "C:\Windows\System32\shutdown.exe -h -f"
!F11::HighContrastOn()
!F12::HighContrastOff()
!F10::MoveAndResizeAllWindows()
!F9::MoveAndResizeAllSkinny()
!F8::ToggleAntiIdle()

CapsLock & q::
{
    MoveAndResizeAllWindows()
}

CapsLock & z::
{
    Sleep 1000
    text := A_Clipboard
    for char in StrSplit(text)
    {
        Send char
        Sleep 50
    }
}

CapsLock & x::
{
    PasteText("
    (
	run 'git add .'  then update the comments with the work you just did and ask me what message I want to prepend to the git commit before you commit
    )")
}

CapsLock & d::
{
    PasteText("
    (
If you see any of the following Characters remove them:

‐ Hyphen  
‑ Non-Breaking Hyphen 
‒ Figure Dash 
– En Dash
— Em Dash
― Horizontal Bar
⸺ Two-Em Dash
⸻ Three-Em Dash
﹘ Small Em Dash
    )")
}

CapsLock & e::
{
    PasteText("
    (
	Do research use chain of thought reasoning DeCRiM. Ask yourself ten questions about how to approach differently and what other problems there could be, Do five pass DCR.  What are you worried about ? If you need to perform deep research or help with code errors use kagi search only a single thread at a time.  Never write any fallback code if you can't do what is asked stop or perform deep 5 pass DCR kagi web searches.  Update codesearch index, make sure there are no annie or Sauron rule violations, use code search and AST. Create separate proposed files and proposed test fixtures and link to plan
    )")
}

~Alt & LButton::
{
    try
    {
        MouseGetPos , , &targetWin
        if targetWin
        {
            WinHide(targetWin)
            HiddenWindows.Push(targetWin)
        }
    }
}

~Alt & RButton::
{
    global HiddenWindows
    for winID in HiddenWindows
    {
        try
        {
            WinShow(winID)
        }
    }
    HiddenWindows := []
}

ToggleAntiIdle()
{
    global AntiIdleOn
    AntiIdleOn := !AntiIdleOn
    SetTimer AntiIdleUnknown, AntiIdleOn ? 30000 : 0
    ToolTip "Anti-Idle " (AntiIdleOn ? "ON" : "OFF")
    SetTimer ClearTip, -2000
}

ClearTip()
{
    ToolTip
}

AntiIdleUnknown()
{
    if (A_TimeIdle > 65000)
        SendF22()
}

SendF22()
{
    Send "{F22}"
}

WipeKbdState()
{
    Send "{alt up}"
    Send "{ctrl up}"
    SetNumLockState False
}

PasteText(TextToPaste)
{
    UserClipboard := ClipboardAll()
    A_Clipboard := ""
    A_Clipboard := TextToPaste
    if !ClipWait(2)
    {
        MsgBox "Clipboard limit reached or failed."
        return
    }
    Send "^v"
    Sleep 100
    A_Clipboard := UserClipboard
}

Copy()
{
    if WinActive("ahk_class TMobaXtermForm") || WinActive("ahk_class VirtualConsoleClass")
        Send "^{Ins}"
    else
        Send "^c"
}

Paste()
{
    if WinActive("ahk_class TMobaXtermForm")
        Send "{LShift Down}{Ins}{LShift Up}"
    else
        Send "{LCtrl Down}v{LCtrl Up}"
}

ReloadScript()
{
    Reload
    SendMessage(0x1A, 0, StrPtr("Environment"), 0xFFFF)
}

HighContrastOn()
{
    file := "C:\Windows\Resources\Ease of Access Themes\hc2.theme"
    if FileExist(file)
    {
        Run file
        Sleep 1000
        Run "taskkill /im systemsettings.exe /f"
    }
}

HighContrastOff()
{
    file := "C:\Windows\Resources\Themes\Light.theme"
    if FileExist(file)
    {
        Run file
        Sleep 1000
        Run "taskkill /im systemsettings.exe /f"
    }

    file := "C:\Windows\Resources\Themes\aero.theme"
    if FileExist(file)
    {
        Run file
        Sleep 1000
        Run "taskkill /im systemsettings.exe /f"
    }
}

ResizeAllWindowsHeight()
{
    windowList := WinGetList()
    resizedCount := 0

    for hwnd in windowList
    {
        try
        {
            if !WinExist("ahk_id " hwnd) || WinGetMinMax("ahk_id " hwnd) != 0
                continue
            if !WinGetTitle("ahk_id " hwnd)
                continue
            WinGetPos &x, &y, &width, &height, "ahk_id " hwnd
            if !height || !width
                continue
            WinMove x, 0, width, 1440, "ahk_id " hwnd
            resizedCount++
        }
        catch
        {
            continue
        }
    }
}

Split3()
{
    ToolTip "SPLIT3"
    WipeKbdState()
    delay1 := 300
    Sleep delay1
    Send "{LWin down}"
    Sleep delay1
    Send "z"
    Sleep delay1
    Send "{LWin Up}"
    Sleep delay1
    Send "9"
    Sleep delay1
    Send "2"
    Sleep delay1
    Send "{enter}"
    ToolTip
}

MoveAndResizeAllWindows()
{
    targetX := 1344
    targetY := 0
    targetW := 2527
    targetH := A_ScreenHeight
    windowList := WinGetList()
    resizedCount := 0

    for hwnd in windowList
    {
        try
        {
            if !WinExist("ahk_id " hwnd)
                continue
            if !WinGetTitle("ahk_id " hwnd)
                continue
            WinGetPos &x, &y, &width, &height, "ahk_id " hwnd
            if !height || !width
                continue
            if WinGetMinMax("ahk_id " hwnd) != 0
                WinRestore "ahk_id " hwnd
            WinMove targetX, targetY, targetW, targetH, "ahk_id " hwnd
            resizedCount++
        }
        catch
        {
            continue
        }
    }

    return resizedCount
}

MoveAndResizeAllSkinny()
{
    excludedTitles := ["Plex", "Voice Recorder"]
    targetX := 1763
    targetY := 0
    targetW := 1689
    targetH := A_ScreenHeight
    windowList := WinGetList()
    resizedCount := 0

    for hwnd in windowList
    {
        try
        {
            if !WinExist("ahk_id " hwnd)
                continue
            title := WinGetTitle("ahk_id " hwnd)
            if !title
                continue

            skipWindow := false
            for exclusion in excludedTitles
            {
                if InStr(title, exclusion)
                {
                    skipWindow := true
                    break
                }
            }
            if skipWindow
                continue

            WinGetPos &x, &y, &width, &height, "ahk_id " hwnd
            if !height || !width
                continue
            if WinGetMinMax("ahk_id " hwnd) != 0
                WinRestore "ahk_id " hwnd
            WinMove targetX, targetY, targetW, targetH, "ahk_id " hwnd
            resizedCount++
        }
        catch
        {
            continue
        }
    }

    return resizedCount
}
