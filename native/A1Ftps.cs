using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace InkDesk
{
    // Implicit FTPS. Certificate inspection never logs in. No print or machine-control channel.
    internal static class A1Ftps
    {
        const int Port = 990, MaxFile = 64 * 1024 * 1024, MaxList = 2 * 1024 * 1024;
        const int ControlIdleMs = 8000, DataIdleMs = 15000;
        static readonly Regex FileName = new Regex(@"\A[A-Za-z0-9_][A-Za-z0-9_-]{0,89}\.[Gg][Cc][Oo][Dd][Ee]\z");
        static readonly Regex Passive = new Regex(@"\((\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})\)");

        static IPAddress Address(string ip, string serial)
        {
            if (!InkPrinter.Private(ip)) throw Fail("请填写打印机的局域网 IPv4 地址。");
            if (!InkPrinter.ValidSerial(serial)) throw Fail("请核对这台 A1 的 15 位序列号。");
            return IPAddress.Parse(ip);
        }

        // Both the initial inspection and all subsequent channels require the expected
        // A1 identity and certificate dates. A known pin is mandatory for any login.
        internal static string Identity(X509Certificate certificate, string serial, DateTime utc)
        {
            if (certificate == null || !InkPrinter.ValidSerial(serial)) return null;
            using (X509Certificate2 leaf = new X509Certificate2(certificate))
            {
                if (!String.Equals(leaf.GetNameInfo(X509NameType.SimpleName, false), serial, StringComparison.OrdinalIgnoreCase)
                    || utc < leaf.NotBefore.ToUniversalTime() || utc > leaf.NotAfter.ToUniversalTime()) return null;
                return Hash(leaf.RawData);
            }
        }

        internal static string Inspect(string ip, string serial)
        {
            using (Session session = new Session(Address(ip, serial), serial, null, 18000))
            {
                try { return session.Inspect(); }
                catch (Exception ex)
                {
                    if (session.CertificateRejected)
                        throw Fail("证书中的序列号或有效期不符。请核对机身序列号和电脑时间。");
                    if (ex is TimeoutException)
                        throw Fail("读取证书超时。请核对 IP 地址，确认电脑与 A1 在同一局域网。");
                    throw Fail("无法读取 A1 的证书。请核对地址、局域网访问设置和打印机状态。");
                }
            }
        }

        internal static string Test(string ip, string code, string serial, string fingerprint)
        {
            return Run(ip, code, serial, fingerprint, null, null);
        }

        internal static string Upload(string ip, string code, string serial, string fingerprint,
                                      string name, byte[] data)
        {
            if (name == null || !FileName.IsMatch(name))
                throw Fail("文件名请用英文字母、数字、下划线或连字符，主名最多 90 个字符，扩展名用 .gcode。");
            if (data == null || data.Length == 0 || data.Length > MaxFile)
                throw Fail("请选择非空且不超过 64 MB 的 G-code 文件。");
            return Run(ip, code, serial, fingerprint, name, data);
        }

        static InvalidOperationException Fail(string message)
        {
            var error = new InvalidOperationException(message);
            error.Data["InkDeskFtps"] = true;
            return error;
        }

        static string Run(string ip, string code, string serial, string pin, string name, byte[] data)
        {
            IPAddress addr = Address(ip, serial);
            if (code == null || !Regex.IsMatch(code, @"\A[\x21-\x7E]{8}\z"))
                throw Fail("请检查打印机的 8 位局域网访问码。");
            if (pin == null || !Regex.IsMatch(pin, @"\A[0-9a-fA-F]{64}\z"))
                throw Fail("请检查设备序列号和 SHA-256 证书指纹。");

            pin = pin.ToUpperInvariant();
            using (Session session = new Session(addr, serial, pin, data == null ? 35000 : 240000))
            {
                try
                {
                    if (data == null)
                    {
                        session.Login(code);
                        session.ListRoot();
                        return "已连接 A1，设备身份已核验，可读取存储卡根目录。";
                    }
                    // Serialize copies from this desktop across all instances of the application.
                    using (Mutex gate = new Mutex(false, @"Local\InkDesk_FTPS_" + pin))
                    {
                        bool held;
                        try { held = gate.WaitOne(0); }
                        catch (AbandonedMutexException) { held = true; }
                        if (!held) throw Fail("这台打印机已有上传任务，请等它完成后再试。");
                        try
                        {
                            session.Login(code);
                            return session.Put(name, data);
                        }
                        finally { gate.ReleaseMutex(); }
                    }
                }
                catch (Exception ex)
                {
                    // Never surface server-provided text, the command line or a raw system exception.
                    string error;
                    if (session.CertificateRejected)
                        error = "设备证书指纹、序列号或有效期不符，已中止连接。请核对打印机身份和电脑时间。";
                    else if (ex is TimeoutException)
                        error = session.Stage + "超时，请检查局域网连接后重试。";
                    else if (ex is AuthenticationException)
                        error = "无法建立加密连接，请核对打印机地址、证书和电脑时间。";
                    else if (ex is InvalidOperationException && ex.Data.Contains("InkDeskFtps"))
                        error = ex.Message;
                    else if (ex is SocketException || ex is IOException)
                        error = session.Stage + "失败，请确认打印机在线、地址正确且局域网连接正常。";
                    else
                        error = session.Stage + "失败，请检查打印机连接和存储卡状态。";
                    if (session.Writing != null)
                        error += " “" + session.Writing + "”可能已写入，请先在存储卡上核对。";
                    throw Fail(error);
                }
            }
        }

        static string Hex(byte[] bytes) { return BitConverter.ToString(bytes).Replace("-", ""); }
        static string Hash(byte[] data)
        {
            using (SHA256 sha = SHA256.Create()) { return Hex(sha.ComputeHash(data)); }
        }

        sealed class Session : IDisposable
        {
            readonly IPAddress address;
            readonly string serial, fingerprint;
            readonly int totalMs;
            readonly Stopwatch timer = Stopwatch.StartNew();
            readonly byte[] readBuffer = new byte[4096];
            int offset, count;
            TcpClient client;
            SslStream control;
            internal string Stage = "连接打印机", Writing;
            internal volatile bool CertificateRejected;

            internal Session(IPAddress address, string serial, string fingerprint, int totalMs)
            {
                this.address = address;
                this.serial = serial;
                this.fingerprint = fingerprint;
                this.totalMs = totalMs;
            }

            int Remaining(int limit)
            {
                long remaining = totalMs - timer.ElapsedMilliseconds;
                if (remaining <= 0) throw new TimeoutException();
                return (int)Math.Min(remaining, limit);
            }

            void WaitFor(Task task, int limit)
            {
                if (!task.IsCompleted && !((IAsyncResult)task).AsyncWaitHandle.WaitOne(Remaining(limit)))
                    throw new TimeoutException();
                task.GetAwaiter().GetResult();
            }

            TcpClient Connect(int port)
            {
                // PASV's advertised host is untrusted. Always connect to the pinned control peer.
                TcpClient tcp = new TcpClient(AddressFamily.InterNetwork);
                try
                {
                    tcp.NoDelay = true;
                    WaitFor(tcp.ConnectAsync(address, port), ControlIdleMs);
                    tcp.ReceiveTimeout = tcp.SendTimeout = Remaining(DataIdleMs);
                    return tcp;
                }
                catch { tcp.Close(); throw; }
            }

            internal string Inspect()
            {
                string observed = null;
                using (TcpClient tcp = Connect(Port))
                using (SslStream probe = new SslStream(tcp.GetStream(), false,
                    delegate(object sender, X509Certificate certificate, X509Chain chain, SslPolicyErrors errors)
                    {
                        observed = Identity(certificate, serial, DateTime.UtcNow);
                        CertificateRejected = observed == null;
                        // Deliberately reject this handshake. Trust is a separate user action.
                        return false;
                    }))
                {
                    try { WaitFor(probe.AuthenticateAsClientAsync(serial, null, SslProtocols.Tls12, false), ControlIdleMs); }
                    catch (AuthenticationException) { if (observed == null) throw; }
                    catch (IOException) { if (observed == null) throw; }
                    if (observed == null) throw new AuthenticationException();
                    return observed;
                }
            }

            bool Validate(object sender, X509Certificate certificate, X509Chain chain, SslPolicyErrors errors)
            {
                bool ok = false;
                try
                {
                    ok = !String.IsNullOrEmpty(fingerprint) &&
                         Identity(certificate, serial, DateTime.UtcNow) == fingerprint;
                    return ok;
                }
                finally { if (!ok) CertificateRejected = true; }
            }

            SslStream Secure(TcpClient tcp)
            {
                SslStream tls = new SslStream(tcp.GetStream(), false, Validate);
                try
                {
                    WaitFor(tls.AuthenticateAsClientAsync(serial, null, SslProtocols.Tls12, false), ControlIdleMs);
                    if (!tls.IsAuthenticated || !tls.IsEncrypted || !tls.IsSigned)
                        throw new AuthenticationException();
                    tls.ReadTimeout = tls.WriteTimeout = Remaining(DataIdleMs);
                    return tls;
                }
                catch { tcp.Close(); tls.Dispose(); throw; }
            }

            internal void Login(string code)
            {
                client = Connect(Port);
                control = Secure(client);
                Expect(Reply(), 220);
                Stage = "登录打印机";
                int reply = Send("USER bblp");
                if (reply == 331) reply = Send("PASS " + code);
                if (reply == 530 || reply == 430)
                    throw Fail("登录失败，请核对打印机的局域网访问码。");
                Expect(reply, 230);
                Stage = "建立加密数据通道";
                Expect(Send("PBSZ 0"), 200);
                Expect(Send("PROT P"), 200);
                Expect(Send("TYPE I"), 200);
                Stage = "打开存储卡根目录";
                Expect(Send("CWD /"), 250);
            }

            void WriteCommand(string command)
            {
                byte[] bytes = Encoding.ASCII.GetBytes(command + "\r\n");
                try
                {
                    control.WriteTimeout = Remaining(ControlIdleMs);
                    control.Write(bytes, 0, bytes.Length);
                }
                finally { Array.Clear(bytes, 0, bytes.Length); }
            }

            int Send(string command) { WriteCommand(command); return Reply(); }

            string ReadLine()
            {
                StringBuilder line = new StringBuilder();
                while (line.Length < 4096)
                {
                    if (offset >= count)
                    {
                        control.ReadTimeout = Remaining(ControlIdleMs);
                        count = control.Read(readBuffer, 0, readBuffer.Length);
                        offset = 0;
                        if (count == 0) throw new EndOfStreamException();
                    }
                    char c = (char)readBuffer[offset++];
                    if (c == '\n') return line.ToString().TrimEnd('\r');
                    line.Append(c);
                }
                throw Fail("打印机返回的响应过长，已停止传输。");
            }

            string last;
            int Reply()
            {
                last = ReadLine();
                int code;
                if (last.Length < 3 || !Int32.TryParse(last.Substring(0, 3), NumberStyles.None,
                                                       CultureInfo.InvariantCulture, out code) ||
                    (last.Length > 3 && last[3] != ' ' && last[3] != '-'))
                    throw Fail("无法识别打印机的 FTPS 响应。");
                if (last.Length > 3 && last[3] == '-')
                {
                    string terminator = last.Substring(0, 3) + " ";
                    for (int n = 0; n < 64; n++)
                    {
                        last = ReadLine();
                        if (last.StartsWith(terminator, StringComparison.Ordinal)) return code;
                    }
                    throw Fail("打印机返回的响应行数过多。");
                }
                return code;
            }

            void Expect(int code, int expected, int alternative = -1)
            {
                if (code == expected || code == alternative) return;
                if (code == 452 || code == 552) throw Fail("存储卡空间不足，无法写入文件。");
                if (code == 530) throw Fail("打印机拒绝登录，请核对局域网访问码。");
                throw Fail(Stage + "失败，打印机返回 " + code.ToString(CultureInfo.InvariantCulture) + "。");
            }

            int PassivePort()
            {
                Expect(Send("PASV"), 227);
                Match m = Passive.Match(last);
                if (!m.Success) throw Fail("打印机返回的数据端口格式异常。");
                int port = 0;
                for (int i = 1; i <= 6; i++)
                {
                    byte value;
                    if (!Byte.TryParse(m.Groups[i].Value, NumberStyles.None, CultureInfo.InvariantCulture, out value))
                        throw Fail("打印机返回的数据端口无效。");
                    if (i > 4) port = port * 256 + value;
                }
                if (port < 1024) throw Fail("打印机返回的数据端口超出允许范围。");
                return port;
            }

            void Transfer(string command, Action<SslStream> io, string writing = null)
            {
                using (TcpClient data = Connect(PassivePort()))
                {
                    if (writing != null) Writing = writing;
                    Expect(Send(command), 125, 150);
                    using (SslStream stream = Secure(data))
                    {
                        io(stream);
                        if (writing != null)
                        {
                            stream.Flush();
                            WaitFor(stream.ShutdownAsync(), DataIdleMs);
                        }
                    }
                }
                Expect(Reply(), 226, 250);
            }

            int Read(SslStream data, byte[] buffer)
            {
                data.ReadTimeout = Remaining(DataIdleMs);
                return data.Read(buffer, 0, buffer.Length);
            }

            internal Dictionary<string, string> ListRoot()
            {
                Stage = "读取存储卡根目录";
                string names;
                using (MemoryStream list = new MemoryStream())
                {
                    Transfer("NLST", delegate(SslStream data)
                    {
                        byte[] buffer = new byte[16384];
                        int n;
                        while ((n = Read(data, buffer)) > 0)
                        {
                            if (list.Length + n > MaxList) throw Fail("存储卡根目录列表过大，已停止传输。");
                            list.Write(buffer, 0, n);
                        }
                    });
                    names = Encoding.UTF8.GetString(list.GetBuffer(), 0, (int)list.Length);
                }
                var found = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                using (StringReader reader = new StringReader(names))
                {
                    string line;
                    int entries = 0;
                    while ((line = reader.ReadLine()) != null)
                    {
                        if (++entries > 65536) throw Fail("存储卡根目录文件过多，已停止传输。");
                        if (line.StartsWith("./", StringComparison.Ordinal)) line = line.Substring(2);
                        else if (line.StartsWith("/", StringComparison.Ordinal)) line = line.Substring(1);
                        if (line.IndexOf('/') >= 0 || line.IndexOf('\\') >= 0 || line.IndexOf('\0') >= 0)
                            throw Fail("存储卡根目录列表格式异常，已停止传输。");
                        if (line.Length > 0) found[line] = line;
                    }
                }
                return found;
            }

            // SIZE is a second, direct check even if the name was absent from NLST.
            // Non-support is distinct from a transient error or a malformed reply.
            long Size(string name)
            {
                Stage = "核对同名文件";
                int code = Send("SIZE " + name);
                if (code == 550) return -1;
                if (code == 500 || code == 502 || code == 504) return -2;
                Expect(code, 213);
                long size;
                if (last.Length < 5 || !Int64.TryParse(last.Substring(4).Trim(), NumberStyles.None,
                                                        CultureInfo.InvariantCulture, out size))
                    throw Fail("无法确认卡上文件的大小，已停止传输。");
                return size;
            }

            string RemoteHash(string name)
            {
                Stage = "回读并核验卡上文件";
                using (SHA256 sha = SHA256.Create())
                {
                    Transfer("RETR " + name, delegate(SslStream stream)
                    {
                        byte[] buffer = new byte[65536];
                        int total = 0, n;
                        while ((n = Read(stream, buffer)) > 0)
                        {
                            total += n;
                            if (total > MaxFile) throw Fail("回读的文件超过 64 MB，已停止核验。");
                            sha.TransformBlock(buffer, 0, n, null, 0);
                        }
                        sha.TransformFinalBlock(new byte[0], 0, 0);
                    });
                    return Hex(sha.Hash);
                }
            }

            internal string Put(string name, byte[] data)
            {
                string digest = Hash(data);
                string stem = name.Substring(0, name.Length - 6);
                string tag = "-" + digest.Substring(0, 10).ToLowerInvariant();
                string prefix = stem.Substring(0, Math.Min(75, stem.Length)) + tag;
                var names = ListRoot();
                for (int i = 0; i < 32; i++)
                {
                    string candidate = i == 0 ? name : prefix +
                        (i == 1 ? String.Empty : "-" + i.ToString(CultureInfo.InvariantCulture)) + ".gcode";
                    string actual;
                    bool listed = names.TryGetValue(candidate, out actual);
                    if (!listed) actual = candidate;
                    if (!FileName.IsMatch(actual)) throw Fail("同名文件的名称异常，已停止传输。");
                    long size = Size(actual);
                    if (listed || size >= 0)
                    {
                        if ((size < 0 || size == data.LongLength) && RemoteHash(actual) == digest)
                            return "已跳过 " + actual + "，卡上已有相同内容（SHA-256 已核验）。";
                        continue;
                    }

                    // Recheck immediately before STOR so a newly arrived file is never selected
                    // from the stale directory snapshot. FTP STOR itself has no exclusive-create flag.
                    names = ListRoot();
                    if (names.ContainsKey(candidate)) { i--; continue; }
                    Stage = "上传文件";
                    Transfer("STOR " + candidate, delegate(SslStream stream)
                    {
                        for (int at = 0; at < data.Length; at += 65536)
                        {
                            stream.WriteTimeout = Remaining(DataIdleMs);
                            stream.Write(data, at, Math.Min(65536, data.Length - at));
                        }
                    }, candidate);
                    if (RemoteHash(candidate) != digest)
                        throw Fail("回读的 SHA-256 与原稿不一致，请勿使用这份文件。");
                    Writing = null;
                    return "已上传 " + candidate + "，回读 SHA-256 已核验。";
                }
                throw Fail("同名文件过多，请换一个英文文件名。");
            }

            public void Dispose()
            {
                // Closing the control connection also terminates the session after any partial error.
                try { if (client != null) client.Close(); } catch { }
                try { if (control != null) control.Dispose(); } catch { }
            }
        }
    }
}