import * as THREE from './vendor/three.module.min.js';
import { HostLink, makeCode } from './link.js';

const el = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const lerp = (a, b, t) => a + (b - a) * t;

// ---------------------------------------------------------------- renderer
const canvas = el('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.98;

const scene = new THREE.Scene();
const CAM_Z = 19.5;
const camera = new THREE.PerspectiveCamera(45, 1, 1, 160);
camera.position.set(0, 0, CAM_Z);
const view = { w: 30, h: 16 };

// ------------------------------------------------------------------ bloom
// A small hand-rolled bloom: scene -> bright pass -> two blur passes -> composite.
// Nothing here needs a build step, and it can be switched off if the GPU is weak.
const FX = { on: true, intensity: 1.05, threshold: 0.52 };
const rtOpt = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
let rtScene = null, rtA = null, rtB = null;
const fsScene = new THREE.Scene();
const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const fsQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
fsQuad.frustumCulled = false;
fsScene.add(fsQuad);

const VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const matBright = new THREE.ShaderMaterial({
  uniforms: { tDiffuse: { value: null }, threshold: { value: FX.threshold }, knee: { value: 0.22 } },
  vertexShader: VERT,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float threshold; uniform float knee; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float l = max(max(c.r, c.g), c.b);
      float w = smoothstep(threshold, threshold + knee, l);
      gl_FragColor = vec4(c * w, 1.0);
    }`,
  depthTest: false, depthWrite: false
});
const matBlur = new THREE.ShaderMaterial({
  uniforms: { tDiffuse: { value: null }, dir: { value: new THREE.Vector2(1, 0) } },
  vertexShader: VERT,
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 dir; varying vec2 vUv;
    void main(){
      vec3 s = texture2D(tDiffuse, vUv).rgb * 0.2270270;
      s += texture2D(tDiffuse, vUv + dir * 1.3846154).rgb * 0.3162162;
      s += texture2D(tDiffuse, vUv - dir * 1.3846154).rgb * 0.3162162;
      s += texture2D(tDiffuse, vUv + dir * 3.2307692).rgb * 0.0702703;
      s += texture2D(tDiffuse, vUv - dir * 3.2307692).rgb * 0.0702703;
      gl_FragColor = vec4(s, 1.0);
    }`,
  depthTest: false, depthWrite: false
});
const matComp = new THREE.ShaderMaterial({
  uniforms: { tScene: { value: null }, tBloom: { value: null }, intensity: { value: FX.intensity } },
  vertexShader: VERT,
  fragmentShader: `uniform sampler2D tScene; uniform sampler2D tBloom; uniform float intensity; varying vec2 vUv;
    vec3 srgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(0.41666)) - 0.055, step(vec3(0.0031308), c)); }
    void main(){
      vec3 c = texture2D(tScene, vUv).rgb + texture2D(tBloom, vUv).rgb * intensity;
      float v = smoothstep(1.05, 0.28, length(vUv - 0.5));
      c *= mix(0.62, 1.0, v);
      gl_FragColor = vec4(srgb(c), 1.0);
    }`,
  depthTest: false, depthWrite: false
});
const matCopy = new THREE.ShaderMaterial({
  uniforms: { tScene: { value: null }, tBloom: { value: null }, intensity: { value: 0 } },
  vertexShader: VERT,
  fragmentShader: matComp.fragmentShader.replace('+ texture2D(tBloom, vUv).rgb * intensity', ''),
  depthTest: false, depthWrite: false
});
matCopy.uniforms.tScene = matComp.uniforms.tScene;

function blit(mat, target) {
  fsQuad.material = mat;
  renderer.setRenderTarget(target);
  renderer.render(fsScene, fsCam);
}

function makeTargets() {
  const w = Math.max(2, Math.floor(window.innerWidth * Math.min(window.devicePixelRatio || 1, 1.75)));
  const h = Math.max(2, Math.floor(window.innerHeight * Math.min(window.devicePixelRatio || 1, 1.75)));
  if (rtScene) { rtScene.dispose(); rtA.dispose(); rtB.dispose(); }
  rtScene = new THREE.WebGLRenderTarget(w, h, rtOpt);
  rtA = new THREE.WebGLRenderTarget(Math.max(2, w >> 2), Math.max(2, h >> 2), { ...rtOpt, depthBuffer: false });
  rtB = new THREE.WebGLRenderTarget(Math.max(2, w >> 2), Math.max(2, h >> 2), { ...rtOpt, depthBuffer: false });
}

function renderFrame() {
  if (!FX.on || !rtScene) { renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
  renderer.setRenderTarget(rtScene);
  renderer.render(scene, camera);
  matBright.uniforms.tDiffuse.value = rtScene.texture;
  blit(matBright, rtA);
  matBlur.uniforms.tDiffuse.value = rtA.texture;
  matBlur.uniforms.dir.value.set(1 / rtA.width, 0);
  blit(matBlur, rtB);
  matBlur.uniforms.tDiffuse.value = rtB.texture;
  matBlur.uniforms.dir.value.set(0, 1 / rtA.height);
  blit(matBlur, rtA);
  matComp.uniforms.tScene.value = rtScene.texture;
  matComp.uniforms.tBloom.value = rtA.texture;
  matComp.uniforms.intensity.value = FX.intensity;
  blit(matComp, null);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  view.h = 2 * CAM_Z * Math.tan((45 * Math.PI) / 360);
  view.w = view.h * camera.aspect;
  makeTargets();
}
resize();
window.addEventListener('resize', resize);

// ------------------------------------------------------------------- light
scene.add(new THREE.HemisphereLight(0xffe9d2, 0x0d0710, 0.55));
const key = new THREE.DirectionalLight(0xfff2df, 2.15);
key.position.set(7, 13, 15);
scene.add(key);
const fill = new THREE.DirectionalLight(0x8fc6ff, 0.42);
fill.position.set(-14, 2, 10);
scene.add(fill);
const rim = new THREE.DirectionalLight(0xff6a8a, 0.75);
rim.position.set(-8, -9, 6);
scene.add(rim);
const warm = new THREE.PointLight(0xffd0a0, 30, 85, 2);
warm.position.set(4, 9, 17);
scene.add(warm);
const cold = new THREE.PointLight(0x6ea8ff, 16, 75, 2);
cold.position.set(-11, -5, 12);
scene.add(cold);

// --------------------------------------------------------- environment map
// A cheap procedural sky so steel and fruit skins have something to reflect.
function envTexture() {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 512;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 512);
  grd.addColorStop(0, '#2a1230');
  grd.addColorStop(0.34, '#5b2233');
  grd.addColorStop(0.52, '#2a1420');
  grd.addColorStop(0.78, '#120a16');
  grd.addColorStop(1, '#050308');
  g.fillStyle = grd; g.fillRect(0, 0, 1024, 512);
  const blobs = [
    [180, 110, 230, 'rgba(255,244,228,1)'],
    [520, 60, 170, 'rgba(255,206,170,.95)'],
    [820, 140, 250, 'rgba(198,224,255,.9)'],
    [420, 300, 280, 'rgba(255,150,170,.45)'],
    [960, 330, 210, 'rgba(150,230,255,.4)'],
    [640, 250, 320, 'rgba(255,255,255,.16)']
  ];
  for (const [x, y, r, col] of blobs) {
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, col);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const envSrc = envTexture();
let ENV = null;
try {
  const pm = new THREE.PMREMGenerator(renderer);
  pm.compileEquirectangularShader();
  ENV = pm.fromEquirectangular(envSrc).texture;
  pm.dispose();
} catch (e) { ENV = envSrc; }
scene.environment = ENV;

// ------------------------------------------------------------- background
function tex(S, draw, H) {
  const c = document.createElement('canvas');
  c.width = S; c.height = H || S;
  const g = c.getContext('2d');
  draw(g, S, H || S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function gray(S, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
  draw(g, S);
  return new THREE.CanvasTexture(c);
}

const backdrop = (() => {
  const t = tex(1024, (g, S, H) => {
    g.fillStyle = '#060309'; g.fillRect(0, 0, S, H);
    const grd = g.createRadialGradient(S * 0.5, H * 0.42, 20, S * 0.5, H * 0.55, S * 0.62);
    grd.addColorStop(0, '#3b1a2b');
    grd.addColorStop(0.22, '#22101c');
    grd.addColorStop(0.5, '#0e0812');
    grd.addColorStop(1, '#040207');
    g.fillStyle = grd; g.fillRect(0, 0, S, H);
    g.globalCompositeOperation = 'lighter';
    // one soft warm pool of light behind the play area
    const pool = g.createRadialGradient(S * 0.5, H * 0.46, 10, S * 0.5, H * 0.46, S * 0.34);
    pool.addColorStop(0, 'rgba(255,150,110,.22)');
    pool.addColorStop(0.55, 'rgba(255,90,120,.07)');
    pool.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = pool; g.fillRect(0, 0, S, H);
    // out of focus bokeh
    for (let i = 0; i < 34; i++) {
      const x = Math.random() * S, y = Math.random() * H * 0.9;
      const r = rnd(10, 78);
      const rg = g.createRadialGradient(x, y, 0, x, y, r);
      const hue = pick(['255,186,130', '255,120,150', '150,196,255', '255,226,180']);
      rg.addColorStop(0, `rgba(${hue},${rnd(0.03, 0.1)})`);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = rg; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    g.globalCompositeOperation = 'source-over';
    const fade = g.createLinearGradient(0, H * 0.3, 0, H);
    fade.addColorStop(0, 'rgba(4,3,8,0)');
    fade.addColorStop(1, 'rgba(3,2,6,.98)');
    g.fillStyle = fade; g.fillRect(0, H * 0.3, S, H * 0.7);
    // fine grain so the gradient does not band
    const img = g.getImageData(0, 0, S, H);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * 9;
      d[i] = clamp(d[i] + n, 0, 255);
      d[i + 1] = clamp(d[i + 1] + n, 0, 255);
      d[i + 2] = clamp(d[i + 2] + n, 0, 255);
    }
    g.putImageData(img, 0, 0);
  }, 1024);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: t, toneMapped: false, depthWrite: false }));
  m.position.set(0, 0, -46);
  m.scale.set(160, 96, 1);
  scene.add(m);
  return m;
})();

