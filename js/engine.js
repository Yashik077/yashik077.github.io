/* The renderer: 4,096 rounded blocks on a wet floor under a changing sky.
 * Plain WebGL2, no libraries.
 *
 * Per frame: shadow map -> mirrored blocks (floor reflection) -> main pass
 * (sky, floor, blocks; multisampled) -> ambient occlusion -> composite.
 *
 * Scenes never touch WebGL. They write where each block should be into the
 * target arrays (tp, tq, ts, tc, tg) and the engine moves the blocks there. */
'use strict';

const N = 4096;

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/* sRGB byte -> linear light */
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const hex = (h) => [LIN[parseInt(h.slice(1, 3), 16)], LIN[parseInt(h.slice(3, 5), 16)], LIN[parseInt(h.slice(5, 7), 16)]];

/* Small deterministic random generator, so layouts are the same every visit. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ GLSL */

const SKY = `
uniform vec3 uTop,uMid,uHor,uGlow,uCloud,uSun,uGlowDir;
uniform float uTime,uStars,uClouds;uniform sampler2D uNoise;
vec3 skyGrad(vec3 d){
  float y=max(d.y,0.);
  vec3 c=mix(uHor,uMid,smoothstep(0.,.2,y));
  c=mix(c,uTop,smoothstep(.12,.6,y));
  float az=max(dot(normalize(d.xz+1e-5),normalize(uGlowDir.xz+1e-5)),0.);
  c+=uGlow*(pow(az,7.)*exp(-y*9.)*.75+pow(max(dot(d,uGlowDir),0.),90.)*.55);
  return c;}
vec3 sky(vec3 d){
  vec3 c=skyGrad(d);
  if(d.y>0.){
    vec2 q=d.xz/(d.y+.16)*vec2(.021,.058)+vec2(uTime*.0002,.13);
    float n=texture(uNoise,q).b*.62+texture(uNoise,q*2.7+.37).b*.38;
    float k=smoothstep(.40,.66,n)*uClouds*smoothstep(.01,.16,d.y);
    float lit=smoothstep(.40,.53,n)*(1.-smoothstep(.53,.68,n));
    c=mix(c,uCloud+uGlow*lit*.30,k*.72);
  }
  return c;}
vec3 tone(vec3 c){c=max(c,0.);c=c/pow(1.+c*c*c,vec3(1./3.));return pow(c,vec3(1./2.2));}
`;

const SHADOW = `
uniform highp sampler2DShadow uShadow;uniform mat4 uSVP;uniform float uSoft;
float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
float shadow(vec3 w,vec3 n){
  if(uSoft<=0.)return 1.;
  vec3 c=(uSVP*vec4(w+n*.22,1.)).xyz*.5+.5;
  if(c.x<.003||c.y<.003||c.x>.997||c.y>.997||c.z>1.)return 1.;
  float a=ign(gl_FragCoord.xy)*6.2832,s=0.;
  for(int i=0;i<TAPS;i++){float r=sqrt((float(i)+.5)/float(TAPS))*uSoft,t=a+float(i)*2.39996;
    s+=texture(uShadow,vec3(c.xy+vec2(cos(t),sin(t))*r,c.z-.0006));}
  return s/float(TAPS);}
`;

const BLOCK_VS = `
layout(location=0) in vec3 aSign;layout(location=1) in vec3 aN;
layout(location=2) in vec4 iPos;layout(location=3) in vec4 iQuat;
layout(location=4) in vec4 iScale;layout(location=5) in vec4 iCol;
uniform mat4 uVP;uniform float uFlip;uniform vec3 uGrow;
out vec3 vW,vN,vC;out float vG,vAO;
vec3 rot(vec4 q,vec3 v){return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
void main(){
  vec3 h=iScale.xyz*.5;float r=min(.1,.42*min(h.x,min(h.y,h.z)));
  vec3 l=aSign*(h-r)+aN*r;
  vW=iPos.xyz+rot(iQuat,l);vN=rot(iQuat,aN);vC=iCol.rgb;vG=iPos.w;
  float len=dot(iScale.xyz,uGrow);
  float up=dot(l,uGrow)/max(len*.5,.001)*.5+.5;
  vAO=mix(1.,mix(.42,1.,up*up),smoothstep(1.1,3.,len)*(1.-abs(dot(aN,uGrow))));
  gl_Position=uVP*vec4(vW.x,vW.y*uFlip,vW.z,1.);
}`;

