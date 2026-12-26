# QFRemote touch5 host executor (Windows, in-process Win32 mouse injection).
# Reads one JSON request per line on stdin and writes one JSON reply per line.
# This is the real host side for touchpad/relative actions: move uses the
# current cursor position, click/dclick/rclick/wheel act at the current
# cursor, down/up hold and release the left button, and direct tap/double/
# right/scroll move to the normalized target first. It never reports applied
# unless the Win32 call returned success.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class QfHostTouch {
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT {
        public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public MOUSEINPUT mi; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO {
        public uint cbSize; public uint flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public RECT rcCaret;
    }
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int cb);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint id, ref GUITHREADINFO info);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT r);

    const uint MB_LEFTDOWN = 0x0002, MB_LEFTUP = 0x0004, MB_RIGHTDOWN = 0x0008, MB_RIGHTUP = 0x0010;
    const uint MB_WHEEL = 0x0800, MB_HWHEEL = 0x01000;
    static QfHostTouch() { try { SetProcessDPIAware(); } catch {} }

    static bool Mouse(uint flags, uint data = 0) {
        var input = new INPUT[1];
        input[0].type = 0;
        input[0].mi.dx = 0; input[0].mi.dy = 0;
        input[0].mi.mouseData = data; input[0].mi.dwFlags = flags;
        return SendInput(1, input, Marshal.SizeOf(typeof(INPUT))) == 1;
    }
    static string FocusClass() {
        try {
            var g = new GUITHREADINFO(); g.cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO));
            if (!GetGUIThreadInfo(0, ref g) || g.hwndFocus == IntPtr.Zero) return "other";
            var sb = new StringBuilder(256); GetClassName(g.hwndFocus, sb, sb.Capacity);
            string c = sb.ToString();
            string[] editable = { "Edit", "RichEdit", "Scintilla", "ComboBox", "TEdit", "TMemo" };
            foreach (var e in editable) if (c.IndexOf(e, StringComparison.OrdinalIgnoreCase) >= 0) return "editable";
            return "other";
        } catch { return "other"; }
    }
    static string Reply(bool ok, string focus) {
        return "{\"applied\":" + (ok ? "true" : "false") + ",\"focus\":\"" + focus + "\"}";
    }
    static bool MoveToNormalized(double x, double y) {
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        if (vw <= 1 || vh <= 1) return false;
        int tx = vx + (int)Math.Round(Math.Max(0.0, Math.Min(1.0, x)) * (vw - 1));
        int ty = vy + (int)Math.Round(Math.Max(0.0, Math.Min(1.0, y)) * (vh - 1));
        return SetCursorPos(tx, ty);
    }
    static bool Click(uint down, uint up, int times) {
        for (int i = 0; i < times; i++) {
            if (!Mouse(down) || !Mouse(up)) return false;
            if (i + 1 < times) System.Threading.Thread.Sleep(40);
        }
        return true;
    }
    public static string Handle(string action, double dx, double dy, double delta, double hdx, double x, double y) {
        try {
            switch (action) {
                case "move": {
                    POINT p; if (!GetCursorPos(out p)) return Reply(false, FocusClass());
                    int nx = p.X + (int)Math.Round(dx), ny = p.Y + (int)Math.Round(dy);
                    return Reply(SetCursorPos(nx, ny), FocusClass());
                }
                case "down": return Reply(Mouse(MB_LEFTDOWN), FocusClass());
                case "up": return Reply(Mouse(MB_LEFTUP), FocusClass());
                case "click": return Reply(Click(MB_LEFTDOWN, MB_LEFTUP, 1), FocusClass());
                case "dclick": return Reply(Click(MB_LEFTDOWN, MB_LEFTUP, 2), FocusClass());
                case "rclick": return Reply(Click(MB_RIGHTDOWN, MB_RIGHTUP, 1), FocusClass());
                case "wheel": {
                    bool ok = true;
                    int v = (int)Math.Round(delta), h = (int)Math.Round(hdx);
                    if (v != 0) ok = ok && Mouse(MB_WHEEL, unchecked((uint)v));
                    if (h != 0) ok = ok && Mouse(MB_HWHEEL, unchecked((uint)h));
                    return Reply(ok, FocusClass());
                }
                case "tap": {
                    if (!MoveToNormalized(x, y)) return Reply(false, FocusClass());
                    bool ok = Click(MB_LEFTDOWN, MB_LEFTUP, 1);
                    System.Threading.Thread.Sleep(25);
                    return Reply(ok, FocusClass());
                }
                case "double": {
                    if (!MoveToNormalized(x, y)) return Reply(false, FocusClass());
                    return Reply(Click(MB_LEFTDOWN, MB_LEFTUP, 2), FocusClass());
                }
                case "right": {
                    if (!MoveToNormalized(x, y)) return Reply(false, FocusClass());
                    return Reply(Click(MB_RIGHTDOWN, MB_RIGHTUP, 1), FocusClass());
                }
                case "scroll": {
                    if (!MoveToNormalized(x, y)) return Reply(false, FocusClass());
                    bool ok = true;
                    int v = (int)Math.Round(delta), h = (int)Math.Round(hdx);
                    if (v != 0) ok = ok && Mouse(MB_WHEEL, unchecked((uint)v));
                    if (h != 0) ok = ok && Mouse(MB_HWHEEL, unchecked((uint)h));
                    return Reply(ok, FocusClass());
                }
                default: return Reply(false, FocusClass());
            }
        } catch { return Reply(false, "other"); }
    }
}
"@

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    try {
        $r = $line | ConvertFrom-Json
        $reply = [QfHostTouch]::Handle([string]$r.action, [double]$r.dx, [double]$r.dy, [double]$r.delta, [double]$r.hx, [double]$r.x, [double]$r.y)
        [Console]::Out.WriteLine($reply)
        [Console]::Out.Flush()
    } catch {
        [Console]::Out.WriteLine('{"applied":false,"focus":"other"}')
        [Console]::Out.Flush()
    }
}