// depth layers: dust far, dust near, and a slow drifting haze
function dustLayer(n, z, size, opacity, color, spread) {
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = rnd(-spread, spread);
    pos[i * 3 + 1] = rnd(-spread * 0.6, spread * 0.6);
    pos[i * 3 + 2] = z + rnd(-4, 4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    map: DOT, size, transparent: true, opacity, depthWrite: false,
    blending: THREE.AdditiveBlending, color, sizeAttenuation: true
  });
  const p = new THREE.Points(geo, mat);
  scene.add(p);
  return { p, geo, base: pos.slice(0), phase: Math.random() * 10 };
}

// soft round sprite used by dust, glows and juice mist
function softDot() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.28, 'rgba(255,255,255,.62)');
  gr.addColorStop(0.62, 'rgba(255,255,255,.16)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const DOT = softDot();

const dustFar = dustLayer(90, -30, 1.1, 0.16, 0xffb59a, 34);
const dustNear = dustLayer(34, -6, 2.4, 0.1, 0xffd9b0, 30);
const haze = dustLayer(16, 6, 9.0, 0.05, 0xff8fae, 26);

// ---------------------------------------------------------------- fruit art
function skin(kind) {
  if (kind === 'watermelon') {
    return {
      map: tex(512, (g, S) => {
        const base = g.createLinearGradient(0, 0, S, S);
        base.addColorStop(0, '#3b7d3a'); base.addColorStop(0.5, '#2b6a2f'); base.addColorStop(1, '#21512a');
        g.fillStyle = base; g.fillRect(0, 0, S, S);
        for (let i = 0; i < 11; i++) {
          const x = (i + 0.5) * (S / 11);
          g.strokeStyle = i % 2 ? 'rgba(12,52,20,.85)' : 'rgba(20,64,26,.7)';
          g.lineWidth = S / (i % 2 ? 26 : 34);
          g.beginPath();
          for (let y = -10; y <= S + 10; y += 6) {
            const wob = Math.sin(y / S * 6.28 * 1.6 + i * 1.7) * S * 0.016 + Math.sin(y / S * 6.28 * 4 + i) * S * 0.006;
            g.lineTo(x + wob, y);
          }
          g.stroke();
        }
        for (let i = 0; i < 3400; i++) {
          g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,220,.05)' : 'rgba(0,0,0,.06)';
          g.fillRect(Math.random() * S, Math.random() * S, 2 + Math.random() * 2, 2);
        }
      }),
      bump: gray(256, (g, S) => { for (let i = 0; i < 3400; i++) { g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(Math.random() * S, Math.random() * S, 2, 2); } }),
      rough: 0.52, coat: 0.25
    };
  }
  if (kind === 'orange') {
    return {
      map: tex(512, (g, S) => {
        const gr = g.createRadialGradient(S * 0.32, S * 0.26, 18, S * 0.5, S * 0.5, S * 0.82);
        gr.addColorStop(0, '#ffc14e'); gr.addColorStop(0.45, '#f59118'); gr.addColorStop(0.8, '#d4700a'); gr.addColorStop(1, '#a8540a');
        g.fillStyle = gr; g.fillRect(0, 0, S, S);
        for (let i = 0; i < 5200; i++) {
          const x = Math.random() * S, y = Math.random() * S, r = 1.2 + Math.random() * 2.6;
          g.fillStyle = 'rgba(150,74,0,' + (0.1 + Math.random() * 0.22) + ')';
          g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
          g.fillStyle = 'rgba(255,226,164,' + (0.1 + Math.random() * 0.22) + ')';
          g.beginPath(); g.arc(x - r * 0.5, y - r * 0.5, r * 0.55, 0, 7); g.fill();
        }
      }),
      bump: gray(256, (g, S) => { for (let i = 0; i < 2600; i++) { g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.arc(Math.random() * S, Math.random() * S, 3, 0, 7); g.fill(); } }),
      rough: 0.62, coat: 0.15
    };
  }
  if (kind === 'apple') {
    return {
      map: tex(512, (g, S) => {
        const gr = g.createLinearGradient(0, 0, 0, S);
        gr.addColorStop(0, '#ff9d6d'); gr.addColorStop(0.16, '#f0424f'); gr.addColorStop(0.52, '#c00f2c'); gr.addColorStop(0.84, '#e03a2c'); gr.addColorStop(1, '#f5a63c');
        g.fillStyle = gr; g.fillRect(0, 0, S, S);
        for (let i = 0; i < 1400; i++) {
          g.strokeStyle = 'rgba(255,226,190,' + (0.04 + Math.random() * 0.13) + ')';
          g.lineWidth = 1.4;
          const x = Math.random() * S, y = Math.random() * S;
          g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.random() * 12 - 6, y + rnd(10, 22)); g.stroke();
        }
        for (let i = 0; i < 240; i++) {
          g.fillStyle = 'rgba(120,10,20,' + (0.06 + Math.random() * 0.1) + ')';
          g.beginPath(); g.arc(Math.random() * S, Math.random() * S, rnd(3, 11), 0, 7); g.fill();
        }
      }),
      bump: null, rough: 0.34, coat: 0.7
    };
  }
  if (kind === 'lemon') {
    return {
      map: tex(512, (g, S) => {
        const gr = g.createLinearGradient(0, 0, S, S);
        gr.addColorStop(0, '#fff06a'); gr.addColorStop(0.5, '#f7d818'); gr.addColorStop(1, '#dcb307');
        g.fillStyle = gr; g.fillRect(0, 0, S, S);
        for (let i = 0; i < 4200; i++) {
          g.fillStyle = 'rgba(180,140,0,' + (0.08 + Math.random() * 0.2) + ')';
          g.beginPath(); g.arc(Math.random() * S, Math.random() * S, 1.4 + Math.random() * 2.4, 0, 7); g.fill();
        }
      }),
      bump: gray(256, (g, S) => { for (let i = 0; i < 2200; i++) { g.fillStyle = 'rgba(0,0,0,.45)'; g.beginPath(); g.arc(Math.random() * S, Math.random() * S, 2.4, 0, 7); g.fill(); } }),
      rough: 0.55, coat: 0.2
    };
  }
  if (kind === 'kiwi') {
    return {
      map: tex(512, (g, S) => {
        g.fillStyle = '#7a5a37'; g.fillRect(0, 0, S, S);
        for (let i = 0; i < 9000; i++) {
          g.strokeStyle = 'rgba(' + (36 + Math.random() * 70) + ',' + (24 + Math.random() * 46) + ',10,.5)';
          g.lineWidth = 1;
          const x = Math.random() * S, y = Math.random() * S;
          g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.random() * 7 - 3.5, y + Math.random() * 7 - 3.5); g.stroke();
        }
        for (let i = 0; i < 2600; i++) {
          g.fillStyle = 'rgba(236,222,190,' + Math.random() * 0.24 + ')';
          g.fillRect(Math.random() * S, Math.random() * S, 2, 2);
        }
      }),
      bump: gray(256, (g, S) => { for (let i = 0; i < 4000; i++) { g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(Math.random() * S, Math.random() * S, 2, 2); } }),
      rough: 0.78, coat: 0.08
    };
  }
  return {
    map: tex(512, (g, S) => {
      g.fillStyle = '#8a5a2e'; g.fillRect(0, 0, S, S);
      for (let i = 0; i < 6000; i++) {
        g.strokeStyle = 'rgba(' + (50 + Math.random() * 60) + ',' + (30 + Math.random() * 40) + ',12,.45)';
        g.lineWidth = 1;
        const x = Math.random() * S, y = Math.random() * S;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.random() * 6 - 3, y + Math.random() * 6 - 3); g.stroke();
      }
    }),
    bump: gray(256, (g, S) => { for (let i = 0; i < 3000; i++) { g.fillStyle = 'rgba(0,0,0,.4)'; g.fillRect(Math.random() * S, Math.random() * S, 2, 2); } }),
    rough: 0.7, coat: 0.1
  };
}