const BLOCK_FS = SKY + SHADOW + `
in vec3 vW,vN,vC;in float vG,vAO;out vec4 o;
uniform vec3 uCam,uSunCol,uAmb,uGnd;uniform float uFlat,uFog,uFlip,uSheen;
void main(){
  vec3 n=normalize(vN),v=normalize(uCam-vec3(vW.x,vW.y*uFlip,vW.z));v.y*=uFlip;
  float sh=shadow(vW,n),nl=max(dot(n,uSun),0.);
  float low=mix(.62,1.,smoothstep(0.,5.,vW.y));
  vec3 amb=mix(uGnd,uAmb,n.y*.5+.5)*low+uGlow*.30*max(dot(n,uGlowDir),0.);
  vec3 c=vC*mix(uSunCol*nl*sh+amb*vAO,vec3(1.02)*mix(.86,1.,sh*nl+.4),uFlat);
  vec3 hv=normalize(v+uSun);
  c+=uSunCol*pow(max(dot(n,hv),0.),42.)*.22*sh*uSheen;
  float fr=.03+.6*pow(1.-max(dot(n,v),0.),5.);
  c+=skyGrad(reflect(-v,n))*fr*.32*vAO*uSheen;
  c=mix(c,vC*1.55+.06,clamp(vG,0.,1.));
  float f=1.-exp(-length(uCam-vW)*uFog);
  c=mix(c,skyGrad(normalize(vec3(vW.x-uCam.x,0.,vW.z-uCam.z))),f);
  o=vec4(tone(c),uFlip<0.?exp(-max(vW.y,0.)*.012):clamp(vG,0.,1.));
}`;

const FLOOR_VS = `
layout(location=0) in vec2 aP;uniform mat4 uVP;out vec3 vW;
void main(){vW=vec3(aP.x*2600.,0.,aP.y*2600.);gl_Position=uVP*vec4(vW,1.);}`;

const FLOOR_FS = SKY + SHADOW + `
in vec3 vW;out vec4 o;
uniform vec3 uCam,uSunCol,uAmb,uSand;uniform vec2 uRes;uniform sampler2D uRefl;uniform float uWet;
void main(){
  vec3 v=uCam-vW;float dist=length(v);v/=dist;
  float far=exp(-dist*.004);
  vec4 n1=texture(uNoise,vW.xz*vec2(.0034,.0088)+vec2(.0,uTime*.0011)),n2=texture(uNoise,vW.xz*vec2(.0111,.0270)+vec2(uTime*.0016,.4));
  vec3 n=normalize(vec3((n1.r+n2.r*.5-.75)*.16*far,1.,(n1.g+n2.g*.5-.75)*.26*far));
  float pud=smoothstep(.36,.62,n1.b);
  float sh=shadow(vW,vec3(0,1,0));
  vec3 sand=uSand*(.90+.20*n2.a);
  vec3 base=sand*(uSunCol*max(uSun.y,0.)*sh+uAmb*.9);
  float fr=.03+.97*pow(1.-max(v.y,0.),4.);
  float wet=clamp(fr*mix(.72,1.,pud)*uWet+pud*.05*uWet,0.,.96);
  vec2 uv=gl_FragCoord.xy/uRes+n.xz*vec2(.30,.42);
  vec4 b=vec4(0.);float jit=ign(gl_FragCoord.xy);
  for(int i=0;i<4;i++){float k=(float(i)+jit)/4.;
    b+=textureLod(uRefl,uv+vec2(0.,-(k-.2)*.018*far),1.2+k*1.4);}
  b/=4.;
  vec3 r=reflect(-v,n);r.y=abs(r.y);
  vec3 sk=tone(sky(normalize(r)));
  vec3 rc=b.a>.004?mix(sk,b.rgb/b.a,min(b.a*1.02,1.)):sk;
  vec3 c=mix(tone(base),rc,wet);
  vec3 hz=tone(skyGrad(normalize(vec3(-v.x,0.,-v.z))));
  c=mix(hz,c,exp(-dist*dist*.0000022));
  o=vec4(c,0.);
}`;

const FULL_VS = `const vec2 P[3]=vec2[3](vec2(-1,-1),vec2(3,-1),vec2(-1,3));
out vec2 vUV;void main(){vUV=P[gl_VertexID]*.5+.5;gl_Position=vec4(P[gl_VertexID],1.,1.);}`;

const SKY_FS = SKY + `
in vec2 vUV;out vec4 o;uniform vec3 uF,uR,uU;uniform vec2 uOff;
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
void main(){vec2 q=vUV*2.-1.-uOff;vec3 d=normalize(uF+uR*q.x+uU*q.y);
  vec3 c=sky(d);
  if(uStars>0.){vec2 g=vec2(atan(d.x,-d.z),d.y)*62.,id=floor(g);float r=h21(id);
    vec2 at=vec2(.25)+.5*vec2(h21(id+7.),h21(id+19.));
    c+=smoothstep(.93,1.,r)*uStars*smoothstep(.02,.22,d.y)*smoothstep(.09,.0,length(fract(g)-at))*(.65+.35*sin(uTime*1.3+r*900.));}
  o=vec4(tone(c),0.);}`;

