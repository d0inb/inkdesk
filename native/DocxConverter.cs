using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace InkDesk {
    internal static class DocxConverter {
        const string WordId = "{000209FF-0000-0000-C000-000000000046}";
        const string NoWord = "未能启动独立的 Microsoft Word。可在 Word 或 WPS 中另存为 PDF，再导入排版台。";
        const string CannotRead = "Word 未能完成分页。请确认文档可正常打开，或另存为 PDF 后导入。";
        const string Canceled = "已取消 Word 导入。";
        const string TimedOut = "Word 分页超时。请关闭 Word 提示窗口后重试，或另存为 PDF 后导入。";
        const int LimitMs = 90000;
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

        internal static Task<string> ConvertAsync(DocxRequest request, CancellationToken cancel) {
            var result = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            var worker = new Thread(delegate() {
                using (var timeout = new CancellationTokenSource(LimitMs))
                using (var stop = CancellationTokenSource.CreateLinkedTokenSource(cancel, timeout.Token)) {
                    string reply;
                    try {
                        byte[] pdf = ConvertDocument(request, stop.Token);
                        reply = DocxRequest.Success(request.Id, pdf);
                    } catch (DocxProblem ex) {
                        reply = DocxRequest.Failure(request.Id, ex.Message);
                    } catch (Exception) {
                        reply = DocxRequest.Failure(request.Id, CannotRead);
                    }
                    if (stop.IsCancellationRequested)
                        reply = DocxRequest.Failure(request.Id, cancel.IsCancellationRequested ? Canceled : TimedOut);
                    result.TrySetResult(reply);
                }
            });
            // Word automation is STA-only. Keep the cleanup thread alive briefly
            // on window close, even after the UI message loop has stopped.
            worker.Name = "InkDesk Word pagination";
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
            return result.Task;
        }

        static byte[] ConvertDocument(DocxRequest request, CancellationToken stop) {
            stop.ThrowIfCancellationRequested();
            string folder = Path.Combine(Path.GetTempPath(), "InkDesk-" + Guid.NewGuid().ToString("N"));
            string source = Path.Combine(folder, "input.docx");
            string target = Path.Combine(folder, "pages.pdf");
            Directory.CreateDirectory(folder);
            try {
                DocxPackage.Prepare(request.Decode(), source, stop);
                stop.ThrowIfCancellationRequested();
                File.SetAttributes(source, FileAttributes.ReadOnly);
                RenderWord(source, target, stop);
                stop.ThrowIfCancellationRequested();
                using (var stream = File.OpenRead(target)) {
                    if (stream.Length > DocxRequest.MaxPdf)
                        throw new DocxProblem("分页后的 PDF 超过 50 MB，请压缩文档中的图片后重试。");
                    if (stream.Length < 8) throw new DocxProblem(CannotRead);
                    byte[] bytes = new byte[(int)stream.Length];
                    int read = 0;
                    while (read < bytes.Length) {
                        stop.ThrowIfCancellationRequested();
                        int count = stream.Read(bytes, read, Math.Min(65536, bytes.Length - read));
                        if (count == 0) throw new DocxProblem(CannotRead);
                        read += count;
                    }
                    if (bytes[0] != '%' || bytes[1] != 'P' || bytes[2] != 'D' || bytes[3] != 'F' || bytes[4] != '-')
                        throw new DocxProblem(CannotRead);
                    return bytes;
                }
            } finally {
                // Word can keep the lock file open for a moment after Quit.
                for (int attempt = 0; attempt < 12; attempt++) {
                    try {
                        if (!Directory.Exists(folder)) break;
                        foreach (string file in Directory.GetFiles(folder)) {
                            File.SetAttributes(file, FileAttributes.Normal);
                            File.Delete(file);
                        }
                        Directory.Delete(folder);
                        break;
                    } catch (IOException) { } catch (UnauthorizedAccessException) { }
                    Thread.Sleep(100 + attempt * 30);
                }
            }
        }

        static void Release(object value) {
            try { if (value != null && Marshal.IsComObject(value)) Marshal.FinalReleaseComObject(value); }
            catch (InvalidComObjectException) { }
        }

        static Process IdentifyWord(object docs, HashSet<int> existing) {
            dynamic empty = null, window = null;
            try {
                // A hidden blank document gives us a supported Word.Window.Hwnd
                // before the user's (already sanitized) input is opened.
                empty = ((dynamic)docs).Add(Type.Missing, false, 0, false);
                window = empty.ActiveWindow;
                uint id;
                if (GetWindowThreadProcessId(new IntPtr((int)window.Hwnd), out id) == 0 ||
                    id == 0 || existing.Contains((int)id)) throw new DocxProblem(NoWord);
                var process = Process.GetProcessById((int)id);
                if (!String.Equals(process.ProcessName, "WINWORD", StringComparison.OrdinalIgnoreCase) ||
                    process.MainWindowHandle != IntPtr.Zero || process.Handle == IntPtr.Zero) {
                    process.Dispose();
                    throw new DocxProblem(NoWord);
                }
                return process;
            } finally {
                Release((object)window);
                if (empty != null) { try { empty.Close(0); } catch (Exception) { } }
                Release((object)empty);
            }
        }

        static void RenderWord(string source, string target, CancellationToken stop) {
            // Never attach to the running object table or resolve a WPS alias.
            string registration = Registry.GetValue(@"HKEY_CLASSES_ROOT\CLSID\" + WordId + @"\LocalServer32", "", "") as string;
            if (String.IsNullOrEmpty(registration) || registration.IndexOf(@"\WINWORD.EXE", StringComparison.OrdinalIgnoreCase) < 0)
                throw new DocxProblem(NoWord);
            var existing = new HashSet<int>();
            foreach (var process in Process.GetProcessesByName("WINWORD")) using (process) existing.Add(process.Id);
            dynamic word = null, docs = null, document = null;
            Process owned = null;
            bool fresh = false;
            Timer emergency = null;
            CancellationTokenRegistration registrationStop = new CancellationTokenRegistration();
            object guard = new object();
            try {
                stop.ThrowIfCancellationRequested();
                word = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(WordId), true));
                if (word == null || (bool)word.Visible || (string)word.Name != "Microsoft Word") throw new DocxProblem(NoWord);
                docs = word.Documents;
                if ((int)docs.Count != 0) throw new DocxProblem(NoWord);
                fresh = true;
                word.AutomationSecurity = 3; // msoAutomationSecurityForceDisable
                word.DisplayAlerts = 0;
                word.ScreenUpdating = false;
                owned = IdentifyWord((object)docs, existing);
                // Cancel cooperatively first. If Word is blocked in a modal COM
                // call, only the retained handle of that private, hidden server
                // may be terminated. Never enumerate and stop other instances.
                emergency = new Timer(delegate {
                    lock (guard) {
                        if (owned == null) return;
                        try {
                            owned.Refresh();
                            if (!owned.HasExited && owned.MainWindowHandle == IntPtr.Zero) {
                                owned.Kill();
                                owned.WaitForExit(2500);
                            }
                        } catch (Exception) { }
                    }
                }, null, Timeout.Infinite, Timeout.Infinite);
                registrationStop = stop.Register(delegate { emergency.Change(2200, Timeout.Infinite); });
                stop.ThrowIfCancellationRequested();
                // ConfirmConversions=false, ReadOnly=true, AddToRecentFiles=false,
                // Visible=false. Later optional arguments differ by Word version.
                document = docs.Open(source, false, true, false, Type.Missing, Type.Missing, false,
                    Type.Missing, Type.Missing, Type.Missing, Type.Missing, false);
                stop.ThrowIfCancellationRequested();
                if (document == null || !(bool)document.ReadOnly) throw new DocxProblem(CannotRead);
                document.Repaginate();
                stop.ThrowIfCancellationRequested();
                document.ExportAsFixedFormat(target, 17, false);
                stop.ThrowIfCancellationRequested();
            } catch (COMException) {
                throw new DocxProblem(owned == null ? NoWord : CannotRead);
            } finally {
                if (document != null) { try { document.Close(0); } catch (Exception) { } }
                Release((object)document);
                if (fresh) {
                    try { if (!(bool)word.Visible && (int)docs.Count == 0) word.Quit(0); } catch (Exception) { }
                }
                Release((object)docs);
                Release((object)word);
                registrationStop.Dispose();
                if (emergency != null) emergency.Dispose();
                lock (guard) {
                    if (owned != null) { owned.Dispose(); owned = null; }
                }
            }
        }
    }
}
