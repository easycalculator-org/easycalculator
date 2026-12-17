  
(() => {
'use strict';
const el = id => document.getElementById('be-' + id);
const input = el('input'), msg = el('msg'), bar = el('progress');
let rows = [], points = [], active, map, layer;
if (window.L) {
  map = L.map('be-map').setView([23, 15], 2);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom:19, attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
} else el('mapnote').textContent = 'Map library unavailable. You can still look up elevations and download CSV.';
function parse(text) {
  const lines = text.split(/\r\n?|\n/).map((s,i)=>({s:s.trim(),line:i+1})).filter(x=>x.s);
  if (/^lat(?:itude)?[,;\s]+(?:lon|lng|long|longitude)$/i.test(lines[0]?.s)) lines.shift();
  return lines.map(({s,line},i)=>{
    const parts = /[,;\t]/.test(s) ? s.split(/[,;\t]/).map(v=>v.trim()) : s.split(/ +/);
    const [lat,lng] = parts.map(Number);
    let error = '';
    if (parts.length!==2 || !parts.every(v=>/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v))) error='Expected two numbers';
    else if (Math.abs(lat)>90 || Math.abs(lng)>180) error='Outside coordinate range';
    return {i:i+1,line,lat,lng,error};
  });
}
function reset(){
  active?.abort();
  active=null;
  layer?.clearLayers();
  rows=parse(input.value);
  points=[];
  el('body').replaceChildren();
  el('scroll').hidden=bar.hidden=el('retry').hidden=true;
  el('save').disabled=el('fit').disabled=true;
  el('demo').disabled=!!input.value.trim();
  el('count').textContent=rows.length+' / 200';
  const bad=rows.filter(r=>r.error);
  const over=rows.length>200;
  el('go').disabled=over || rows.length===bad.length;
  msg.className=over||bad.length?'be-error':'';
  msg.textContent=over?'Limit exceeded. Split the list into batches of 200 or fewer.':
    bad.length?'Check input lines '+bad.slice(0,10).map(r=>r.line).join(', ')+(bad.length>10?'…':'')+'. Invalid rows will have blank results.':
    rows.length?rows.length+' coordinates ready. Select Get elevations.':'Paste coordinates or load the example to begin.';
  input.setAttribute('aria-invalid',String(over || bad.length>0));
}
function fit(){
  const visible=points.filter(p=>p.marker);
  if(map && visible.length) map.fitBounds(visible.map(p=>p.xy),{padding:[25,25],maxZoom:15});
}
function paint(p, meters, status){
  p.m=meters;
  p.status=status;
  const val=meters==null?'—':meters.toFixed(1);
  for(const r of p.list){
    r.value.textContent=val;
    r.source.textContent=status;
  }
  if(p.marker){
    p.marker.setStyle({fillColor:meters!=null?'#1558cd':status==='Unavailable'?'#c14e0a':'#65768d'});
    p.marker.setPopupContent('<b>Row '+p.list.map(r=>r.i).slice(0,5).join(', ')+(p.list.length>5?'…':'')+'</b><br>'+
      p.xy.join(', ')+'<br>'+(meters==null?status:val+' m · '+status));
  }
}
function build(){
  const index=new Map();
  el('body').replaceChildren();
  layer?.clearLayers();
  for(const r of rows){
    const tr=el('body').insertRow();
    const cell=v=>{const td=tr.insertCell();td.textContent=v;return td};
    cell(r.i);cell(r.error?'—':r.lat);cell(r.error?'—':r.lng);
    r.value=cell('—');r.source=cell(r.error?'Line '+r.line+' · '+r.error:'Pending');
    const action=cell('');
    if(r.error){tr.className='be-error'; continue}
    const key=r.lat+','+r.lng;
    if(!index.has(key)){
      const p={xy:[r.lat,r.lng],list:[]};
      if(map && Math.abs(r.lat)<=85.05112878)
        p.marker=L.circleMarker(p.xy,{radius:7,color:'white',weight:2,fillOpacity:0.95}).addTo(layer).bindPopup('Pending');
      index.set(key,p);
    }
    const p=r.p=index.get(key);
    p.list.push(r);
    if(p.marker){
      const b=document.createElement('button');
      b.type='button';b.className='be-btn';b.textContent='View';
      b.setAttribute('aria-label','View row '+r.i+' on map');
      b.onclick=()=>{map.setView(p.xy,Math.max(map.getZoom(),14),{animate:false});p.marker.openPopup();el('map').scrollIntoView({block:'nearest'})};
      action.append(b);
    } else action.textContent=map?'Polar limit':'—';
  }
  points=Array.from(index.values());
  el('scroll').hidden=false;
  el('fit').disabled=!points.some(p=>p.marker);
  fit();
}
async function fetchData(url,signal,options,format){
  const c=new AbortController(), stop=()=>c.abort();
  if(signal.aborted) throw new Error('Cancelled');
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,8000);
  try{
    const response=await fetch(url,{...options,signal:c.signal,credentials:'omit'});
    if(!response.ok) throw new Error('HTTP '+response.status);
    return await response[format]();
  }finally{clearTimeout(timer);signal.removeEventListener('abort',stop)}
}
function tile([lat,lng]){
  const n=4096;
  const clamp=v=>Math.max(0,Math.min(n-1e-8,v));
  const x=clamp((lng+180)/360*n),y=clamp((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2);
  return {key:Math.floor(x)+'/'+Math.floor(y),x:Math.floor(x%1*256),y:Math.floor(y%1*256)};
}
async function backup(pending,signal,finish){
  const groups=new Map();
  for(const p of pending){
    if(Math.abs(p.xy[0])>85.05112878){finish(p,null,'Unavailable');continue}
    const t=tile(p.xy);
    if(!groups.has(t.key)) groups.set(t.key,[]);
    groups.get(t.key).push({p,t});
  }
  const queue=Array.from(groups);
  async function worker(){
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=256;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    while(queue.length && !signal.aborted){
      const [key,group]=queue.shift();
      let img;
      try{
        const blob=await fetchData('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/'+key+'.png',signal,{},'blob');
        img=await createImageBitmap(blob,{colorSpaceConversion:'none'});
        if(img.width!==256||img.height!==256) throw new Error('Invalid tile');
        ctx.clearRect(0,0,256,256);ctx.drawImage(img,0,0);
        for(const {p,t} of group){
          const [r,g,b,a]=ctx.getImageData(t.x,t.y,1,1).data;
          const m=r*256+g+b/256-32768;
          if(a===255 && m>=-11000 && m<=9000) finish(p,m,'Mapzen');
          else finish(p,null,'Unavailable');
        }
      }catch{for(const {p} of group) if(p.m==null) finish(p,null,'Unavailable')}
      finally{img?.close()}
    }
  }
  await Promise.all(Array.from({length:Math.min(5,queue.length)},worker));
}
async function run(retry){
  if(active || !rows.length || rows.length>200) return;
  if(!retry) build();
  const todo=points.filter(p=>p.m==null);
  if(!todo.length) return;
  active=new AbortController();
  const {signal}=active;
  el('go').disabled=el('save').disabled=el('retry').hidden=true;
  msg.className='';
  bar.max=todo.length;bar.value=0;bar.hidden=false;
  todo.forEach(p=>paint(p,null,'Pending'));
  function finish(p,m,status){
    if(signal.aborted)return;
    paint(p,m,status);
    bar.value++;
  }
  msg.textContent='Checking '+todo.length+' unique locations…';
  try{
    const locations=todo.map(({xy})=>({latitude:xy[0],longitude:xy[1]}));
    const data=await fetchData('https://api.open-elevation.com/api/v1/lookup',signal,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({locations})
    },'json');
    if(signal.aborted)return;
    if(Array.isArray(data.results) && data.results.length===todo.length){
      data.results.forEach((v,i)=>{
        const p=todo[i],m=v?.elevation;
        if(Number.isFinite(m)&&m!==0&&m>=-11000&&m<=9000 &&
          Math.abs(v.latitude-p.xy[0])<1e-5 && Math.abs(v.longitude-p.xy[1])<1e-5)
          finish(p,m,'Open-Elevation');
      });
    }
  }catch{ /* Use terrain tiles for missing, ambiguous zero or failed results. */ }
  if(signal.aborted)return;
  const missing=todo.filter(p=>p.m==null);
  if(missing.length){
    msg.textContent='Checking backup terrain tiles for '+missing.length+' locations…';
    await backup(missing,signal,finish);
  }
  if(signal.aborted)return;
  active=null;bar.hidden=true;
  const good=rows.filter(r=>r.p?.m!=null).length, invalid=rows.filter(r=>r.error).length;
  const failed=rows.length-good-invalid;
  const polar=rows.filter(r=>!r.error&&Math.abs(r.lat)>85.05112878).length;
  msg.textContent=good+' of '+rows.length+' rows with elevation · '+invalid+' invalid · '+failed+' unavailable.'+
    (polar?' '+polar+' polar rows outside the map.':'')+(failed?' Retry missing points or download with blanks.':'');
  el('retry').hidden=!failed;
  el('save').disabled=false;
  el('go').disabled=false;
}
function csv(){
  return ['Row,Latitude,Longitude,Elevation_m,Source_or_status',...rows.map(r=>
    [r.i,r.error?'':r.lat,r.error?'':r.lng,r.p?.m?.toFixed(1)??'',r.error||r.p.status].join(',')
  )].join('\r\n');
}
el('save').onclick=()=>{
  const url=URL.createObjectURL(new Blob(['\uFEFF',csv()],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='elevations-meters.csv';
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
};
input.addEventListener('input',reset);
el('clear').onclick=()=>{input.value='';reset();map?.setView([23,15],2);input.focus()};
el('demo').onclick=()=>{input.value='Latitude,Longitude\n28.5355,77.3910\n30.3165,78.0322\n31.1048,77.1734\n30.7333,76.7794\n29.9457,78.1642';reset()};
el('go').onclick=()=>run(false);
el('retry').onclick=()=>run(true);
el('fit').onclick=fit;
reset();
})();