// the inside of a fruit, drawn as the cut face
function cutFace(kind) {
  return tex(256, (g) => {
    const R = 126, C = 128;
    const rim = { watermelon: '#2b6a2f', orange: '#d4700a', apple: '#c00f2c', lemon: '#dcb307', kiwi: '#7a5a37' }[kind];
    g.fillStyle = rim;
    g.beginPath(); g.arc(C, C, R, 0, 7); g.fill();

    const flesh = { watermelon: '#ff4d6d', orange: '#ffb347', apple: '#fff4e2', lemon: '#fff6bd', kiwi: '#a3d977' }[kind];
    const r2 = kind === 'watermelon' ? R - 18 : R - 11;
    const gr = g.createRadialGradient(C, C, 6, C, C, r2);
    gr.addColorStop(0, flesh);
    gr.addColorStop(0.82, flesh);
    gr.addColorStop(1, kind === 'watermelon' ? '#f2f7d8' : flesh);
    g.fillStyle = gr;
    g.beginPath(); g.arc(C, C, r2, 0, 7); g.fill();

    if (kind === 'watermelon') {
      g.fillStyle = '#f6fbe0'; g.beginPath(); g.arc(C, C, r2, 0, 7); g.fill();
      g.fillStyle = '#ff4d6d'; g.beginPath(); g.arc(C, C, r2 - 9, 0, 7); g.fill();
      g.fillStyle = 'rgba(255,255,255,.18)';
      for (let i = 0; i < 40; i++) { g.beginPath(); g.arc(C + rnd(-80, 80), C + rnd(-80, 80), rnd(1, 4), 0, 7); g.fill(); }
      g.fillStyle = '#170a06';
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * 6.28 + 0.2, d = 34 + (i % 3) * 24;
        g.beginPath(); g.ellipse(C + Math.cos(a) * d, C + Math.sin(a) * d, 4.6, 7.6, a, 0, 7); g.fill();
      }
    } else if (kind === 'orange' || kind === 'lemon') {
      const segs = kind === 'orange' ? 10 : 9;
      g.strokeStyle = 'rgba(255,255,255,.92)'; g.lineWidth = 3;
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * 6.28;
        g.beginPath(); g.moveTo(C, C); g.lineTo(C + Math.cos(a) * (r2 - 3), C + Math.sin(a) * (r2 - 3)); g.stroke();
      }
      g.fillStyle = 'rgba(255,255,255,.35)';
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * 6.28 + 0.33;
        g.beginPath(); g.arc(C + Math.cos(a) * 62, C + Math.sin(a) * 62, 5, 0, 7); g.fill();
      }
      g.fillStyle = 'rgba(255,255,255,.97)'; g.beginPath(); g.arc(C, C, 9, 0, 7); g.fill();
      g.fillStyle = 'rgba(255,200,120,.55)'; g.beginPath(); g.arc(C, C, r2 - 6, 0, 7); g.fill();
      g.fillStyle = '#ffd98a'; g.beginPath(); g.arc(C, C, r2 - 10, 0, 7); g.fill();
      g.globalAlpha = 0.35;
      for (let i = 0; i < 240; i++) { g.fillStyle = 'rgba(255,255,255,.5)'; g.beginPath(); g.arc(C + rnd(-70, 70), C + rnd(-70, 70), rnd(0.6, 2), 0, 7); g.fill(); }
      g.globalAlpha = 1;
    } else if (kind === 'kiwi') {
      g.fillStyle = '#f4f9e4'; g.beginPath(); g.arc(C, C, 24, 0, 7); g.fill();
      g.strokeStyle = 'rgba(238,250,214,.75)'; g.lineWidth = 2;
      for (let i = 0; i < 30; i++) { const a = (i / 30) * 6.28; g.beginPath(); g.moveTo(C + Math.cos(a) * 26, C + Math.sin(a) * 26); g.lineTo(C + Math.cos(a) * 104, C + Math.sin(a) * 104); g.stroke(); }
      g.fillStyle = '#1d2f0a';
      for (let i = 0; i < 26; i++) { const a = (i / 26) * 6.28; g.beginPath(); g.ellipse(C + Math.cos(a) * 54, C + Math.sin(a) * 54, 2.2, 4.6, a, 0, 7); g.fill(); }
    } else {
      g.fillStyle = 'rgba(240,226,200,.75)';
      for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.28; g.beginPath(); g.ellipse(C + Math.cos(a) * 22, C + Math.sin(a) * 22, 3.4, 6.4, a, 0, 7); g.fill(); }
      g.strokeStyle = 'rgba(226,206,170,.55)'; g.lineWidth = 2;
      g.beginPath(); g.arc(C, C, 40, 0, 7); g.stroke();
      g.globalAlpha = 0.5;
      for (let i = 0; i < 160; i++) { g.fillStyle = 'rgba(255,250,235,.6)'; g.beginPath(); g.arc(C + rnd(-70, 70), C + rnd(-70, 70), rnd(0.7, 2.4), 0, 7); g.fill(); }
      g.globalAlpha = 1;
    }
    // wet sheen across the cut
    const sheen = g.createLinearGradient(0, 0, 256, 256);
    sheen.addColorStop(0, 'rgba(255,255,255,.22)');
    sheen.addColorStop(0.42, 'rgba(255,255,255,0)');
    sheen.addColorStop(1, 'rgba(255,255,255,.1)');
    g.fillStyle = sheen; g.beginPath(); g.arc(C, C, r2, 0, 7); g.fill();
  });
}

const KINDS = {
  watermelon: { r: 1.55, juice: 0xff5470, prof: [[0,-1],[.62,-.95],[.92,-.7],[1,-.15],[.97,.35],[.75,.72],[.38,.93],[0,.96]] },
  orange: { r: 1.2, juice: 0xffa53c, prof: [[0,-1],[.5,-.93],[.85,-.66],[1,-.08],[.96,.42],[.7,.78],[.34,.94],[0,.97]] },
  apple: { r: 1.18, juice: 0xffe3d0, prof: [[0,-1],[.5,-.96],[.82,-.78],[.98,-.35],[.99,.16],[.9,.55],[.66,.82],[.34,.95],[.16,.88],[.06,1]] },
  lemon: { r: 1.06, juice: 0xfff0a8, prof: [[0,-1.18],[.22,-1.02],[.55,-.72],[.82,-.32],[.88,.06],[.8,.42],[.56,.72],[.24,.98],[0,1.14]] },
  kiwi: { r: 0.98, juice: 0xa8dd7a, prof: [[0,-1],[.46,-.94],[.78,-.66],[.94,-.2],[.94,.2],[.78,.66],[.46,.94],[0,1]] }
};
const KNAMES = Object.keys(KINDS);

