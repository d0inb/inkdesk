using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;

namespace InkDesk {
    internal sealed partial class DeskWindow {
        // Only the embedded top-level document can use this byte-in/byte-out bridge.
        static bool IsDeskPage(string url) {
            return url == Page || (url != null && url.StartsWith(Page + "#", StringComparison.Ordinal));
        }
        readonly SemaphoreSlim documentInput = new SemaphoreSlim(1, 1);
        CancellationTokenSource documentStop;
        string convertingId;
        int documentGeneration;

        void CancelDocumentImports() {
            documentGeneration++;
            if (documentStop != null) documentStop.Cancel();
        }
        void DocumentReply(int generation, string message) {
            if (generation != documentGeneration || closing || failed || IsDisposed || view == null) return;
            try {
                if (IsDeskPage(view.Source)) view.PostWebMessageAsJson(message);
            } catch (InvalidOperationException) { } catch (System.Runtime.InteropServices.COMException) { }
        }

        async void DocumentMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
            if (closing || failed || IsDisposed || !IsDeskPage(e.Source)) return;
            int generation = documentGeneration;
            string input;
            try { input = e.WebMessageAsJson; } catch (Exception) { return; }
            if (String.IsNullOrEmpty(input)) return;

            // Read large JSON off the UI thread. Keep the arrival order even if a
            // small cancel message is received while a large request is decoding.
            await documentInput.WaitAsync();
            DocxRequest request = null;
            CancellationTokenSource stop = null;
            try {
                if (closing || generation != documentGeneration) return;
                request = await Task.Run(() => DocxRequest.Parse(input));
                input = null;
                if (request == null || closing || generation != documentGeneration) return;
                if (request.Cancel) {
                    if (convertingId == request.Id && documentStop != null) documentStop.Cancel();
                    return;
                }
                if (request.Error != null || documentStop != null) {
                    DocumentReply(generation, DocxRequest.Failure(request.Id, request.Error ?? "正在处理另一份 Word 文档，请稍后再试。"));
                    return;
                }
                convertingId = request.Id;
                documentStop = stop = new CancellationTokenSource();
            } catch (Exception) { return; } finally { documentInput.Release(); }

            string result;
            try {
                result = await DocxConverter.ConvertAsync(request, stop.Token);
            } catch (Exception) {
                result = DocxRequest.Failure(request.Id, "未能读取 Word 页码。请用 Word 另存为 PDF 后导入。");
            } finally {
                documentStop = null;
                convertingId = null;
                stop.Dispose();
            }
            DocumentReply(generation, result);
        }
    }

    internal sealed class DocxRequest {
        internal const int MaxDocx = 24 * 1024 * 1024;
        internal const int MaxPdf = 50 * 1024 * 1024;
        const int EncodedMax = (MaxDocx + 2) / 3 * 4;
        const string TooLarge = "Word 文件超过 24 MB，请压缩图片或另存为 PDF 后导入。";
        const string Invalid = "无法读取这份 DOCX。请确认文件未加密，或另存为 PDF 后导入。";
        static readonly Regex IdFormat = new Regex(@"\A[a-zA-Z0-9-]{1,64}\z", RegexOptions.CultureInvariant);
        internal string Id, Encoded, Error;
        internal bool Cancel;

        internal static DocxRequest Parse(string message) {
            if (message.Length > EncodedMax + 4096) {
                // Do not allocate another copy of an oversized upload. The app
                // writes its request header (type, id, name) before the payload.
                string header = message.Substring(0, 2048);
                var id = Regex.Match(header, "\"id\"\\s*:\\s*\"([a-zA-Z0-9-]{1,64})\"");
                if (id.Success && Regex.IsMatch(header, "\"type\"\\s*:\\s*\"inkdesk:docx\""))
                    return new DocxRequest { Id = id.Groups[1].Value, Error = TooLarge };
                return null;
            }
            var json = new JavaScriptSerializer { MaxJsonLength = EncodedMax + 4096, RecursionLimit = 4 };
            Dictionary<string, object> data;
            try { data = json.DeserializeObject(message) as Dictionary<string, object>; }
            catch (ArgumentException) { return null; } catch (InvalidOperationException) { return null; }
            object idValue, typeValue, nameValue, bytesValue;
            if (data == null || !data.TryGetValue("id", out idValue) || !data.TryGetValue("type", out typeValue)) return null;
            string requestId = idValue as string, type = typeValue as string;
            if (requestId == null || !IdFormat.IsMatch(requestId)) return null;
            if (type == "inkdesk:docx-cancel" && data.Count == 2) return new DocxRequest { Id = requestId, Cancel = true };
            if (type != "inkdesk:docx") return null;
            var request = new DocxRequest { Id = requestId, Error = Invalid };
            if (data.Count != 4 || !data.TryGetValue("name", out nameValue) || !data.TryGetValue("bytes", out bytesValue)) return request;
            string name = nameValue as string, encoded = bytesValue as string;
            if (String.IsNullOrWhiteSpace(name) || name.Length > 255 || name.Length <= 5 ||
                name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || !name.EndsWith(".docx", StringComparison.OrdinalIgnoreCase)) {
                request.Error = "只支持 .docx 格式的 Word 文档。请另存为 DOCX 或 PDF 后导入。";
                return request;
            }
            if (String.IsNullOrEmpty(encoded)) return request;
            if (encoded.Length > EncodedMax) { request.Error = TooLarge; return request; }
            if (encoded.Length % 4 != 0 || !encoded.StartsWith("UEsDB", StringComparison.Ordinal)) return request;
            request.Encoded = encoded;
            request.Error = null;
            return request;
        }

        internal byte[] Decode() {
            string text = Encoded;
            Encoded = null;
            if (text == null) throw new DocxProblem(Invalid);
            for (int i = 0; i < text.Length; i++)
                if (text[i] <= 32) throw new DocxProblem(Invalid);
            try {
                byte[] content = Convert.FromBase64String(text);
                if (content.Length > MaxDocx) throw new DocxProblem(TooLarge);
                return content;
            } catch (FormatException) { throw new DocxProblem(Invalid); }
        }
        internal static string Failure(string id, string error) {
            return new JavaScriptSerializer().Serialize(new { type = "inkdesk:docx-result", id = id, ok = false, error = error });
        }
        internal static string Success(string id, byte[] pdf) {
            // id and base64 are a strict ASCII subset with no JSON escapes.
            return "{\"type\":\"inkdesk:docx-result\",\"id\":\"" + id + "\",\"ok\":true,\"pdf\":\"" +
                Convert.ToBase64String(pdf) + "\"}";
        }
    }

    internal sealed class DocxProblem : Exception {
        internal DocxProblem(string detail) : base(detail) { }
    }
}
