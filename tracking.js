// DeviceOrientation uses intrinsic Z-X'-Y'' rotations. The absolute dot
// product treats q and -q as the same pose, including across north.
const rad = Math.PI / 180
export function quaternion(a,b,g) {
  const [c,x,y] = [a,b,g].map(n=>Math.cos(n*rad/2))
  const [s,u,v] = [a,b,g].map(n=>Math.sin(n*rad/2))
  return [c*x*y-s*u*v,c*u*y-s*x*v,c*x*v+s*u*y,s*x*y+c*u*v]
}
export function angle(a,b) {
  return a && b ? 2*Math.acos(Math.min(1,Math.abs(a.reduce((sum,x,i)=>sum+x*b[i],0))))/rad : 0
}
export class Sensors {
  constructor() {
    this.ori = e=>{
      if (![e.alpha,e.beta,e.gamma].every(Number.isFinite)) return
      const now=performance.now(), q=quaternion(e.alpha,e.beta,e.gamma)
      if (this.q && now-this.time>4 && now-this.time<300)
        this.speed=.65*(this.speed||0)+.35*angle(this.q,q)*1000/(now-this.time)
      this.q=q
      this.time=now
    }
    this.motion = e=>{
      const read=(o,keys)=>keys.map(k=>o?.[k])
      let a=read(e.acceleration,['x','y','z'])
      if (!a.every(Number.isFinite)) {
        const raw=read(e.accelerationIncludingGravity,['x','y','z'])
        if (raw.every(Number.isFinite)) {
          this.gravity ||= raw
          this.gravity=raw.map((n,i)=>.9*this.gravity[i]+.1*n)
          a=raw.map((n,i)=>n-this.gravity[i])
        }
      }
      if (a.every(Number.isFinite)) {
        const jerk=Math.hypot(...a.map((n,i)=>n-(this.last?.[i]??n)))
        this.last=a
        this.shake=.65*(this.shake||0)+.35*(Math.hypot(...a)+jerk*.6)
      }
      const rate=read(e.rotationRate,['alpha','beta','gamma'])
      if (rate.every(Number.isFinite)) {
        this.rate=.6*(this.rate||0)+.4*Math.hypot(...rate)
        // Short-term relative attitude when no absolute orientation is delivered.
        const dt=Math.min(.1,(performance.now()-(this.tick||performance.now()))/1000)
        const [w,x,y,z]=this.gyro||[1,0,0,0]
        const [r,i,j,k]=quaternion(...rate.map(n=>n*dt))
        this.gyro=[w*r-x*i-y*j-z*k,w*i+x*r+y*k-z*j,w*j-x*k+y*r+z*i,w*k+x*j-y*i+z*r]
      }
      this.tick=performance.now()
    }
  }
  async start() {
    const ask=async api=>{
      try {return api && (!api.requestPermission || await api.requestPermission()==='granted')}
      catch {return false}
    }
    const [m,o]=await Promise.all([ask(window.DeviceMotionEvent),ask(window.DeviceOrientationEvent)])
    if (this.closed) return
    if (m) addEventListener('devicemotion',this.motion)
    if (o) addEventListener('deviceorientation',this.ori)
  }
  read(now) {
    const o=now-this.time<500, m=now-this.tick<500
    return {q:o?this.q:m?this.gyro:null,source:o?'orientation':m?'motion':'visual',
      speed:Math.max(o?this.speed||0:0,m?this.rate||0:0),shake:m?this.shake||0:0}
  }
  stop() {
    this.closed=true
    removeEventListener('devicemotion',this.motion)
    removeEventListener('deviceorientation',this.ori)
  }
}

export function analyze(data,w,h) {
  let sum=0, clip=0, lap=0, edge=0
  for (let i=0;i<data.length;i++) {
    const v=data[i]
    sum+=v
    if(v<9||v>247) clip++
    if(i<w||i>=data.length-w||i%w===0||i%w===w-1) continue
    const dx=data[i+1]-v,dy=data[i+w]-v
    lap+=(dx+dy+data[i-1]+data[i-w]-2*v)**2
    edge+=dx*dx+dy*dy
  }
  const mean=sum/data.length
  return {data,w,h,mean,exposed:mean>18&&mean<239&&clip<data.length*.85,
    sharp:lap/(edge+1),texture:edge/data.length}
}