for (const k of KNAMES) {
  const d = KINDS[k];
  const sk = skin(k);
  d.map = sk.map;
  d.full = new THREE.LatheGeometry(d.prof.map((p) => new THREE.Vector2(p[0] * d.r, p[1] * d.r)), 44);
  d.mat = new THREE.MeshPhysicalMaterial({
    map: sk.map, bumpMap: sk.bump || null, bumpScale: sk.bump ? 0.12 : 0,
    roughness: sk.rough, metalness: 0, clearcoat: sk.coat, clearcoatRoughness: 0.22,
    envMapIntensity: 1.25, sheen: 0.35, sheenRoughness: 0.7,
    sheenColor: new THREE.Color(d.juice).multiplyScalar(0.35)
  });
  d.halfA = new THREE.SphereGeometry(d.r * 0.985, 36, 18, 0, Math.PI);
  d.halfB = new THREE.SphereGeometry(d.r * 0.985, 36, 18, Math.PI, Math.PI);
  d.halfMat = d.mat.clone();
  d.halfMat.side = THREE.DoubleSide;
  d.capGeo = new THREE.CircleGeometry(d.r * 0.95, 36);
  d.capMat = new THREE.MeshPhysicalMaterial({
    map: cutFace(k), side: THREE.DoubleSide, roughness: 0.22, metalness: 0,
    clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.5,
    emissive: new THREE.Color(d.juice).multiplyScalar(0.06)
  });
  d.stem = new THREE.Mesh(new THREE.ConeGeometry(d.r * 0.1, d.r * 0.4, 7), new THREE.MeshStandardMaterial({ color: 0x4b7f2a, roughness: 0.85 }));
  if (k === 'apple' || k === 'orange' || k === 'lemon') {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(d.r * 0.32, 12, 8), new THREE.MeshPhysicalMaterial({ color: 0x5c9e33, roughness: 0.5, clearcoat: 0.6 }));
    leaf.scale.set(1, 0.13, 0.55);
    leaf.position.set(d.r * 0.26, d.r * 0.92, 0);
    leaf.rotation.z = -0.5;
    d.leaf = leaf;
  }
}

// ---------------------------------------------------------------- the sword
// The rig's local +Y is the blade axis. Everything the player does is one
// quaternion applied to this group, so the blade turns exactly as the phone
// turns. The hilt is a phone because the phone is what is in his hand.
const PIVOT = new THREE.Vector3(0, -7.6, 2.6);
const PHONE_L = 4.0;
const BLADE_L = 11.6;
const TIP_L = PHONE_L + BLADE_L;
const UP = new THREE.Vector3(0, 1, 0);

function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function phoneScreenTexture() {
  return tex(512, (g, S) => {
    const H = S;
    const gr = g.createLinearGradient(0, 0, S, H);
    gr.addColorStop(0, '#1a0b18'); gr.addColorStop(0.5, '#2a0f20'); gr.addColorStop(1, '#12060f');
    g.fillStyle = gr; g.fillRect(0, 0, S, H);
    const glow = g.createRadialGradient(S * 0.5, H * 0.42, 8, S * 0.5, H * 0.42, S * 0.85);
    glow.addColorStop(0, 'rgba(255,150,110,.30)');
    glow.addColorStop(0.5, 'rgba(255,90,120,.10)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = glow; g.fillRect(0, 0, S, H);
    g.textAlign = 'center';
    g.fillStyle = '#ffd166';
    g.font = '900 92px "Segoe UI", Inter, sans-serif';
    g.fillText('SLICE', S / 2, H * 0.44);
    g.fillStyle = 'rgba(255,220,180,.55)';
    g.font = '600 30px "Segoe UI", Inter, sans-serif';
    g.fillText('in your hand', S / 2, H * 0.52);
    g.strokeStyle = 'rgba(255,209,102,.5)'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(S * 0.28, H * 0.60); g.lineTo(S * 0.72, H * 0.60); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.10)';
    g.fillRect(S * 0.08, H * 0.06, S * 0.84, H * 0.10);
    const sheen = g.createLinearGradient(0, 0, S, H);
    sheen.addColorStop(0, 'rgba(255,255,255,.10)');
    sheen.addColorStop(0.35, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.75, 'rgba(255,255,255,.05)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = sheen; g.fillRect(0, 0, S, H);
  }, 1024);
}

const rig = new THREE.Group();
rig.position.copy(PIVOT);
scene.add(rig);

const metalMat = new THREE.MeshPhysicalMaterial({
  color: 0xf2f6ff, metalness: 1, roughness: 0.2, envMapIntensity: 2.6,
  clearcoat: 0.5, clearcoatRoughness: 0.14
});
const darkMat = new THREE.MeshPhysicalMaterial({ color: 0x2b1e28, metalness: 0.7, roughness: 0.38, envMapIntensity: 1.3 });
const goldMat = new THREE.MeshPhysicalMaterial({ color: 0xffc46b, metalness: 1, roughness: 0.28, envMapIntensity: 1.2 });

// --- phone body
const phoneShape = roundedRect(1.9, PHONE_L, 0.32);
const phoneGeo = new THREE.ExtrudeGeometry(phoneShape, {
  depth: 0.2, bevelEnabled: true, bevelSize: 0.045, bevelThickness: 0.045, bevelSegments: 3, curveSegments: 10
});
phoneGeo.translate(0, 0, -0.1);
const phone = new THREE.Mesh(phoneGeo, new THREE.MeshPhysicalMaterial({
  color: 0x2a2230, metalness: 0.9, roughness: 0.26, envMapIntensity: 1.9,
  clearcoat: 1, clearcoatRoughness: 0.1
}));
phone.position.y = PHONE_L / 2;
rig.add(phone);

// --- screen
const screenTex = phoneScreenTexture();
const screen = new THREE.Mesh(
  new THREE.PlaneGeometry(1.68, PHONE_L - 0.42),
  new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false })
);
screen.position.set(0, PHONE_L / 2, 0.152);
rig.add(screen);
const screenGlow = new THREE.Mesh(
  new THREE.PlaneGeometry(1.95, PHONE_L + 0.1),
  new THREE.MeshBasicMaterial({ color: 0xff9a6a, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })
);
screenGlow.position.set(0, PHONE_L / 2, 0.05);
rig.add(screenGlow);

// --- camera bump + buttons + grip
const bump = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.62, 0.1), darkMat);
bump.position.set(-0.42, PHONE_L - 0.72, -0.18);
rig.add(bump);
const lens1 = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.08, 16), metalMat);
lens1.rotation.x = Math.PI / 2; lens1.position.set(-0.42, PHONE_L - 0.55, -0.24);
rig.add(lens1);
const lens2 = lens1.clone(); lens2.position.y = PHONE_L - 0.88; rig.add(lens2);
const btnMat = new THREE.MeshPhysicalMaterial({ color: 0x2c2028, metalness: 0.9, roughness: 0.35 });
const btn = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.8, 0.12), btnMat);
btn.position.set(0.96, PHONE_L * 0.72, 0);
rig.add(btn);
const btn2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 0.12), btnMat);
btn2.position.set(-0.96, PHONE_L * 0.78, 0);
rig.add(btn2);
const grip = new THREE.Mesh(new THREE.BoxGeometry(1.96, 0.8, 0.3), new THREE.MeshPhysicalMaterial({ color: 0x2a1c22, roughness: 0.62, metalness: 0.2, clearcoat: 0.3 }));
grip.position.set(0, 0.38, 0);
rig.add(grip);
const gripBand = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.09, 0.31), goldMat);
gripBand.position.set(0, 0.74, 0);
rig.add(gripBand);

// --- guard
const guard = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.2, 0.38), metalMat);
guard.position.y = PHONE_L + 0.05;
rig.add(guard);
const guardEndL = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10), goldMat);
guardEndL.position.set(-1.33, PHONE_L + 0.05, 0);
rig.add(guardEndL);
const guardEndR = guardEndL.clone(); guardEndR.position.x = 1.33; rig.add(guardEndR);

