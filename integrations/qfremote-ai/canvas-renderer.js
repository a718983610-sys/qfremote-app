(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.QfrCanvasRenderer=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  // Input is a fully expanded recipe from SDK frames(), never an unresolved
  // integer reference. One decode and one pending picture at most. No input,
  // authority or receipt decision is made here.
  function createCanvasRenderer({canvas,decode,makeCanvas,paintTurn,maxBytes=64*1024*1024}={}){
    if(!canvas?.getContext)throw new TypeError('canvas required');
    makeCanvas=makeCanvas||((w,h)=>{const c=canvas.ownerDocument.createElement('canvas');c.width=w;c.height=h;return c;});
    decode=decode||((text)=>createImageBitmap(new Blob([Uint8Array.from(atob(text),c=>c.charCodeAt(0))],{type:'image/jpeg'})));
    paintTurn=paintTurn||(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    const cache=new Map();let bytes=0,epoch=0,running=false,pending=null,closed=false,lastSeq=0;
    let raster=null,recipe=null;const stats={submitted:0,painted:0,superseded:0,decodes:0,cacheHits:0,maxPending:0};
    function closeImage(image){try{image.close?.();}catch{}}
    function clearCache(){for(const entry of cache.values())closeImage(entry.image);cache.clear();bytes=0;}
    function same(a,b){return a&&b&&a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h&&
      a.encodedHeight===b.encodedHeight&&a.jpegBase64===b.jpegBase64;}
    function check(f){
      if(f?.current!==true||f.complete!==true||!Number.isSafeInteger(f.seq)||f.seq<1||
        !Number.isSafeInteger(f.width)||!Number.isSafeInteger(f.height)||f.width<1||f.height<1||f.width*f.height>4096*2160||
        !Array.isArray(f.rects)||!f.rects.length||f.rects.length>512)throw new Error('invalid complete picture');
      let encoded=0;
      for(const r of f.rects){
        if(!r||![r.x,r.y,r.w,r.h].every(Number.isSafeInteger)||r.x<0||r.y<0||r.w<1||r.h<1||
          r.x+r.w>f.width||r.y+r.h>f.height||typeof r.jpegBase64!=='string'||
          (r.encodedHeight!==undefined&&(!Number.isSafeInteger(r.encodedHeight)||r.encodedHeight<r.h||r.encodedHeight>r.h+15)))throw new Error('invalid rectangle');
        encoded+=r.jpegBase64.length*2;
      }
      if(encoded>48*1024*1024)throw new Error('encoded picture over budget');
      const base=f.rects[0];
      if(base.x!==0||base.y!==0||base.w!==f.width||base.h!==f.height){
        const xs=[...new Set([0,f.width,...f.rects.flatMap(r=>[r.x,r.x+r.w])])].sort((a,b)=>a-b);
        for(let i=1;i<xs.length;i++){
          let covered=0;
          const ys=f.rects.filter(r=>r.x<=xs[i-1]&&r.x+r.w>=xs[i]).map(r=>[r.y,r.y+r.h]).sort((a,b)=>a[0]-b[0]);
          for(const [start,end] of ys){if(start>covered)break;covered=Math.max(covered,end);}
          if(covered<f.height)throw new Error('incomplete pixel coverage');
        }
      }
    }
    async function imageFor(r,turn){
      const key=r.jpegBase64;
      let entry=cache.get(key);
      if(entry){cache.delete(key);cache.set(key,entry);stats.cacheHits++;}
      else{
        const image=await decode(key);stats.decodes++;
        if(turn!==epoch||closed){closeImage(image);return null;}
        const weight=image.width*image.height*4+key.length*2;
        if(weight>maxBytes){closeImage(image);throw new Error('decoded tile over budget');}
        while((bytes+weight>maxBytes||cache.size>=512)&&cache.size){const [old,e]=cache.entries().next().value;cache.delete(old);bytes-=e.weight;closeImage(e.image);}
        entry={image,weight};cache.set(key,entry);bytes+=weight;
      }
      if(entry.image.width!==r.w||entry.image.height!==(r.encodedHeight??r.h))throw new Error('JPEG geometry mismatch');
      return entry.image;
    }
    async function paint(job){
      const {frame:f,turn}=job;check(f);
      if(f.seq<=lastSeq)return {painted:false,reason:'old-sequence'};
      const geometry=!raster||raster.width!==f.width||raster.height!==f.height;
      const images=[];
      // Keep referenced images alive through this picture's draw. A recipe
      // whose complete working set exceeds the budget is refused honestly.
      let working=0;const unique=new Set();
      for(const r of f.rects){if(!unique.has(r.jpegBase64)){unique.add(r.jpegBase64);working+=r.w*(r.encodedHeight??r.h)*4+r.jpegBase64.length*2;}}
      if(working>maxBytes)throw new Error('picture working set over budget');
      for(const r of f.rects){
        if(turn!==epoch||closed||pending){stats.superseded++;return {painted:false,reason:'superseded'};}
        const image=await imageFor(r,turn);if(!image)return {painted:false,reason:'reset'};images.push(image);
      }
      if(turn!==epoch||closed||pending){stats.superseded++;return {painted:false,reason:'superseded'};}
      if(geometry){raster=makeCanvas(f.width,f.height);recipe=null;}
      const ctx=raster.getContext('2d',{alpha:false});
      let damage={x:0,y:0,w:f.width,h:f.height};
      if(recipe&&same(recipe[0],f.rects[0])){
        const changed=[];const n=Math.max(recipe.length,f.rects.length);
        for(let i=0;i<n;i++)if(!same(recipe[i],f.rects[i])){if(recipe[i])changed.push(recipe[i]);if(f.rects[i])changed.push(f.rects[i]);}
        if(!changed.length){lastSeq=f.seq;return {painted:false,reason:'identical-pixels'};}
        const x=Math.min(...changed.map(r=>r.x)),y=Math.min(...changed.map(r=>r.y));
        damage={x,y,w:Math.max(...changed.map(r=>r.x+r.w))-x,h:Math.max(...changed.map(r=>r.y+r.h))-y};
      }
      ctx.save();ctx.beginPath();ctx.rect(damage.x,damage.y,damage.w,damage.h);ctx.clip();
      for(let i=0;i<f.rects.length;i++){const r=f.rects[i];ctx.drawImage(images[i],0,0,r.w,r.h,r.x,r.y,r.w,r.h);}
      ctx.restore();
      await paintTurn();
      if(turn!==epoch||closed)return {painted:false,reason:'reset'};
      if(canvas.width!==f.width||canvas.height!==f.height){canvas.width=f.width;canvas.height=f.height;}
      canvas.getContext('2d',{alpha:false}).drawImage(raster,damage.x,damage.y,damage.w,damage.h,damage.x,damage.y,damage.w,damage.h);
      recipe=f.rects.map(r=>({...r}));lastSeq=f.seq;stats.painted++;
      return {painted:true,seq:f.seq,damage};
    }
    async function drain(){
      if(running)return;running=true;
      try{while(pending&&!closed){const job=pending;pending=null;try{job.resolve(await paint(job));}catch(e){job.reject(e);}}}
      finally{running=false;}
    }
    function submit(frame){
      if(closed)return Promise.reject(new Error('renderer closed'));
      stats.submitted++;
      return new Promise((resolve,reject)=>{
        if(pending){stats.superseded++;pending.resolve({painted:false,reason:'superseded'});}
        // Detach caller-owned metadata; pixel strings stay immutable/shared.
        const copy={...frame,rects:frame?.rects?.map(r=>typeof r==='object'&&r?{...r}:r)};
        pending={frame:copy,turn:epoch,resolve,reject};stats.maxPending=1;void drain();
      });
    }
    function cursor(c){
      const shapes=['default','progress','crosshair','pointer','help','text','no-drop','move','nesw-resize','ns-resize',
        'nwse-resize','w-resize','alias','wait','none','not-allowed','col-resize','row-resize','copy','zoom-in','zoom-out'];
      canvas.style.cursor=c?.reset?'default':c?.visible===false?'none':shapes.includes(c?.shape)?c.shape:'default';
      // Browser/OS draws the local pointer at its real local coordinates.
      // This is host shape telemetry, not a host-position or execution ACK.
    }
    function reset(){epoch++;lastSeq=0;recipe=null;clearCache();if(pending){pending.resolve({painted:false,reason:'reset'});pending=null;}cursor({reset:true});}
    function dispose(){reset();closed=true;raster=null;}
    return {submit,cursor,reset,dispose,stats:()=>({...stats,decodedBytes:bytes,cachedTiles:cache.size})};
  }
  return {createCanvasRenderer};
});
