import {connect,sample,decode} from './camera.js?v=2'
import {Sensors,Tracker} from './tracking.js?v=2'
import * as store from './storage.js'

const $=s=>document.querySelector(s)
const video=$('video'),form=$('#prefs'),body=document.body
const defaults={mode:'Auto',limit:150,angle:10,interval:.8,motion:100,blur:100,quality:96}
let prefs={...defaults}
try {Object.assign(prefs,JSON.parse(localStorage.getItem('autoscan-prefs')))} catch {}
let camera,sensors,lock,tracker=new Tracker(),ids=[],ready=false,busy=false,running=false
let timer,noticeTimer,epoch=0,settle=0,mutedTimer,free=null,opening=false
const atLimit=()=>ids.length>=prefs.limit
function notify(text,ms=1700) {
  clearTimeout(noticeTimer)
  $('#notice').textContent=text
  $('#notice').hidden=false
  noticeTimer=setTimeout(()=>$('#notice').hidden=true,ms)
}
function render(){
  body.classList.toggle('live',!!camera)
  body.classList.toggle('running',running)
  $('#state').textContent=!camera?'Camera off':atLimit()?'Limit reached':running?'Capturing':prefs.mode==='Manual'?'Manual':'Ready'
  $('#count b').textContent=ids.length
  $('#count span').textContent=prefs.limit
  $('#export').disabled=!ids.length||busy
  $('#gallery').disabled=busy
  $('#snap').disabled=!ready||!camera||atLimit()
  $('#auto').disabled=!ready||!camera||atLimit()
  $('#auto span:last-child').textContent=running?'Stop auto':prefs.mode==='Manual'?'Use auto':'Start auto'
  $('#auto').setAttribute('aria-pressed',String(running))
}
function imageURL(img,blob){
  if(img.src) URL.revokeObjectURL(img.src)
  img.removeAttribute('src')
  img.hidden=!blob
  if(blob) img.src=URL.createObjectURL(blob)
}
function settings(){
  for(const [key,val] of Object.entries(prefs)){
    const input=form.elements.namedItem(key)
    if(!input) continue
    input.value=val
    if(input.type==='range') input.previousElementSibling.textContent=val+input.dataset.unit
  }
  try {localStorage.setItem('autoscan-prefs',JSON.stringify(prefs))} catch {}
  render()
}
for(const [name,label,min,max,step,unit] of [
  ['angle','Capture spacing',5,16,1,'°'],['interval','Minimum interval',.3,3,.1,' s'],
  ['motion','Motion tolerance',50,160,5,'%'],['blur','Blur rejection',30,170,5,'%'],
  ['quality','JPEG quality',85,100,1,'%']]){
  const row=document.createElement('label')
  row.innerHTML=label+'<output></output><input type="range">'
  const input=row.querySelector('input')
  Object.assign(input,{name,min,max,step})
  input.dataset.unit=unit
  $('#sliders').append(row)
}
form.oninput=e=>{
  const input=e.target
  if(!input.validity.valid) return
  prefs[input.name]=input.name==='mode'?input.value:Number(input.value)
  settings()
}
form.onsubmit=e=>{e.preventDefault();$('#options').close()}
$('#reset').onclick=()=>{prefs={...defaults};settings()}
settings()
async function space(){
  try{
    const s=await navigator.storage.estimate()
    free=Number.isFinite(s.quota-s.usage)?s.quota-s.usage:null
  }catch{}
}
async function refresh(){
  ids=await store.list()
  const last=ids.length?await store.read(ids.at(-1),true):null
  imageURL($('#gallery img'),last?.thumb)
  tracker=new Tracker()
  if(last){
    const img=await decode(last.thumb)
    tracker.accept(sample(img),{},-Infinity)
  }
  render()
}
async function init(){
  try {
    await store.openStore()
    await refresh()
    ready=true
    await space()
  } catch {
    $('#message').textContent='Local storage unavailable. Allow website data and reload.'
    $('#enable').disabled=true
  }
  render()
}
init()