const AO_FS = `
in vec2 vUV;out vec4 o;uniform sampler2D uDepth;uniform vec4 uProj;uniform vec2 uOff,uPx;uniform float uRad,uFar;
float lin(float z){return uProj.z/(z*2.-1.+uProj.w);}
vec3 pos(vec2 uv){float z=lin(textureLod(uDepth,uv,0.).r);return vec3((uv*2.-1.-uOff)*uProj.xy*z,z);}
void main(){
  float d=textureLod(uDepth,vUV,0.).r;if(d>.99999){o=vec4(1.);return;}
  vec3 p=pos(vUV);float fade=smoothstep(uFar,uFar*.6,p.z);if(fade<=0.){o=vec4(1.);return;}
  vec3 dx1=pos(vUV+vec2(uPx.x,0.))-p,dx2=p-pos(vUV-vec2(uPx.x,0.));
  vec3 dy1=pos(vUV+vec2(0.,uPx.y))-p,dy2=p-pos(vUV-vec2(0.,uPx.y));
  vec3 dx=abs(dx1.z)<abs(dx2.z)?dx1:dx2,dy=abs(dy1.z)<abs(dy2.z)?dy1:dy2;
  vec3 n=normalize(cross(dy,dx));if(n.z>0.)n=-n;
  float a=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))))*6.2832,s=0.;
  vec2 rad=uRad/(p.z*uProj.xy)*.5;
  for(int i=0;i<8;i++){float r=(float(i)+.6)/8.;float t=a+float(i)*2.39996;
    vec3 q=pos(vUV+vec2(cos(t),sin(t))*rad*r)-p;float l=dot(q,q);
    s+=max(dot(q,n)-.10,0.)/(l+.35)*smoothstep(uRad*uRad*1.6,0.,l);}
  o=vec4(clamp(1.-s*.45*fade,0.,1.));
}`;

const POST_FS = `
in vec2 vUV;out vec4 o;uniform sampler2D uCol,uAO,uBloom;uniform vec2 uPx;uniform float uAOk,uTime;
float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
void main(){
  vec3 c=textureLod(uCol,vUV,0.).rgb;
  if(uAOk>0.){float a=0.;for(int i=0;i<4;i++)a+=textureLod(uAO,vUV+(vec2(i&1,i>>1)*2.-1.)*uPx,0.).r;
    c*=mix(1.,a/4.,uAOk);}
  vec3 b=textureLod(uBloom,vUV,2.).rgb*.5+textureLod(uBloom,vUV,3.5).rgb*.7+textureLod(uBloom,vUV,5.).rgb*.7;
  c=1.-(1.-c)*(1.-min(b,1.));
  c+=(ign(gl_FragCoord.xy+fract(uTime)*61.)-.5)/160.;
  o=vec4(c,1.);
}`;

const BLOOM_FS = `in vec2 vUV;out vec4 o;uniform sampler2D uCol;uniform vec2 uPx;
void main(){vec3 s=vec3(0.);for(int i=0;i<4;i++){vec4 c=textureLod(uCol,vUV+(vec2(i&1,i>>1)*2.-1.)*uPx,0.);s+=c.rgb*c.a;}o=vec4(s*.25,1.);}`;

const DEPTH_FS = `out vec4 o;void main(){o=vec4(1.);}`;

/* ---------------------------------------------------------------- engine */

