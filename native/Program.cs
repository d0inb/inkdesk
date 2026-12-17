using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("笔迹排版台 · 独立版")]
[assembly: AssemblyDescription("本机手写排版与笔迹管理")]
[assembly: AssemblyProduct("笔迹排版台 · 独立版")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: ComVisible(false)]

namespace InkDesk {
    internal static class Program {
        internal const string Title = "笔迹排版台 · 独立版";

        internal const string HtmlResource = "InkDesk.index.html";
        internal static Stream OpenPage() {
            Stream html = typeof(Program).Assembly.GetManifestResourceStream(HtmlResource);
            if (html == null || html.Length == 0) throw new InvalidDataException("未能读取内置排版页面，请重新解压完整的笔迹排版台。");
            return html;
        }
        internal static bool Test;
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int SetCurrentProcessExplicitAppUserModelID(string id);
        internal static string DataDir;
        internal static int ExitStatus;
        [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint processId);
        [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();

        [STAThread]
        static int Main(string[] args) {
            Test = args.Length == 1 && args[0] == "--self-test";
            if (args.Length != 0 && !Test) return 64;
            string identity = @"Local\InkDeskBlank.53E9BB27.134D.4E8B.B529" + (Test ? ".selftest" : "");
            try {
                SetCurrentProcessExplicitAppUserModelID("InkDeskBlank.Desktop" + (Test ? ".SelfTest" : ""));
                string dataRoot = Test ? Path.Combine(Environment.CurrentDirectory, "qa")
                    : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (String.IsNullOrWhiteSpace(dataRoot) || !Path.IsPathRooted(dataRoot))
                    throw new InvalidOperationException("无法确定本机应用数据目录。");
                DataDir = Path.Combine(dataRoot, Test ? "session-" + Guid.NewGuid().ToString("N") : "InkDeskBlank");
                // Never inherit an override that could point this process at another application's browser profile.
                Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", null, EnvironmentVariableTarget.Process);
                using (var pulse = new EventWaitHandle(false, EventResetMode.AutoReset, identity + ".activate"))
                using (var shared = MemoryMappedFile.CreateOrOpen(identity + ".owner", 4))
                using (var owner = shared.CreateViewAccessor(0, 4))
                using (var gate = new Mutex(false, identity + ".instance")) {
                    bool first;
                    try { first = gate.WaitOne(0); } catch (AbandonedMutexException) { first = true; }
                    if (!first) {
                        if (Test) return 5;
                        // A user-launched second process may transfer its foreground
                        // permission to the primary window before requesting focus.
                        uint processId = owner.ReadUInt32(0);
                        if (!Test && processId > 0 && DifferentInstallation(processId)) {
                            MessageBox.Show("另一份独立版正在运行。请先保存文稿并关闭原窗口，再打开这一份。"
                                + "\n\n本机同一用户的独立版共用文稿和笔迹。", Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                            return 0;
                        }
                        if (processId > 0) AllowSetForegroundWindow(processId);
                        pulse.Set();
                        return 0;
                    }
                    owner.Write(0, GetCurrentProcessId());
                    try {
                        Directory.CreateDirectory(DataDir);
                        if (Test) { ExitStatus = 3; WriteTestResult(false, "starting"); }
                        Application.EnableVisualStyles();
                        Application.SetCompatibleTextRenderingDefault(false);
                        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                        using (var window = new DeskWindow(pulse)) Application.Run(window);
                    } finally { gate.ReleaseMutex(); }
                }
            } catch (Exception ex) {
                if (Test) {
                    try { WriteTestResult(false, ex.GetBaseException().GetType().Name); } catch { }
                } else {
                    MessageBox.Show("无法打开笔迹排版台。\n\n" + ex.GetBaseException().Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return 1;
            }
            return ExitStatus;
        }
        internal static void WriteTestResult(bool ok, string step) {
            if (!Test || String.IsNullOrEmpty(DataDir)) return;
            var report = new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(
                new { ok = ok, step = step, session = Path.GetFileName(DataDir) });
            File.WriteAllText(Path.Combine(Path.GetDirectoryName(DataDir), "self-test.json"), report,
                new System.Text.UTF8Encoding(false));
        }
        static bool DifferentInstallation(uint processId) {
            try {
                using (var other = Process.GetProcessById((int)processId))
                    return !String.Equals(other.MainModule.FileName, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase);
            } catch (ArgumentException) { } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
            return false;
        }
    }

    // Keep bounds in physical pixels with the originating DPI. Changing monitors or
    // disconnecting a display cannot strand the caption bar outside the work area.
    internal sealed class Placement {
        readonly string path = Path.Combine(Program.DataDir, "window.ini");
        internal string LastDirectory = "";
        internal Rectangle Normal;
        internal bool Maximized;
        internal int Dpi;
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point point, uint flags);
        [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);

        static int MonitorDpi(Screen screen) {
            try {
                uint x, y;
                var wa = screen.WorkingArea;
                var hMon = MonitorFromPoint(new Point(wa.Left + wa.Width / 2, wa.Top + wa.Height / 2), 2);
                if (GetDpiForMonitor(hMon, 0, out x, out y) == 0 && x >= 72 && x <= 768) return (int)x;
            } catch (EntryPointNotFoundException) { }
            return 96;
        }
        static int Scale(int n, int dpi) { return (int)Math.Round(n * dpi / 96.0); }
        internal static Size Minimum(Rectangle area, int dpi) {
            return new Size(Math.Min(area.Width, Scale(980, dpi)), Math.Min(area.Height, Scale(640, dpi)));
        }
        static int Clamp(int n, int lo, int hi) { return Math.Max(lo, Math.Min(n, hi)); }
        internal void Restore(Form form) {
            Screen screen = Screen.FromPoint(Cursor.Position);
            Rectangle old = Rectangle.Empty;
            int oldDpi = 96;
            try {
                if (!Program.Test && File.Exists(path)) {
                    string[] lines = File.ReadAllLines(path);
                    if (lines.Length >= 6) {
                        int x = Int32.Parse(lines[0]), y = Int32.Parse(lines[1]);
                        int w = Int32.Parse(lines[2]), h = Int32.Parse(lines[3]);
                        oldDpi = Clamp(Int32.Parse(lines[4]), 72, 768);
                        if (w > 0 && h > 0 && w < 100000 && h < 100000 && Math.Abs((long)x) < 100000 && Math.Abs((long)y) < 100000)
                            old = new Rectangle(x, y, w, h);
                        Maximized = lines[5] == "1";
                    }
                    if (lines.Length >= 7 && !Program.Test) LastDirectory = lines[6];
                }
            } catch (Exception) { old = Rectangle.Empty; }
            if (!old.IsEmpty) {
                var saved = Screen.FromRectangle(old);
                if (saved.WorkingArea.IntersectsWith(old)) screen = saved;
                else old = Rectangle.Empty;
            }
            var area = screen.WorkingArea;
            Dpi = MonitorDpi(screen);
            var min = Minimum(area, Dpi);
            int width = old.IsEmpty ? Math.Min(Scale(1500, Dpi), (int)(area.Width * 0.93)) : (int)Math.Round(old.Width * (double)Dpi / oldDpi);
            int height = old.IsEmpty ? Math.Min(Scale(980, Dpi), (int)(area.Height * 0.94)) : (int)Math.Round(old.Height * (double)Dpi / oldDpi);
            width = Clamp(width, min.Width, area.Width);
            height = Clamp(height, min.Height, area.Height);
            int left = old.IsEmpty ? area.Left + (area.Width - width) / 2 : Clamp(old.Left, area.Left, area.Right - width);
            int top = old.IsEmpty ? area.Top + (area.Height - height) / 2 : Clamp(old.Top, area.Top, area.Bottom - height);
            Normal = new Rectangle(left, top, width, height);
            form.MinimumSize = min;
            form.Bounds = Normal;
            if (Maximized) form.WindowState = FormWindowState.Maximized;
        }
        internal void Track(Form form) {
            if (form.WindowState == FormWindowState.Minimized) return;
            Maximized = form.WindowState == FormWindowState.Maximized;
            if (!Maximized && form.Width > 0 && form.Height > 0) {
                Normal = form.Bounds;
                try { uint d = GetDpiForWindow(form.Handle); if (d > 0) Dpi = (int)d; } catch (EntryPointNotFoundException) { }
            }
        }
        internal void Save() {
            try {
                string tmp = path + ".new";
                File.WriteAllLines(tmp, new [] { Normal.X.ToString(), Normal.Y.ToString(), Normal.Width.ToString(),
                    Normal.Height.ToString(), Dpi.ToString(), Maximized ? "1" : "0", LastDirectory });
                if (File.Exists(path)) File.Replace(tmp, path, null);
                else File.Move(tmp, path);
            } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }
}



