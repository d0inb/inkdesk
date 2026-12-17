using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace InkDesk {
    internal sealed class InkPrinter {
        internal string ip, serial, fingerprint, secret;
        internal bool studio;
        static readonly byte[] Entropy=Encoding.UTF8.GetBytes("InkDesk.blank.A1/profile.v1");
        internal static string Location(string dir) { return Path.Combine(dir,"A1-pair.v1.bin"); }
        internal static bool ValidSerial(string serial) {
            return Regex.IsMatch(serial??"", @"\A039[A-Za-z0-9]{12}\z");
        }
        internal static bool Private(string ip) {
            System.Net.IPAddress addr;
            if(String.IsNullOrEmpty(ip) || ip.Length>15 || !System.Net.IPAddress.TryParse(ip,out addr) || addr.ToString()!=ip)return false;
            byte[] b=addr.GetAddressBytes();
            return b.Length==4 && (b[0]==10 || (b[0]==192&&b[1]==168) || (b[0]==172&&b[1]>=16&&b[1]<=31));
        }
        internal static bool ValidCode(string code) {
            return Regex.IsMatch(code??"", @"\A[\x21-\x7E]{8}\z");
        }
        internal bool Valid() {
            return Private(ip) && ValidSerial(serial) && Regex.IsMatch(fingerprint??"", @"\A[A-Fa-f0-9]{64}\z") &&
                (studio ? String.IsNullOrEmpty(secret) : ValidCode(secret));
        }
        internal bool Conflicts(string sn, string pin) {
            return String.Equals(sn,serial,StringComparison.OrdinalIgnoreCase) &&
                !String.Equals(pin,fingerprint,StringComparison.OrdinalIgnoreCase);
        }

        // The entire record, including identifiers, is protected for this Windows user.
        // This edition has no import path for other editions' profiles.
        internal static InkPrinter Local(string dir) {
            byte[] raw=null;
            try {
                string path=Location(dir);
                var info=new FileInfo(path);
                if(!info.Exists || info.Length<1 || info.Length>16384)return null;
                raw=ProtectedData.Unprotect(File.ReadAllBytes(path),Entropy,DataProtectionScope.CurrentUser);
                using(var stream=new MemoryStream(raw,false))
                using(var r=new BinaryReader(stream,Encoding.UTF8)) {
                    if(r.ReadByte()!=1)return null;
                    var p=new InkPrinter { ip=r.ReadString(),serial=r.ReadString(),fingerprint=r.ReadString(),
                        studio=r.ReadBoolean(),secret=r.ReadString() };
                    return stream.Position==stream.Length && p.Valid() ? p : null;
                }
            } catch(Exception) { return null; }
            finally { if(raw!=null)Array.Clear(raw,0,raw.Length); }
        }
        internal static void Save(string dir,InkPrinter p) {
            if(p==null || !p.Valid())throw new InvalidDataException("配对信息无效，请重新核对。");
            string path=Location(dir),temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try {
                byte[] encrypted;
                using(var stream=new MemoryStream(192)) {
                    try {
                        using(var w=new BinaryWriter(stream,Encoding.UTF8,true)) {
                            w.Write((byte)1); w.Write(p.ip); w.Write(p.serial); w.Write(p.fingerprint);
                            w.Write(p.studio); w.Write(p.studio ? "" : p.secret);
                        }
                        byte[] raw=stream.ToArray();
                        try { encrypted=ProtectedData.Protect(raw,Entropy,DataProtectionScope.CurrentUser); }
                        finally { Array.Clear(raw,0,raw.Length); }
                    } finally { Array.Clear(stream.GetBuffer(),0,(int)stream.Length); }
                }
                using(var f=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                    f.Write(encrypted,0,encrypted.Length);
                    f.Flush(true);
                }
                if(File.Exists(path)) File.Replace(temp,path,null); else File.Move(temp,path);
            } catch(Exception) { throw new InvalidDataException("未能加密保存配对信息，请检查本机用户目录与磁盘空间。"); }
            finally { try { if(File.Exists(temp)) File.Delete(temp); } catch(Exception) { } }
        }
        internal string Access() {
            if(!Valid())throw new InvalidDataException("配对信息无效，请重新配对。");
            if(!studio)return secret;
            // Only an explicit selection in the native dialog permits this lookup.
            try {
                string path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),@"BambuStudio\BambuStudio.conf");
                if(new FileInfo(path).Length>8*1024*1024)throw new InvalidDataException();
                string src=File.ReadAllText(path);
                var doc=new JavaScriptSerializer { MaxJsonLength=8*1024*1024 }.Deserialize<Dictionary<string,object>>(src.Substring(0,src.LastIndexOf('}')+1));
                string pass=(string)((Dictionary<string,object>)doc["user_access_code"])[serial];
                if(ValidCode(pass))return pass;
            } catch(Exception) { }
            throw new InvalidDataException("未找到这台 A1 的访问码。请在本机 Bambu Studio 中连接该设备，或改为手动输入。");
        }
    }

    internal sealed class A1Pairing : Form {
        readonly string dir;
        readonly Panel content=new Panel(), footer=new Panel();
        readonly TextBox address=new TextBox(), number=new TextBox(), pin=new TextBox(), code=new TextBox();
        readonly CheckBox consent=new CheckBox(), studio=new CheckBox();
        readonly Button read=new Button(), save=new Button(), remove=new Button(), cancel=new Button();
        readonly Label status=new Label(), pinLabel=new Label();
        static readonly Color Ink=Color.FromArgb(33,54,48), Muted=Color.FromArgb(77,99,91), Green=Color.FromArgb(8,110,87);
        string observed;
        bool busy, closed;
        internal InkPrinter Current {get;private set;}
        internal string Change {get;private set;}

        internal A1Pairing(string directory,InkPrinter current) {
            dir=directory;Current=current;Change="";
            SuspendLayout();
            Text="拓竹 A1 配对";
            Font=new Font("Microsoft YaHei UI",9.5f);
            AutoScaleDimensions=new SizeF(96,96);
            AutoScaleMode=AutoScaleMode.Dpi;
            FormBorderStyle=FormBorderStyle.FixedDialog;
            ShowInTaskbar=false;ShowIcon=false;MinimizeBox=false;MaximizeBox=false;
            StartPosition=FormStartPosition.CenterParent;
            ClientSize=new Size(574,518);
            ForeColor=Ink;BackColor=Color.White;
            content.Dock=DockStyle.Fill;content.AutoScroll=true;
            footer.Dock=DockStyle.Bottom;footer.Height=62;footer.BackColor=Color.FromArgb(245,249,247);
            Controls.Add(content);Controls.Add(footer);

            Label title=Caption(current==null?"配对我的 A1":"管理 A1 配对",18,29);
            title.Font=new Font(Font.FontFamily,13,FontStyle.Bold);title.ForeColor=Ink;
            Caption("在打印机上查看局域网 IPv4 地址和 15 位序列号。一次只能配对一台 A1。",51,22);
            At(content,new Label {Text="局域网 IP 地址",ForeColor=Ink},24,83,178,21);
            At(content,new Label {Text="设备序列号（SN）",ForeColor=Ink},215,83,190,21);
            Field(address,"局域网 IP 地址",24,107,176,30);
            Field(number,"A1 设备序列号",215,107,194,24);
            number.CharacterCasing=CharacterCasing.Upper;
            ActionButton(content,read,"读取证书",423,103,109,false);
            if(current!=null) { address.Text=current.ip;number.Text=current.serial; }
            At(content,pinLabel,24,148,508,22);
            pinLabel.Text="设备证书指纹  ·  SHA-256";
            pin.Multiline=true;pin.ReadOnly=true;pin.WordWrap=false;pin.BorderStyle=BorderStyle.None;
            pin.BackColor=Color.FromArgb(240,246,242);pin.ForeColor=Ink;
            pin.Font=new Font("Consolas",11f,FontStyle.Regular);pin.TextAlign=HorizontalAlignment.Center;
            pin.AccessibleName="设备证书 SHA-256 指纹";
            At(content,pin,24,175,508,48);
            pin.Text=current==null ? "" : PinText(current.fingerprint);
            if(current!=null)pinLabel.Text="已保存的证书指纹  ·  SHA-256";
            Caption("请与可信记录核对指纹。若没有记录，请仅在自己信任的局域网内首次配对。无法确认设备身份时，请取消。",230,42);
            consent.Text="我已核对地址、序列号和以上指纹，信任这台 A1 的证书";
            At(content,consent,24,274,508,26);
            At(content,new Label { Text="局域网访问码（8 位）",ForeColor=Ink },24,309,204,22);
            Field(code,"8 位局域网访问码",24,334,176,32);
            code.UseSystemPasswordChar=true;
            studio.Text="使用本机 Bambu Studio 保存的访问码";
            At(content,studio,215,332,324,28);
            Caption("配对信息由当前 Windows 用户加密保存。验证只读取存储卡目录，不写卡，也不会启动机器。",369,42);
            At(content,status,24,412,508,43);
            ActionButton(footer,remove,"解除配对",24,13,100,false);
            remove.ForeColor=Color.FromArgb(143,67,40);
            bool hasRecord=File.Exists(InkPrinter.Location(dir));
            remove.Visible=hasRecord;
            ActionButton(footer,cancel,"取消",310,13,90,false);
            ActionButton(footer,save,"验证并保存",414,13,136,true);
            cancel.DialogResult=DialogResult.Cancel;CancelButton=cancel;
            AcceptButton=read;
            read.Click+=Inspect;
            save.Click+=Verify;
            remove.Click+=Remove;
            address.TextChanged+=ResetIdentity;number.TextChanged+=ResetIdentity;
            consent.CheckedChanged+=delegate { if(!consent.Checked)code.Clear(); RefreshState(); };
            studio.CheckedChanged+=delegate { code.Clear();RefreshState(); };
            code.TextChanged+=delegate { RefreshState(); };
            Say(current==null && hasRecord?"旧配对无法读取，请重新配对或解除旧配对。":"先点“读取证书”。这一步不会发送访问码。",false);
            RefreshState();
            ResumeLayout(true);
        }

        protected override void OnShown(EventArgs e) {
            base.OnShown(e);
            Rectangle area=Screen.FromControl(this).WorkingArea;
            if(Height>area.Height-16) { Height=area.Height-16;Top=area.Top+8; }
            if(Width>area.Width) { Width=area.Width;Left=area.Left; }
            address.Focus();
        }
        protected override void OnFormClosing(FormClosingEventArgs e) {
            if(busy && e.CloseReason==CloseReason.UserClosing) {
                e.Cancel=true;
                Say("正在核对设备，请等本次检查结束。",false);
            }
            base.OnFormClosing(e);
            if(!e.Cancel) { closed=true;code.Clear(); }
        }
        static void At(Control parent,Control item,int x,int y,int w,int h) {
            item.SetBounds(x,y,w,h);parent.Controls.Add(item);
        }
        Label Caption(string text,int y,int height) {
            Label item=new Label { Text=text, ForeColor=Muted };
            At(content,item,24,y,508,height);return item;
        }
        void Field(TextBox field,string name,int x,int y,int width,int max) {
            field.AccessibleName=name;field.MaxLength=max;
            field.ImeMode=ImeMode.Disable;
            At(content,field,x,y,width,28);
        }
        static void ActionButton(Control parent,Button b,string label,int x,int y,int width,bool primary) {
            b.Text=label;b.FlatStyle=FlatStyle.Flat;b.FlatAppearance.BorderSize=1;
            b.FlatAppearance.BorderColor=primary?Green:Color.FromArgb(198,215,206);
            b.BackColor=primary?Green:Color.White;b.ForeColor=primary?Color.White:Green;
            b.UseVisualStyleBackColor=false;
            At(parent,b,x,y,width,35);
        }
        static string PinText(string sha) {
            var s=new StringBuilder();
            for(int i=0;i<sha.Length;i+=8) {
                if(i!=0)s.Append(i==32?"\r\n":"  ");
                s.Append(sha.Substring(i,8));
            }
            return s.ToString();
        }
        void Say(string message,bool error) {
            status.Text=message;status.ForeColor=error?Color.FromArgb(150,61,31):Green;
        }
        void RefreshState() {
            bool inspected=observed!=null;
            address.Enabled=number.Enabled=read.Enabled=cancel.Enabled=remove.Enabled=!busy;
            consent.Enabled=!busy && inspected;
            studio.Enabled=consent.Enabled && consent.Checked;
            code.Enabled=studio.Enabled && !studio.Checked;
            save.Enabled=studio.Enabled && (studio.Checked || InkPrinter.ValidCode(code.Text));
            save.BackColor=save.Enabled?Green:Color.FromArgb(225,234,229);
            save.FlatAppearance.BorderColor=save.Enabled?Green:Color.FromArgb(213,224,218);
            AcceptButton=inspected ? (save.Enabled ? save : null) : read;
        }
        void ResetIdentity(object sender,EventArgs e) {
            observed=null;consent.Checked=false;code.Clear();pin.Clear();
            pinLabel.Text="设备证书指纹  ·  SHA-256";
            Say("先点“读取证书”。这一步不会发送访问码。",false);
            RefreshState();
        }
        async void Inspect(object sender,EventArgs e) {
            if(busy)return;
            ResetIdentity(null,EventArgs.Empty);
            string ip=address.Text.Trim(),sn=number.Text.Trim().ToUpperInvariant();
            if(!InkPrinter.Private(ip)) { Say("请填写这台 A1 的局域网 IPv4 地址。",true);address.Focus();return; }
            if(!InkPrinter.ValidSerial(sn)) { Say("请填写以 039 开头的 15 位 A1 序列号。",true);number.Focus();return; }
            busy=true;RefreshState();Say("正在读取设备证书，尚未发送访问码…",false);
            try {
                string sha=await Task.Run(()=>A1Ftps.Inspect(ip,sn));
                if(closed || IsDisposed)return;
                pin.Text=PinText(sha);
                if(Current!=null && Current.Conflicts(sn,sha)) {
                    Say("同一序列号的证书已变更，已停止配对。请先核实原因，确认可信后再解除旧配对。",true);
                    return;
                }
                observed=sha;
                Say("请先核对指纹并勾选信任，再输入访问码或选择 Bambu Studio。",false);
            } catch(Exception ex) { Error(ex); }
            finally { busy=false;if(!closed && !IsDisposed)RefreshState(); }
        }
        async void Verify(object sender,EventArgs e) {
            if(busy || observed==null || !consent.Checked || !save.Enabled)return;
            var p=new InkPrinter { ip=address.Text.Trim(),serial=number.Text.Trim().ToUpperInvariant(),
                fingerprint=observed,studio=studio.Checked,secret=studio.Checked?"":code.Text };
            if(!p.Valid() || (Current!=null && Current.Conflicts(p.serial,p.fingerprint))) {
                Say("配对信息无效，请重新核对。",true);return;
            }
            busy=true;code.Clear();RefreshState();Say("正在核对证书、访问码与存储卡目录…",false);
            try {
                await Task.Run(()=>A1Ftps.Test(p.ip,p.Access(),p.serial,p.fingerprint));
                if(closed || IsDisposed)return;
                InkPrinter.Save(dir,p);
                bool same=Current!=null && String.Equals(Current.serial,p.serial,StringComparison.OrdinalIgnoreCase)
                    && String.Equals(Current.fingerprint,p.fingerprint,StringComparison.OrdinalIgnoreCase);
                Current=p;Change=same?"updated":"saved";busy=false;DialogResult=DialogResult.OK;
            } catch(Exception ex) { Error(ex); }
            finally { busy=false;if(!closed && !IsDisposed)RefreshState(); }
        }
        void Error(Exception ex) {
            if(closed || IsDisposed)return;
            Say(ex is InvalidDataException || ex.Data.Contains("InkDeskFtps") ? ex.Message :
                "未能完成配对，请核对设备与本机配置。",true);
        }
        void Remove(object sender,EventArgs e) {
            if(busy || MessageBox.Show(this,"要解除这台 A1 的配对吗？本机的配对记录和已保存的笔高将清除，打印机与 Bambu Studio 中的数据保持不变。",
                "解除配对",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            try {
                File.Delete(InkPrinter.Location(dir));
                Current=null;Change="removed";DialogResult=DialogResult.OK;
            } catch(Exception) { Say("无法删除本机配对记录，请检查用户目录权限。",true); }
        }
    }
}
