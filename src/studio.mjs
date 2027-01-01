// One instanced mesh for every part. Each ring follows a rounded rectangle.
// Setting the radius to half the width turns it into an encoder or screw.
function profile() {
  const data = [],
    indices = [];
  const point = (i, level) => {
    const j = i % 24,
      q = Math.floor(j / 6);
    const angle = ((q + (j % 6) / 5) * Math.PI) / 2;
    data.push(q === 0 || q === 3 ? 1 : -1, q < 2 ? 1 : -1, Math.cos(angle), Math.sin(angle), level);
  };
  for (let i = 0; i < 24; i++) {
    for (let k = 0; k < 8; k++) point(i, k);
    for (let k = 0; k < 7; k++) {
      const a = i * 8 + k,
        b = ((i + 1) % 24) * 8 + k;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { vertices: new Float32Array(data), indices: new Uint16Array(indices) };
}

// Local coordinates use panel pixels. The CPU projects part centres, the
// vertex shader projects each bevel relative to that centre.
const vertex = `#version 300 es
layout(location=0) in vec4 corner;
layout(location=1) in float ring;
layout(location=2) in vec4 placement;
layout(location=3) in vec4 dimensions;
layout(location=4) in vec4 rotation;
layout(location=5) in vec4 tile;
layout(location=6) in float dock;
uniform vec2 viewport;
out vec3 normal;
out float layer, farSide;
out vec2 uv, local;
flat out vec4 material;
void main(){
 vec3 c=cos(rotation.xyz),s=sin(rotation.xyz);
 mat3 basis=mat3(c.z,s.z,0.,-s.z,c.z,0.,0.,0.,1.)*
  mat3(c.y,0.,-s.y,0.,1.,0.,s.y,0.,c.y)*
  mat3(1.,0.,0.,0.,c.x,s.x,0.,-s.x,c.x);
 vec2 halfSize=dimensions.xy*.5;
 float bevel=min(3.,dimensions.w*.28);
 bool top=ring<2., bottom=ring>3.;
 vec2 xy=corner.xy*(halfSize-dimensions.w)+corner.zw*(dimensions.w-(top||bottom?bevel:0.));
 if(ring==0.||ring==7.)xy=vec2(0.);
 float z=top?0.:bottom?-dimensions.z:ring==2.?-bevel:bevel-dimensions.z;
 // Recess the underside into a narrow shaft with a flat end.
 bool screw=rotation.w==4.;
 if(screw && ring>=3.)z=-4.;
 float stem=screw?.48:rotation.w==1.?.32:rotation.w==2.?.45:0.;
 if(ring>=5.){
   xy*=stem;
   if(ring>=6.)z-=stem>0.?(screw?dimensions.z:11.):0.;
 }
 layer=ring;
 farSide=smoothstep(15.,205.,-placement.z);
 normal=basis*(top?vec3(0.,0.,1.):bottom && (ring<5.||ring>6.||stem==0.)?vec3(0.,0.,-1.):vec3(corner.zw,0.));
 local=xy/halfSize;
 uv=(tile.xy+xy)/vec2(2424.,1320.);
 material=vec4(rotation.w,tile.zw,dock);
 vec3 p=basis*vec3(xy,z)*placement.w;
 float perspective=1.-p.z/850.;
 gl_Position=vec4((placement.xy*perspective+p.xy)*vec2(2.,-2.)/viewport,
  -(placement.z+p.z)/900.*perspective,perspective);
}`;

const fragment = `#version 300 es
precision highp float;
in vec3 normal;
in float layer, farSide;
in vec2 uv, local;
flat in vec4 material;
uniform sampler2D atlas, greenAtlas;
uniform float greenBlend;
uniform vec3 lights[2];
out vec4 color;
void main(){
 vec3 n=normalize(normal);
 float m=material.x;
 bool metal=m==4., glass=m==3.;
 vec3 accent=material.y<.5?lights[0]:lights[1];
 vec3 ink=mix(texture(atlas,uv,farSide*.95).rgb,
  texture(greenAtlas,uv*vec2(1.5,1.),farSide*.95).rgb,greenBlend);
 vec3 seatedInk=texture(atlas,uv+vec2((2.-material.y)/3.,0.)).rgb;
 float facing=abs(n.z);

 vec3 base=vec3(.105,.107,.117);
 float cap=1.-smoothstep(1.,1.45,layer);
 if(metal){
   base=vec3(.34,.33,.32);
   if(layer>5.)base*=.76+.2*sin(layer*28.);
   if(min(abs(local.x),abs(local.y))<.11 && length(local)<.55)base*=.18;
 }else if(cap>.5){
   base=ink;
   if(glass)base=mix(base,accent*(.22+ink.g*1.3),material.z);
   if(m==2. && local.y>.40 && local.y<.51 && abs(local.x)<.33)base+=accent*material.z;
 }else{
   vec2 a=abs(local);
   if(m==1.)base+=.045*cos(atan(local.y,local.x)*32.);
   if(layer>5. && m==1.)base=vec3(.5,.42,.3);
   if(max(a.x,a.y)<.43)base*=.6;
   if(glass && a.y>.68 && a.y<.88 && fract(a.x*16.)<.56)base=vec3(.8,.59,.24);
 }
 float key=max(0.,dot(n,vec3(-.45,-.68,.58)));
 float soft=pow(max(0.,dot(n,vec3(-.33,-.56,.757))),metal?34.:18.);
 float strip=pow(max(0.,dot(n,vec3(.71,-.19,.678))),glass?55.:32.);
 float edge=pow(1.-facing,2.);
 vec3 lit=base*(.64+.62*key)+vec3(.96,.98,1.)*(soft*(metal?.86:.24)+strip*(glass?.66:.29));
 lit+=edge*(vec3(.16,.18,.22)+accent*.23*material.z);
 lit=mix(lit,vec3(.058,.064,.074),farSide*.36);
 lit=mix(lit,seatedInk,material.w*cap);
 if(m==2. && local.y>.40 && local.y<.51 && abs(local.x)<.33)lit+=accent*material.z*.4;
 color=vec4(lit,1.);
}`;

// Return null on unsupported devices. A context loss also switches to the
// canvas renderer without touching the worker or its progress state.
export function studio(model) {
  const surface = document.createElement('canvas');
  const gl = surface.getContext('webgl2', { antialias: true, alpha: true });
  if (!gl) return null;
  const release = () => gl.getExtension('WEBGL_lose_context')?.loseContext();
  try {
    const program = gl.createProgram();
    for (const [type, code] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    // The theme colours light the LEDs.
    const lights = model.lights.flatMap(hex => hex.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255));
    gl.uniform3fv(gl.getUniformLocation(program, 'lights[0]'), lights);
    const viewport = gl.getUniformLocation(program, 'viewport');
    const greenBlend = gl.getUniformLocation(program, 'greenBlend');
    const sheet = document.createElement('canvas');
    sheet.width = 2424;
    sheet.height = 1320;
    const paint = sheet.getContext('2d');
    const greenSheet = document.createElement('canvas');
    greenSheet.width = 1616;
    greenSheet.height = 1320;
    const greenPaint = greenSheet.getContext('2d');
    paint.drawImage(model.dockFace, 1616, 0);
    paint.drawImage(model.dockFace, 1616, 660);
    const faces = new Set();
    for (const part of model.parts) {
      if (!faces.has(part.face)) {
        paint.drawImage(part.face, 808 * part.side, part.kind === 'case' ? 660 : 0);
        greenPaint.drawImage(part.greenFace, 808 * part.side, part.kind === 'case' ? 660 : 0);
        faces.add(part.face);
      }
    }
    for (const [unit, name, image] of [[0, 'atlas', sheet], [1, 'greenAtlas', greenSheet]]) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
    }
    const { vertices, indices } = profile();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    const data = new Float32Array(model.parts.length * 17);
    for (const [values, attrs, dynamic] of [
      [vertices, [4, 1], false],
      [data, [4, 4, 4, 4, 1], true],
    ]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, values, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      attrs.forEach((count, i) => {
        const loc = dynamic ? 2 + i : i;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, count, gl.FLOAT, false, dynamic ? 68 : 20, i * 16);
        gl.vertexAttribDivisor(loc, dynamic ? 1 : 0);
      });
    }
    gl.enable(gl.DEPTH_TEST);

    return {
      release,
      draw(ctx, w, h, ratio, shadow, blend) {
        if (gl.isContextLost()) return false;
        const width = Math.round(w * ratio),
          height = Math.round(h * ratio);
        if (surface.width !== width || surface.height !== height) {
          surface.width = width;
          surface.height = height;
          gl.viewport(0, 0, width, height);
          gl.uniform2f(viewport, w, h);
        }
        let i = 0;
        for (const p of model.parts) {
          if (p.size < 0.012) continue;
          data[i++] = p.cx;
          data[i++] = p.cy;
          data[i++] = p.z;
          data[i++] = p.size;
          data[i++] = p.w;
          data[i++] = p.h;
          data[i++] = p.depth;
          data[i++] = p.radius * p.edge;
          data[i++] = p.tilt;
          data[i++] = p.yaw;
          data[i++] = p.roll;
          data[i++] = p.material;
          data[i++] = p.x + 808 * p.side;
          data[i++] = p.y + (p.kind === 'case' ? 660 : 0);
          data[i++] = p.side;
          data[i++] = p.flash;
          data[i++] = p.dock;
        }
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1f(greenBlend, blend);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, i);
        gl.drawElementsInstanced(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0, i / 17);
        ctx.save();
        if (shadow > 0.05) {
          ctx.shadowColor = 'rgba(0,0,0,' + shadow * 0.72 + ')';
          ctx.shadowOffsetY = ratio * 9;
          ctx.shadowBlur = ratio * 12;
        }
        ctx.drawImage(surface, -w / 2, -h / 2, w, h);
        ctx.restore();
        return true;
      },
    };
  } catch {
    release();
    return null;
  }
}
