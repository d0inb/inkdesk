/* This module is emitted as a single classic script by build.cjs. */
;(function installInkPdf(root) {
  "use strict";
  const makeInkPdf = /*READER*/;
  const packed = /*ASSETS*/;
  async function unpack(encoded) {
    const binary=atob(encoded), bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  function moduleUrl(data) {
    return URL.createObjectURL(new Blob([data],{type:"text/javascript"}));
  }
  class LocalAssets {
    async fetch({kind,filename}) {
      if(kind!=="cMapUrl"&&kind!=="standardFontDataUrl")throw new Error("只允许使用已打包的 PDF 资源。");
      const key=kind+"/"+filename;
      if(!Object.prototype.hasOwnProperty.call(packed,key))throw new Error("未内置这项 PDF 字体资源。");
      return unpack(packed[key]);
    }
  }
  let startup;
  async function start() {
    if(typeof DecompressionStream!=="function"||typeof Worker!=="function") {
      const err=new Error("当前浏览器缺少离线解析 PDF 所需的组件，请更新 Edge 或 Chrome。");
      err.name="InkPdfError";throw err;
    }
    const [main,workerBytes]=await Promise.all([unpack(packed.core),unpack(packed.worker)]);
    const url=moduleUrl(main);
    try {
      const lib=await import(url);
      return {lib,workerBytes};
    } finally {URL.revokeObjectURL(url);}
  }
  // Give each import and preview its own worker, keeping simultaneous documents isolated.
  async function loadPdf() {
    const {lib,workerBytes}=await (startup ||= start().catch(e=>{startup=null;throw e;}));
    const workerURL=moduleUrl(workerBytes);
    let port,worker;
    function release() {
      try {worker?.destroy();} finally {port?.terminate();}
    }
    try {
      port=new Worker(workerURL,{name:"InkPdf"});
      await new Promise((resolve,reject)=>{
        const clean=()=>{clearTimeout(timer);port.removeEventListener("message",ready);port.removeEventListener("error",failure);};
        const ready=ev=>{if(ev.data?.action==="ready"&&ev.data.sourceName==="worker"){clean();resolve();}};
        const failure=event=>{clean();reject(new Error(event ? "PDF 解析组件加载失败。"+(event.message||event.type)+" @"+event.lineno : "PDF 解析组件启动超时。"));};
        const timer=setTimeout(failure,15000);
        port.addEventListener("message",ready);
        port.addEventListener("error",failure);
      });
      worker=lib.PDFWorker.create({port,verbosity:lib.VerbosityLevel.ERRORS});
      return {lib,options:{worker,BinaryDataFactory:LocalAssets},release};
    } catch(e) {
      release();
      const err=new Error("无法启动本地 PDF 解析组件，请使用较新版本的 Edge 或 Chrome 打开。",{cause:e});
      err.name="InkPdfError";throw err;
    } finally {URL.revokeObjectURL(workerURL);}
  }
  root.InkPdf=makeInkPdf(loadPdf);
})(globalThis);

