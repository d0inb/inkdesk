using System;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace InkDesk {
    internal sealed partial class DeskWindow {
        string smokeStage = "webview";
        Timer smokeTimeout;

        void StartSmokeTimeout() {
            smokeTimeout = new Timer { Interval = 60000 };
            smokeTimeout.Tick += delegate { smokeTimeout.Stop(); Fail(new TimeoutException()); };
            smokeTimeout.Start();
        }

        async Task PrepareSmokeTest() {
            // Record only booleans. No document, profile or exception contents go into the report.
            await view.AddScriptToExecuteOnDocumentCreatedAsync(@"(()=>{
                const q=window.__inkSmoke={errors:0};
                const failed=()=>{q.errors++};
                addEventListener('error',failed);
                addEventListener('unhandledrejection',failed);
                const previous=console.error.bind(console);
                console.error=(...args)=>{failed();previous(...args)};
                chrome.webview.addEventListener('message',e=>{
                    const m=e.data;
                    if(m?.type==='InkA1' && 'ready' in m)
                        q.unpaired=m.ok===true && m.ready===false && !m.ip;
                });
            })()");
        }

        async Task CheckSmoke(string step, string expression, bool retry = false) {
            smokeStage = step;
            var time = Stopwatch.StartNew();
            do {
                if (failed || closing || IsDisposed) throw new OperationCanceledException();
                string result = await view.ExecuteScriptAsync(
                    "(()=>{const q=window.__inkSmoke;if(!q||q.errors)return -1;try{return (" +
                    expression + ")?1:0}catch{return -2}})()");
                if (result == "1") return;
                if (result != "0" || !retry) throw new InvalidOperationException();
                await Task.Delay(100);
            } while (time.ElapsedMilliseconds < 12000);
            throw new TimeoutException();
        }

        async void RunSmokeTest() {
            try {
                await CheckSmoke("startup", @"document.readyState==='complete' && window.isSecureContext &&
                    typeof uiReady!=='undefined' && uiReady===true && $('settings')?.dataset.ready==='yes'", true);
                await CheckSmoke("empty", @"!state.text && !state.paged && !Object.keys(book).length &&
                    !Object.keys(baseBook).length && !Object.keys(state.custom).length && !state.jobs.length &&
                    !Object.keys(InkHeadlines).length && !$('dialog').open && $('text').value===''");
                await CheckSmoke("bridges", @"hasWordBridge() && $('readPages') && $('readTxt') &&
                    typeof openDocumentFile==='function' && $('a1Open')");
                await CheckSmoke("printer", "($('a1Open').click(),true)");
                await CheckSmoke("unpaired", @"q.unpaired && $('a1Pair') && !$('a1Pair').disabled &&
                    !$('a1Ip').value && !$('a1Down').value && !$('a1Up').value && $('a1Send').disabled", true);
                await CheckSmoke("return", "($('a1Back').click(),!$('dialog').open)");
                await CheckSmoke("import", @"(()=>{
                    const token=()=>crypto.getRandomValues(new Uint32Array(2)).join('');
                    q.file=token(); q.edit=q.file.slice(0,-1);
                    const f=new File([q.file],token()+'.txt',{type:'text/plain'});
                    openDocumentFile(f,'txt').then(()=>q.loaded=true,()=>q.errors++);
                    return true;
                })()");
                await CheckSmoke("imported", "q.loaded && state.text===q.file && $('text').value===q.file", true);
                await CheckSmoke("edit", @"(()=>{
                    q.input=value=>{const t=$('text');t.value=value;t.dispatchEvent(new Event('input',{bubbles:true}))};
                    q.input(q.edit);return true;
                })()");
                await CheckSmoke("edited", "state.text===q.edit && $('text').value===q.edit", true);
                await CheckSmoke("clear", "(q.input(''),true)");
                await CheckSmoke("cleared", "!state.text && !$('text').value && !Object.keys(book).length", true);
                await Task.Delay(400);
                await CheckSmoke("finish", "!q.errors && !state.text && !state.paged && !$('dialog').open");
                smokeTimeout.Stop();
                Program.WriteTestResult(true, "complete");
                Program.ExitStatus = 0;
                mayClose = true;
                Close();
            } catch (Exception ex) { Fail(ex); }
        }
    }
}