// --- blade
const bladeShape = new THREE.Shape();
const BW = 0.72;
bladeShape.moveTo(-BW / 2, 0);
bladeShape.lineTo(BW / 2, 0);
bladeShape.lineTo(BW * 0.44, BLADE_L * 0.9);
bladeShape.lineTo(0, BLADE_L);
bladeShape.lineTo(-BW * 0.46, BLADE_L * 0.9);
bladeShape.lineTo(-BW / 2, 0);
const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
  depth: 0.1, bevelEnabled: true, bevelSize: 0.035, bevelThickness: 0.035, bevelSegments: 2, curveSegments: 4
});
bladeGeo.translate(0, PHONE_L + 0.1, -0.05);
const blade = new THREE.Mesh(bladeGeo, metalMat);
rig.add(blade);

// cutting edge highlight: a thin additive sliver along the leading side
const edgeMat = new THREE.MeshBasicMaterial({ color: 0xcfeaff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.1, BLADE_L * 0.94), edgeMat);
edge.position.set(BW * 0.29, PHONE_L + 0.1 + BLADE_L * 0.47, 0.075);
rig.add(edge);
const edge2 = edge.clone();
edge2.position.x = -BW * 0.29;
rig.add(edge2);

// warm reflection strip down the middle of the blade
const sheenMat = new THREE.MeshBasicMaterial({ color: 0xffb98a, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const sheenStrip = new THREE.Mesh(new THREE.PlaneGeometry(0.12, BLADE_L * 0.9), sheenMat);
sheenStrip.position.set(-0.05, PHONE_L + 0.1 + BLADE_L * 0.45, 0.078);
rig.add(sheenStrip);

// tip glow sprite
const tipGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: DOT, color: 0xfff2d8, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
tipGlow.scale.setScalar(2.4);
scene.add(tipGlow);

// --------------------------------------------------------------- slash trail
// A quad strip swept between the base and the tip of the blade: the surface the
// blade actually covered over the last fraction of a second.
const TRAIL_N = 18;
const trailGeo = new THREE.BufferGeometry();
const tPos = new Float32Array(TRAIL_N * 2 * 3);
const tCol = new Float32Array(TRAIL_N * 2 * 3);
{
  const idx = [];
  for (let i = 0; i < TRAIL_N - 1; i++) {
    const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2, d = (i + 1) * 2 + 1;
    idx.push(a, b, c, b, d, c);
  }
  trailGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
  trailGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
  trailGeo.setIndex(idx);
}
const trailMat = new THREE.MeshBasicMaterial({
  vertexColors: true, transparent: true, side: THREE.DoubleSide,
  blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, opacity: 1
});
const trailMesh = new THREE.Mesh(trailGeo, trailMat);
trailMesh.frustumCulled = false;
scene.add(trailMesh);
const trailHist = [];
let trailFade = 0;
const _vA = new THREE.Vector3(), _vB = new THREE.Vector3();

// a second, thinner ribbon right at the edge for a hot core
const coreGeo = new THREE.BufferGeometry();
const cPos = new Float32Array(TRAIL_N * 2 * 3);
const cCol = new Float32Array(TRAIL_N * 2 * 3);
coreGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
coreGeo.setAttribute('color', new THREE.BufferAttribute(cCol, 3));
coreGeo.setIndex(trailGeo.index);
const coreMat = trailMat.clone();
const coreMesh = new THREE.Mesh(coreGeo, coreMat);
coreMesh.frustumCulled = false;
scene.add(coreMesh);

const bladeState = {
  quat: new THREE.Quaternion(),
  target: new THREE.Quaternion(),
  dir: new THREE.Vector3(0, 1, 0),
  base: new THREE.Vector3(),
  tip: new THREE.Vector3(),
  prevTip: new THREE.Vector3(),
  speed: 0,
  heat: 0
};

function setSwordQuat(q) {
  bladeState.target.copy(q);
}
function setSwordDir(dx, dy, dz) {
  const d = _vA.set(dx, dy, dz).normalize();
  bladeState.target.setFromUnitVectors(UP, d);
}

function updateSword(dt) {
  // smooth the incoming orientation a touch so a noisy sensor still reads clean
  const k = 1 - Math.pow(0.0001, dt * 1.6);
  bladeState.quat.slerp(bladeState.target, clamp(k, 0, 1));
  // depth softening: if the blade points at the camera it would vanish, so
  // squeeze the depth component a little. In-plane rotation stays 1:1.
  const dir = _vB.set(0, 1, 0).applyQuaternion(bladeState.quat);
  const dz = clamp(dir.z, -0.62, 0.62);
  if (dz !== dir.z) {
    dir.z = dz; dir.normalize();
    const swing = new THREE.Quaternion().setFromUnitVectors(UP, dir);
    const twist = bladeState.quat.clone().multiply(swing.clone().invert());
    bladeState.quat.copy(twist.multiply(swing));
  }
  bladeState.dir.copy(dir);
  rig.quaternion.copy(bladeState.quat);
  rig.updateMatrixWorld(true);

  bladeState.prevTip.copy(bladeState.tip);
  bladeState.base.set(0, PHONE_L, 0).applyMatrix4(rig.matrixWorld);
  bladeState.tip.set(0, TIP_L, 0).applyMatrix4(rig.matrixWorld);
  const v = bladeState.tip.distanceTo(bladeState.prevTip) / Math.max(dt, 0.001);
  bladeState.speed = lerp(bladeState.speed, v, 0.35);
  bladeState.heat = lerp(bladeState.heat, clamp((bladeState.speed - 12) / 90, 0, 1), 0.2);

  const last = trailHist[0];
  if (!last || bladeState.tip.distanceTo(last.t) > 0.06) {
    trailHist.unshift({ b: bladeState.base.clone(), t: bladeState.tip.clone(), at: performance.now() });
    while (trailHist.length > TRAIL_N) trailHist.pop();
    trailFade = 1;
  } else if (trailHist.length) {
    trailFade = Math.max(0, trailFade - dt * 4.5);
    if (trailFade <= 0) trailHist.length = 0;
  }

  buildRibbon(trailGeo, tPos, tCol, 0.95, 1.1);
  buildRibbon(coreGeo, cPos, cCol, 0.22, 1.5);
  coreMesh.material.opacity = 1;

  edgeMat.opacity = 0.22 + bladeState.heat * 0.75;
  sheenMat.opacity = 0.08 + bladeState.heat * 0.3;
  tipGlow.position.copy(bladeState.tip);
  tipGlow.scale.setScalar(1.3 + bladeState.heat * 2.6);
  tipGlow.material.opacity = 0.25 + bladeState.heat * 0.75;
}

function buildRibbon(geo, pos, col, width, heatScale) {
  // a crescent along the path the tip travelled, not the whole swept surface
  const n = trailHist.length;
  const m0 = geo === trailGeo ? trailMesh : coreMesh;
  const pts = [];
  if (!n) { m0.visible = false; return; }
  for (let i = 0; i < Math.min(n, TRAIL_N); i++) {
    const h = trailHist[i];
    pts.push(h.t);
  }
  for (let i = 0; i < TRAIL_N; i++) {
    const p = pts[Math.min(i, pts.length - 1)];
    const prev = pts[Math.max(0, Math.min(i - 1, pts.length - 1))];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = (next.x - prev.x), dy = (next.y - prev.y);
    const L = Math.hypot(dx, dy) || 1;
    dx /= L; dy /= L;
    const idxFade = 1 - i / Math.max(2, pts.length);
    const fade = Math.pow(clamp(idxFade * trailFade, 0, 1), 1.25);
    const w = width * fade * (0.35 + bladeState.heat * heatScale);
    pos[i * 6] = p.x - dy * w; pos[i * 6 + 1] = p.y + dx * w; pos[i * 6 + 2] = p.z;
    pos[i * 6 + 3] = p.x + dy * w; pos[i * 6 + 4] = p.y - dx * w; pos[i * 6 + 5] = p.z;
    const hot = fade * (0.7 + bladeState.heat * 1.5);
    const white = geo === coreGeo;
    if (white) {
      col[i * 6] = 1.0 * hot; col[i * 6 + 1] = 0.95 * hot; col[i * 6 + 2] = 0.86 * hot;
      col[i * 6 + 3] = 1.0 * hot; col[i * 6 + 4] = 0.95 * hot; col[i * 6 + 5] = 0.86 * hot;
    } else {
      col[i * 6] = 0.14 * hot; col[i * 6 + 1] = 0.34 * hot; col[i * 6 + 2] = 0.62 * hot;
      col[i * 6 + 3] = 0.14 * hot; col[i * 6 + 4] = 0.34 * hot; col[i * 6 + 5] = 0.62 * hot;
    }
  }
  geo.attributes.position.needsUpdate = true;
  geo.attributes.color.needsUpdate = true;
  geo.computeBoundingSphere();
  const m = geo === trailGeo ? trailMesh : coreMesh;
  m.visible = pts.length > 2 && bladeState.heat > 0.02 && trailFade > 0.02;
}

// ------------------------------------------------------------------ state
const G = 17;
const S = { mode: 'menu', score: 0, best: 0, lives: 5, combo: 0, comboAt: 0, elapsed: 0, spawnIn: 0, hitstop: 0, shake: 0 };
try { S.best = Number(localStorage.getItem('slice.best') || 0) || 0; } catch (e) {}

const fruits = [];
const halves = [];
const rings = [];
const mists = [];

// juice droplets: one instanced mesh, per-instance colour
const DROPS = 320;
const dropMesh = new THREE.InstancedMesh(
  new THREE.IcosahedronGeometry(0.085, 0),
  new THREE.MeshBasicMaterial({ toneMapped: false }),
  DROPS
);
dropMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
dropMesh.frustumCulled = false;
scene.add(dropMesh);
const drops = [];
for (let i = 0; i < DROPS; i++) drops.push({ life: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, s: 1, max: 1 });
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
function hideDrops() {
  for (let i = 0; i < DROPS; i++) { _m.makeScale(0, 0, 0); dropMesh.setMatrixAt(i, _m); }
  dropMesh.instanceMatrix.needsUpdate = true;
}
hideDrops();

function burst(x, y, z, color, n, power) {
  let placed = 0;
  for (let i = 0; i < DROPS && placed < n; i++) {
    const d = drops[i];
    if (d.life > 0) continue;
    placed++;
    const a = Math.random() * Math.PI * 2;
    const sp = rnd(0.3, 1) * power;
    d.x = x + rnd(-0.15, 0.15); d.y = y + rnd(-0.15, 0.15); d.z = z + rnd(-0.25, 0.25);
    d.vx = Math.cos(a) * sp;
    d.vy = Math.sin(a) * sp + rnd(0.6, 3.4);
    d.vz = rnd(-1.6, 1.6);
    d.life = rnd(0.5, 1.15);
    d.max = d.life;
    d.s = rnd(0.5, 1.7);
    _c.set(color);
    dropMesh.setColorAt(i, _c);
  }
  if (dropMesh.instanceColor) dropMesh.instanceColor.needsUpdate = true;
}

function splashRing(x, y, z, color) {
  const geo = new THREE.RingGeometry(0.2, 0.34, 30);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z + 0.5);
  scene.add(m);
  rings.push({ mesh: m, life: 0.55, max: 0.55 });
}

function mist(x, y, z, color) {
  let s = mists.find((q) => q.life <= 0);
  if (!s) {
    s = new THREE.Sprite(new THREE.SpriteMaterial({ map: DOT, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    scene.add(s);
    mists.push(s);
  }
  s.material.color.set(color);
  s.material.opacity = 0.55;
  s.position.set(x, y, z + 0.6);
  s.scale.setScalar(2.2);
  s.life = 0.5; s.max = 0.5;
}

// juice on the "lens": a few blurred blobs plus a couple of drips
function lensSplat(sx, sy, color) {
  const wrap = el('splats');
  const n = 3 + Math.floor(Math.random() * 4);
  for (let i = 0; i < n; i++) {
    const d = document.createElement('div');
    d.className = 'splat';
    const size = rnd(10, 54);
    d.style.width = d.style.height = size + 'px';
    d.style.left = (sx + rnd(-70, 70)) + 'px';
    d.style.top = (sy + rnd(-70, 70)) + 'px';
    d.style.background = `radial-gradient(circle at 40% 35%, rgba(255,255,255,.55), ${color} 60%, rgba(0,0,0,0) 78%)`;
    d.style.opacity = '0.75';
    wrap.appendChild(d);
    requestAnimationFrame(() => {
      d.style.opacity = '0';
      d.style.transform = `scale(${rnd(1.1, 1.5)})`;
    });
    setTimeout(() => d.remove(), 2400);
  }
  if (Math.random() < 0.55) {
    const dr = document.createElement('div');
    dr.className = 'drip';
    dr.style.left = sx + rnd(-40, 40) + 'px';
    dr.style.top = sy + 'px';
    dr.style.height = '10px';
    dr.style.background = `linear-gradient(${color}, rgba(0,0,0,0))`;
    wrap.appendChild(dr);
    requestAnimationFrame(() => { dr.style.height = rnd(90, 220) + 'px'; dr.style.opacity = '0'; });
    setTimeout(() => dr.remove(), 2800);
  }
}

function scorePop(wx, wy, text, color) {
  const sx = ((wx / view.w) + 0.5) * window.innerWidth;
  const sy = (-(wy / view.h) + 0.5) * window.innerHeight;
  const d = document.createElement('div');
  d.className = 'pop';
  d.textContent = text;
  d.style.left = sx + 'px';
  d.style.top = sy + 'px';
  d.style.color = color;
  el('pops').appendChild(d);
  const t0 = performance.now();
  const anim = () => {
    const k = (performance.now() - t0) / 750;
    if (k >= 1) { d.remove(); return; }
    d.style.opacity = String(1 - k * k);
    d.style.transform = `translate(-50%, calc(-50% - ${k * 70}px)) scale(${1 + (1 - k) * 0.35})`;
    requestAnimationFrame(anim);
  };
  requestAnimationFrame(anim);
}

// ------------------------------------------------------------------ fruit
function spawnFruit() {
  const kind = pick(KNAMES);
  const d = KINDS[kind];
  const mesh = new THREE.Mesh(d.full, d.mat);
  if (d.stem) {
    const st = d.stem.clone();
    st.position.y = d.r * 0.94;
    mesh.add(st);
  }
  if (d.leaf) mesh.add(d.leaf.clone());
  mesh.position.set(0, -999, 0);
  scene.add(mesh);
  const x = rnd(-view.w * 0.34, view.w * 0.34);
  const apex = rnd(view.h * 0.72, view.h * 1.02);
  fruits.push({
    kind, d, mesh,
    x, y: -view.h * 0.6, z: rnd(-1.6, 1.6),
    vx: rnd(-2.2, 2.2), vy: Math.sqrt(2 * G * apex), vz: 0,
    rx: rnd(-2.4, 2.4), ry: rnd(-2.4, 2.4), r: d.r, alive: true
  });
}

function newHalf() {
  const group = new THREE.Group();
  const a = new THREE.Group();
  const b = new THREE.Group();
  const aMesh = new THREE.Mesh(KINDS.apple.halfA, KINDS.apple.halfMat);
  const aCap = new THREE.Mesh(KINDS.apple.capGeo, KINDS.apple.capMat);
  const bMesh = new THREE.Mesh(KINDS.apple.halfB, KINDS.apple.halfMat);
  const bCap = new THREE.Mesh(KINDS.apple.capGeo, KINDS.apple.capMat);
  aMesh.rotation.y = Math.PI / 2;
  bMesh.rotation.y = Math.PI / 2;
  aCap.rotation.y = Math.PI / 2;
  bCap.rotation.y = Math.PI / 2;
  a.add(aMesh); a.add(aCap);
  b.add(bMesh); b.add(bCap);
  group.add(a); group.add(b);
  group.visible = false;
  scene.add(group);
  const h = { group, a, b, aMesh, aCap, bMesh, bCap, life: 0, max: 1.5 };
  halves.push(h);
  return h;
}
for (let i = 0; i < 26; i++) newHalf();

function splitFruit(f, angle) {
  f.alive = false;
  scene.remove(f.mesh);
  const h = halves.find((x) => x.life <= 0) || halves[0];
  const d = f.d;
  h.aMesh.geometry = d.halfA; h.aCap.geometry = d.capGeo;
  h.bMesh.geometry = d.halfB; h.bCap.geometry = d.capGeo;
  h.aMesh.material = d.halfMat; h.bMesh.material = d.halfMat;
  h.aCap.material = d.capMat; h.bCap.material = d.capMat;
  h.group.visible = true;
  h.group.position.set(f.x, f.y, f.z);
  h.group.rotation.set(0, 0, angle);
  h.a.position.set(0, 0, 0);
  h.b.position.set(0, 0, 0);
  h.a.rotation.set(0, 0, 0);
  h.b.rotation.set(0, 0, 0);
  h.life = h.max;
  const ax = angle + Math.PI / 2;
  h.vx = Math.cos(ax) * 2.4 + f.vx * 0.4;
  h.vy = Math.sin(ax) * 2.4 + f.vy * 0.35 + 1.4;
  h.spinA = rnd(-3.2, 3.2);
  h.spinB = rnd(-3.2, 3.2);
  h.sep = 0;
}

// ------------------------------------------------------------------ audio
const A = { ctx: null, on: true, master: null };
function audioInit() {
  if (A.ctx) { if (A.ctx.state === 'suspended') A.ctx.resume(); return; }
  const C = window.AudioContext || window.webkitAudioContext;
  if (!C) return;
  A.ctx = new C();
  A.master = A.ctx.createGain();
  A.master.gain.value = 0.9;
  A.master.connect(A.ctx.destination);
}
function noiseBurst(dur, freq, gain, type, q) {
  if (!A.ctx || !A.on) return;
  const ctx = A.ctx;
  const n = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.2);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = type || 'bandpass';
  f.frequency.value = freq;
  f.Q.value = q == null ? 1.1 : q;
  const g = ctx.createGain();
  g.gain.value = gain;
  src.connect(f); f.connect(g); g.connect(A.master || ctx.destination);
  src.start();
}
function tone(freq, dur, gain, type, glide) {
  if (!A.ctx || !A.on) return;
  const ctx = A.ctx;
  const o = ctx.createOscillator();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(freq, ctx.currentTime);
  o.frequency.exponentialRampToValueAtTime(Math.max(40, freq * (glide || 0.6)), ctx.currentTime + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
  o.connect(g); g.connect(A.master || ctx.destination);
  o.start();
  o.stop(ctx.currentTime + dur + 0.02);
}
let lastWhoosh = 0;
function whoosh(intensity) {
  const t = performance.now();
  if (t - lastWhoosh < 110) return;
  lastWhoosh = t;
  noiseBurst(0.16, 1400 + intensity * 2400, 0.03 + intensity * 0.06, 'bandpass', 0.8);
}

// ------------------------------------------------------------------ input
let phoneAt = 0;
const mouse = { down: false, x: 0, y: 0, px: 0, py: 0 };

canvas.addEventListener('mousemove', (e) => {
  mouse.x = (e.clientX / window.innerWidth - 0.5) * view.w;
  mouse.y = -(e.clientY / window.innerHeight - 0.5) * view.h;
});
canvas.addEventListener('mousedown', () => { mouse.down = true; audioInit(); });
window.addEventListener('mouseup', () => { mouse.down = false; });
canvas.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  if (!t) return;
  mouse.x = (t.clientX / window.innerWidth - 0.5) * view.w;
  mouse.y = -(t.clientY / window.innerHeight - 0.5) * view.h;
  mouse.down = true; audioInit();
}, { passive: true });
canvas.addEventListener('touchmove', (e) => {
  const t = e.touches[0];
  if (!t) return;
  mouse.x = (t.clientX / window.innerWidth - 0.5) * view.w;
  mouse.y = -(t.clientY / window.innerHeight - 0.5) * view.h;
}, { passive: true });
canvas.addEventListener('touchend', () => { mouse.down = false; }, { passive: true });

function pointerToSword() {
  let dx = mouse.x - PIVOT.x;
  let dy = mouse.y - PIVOT.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) { dx = 0; dy = 1; }
  setSwordDir(dx, dy, 0);
}

// ------------------------------------------------------------------- hud
function setText(id, v) { const n = el(id); if (n && n.textContent !== String(v)) n.textContent = String(v); }
function paintLives() {
  const kids = el('lives').children;
  for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('dead', i >= S.lives);
}
function comboPopup(n) {
  const c = el('combo');
  c.textContent = n + ' COMBO';
  c.classList.remove('show');
  void c.offsetWidth;
  c.classList.add('show');
}
function flash(color) {
  const f = el('flash');
  f.style.background = `radial-gradient(circle at 50% 60%, ${color}, rgba(255,60,90,0) 68%)`;
  f.classList.remove('hit');
  void f.offsetWidth;
  f.classList.add('hit');
}

// ------------------------------------------------------------------ link
let link = null, hostCode = null, tries = 0;
function setStatus(t, ok) { const s = el('status'); s.textContent = t; s.classList.toggle('ok', !!ok); }

function hostStart() {
  tries++;
  hostCode = makeCode();
  const base = location.pathname.replace(/[^/]*$/, '');
  const url = location.origin + base + 'c.html?c=' + hostCode;
  el('url').textContent = url;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    el('qr').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  } catch (e) { console.error('qr', e); }
  setStatus('Waiting for your phone...', false);
  if (link) link.destroy();
  link = new HostLink(hostCode);
  link.on('phone', () => {
    setStatus('Phone connected. Tap START on your phone.', true);
    el('conn').classList.add('on');
    el('connText').textContent = 'phone connected';
    audioInit();
  });
  link.on('phonedrop', () => {
    el('conn').classList.remove('on');
    el('connText').textContent = 'phone disconnected';
  });
  link.on('input', (m) => {
    phoneAt = performance.now();
    if (Array.isArray(m.q) && m.q.length === 4) {
      const q = new THREE.Quaternion(m.q[1], m.q[2], m.q[3], m.q[0]).normalize();
      setSwordQuat(q);
      return;
    }
    if (typeof m.x === 'number') {
      const dx = (m.x - 0.5) * view.w - PIVOT.x;
      const dy = -(m.y - 0.5) * view.h - PIVOT.y;
      setSwordDir(dx, dy, 0);
    }
  });
  link.on('event', (m) => {
    phoneAt = performance.now();
    if (m.e === 'start' || m.e === 'restart') begin();
  });
  link.on('hosterror', (e) => { if (e === 'unavailable-id' && tries < 4) setTimeout(hostStart, 300); });
  link.start();
  if (!window.__hi) window.__hi = setInterval(() => { if (link) link.send({ t: 'hi' }); }, 2500);
}

