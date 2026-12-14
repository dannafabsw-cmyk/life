/* The ring. Behind every page: a dark room with a cold teal undertone, slow drifting haze, fine grain, and one big
   ring of light with a light sweeping round it, like a restart spinner (the same background as the intro video).
   At the top of a page the ring is a horizon low on the screen: a planet's edge with a soft atmosphere,
   which fades away as you scroll. As you scroll it rises straight up the middle,
   closing from a horizon into a whole ring, and by the footer it has drawn in to a power symbol (a gap at the top,
   lit amber) behind "reset the trenches." Stars twinkle behind it all, and every so often a meteor crosses on an amber
   tail. Scrolling gives the sweeping light a push. Specks of dust drift through
   it all, a few glowing, and the pointer turns the ring's light a little towards itself.
   One WebGL canvas fixed behind the page draws the ring and the haze, a 2D canvas the dust. Both are made once and
   live on as you move between pages (js/nav.js). Decoration only: it reads nothing and sends nothing. With "reduce
   motion" on it holds still; without WebGL the page keeps its plain gradient.
*/
const still = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const coarse = () => !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);

let made = false;
export function dive() {
  if (!document.body || made) return;
  made = true;
  if (!ring()) document.documentElement.classList.add('no-gl');
  dust();
}

/* ---------- the ring ---------- */
const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;      // canvas pixels
uniform float uS;       // canvas pixels per CSS pixel
uniform float uT;       // seconds
uniform vec2 uC;        // the ring's centre (CSS pixels, y down)
uniform float uR;       // its radius (CSS pixels)
uniform float uGap;     // 0 a full ring, 1 a power symbol (gap at the top)
uniform float uI;       // brightness
uniform float uAmb;     // 0 teal, 1 amber
uniform float uSpin;    // where the sweeping light is (radians, 0 at the top)
uniform float uMet;     // 1 shows the meteors, 0 holds them back (reduce motion)
uniform float uEcho;    // 1 at the top of the page: the planet's edge and its atmosphere; 0 once you scroll

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y); }
float fbm(vec2 p) { float a = .5, s = 0.; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return s; }

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uS;    // CSS pixels, y down
  vec2 view = uRes / uS;
  vec2 uv = px / view.y;
  // the room: near-black with a cold teal undertone, a little lighter in the middle
  vec3 col = mix(vec3(.006, .020, .025), vec3(.014, .050, .060), smoothstep(1.25, 0., length((px - view * vec2(.5, .44)) / (view * vec2(.78, .88)))));
  // slow drifting haze
  vec2 q = uv * 1.5 + vec2(uT * .025, -uT * .012);
  float f = fbm(q + 1.3 * vec2(fbm(q * 1.6 + uT * .04), fbm(q * 1.6 - uT * .03 + 5.2)));
  col += vec3(.020, .070, .080) * smoothstep(.25, .9, f) * 1.3;
  // the ring: a thin bright line, its glow, and a light sweeping round it
  vec2 d = px - uC;
  float r = length(d), dist = abs(r - uR);
  float ang = atan(d.x, -d.y);
  float gap = mix(1., smoothstep(.13, .30, abs(ang)), uGap);
  float sw1 = pow(.5 + .5 * cos(ang - uSpin), 7.);
  float sw2 = pow(.5 + .5 * cos(ang + uSpin * .62 + 2.1), 12.);
  float lit = (.28 + 1.5 * sw1 + .7 * sw2) * uI;
  vec3 teal = vec3(.50, .90, .93), amber = vec3(1., .66, .10);
  vec3 rc = mix(teal, amber, clamp(uAmb * (.55 + .9 * sw1), 0., 1.));
  float lw = max(1.7, 1.1 / uS);                                     // keep the line crisp but never thinner than a pixel
  float core = exp(-pow(dist / lw, 2.)), g1 = exp(-dist / 10.), g2 = exp(-dist / 70.), g3 = exp(-dist / 320.);
  col += rc * lit * (gap * (core * 1.25 + g1 * .42) + mix(.35, 1., gap) * g2 * .16) + rc * uI * g3 * .07;
  col += rc * uI * .05 * smoothstep(.2, .9, f) * exp(-dist / 260.);
  // at the top of the page the ring is a planet's edge: the body below it a shade darker and a soft atmosphere
  // glowing up off it
  if (uEcho > 0.) {
    float out_ = r - uR;
    col *= 1. - uEcho * .28 * smoothstep(0., 60., -out_);
    col += teal * uEcho * (.10 * exp(-max(out_, 0.) / 170.) * step(0., out_) + .05 * exp(-max(out_, 0.) / 520.));
  }
  // stars, sharp and twinkling, and every so often a meteor crossing on an amber tail (built on Meteora);
  // none on the planet below the horizon at the top of the page
  float sky = mix(1., smoothstep(0., 30., r - uR), uEcho);
  vec2 cell = floor(px / 26.), fr = fract(px / 26.);
  float sh = hash(cell);
  if (sh > .72) {
    vec2 sp = vec2(hash(cell + 3.1), hash(cell + 7.7));
    float dd = length((fr - sp) * 26.), b = (sh - .72) / .28;
    col += vec3(.80, .95, 1.) * exp(-dd * dd / (.45 + b * .9)) * b * (.55 + .45 * sin(uT * (1. + b * 3.) + sh * 40.)) * .7 * sky;
  }
  for (int i = 0; i < 2; i++) {
    float fi = float(i), per = 7.5 + fi * 3.7;
    float cyc = uT / per + fi * .43, seed = floor(cyc) + fi * 17.;
    float life = fract(cyc) * per / 1.7;                            // each one crosses in 1.7 seconds
    if (life < 1. && uMet > .5) {
      vec2 st = view * vec2(.30 + .85 * hash(vec2(seed, 1.)), -.04 + .30 * hash(vec2(seed, 2.)));
      vec2 dir = normalize(vec2(-1., .42));
      vec2 rel = px - (st + dir * life * view.x * .55);
      float along = dot(rel, -dir), perp = abs(dot(rel, vec2(-dir.y, dir.x)));
      float len = 260. + 140. * hash(vec2(seed, 3.));
      float tail = step(0., along) * (1. - smoothstep(0., len, along));
      float fade = sin(life * 3.14159);
      col += mix(vec3(1.), amber, smoothstep(0., len * .7, along)) * exp(-perp * perp / 1.6) * tail * tail * fade * 1.1 * sky;
      col += vec3(1., .95, .85) * exp(-dot(rel, rel) / 14.) * fade * 1.4 * sky;
    }
  }
  // a camera, not an eye: vignette, tone and grain
  vec2 v = (px - view * .5) / (view * vec2(.6, .76)); col *= 1. - .38 * dot(v, v);
  col = 1. - exp(-col * 1.5);
  col += (hash(gl_FragCoord.xy + fract(uT) * 91.7) - .5) * .028;
  gl_FragColor = vec4(col, 1.);
}`;

function shader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('reset: the ring shader didn’t compile', gl.getShaderInfoLog(s)); return null; }
  return s;
}

const ease = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const mix = (a, b, x) => a + (b - a) * x;

/* where the ring sits as you scroll, always on the middle line of the screen. Its top edge climbs from low on the
   screen to near the top while its radius shrinks, so the horizon closes into a whole ring and then draws in;
   past the middle it lights up amber and opens the power symbol's gap. */
function placeAt(p, W, H) {
  const L = Math.max(W, H), phone = W < 720;
  const e = ease(Math.min(1, Math.max(0, p)));
  const R = mix(1.05, .24, e) * L * (phone ? 1.3 : 1);
  const top = mix(.84, .20, ease(Math.min(1, p * 1.15))) * H;          // where the ring's top edge sits
  const late = Math.min(1, Math.max(0, (p - .62) / .38));
  return { x: W / 2, y: top + R, r: R, gap: ease(late), i: mix(.80, .52, Math.sin(Math.min(1, p) * Math.PI)) + .28 * late, amb: mix(.22, .72, ease(late)) };
}

function ring() {
  const cv = document.createElement('canvas');
  cv.className = 'water';
  cv.setAttribute('aria-hidden', 'true');
  let gl = null;
  try { gl = cv.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' }); } catch { gl = null; }
  if (!gl) return false;
  const vs = shader(gl, gl.VERTEX_SHADER, VERT), fs = shader(gl, gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return false;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const k of ['uRes', 'uS', 'uT', 'uC', 'uR', 'uGap', 'uI', 'uAmb', 'uSpin', 'uEcho', 'uMet']) U[k] = gl.getUniformLocation(prog, k);
  document.body.prepend(cv);
  document.documentElement.classList.add('gl');

  const phone = coarse(), calm = still();
  // the haze is soft and needs few pixels, but the ring's line wants to stay sharp: a little under the screen's own
  const scale = phone ? Math.min(1, (window.devicePixelRatio || 1) * .6) : Math.min(1.25, (window.devicePixelRatio || 1) * .75);
  let W = 0, H = 0, raf = 0, last = 0, lost = false, deep = 0, shown = false, aim = 0, turn = 0, push = 0, lastScroll = window.scrollY;
  const now = () => (Date.now() / 1000) % 1800;            // the same light at the same moment on every page
  const size = () => {
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.max(2, Math.round(W * scale)); cv.height = Math.max(2, Math.round(H * scale));
    gl.viewport(0, 0, cv.width, cv.height);
  };
  const scrolled = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
  };
  const draw = () => {
    if (lost) return;
    const p = deep += (scrolled() - deep) * (calm ? 1 : .08);    // eased, so a jump glides
    turn += (aim - turn) * .04;
    // scrolling gives the light a push that fades out
    const dy = window.scrollY - lastScroll; lastScroll = window.scrollY;
    if (!calm && Math.abs(dy) < innerHeight) push += dy * .0016;
    const k = placeAt(p, W, H), t = calm ? 200 : now();
    gl.uniform2f(U.uRes, cv.width, cv.height);
    gl.uniform1f(U.uS, cv.width / W);
    gl.uniform1f(U.uT, t);
    gl.uniform2f(U.uC, k.x, k.y);
    gl.uniform1f(U.uR, k.r);
    gl.uniform1f(U.uGap, k.gap);
    gl.uniform1f(U.uI, k.i);
    gl.uniform1f(U.uAmb, k.amb);
    gl.uniform1f(U.uSpin, t * .7 + 1.2 + turn + push);
    gl.uniform1f(U.uEcho, Math.max(0, 1 - p * 3.5));
    gl.uniform1f(U.uMet, calm ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const frame = t => {
    raf = requestAnimationFrame(frame);
    if (phone && t - last < 32) return;                      // 30 frames a second is plenty on a phone
    last = t;
    draw();
    if (!shown) { shown = true; cv.classList.add('on'); }    // fade in over the page's matching colours
  };
  size();
  window.addEventListener('resize', () => { size(); if (calm) draw(); });
  document.addEventListener('reset:page', () => { if (calm) draw(); });
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); lost = true; cancelAnimationFrame(raf); cv.remove(); document.documentElement.classList.replace('gl', 'no-gl'); });
  if (calm) { window.addEventListener('scroll', draw, { passive: true }); draw(); cv.classList.add('on'); return true; }
  // the pointer pulls the sweeping light a little towards itself
  window.addEventListener('pointermove', e => {
    const k = placeAt(deep, W, H);
    const a = Math.atan2(e.clientX - k.x, -(e.clientY - k.y));
    aim = Math.sin(a - (now() * .7 + 1.2 + push)) * .35;
  }, { passive: true });
  raf = requestAnimationFrame(frame);
  return true;
}

/* ---------- dust: specks drifting slowly, nearer ones bigger, brighter and faster ---------- */
function dust() {
  const cv = document.createElement('canvas');
  cv.className = 'snow';
  cv.setAttribute('aria-hidden', 'true');
  const ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) return;
  document.body.prepend(cv);
  let W = 0, H = 0, flakes = [], raf = 0, lastY = window.scrollY, last = 0;
  /* one in ten specks glows teal (one in forty amber) and slowly brightens and dims */
  const make = () => {
    const z = Math.random(), k = Math.random();
    return { x: Math.random() * W, y: Math.random() * H, z, r: .45 + z * 1.5, v: -(3 + z * 9), a: (.1 + z * .42) * .55, s: Math.random() * 6.3, w: .25 + Math.random() * .6,
      glow: k < 1 / 40 ? 'amber' : k < 1 / 10 ? 'cyan' : null, ph: Math.random() * 6.3 };
  };
  const sprite = color => {                                  // a soft dot, drawn once and stamped
    const c = document.createElement('canvas'); c.width = c.height = 48;
    const g = c.getContext('2d'), gr = g.createRadialGradient(24, 24, 0, 24, 24, 24);
    gr.addColorStop(0, color); gr.addColorStop(.18, color); gr.addColorStop(.42, color.replace(/,\s*1\)$/, ', .32)')); gr.addColorStop(1, color.replace(/,\s*1\)$/, ', 0)'));
    g.fillStyle = gr; g.fillRect(0, 0, 48, 48);
    return c;
  };
  const SPRITE = { cyan: sprite('rgba(140, 245, 235, 1)'), amber: sprite('rgba(255, 196, 70, 1)') };
  const size = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(130, (W * H) / 10000));
    while (flakes.length < n) flakes.push(make());
    flakes.length = n;
  };
  const draw = (t = 0) => {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#CDEEEE';
    for (const f of flakes) {
      const x = f.x + Math.sin(f.s) * 5 * f.z;
      if (f.glow) {
        const size = 7 + f.z * 12;
        ctx.globalAlpha = (.35 + .4 * f.z) * (.55 + .45 * Math.sin(t * .0009 * (1 + f.w) + f.ph));
        ctx.drawImage(SPRITE[f.glow], x - size / 2, f.y - size / 2, size, size);
        continue;
      }
      ctx.globalAlpha = f.a;
      ctx.beginPath();
      ctx.arc(x, f.y, f.r, 0, 6.2832);
      ctx.fill();
    }
  };
  const frame = t => {
    const dt = last ? Math.min(.05, (t - last) / 1000) : 0;
    last = t;
    let dy = window.scrollY - lastY;                       // scrolling moves the nearer specks a little (parallax)
    lastY = window.scrollY;
    if (Math.abs(dy) > H) dy = 0;                           // a new page starts at the top: no rush of dust
    const span = H + 8;
    for (const f of flakes) {
      f.y += f.v * dt - dy * (.05 + f.z * .2);
      f.s += dt * f.w;
      if (f.y > H + 4 || f.y < -4) {                       // wrap round, keeping the spread even after a big jump
        f.y = ((((f.y + 4) % span) + span) % span) - 4;
        f.x = Math.random() * W;
      }
    }
    draw(t);
    raf = requestAnimationFrame(frame);
  };
  size();
  window.addEventListener('resize', () => { size(); if (!raf) draw(); });
  if (still()) { draw(); return; }
  raf = requestAnimationFrame(frame);
}
