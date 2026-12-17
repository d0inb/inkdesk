/* InkPdf · PDF.js 5.6.205 layout reader. Only accepts byte arrays. */
module.exports = (function makeInkPdf(loadPdf) {
  "use strict";
  const mm = 25.4 / 72, round = v => Math.round(v*1000)/1000;
  const fail = message => { const error = new Error(message); error.name = "InkPdfError"; throw error; };
  const mul = (m,n) => [
    m[0]*n[0]+m[2]*n[1],m[1]*n[0]+m[3]*n[1],
    m[0]*n[2]+m[2]*n[3],m[1]*n[2]+m[3]*n[3],
    m[0]*n[4]+m[2]*n[5]+m[4],m[1]*n[4]+m[3]*n[5]+m[5]
  ];
  const pt = (m,x,y) => [m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
  const clamp = (x,a,b) => Math.max(a, Math.min(b,x));
  function box(m,x1,y1,x2,y2) {
    const a = pt(m,x1,y1), b = pt(m,x1,y2), c = pt(m,x2,y1), d = pt(m,x2,y2);
    return [Math.min(a[0],b[0],c[0],d[0]),Math.min(a[1],b[1],c[1],d[1]),
            Math.max(a[0],b[0],c[0],d[0]),Math.max(a[1],b[1],c[1],d[1])];
  }
  const intersect = (a,b) => [Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])];
  function stitch(edges) {
    edges.sort((a,b) => a[0]-b[0] || a[1]-b[1]);
    const out=[];
    let begin=0;
    while(begin<edges.length) {
      let end=begin+1;
      while(end<edges.length && edges[end][0]-edges[begin][0] < 0.10) ++end;
      const subset=edges.slice(begin,end).sort((a,b)=>a[1]-b[1]);
      let [pos,start,stop]=subset[0];
      for(let j=1; j<=subset.length; j++) {
        const e=subset[j];
        if(e && e[1] <= stop + 0.52) { stop=Math.max(stop,e[2]); continue; }
        if(stop-start >= 1.25) out.push([pos,start,stop]);
        if(e) [pos,start,stop]=e;
      }
      begin=end;
    }
    return out;
  }
  function extractGraphics(ops, O, vp) {
    const hLines=[],vLines=[],images=[],widths=new Map(),runs=new Map(),saved=[];
    const w=vp.width,h=vp.height, imgKeys=new Set();
    let st={m:vp.transform,clip:[0,0,w,h],font:"",size:0,tc:0,tw:0,fill:true,stroke:true,ca:1,CA:1}, clipNext=false;
    const save = () => saved.push({...st});
    const restore = () => { if(saved.length) st=saved.pop(); };
    function edge(V,pos,a,b) {
      const r=st.clip, v=V?0:1, u=1-v;
      const start=Math.max(Math.min(a,b),r[u]), stop=Math.min(Math.max(a,b),r[u+2]);
      if(pos>=r[v]-.01 && pos<=r[v+2]+.01 && stop-start>=.10) {
        if(hLines.length+vLines.length>80000) fail("本页线条过多，请简化图形或分段导出后再试。");
        (V?vLines:hLines).push([pos,start,stop]);
      }
    }
    function segment(a,b) {
      if(!a||!b) return;
      if(Math.abs(a[0]-b[0])<.045) edge(true,(a[0]+b[0])/2,a[1],b[1]);
      else if(Math.abs(a[1]-b[1])<.045) edge(false,(a[1]+b[1])/2,a[0],b[0]);
    }
    function shape(op,data,bounds) {
      const clipHere=clipNext; clipNext=false;
      const stroke = st.stroke && st.CA>0 && (op===O.stroke||op===O.closeStroke||op>=O.fillStroke&&op<=O.closeEOFillStroke);
      const fill = st.fill && st.ca>0 && op>=O.fill&&op<=O.closeEOFillStroke;
      if((stroke||fill) && data?.length) {
        let p=[],curved=false;
        function finish(close) {
          if(p.length>=2) {
            let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
            for(const [x,y] of p){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
            const dx=x1-x0,dy=y1-y0;
            if(!curved && fill && dx>0 && dy>0 && dx<.92 && dy>=dx*1.6) edge(true,(x0+x1)/2,y0,y1);
            else if(!curved && fill && dx>0 && dy>0 && dy<.92 && dx>=dy*1.6) edge(false,(y0+y1)/2,x0,x1);
            else if(stroke) {
              for(let j=1;j<p.length;j++) if(!p[j].curve) segment(p[j-1],p[j]);
              if(close) segment(p[p.length-1],p[0]);
            }
          }
          p=[];curved=false;
        }
        for(let i=0;i<data.length;) {
          const code=data[i++];
          if(code===4) {finish(true);continue;}
          if(code===0) finish(false);
          if(code===2) i+=4; else if(code===3) i+=2; else if(code!==0&&code!==1) break;
          const point=pt(st.m,data[i++],data[i++]);
          if(code===2||code===3){point.curve=true;curved=true;}
          p.push(point);
        }
        finish(op===O.closeStroke||op===O.closeFillStroke||op===O.closeEOFillStroke);
      }
      if(clipHere && bounds) st.clip=intersect(st.clip,box(st.m,...bounds));
    }
    function image(m) {
      const [x,y,r,b]=intersect(st.clip,box(m,0,0,1,1));
      if(r-x<.5||b-y<.5||!Number.isFinite(x+y+r+b)) return;
      const rect=[x,y,r-x,b-y].map(round),key=rect.join(",");
      if(!imgKeys.has(key)){imgKeys.add(key);images.push(rect);}
    }
    function collect(glyphs) {
      if(!Array.isArray(glyphs)||!(Math.abs(st.size)>0)) return;
      let font=widths.get(st.font);
      if(!font) {font=new Map(); widths.set(st.font,font);}
      const adv=[], letters=[];
      for(const glyph of glyphs) {
        if(typeof glyph==="number") {if(adv.length) adv[adv.length-1]-=glyph/1000;continue;}
        if(!glyph?.unicode) continue;
        const chars=Array.from(glyph.unicode), weight=(glyph.width||0)/1000/chars.length;
        for(const ch of chars) {font.set(ch,weight);letters.push(ch);adv.push(weight);}
        adv[adv.length-1]+=(st.tc+(glyph.isSpace?st.tw:0))/Math.abs(st.size);
      }
      if(letters.length>1 && letters.length<=2048) {
        const key=st.font+"\n"+letters.join("");
        if(!runs.has(key)) runs.set(key,adv);
      }
    }
    for(let i=0;i<ops.fnArray.length;i++) {
      const op=ops.fnArray[i],a=ops.argsArray[i];
      switch(op) {
        case O.save: save();break;
        case O.restore: restore();break;
        case O.transform: st.m=mul(st.m,a);break;
        case O.paintFormXObjectBegin:
          save();if(a[0]) st.m=mul(st.m,a[0]); if(a[1]) st.clip=intersect(st.clip,box(st.m,...a[1])); break;
        case O.paintFormXObjectEnd: restore();break;
        case O.beginGroup: save();break;
        case O.endGroup: restore();break;
        case O.clip: case O.eoClip: clipNext=true;break;
        case O.constructPath: shape(a[0],a[1]?.[0],a[2]);break;
        case O.setStrokeRGBColor: st.stroke=a[0]!=="#ffffff";break;
        case O.setFillRGBColor: st.fill=a[0]!=="#ffffff";break;
        case O.setFillTransparent: st.fill=false;break;
        case O.setStrokeTransparent: st.stroke=false;break;
        case O.setGState: for(const entry of a[0]) {if(entry[0]==="ca")st.ca=entry[1];if(entry[0]==="CA")st.CA=entry[1];} break;
        case O.setFont: st.font=a[0];st.size=a[1];break;
        case O.setCharSpacing: st.tc=a[0];break;
        case O.setWordSpacing: st.tw=a[0];break;
        case O.showText:case O.showSpacedText: collect(a[0]);break;
        case O.paintImageXObject:case O.paintInlineImageXObject:case O.paintImageMaskXObject: image(st.m); break;
        case O.paintImageXObjectRepeat:case O.paintImageMaskXObjectRepeat: {
          const xy=a[a.length-1];
          for(let k=0;k+1<xy.length;k+=2) image(mul(st.m,a.length===4?[a[1],0,0,a[2],xy[k],xy[k+1]]:[a[1],a[2],a[3],a[4],xy[k],xy[k+1]]));
          break;
        }
        case O.paintInlineImageXObjectGroup:case O.paintImageMaskXObjectGroup:
          for(const item of a[1]||a[0]||[]) if(item.transform) image(mul(st.m,item.transform)); break;
      }
    }
    const H=stitch(hLines),V=stitch(vLines);
    if(H.length+V.length>16000) fail("本页图形过于复杂，请简化图形后再导入。");
    // Word assembles cell borders from adjacent fills. Snap ends to nearby intersections.
    function snap(list,other) {
      for(const line of list) for(let k=1;k<=2;k++) {
        const t=line[k];let best=.46;
        let lo=0,hi=other.length;
        while(lo<hi){const mid=(lo+hi)>>1;if(other[mid][0]<t-.46)lo=mid+1;else hi=mid;}
        for(let i=lo;i<other.length&&other[i][0]<=t+.46;i++){
          const [pos,start,end]=other[i],d=Math.abs(pos-t);
          if(line[0]>=start-.46&&line[0]<=end+.46&&d<best) {line[k]=pos;best=d;}
        }
      }
    }
    H.sort((a,b)=>a[0]-b[0]); V.sort((a,b)=>a[0]-b[0]);snap(H,V);snap(V,H);
    const rules=[...H.map(([y,l,r])=>[l,y,r,y].map(round)),...V.map(([x,t,b])=>[x,t,x,b].map(round))];
    return {rules,images,V,widths,runs};
  }
  const wide = /[^\u0000-\u024f\u2000-\u206f]/u;
  function extractText(tc, g, vp) {
    const rows=[], chunks=[],scale=Math.hypot(vp.transform[0],vp.transform[1]);
    const clean=s=>s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200e\u200f\ufeff]/g,"");
    let letters=0;
    for(const item of tc.items) {
      if(!item.str||!item.str.trim())continue;
      const s=clean(item.str);
      if(!s.trim())continue;
      const m=mul(vp.transform,item.transform),size=Math.hypot(m[2],m[3])||item.height*scale;
      const w=Math.abs(item.width)*scale, x=m[4], base=m[5];
      if(!(size>0 && w>0 && Number.isFinite(size+w+x+base)))continue;
      const style=tc.styles[item.fontName]||{};
      const center=Number.isFinite(style.ascent+style.descent)?clamp((style.ascent+style.descent)*.5,.24,.46):.36;
      const y=base-size*center, chars=Array.from(s);
      if((letters+=chars.length)>130000) fail("本页文字过多，请先拆分文档。");
      const stored=g.runs.get(item.fontName+"\n"+s),metrics=g.widths.get(item.fontName);
      const weights=stored||chars.map(ch=>metrics?.get(ch) ?? (wide.test(ch)?1:.5));
      const total=weights.reduce((a,b)=>a+Math.max(0,b),0);
      const adv=weights.map(v=>total>0?w*Math.max(0,v)/total:w/chars.length);
      if(x+w<0||x>vp.width||y+size<0||y-size>vp.height)continue;
      if(Math.abs(m[1])>Math.abs(m[0])*.12 || m[0]<0 || style.vertical) {
        const len=Math.hypot(m[0],m[1])||size,dx=m[0]/len,dy=m[1]/len;
        let off=0;
        for(let i=0;i<chars.length;i++) {
          const a=adv[i], xx=x+dx*(off+a*.5)+dy*center*size-a*.5, yy=base+dy*(off+a*.5)-dx*center*size;
          if(chars[i].trim()) chunks.push({s:chars[i],x:xx,y:yy,base:yy,w:a,size,adv:[a],single:true});
          off+=a;
        }
        continue;
      }
      const borders=g.V.filter(([u,t,b])=>u>x+.1&&u<x+w-.1&&y>=t&&y<=b);
      if(!borders.length) {chunks.push({s,x,y,base,w,size,adv});continue;}
      let col=0,begin=0,offset=0,start=0;
      const emit=i=>{if(i>begin && chars.slice(begin,i).join("").trim())chunks.push({s:chars.slice(begin,i).join(""),x:x+start,y,base,w:offset-start,size,adv:adv.slice(begin,i)});begin=i;start=offset;};
      for(let i=0;i<chars.length;i++) {
        while(col<borders.length&&x+offset+adv[i]*.5>borders[col][0]) {emit(i);col++;}
        offset+=adv[i];
      }
      emit(chars.length);
    }
    chunks.sort((a,b)=>a.base-b.base||a.x-b.x);
    for(const c of chunks) {
      let row=rows.at(-1);
      if(!row || Math.abs(c.base-row.base)>Math.min(c.size,row.size)*.075) {
        row={base:c.base,size:c.size,items:[]};rows.push(row);
      }
      row.items.push(c);
    }
    const result=[];
    function finish(c) {
      if(!c)return;
      let s=Array.from(c.s),l=0,r=s.length;
      while(l<r&&!s[l].trim())l++;
      while(r>l&&!s[r-1].trim())r--;
      if(l>=r)return;
      let x=c.x+c.adv.slice(0,l).reduce((a,b)=>a+b,0),w=0;
      const adv=c.adv.slice(l,r).map(a=>{const prev=round(w);w+=a;return round(round(w)-prev);});
      result.push({s:s.slice(l,r).join(""),x:round(x),y:round(c.y),w:round(w),size:round(c.size),adv});
    }
    for(const row of rows) {
      row.items.sort((a,b)=>a.x-b.x);
      let p=null;
      for(const q of row.items) {
        if(p) {
          const end=p.x+p.w,gap=q.x-end,unit=Math.min(p.size,q.size);
          if(p.s===q.s&&Math.abs(q.x-p.x)<.075&&Math.abs(p.w-q.w)<.075)continue;
          const separated=g.V.some(([u,t,b])=>u>=end-.15&&u<=q.x+.15&&p.y>=t-.05&&p.y<=b+.05);
          if(!separated&&!p.single&&!q.single&&gap>=-unit*.22&&gap<=unit*1.25&&Math.abs(p.size-q.size)<unit*.05) {
            if(gap>unit*.18&&!/\s$/u.test(p.s)&&!/^\s/u.test(q.s)) {p.s+=" ";p.adv.push(gap);}
            else p.adv[p.adv.length-1]+=gap;
            p.s+=q.s; p.adv.push(...q.adv);p.w=q.x+q.w-p.x;
            continue;
          }
          finish(p);
        }
        p=q;
      }
      finish(p);
    }
    return result;
  }
  async function open(input,renderPage,fn) {
    if(!(input instanceof Uint8Array)||input.length<8) fail("请先选择有效的 PDF 文件。");
    if(input.byteLength>100*1024*1024) fail("PDF 超过 100 MB，请分成较小的文件后再导入。");
    if(!new TextDecoder("latin1").decode(input.subarray(0,1024)).includes("%PDF-")) fail("文件中没有 PDF 标识，请检查文件格式。");
    let task,release;
    try {
      const runtime=await loadPdf(), {lib,options}=runtime;
      release=runtime.release;
      task=lib.getDocument({...options,data:new Uint8Array(input),isEvalSupported:false,useWorkerFetch:false,useWasm:false,
        disableFontFace:!renderPage||typeof window==='undefined',useSystemFonts:renderPage&&typeof window!=='undefined',enableXfa:false,enableWebGPU:false,disableAutoFetch:true,
        isOffscreenCanvasSupported:false,isImageDecoderSupported:false,verbosity:lib.VerbosityLevel.ERRORS,
        maxImageSize:64000000,stopAtErrors:false});
      const pdf=await task.promise,total=pdf.numPages;
      if(!total) fail("这个 PDF 没有可读取的页面。");
      if(total>300)fail("PDF 超过 300 页，请分段导入。");
      if(Array.isArray(await pdf.getPermissions()))fail("这份 PDF 已加密。请先保存一份无加密的副本。");
      return await fn(pdf,lib,total);
    } catch(e) {
      if(e?.name==="InkPdfError")throw e;
      if(e?.name==="PasswordException"||/password/i.test(e?.message||""))fail("PDF 有密码保护，请先解密，再导入无密码的副本。");
      if(e?.name==="InvalidPDFException"||e?.name==="MissingPDFException")fail("PDF 无法读取，文件可能不完整或已损坏。请重新导出后再试。");
      const err=new Error(renderPage?"暂时无法预览这页 PDF，请核对页码或重新导入文档。":"无法解析这份 PDF，请确认文件完整，或另存为带有文字层的 PDF 后再导入。",{cause:e});
      err.name="InkPdfError";
      throw err;
    } finally {
      try {await task?.destroy();}catch{}
      try {release?.();}catch{}
    }
  }
  async function read(input,onProgress) {
    return open(input,false,async(pdf,lib,total)=>{
      const pages=[];
      let chars=0;
      for(let i=1;i<=total;i++) {
        const pg=await pdf.getPage(i);
        try {
          const vp=pg.getViewport({scale:mm});
          if(!(vp.width>0&&vp.height>0&&vp.width<5000&&vp.height<5000))fail("第 "+i+" 页纸张尺寸异常，请先检查页面设置。");
          const tc=await pg.getTextContent({disableNormalization:true});
          if(tc.items.length>100000)fail("第 "+i+" 页内容过于复杂，请先拆分文档。");
          const ops=await pg.getOperatorList({annotationMode:lib.AnnotationMode.DISABLE});
          if(ops.fnArray.length>800000)fail("第 "+i+" 页图形过于复杂，请简化后再导入。");
          const g=extractGraphics(ops,lib.OPS,vp),lines=extractText(tc,g,vp);
          chars+=lines.reduce((a,c)=>a+c.s.length,0);
          if(chars>2000000)fail("PDF 文字超过 200 万字，请分段导入。");
          pages.push({number:i,w:round(vp.width),h:round(vp.height),lines,rules:g.rules,images:g.images});
        } finally { pg.cleanup(); }
        if(typeof onProgress==="function") await onProgress(i,total);
      }
      if(!chars)fail("PDF 中没有可提取的文字。若是扫描件，请先做文字识别（OCR）再导入。");
      return {pages};
    });
  }
  const drawing=new WeakMap();
  async function preview(input,physicalPageNumber,canvas,maxLongEdge=1450) {
    if(!canvas?.getContext)fail("没有找到可绘制的预览画布。");
    const request={};
    drawing.set(canvas,request);
    const active=()=>drawing.get(canvas)===request;
    const pageNumber=Number(physicalPageNumber),limit=clamp(Math.round(Number(maxLongEdge)||1450),1,4096);
    try {
      return await open(input,true,async(pdf,lib,total)=>{
        if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>total)fail("预览页码超出文档范围。");
        if(!active())return false;
        const pg=await pdf.getPage(pageNumber);
        try {
          const natural=pg.getViewport({scale:1});
          const long=Math.max(natural.width,natural.height);
          if(!Number.isFinite(long)||!(long>0))fail("无法确定该页纸张尺寸。");
          const viewport=pg.getViewport({scale:limit/long});
          const buffer=canvas.ownerDocument?.createElement?.("canvas") || canvas;
          buffer.width=Math.max(1,Math.round(viewport.width));
          buffer.height=Math.max(1,Math.round(viewport.height));
          if(!active())return false;
          await pg.render({canvas:buffer,viewport,background:"#ffffff",
            annotationMode:lib.AnnotationMode.ENABLE}).promise;
          if(!active())return false;
          if(buffer!==canvas) {
            canvas.width=buffer.width;canvas.height=buffer.height;
            canvas.getContext("2d").drawImage(buffer,0,0);
            buffer.width=buffer.height=1;
          }
          return true;
        } finally {pg.cleanup();}
      });
    } finally {if(active())drawing.delete(canvas);}
  }
  return Object.freeze({read,preview});
})