class Engine {
  constructor(canvas, { reduced = false } = {}) {
    this.canvas = canvas;
    this.reduced = reduced;
    this.mobile = Math.min(screen.width, screen.height) < 600;
    const f = (k) => new Float32Array(N * k);
    // current state, targets, velocity
    this.p = f(3); this.q = f(4); this.s = f(3); this.c = f(3); this.g = f(1);
    this.tp = f(3); this.tq = f(4); this.ts = f(3); this.tc = f(3); this.tg = f(1);
    this.v = f(3);
    this.spin = f(1); this.axis = f(3); this.wait = f(1); this.h = f(1);
    this.data = f(16); this.sorted = f(16);
    this.depth = f(1); this.keys = new Uint16Array(N); this.buckets = new Uint32Array(513);
    const r = rng(11);
    for (let i = 0; i < N; i++) {
      this.h[i] = r();
      const a = r() * 6.283, z = r() * 2 - 1, k = Math.sqrt(1 - z * z);
      this.axis.set([k * Math.cos(a), z, k * Math.sin(a)], i * 3);
      this.q[i * 4 + 3] = this.tq[i * 4 + 3] = 1;
    }
    this.time = 0;
    this.scale = 1;              // dynamic resolution
    this.slow = 0; this.ms = 12; this.frames = 0;
    this.cam = { yaw: 0, pitch: 0.2, x: 0, y: 20, z: 0, w: 70, h: 70, dist: 200, ox: 0, oy: 0 };
    this.camT = { ...this.cam };
    this.look = { flat: 0, wet: 1, fog: 0.0006, shadowR: 62, grow: [0, 1, 0] };
    this.orbit = [0, 0]; this.orbitT = [0, 0];
    this.pal = null;
    this.ok = this.init();
    if (!this.ok) return;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ok = false; });
    canvas.addEventListener('webglcontextrestored', () => { this.ok = this.init(); });
  }

  init() {
    const gl = this.gl = this.canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) return false;
    const taps = this.mobile ? 5 : 8;
    const prog = (vs, fs) => {
      const p = gl.createProgram();
      for (const [t, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(t);
        gl.shaderSource(s, `#version 300 es\nprecision highp float;precision highp int;\n#define TAPS ${taps}\n${src}`);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const a = gl.getActiveUniform(p, i); u[a.name] = [gl.getUniformLocation(p, a.name), a.type];
      }
      return { p, u };
    };
    this.pr = {
      block: prog(BLOCK_VS, BLOCK_FS), depth: prog(BLOCK_VS, DEPTH_FS), floor: prog(FLOOR_VS, FLOOR_FS),
      sky: prog(FULL_VS, SKY_FS), ao: prog(FULL_VS, AO_FS), post: prog(FULL_VS, POST_FS), bloom: prog(FULL_VS, BLOOM_FS),
    };
    this.mesh();
    this.noiseTex = this.noise(256);
    this.shadowSize = this.mobile ? 1024 : 2048;
    this.shadowTex = this.tex(this.shadowSize, this.shadowSize, gl.DEPTH_COMPONENT24, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    this.shadowFB = this.fbo(null, this.shadowTex);
    this.size = '';
    return true;
  }

  /* A cube whose edges are rounded by a fixed radius whatever its size:
   * each corner has three vertices, one per face, joined by bevel strips. */
  mesh() {
    const gl = this.gl, vert = [], idx = [];
    const S = (c) => [c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1];
    for (let c = 0; c < 8; c++) for (let a = 0; a < 3; a++) { const s = S(c), n = [0, 0, 0]; n[a] = s[a]; vert.push(...s, ...n); }
    const V = (i) => { const o = i * 6; return [0, 1, 2].map((k) => vert[o + k] + vert[o + 3 + k] * 0.4); };
    const tri = (a, b, c) => {
      const [A, B, C] = [V(a), V(b), V(c)], u = B.map((x, i) => x - A[i]), w = C.map((x, i) => x - A[i]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const out = n[0] * (A[0] + B[0] + C[0]) + n[1] * (A[1] + B[1] + C[1]) + n[2] * (A[2] + B[2] + C[2]);
      idx.push(...(out > 0 ? [a, b, c] : [a, c, b]));
    };
    const id = (c, a) => c * 3 + a;
    for (let a = 0; a < 3; a++) {
      const A = 1 << a, B = 1 << ((a + 1) % 3), C = 1 << ((a + 2) % 3);
      for (const d of [0, A]) { tri(id(d, a), id(d | B, a), id(d | B | C, a)); tri(id(d, a), id(d | B | C, a), id(d | C, a)); }
      for (const e of [0, B, C, B | C]) {
        const b = (a + 1) % 3, c = (a + 2) % 3;
        tri(id(e, b), id(e | A, b), id(e | A, c)); tri(id(e, b), id(e | A, c), id(e, c));
      }
    }
    for (let c = 0; c < 8; c++) tri(id(c, 0), id(c, 1), id(c, 2));
    this.count = idx.length;
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vert), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    this.inst = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    for (let k = 0; k < 4; k++) {
      gl.enableVertexAttribArray(2 + k); gl.vertexAttribPointer(2 + k, 4, gl.FLOAT, false, 64, k * 16); gl.vertexAttribDivisor(2 + k, 1);
    }
    this.floorVAO = gl.createVertexArray(); gl.bindVertexArray(this.floorVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.nullVAO = gl.createVertexArray();
    gl.bindVertexArray(null);
  }

  /* Tiling value noise: slope in RG, height in B, fine grain in A. */
  noise(S) {
    const gl = this.gl, r = rng(99), layer = (f) => {
      const g = Float32Array.from({ length: f * f }, r), o = new Float32Array(S * S);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const u = x * f / S, v = y * f / S, i = u | 0, j = v | 0, a = u - i, b = v - j, sa = a * a * (3 - 2 * a), sb = b * b * (3 - 2 * b), i1 = (i + 1) % f, j1 = (j + 1) % f;
        o[y * S + x] = mix(mix(g[j * f + i], g[j * f + i1], sa), mix(g[j1 * f + i], g[j1 * f + i1], sa), sb);
      }
      return o;
    };
    const H = new Float32Array(S * S), F = new Float32Array(S * S);
    [[8, 0.5], [16, 0.25], [32, 0.13], [64, 0.07], [128, 0.05]].forEach(([f, w], k) => { const l = layer(f); for (let i = 0; i < S * S; i++) { H[i] += l[i] * w; if (k > 2) F[i] += l[i] * 0.5; } });
    const d = new Uint8Array(S * S * 4), w = S - 1;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x, h = H[i];
      d[i * 4] = clamp(128 + (h - H[y * S + ((x + 2) & w)]) * 760, 0, 255); d[i * 4 + 1] = clamp(128 + (h - H[((y + 2) & w) * S + x]) * 760, 0, 255);
      d[i * 4 + 2] = h * 255; d[i * 4 + 3] = F[i] * 255;
    }
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, d); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const ext = gl.getExtension('EXT_texture_filter_anisotropic'); if (ext) gl.texParameteri(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    return t;
  }

  tex(w, h, fmt, filter, levels = 1) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, levels, fmt, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  fbo(color, depth) {
    const gl = this.gl, f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    if (color) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    else { gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); }
    if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    return f;
  }

  resize() {
    const gl = this.gl, c = this.canvas;
    const cap = this.mobile ? 1.6 : 1.75;
    const area = c.clientWidth * c.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, cap, Math.sqrt(2.3e6 / area)) * this.scale;
    const w = Math.max(2, Math.round(c.clientWidth * dpr)), h = Math.max(2, Math.round(c.clientHeight * dpr));
    const key = `${w}x${h}`;
    if (key === this.size) return;
    this.size = key; c.width = this.w = w; c.height = this.hh = h;
    for (const t of this.trash || []) t();
    const trash = this.trash = [];
    const keepT = (t) => (trash.push(() => gl.deleteTexture(t)), t);
    const keepF = (f) => (trash.push(() => gl.deleteFramebuffer(f)), f);
    const rb = (fmt) => {
      const r = gl.createRenderbuffer(); trash.push(() => gl.deleteRenderbuffer(r));
      gl.bindRenderbuffer(gl.RENDERBUFFER, r);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, Math.min(4, gl.getParameter(gl.MAX_SAMPLES)), fmt, w, h);
      return r;
    };
    this.msFB = keepF(gl.createFramebuffer());
    const cr = rb(gl.RGBA8), dr = rb(gl.DEPTH_COMPONENT24);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFB);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, cr);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, dr);
    this.colTex = keepT(this.tex(w, h, gl.RGBA8, gl.LINEAR));
    this.depTex = keepT(this.tex(w, h, gl.DEPTH_COMPONENT24, gl.NEAREST));
    this.resFB = keepF(this.fbo(this.colTex, this.depTex));
    const lv = (a, b) => 1 + Math.floor(Math.log2(Math.max(a, b)));
    this.rw = Math.max(1, w >> 1); this.rh = Math.max(1, h >> 1);
    this.refTex = keepT(this.tex(this.rw, this.rh, gl.RGBA8, gl.LINEAR, lv(this.rw, this.rh)));
    this.refDep = keepT(this.tex(this.rw, this.rh, gl.DEPTH_COMPONENT24, gl.NEAREST));
    this.refFB = keepF(this.fbo(this.refTex, this.refDep));
    this.aoTex = keepT(this.tex(this.rw, this.rh, gl.RGBA8, gl.LINEAR));
    this.aoFB = keepF(this.fbo(this.aoTex));
    this.bw = Math.max(1, w >> 2); this.bh = Math.max(1, h >> 2);
    this.blTex = keepT(this.tex(this.bw, this.bh, gl.RGBA8, gl.LINEAR, Math.min(6, lv(this.bw, this.bh))));
    this.blFB = keepF(this.fbo(this.blTex));
  }

  set(pr, vals) {
    const gl = this.gl;
    for (const k in vals) {
      const u = pr.u[k]; if (!u) continue;
      const [loc, type] = u, v = vals[k];
      if (type === gl.FLOAT) gl.uniform1f(loc, v);
      else if (type === gl.FLOAT_VEC2) gl.uniform2fv(loc, v);
      else if (type === gl.FLOAT_VEC3) gl.uniform3fv(loc, v);
      else if (type === gl.FLOAT_VEC4) gl.uniform4fv(loc, v);
      else if (type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(loc, false, v);
      else gl.uniform1i(loc, v);
    }
  }

  /* ---- block targets ---- */

  put(i, x, y, z, sx, sy, sz, r, g, b, glow = 0) {
    const a = i * 3;
    this.tp[a] = x; this.tp[a + 1] = y; this.tp[a + 2] = z;
    this.ts[a] = sx; this.ts[a + 1] = sy; this.ts[a + 2] = sz;
    this.tc[a] = r; this.tc[a + 1] = g; this.tc[a + 2] = b;
    this.tg[i] = glow;
  }

  upright() { this.tq.fill(0); for (let i = 0; i < N; i++) this.tq[i * 4 + 3] = 1; }

  /* Let every block leave for its new target. order(i) in 0..1 staggers them. */
  launch(order, { spread = 0.7, lift = 14, tumble = true } = {}) {
    if (this.reduced) { this.snap(); return; }
    for (let i = 0; i < N; i++) {
      this.wait[i] = order(i) * spread + this.h[i] * 0.18;
      this.v[i * 3 + 1] = lift * (0.4 + this.h[i]);
      this.spin[i] = tumble ? (this.h[(i * 7) & 4095] > 0.5 ? 6.2832 : -6.2832) : 0;
    }
  }

  snap() {
    this.p.set(this.tp); this.q.set(this.tq); this.s.set(this.ts); this.c.set(this.tc); this.g.set(this.tg);
    this.v.fill(0); this.spin.fill(0); this.wait.fill(0);
  }

  step(dt) {
    const { p, q, s, c, g, tp, tq, ts, tc, tg, v, spin, axis, wait, h, data } = this;
    const instant = this.reduced;
    const kc = instant ? 1 : 1 - Math.exp(-dt * 7), ks = instant ? 1 : 1 - Math.exp(-dt * 9);
    for (let i = 0; i < N; i++) {
      const a = i * 3, b = i * 4, o = i * 16;
      if (wait[i] > 0) { wait[i] -= dt; } else {
        if (instant) { p[a] = tp[a]; p[a + 1] = tp[a + 1]; p[a + 2] = tp[a + 2]; } else {
          const w = 2 / (0.26 + h[i] * 0.2), x = w * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
          for (let k = 0; k < 3; k++) {
            const d = p[a + k] - tp[a + k], t = (v[a + k] + w * d) * dt;
            v[a + k] = (v[a + k] - w * t) * e; p[a + k] = tp[a + k] + (d + t) * e;
          }
          spin[i] *= Math.exp(-dt * 3.4);
          if (spin[i] < 0.004 && spin[i] > -0.004) spin[i] = 0;
        }
        for (let k = 0; k < 3; k++) { s[a + k] += (ts[a + k] - s[a + k]) * ks; c[a + k] += (tc[a + k] - c[a + k]) * kc; }
        g[i] += (tg[i] - g[i]) * kc;
        let l = 0; const sg = q[b] * tq[b] + q[b + 1] * tq[b + 1] + q[b + 2] * tq[b + 2] + q[b + 3] * tq[b + 3] < 0 ? -1 : 1;
        for (let k = 0; k < 4; k++) { q[b + k] += (tq[b + k] * sg - q[b + k]) * ks; l += q[b + k] * q[b + k]; }
        l = 1 / Math.sqrt(l || 1); for (let k = 0; k < 4; k++) q[b + k] *= l;
      }
      let y = p[a + 1]; const hy = s[a + 1] * 0.5;
      if (y < hy * 0.98) y = hy * 0.98; // never through the floor
      data[o] = p[a]; data[o + 1] = y; data[o + 2] = p[a + 2]; data[o + 3] = g[i];
      if (spin[i] !== 0) {
        const t = spin[i] * 0.5, sn = Math.sin(t), cw = Math.cos(t);
        const ax = axis[a] * sn, ay = axis[a + 1] * sn, az = axis[a + 2] * sn, qx = q[b], qy = q[b + 1], qz = q[b + 2], qw = q[b + 3];
        data[o + 4] = qw * ax + qx * cw + qy * az - qz * ay;
        data[o + 5] = qw * ay - qx * az + qy * cw + qz * ax;
        data[o + 6] = qw * az + qx * ay - qy * ax + qz * cw;
        data[o + 7] = qw * cw - qx * ax - qy * ay - qz * az;
      } else { data[o + 4] = q[b]; data[o + 5] = q[b + 1]; data[o + 6] = q[b + 2]; data[o + 7] = q[b + 3]; }
      data[o + 8] = s[a]; data[o + 9] = s[a + 1]; data[o + 10] = s[a + 2];
      data[o + 12] = c[a]; data[o + 13] = c[a + 1]; data[o + 14] = c[a + 2];
    }
  }

  /* ---- camera ---- */

  updateCamera(dt) {
    const c = this.cam, t = this.camT, k = this.reduced || !this.frames ? 1 : 1 - Math.exp(-dt * 2.6);
    for (const f of ['yaw', 'pitch', 'x', 'y', 'z', 'w', 'h', 'ox', 'oy', 'fx', 'fy']) c[f] = mix(c[f] ?? t[f], t[f], k);
    for (let i = 0; i < 2; i++) this.orbit[i] = mix(this.orbit[i], this.orbitT[i], this.reduced ? 1 : 1 - Math.exp(-dt * 5));
    const asp = this.w / this.hh, tan = Math.tan(0.27), oy = c.oy + (this.lift || 0);
    const dist = Math.max(c.w / (2 * tan * asp * c.fx), c.h / (2 * tan * c.fy));
    const yaw = c.yaw + this.orbit[0], pitch = clamp(c.pitch + this.orbit[1], 0.02, 1.45);
    const cp = Math.cos(pitch), F = [-Math.sin(yaw) * cp, -Math.sin(pitch), -Math.cos(yaw) * cp];
    const E = [c.x - F[0] * dist, Math.max(1.5, c.y - F[1] * dist), c.z - F[2] * dist];
    const R = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
    const near = Math.max(1, dist * 0.12), far = 5200;
    const f = 1 / tan, A = (far + near) / (near - far), B = (2 * far * near) / (near - far);
    const V = [R[0], U[0], -F[0], 0, R[1], U[1], -F[1], 0, R[2], U[2], -F[2], 0,
      -(R[0] * E[0] + R[1] * E[1] + R[2] * E[2]), -(U[0] * E[0] + U[1] * E[1] + U[2] * E[2]), F[0] * E[0] + F[1] * E[1] + F[2] * E[2], 1];
    const P = [f / asp, 0, 0, 0, 0, f, 0, 0, -c.ox, -oy, A, -1, 0, 0, B, 0];
    this.view = { E, F, R: R.map((x) => x * tan * asp), U: U.map((x) => x * tan), off: [c.ox, oy], VP: mul(P, V), proj: [tan * asp, tan, B, A], dist };
  }

  /* World point -> CSS pixels (or null when behind the camera). */
  project(x, y, z) {
    const m = this.view.VP, w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w <= 0) return null;
    return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * this.canvas.clientWidth,
      (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5) * this.canvas.clientHeight];
  }

  ray(px, py) {
    const { E, F, R, U, off } = this.view;
    const x = px / this.canvas.clientWidth * 2 - 1 - off[0], y = 1 - py / this.canvas.clientHeight * 2 - off[1];
    const d = [0, 1, 2].map((i) => F[i] + R[i] * x + U[i] * y), l = Math.hypot(...d);
    return { o: E, d: d.map((v) => v / l) };
  }

  /* Index of the block under a screen point, or -1. */
  pick(px, py) {
    const { o, d } = this.ray(px, py), D = this.data;
    let best = Infinity, hit = -1;
    for (let i = 0; i < N; i++) {
      const k = i * 16;
      const x = o[0] - D[k], y = o[1] - D[k + 1], z = o[2] - D[k + 2];
      const qx = -D[k + 4], qy = -D[k + 5], qz = -D[k + 6], qw = D[k + 7];
      const lo = qrot(qx, qy, qz, qw, x, y, z), ld = qrot(qx, qy, qz, qw, d[0], d[1], d[2]);
      let t0 = 0, t1 = best;
      for (let a = 0; a < 3 && t0 <= t1; a++) {
        const h = D[k + 8 + a] * 0.5, inv = 1 / ld[a], n = (-h - lo[a]) * inv, f = (h - lo[a]) * inv;
        t0 = Math.max(t0, Math.min(n, f)); t1 = Math.min(t1, Math.max(n, f));
      }
      if (t0 <= t1 && t0 < best) { best = t0; hit = i; }
    }
    return hit;
  }

  /* Near blocks first, so the ones behind them are rejected before shading. */
  frontToBack(F) {
    const B = 512, D = this.data, out = this.sorted, key = this.keys, at = this.buckets.fill(0);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0, o = 0; i < N; i++, o += 16) { const d = this.depth[i] = F[0] * D[o] + F[1] * D[o + 1] + F[2] * D[o + 2]; if (d < lo) lo = d; if (d > hi) hi = d; }
    const k = (B - 1) / (hi - lo || 1);
    for (let i = 0; i < N; i++) { key[i] = (this.depth[i] - lo) * k; at[key[i] + 1]++; }
    for (let b = 1; b <= B; b++) at[b] += at[b - 1];
    for (let i = 0; i < N; i++) { const o = at[key[i]]++ * 16, a = i * 16; for (let j = 0; j < 15; j++) out[o + j] = D[a + j]; }
    return out;
  }

  /* ---- frame ---- */

  render(dt) {
    if (!this.ok || !this.pal) return;
    const gl = this.gl;
    this.resize();
    this.time += dt;
    this.step(dt);
    this.updateCamera(dt);
    this.frames++;
    const V = this.view, P = this.pal, L = this.look;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.frontToBack(V.F));

    // light view
    const S = norm(P.sun), r = L.shadowR, X = norm([S[2], 0, -S[0]]), Y = [S[1] * X[2] - S[2] * X[1], S[2] * X[0] - S[0] * X[2], S[0] * X[1] - S[1] * X[0]];
    const c = [this.camT.x, Math.min(this.camT.y, r), this.camT.z], d3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const SVP = [X[0] / r, Y[0] / r, -S[0] / 400, 0, X[1] / r, Y[1] / r, -S[1] / 400, 0, X[2] / r, Y[2] / r, -S[2] / 400, 0, -d3(X, c) / r, -d3(Y, c) / r, d3(S, c) / 400, 1];

    const env = {
      uTop: P.top, uMid: P.mid, uHor: P.hor, uGlow: P.glow, uCloud: P.cloud, uSun: S, uGlowDir: norm(P.glowDir), uSunCol: P.sunCol,
      uAmb: P.amb, uGnd: P.gnd, uSand: P.sand, uTime: this.reduced ? 40 : this.time + 40, uStars: P.stars, uClouds: P.clouds,
      uCam: V.E, uSVP: SVP, uSoft: L.shadow === false ? 0 : 0.10 / r, uShadow: 0, uRefl: 1, uFlat: L.flat, uFog: L.fog, uWet: L.wet, uGrow: L.grow, uSheen: L.sheen ?? 1, uNoise: 3,
      uF: V.F, uR: V.R, uU: V.U, uOff: V.off, uRes: [this.w, this.hh],
    };
    const blocks = () => { gl.bindVertexArray(this.vao); gl.drawElementsInstanced(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0, N); };
    const full = () => { gl.bindVertexArray(this.nullVAO); gl.drawArrays(gl.TRIANGLES, 0, 3); };
    const bind = (u, t) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); };

    gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);
    bind(0, null); bind(1, null); bind(2, null); bind(3, this.noiseTex);

    // 1. shadow map
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFB); gl.viewport(0, 0, this.shadowSize, this.shadowSize);
    gl.clear(gl.DEPTH_BUFFER_BIT); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
    gl.useProgram(this.pr.depth.p); this.set(this.pr.depth, { uVP: SVP, uFlip: 1, uGrow: L.grow }); blocks();
    gl.disable(gl.POLYGON_OFFSET_FILL);
    bind(0, this.shadowTex);

    // 2. reflection
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.refFB); gl.viewport(0, 0, this.rw, this.rh);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.pr.block.p); this.set(this.pr.block, { ...env, uVP: V.VP, uFlip: -1 });
    gl.frontFace(gl.CW); blocks(); gl.frontFace(gl.CCW);
    bind(1, this.refTex); gl.generateMipmap(gl.TEXTURE_2D);

    // 3. main pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFB); gl.viewport(0, 0, this.w, this.hh);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.set(this.pr.block, { uFlip: 1 }); blocks();
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.pr.floor.p); this.set(this.pr.floor, { ...env, uVP: V.VP });
    gl.bindVertexArray(this.floorVAO); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.depthMask(false);
    gl.useProgram(this.pr.sky.p); this.set(this.pr.sky, env); full();

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msFB); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.resFB);
    gl.depthMask(true);
    gl.blitFramebuffer(0, 0, this.w, this.hh, 0, 0, this.w, this.hh, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.disable(gl.DEPTH_TEST);

    // 4. ambient occlusion, bloom, composite
    const ao = this.slow < 2 && !this.mobile && L.ao !== false;
    if (ao) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.aoFB); gl.viewport(0, 0, this.rw, this.rh); bind(2, this.depTex);
      gl.useProgram(this.pr.ao.p); this.set(this.pr.ao, { uDepth: 2, uProj: V.proj, uOff: V.off, uPx: [1 / this.w, 1 / this.hh], uRad: L.aoR || 4, uFar: V.dist * 2.2 }); full();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.blFB); gl.viewport(0, 0, this.bw, this.bh); bind(2, this.colTex);
    gl.useProgram(this.pr.bloom.p); this.set(this.pr.bloom, { uCol: 2, uPx: [1 / this.w, 1 / this.hh] }); full();
    bind(1, this.blTex); gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.w, this.hh); bind(0, this.aoTex);
    gl.useProgram(this.pr.post.p);
    this.set(this.pr.post, { uCol: 2, uAO: 0, uBloom: 1, uPx: [1 / this.rw, 1 / this.rh], uAOk: ao ? 0.9 : 0, uTime: this.time }); full();
    gl.bindVertexArray(null);
  }

  /* Give up detail before giving up frame rate. */
  tune(ms) {
    if (ms > 200) return;
    this.ms = mix(this.ms, ms, 0.06);
    this.since = (this.since || 0) + 1;
    if (this.since < 45 || this.ms < 23 || this.slow >= 4) return;
    this.slow++; this.since = 0; this.ms = 16;
    this.scale = [1, 0.8, 0.72, 0.6, 0.5][this.slow];
  }
}

function norm(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function qrot(qx, qy, qz, qw, x, y, z) {
  const tx = qy * z - qz * y + qw * x, ty = qz * x - qx * z + qw * y, tz = qx * y - qy * x + qw * z;
  return [x + 2 * (qy * tz - qz * ty), y + 2 * (qz * tx - qx * tz), z + 2 * (qx * ty - qy * tx)];
}
/* Shortest rotation taking +y to the unit vector (x, y, z). */
function quatFromUp(x, y, z) {
  if (y < -0.9999) return [1, 0, 0, 0];
  const w = 1 + y, l = 1 / Math.hypot(z, x, w);
  return [z * l, 0, -x * l, w * l];
}