function begin() {
  if (S.mode === 'playing') return;
  S.mode = 'playing';
  S.score = 0; S.lives = 5; S.combo = 0; S.elapsed = 0; S.spawnIn = 0.4;
  for (const f of fruits) { f.alive = false; scene.remove(f.mesh); }
  fruits.length = 0;
  for (const h of halves) { h.life = 0; h.group.visible = false; }
  hideDrops();
  el('start').classList.add('hidden');
  el('over').classList.add('hidden');
  el('hud').classList.remove('hidden');
  paintLives();
  setText('score', 0);
  audioInit();
  if (link) link.send({ t: 'ev', e: 'go' });
}

function gameOver() {
  S.mode = 'over';
  if (S.score > S.best) {
    S.best = S.score;
    try { localStorage.setItem('slice.best', String(S.best)); } catch (e) {}
  }
  el('finalScore').textContent = String(S.score);
  el('over').classList.remove('hidden');
  if (link) link.send({ t: 'ev', e: 'over', sc: S.score });
  tone(220, 0.5, 0.16, 'sawtooth', 0.5);
}

// ----------------------------------------------------------------- update
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

let lastCutSent = 0;

function onCut(f, angle) {
  splitFruit(f, angle);
  const t = performance.now();
  S.combo = t - S.comboAt < 820 ? S.combo + 1 : 1;
  S.comboAt = t;
  const gain = 10 * Math.min(S.combo, 8);
  S.score += gain;
  setText('score', S.score);
  if (S.combo >= 2) comboPopup(S.combo);

  const hex = '#' + new THREE.Color(f.d.juice).getHexString();
  burst(f.x, f.y, f.z, f.d.juice, 20 + Math.min(10, S.combo * 3), 7.2);
  mist(f.x, f.y, f.z, f.d.juice);
  splashRing(f.x, f.y, f.z, f.d.juice);
  scorePop(f.x, f.y, '+' + gain, hex);
  lensSplat(((f.x / view.w) + 0.5) * window.innerWidth, (-(f.y / view.h) + 0.5) * window.innerHeight, hex);
  flash(`rgba(255,${120 + Math.random() * 60 | 0},90,.22)`);
  S.hitstop = 0.055;
  S.shake = Math.min(1.1, 0.35 + bladeState.heat * 0.7);
  bladeState.heat = Math.min(1, bladeState.heat + 0.35);

  noiseBurst(0.2, 700 + Math.random() * 500, 0.14, 'bandpass', 0.9);
  noiseBurst(0.09, 2600, 0.05, 'highpass', 0.6);
  tone(560 + Math.min(S.combo, 6) * 95, 0.14, 0.055, 'triangle', 0.75);
  if (S.combo >= 3) tone(880 + S.combo * 40, 0.2, 0.035, 'sine', 1.1);
  if (link && t - lastCutSent > 80) { lastCutSent = t; link.send({ t: 'ev', e: 'cut', n: S.combo }); }
}

