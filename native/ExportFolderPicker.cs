using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace InkDesk {
    // Native Explorer folder picker, with address bar and New Folder.
    internal static class ExportFolderPicker {
        [ComImport,Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
        class OpenDialog {}
        [ComImport,Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog {
            [PreserveSig] int Show(IntPtr parent);
            void SetFileTypes(uint n,IntPtr v);
            void SetFileTypeIndex(uint n);
            void GetFileTypeIndex(out uint n);
            void Advise(IntPtr v,out uint id);
            void Unadvise(uint id);
            void SetOptions(uint flags);
            void GetOptions(out uint flags);
            void SetDefaultFolder(IShellItem path);
            void SetFolder(IShellItem path);
            void GetFolder(out IShellItem path);
            void GetCurrentSelection(out IShellItem item);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)]string name);
            void GetFileName(out IntPtr name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)]string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)]string label);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)]string label);
            void GetResult(out IShellItem item);
        }
        [ComImport,Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem {
            void BindToHandler(IntPtr bc,ref Guid bhid,ref Guid riid,out IntPtr ppv);
            void GetParent(out IShellItem parent);
            void GetDisplayName(uint format,out IntPtr name);
        }
        [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
        static extern int SHCreateItemFromParsingName(string name,IntPtr bind,ref Guid riid,out IShellItem item);
        internal static string Choose(Form window,string current) {
            IFileDialog dialog=null; IShellItem start=null,item=null;
            try {
                dialog=(IFileDialog)new OpenDialog();
                uint flags;dialog.GetOptions(out flags);
                dialog.SetOptions(flags | 0x20u | 0x40u | 0x8u | 0x800u | 0x2000000u);
                dialog.SetTitle("选择导出文件夹");
                dialog.SetOkButtonLabel("选择文件夹");
                Guid id=typeof(IShellItem).GUID;
                string initial=Directory.Exists(current)?current:Path.GetDirectoryName(current);
                if(!String.IsNullOrEmpty(initial)&&Directory.Exists(initial)&&SHCreateItemFromParsingName(initial,IntPtr.Zero,ref id,out start)==0)
                    dialog.SetFolder(start);
                int result=dialog.Show(window.Handle);
                if(result==unchecked((int)0x800704C7))return null;
                Marshal.ThrowExceptionForHR(result);
                dialog.GetResult(out item);
                IntPtr name;
                item.GetDisplayName(0x80058000u,out name);
                try { return Marshal.PtrToStringUni(name); } finally { Marshal.FreeCoTaskMem(name); }
            } catch(COMException) {
                using(var fallback=new FolderBrowserDialog()){
                    fallback.Description="选择导出文件夹";
                    fallback.ShowNewFolderButton=true;
                    if(Directory.Exists(current)) fallback.SelectedPath=current;
                    return fallback.ShowDialog(window)==DialogResult.OK?fallback.SelectedPath:null;
                }
            } finally {
                if(item!=null)Marshal.ReleaseComObject(item);
                if(start!=null)Marshal.ReleaseComObject(start);
                if(dialog!=null)Marshal.ReleaseComObject(dialog);
            }
        }
    }
}
