using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;

namespace InkDesk {
    internal sealed partial class DeskWindow {
        bool a1Sending, a1Busy;
        string checkedA1;
        DateTime checkedAt;
        sealed class A1Request {
            public string id {get;set;}
            public string command {get;set;}
            public string ip {get;set;}
            public string name {get;set;}
            public string text {get;set;}
        }
        void RouteDeskMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
            if (closing || failed || IsDisposed || !IsDeskPage(e.Source) || !IsDeskPage(view.Source)) return;
            string message=null;
            try { message=e.TryGetWebMessageAsString(); } catch (ArgumentException) { } catch (System.Runtime.InteropServices.COMException) { } catch (InvalidOperationException) { }
            if(message!=null && message.StartsWith("InkSettings:",StringComparison.Ordinal)){
                SettingsMessage(message.Substring("InkSettings:".Length));
            }else if(message!=null && message.StartsWith("InkA1:",StringComparison.Ordinal)){
                if(message.Length<24*1024*1024) HandleA1(message.Substring(6));
            }else DocumentMessage(sender,e);
        }
        void A1Profile(int gen, string id, InkPrinter p, string change) {
            // The page never receives a serial number, certificate, access code or encrypted record.
            DocumentReply(gen,json.Serialize(new {type="InkA1",id=id,ok=true,ready=p!=null,
                ip=p==null?"":p.ip,studio=p!=null && p.studio,change=change}));
        }
        async void HandleA1(string raw) {
            int gen=documentGeneration;
            A1Request r=null;
            bool held=false;
            try {
                r=await Task.Run(()=>new JavaScriptSerializer {MaxJsonLength=24*1024*1024,RecursionLimit=3}.Deserialize<A1Request>(raw));
                if(r==null || !Regex.IsMatch(r.id??"", @"\A[a-zA-Z0-9-]{1,64}\z") || gen!=documentGeneration || closing || failed || IsDisposed) return;
                if(Program.Test) {
                    if(r.command=="profile") { A1Profile(gen,r.id,null,""); return; }
                    throw new InvalidDataException("自检模式下不会连接打印机。");
                }
                if(a1Busy) throw new InvalidDataException("上一项操作还在进行，请稍候。");
                bool pair=r.command=="pair", send=r.command=="upload";
                if(!pair && !send && r.command!="test" && r.command!="profile")
                    throw new InvalidDataException("此操作不可用。");
                held=a1Busy=true;
                var p=await Task.Run(()=>InkPrinter.Local(Program.DataDir));
                if(gen!=documentGeneration || closing || failed || IsDisposed)return;
                if(r.command=="profile") {
                    A1Profile(gen,r.id,p,"");
                    return;
                }
                if(pair) {
                    // No page-supplied device, credentials or trust choices are used for pairing.
                    checkedA1=null;
                    await Task.Yield();
                    if(gen!=documentGeneration || closing || failed || IsDisposed)return;
                    using(var setup=new A1Pairing(Program.DataDir,p)) {
                        setup.ShowDialog(this);
                        A1Profile(gen,r.id,setup.Current,setup.Change);
                    }
                    return;
                }
                if(p==null) throw new InvalidDataException("请先配对自己的 A1，也可直接导出到本机。");
                if(!InkPrinter.Private(r.ip)) throw new InvalidDataException("请填写打印机当前的局域网 IPv4 地址。");
                string key=p.serial+"/"+p.fingerprint+"/"+r.ip;
                if(send && (checkedA1!=key || checkedAt>DateTime.UtcNow || (DateTime.UtcNow-checkedAt).TotalMinutes>15))
                    throw new InvalidDataException("请先检查这台 A1 的连接，再上传。");
                a1Sending=send;
                if(!send)checkedA1=null;
                string result=await Task.Run(()=>{
                    if(send) A1Guard.Check(r.name,r.text);
                    string code=p.Access();
                    if(send) return A1Ftps.Upload(r.ip,code,p.serial,p.fingerprint,r.name,Encoding.ASCII.GetBytes(r.text));
                    string message=A1Ftps.Test(r.ip,code,p.serial,p.fingerprint);
                    if(r.ip!=p.ip) {
                        p.ip=r.ip;
                        InkPrinter.Save(Program.DataDir,p);
                    }
                    return message;
                });
                if(!send && gen==documentGeneration && !closing){checkedA1=key;checkedAt=DateTime.UtcNow;}
                DocumentReply(gen,json.Serialize(new {type="InkA1", id=r.id, ok=true, message=result}));
            } catch(Exception ex) {
                if(held)checkedA1=null;
                if(r!=null && Regex.IsMatch(r.id??"", @"\A[a-zA-Z0-9-]{1,64}\z")) {
                    string msg=ex is InvalidDataException || ex.Data.Contains("InkDeskFtps") ? ex.Message : "无法完成操作，请检查连接和本机配置。";
                    DocumentReply(gen,json.Serialize(new {type="InkA1",id=r.id,ok=false,message=msg}));
                }
            } finally { if(held){a1Busy=false;a1Sending=false;} }
        }
    }
}