function update(dt) {
  const now = performance.now();
  const phoneActive = now - phoneAt < 1200;

  if (phoneActive) {
    // orientation comes from the phone
  } else if (mouse.down || mouse.x !== mouse.px || mouse.y !== mouse.py) {
    mouse.px = mouse.x; mouse.py = mouse.y;
    pointerToSword();
  }
  updateSword(dt);
  if (bladeState.heat > 0.25) whoosh(bladeState.heat);

  // camera: shake plus a little parallax from the blade so the layers separate
  const sh = S.shake;
  S.shake = Math.max(0, S.shake - dt * 3.4);
  const sx = (Math.random() - 0.5) * sh * 0.9;
  const sy = (Math.random() - 0.5) * sh * 0.9;
  camera.position.x = sx + bladeState.dir.x * 0.5;
  camera.position.y = sy + clamp(bladeState.dir.y, -1, 1) * 0.25;
  camera.lookAt(bladeState.dir.x * 0.25, 0, 0);

  backdrop.position.x = -bladeState.dir.x * 1.6;
  backdrop.position.y = -bladeState.dir.y * 0.6;
  dustFar.p.position.x = -bladeState.dir.x * 1.1;
  dustNear.p.position.x = -bladeState.dir.x * 2.6;
  haze.p.position.x = -bladeState.dir.x * 4.2;

  if (S.hitstop > 0) { S.hitstop -= dt; }

  if (S.mode === 'playing') {
    S.elapsed += dt;
    S.spawnIn -= dt;
    if (S.spawnIn <= 0) {
      const n = Math.random() < 0.45 ? 2 : 1;
      for (let i = 0; i < n; i++) spawnFruit();
      S.spawnIn = Math.max(0.5, 1.3 - S.elapsed * 0.012) + rnd(0, 0.4);
    }
  }

  const frozen = S.hitstop > 0;
  const step = frozen ? 0 : dt;

  for (let i = fruits.length - 1; i >= 0; i--) {
    const f = fruits[i];
    f.vy -= G * step;
    f.x += f.vx * step; f.y += f.vy * step;
    f.mesh.position.set(f.x, f.y, f.z);
    f.mesh.rotation.x += f.rx * step;
    f.mesh.rotation.y += f.ry * step;

    if (S.mode === 'playing' && !frozen && bladeState.heat > 0.04) {
      const hit = segDist(f.x, f.y, bladeState.base.x, bladeState.base.y, bladeState.tip.x, bladeState.tip.y);
      if (hit < f.r * 0.95) {
        const ang = Math.atan2(bladeState.tip.y - bladeState.base.y, bladeState.tip.x - bladeState.base.x);
        onCut(f, ang);
        fruits.splice(i, 1);
        continue;
      }
    }
    if (f.y < -view.h * 0.58) {
      f.alive = false;
      scene.remove(f.mesh);
      fruits.splice(i, 1);
      if (S.mode === 'playing') {
        S.lives--;
        paintLives();
        flash('rgba(255,60,90,.34)');
        S.shake = 0.7;
        noiseBurst(0.32, 150, 0.13, 'lowpass', 0.7);
        tone(120, 0.3, 0.1, 'sine', 0.5);
        if (S.lives <= 0) gameOver();
      }
    }
  }

  for (const h of halves) {
    if (h.life <= 0) continue;
    h.life -= dt;
    h.vy -= G * 0.9 * dt;
    h.group.position.x += h.vx * dt;
    h.group.position.y += h.vy * dt;
    h.sep += dt;
    h.a.position.x = Math.min(1.0, h.sep * 1.7);
    h.b.position.x = -Math.min(1.0, h.sep * 1.7);
    h.a.rotation.x += h.spinA * dt;
    h.b.rotation.x += h.spinB * dt;
    const k = Math.max(0, h.life / h.max);
    h.group.scale.setScalar(0.6 + k * 0.4);
    if (h.life <= 0) h.group.visible = false;
  }

  let anyDrop = false;
  for (let i = 0; i < DROPS; i++) {
    const d = drops[i];
    if (d.life <= 0) continue;
    anyDrop = true;
    d.life -= dt;
    d.vy -= 26 * dt;
    d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
    const k = Math.max(0, d.life / d.max);
    const s = d.s * (0.3 + k * 0.7);
    if (d.life <= 0) { _m.makeScale(0, 0, 0); }
    else { _m.makeScale(s, s * (0.8 + k * 0.5), s); _m.setPosition(d.x, d.y, d.z); }
    dropMesh.setMatrixAt(i, _m);
  }
  if (anyDrop || window.__dropsDirty) {
    dropMesh.instanceMatrix.needsUpdate = true;
    window.__dropsDirty = anyDrop;
  }

  for (const s of mists) {
    if (s.life <= 0) { s.visible = false; continue; }
    s.visible = true;
    s.life -= dt;
    const k = Math.max(0, s.life / s.max);
    s.material.opacity = k * 0.5;
    s.scale.setScalar(2.2 + (1 - k) * 3.6);
  }

  for (let i = rings.length - 1; i >= 0; i--) {
    const r = rings[i];
    r.life -= dt;
    const k = Math.max(0, r.life / r.max);
    r.mesh.scale.setScalar(0.6 + (1 - k) * 3.6);
    r.mesh.material.opacity = k * 0.85;
    if (r.life <= 0) { scene.remove(r.mesh); r.mesh.geometry.dispose(); r.mesh.material.dispose(); rings.splice(i, 1); }
  }

  el('conn').classList.toggle('on', phoneActive);
  if (phoneActive) setText('connText', 'phone connected');
}

