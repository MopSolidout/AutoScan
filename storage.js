let db
export function openStore() {
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open('autoscan-v1',1)
    r.onupgradeneeded=()=>{
      r.result.createObjectStore('thumbs',{autoIncrement:true})
      r.result.createObjectStore('images')
    }
    r.onsuccess=()=>{db=r.result;resolve()}
    r.onerror=()=>reject(r.error)
    r.onblocked=()=>reject(new Error('Close other AutoScan tabs'))
  })
}
function transaction(mode,run) {
  return new Promise((resolve,reject)=>{
    const t=db.transaction(['thumbs','images'],mode)
    t.onabort=()=>reject(t.error)
    const result=run(t.objectStore('thumbs'),t.objectStore('images'))
    t.oncomplete=()=>resolve(result())
  })
}
let useBuffers=false
const insert=(jpeg,thumb,size)=>transaction('readwrite',(t,i)=>{
  const r=t.add({thumb,size})
  r.onsuccess=()=>i.add(jpeg,r.result)
  return ()=>r.result
})
// Some WebKit configurations cannot persist Blob objects. Keep the same
// atomic transaction using binary buffers and restore Blobs on demand.
export async function save(jpeg,thumb) {
  if(!useBuffers){
    try {return await insert(jpeg,thumb,jpeg.size)}
    catch(e){
      if(!['UnknownError','DataCloneError'].includes(e?.name)) throw e
      useBuffers=true
    }
  }
  return insert(await jpeg.arrayBuffer(),await thumb.arrayBuffer(),jpeg.size)
}
export const list=()=>transaction('readonly',t=>{
  const r=t.getAllKeys()
  return ()=>r.result
})
export const remove=id=>transaction('readwrite',(t,i)=>{
  t.delete(id);i.delete(id)
  return ()=>{}
})
export const clearSession=ids=>transaction('readwrite',(t,i)=>{
  for(const id of ids){t.delete(id);i.delete(id)}
  return ()=>{}
})
export const read=(id,small=false)=>transaction('readonly',(t,i)=>{
  const r=(small?t:i).get(id)
  return ()=>{
    const value=r.result
    if(value instanceof ArrayBuffer)return new Blob([value],{type:'image/jpeg'})
    if(value?.thumb instanceof ArrayBuffer)value.thumb=new Blob([value.thumb],{type:'image/jpeg'})
    return value
  }
})

export const filename=i=>'AutoScan_'+String(i+1).padStart(4,'0')+'.jpg'
const table=Uint32Array.from({length:256},(_,v)=>{
  for(let i=0;i<8;i++) v=(v>>>1)^((v&1)?0xedb88320:0)
  return v
})
// Read one chunk at a time. Never buffer the complete ZIP
// as a typed array. JPEGs are already compressed.
export async function checksum(blob) {
  let crc=-1
  for(let pos=0;pos<blob.size;pos+=512*1024){
    const bytes=new Uint8Array(await blob.slice(pos,pos+512*1024).arrayBuffer())
    for(let i=0;i<bytes.length;i++) crc=table[(crc^bytes[i])&255]^(crc>>>8)
  }
  return (crc^-1)>>>0
}
export async function archive(ids,progress) {
  const parts=[],central=[]
  let offset=0,length=0
  const now=new Date()
  const date=(now.getFullYear()-1980)<<9|(now.getMonth()+1)<<5|now.getDate()
  const time=now.getHours()<<11|now.getMinutes()<<5|now.getSeconds()>>1
  for(const [index,id] of ids.entries()){
    const jpeg=await read(id)
    const name=new TextEncoder().encode(filename(index))
    if(!jpeg) throw Error('Session changed. Reopen the gallery.')
    if(offset+jpeg.size+length+200>=0xffffffff) throw Error('ZIP exceeds 4 GB. Download photos individually.')
    const crc=await checksum(jpeg)
    const header=new Uint8Array(30+name.length)
    const h=new DataView(header.buffer)
    h.setUint32(0,0x04034b50,true)
    h.setUint16(4,20,true)
    h.setUint16(10,time,true)
    h.setUint16(12,date,true)
    h.setUint32(14,crc,true)
    h.setUint32(18,jpeg.size,true)
    h.setUint32(22,jpeg.size,true)
    h.setUint16(26,name.length,true)
    header.set(name,30)
    const entry=new Uint8Array(46+name.length)
    const e=new DataView(entry.buffer)
    e.setUint32(0,0x02014b50,true)
    e.setUint16(4,20,true)
    entry.set(header.subarray(4,30),6)
    e.setUint32(42,offset,true)
    entry.set(name,46)
    parts.push(header,jpeg)
    central.push(entry)
    length+=entry.length
    offset+=header.length+jpeg.size
    progress(index+1)
  }
  const end=new DataView(new ArrayBuffer(22))
  end.setUint32(0,0x06054b50,true)
  end.setUint16(8,ids.length,true)
  end.setUint16(10,ids.length,true)
  end.setUint32(12,length,true)
  end.setUint32(16,offset,true)
  return new File([...parts,...central,end.buffer],'AutoScan.zip',{type:'application/zip'})
}
