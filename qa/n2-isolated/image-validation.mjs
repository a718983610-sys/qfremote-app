// Offline fixture boundary. No file, network or upload API. Unsupported layouts fail closed.
const fail=()=>{throw Error('INVALID_OR_UNSUPPORTED_IMAGE');};
function crc(b){let x=-1;for(const n of b){x^=n;for(let i=0;i<8;i++)x=(x>>>1)^((x&1)?0xedb88320:0);}return (x^-1)>>>0;}
export function container(b){
 if(!(b instanceof Uint8Array)||b.length<24||b.length>2097152)fail();
 const v=new DataView(b.buffer,b.byteOffset,b.byteLength), dims=(w,h,m)=>{if(w<64||h<64||w>2048||h>2048||w*h>4194304)fail();return {w,h,m};};
 if([137,80,78,71,13,10,26,10].every((x,i)=>b[i]===x)){
  let p=8,result=null,data=false,trailing=false;
  while(p<b.length){if(p+12>b.length)fail();const n=v.getUint32(p),end=p+n+12;if(end>b.length)fail();
   const tag=String.fromCharCode(...b.slice(p+4,p+8));if(crc(b.subarray(p+4,end-4))!==v.getUint32(end-4))fail();
   if(['acTL','fcTL','fdAT'].includes(tag)||(!result&&tag!=='IHDR'))fail();
   if(tag==='IHDR'){if(p!==8||n!==13)fail();result=dims(v.getUint32(p+8),v.getUint32(p+12),'image/png');}
   else if(tag==='IDAT'){if(trailing)fail();data=true;}
   else if(tag==='IEND'){if(n!==0||end!==b.length||!data)fail();return result;}
   else{if(data)trailing=true;if(tag[0]===tag[0].toUpperCase()&&tag!=='PLTE')fail();}
   p=end;
  }fail();
 }
 if(b[0]!==255||b[1]!==216)fail();
 let p=2,r=null,scans=0;
 while(p<b.length){if(b[p++]!==255)fail();while(b[p]===255)p++;const tag=b[p++];
  if(tag===217){if(!r||!scans||p!==b.length)fail();return r;}
  if(tag===216||tag===0||tag===1||(tag>=208&&tag<=215)||p+2>b.length)fail();
  const n=v.getUint16(p);if(n<2||p+n>b.length)fail();
  if(tag===192||tag===194){if(r||n<8)fail();r=dims(v.getUint16(p+5),v.getUint16(p+3),'image/jpeg');}
  if(tag===226&&String.fromCharCode(...b.slice(p+2,p+6))==='MPF\x00')fail();
  if(tag===218){if(!r)fail();scans++;p+=n;while(p<b.length){if(b[p]!==255){p++;continue;}let q=p+1;while(b[q]===255)q++;if(b[q]===0||(b[q]>=208&&b[q]<=215)){p=q+1;continue;}break;}}else p+=n;
 }fail();
}
const permitted=new Set(['ed39b11a275ecac98c2919666c108f92fd091b46f0cf34d8c4f486ecc6e2c4cb','03943dd1c27484a0d29f5673016362215f6c25786ffd046058f2ab5a10608594']);
export async function fixtureReview(input){
 const b=new Uint8Array(input),{w,h,m}=container(b);const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
 if(!permitted.has(hash))return {theme:'default',reviewed:false,fixtureOnly:true};
 const bitmap=await createImageBitmap(new Blob([b],{type:m}));try{if(bitmap.width!==w||bitmap.height!==h)fail();
 const ctx=new OffscreenCanvas(1,1).getContext('2d');ctx.drawImage(bitmap,0,0,1,1);return {fixtureOnly:true,realReview:false,rgbaSample:[...ctx.getImageData(0,0,1,1).data]};}finally{bitmap.close();}
}