const clock = { last: performance.now() };
let netT = 0, fpsT = 0, fpsN = 0;
function frame(now) {
  const dt = Math.min(0.05, Math.max(0, (now - clock.last) / 1000));
  clock.last = now;
  if (!window.__freeze) update(dt);
  netT += dt;
  if (netT > 0.2 && link) {
    netT = 0;
    link.send({ t: 'st', m: S.mode, sc: S.score, best: S.best, lv: S.lives, cb: S.combo });
  }
  // if the machine cannot hold a frame rate, drop the bloom pass
  fpsT += dt; fpsN++;
  if (fpsT > 2.5) {
    const fps = fpsN / fpsT;
    if (fps < 34 && FX.on) { FX.on = false; }
    else if (fps > 52 && !FX.on && window.__allowBloom !== false) { FX.on = true; }
    fpsT = 0; fpsN = 0;
    window.__fps = fps;
  }
  renderFrame();
  requestAnimationFrame(frame);
}

window.addEventListener('keydown', (e) => { audioInit(); if (e.key === 'r' || e.key === 'R') begin(); });
window.addEventListener('beforeunload', () => { if (link) link.destroy(); });
window.__S = S;
window.__begin = begin;
window.__blade = bladeState;
window.__rig = rig;
window.__link = () => link;
window.__setFX = (v) => { FX.on = v; };
window.__freeze = false;
window.__trail = { mesh: trailMesh, core: coreMesh, hist: trailHist, geo: trailGeo };

el('best').textContent = String(S.best);
hostStart();
requestAnimationFrame(frame);
