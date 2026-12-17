using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace InkDesk {
    internal sealed partial class DeskWindow : Form {
        const string Origin = "https://inkdesk-blank.local/";
        const string Page = Origin + "index.html";
        const string HtmlHeaders = "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n"
            + "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n"
            + "Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; "
            + "img-src 'self' data: blob:; font-src data: blob:; connect-src blob: data:; worker-src blob:; "
            + "base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'";
        readonly System.Web.Script.Serialization.JavaScriptSerializer json = new System.Web.Script.Serialization.JavaScriptSerializer();
        readonly WebView2 web;
        readonly Label load;
        readonly Placement place = new Placement();
        readonly EventWaitHandle pulse;
        readonly HashSet<CoreWebView2DownloadOperation> pending = new HashSet<CoreWebView2DownloadOperation>();
        RegisteredWaitHandle wait;
        CoreWebView2Environment engine;
        CoreWebView2 view;
        bool isReady, closing, mayClose, tracking, failed;
        string loadError;
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        protected override bool ShowWithoutActivation { get { return Program.Test; } }

        internal DeskWindow(EventWaitHandle activate) {
            pulse = activate;
            Text = Program.Title;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(247, 248, 246);
            Font = new Font("Microsoft YaHei UI", 10f);
            if (Program.Test) { ShowInTaskbar = false; Opacity = 0; }
            place.Restore(this);
            load = new Label { Dock = DockStyle.Fill, Text = "正在打开笔迹排版台…", TextAlign = ContentAlignment.MiddleCenter,
                ForeColor = Color.FromArgb(79, 91, 85), BackColor = BackColor };
            web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor, AllowExternalDrop = true };
            Controls.Add(web);
            Controls.Add(load);
            load.BringToFront();
        }

        protected override void OnShown(EventArgs e) {
            base.OnShown(e);
            tracking = true;
            place.Track(this);
            wait = ThreadPool.RegisterWaitForSingleObject(pulse, delegate {
                try { BeginInvoke(new Action(BringBack)); } catch (InvalidOperationException) { }
            }, null, Timeout.Infinite, false);
            try {
                int caption = ColorTranslator.ToWin32(Color.FromArgb(250, 250, 249));
                int text = ColorTranslator.ToWin32(Color.FromArgb(35, 46, 42));
                DwmSetWindowAttribute(Handle, 35, ref caption, 4);
                DwmSetWindowAttribute(Handle, 36, ref text, 4);
            } catch (DllNotFoundException) { } catch (EntryPointNotFoundException) { }
            if (Program.Test) StartSmokeTimeout();
            InitializeWebView();
        }
        void BringBack() {
            if (Program.Test) return;
            if (closing || IsDisposed) return;
            if (WindowState == FormWindowState.Minimized) ShowWindow(Handle, 9);
            Activate();
            SetForegroundWindow(Handle);
            if (isReady && Enabled) web.Focus();
        }

        async void InitializeWebView() {
            try {

                var options = new CoreWebView2EnvironmentOptions { Language = "zh-CN", AreBrowserExtensionsEnabled = false };
                string profile = Path.GetFullPath(Path.Combine(Program.DataDir, "WebView2"));
                engine = await CoreWebView2Environment.CreateAsync(null, profile, options);
                if (!String.Equals(Path.GetFullPath(engine.UserDataFolder).TrimEnd(Path.DirectorySeparatorChar),
                    profile, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("系统指定的浏览器数据目录与独立版不一致。请检查 WebView2 目录设置。");
                if (IsDisposed || closing) return;
                await web.EnsureCoreWebView2Async(engine);
                if (IsDisposed || closing) return;
                view = web.CoreWebView2;
                var s = view.Settings;
                s.AreDefaultScriptDialogsEnabled = true;
                s.IsGeneralAutofillEnabled = false;
                s.IsPasswordAutosaveEnabled = false;
                s.AreDevToolsEnabled = false;
                s.AreBrowserAcceleratorKeysEnabled = false;
                s.AreHostObjectsAllowed = false;
                s.IsStatusBarEnabled = false;
                s.IsBuiltInErrorPageEnabled = false;
                s.IsWebMessageEnabled = true;
                s.IsZoomControlEnabled = false;
                s.IsPinchZoomEnabled = false;
                s.IsSwipeNavigationEnabled = false;

                // Serve only the embedded page under a stable private origin. No local
                // directory or external HTML file is ever mapped into the WebView.
                view.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
                view.WebResourceRequested += Serve;
                view.WebMessageReceived += RouteDeskMessage;
                view.NavigationStarting += delegate(object _, CoreWebView2NavigationStartingEventArgs a) {
                    if (!IsDeskPage(a.Uri)) a.Cancel = true;
                    else if (a.Uri == Page && isReady) CancelDocumentImports();
                };
                view.NewWindowRequested += delegate(object _, CoreWebView2NewWindowRequestedEventArgs a) { a.Handled = true; };
                view.PermissionRequested += delegate(object _, CoreWebView2PermissionRequestedEventArgs a) {
                    if (a.PermissionKind == CoreWebView2PermissionKind.MultipleAutomaticDownloads && a.Uri.StartsWith(Origin, StringComparison.Ordinal))
                        a.State = CoreWebView2PermissionState.Allow;
                    else if (a.PermissionKind != CoreWebView2PermissionKind.ClipboardRead && a.PermissionKind != CoreWebView2PermissionKind.FileReadWrite)
                        a.State = CoreWebView2PermissionState.Deny;
                };
                view.ContextMenuRequested += delegate(object _, CoreWebView2ContextMenuRequestedEventArgs a) {
                    for (int i = a.MenuItems.Count - 1; i >= 0; i--) {
                        switch (a.MenuItems[i].Name) {
                            case "undo": case "redo": case "cut": case "copy": case "paste":
                            case "pasteAndMatchStyle": case "selectAll": break;
                            default: a.MenuItems.RemoveAt(i); break;
                        }
                    }
                    if (a.MenuItems.Count == 0) a.Handled = true;
                };
                view.DownloadStarting += Download;
                view.NavigationCompleted += Loaded;
                view.ProcessFailed += delegate(object _, CoreWebView2ProcessFailedEventArgs a) {
                    if (closing || IsDisposed) return;
                    if (a.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited
                        || a.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                        Fail(new Exception("排版窗口意外停止，请关闭并重新打开应用。"));
                };
                if (Program.Test) await PrepareSmokeTest();
                if (!IsDisposed && !closing) view.Navigate(Page);
            } catch (WebView2RuntimeNotFoundException) {
                Fail(new Exception("这台电脑缺少 Microsoft Edge WebView2 运行时，请安装该运行时后重新打开。"));
            } catch (Exception ex) { Fail(ex); }
        }

        void Serve(object sender, CoreWebView2WebResourceRequestedEventArgs e) {
            string uri = e.Request.Uri;
            if (uri == Page && e.Request.Method == "GET" && e.ResourceContext == CoreWebView2WebResourceContext.Document) {
                try {
                    var source = Program.OpenPage();
                    e.Response = engine.CreateWebResourceResponse(source, 200, "OK", HtmlHeaders);
                } catch (Exception ex) {
                    loadError = ex.Message;
                    e.Response = engine.CreateWebResourceResponse(null, 500, "Read failed", "");
                }
            } else if (uri.StartsWith("https:", StringComparison.OrdinalIgnoreCase) || uri.StartsWith("http:", StringComparison.OrdinalIgnoreCase)) {
                e.Response = engine.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store");
            }
        }

        void Loaded(object sender, CoreWebView2NavigationCompletedEventArgs e) {
            if (IsDisposed || closing || e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            if (!e.IsSuccess || e.HttpStatusCode != 200 || loadError != null) {
                Fail(new Exception(loadError ?? ("无法读取排版页面，错误代码 " + e.WebErrorStatus + "。")));
                return;
            }
            if (isReady) return;
            isReady = true;
            load.Visible = false;
            web.BringToFront();
            if (Program.Test) BeginInvoke(new Action(RunSmokeTest));
            else web.Focus();
        }

        void Fail(Exception ex) {
            if (failed || IsDisposed || closing) return;
            failed = true;
            if (Program.Test) {
                Program.ExitStatus = 2;
                try { Program.WriteTestResult(false, smokeStage + "/" + ex.GetBaseException().GetType().Name); } catch { }
            }
            BeginInvoke(new Action(delegate {
                if (!Program.Test) MessageBox.Show(this, ex.GetBaseException().Message, Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                mayClose = true;
                Close();
            }));
        }

        static readonly Dictionary<string, string> Types = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
            {".gcode", "A1 书写文件"}, {".svg", "SVG 矢量图"}, {".png", "PNG 图片"}, {".json", "JSON 文稿备份"}, {".zip", "ZIP 压缩文件"},
            {".txt", "纯文本文档"}, {".pdf", "PDF 文档"}, {".jpg", "JPEG 图片"}, {".jpeg", "JPEG 图片"},
            {".webp", "WebP 图片"}, {".csv", "CSV 表格"}
        };
        void Download(object sender, CoreWebView2DownloadStartingEventArgs e) {
            e.Handled = true;
            if (Program.Test) { e.Cancel = true; Fail(new InvalidOperationException()); return; }
            var deferral = e.GetDeferral();
            // Defer native dialogs until the WebView2 event has returned. A nested
            // modal message loop inside a COM callback would stall the renderer.
            BeginInvoke(new Action(delegate {
                try {
                    var op = e.DownloadOperation;
                    string name = Path.GetFileName(e.ResultFilePath);
                    string ext = Path.GetExtension(name).ToLowerInvariant(), type;
                    if (closing || !Types.TryGetValue(ext, out type)
                        || !(op.Uri.StartsWith("blob:" + Origin, StringComparison.OrdinalIgnoreCase) ||
                             op.Uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase))) {
                        e.Cancel = true;
                        throw new InvalidDataException("不支持当前文件类型。请重新选择导出格式。");
                    }
                    ExportJob job;
                    ConfigureDownload(e,name,ext,type,out job);
                    if(e.Cancel)return;
                    pending.Add(op);
                    // Keep the same WebView2 wrapper from start to finish. Querying the
                    // COM event a second time can return a different managed object.
                    EventHandler<object> complete=null;
                    complete=delegate {
                        if(op.State==CoreWebView2DownloadState.InProgress||!pending.Remove(op))return;
                        op.StateChanged-=complete;
                        FinishDownload(op,job);
                    };
                    op.StateChanged+=complete;
                    complete(op,EventArgs.Empty);
                } catch (Exception ex) {
                    e.Cancel = true;
                    if (Program.Test) Fail(ex);
                    else if (!closing) MessageBox.Show(this, ex.GetBaseException().Message, "无法保存文件", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                } finally { deferral.Complete(); }
            }));
        }

        protected override void OnFormClosing(FormClosingEventArgs e) {
            base.OnFormClosing(e);
            if (e.Cancel) return;
            if (mayClose || !isReady || e.CloseReason != CloseReason.UserClosing) {
                closing = true;
                CancelDocumentImports();
                if (!failed && !Program.Test) place.Save();
                return;
            }
            e.Cancel = true;
            if (closing) return;
            if (a1Sending) {
                if (!Program.Test) MessageBox.Show(this, "正在上传并回读文件，请等核验完成后再关闭。", Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            if (pending.Count > 0) {
                if (!Program.Test) MessageBox.Show(this, "正在写入文件，保存完成后就可以关闭窗口。", Program.Title,
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            closing = true;
            CancelDocumentImports();
            FlushAndClose();
        }
        async void FlushAndClose() {
            // Dispose() alone does not guarantee that the pagehide handler will run.
            // Flush pending editor changes before destroying the browser controller.
            try {
                var flush = view.ExecuteScriptAsync("if(typeof persist==='function' && (typeof uiReady==='undefined'||uiReady)) persist();");
                await Task.WhenAny(flush, Task.Delay(1800));
            } catch (Exception) { }
            mayClose = true;
            if (!IsDisposed && IsHandleCreated) BeginInvoke(new Action(Close));
        }

        protected override void OnFormClosed(FormClosedEventArgs e) {
            if (smokeTimeout != null) smokeTimeout.Dispose();
            if (wait != null) wait.Unregister(null);
            tracking = false;
            base.OnFormClosed(e);
        }
        protected override void OnResize(EventArgs e) {
            base.OnResize(e);
            if (tracking && !closing) place.Track(this);
        }
        protected override void OnLocationChanged(EventArgs e) {
            base.OnLocationChanged(e);
            if (tracking && !closing) place.Track(this);
        }
        [StructLayout(LayoutKind.Sequential)] struct DpiRect { public int Left, Top, Right, Bottom; }
        protected override void WndProc(ref Message m) {
            if (m.Msg == 0x02E0 && m.LParam != IntPtr.Zero) {
                int dpi = m.WParam.ToInt32() & 0xFFFF;
                var r = (DpiRect)Marshal.PtrToStructure(m.LParam, typeof(DpiRect));
                var next = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
                base.WndProc(ref m);
                MinimumSize = Placement.Minimum(Screen.FromRectangle(next).WorkingArea, dpi);
                if (WindowState == FormWindowState.Normal) Bounds = next;
                return;
            }
            base.WndProc(ref m);
        }
    }
}