async function wake(){
  if(!navigator.wakeLock||lock||!running) return
  try{
    const token=await navigator.wakeLock.request('screen')
    if(!running) return token.release()
    lock=token
    token.onrelease=()=>{if(lock===token)lock=null}
  }catch{}
}
function stop(){
  running=false
  clearTimeout(timer)
  sensors?.stop();sensors=null
  lock?.release().catch(()=>{});lock=null
  tracker.prev=null;tracker.streak=0;tracker.armed=false
  if(tracker.pose?.source==='motion') tracker.pose={}
  render()
}
function disconnect(message){
  epoch++
  stop()
  clearTimeout(mutedTimer)
  camera?.close();camera=null
  video.srcObject=null
  orient()
  $('#message').textContent=message
  $('#enable span').textContent='Resume camera'
  render()
}
$('#enable').onclick=async()=>{
  if(opening||camera) return
  opening=true
  const session=++epoch
  $('#enable').disabled=true
  $('#enable span').textContent='Opening…'
  try{
    const capture=await connect(video)
    if(session!==epoch||document.hidden){capture.close();video.srcObject=null;return}
    camera=capture
    orient()
    const {track}=camera
    track.onended=()=>{if(camera===capture)disconnect('Camera disconnected')}
    track.onmute=()=>{mutedTimer=setTimeout(()=>{if(camera===capture&&track.muted)disconnect('Camera interrupted')},1800)}
    track.onunmute=()=>{clearTimeout(mutedTimer);settle=performance.now()+500}
    settle=performance.now()+600
    render()
  }catch(e){
    $('#message').textContent=({NotAllowedError:'Allow camera access in browser settings, then retry.',
      NotFoundError:'No camera found. Connect a camera and retry.',NotReadableError:'Camera busy. Close other camera apps and retry.'})[e.name]||e.message
    $('#enable span').textContent='Retry camera'
  }finally{opening=false;$('#enable').disabled=!ready}
}
function orient(){
  settle=performance.now()+700
  tracker.prev=null;tracker.streak=0
  if(camera&&video.videoWidth&&video.videoHeight){
    const box=$('main').getBoundingClientRect()
    const k=Math.min(box.width/video.videoWidth,box.height/video.videoHeight)
    $('#guide').style.inset=((box.height-video.videoHeight*k)/2+16)+'px '+((box.width-video.videoWidth*k)/2+16)+'px'
  }else $('#guide').style.inset=''
}
video.onresize=orient
addEventListener('resize',orient)
addEventListener('orientationchange',orient)
function suspend(){
  if(camera||opening)disconnect('Capture paused. Saved photos are still here.')
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend()})
addEventListener('pagehide',suspend)
video.onpause=()=>{if(camera&&!document.hidden&&video.paused)disconnect('Preview paused')}

async function shoot(frame,pose){
  if(!camera||busy||!ready||atLimit()||video.readyState<2||camera.track.muted) return
  busy=true;render()
  const session=epoch
  try{
    frame ||= sample(video)
    pose ||= sensors?.read(performance.now())||{}
    const started=performance.now()
    const {jpeg,thumb}=await camera.capture(prefs.quality)
    if(session!==epoch)return
    if(free!==null&&free<jpeg.size+thumb.size)throw new DOMException('Storage full','QuotaExceededError')
    const id=await store.save(jpeg,thumb)
    ids.push(id)
    imageURL($('#gallery img'),thumb)
    tracker.accept(frame,pose,started)
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      $('#flash').animate?.([{opacity:.28},{opacity:0}],150)
    if(atLimit()){stop();notify('Photo limit reached')}
    if(free!==null)free-=jpeg.size+thumb.size
    if(ids.length%5===0||free!==null&&free<jpeg.size*6) await space()
    if(free!==null&&free<jpeg.size*4) notify('Storage low. Export your photos soon.',3500)
  }catch(e){
    stop()
    notify(e?.name==='QuotaExceededError'?'Storage full. Export your photos, then delete saved copies in Gallery.':'Photo not saved. Check camera and storage.',5000)
    await space()
  }finally{busy=false;render()}
}
$('#snap').onclick=()=>shoot()
async function loop(current){
  if(!running||sensors!==current)return
  const now=performance.now()
  try{
    if(!busy&&now>settle&&video.readyState>=2&&!camera.track.muted){
      const frame=sample(video),pose=sensors.read(now)
      if(tracker.ref&&(tracker.ref.w!==frame.w||tracker.ref.h!==frame.h)) tracker=new Tracker()
      const result=tracker.check(frame,pose,now,prefs)
      if(result.capture) await shoot(frame,pose)
      else if(result.reason&&$('#notice').hidden)notify(result.reason,850)
    }
  } catch {stop();notify('Tracking interrupted. Restart auto capture.')}
  if(running&&sensors===current)timer=setTimeout(()=>loop(current),125)
}
$('#auto').onclick=async()=>{
  if(running){stop();return}
  prefs.mode='Auto'
  running=true
  const current=sensors=new Sensors()
  const permission=current.start()
  settings();wake()
  await permission
  if(sensors!==current)return
  setTimeout(()=>{
    if(current===sensors&&current.read(performance.now()).source==='visual'&&$('#notice').hidden)notify('Using visual tracking only')
  },900)
  loop(current)
}
for(const btn of document.querySelectorAll('[data-close]'))btn.onclick=()=>btn.closest('dialog').close()
$('#settings').onclick=async()=>{
  stop();settings()
  $('#options').showModal()
  await space()
  const actual=camera?.track.getSettings()
  $('#info').textContent=[actual&&((video.videoWidth||actual.width)+' × '+(video.videoHeight||actual.height)+' preview'),
    free!==null&&Math.floor(free/1048576)+' MB available','JPEG quality applies to video frames. Native JPEGs are kept unchanged.'].filter(Boolean).join(' · ')
}

