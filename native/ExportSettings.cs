using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace InkDesk {
    // An installation has one preferred export folder. It is independent of the
    // draft, imported backups, the working directory and Save As history.
    internal sealed class ExportSettings {
        readonly string config = Path.Combine(Program.DataDir, "exports.ini");
        internal readonly string DefaultDirectory = Program.Test ? Path.Combine(Program.DataDir,"默认导出") :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"笔迹排版台导出（独立版）");
        internal string CustomDirectory = "";
        internal string LastFile = "";
        internal bool Ask;
        internal string Folder { get { return String.IsNullOrEmpty(CustomDirectory) ? DefaultDirectory : CustomDirectory; } }
        internal string LoadWarning = "";
        static string ReadPath(string value) {
            if (String.IsNullOrWhiteSpace(value)) return "";
            if (!Path.IsPathRooted(value) || value.IndexOfAny(Path.GetInvalidPathChars())>=0 ||
                value.StartsWith(@"\\.\") || value.StartsWith(@"\\?\") || Path.GetFullPath(value)!=value)
                throw new InvalidDataException("导出路径无效。");
            return value;
        }
        internal ExportSettings() {
            if (Program.Test||!File.Exists(config)) return;
            try {
                var lines=File.ReadAllLines(config,Encoding.UTF8);
                if (lines.Length!=4 || lines[0]!="InkDesk-exports-v1" || (lines[2]!="0"&&lines[2]!="1"))
                    throw new InvalidDataException();
                CustomDirectory=ReadPath(lines[1]);Ask=lines[2]=="1";LastFile=ReadPath(lines[3]);
            } catch(Exception) {
                CustomDirectory="";LastFile="";Ask=true;
                LoadWarning="上次的设置没能读取，已改为每次询问。请重新选择导出文件夹。";
            }
        }
        internal void Save(string folder,bool ask,string last) {
            string temp=config+"."+Guid.NewGuid().ToString("N")+".new";
            try {
                File.WriteAllLines(temp,new[]{"InkDesk-exports-v1",folder,ask?"1":"0",last},new UTF8Encoding(false));
                if(File.Exists(config)) File.Replace(temp,config,null); else File.Move(temp,config);
                CustomDirectory=folder;Ask=ask;LastFile=last;LoadWarning="";
            } finally { try {if(File.Exists(temp)) File.Delete(temp);} catch(IOException){} catch(UnauthorizedAccessException){} }
        }
        internal string EnsureFolder() {
            string folder=Folder;
            if(String.IsNullOrEmpty(CustomDirectory)) Directory.CreateDirectory(folder);
            if(!Directory.Exists(folder)) throw new DirectoryNotFoundException("导出文件夹无法访问，请重新选择文件夹。");
            return folder;
        }
        internal void Select(string chosen) {
            string full=ReadPath(Path.GetFullPath(chosen));
            if(String.IsNullOrEmpty(full)||!Directory.Exists(full)) throw new DirectoryNotFoundException("该文件夹已不存在，请重新选择。");
            VerifyWritable(full);
            Save(String.Equals(full,DefaultDirectory,StringComparison.OrdinalIgnoreCase)?"":full,Ask,LastFile);
        }
        internal static void VerifyWritable(string folder) {
            string test=Path.Combine(folder,".ink-"+Guid.NewGuid().ToString("N")+".tmp");
            using(var f=new FileStream(test,FileMode.CreateNew,FileAccess.Write,FileShare.None,8,FileOptions.DeleteOnClose)) f.WriteByte(1);
        }
    }

    internal sealed class ExportJob {
        internal readonly string Folder, Name, Staging;
        static readonly Regex Device = new Regex(@"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..+)?$",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
        static string Leaf(string name) {
            string ext=Path.GetExtension(name);
            if(String.IsNullOrEmpty(ext)||!String.Equals(name,Path.GetFileName(name),StringComparison.Ordinal)||name.IndexOfAny(Path.GetInvalidFileNameChars())>=0)
                throw new InvalidDataException("请更换文件名后再导出。");
            string stem=Path.GetFileNameWithoutExtension(name).Trim(' ','.');
            if(stem.Length==0)stem="笔迹";
            if(Device.IsMatch(stem))stem="_"+stem;
            return stem+ext;
        }
        internal ExportJob(string folder,string name) {
            Folder=folder;Name=Leaf(name);
            Staging=Path.Combine(folder,".ink-"+Guid.NewGuid().ToString("N")+Path.GetExtension(Name));
            if(Staging.Length>254)throw new PathTooLongException("导出路径太长，请换一个较短的文件夹路径。");
        }
        internal string Finish(string file) {
            if(!String.Equals(file,Staging,StringComparison.OrdinalIgnoreCase)||!File.Exists(file))
                throw new IOException("没有找到完整的导出文件。");
            string stem=Path.GetFileNameWithoutExtension(Name),ext=Path.GetExtension(Name);
            // Moving on the same volume is atomic. File.Move cannot overwrite
            // existing data, even if several exports finish at the same time.
            for(int i=1;i<100000;i++){
                string postfix=(i==1?"":" ("+i+")")+ext;
                int max=252-Path.Combine(Folder,"x").Length-postfix.Length;
                if(max<4)throw new PathTooLongException("导出路径太长，请选择较短的路径。");
                string part=stem;
                if(part.Length>max) {
                    int head=Math.Max(1,max/2),tail=max-head-1;
                    if(Char.IsHighSurrogate(part[head-1]))head--;
                    if(Char.IsLowSurrogate(part[part.Length-tail]))tail--;
                    part=part.Substring(0,head)+"…"+part.Substring(part.Length-tail);
                }
                string dest=Path.Combine(Folder,part+postfix);
                if(File.Exists(dest)||Directory.Exists(dest))continue;
                try {File.Move(file,dest);return dest;}
                catch(IOException){if(!File.Exists(dest)&&!Directory.Exists(dest))throw;}
            }
            throw new IOException("此文件夹中的同名文件太多。请更换导出位置。");
        }
    }

    internal sealed partial class DeskWindow {
        readonly ExportSettings exports=new ExportSettings();
        bool settingsBusy;
        void SendExportProfile(int gen,string id,string message,string result) {
            DocumentReply(gen,json.Serialize(new {type="InkSettings",id=id,action=result,folder=exports.Folder,
                isDefault=String.IsNullOrEmpty(exports.CustomDirectory),ask=exports.Ask,last=exports.LastFile,
                lastName=Path.GetFileName(exports.LastFile),message=message??exports.LoadWarning}));
        }
        void RevealExport(string path,bool file) {
            if(file?!File.Exists(path):!Directory.Exists(path))
                throw new FileNotFoundException(file?"找不到上次导出的文件，可能已移动或改名。":"文件夹当前不可用，请重新选择。");
            if(Program.Test)return;
            var explorer=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe");
            string value=path.EndsWith(@"\",StringComparison.Ordinal)?path+".":path;
            using (Process.Start(new ProcessStartInfo(explorer,(file?"/select,":"")+"\""+value+"\""){UseShellExecute=false})){}
        }
        void SettingsMessage(string raw) {
            if(raw.Length>128)return;
            int i=raw.IndexOf('|');if(i<1)return;
            string id=raw.Substring(0,i),command=raw.Substring(i+1);
            if(!Regex.IsMatch(id,@"\A[0-9a-z-]{1,40}\z"))return;
            int gen=documentGeneration;
            if(command=="info"){SendExportProfile(gen,id,null,"info");return;}
            if(Program.Test){SendExportProfile(gen,id,"","cancel");return;}
            if(settingsBusy){SendExportProfile(gen,id,"请先完成当前的文件夹选择。","error");return;}
            settingsBusy=true;
            // Never start the folder dialog in the WebView's COM callback.
            BeginInvoke(new Action(delegate {
                string status="ok",message=null;
                try {
                    if(closing||gen!=documentGeneration)return;
                    switch(command) {
                        case "choose":
                            string path=ExportFolderPicker.Choose(this,exports.Folder);
                            if(String.IsNullOrEmpty(path)){status="cancel";break;}
                            exports.Select(path);break;
                        case "reset":exports.Save("",exports.Ask,exports.LastFile);break;
                        case "ask":case "auto":exports.Save(exports.CustomDirectory,command=="ask",exports.LastFile);break;
                        case "open":RevealExport(exports.EnsureFolder(),false);break;
                        case "reveal":RevealExport(exports.LastFile,true);break;
                        default:throw new InvalidDataException("未知的导出设置。");
                    }
                } catch(UnauthorizedAccessException){status="error";message="没有此文件夹的写入权限，请重新选择。";}
                  catch(Exception ex){status="error";message=ex.GetBaseException().Message;}
                finally {settingsBusy=false;SendExportProfile(gen,id,message,status);}
            }));
        }
        void ConfigureDownload(CoreWebView2DownloadStartingEventArgs e,string name,string ext,string type,out ExportJob job) {
            job=null;
            // Explicit JSON backups continue to use Save As. Picking a backup
            // destination does not redirect the next SVG to the same place.
            bool prompt=exports.Ask||ext==".json";
            string promptText="另存为";
            if(!prompt){
                try {
                    string folder=exports.EnsureFolder();
                    ExportSettings.VerifyWritable(folder);
                    job=new ExportJob(folder,name);
                    e.ResultFilePath=job.Staging;return;
                } catch(Exception ex) {
                    job=null;
                    if(Program.Test)throw;
                    promptText="导出位置不可用，请临时另存为";
                    SendExportProfile(documentGeneration,"","无法写入导出文件夹。请临时另存为，或在设置里更换目录。","error");
                    if(!(ex is IOException||ex is UnauthorizedAccessException||ex is NotSupportedException))throw;
                }
            }
            using(var dialog=new SaveFileDialog()){
                dialog.Title=promptText;
                dialog.FileName=name;
                dialog.Filter=type+" (*"+ext+")|*"+ext;
                dialog.DefaultExt=ext.Substring(1);
                dialog.AddExtension=true;dialog.OverwritePrompt=true;
                dialog.RestoreDirectory=true;dialog.CheckPathExists=true;dialog.ValidateNames=true;
                if(Directory.Exists(exports.Folder)&&ext!=".json")dialog.InitialDirectory=exports.Folder;
                else if(Directory.Exists(place.LastDirectory))dialog.InitialDirectory=place.LastDirectory;
                if(dialog.ShowDialog(this)!=DialogResult.OK){
                    e.Cancel=true;SendExportProfile(documentGeneration,"","","cancelled");return;
                }
                e.ResultFilePath=dialog.FileName;
                place.LastDirectory=Path.GetDirectoryName(dialog.FileName);
            }
        }
        void FinishDownload(CoreWebView2DownloadOperation op,ExportJob job){
            if(op.State!=CoreWebView2DownloadState.Completed){
                SendExportProfile(documentGeneration,"",op.InterruptReason==CoreWebView2DownloadInterruptReason.UserCanceled?"已取消保存。":"保存中断，请检查目标文件夹的空间和写入权限。","error");return;
            }
            string path=op.ResultFilePath;
            try {
                if(job!=null)path=job.Finish(path);
                if(!File.Exists(path))throw new IOException("未找到刚保存的文件。");
                string message="";
                try { exports.Save(exports.CustomDirectory,exports.Ask,path); }
                catch(Exception) {exports.LastFile=path;message="文件已保存，但未能记住这条记录。";}
                SendExportProfile(documentGeneration,"",message,"saved");
            } catch(Exception ex){
                if(Program.Test){Fail(ex);return;}
                string info=ex.GetBaseException().Message;
                if(job!=null&&File.Exists(job.Staging)) info+=" 临时文件保留在 "+job.Staging;
                SendExportProfile(documentGeneration,"",info,"error");
            }
        }
    }
}
