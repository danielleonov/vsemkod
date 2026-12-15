// A projected ribbon of light. Depth controls perspective, point size and opacity.
const canvas=document.querySelector('#wave');
const ctx=canvas.getContext('2d',{alpha:true});
const hero=canvas.closest('.hero');
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let width=0,height=0,last=0,phase=0,frame=0,visible=true;
let mouseX=0,mouseY=0,dx=0,dy=0;
const TAU=Math.PI*2;
function resize(){
  const r=canvas.getBoundingClientRect();
  if(!r.width||!r.height)return;
  width=r.width;height=r.height;
  const ratio=Math.min(devicePixelRatio||1,2);
  canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
  ctx.setTransform(ratio,0,0,ratio,0,0);
  draw();
}
function draw(){
  if(!width)return;
  ctx.clearRect(0,0,width,height);
  const count=width<500?115:172,rows=width<500?38:54;
  const t=phase;
  const sweep=0.88+Math.cos(t*.8)*.07;
  const dots=Array.from({length:16},()=>new Path2D());
  for(let j=0;j<rows;j++){
    const v=j/(rows-1);
    const spin=Math.sin(v*2.7+t*.75);
    const depth=Math.cos(v*2.35+t*.28);
    for(let i=0;i<count;i++){
      const u=i/(count-1);
      const bend=u*TAU*sweep+v*2.22+.45*Math.sin(t*.86+v*2.15)+dx*.33;
      const fold=Math.sin(bend-.25);
      const twist=Math.cos(u*TAU*1.17-v*.81+t*.46);
      const z=Math.cos(bend+.32+depth*.45)*.42+v*.56;
      const x=width*(u*1.13-.075+.041*spin+.03*twist+.012*dx*z);
      const ridge=.28*Math.sin((u-.12)*TAU*1.1-v*1.35+t*.29+dx*.2);
      const y=height*(.53+ridge+fold*(.055+v*.085)+(.5-v)*(.41+.13*twist)+dy*.075*(v+.3));
      const edge=Math.min(1,Math.max(0,u/.43));
      const lum=(.18+.46*(.5+.5*twist)+.29*v+.15*z)*edge;
      const size=(.55+v*.57+.34*z)*Math.min(1,width/550);
      const path=dots[Math.max(0,Math.min(15,Math.floor(lum*15)))];
      path.moveTo(x+size,y);path.arc(x,y,size,0,TAU);
    }
  }
  for(let i=1;i<dots.length;i++){
    const a=i/15;
    ctx.fillStyle='rgba('+Math.round(40+98*a)+','+Math.round(160+95*a)+','+Math.round(124+74*a)+','+(a*.9)+')';
    ctx.fill(dots[i]);
  }
}
function tick(now){
  frame=requestAnimationFrame(tick);
  const delta=now-last;
  if(delta<1000/30)return;
  last=now;
  phase+=Math.min(.05,delta/1000)*.53;
  dx+=(mouseX-dx)*.074;dy+=(mouseY-dy)*.074;
  draw();
}
function play(){
  cancelAnimationFrame(frame);
  if(!visible||document.hidden||reduced.matches){draw();return}
  last=performance.now();frame=requestAnimationFrame(tick);
}
hero.addEventListener('pointermove',e=>{
  if(reduced.matches||e.pointerType==='touch')return;
  const r=hero.getBoundingClientRect();
  mouseX=(e.clientX-r.x)/r.width*2-1;mouseY=(e.clientY-r.y)/r.height*2-1;
},{passive:true});
hero.addEventListener('pointerleave',()=>{mouseX=mouseY=0});
new ResizeObserver(resize).observe(canvas);
new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;play()}).observe(canvas);
document.addEventListener('visibilitychange',play);
reduced.addEventListener('change',play);
resize();
