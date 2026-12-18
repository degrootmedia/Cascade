# Watches the desktop while a test command runs: which window is in front, and every top-level window that is
# shown. Started and read by scripts/focus-audit.mjs; it writes one JSON object per line to -Out and stops when
# the file -Stop appears. It only listens (SetWinEventHook, out of context): it never touches another window.
#
# Keep this file ASCII: Windows PowerShell 5.1 reads a script without a byte-order mark as cp1252.
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][string]$Stop
)
$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies 'System.Windows.Forms' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class FocusWatch {
  delegate void WinEventProc(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  delegate bool EnumProc(IntPtr hwnd, IntPtr l);

  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint thread, uint flags);
  [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr l);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr handle, int cls, ref PBI info, int size, out int returned);

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct PBI { public IntPtr ExitStatus, Peb, Affinity, Priority, Pid, ParentPid; }

  // The process that started this one (0 when it cannot be asked).
  static uint ParentOf(uint pid) {
    var h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (h == IntPtr.Zero) return 0;
    try {
      var info = new PBI(); int returned;
      return NtQueryInformationProcess(h, 0, ref info, Marshal.SizeOf(typeof(PBI)), out returned) == 0 ? (uint)info.ParentPid.ToInt64() : 0;
    } finally { CloseHandle(h); }
  }

  const uint EVENT_SYSTEM_FOREGROUND = 0x0003, EVENT_OBJECT_SHOW = 0x8002;
  const uint WINEVENT_OUTOFCONTEXT = 0, WINEVENT_SKIPOWNPROCESS = 2;
  const int GWL_STYLE = -16, GWL_EXSTYLE = -20, DWMWA_CLOAKED = 14;
  const long WS_EX_TOOLWINDOW = 0x80, WS_EX_APPWINDOW = 0x40000, WS_EX_NOACTIVATE = 0x08000000, WS_CHILD = 0x40000000;

  static StreamWriter log;
  static WinEventProc keep; // the hook's delegate must not be collected
  static readonly Dictionary<uint, string[]> procs = new Dictionary<uint, string[]>();
  static readonly HashSet<IntPtr> seenVisible = new HashSet<IntPtr>();
  static readonly long started = DateTime.UtcNow.Ticks;

  static string J(string s) {
    var b = new StringBuilder("\"");
    foreach (var c in s ?? "") {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < 32) b.Append(' ');
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }

  // name; start time (ISO); "1" when the process was already running when the watch began, "0" when it started
  // during it, "?" when Windows will not say; the processes above it, nearest first (who started it)
  static string[] Proc(uint pid) {
    string[] p;
    if (procs.TryGetValue(pid, out p)) return p;
    p = new[] { "?", "", "?", "" };
    try {
      var pr = Process.GetProcessById((int)pid);
      p[0] = pr.ProcessName;
      try { var t = pr.StartTime.ToUniversalTime(); p[1] = t.ToString("o"); p[2] = t.Ticks < started ? "1" : "0"; } catch { }
    } catch { }
    var above = new List<string>();
    for (uint at = ParentOf(pid); at != 0 && above.Count < 12; at = ParentOf(at)) above.Add(at.ToString());
    p[3] = string.Join(",", above);
    procs[pid] = p;
    return p;
  }

  static string Describe(IntPtr hwnd) {
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    var p = Proc(pid);
    var cls = new StringBuilder(256); GetClassName(hwnd, cls, 256);
    RECT r; GetWindowRect(hwnd, out r);
    long ex = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
    int cloaked = 0; DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, 4);
    // The title is kept for windows of processes that started during the watch only: the rest are the person's own.
    var title = new StringBuilder(200);
    if (p[2] == "0") GetWindowText(hwnd, title, 200);
    return "\"hwnd\":" + hwnd.ToInt64() + ",\"pid\":" + pid + ",\"process\":" + J(p[0]) + ",\"processStarted\":" + J(p[1]) + ",\"old\":" + (p[2] == "1" ? "true" : p[2] == "0" ? "false" : "null")
      + ",\"startedBy\":[" + p[3] + "]"
      + ",\"class\":" + J(cls.ToString()) + ",\"title\":" + J(title.ToString())
      + ",\"rect\":[" + r.Left + "," + r.Top + "," + (r.Right - r.Left) + "," + (r.Bottom - r.Top) + "]"
      + ",\"visible\":" + (IsWindowVisible(hwnd) ? "true" : "false") + ",\"minimized\":" + (IsIconic(hwnd) ? "true" : "false")
      + ",\"cloaked\":" + (cloaked != 0 ? "true" : "false")
      + ",\"toolWindow\":" + ((ex & WS_EX_TOOLWINDOW) != 0 ? "true" : "false") + ",\"appWindow\":" + ((ex & WS_EX_APPWINDOW) != 0 ? "true" : "false")
      + ",\"noActivate\":" + ((ex & WS_EX_NOACTIVATE) != 0 ? "true" : "false");
  }

  static void Write(string kind, IntPtr hwnd) {
    log.WriteLine("{\"t\":" + J(DateTime.UtcNow.ToString("o")) + ",\"event\":" + J(kind) + "," + Describe(hwnd) + "}");
    log.Flush();
  }

  static void OnEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    try {
      if (hwnd == IntPtr.Zero) return;
      if (evt == EVENT_SYSTEM_FOREGROUND) { Write("foreground", hwnd); return; }
      // A window itself (not a part of one), and a top-level one.
      if (idObject != 0 || idChild != 0) return;
      if ((GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64() & WS_CHILD) != 0 || GetAncestor(hwnd, 2) != hwnd) return;
      Write("show", hwnd);
    } catch { }
  }

  // Twice a second: every top-level window that is visible now and was not at the last look.
  // This catches a window the hook did not report, and tells how long one stayed.
  static void Sweep() {
    var now = new HashSet<IntPtr>();
    EnumWindows((h, l) => { if (IsWindowVisible(h)) now.Add(h); return true; }, IntPtr.Zero);
    foreach (var h in now) if (!seenVisible.Contains(h)) { try { Write("visible", h); } catch { } }
    foreach (var h in seenVisible) if (!now.Contains(h)) { log.WriteLine("{\"t\":" + J(DateTime.UtcNow.ToString("o")) + ",\"event\":\"gone\",\"hwnd\":" + h.ToInt64() + "}"); }
    seenVisible.Clear();
    foreach (var h in now) seenVisible.Add(h);
    log.Flush();
  }

  public static void Run(string outFile, string stopFile) {
    log = new StreamWriter(outFile, false, new UTF8Encoding(false));
    // What is on the desktop when the watch begins: none of it is the run's doing.
    EnumWindows((h, l) => { if (IsWindowVisible(h)) seenVisible.Add(h); return true; }, IntPtr.Zero);
    log.WriteLine("{\"t\":" + J(DateTime.UtcNow.ToString("o")) + ",\"event\":\"start\",\"visibleAtStart\":" + seenVisible.Count + "}");
    Write("foreground", GetForegroundWindow());
    keep = OnEvent;
    var h1 = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, keep, 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
    var h2 = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, IntPtr.Zero, keep, 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
    if (h1 == IntPtr.Zero || h2 == IntPtr.Zero) throw new Exception("SetWinEventHook failed");
    log.WriteLine("{\"t\":" + J(DateTime.UtcNow.ToString("o")) + ",\"event\":\"hooked\"}");
    log.Flush();
    var timer = new Timer { Interval = 500 };
    timer.Tick += (s, e) => { if (File.Exists(stopFile)) Application.ExitThread(); else Sweep(); };
    timer.Start();
    Application.Run(); // the message loop the hooks are delivered on
    UnhookWinEvent(h1); UnhookWinEvent(h2);
    log.WriteLine("{\"t\":" + J(DateTime.UtcNow.ToString("o")) + ",\"event\":\"stop\"}");
    log.Close();
  }
}
'@

[FocusWatch]::Run($Out, $Stop)
