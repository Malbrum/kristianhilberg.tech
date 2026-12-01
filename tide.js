// A toroidal coil projected into the plane of the water.
(() => {
  const canvas = document.querySelector('#tide');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const tau = Math.PI * 2;
  const palette = ['#ffe36a','#ff9456','#e94c56','#fddcaa','#275f8d','#2cbeb2'];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let tilt = 0, target = 0, frame = 0, visible = true;
  function draw(time) {
    frame = 0;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const density = Math.min(devicePixelRatio, 2);
    const w = Math.round(width*density), h = Math.round(height*density);
    if (w !== canvas.width || h !== canvas.height) {canvas.width=w; canvas.height=h;}
    ctx.setTransform(w/1000,0,0,h/900,0,0);
    const sky = ctx.createLinearGradient(0,0,150,640);
    sky.addColorStop(0,'#388eae'); sky.addColorStop(.6,'#b9e2cf'); sky.addColorStop(1,'#ffe1a4');
    ctx.fillStyle=sky;ctx.fillRect(0,0,1000,900);
    const sun=ctx.createRadialGradient(652,340,18,652,340,285);
    sun.addColorStop(0,'#fff9b8');sun.addColorStop(.25,'#ffe08a');sun.addColorStop(1,'rgba(255,210,124,0)');
    ctx.fillStyle=sun;ctx.fillRect(0,0,1000,660);
    ctx.fillStyle='#fff5bc';ctx.beginPath();ctx.arc(652,340,55,0,tau);ctx.fill();
    const sea=ctx.createLinearGradient(0,608,0,900);
    sea.addColorStop(0,'#69bcb4');sea.addColorStop(.48,'#218d98');sea.addColorStop(1,'#104963');
    ctx.fillStyle=sea;ctx.fillRect(0,608,1000,292);
    let seed=81;
    const rand=()=>((seed=16807*seed%2147483647)/2147483647);
    const t=reduced.matches?0:time*.00009;
    for(let i=0;i<1450;i++){
      const z=rand(),y=609+z*z*288,x=rand()*1020-10;
      const lit=Math.abs(x-652)<(10+145*z)*rand();
      ctx.fillStyle=lit?'rgba(255,234,164,.7)':'rgba(186,239,219,.32)';
      ctx.fillRect(x+Math.sin(t*4+i)*z*4,y,1+rand()*24*z,0.7+z);
    }
    tilt+=(target-tilt)*.07;
    function point(angle, tube){
      const radius=228+88*Math.cos(tube);
      const x=radius*Math.cos(angle),y=radius*Math.sin(angle),z=88*Math.sin(tube);
      return [510+(x*.89-y*.35)*1.22,382+(x*.31+y*.78+z*.85)*1.14+tilt*x*.09];
    }
    ctx.lineJoin='round';
    for(let k=0;k<76;k++){
      const angle=k*tau/76+t*.17, color=palette[Math.floor(k/9)%palette.length];
      ctx.beginPath();
      for(let j=0;j<=64;j++){
        const p=point(angle+.24*Math.sin(j*tau/64),j*tau/64);
        if(j===0)ctx.moveTo(...p);else ctx.lineTo(...p);
      }
      ctx.strokeStyle=color;ctx.lineWidth=k%5===0?3.6:1.7;ctx.stroke();
      const phase=k*.47+t,p=point(angle+.24*Math.sin(phase),phase);
      ctx.fillStyle=k%4===0?'#fff5cc':'#19495b';ctx.beginPath();ctx.arc(...p,k%4===0?4.3:2.7,0,tau);ctx.fill();
    }
    for(let j=0;j<8;j++){
      ctx.beginPath();
      for(let k=0;k<=160;k++){
        const a=k*tau/160,b=a*2+j*tau/8+t*.17,p=point(a,b);
        if(!k)ctx.moveTo(...p);else ctx.lineTo(...p);
      }
      ctx.strokeStyle='rgba(252,246,193,.68)';ctx.lineWidth=1;ctx.stroke();
    }
    if(visible&&!reduced.matches)frame=requestAnimationFrame(draw);
  }
  const render=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(draw)};
  canvas.addEventListener('pointermove',e=>{target=2*e.offsetX/canvas.clientWidth-1});
  canvas.addEventListener('pointerleave',()=>{target=0});
  new ResizeObserver(render).observe(canvas);
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(visible)render();else cancelAnimationFrame(frame)}).observe(canvas);
  reduced.addEventListener('change',render);render();
})();
