// Front panel coordinates are shared with the animation's 808 × 660 model.
import { writeFileSync } from 'node:fs';
import { oled } from './oled-art.mjs';

function panel(dn) {
  const accent=dn?'#64d1cf':'#ffc34b', white='#f6f5f1', light='#c3c5cd';
  const name=dn?'Digitone':'Digitakt';
  let s=`<svg xmlns="http://www.w3.org/2000/svg" width="808" height="660" viewBox="0 0 808 660" font-family="Helvetica Neue,Arial,sans-serif" text-anchor="middle">
<title>${name} II</title>
<defs>`;
  function gradient(id,colors,x=0,y=1) {
    s+=`<linearGradient id="${id}" x2="${x}" y2="${y}">`+
      colors.map((v,i)=>`<stop offset="${(i/(colors.length-1)).toFixed(2)}" stop-color="#${v}"/>`).join('')+'</linearGradient>';
  }
  gradient('panel',['444445','353537','303033','292a2d'],.56,1);
  gradient('rim',['48494b','101114','060709'],.2,1);
  gradient('key',['38393b','28292c','202124'],.28,1);
  gradient('side',['37383a','1f2022','0a0b0e','131417'],1,.12);
  gradient('dial',['505154','38393b','343537'],.66,.8);
  gradient('func',dn?['9aecdf','58cacc','3aa0ad']:['ffcf55','ffb324','de870d'],.16,1);
  gradient('glass',['171a21','0d1016','11131a'],.84,.45);
  gradient('steel',['77777a','303033','0b0c0f'],.47,.86);
  s+=`<radialGradient id="shade"><stop stop-opacity=".83"/><stop offset="1" stop-opacity="0"/></radialGradient>
<g id="knob">
<ellipse cx="-8" cy="18" rx="44" ry="36" fill="url(#shade)" transform="rotate(23)"/>
<circle cy="4" r="24" fill="#0c0c0e"/>
<path d="M-23 -3a23 23 0 0 1 46 0v8a23 23 0 0 1-46 0Z" fill="url(#side)"/>
<circle cy="-3" r="22.7" fill="url(#dial)" stroke="url(#steel)" stroke-width="1.8"/>
</g>
<g id="screw">
<circle r="11" fill="#18191a"/><circle r="10" fill="url(#steel)"/>
<circle r="7" fill="#1c1d1e"/><path d="M-4 0l2-4h4l2 4-2 4h-4Z" fill="#07080a" stroke="#464649" stroke-width=".8"/>
</g>
</defs>
<rect width="808" height="660" rx="6" fill="url(#panel)"/>
<rect x="1" y="1" width="806" height="658" rx="5" fill="none" stroke="url(#steel)" stroke-width="2"/>
`;
  function txt(x,y,t,color=white,size=11,weight=500){
    s+=`<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${color}">${t}</text>`;
  }
  function icon(d,color=light,width=2) {
    s+=`<path d="${d}" stroke="${color}" stroke-width="${width}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  function use(id,x,y){s+=`<use href="#${id}" x="${x}" y="${y}"/>`;}
  for (const [x,y] of [[37,19],[377,19],[770,19],[37,642],[dn?438:377,642],[770,642]]) use('screw',x,y);
  icon('M55 16v-3a5 5 0 0 1 10 0v3m-10-2v4h1v-4m9 0v4h-1v-4',white,1.6);
  for(const [i,label] of ['L ···· Out ···· R','L ···· In ···· R','MIDI In','MIDI Out','MIDI Thru','USB','DC In','Power'].entries())
    txt([132,242,338,410,487,571,643,725][i],18,label,white,10.4);
  s+='<path fill="#f4f4f2" fill-rule="evenodd" d="M726 40h44l-8 36h-44Zm3 4-6 28h36l2-7h-18l22-21Z"/>';
  for (let i=0;i<10;i++){
    const x=i<2?65:445+(i-2)%4*99, y=121+(i<2?i:Math.floor((i-2)/4))*95;
    use('knob',x,y);
    if(!i)s+='<circle cx="75" cy="107" r="3.7" fill="#fafafb"/>';
    txt(i<2?66:x, y+(i===1?37:40), i===0?'Main Volume':i===1?'Level/Data':'ABCDEFGH'[i-2],white,11,650);
  }
  txt(66,265,'Preset Pool',light,10.7);
  s+=`<rect x="117" y="82" width="278" height="191" rx="2" fill="#0c0d0f" stroke="#484849"/>
<rect x="143" y="109" width="229" height="125" fill="url(#glass)" stroke="#202126" stroke-width="3"/>
${oled(dn)}
<text x="141" y="260" font-weight="bold" font-size="22" letter-spacing="-.65" fill="#fafafa" text-anchor="start" textLength="${dn?88:79}" lengthAdjust="spacingAndGlyphs">${name}</text>
<text x="${dn?233:224}" y="260" font-weight="300" font-size="22" fill="#fafafa" text-anchor="start">II</text>`;
  function key(x,y,w,h,t='',caption='',color=light,fill='key',capColor=accent) {
    const a=-w/2, b=-h/2;
    s+=`<g transform="translate(${x} ${y})">
<rect x="${a-1}" y="${b+3}" width="${w+2}" height="${h+1}" rx="9" fill="#07080a" opacity=".47"/>
<rect x="${a}" y="${b}" width="${w}" height="${h}" rx="9" fill="#090a0c" stroke="#17181a" stroke-width="1.6"/>
<rect x="${a+2.7}" y="${b+2}" width="${w-5.4}" height="${h-5}" rx="7" fill="url(#rim)"/>
<rect x="${a+5}" y="${b+3}" width="${w-10}" height="${h-10}" rx="5" fill="url(#${fill})" stroke="#ffffff" stroke-opacity=".09"/>`;
    if(typeof t==='function') t();
    else txt(0,2,t,color,10.4,500);
    if(caption)txt(0,h/2+13,caption,capColor,10.5);
    s+='</g>\n';
  }
  key(75,335,68,42,'FUNC','', '#323138','func');
  key(75,395,43,42,()=>{s+='<path fill="#d2d4d8" d="M-10-11h5V0h1v7h-6ZM-2-11h4V0h1v7h-6V0h1ZM5-11h5V7H4V0h1Z"/>';},'KB Setup');
  ['TRK','PTN','SONG'].forEach((t,i)=>key(75,464+i*65,67,42,t,['Mute Mode','Bank','Song Edit'][i]));
  key(168,335,43,42,()=>{
    icon('M-7 4v-15H9M-3-6H9M-3-1H9M-3 4H9');
    s+='<circle cx="-9" cy="5" r="3" fill="#c3c5cd"/>';
  },'Perform');
  key(229,335,43,42,()=>{
    s+='<circle cy="-2" r="9" fill="none" stroke="#c3c5cd" stroke-width="4" stroke-dasharray="2 2.71"/><circle cy="-2" r="7" stroke="#c3c5cd" stroke-width="2" fill="none"/><circle cy="-2" r="4" fill="#c3c5cd"/>';
  },'Save Proj');
  key(289,335,43,42,()=>{
    if(dn){
      icon('M0 4V-8M-4 2-8-2M4 2 8-2');
      for(const [x,y] of [[0,-10],[-8,-4],[8,-4],[0,6]])s+=`<circle cx="${x}" cy="${y}" r="2.4" stroke="#c3c5cd" stroke-width="1.5" fill="#28292b"/>`;
    }else icon('M-9 -7v9M-4 -11V7M0 -6V2M4 -11V7M9 -7V2',light,2.2);
  },dn?'Unison':'Samples');
  key(350,335,43,42,()=>icon('M-8 5q-3 0-1-4l7-11q2-3 4 0L9 1q2 4-2 4ZM0 0 11-8'),'Tap Tempo');
  key(176,395,66,42,()=>icon('M-9-2a9 9 0 1 0 18 0a9 9 0 1 0-18 0','#f5827b',2.2),'Copy');
  key(256,395,66,42,()=>icon('M-6-11q0-2 2-1l13 8q3 2 0 4L-4 8q-2 1-2-1Z','#a5e9b7',2.2),'Clear');
  key(335,395,66,42,()=>icon('M-5-10H5Q8-10 8-7V3Q8 6 5 6H-5Q-8 6-8 3V-7Q-8-10-5-10Z',white,2.4),'Paste');
  ['TRIG',dn?'SYN':'SRC','FLTR','AMP','FX','MOD'].forEach((t,i)=>
    key(444+i*60,297,42,42,t,['Quantize','Machine','Setup','Sequencer','Send FX','Mixer'][i],i===1?'#f5fdff':light));
  key(444,365,42,42,'YES','Save');
  key(444,425,42,42,'NO','Reload');
  key(565,365,42,42,()=>icon('M-8 5 0-11 8 5'),'Trig Mode');
  key(565,425,42,42,()=>icon('M-8-10 0 6 8-10'),'Trig Mode');
  key(505,425,42,42,()=>icon('M7-10-9-2 7 6'),'µTime−',light,'key',light);
  key(625,425,42,42,()=>icon('M-7-10 9-2-7 6'),'µTime+',light,'key',light);
  if(!dn){icon('M594 363l2-3 2 3m-4 4 2 3 2-3',white,1.3);txt(630,369,'KB Octave',white,10);}
  key(734,425,66,42,'PAGE');
  s+='<text x="734" y="459" font-size="10.5" fill="'+light+'">Fill/<tspan fill="'+accent+'">Setup</tspan></text>';
  for(let i=0;i<8;i++){
    const x=700+i%4*22,y=358+Math.floor(i/4)*22;
    s+=`<circle cx="${x}" cy="${y}" r="6.8" fill="#161619"/><circle cx="${x}" cy="${y}" r="5.4" fill="${i?'#a6684a':'#ff4b39'}"/><circle cx="${x-1}" cy="${y-2}" r="2.2" fill="${i?'#d59d79':'#ffe3a1'}"/>`;
  }
  for(let i=0;i<16;i++){
    const x=dn?165+i%8*60.5:176+i%8*79.5, y=508+Math.floor(i/8)*85, w=dn?43:68;
    key(x,y,w,69,()=>{
      const ink=i?'#d6d8df':'#ff6863';
      if(i%4===0) s+=`<rect x="${9-w/2}" y="-27" width="${w-18}" height="50" rx="2" stroke="${ink}" opacity=".65" stroke-width="1.7" fill="none"/>`;
      txt(0,1,i+1,ink,dn?17:20,400);
      icon('M-7 7H7',ink,3);
    });
  }
  const mid=dn?377:454;
  s+='<text x="'+mid+'" y="555" font-size="10.5" fill="'+white+'">Track/<tspan fill="'+accent+'">Mute</tspan></text>';
  for(const [x,sign] of [[dn?156:166,1],[dn?598:742,-1]])
    s+=`<path d="M${x} 547v7m0-3h${sign*18}" fill="none" stroke="#bbb" stroke-dasharray="1 2"/>`;
  if(dn){
    key(667,508,43,42,()=>{icon('M-7 5V-6L8-11V0M0-8V3'); for (const [x,y] of [[-9,5],[-2,3],[6,0]]) s+='<ellipse cx="'+x+'" cy="'+y+'" rx="3" ry="2.5" fill="#c3c5cd"/>';},'Arpeggiator');
    key(746,508,43,42,()=>icon('M-6-2H6M0-8V4'),'Transpose+');
    key(667,593,43,42,()=>{icon('M2-12v8');for(const y of [-4,1,6])s+='<circle cy="'+y+'" r="2.2" fill="#c3c5cd"/>';},'Note Edit',light,'key',light);
    key(746,593,43,42,()=>icon('M-6-2H6'),'Transpose−');
  }
  return s+'</svg>\n';
}
for(const [id,dn] of [['DT2',false],['DN2',true]]) writeFileSync('src/images/'+id+'.svg',panel(dn));
