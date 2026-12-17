using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Xml;
using System.Xml.Linq;

namespace InkDesk {
    // Rebuild the package from checked entries. No name in the ZIP is ever
    // passed to a filesystem API or used to select a local file.
    internal static class DocxPackage {
        const int MaxPart = 64 * 1024 * 1024, MaxXml = 32 * 1024 * 1024;
        const int MaxExpanded = 128 * 1024 * 1024, MaxFiles = 4096;
        const string TooBig = "文档解压后过大或附件过多，请压缩图片或另存为 PDF 后导入。";
        const string Invalid = "这份 DOCX 可能已损坏、加密或格式不兼容。请另存为 PDF 后导入。";
        const string Active = "文档含宏、嵌入对象或不支持的内容。请在 Word 中另存为 PDF 后导入。";
        const string External = "文档需要加载外部资源。请将外部内容嵌入文档，或另存为 PDF 后导入。";
        const string MainType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
        const string WordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        const string StrictWordNs = "http://purl.oclc.org/ooxml/wordprocessingml/main";
        const string RelNs = "http://schemas.openxmlformats.org/package/2006/relationships";
        const string TypeNs = "http://schemas.openxmlformats.org/package/2006/content-types";
        static readonly Regex Blocked = new Regex(@"macroenabled|vbaproject|vbadata|activex|oleobject|/embeddings?/|/package$|/control$|/afchunk$|/attachedtemplate$|/subdocument$|/externallink|/webextension|/customui/|/attachedtoolbars|/customizations|/keymapcustomizations|/mailmerge", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        static readonly Regex Binary = new Regex(@"\.(?:jpe?g|png|bmp|gif|tiff?|emf|wmf|webp|odttf|ttf|woff2?)$|^word/printerSettings/printerSettings[0-9]+\.bin$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        static readonly Regex SafeField = new Regex(@"\A\s*(?:PAGE|NUMPAGES|SECTION|SECTIONPAGES|PAGEREF|REF|NOTEREF|STYLEREF|TOC|SEQ|TOA|TC|XE|INDEX|LISTNUM|AUTONUM(?:LGL|OUT)?|DATE|TIME|SAVEDATE|CREATEDATE|PRINTDATE|DOCPROPERTY|AUTHOR|TITLE|SUBJECT|KEYWORDS|COMMENTS|FILENAME|FILESIZE|NUMCHARS|NUMWORDS|HYPERLINK|SYMBOL|EQ|FORMTEXT|FORMCHECKBOX|FORMDROPDOWN|MERGEFIELD|DOCVARIABLE|IF|QUOTE|SET|ISVALID|COMPARE|=)(?=\s|\\|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        internal static void Prepare(byte[] file, string target, CancellationToken stop) {
            if (file.Length < 22 || file.Length > DocxRequest.MaxDocx || file[0] != 'P' || file[1] != 'K' || file[2] != 3 || file[3] != 4)
                throw new DocxProblem(Invalid);
            try {
                using (var input = new ZipArchive(new MemoryStream(file, false), ZipArchiveMode.Read)) {
                    if (input.Entries.Count > MaxFiles) throw new DocxProblem(TooBig);
                    var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    long expanded = 0;
                    foreach (var part in input.Entries) {
                        stop.ThrowIfCancellationRequested();
                        string path = part.FullName;
                        if (path.Length > 512 || path.Length == 0 || path[0] == '/' || path.IndexOfAny(new [] {'\\',':','\0','?','#','%'}) >= 0 ||
                            path.Split('/').Any(s => s == "." || s == "..") || path.Contains("//") || !names.Add(path)) throw new DocxProblem(Invalid);
                        if (Blocked.IsMatch("/" + path)) throw new DocxProblem(Active);
                        if (part.Length < 0 || part.Length > MaxPart || (expanded += part.Length) > MaxExpanded) throw new DocxProblem(TooBig);
                    }
                    if (input.GetEntry("[Content_Types].xml") == null || input.GetEntry("word/document.xml") == null ||
                        input.GetEntry("_rels/.rels") == null) throw new DocxProblem(Invalid);
                    using (var stream = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    using (var output = new ZipArchive(stream, ZipArchiveMode.Create)) {
                        foreach (var part in input.Entries) {
                            stop.ThrowIfCancellationRequested();
                            string name = part.FullName;
                            if (name.EndsWith("/", StringComparison.Ordinal) && part.Length == 0) continue;
                            string suffix = name.Substring(name.LastIndexOf('.') + 1).ToLowerInvariant();
                            bool xml = suffix == "xml" || suffix == "rels" || suffix == "vml" || suffix == "svg";
                            if (!xml && !Binary.IsMatch(name)) throw new DocxProblem(Active);
                            if (xml && part.Length > MaxXml) throw new DocxProblem(TooBig);
                            byte[] content = ReadPart(part, stop);
                            using (var sink = output.CreateEntry(name, CompressionLevel.Fastest).Open()) {
                                if (xml) {
                                    XDocument doc = ReadXml(content);
                                    if (name == "[Content_Types].xml") VerifyTypes(doc.Root);
                                    else if (suffix == "rels") VerifyRelations(doc.Root, name, names);
                                    else VerifyContent(doc.Root, name, stop);
                                    // Serialize the same parsed XML that we validated, stripping
                                    // processing instructions, DTDs and byte-encoding ambiguities.
                                    doc.Declaration = new XDeclaration("1.0", "UTF-8", "yes");
                                    doc.Save(sink, SaveOptions.DisableFormatting);
                                } else {
                                    if (content.Length < 2 || (content[0] == 'M' && content[1] == 'Z') ||
                                        (content[0] == 'P' && content[1] == 'K') ||
                                        (content[0] == 0xd0 && content[1] == 0xcf)) throw new DocxProblem(Active);
                                    sink.Write(content, 0, content.Length);
                                }
                            }
                        }
                    }
                }
            } catch (InvalidDataException) { throw new DocxProblem(Invalid); }
            catch (XmlException) { throw new DocxProblem(Invalid); }
            catch (UriFormatException) { throw new DocxProblem(Invalid); }
        }

        static byte[] ReadPart(ZipArchiveEntry part, CancellationToken stop) {
            var buffer = new byte[(int)part.Length];
            using (var stream = part.Open()) {
                int pos = 0;
                while (pos < buffer.Length) {
                    stop.ThrowIfCancellationRequested();
                    int count = stream.Read(buffer, pos, Math.Min(65536, buffer.Length - pos));
                    if (count == 0) throw new DocxProblem(Invalid);
                    pos += count;
                }
                if (stream.ReadByte() != -1) throw new DocxProblem(TooBig);
            }
            return buffer;
        }

        static XDocument ReadXml(byte[] content) {
            var settings = new XmlReaderSettings {
                DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, IgnoreProcessingInstructions = true,
                MaxCharactersInDocument = MaxXml, MaxCharactersFromEntities = 16384
            };
            using (var reader = XmlReader.Create(new MemoryStream(content, false), settings)) {
                XDocument doc = XDocument.Load(reader, LoadOptions.PreserveWhitespace);
                if (doc.Root == null) throw new DocxProblem(Invalid);
                return doc;
            }
        }
        static void VerifyTypes(XElement root) {
            if (root.Name != XName.Get("Types", TypeNs)) throw new DocxProblem(Invalid);
            bool main = false;
            foreach (var item in root.Elements()) {
                string type = (string)item.Attribute("ContentType") ?? "";
                if (Blocked.IsMatch(type) || type.IndexOf("executable", StringComparison.OrdinalIgnoreCase) >= 0)
                    throw new DocxProblem(Active);
                if ((string)item.Attribute("PartName") == "/word/document.xml") {
                    if (main || type != MainType) throw new DocxProblem(Invalid);
                    main = true;
                }
            }
            if (!main) throw new DocxProblem(Invalid);
        }

        static void VerifyRelations(XElement root, string path, HashSet<string> names) {
            if (root.Name != XName.Get("Relationships", RelNs)) throw new DocxProblem(Invalid);
            int directory = path.LastIndexOf("_rels/", StringComparison.OrdinalIgnoreCase);
            if (directory < 0) throw new DocxProblem(Invalid);
            var basis = new Uri("https://inkdesk-blank.local/" + path.Substring(0, directory));
            bool main = false;
            foreach (var item in root.Elements()) {
                if (item.Name != XName.Get("Relationship", RelNs)) throw new DocxProblem(Invalid);
                string type = (string)item.Attribute("Type") ?? "";
                string target = (string)item.Attribute("Target") ?? "";
                string mode = (string)item.Attribute("TargetMode") ?? "Internal";
                if (Blocked.IsMatch(type)) throw new DocxProblem(Active);
                if (mode == "External" && type.EndsWith("/hyperlink", StringComparison.OrdinalIgnoreCase)) {
                    // Keep styled hyperlink text and bookmarks without exposing
                    // an external URL or local path to the conversion process.
                    item.SetAttributeValue("Target", "about:blank");
                    continue;
                }
                if (mode != "Internal" || String.IsNullOrWhiteSpace(target)) throw new DocxProblem(External);
                string decoded = Uri.UnescapeDataString(target);
                if (decoded.Contains("\\") || decoded.Contains(":") || decoded.Contains("//") || decoded.Contains("%") ||
                    decoded.Contains("?") || decoded.Any(Char.IsControl)) throw new DocxProblem(External);
                var resolved = new Uri(basis, decoded);
                string part = Uri.UnescapeDataString(resolved.AbsolutePath.Substring(1));
                if (resolved.Host != "inkdesk-blank.local" || !names.Contains(part)) throw new DocxProblem(External);
                if (path == "_rels/.rels" && type.EndsWith("/officeDocument", StringComparison.Ordinal)) {
                    if (main || part != "word/document.xml") throw new DocxProblem(Invalid);
                    main = true;
                }
            }
            if (path == "_rels/.rels" && !main) throw new DocxProblem(Invalid);
        }

        static void CheckField(string text) {
            if (String.IsNullOrWhiteSpace(text) || !SafeField.IsMatch(text)) throw new DocxProblem(Active);
        }
        static string Attr(XElement item, string name) {
            return (string)item.Attributes().FirstOrDefault(a => a.Name.LocalName == name) ?? "";
        }
        static void VerifyContent(XElement root, string name, CancellationToken stop) {
            if (name == "word/document.xml" && (root.Name.LocalName != "document" ||
                (root.Name.NamespaceName != WordNs && root.Name.NamespaceName != StrictWordNs))) throw new DocxProblem(Invalid);
            var fields = new Stack<StringBuilder>();
            foreach (XElement item in root.DescendantsAndSelf()) {
                stop.ThrowIfCancellationRequested();
                string tag = item.Name.LocalName;
                switch (tag.ToLowerInvariant()) {
                    case "oleobject": case "control": case "altchunk": case "subdoc": case "attachedtemplate":
                    case "mailmerge": case "script": case "foreignobject": case "externaldata": case "webextension":
                    case "object": case "movie": case "contentpart": case "datasource": case "odso":
                        throw new DocxProblem(Active);
                    case "updatefields":
                        item.SetAttributeValue(item.Name.Namespace + "val", "false");
                        break;
                    case "fldsimple": CheckField(Attr(item, "instr")); break;
                    case "fldchar":
                        string kind = Attr(item, "fldCharType");
                        if (kind == "begin") {
                            if (fields.Count > 64) throw new DocxProblem(Active);
                            if (fields.Count > 0 && fields.Peek() != null) {
                                CheckField(fields.Peek().ToString());
                                fields.Peek().Append(" ");
                            }
                            fields.Push(new StringBuilder());
                        } else if (kind == "separate" || kind == "end") {
                            if (fields.Count == 0) throw new DocxProblem(Active);
                            var code = fields.Pop();
                            if (code != null) CheckField(code.ToString());
                            if (kind == "separate") fields.Push(null);
                        } else throw new DocxProblem(Active);
                        break;
                    case "instrtext": case "delinstrtext":
                        if (fields.Count == 0 || fields.Peek() == null || item.Value.Length + fields.Peek().Length > 32768)
                            throw new DocxProblem(Active);
                        fields.Peek().Append(item.Value);
                        break;
                }
                foreach (var a in item.Attributes()) {
                    string attr = a.Name.LocalName.ToLowerInvariant();
                    if (attr == "src" || attr == "href" || attr == "sourcefile" || attr == "originalsrc") {
                        if (a.Value.Length != 0 && !a.Value.StartsWith("#", StringComparison.Ordinal)) throw new DocxProblem(External);
                    }
                    if (item.Name.NamespaceName == "http://www.w3.org/2000/svg" &&
                        (attr.StartsWith("on", StringComparison.Ordinal) || a.Value.IndexOf("url(", StringComparison.OrdinalIgnoreCase) >= 0 &&
                         a.Value.IndexOf("url(#", StringComparison.OrdinalIgnoreCase) < 0)) throw new DocxProblem(External);
                }
                if (tag == "style" && item.Name.NamespaceName == "http://www.w3.org/2000/svg") throw new DocxProblem(External);
            }
            if (fields.Count != 0) throw new DocxProblem(Active);
        }
    }
}