let galleryVersion=0
function clearGrid(){
  galleryVersion++
  for(const img of document.querySelectorAll('#grid img'))imageURL(img)
  $('#grid').replaceChildren()
}
$('#library').onclose=clearGrid
async function gallery(){
  stop();clearGrid()
  const version=galleryVersion
  if(!$('#library').open)$('#library').showModal()
  $('#empty').hidden=!!ids.length
  $('#clear').hidden=!ids.length
  for(const [i,id] of ids.entries()){
    const btn=document.createElement('button'),img=new Image()
    img.alt='Photo '+(i+1)
    btn.append(img);$('#grid').append(btn)
    btn.onclick=()=>review(id,i)
    try{
      const record=await store.read(id,true)
      if(version!==galleryVersion)return
      imageURL(img,record.thumb)
    }catch{img.alt='Unavailable'}
  }
}
$('#gallery').onclick=gallery
$('#clear').onclick=async()=>{
  if(!confirm('Permanently delete all '+ids.length+' photos in this session? Save your ZIP first.'))return
  try{
    await store.clearSession(ids)
    clearGrid()
    await refresh();await space()
    $('#library').close()
  }catch{alert('Could not clear the session. Reload and try again.')}
}
function download(blob,name){
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob);link.download=name
  document.body.append(link);link.click();link.remove()
  setTimeout(()=>URL.revokeObjectURL(link.href),60000)
}
$('#review').onclose=()=>{
  imageURL($('#review img'))
  $('#save').onclick=$('#remove').onclick=null
}
async function review(id,i){
  try{
    const blob=await store.read(id)
    if(!$('#library').open||!blob)return
    $('#review h2').textContent='Photo '+(i+1)+' / '+ids.length
    imageURL($('#review img'),blob)
    $('#review').showModal()
    $('#save').onclick=()=>download(blob,store.filename(i))
    $('#remove').onclick=async()=>{
      if(!confirm('Delete this photo from this device?'))return
      try{
        await store.remove(id)
        $('#review').close()
        await refresh();await space();gallery()
      }catch{alert('Could not update the gallery. Reload and try again.')}
    }
  }catch{alert('Photo unavailable. Reload and try again.')}
}
let job=0,archive
$('#output').onclose=()=>{job++;archive=null}
$('#export').onclick=async()=>{
  stop()
  const current=++job
  $('#download').hidden=$('#send').hidden=true
  $('#progress').textContent='Preparing ZIP…'
  $('#output').showModal()
  try{
    const file=await store.archive(ids.slice(),n=>{
      if(job!==current)throw Error('Cancelled')
      $('#progress').textContent='Preparing '+n+' / '+ids.length
    })
    if(job!==current)return
    archive=file
    $('#progress').textContent=ids.length+' JPEG'+(ids.length===1?'':'s')+' · '+(file.size/1048576).toFixed(1)+' MB'
    $('#download').hidden=false
    $('#send').hidden=!(navigator.share&&navigator.canShare?.({files:[file]}))
  }catch(e){if(job===current)$('#progress').textContent=e.message||'Cannot create ZIP. Download individual photos in Gallery.'}
}
$('#download').onclick=()=>download(archive,archive.name)
$('#send').onclick=async()=>{
  try{await navigator.share({files:[archive]})}
  catch(e){if(e.name!=='AbortError')$('#progress').textContent='Sharing unavailable. Use Download ZIP.'}
}