const median=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)]||0
// Track textured patches against the last accepted view. Prune poor
// candidates row by row so even odd-pixel shifts can be resolved.
export function flow(a,b,near=false) {
  const {w,h,data:A}=a, B=b.data
  let diff=0
  for(let i=0;i<A.length;i+=3) diff+=Math.abs(A[i]-B[i]-a.mean+b.mean)
  diff*=3/A.length
  const vectors=[]
  const rx=near?9:Math.round(w*.34), ry=near?9:Math.round(h*.34)
  for(let y=12;y<h-6;y+=16) for(let x=12;x<w-6;x+=16) {
    const p=y*w+x
    let lo=255,hi=0
    for(let j=-4;j<=4;j+=2) for(let i=-4;i<=4;i+=2) {
      const v=A[p+j*w+i]
      lo=Math.min(lo,v);hi=Math.max(hi,v)
    }
    if(hi-lo<14) continue
    let best=Infinity,bx=0,by=0
    function tryAt(u,v) {
      if(x+u<4||y+v<4||x+u>=w-4||y+v>=h-4) return
      let err=0
      const d=v*w+u
      for(let j=p-4*w;j<=p+4*w;j+=2*w) {
        for(let k=j-4;k<=j+4;k+=2) err+=Math.abs(A[k]-B[k+d])
        if(err>=best) return
      }
      best=err;bx=u;by=v
    }
    tryAt(0,0)
    if(best>45) {
      for(let v=-ry;v<=ry;v++) for(let u=-rx;u<=rx;u++) tryAt(u,v)
    }
    if(best/25<Math.min(26,5+(hi-lo)*.16)) vectors.push([bx,by])
  }
  const dx=median(vectors.map(v=>v[0])),dy=median(vectors.map(v=>v[1]))
  const inliers=vectors.filter(([x,y])=>Math.hypot(dx-x,dy-y)<4)
  const reliable=inliers.length>=4 && inliers.length>=vectors.length*.38
  const displacement=1-(1-Math.abs(dx)/w)*(1-Math.abs(dy)/h)
  return {diff,reliable,displacement,overlap:1-displacement,dx,dy}
}

export class Tracker {
  accept(frame,pose,time) {
    this.x=0;this.y=0;this.links=0;this.prev=frame;this.last=time
    this.ref=frame;this.pose=pose;this.time=time;this.streak=0;this.armed=false
  }
  check(frame,pose,now,p) {
    const prev=this.prev, dt=now-this.last
    this.prev=frame;this.last=now
    const fail=reason=>{this.streak=0;return {reason}}
    if(!frame.exposed) return fail(frame.mean<128?'More light needed':'Too bright')
    this.peak=Math.max(frame.sharp,(this.peak||0)*.975)
    if(frame.texture>1 && frame.sharp<Math.max(.24,Math.min(1.1,this.peak*.36))*p.blur/100)
      return fail('Waiting for focus')
    const speedLimit=p.motion/100
    const quick=prev&&dt<500&&dt>0?flow(prev,frame,true):null
    // Follow short, consistent steps even when perspective changes make
    // matching directly against the saved photo unreliable.
    if(this.ref && quick?.reliable){
      this.x+=quick.dx;this.y+=quick.dy;this.links++
    }else if(!quick || quick.diff>15){
      this.x=0;this.y=0;this.links=0
    }
    if(pose.speed>32*speedLimit || pose.shake>3*speedLimit ||
      (quick && (quick.reliable?quick.displacement*1000/dt>.68*speedLimit:quick.diff>22*speedLimit))) {
      this.cool=now+230
      return fail('Slow down')
    }
    if(now<this.cool||now-this.time<p.interval*1000) return fail('')
    if(this.ref) {
      const f=flow(this.ref,frame)
      const degrees=this.pose?.source===pose.source?angle(this.pose.q,pose.q):0
      // Avoid counting the same pan twice. Approximate angular image shift
      // using a typical phone field of view, never as a position estimate.
      const tracked=this.links>=3?Math.hypot(this.x/frame.w,this.y/frame.h):0
      const shift=f.reliable?f.displacement:tracked
      const lateral=Math.max(0,shift-degrees/65)
      const change=Math.max(degrees/p.angle,lateral/(.18*p.angle/10))
      if(f.diff<2.6 || (f.reliable && f.displacement<.015 && f.diff<7)) {
        this.armed=false
        return fail('')
      }
      // Uncertain matches are common during an orbit. Only warn on
      // measured overshoot, and give the user a way to restart tracking.
      if(shift>.32 || (!f.reliable && degrees>24)){
        this.armed=false
        if(now<(this.warnAfter||0))return fail('')
        this.warnAfter=now+5500
        return fail('Move back slightly or tap the shutter to continue')
      }
      if(change<.82) this.armed=false
      if(change>=1) this.armed=true
      if(!this.armed) return fail('')
    }
    this.streak=(this.streak||0)+1
    return {capture:this.streak>=2,reason:''}
  }
}
