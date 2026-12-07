import {analyze} from './tracking.js?v=2'
const canvas=document.createElement('canvas')
const ctx=canvas.getContext('2d',{willReadFrequently:true})
export function sample(video) {
  const ratio=(video.videoWidth||video.naturalWidth)/(video.videoHeight||video.naturalHeight)
  const w=ratio>=1?128:Math.round(128*ratio),h=ratio>=1?Math.round(128/ratio):128
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  ctx.drawImage(video,0,0,w,h)
  const rgba=ctx.getImageData(0,0,w,h).data
  const data=new Uint8Array(w*h)
  for(let j=0,i=0;j<data.length;j++,i+=4)
    data[j]=(rgba[i]*77+rgba[i+1]*150+rgba[i+2]*29)>>8
  return analyze(data,w,h)
}
async function encode(source,w,h,quality) {
  const c=document.createElement('canvas')
  c.width=w;c.height=h
  try {
    c.getContext('2d',{alpha:false}).drawImage(source,0,0,w,h)
    const blob=await new Promise(resolve=>c.toBlob(resolve,'image/jpeg',quality))
    if(!blob||blob.type!=='image/jpeg') throw Error('JPEG encoding failed')
    return blob
  } finally {c.width=c.height=0}
}
export async function decode(blob) {
  const url=URL.createObjectURL(blob)
  try {
    const image=new Image()
    image.src=url
    await image.decode()
    return image
  } finally {URL.revokeObjectURL(url)}
}
async function thumbnail(source,w,h) {
  const k=Math.min(1,192/Math.max(w,h))
  return encode(source,Math.round(w*k),Math.round(h*k),.8)
}
async function timed(promise,ms) {
  let timer
  try{
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Camera timed out. Try again.')),ms)
    })])
  }finally{clearTimeout(timer)}
}
export async function connect(video) {
  const media=navigator.mediaDevices
  if(!media?.getUserMedia) throw Error('Open this page in Safari over HTTPS to use the camera.')
  const constraints={facingMode:{ideal:'environment'},width:{ideal:4096},height:{ideal:3072},frameRate:{ideal:30,max:30}}
  let stream
  try {stream=await media.getUserMedia({video:constraints,audio:false})}
  catch(e){
    if(e.name!=='OverconstrainedError') throw e
    stream=await media.getUserMedia({video:{facingMode:'environment'},audio:false})
  }
  const track=stream.getVideoTracks()[0]
  const close=()=>stream.getTracks().forEach(t=>t.stop())
  try {
    const caps=track.getCapabilities?.()||{}
    const actual=track.getSettings()
    if(caps.width?.max*caps.height?.max>actual.width*actual.height){
      try {
        await track.applyConstraints({width:{ideal:caps.width.max},height:{ideal:caps.height.max},
          frameRate:{ideal:30,max:30},resizeMode:'none'})
      } catch {} // The maxima need not belong to one supported stream mode.
    }
    video.srcObject=stream
    await timed(video.play(),8000)
    let still=null,settings={}
    if(window.ImageCapture){
      try {
        still=new ImageCapture(track)
        const photo=await timed(still.getPhotoCapabilities?.(),1200)
        if(photo?.imageWidth?.max) settings.imageWidth=photo.imageWidth.max
        if(photo?.imageHeight?.max) settings.imageHeight=photo.imageHeight.max
      } catch {settings={}}
    }
    return {track,close,async capture(quality){
      const w=video.videoWidth,h=video.videoHeight
      if(!w||!h||video.readyState<2||track.readyState!=='live'||track.muted)
        throw Error('Camera unavailable')
      if(still){
        try {
          const file=await timed(still.takePhoto(settings),3500)
          const img=await timed(decode(file),3000)
          const x=img.naturalWidth,y=img.naturalHeight
          if(x*y<w*h || (x>y)!==(w>h) || file.type!=='image/jpeg') throw Error('Unusable still')
          return {jpeg:file,thumb:await thumbnail(img,x,y)}
        } catch {still=null}
      }
      // drawImage uses the browser's upright presentation dimensions. Never
      // resize the saved frame to the viewport or rotate an EXIF JPEG twice.
      if(video.readyState<2||track.muted) throw Error('Camera interrupted')
      const [jpeg,thumb]=await Promise.all([encode(video,video.videoWidth,video.videoHeight,quality/100),
        thumbnail(video,video.videoWidth,video.videoHeight)])
      return {jpeg,thumb}
    }}
  } catch(e){close();throw e}
}
