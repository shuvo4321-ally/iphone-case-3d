import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// ---------- constants (mm) ----------
const TB = 1.2;         // case back thickness
const LIP = 0.7;        // lip height above the screen
const RB = 1.6;         // outer bend radius back -> wall
const TEX_PX_PER_MM = 12;
const PRINT_ROUGH = 0.28;

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.NeutralToneMapping;   // Khronos PBR Neutral: keeps product and print colours true
renderer.toneMappingExposure = 0.58;   // calibrated: a lit, camera-facing matte surface renders at its own colour (grey 127 -> 127)
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#ececea');
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

function makeCamCtl(el) {   // one camera + orbit controls per view (compare mode has two, each turned on its own)
  const cam = new THREE.PerspectiveCamera(30, 1, 1, 5000), ctl = new OrbitControls(cam, el);
  ctl.enableDamping = true; ctl.dampingFactor = 0.08; ctl.minDistance = 40; ctl.maxDistance = 900;
  return [cam, ctl];
}
let [camera, controls] = makeCamCtl(canvas);

const key = new THREE.DirectionalLight(0xffffff, 1.2); key.position.set(150, 220, 300); scene.add(key);
const rim = new THREE.DirectionalLight(0xffffff, 0.6); rim.position.set(-250, -100, -200); scene.add(rim);
scene.add(new THREE.AmbientLight(0xffffff, 0.25));

let root = new THREE.Group(); scene.add(root);
const VER = new URL(import.meta.url).search;   // ?v=N from index.html, so data files update together with the script
let MODELS = [], model = null, colorIdx = 0, designImg = null, designName = '';
let caseGroup = null, phoneGroup = null, printMat = null, texCanvas = null, texture = null, layout = null;

// ---------- compare mode: two independent sides; the globals above always hold the side being edited ----------
let sides = [], active = 0, compare = false;
function saveSide(o) { Object.assign(o, { model, colorIdx, designImg, designName, caseGroup, phoneGroup, printMat, texCanvas, texture, layout, root, camera, controls }); }
function loadSide(o) { ({ model, colorIdx, designImg, designName, caseGroup, phoneGroup, printMat, texCanvas, texture, layout, root, camera, controls } = o); }
const curSide = () => sides[active];
function runOn(o, fn) {          // run fn with side o's state loaded (for image loads that finish after the user switched sides)
  const cur = sides[active];
  if (!o || o === cur) return fn();
  saveSide(cur); loadSide(o); try { fn(); } finally { saveSide(o); loadSide(cur); }
}
const forEachSide = (fn) => compare ? sides.forEach(o => runOn(o, fn)) : fn();
const badgeEl = () => (compare && active === 1) ? $('badgeB') : $('badge');

// ---------- geometry helpers (template coords: mm, y down) ----------
function rrect(x0, y0, w, h, E, n = 3, k = 28) {
  E = Math.min(E, w / 2 - 0.01, h / 2 - 0.01);
  const C = [[x0 + w - E, y0 + E], [x0 + w - E, y0 + h - E], [x0 + E, y0 + h - E], [x0 + E, y0 + E]];
  const S = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
  const pts = [];
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i <= k; i++) {
      const t = S[c] + (Math.PI / 2) * i / k, co = Math.cos(t), si = Math.sin(t);
      const x = C[c][0] + E * Math.sign(co) * Math.pow(Math.abs(co), 2 / n);
      const y = C[c][1] + E * Math.sign(si) * Math.pow(Math.abs(si), 2 / n);
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(last[0] - x, last[1] - y) > 1e-4) pts.push([x, y]);
    }
  }
  if (Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 1e-4) pts.pop();
  return pts;
}
function circlePts(cx, cy, r, k = 48) { const p = []; for (let i = 0; i < k; i++) { const t = -Math.PI / 2 + 2 * Math.PI * i / k; p.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); } return p; }
function resample(pts, step) {           // even spacing along a closed polygon
  const out = []; const n = pts.length; let carry = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let t = carry; while (t < L) { out.push([a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]); t += step; }
    carry = t - L;
  }
  return out;
}
function normals(pts) {                  // outward normals for a clockwise (y-down) polygon
  const n = pts.length, N = [];
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n], q = pts[(i + 1) % n];
    let dx = q[0] - p[0], dy = q[1] - p[1]; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    N.push([dy, -dx]);
  }
  return N;
}
const offset = (pts, N, d) => pts.map((p, i) => [p[0] + N[i][0] * d, p[1] + N[i][1] * d]);

// ---------- layout ----------
function makeLayout(m) {
  const [aw, ah] = m.area, [cw, ch] = m.case;
  const mx = (aw - cw) / 2, my = (ah - ch) / 2;
  const gapX = (cw - m.W) / 2, gapY = (ch - m.H) / 2;
  const tw = Math.max(1.0, Math.min(gapX, gapY));
  const pxo = mx + gapX, pyo = my + gapY;           // phone top-left (back view) in template mm
  const Hc = TB + m.D + LIP;
  const P = resample(rrect(mx, my, cw, ch, m.corner + gapX, m.n, 40), 0.6);
  const N = normals(P);
  // drop repeated points: a stadium hole (r = w/2) has zero-length straight edges, whose duplicate points give NaN
  // normals and break the triangulation of the case surface across the cutout
  const dedupe = (pts) => pts.filter((q, i) => { const o = pts[(i + 1) % pts.length]; return Math.hypot(q[0] - o[0], q[1] - o[1]) > 1e-4; });
  const holes = m.holes.map(h => dedupe(h.kind === 'rr' ? rrect(pxo + h.x, pyo + h.y, h.w, h.h, h.r, 2, 16) : circlePts(pxo + h.x, pyo + h.y, h.r)));
  return { aw, ah, cw, ch, mx, my, tw, pxo, pyo, Hc, P, N, holes };
}
const toXY = (L, p) => new THREE.Vector2(p[0] - L.aw / 2, L.ah / 2 - p[1]);
const uvOf = (L, tx, ty) => [tx / L.aw, 1 - ty / L.ah];

// strip mesh: rows = profile samples, columns = outline points (closed)
function stripGeometry(L, base, Nrm, profile, withUV) {
  const n = base.length, m = profile.length;
  const pos = new Float32Array(n * m * 3), uv = new Float32Array(n * m * 2);
  for (let j = 0; j < m; j++) {
    const { o, z, s } = profile[j];
    for (let i = 0; i < n; i++) {
      const k = j * n + i, b = base[i], nn = Nrm[i];
      const tx = b[0] + nn[0] * o, ty = b[1] + nn[1] * o;
      pos[k * 3] = tx - L.aw / 2; pos[k * 3 + 1] = L.ah / 2 - ty; pos[k * 3 + 2] = z;
      if (withUV) { const ux = b[0] + nn[0] * s, uy = b[1] + nn[1] * s; const [u, v] = uvOf(L, ux, uy); uv[k * 2] = u; uv[k * 2 + 1] = v; }
    }
  }
  const idx = [];
  for (let j = 0; j < m - 1; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + (i + 1) % n, c = (j + 1) * n + i, d = (j + 1) * n + (i + 1) % n;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function faceGeometry(L, outline, holes, z, withUV) {
  const shape = new THREE.Shape(outline.map(p => toXY(L, p)));
  for (const h of holes) shape.holes.push(new THREE.Path(h.map(p => toXY(L, p))));
  const g = new THREE.ShapeGeometry(shape, 1);
  const pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    pos.setZ(i, z);
    if (withUV) { const tx = pos.getX(i) + L.aw / 2, ty = L.ah / 2 - pos.getY(i); const [u, v] = uvOf(L, tx, ty); uv.setXY(i, u, v); }
  }
  g.computeVertexNormals();
  return g;
}

function holeTube(L, hole, z0, z1) {
  const n = hole.length, pos = [], idx = [];
  for (const z of [z0, z1]) for (const p of hole) pos.push(p[0] - L.aw / 2, L.ah / 2 - p[1], z);
  for (let i = 0; i < n; i++) { const a = i, b = (i + 1) % n, c = n + i, d = n + (i + 1) % n; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// ---------- side openings (buttons, port) ----------
// BURGA-style two-layer case: the printed hard shell has rounded openings at the buttons and the bottom port, and the
// black TPU inner layer fills them (flush pads with raised button covers). Each opening is a rounded rectangle in
// (s = arc length along the case outline, z), wrapped onto the real wall so it follows the corner curve; the same
// mapping cuts the print (alpha mask) and places the pads.
function outlineArc(L) {
  const P = L.P, n = P.length, cum = [0];
  for (let i = 1; i <= n; i++) { const a = P[i - 1], b = P[i % n]; cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const at = (s) => {   // [x, y, nx, ny] on the outline at arc length s (template mm)
    let lo = 0, hi = n; while (hi - lo > 1) { const md = (lo + hi) >> 1; if (cum[md] <= s) lo = md; else hi = md; }
    const t = (s - cum[lo]) / ((cum[lo + 1] - cum[lo]) || 1), a = P[lo], b = P[(lo + 1) % n], na = L.N[lo], nb = L.N[(lo + 1) % n];
    const nx = na[0] + (nb[0] - na[0]) * t, ny = na[1] + (nb[1] - na[1]) * t, l = Math.hypot(nx, ny) || 1;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, nx / l, ny / l];
  };
  const proj = (x, y) => {   // arc length of the outline point nearest (x, y)
    let best = 1e9, bs = 0;
    for (let i = 0; i < n; i++) {
      const a = P[i], b = P[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)), d = Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y);
      if (d < best) { best = d; bs = cum[i] + t * Math.sqrt(l2); }
    }
    return bs;
  };
  return { at, proj };
}
const rrClamp = (s0, s1, z0, z1, r) => Math.min(r, (z1 - z0) / 2, (s1 - s0) / 2);
function rrSpan(s, s0, s1, z0, z1, r) {   // z extent of a rounded rectangle at s
  r = rrClamp(s0, s1, z0, z1, r);
  const d = Math.max(0, s0 + r - s, s - (s1 - r)), h = d > 0 ? r - Math.sqrt(Math.max(0, r * r - d * d)) : 0;
  return [z0 + h, z1 - h];
}
function rrPerim(s0, s1, z0, z1, r) {
  r = rrClamp(s0, s1, z0, z1, r);
  const pts = [], C = [[s1 - r, z1 - r, 0], [s0 + r, z1 - r, Math.PI / 2], [s0 + r, z0 + r, Math.PI], [s1 - r, z0 + r, 1.5 * Math.PI]];
  for (const [cs, cz, a0] of C) for (let i = 0; i <= 8; i++) { const a = a0 + (Math.PI / 2) * i / 8; pts.push([cs + r * Math.cos(a), cz + r * Math.sin(a)]); }
  return resample(pts, 0.25);
}
// rounded-rect slab on the wall between offsets oBot..oTop (o > 0 = outward of the shell surface)
function wallSlab(L, arc, s0, s1, z0, z1, r, oBot, oTop, mat) {
  const pos = [], idx = [];
  const v = (s, z, o) => { const [px, py, nx, ny] = arc.at(s); pos.push(px + nx * o - L.aw / 2, L.ah / 2 - (py + ny * o), z); return pos.length / 3 - 1; };
  const n = Math.max(2, Math.ceil((s1 - s0) / 0.3)); let prev = null;
  for (let i = 0; i <= n; i++) {
    const s = s0 + (s1 - s0) * i / n, [lo, hi] = rrSpan(s, s0, s1, z0, z1, r), a = v(s, lo, oTop), b = v(s, hi, oTop);
    if (prev) idx.push(prev[0], a, prev[1], prev[1], a, b);
    prev = [a, b];
  }
  const per = rrPerim(s0, s1, z0, z1, r), m = per.length, base = pos.length / 3;
  for (const [s, z] of per) v(s, z, oTop);
  for (const [s, z] of per) v(s, z, oBot);
  for (let i = 0; i < m; i++) { const j = (i + 1) % m; idx.push(base + i, base + j, base + m + i, base + j, base + m + j, base + m + i); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}
// openings of the current model: arc ranges, z ranges, and what fills them
function sideOpenings(L, arc, m) {
  const D = L.Hc - TB - LIP, zc = -(TB + D / 2), hO = Math.min(D * 0.62, 5.4);
  const toArc = (e, a) => e === 'R' ? arc.proj(L.mx + L.cw, L.pyo + a) : e === 'L' ? arc.proj(L.mx, L.pyo + a) : arc.proj(L.pxo + a, L.my + L.ch);
  const range = (e, a0, a1) => { const p = toArc(e, a0), q = toArc(e, a1); return [Math.min(p, q), Math.max(p, q)]; };
  return (m.sides || []).map(sd => {
    const [s0, s1] = range(sd.e, sd.a0, sd.a1);
    return { sd, s0, s1, z0: zc - hO / 2, z1: zc + hO / 2, zc, hO, r: Math.min(hO / 2, 2.2),
      bumps: (sd.bumps || []).map(([b0, b1]) => range(sd.e, b0, b1)),
      port: sd.port ? range(sd.e, sd.port.c - sd.port.w / 2, sd.port.c + sd.port.w / 2) : null,
      dots: sd.grille ? (() => { const out = [], c = sd.port.c, keep = sd.port.w / 2 + 2.6; for (let a = sd.grille[0] + 0.6; a <= sd.grille[1] - 0.6; a += 1.75) if (Math.abs(a - c) > keep) out.push(toArc(sd.e, a)); return out; })() : [],
      toArc };
  });
}
function buildOpenings(L, arc, ops) {
  const grp = new THREE.Group();
  const tpu = new THREE.MeshPhysicalMaterial({ color: 0x161616, roughness: 0.5, clearcoat: 0.25, clearcoatRoughness: 0.4, side: THREE.DoubleSide });
  const ctl = new THREE.MeshPhysicalMaterial({ color: 0x3b3e44, roughness: 0.18, metalness: 0.35, clearcoat: 1, side: THREE.DoubleSide });   // Camera Control cover
  const hole = new THREE.MeshBasicMaterial({ color: 0x030303, side: THREE.DoubleSide });
  const GAP = 0.15, TOP = 0.06, BACKO = -0.9;   // seam to the print, pad slightly proud, pad reaches into the shell
  for (const op of ops) {
    const { sd, z0, z1, zc, hO } = op, s0 = op.s0 + GAP, s1 = op.s1 - GAP, pz0 = z0 + GAP, pz1 = z1 - GAP, r = op.r - GAP;
    if (sd.k === 'switch') {   // open slot: recessed black floor + walls, the switch itself inside
      grp.add(wallSlab(L, arc, s0, s1, pz0, pz1, r, -0.7, 0, tpu));
      for (const [b0, b1] of op.bumps) grp.add(wallSlab(L, arc, b0 + 0.8, b1 - 0.8, zc - 0.8, zc + 0.8, 0.5, -0.7, -0.15, ctl));
      continue;
    }
    grp.add(wallSlab(L, arc, s0, s1, pz0, pz1, r, BACKO, TOP, tpu));
    if (sd.k === 'port') {
      if (op.port) grp.add(wallSlab(L, arc, op.port[0], op.port[1], zc - sd.port.h / 2, zc + sd.port.h / 2, sd.port.h / 2, TOP + 0.005, TOP + 0.02, hole));
      for (const s of op.dots) grp.add(wallSlab(L, arc, s - 0.55, s + 0.55, zc - 0.55, zc + 0.55, 0.55, TOP + 0.005, TOP + 0.02, hole));
      continue;
    }
    const bh = Math.max(1.4, hO - 1.9);
    for (const [b0, b1] of op.bumps) grp.add(wallSlab(L, arc, b0 + 0.2, b1 - 0.2, zc - bh / 2, zc + bh / 2, bh / 2, TOP, TOP + (sd.k === 'camctl' ? 0.25 : 0.55), sd.k === 'camctl' ? ctl : tpu));
  }
  return grp;
}

// ---------- case ----------
function buildCase(L) {
  const grp = new THREE.Group();
  const rl = L.tw / 2;
  // printed outer profile: back flat edge -> bend -> wall -> over the lip to its top
  const prof = []; let s = 0, prev = null;
  const push = (o, z) => { if (prev) s += Math.hypot(o - prev.o, z - prev.z); prof.push({ o, z, s }); prev = { o, z }; };
  for (let i = 0; i <= 10; i++) { const a = (Math.PI / 2) * i / 10; push(-RB + RB * Math.sin(a), -RB + RB * Math.cos(a)); }
  const zl = -(L.Hc - rl);
  for (let i = 1; i <= 6; i++) push(0, -RB + (zl + RB) * i / 6);
  const A_SPLIT = Math.PI * 0.22;   // print stops just past the outer edge of the lip; black inner layer forms the front rim
  for (let i = 1; i <= 6; i++) { const a = A_SPLIT * i / 6; push(-rl + rl * Math.cos(a), zl - rl * Math.sin(a)); }
  // shift profile so offsets are relative to outline P, flat edge starts at -RB
  const outer = stripGeometry(L, L.P, L.N, prof.map(p => ({ o: p.o, z: p.z, s: p.s - RB })), true);
  const Q = offset(L.P, L.N, -RB);
  const RIM_W = 1.0, RIM_H = 1.5, RIM_R = 0.45;
  const rimBase = L.holes.map(h => offset(h, normals(h), RIM_W));
  const back = faceGeometry(L, Q, [], 0, true);   // holes are cut with an alpha mask (holeMask), not triangulated
  // side openings: map each opening's outline on the wall to print-template coords (same unfolding as the wall's UVs)
  const arc = outlineArc(L), ops = model ? sideOpenings(L, arc, model) : [];
  const sWall = (z) => prof[10].s + (-RB - z) - RB;   // print offset beyond outline P at depth z on the straight wall
  const openPolys = ops.map(op => rrPerim(op.s0, op.s1, op.z0, op.z1, op.r).map(([s, z]) => { const [px, py, nx, ny] = arc.at(s), w = sWall(z); return [px + nx * w, py + ny * w]; }));

  texCanvas = document.createElement('canvas');
  texCanvas.width = Math.round(L.aw * TEX_PX_PER_MM); texCanvas.height = Math.round(L.ah * TEX_PX_PER_MM);
  texture = new THREE.CanvasTexture(texCanvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  // Camera cutouts as alpha masks in template space. Triangulating the back faces around the holes failed when a hole
  // (plus its rim) comes close to the edge of the flat back, leaving a strip of print across the cutout.
  const holeMask = (polys) => {
    const cv = document.createElement('canvas'), k = TEX_PX_PER_MM;
    cv.width = texCanvas.width; cv.height = texCanvas.height;
    const c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height); c.fillStyle = '#000';
    for (const h of polys) { c.beginPath(); h.forEach((q, i) => i ? c.lineTo(q[0] * k, q[1] * k) : c.moveTo(q[0] * k, q[1] * k)); c.closePath(); c.fill(); }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.NoColorSpace; return t;
  };
  printMat = new THREE.MeshPhysicalMaterial({ map: texture, alphaMap: holeMask([...rimBase, ...openPolys]), alphaTest: 0.5, roughness: PRINT_ROUGH, clearcoat: 0.8, clearcoatRoughness: 0.12, side: THREE.FrontSide });
  const black = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.62, metalness: 0.0, side: THREE.DoubleSide });
  const blackBack = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.62, metalness: 0.0, side: THREE.DoubleSide, alphaMap: holeMask(L.holes), alphaTest: 0.5 });

  const backMesh = new THREE.Mesh(back, printMat);
  const outerMesh = new THREE.Mesh(outer, printMat);
  outerMesh.material = printMat;
  // black inner: lip inner half, inner wall, inner back face, camera hole walls
  const iprof = [];
  for (let i = 0; i <= 12; i++) { const a = A_SPLIT + (Math.PI - A_SPLIT) * i / 12; iprof.push({ o: -rl + rl * Math.cos(a), z: zl - rl * Math.sin(a), s: 0 }); }
  for (let i = 1; i <= 4; i++) iprof.push({ o: -L.tw, z: zl + (-TB - zl) * i / 4, s: 0 });
  const inner = stripGeometry(L, L.P, L.N, iprof, false);
  const innerBack = faceGeometry(L, offset(L.P, L.N, -L.tw), [], -TB, true);
  grp.add(backMesh, outerMesh, new THREE.Mesh(inner, black), new THREE.Mesh(innerBack, blackBack));
  // raised protective rim around each camera cutout (black inner layer comes through), rounded top, then the cutout wall
  const rimMat = new THREE.MeshPhysicalMaterial({ color: 0x121212, roughness: 0.45, clearcoat: 0.3, side: THREE.DoubleSide });
  const rprof = [{ o: RIM_W, z: 0 }, { o: RIM_W, z: RIM_H - RIM_R }];
  for (let i = 1; i <= 6; i++) { const a = (Math.PI / 2) * i / 6; rprof.push({ o: RIM_W - RIM_R + RIM_R * Math.cos(a), z: RIM_H - RIM_R + RIM_R * Math.sin(a) }); }
  for (let i = 0; i <= 6; i++) { const a = Math.PI / 2 + (Math.PI / 2) * i / 6; rprof.push({ o: RIM_R + RIM_R * Math.cos(a), z: RIM_H - RIM_R + RIM_R * Math.sin(a) }); }
  rprof.push({ o: 0, z: -TB });
  for (const h of L.holes) { const hr = resample(h, 0.35); grp.add(new THREE.Mesh(stripGeometry(L, hr, normals(hr), rprof.map(q => ({ ...q, s: 0 })), false), rimMat)); }
  grp.add(buildOpenings(L, arc, ops));
  return grp;
}

// ---------- phone ----------
function shade(hex, f) { const c = new THREE.Color(hex); const hsl = {}; c.getHSL(hsl); c.setHSL(hsl.h, hsl.s, Math.max(0, Math.min(1, hsl.l * f))); return c; }
// Measured on-screen response (sRGB 0-255) at input grey 0, 0.05 ... 1.0, read off the phone in the Back view
// (matte: iPhone 15 back, gloss: iPhone 15 camera plateau, alu: iPhone 17 Pro plateau; ti: a camera-facing plate).
// calib() inverts these so the phone shows the colour sampled from Apple's product photos.
const RESP = {
  matte: [9, 13, 19, 27, 38, 52, 68, 82, 97, 111, 125, 138, 152, 165, 179, 192, 205, 219, 231, 237, 242],
  gloss: [3, 5, 10, 18, 30, 44, 60, 75, 91, 105, 119, 132, 146, 159, 173, 185, 199, 212, 225, 234, 240],
  alu: [24, 27, 33, 41, 52, 66, 80, 93, 106, 119, 133, 145, 158, 170, 183, 194, 207, 219, 230, 236, 240],
  ti: [3, 4, 8, 14, 23, 35, 48, 63, 77, 90, 102, 114, 126, 137, 147, 158, 168, 177, 186, 195, 203],
};
function calib(hex, kind) {
  const c = new THREE.Color(hex), r = RESP[kind];
  if (!r) return c;
  const s = {}; c.getRGB(s, THREE.SRGBColorSpace);
  const inv = (v) => { v *= 255; if (v <= r[0]) return 0; for (let i = 0; i < r.length - 1; i++) if (v <= r[i + 1]) return (i + (v - r[i]) / (r[i + 1] - r[i])) / (r.length - 1); return 1; };
  return new THREE.Color().setRGB(inv(s.r), inv(s.g), inv(s.b), THREE.SRGBColorSpace);
}
function frameMaterial(kind, hex, raw = false) {
  if (kind === 'steel') return new THREE.MeshPhysicalMaterial({ color: new THREE.Color(hex), metalness: 1, roughness: 0.1, clearcoat: 0.4, clearcoatRoughness: 0.05 });   // polished stainless steel
  if (kind === 'ti') return new THREE.MeshPhysicalMaterial({ color: raw ? new THREE.Color(hex) : calib(hex, 'ti'), metalness: 0.45, roughness: 0.35 });                                    // brushed titanium
  return new THREE.MeshPhysicalMaterial({ color: raw ? new THREE.Color(hex) : calib(hex, 'alu'), metalness: 0.35, roughness: 0.4, clearcoat: 0.15 });                                      // anodised / bead-blasted aluminium
}
function glassMaterial(finish, hex, raw = false) {
  const c = raw ? new THREE.Color(hex) : calib(hex, finish === 'matte' ? 'matte' : 'gloss');
  return finish === 'matte'
    ? new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, metalness: 0.0, sheen: 0.3, sheenRoughness: 0.8 })                         // textured matte glass
    : new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.05, metalness: 0.0, clearcoat: 1, clearcoatRoughness: 0.02 });                // polished glass
}
const lathe = (pts, seg = 64) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
let _glyphTex = null;
function glyphTexture() {
  if (_glyphTex) return _glyphTex;
  const cv = document.createElement('canvas'); cv.width = cv.height = 256; const c = cv.getContext('2d');
  c.fillStyle = '#060607'; c.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 13; y++) for (let x = 0; x < 13; x++) {
    const px = 22 + x * 17.8, py = 22 + y * 17.8; if (Math.hypot(px - 128, py - 128) > 112) continue;
    c.fillStyle = '#2b2b2e'; c.beginPath(); c.arc(px, py, 5.2, 0, Math.PI * 2); c.fill();
  }
  _glyphTex = new THREE.CanvasTexture(cv); _glyphTex.colorSpace = THREE.SRGBColorSpace; return _glyphTex;
}
// one camera element (lens / flash / sensor / mic / glyph) built along +Y, then turned to face +Z
function cameraPart(l, ringMat) {
  const g = new THREE.Group(), R = l.d / 2;
  const coverGlass = (r, y) => {     // sapphire crystal cover: slight dome, real reflections, anti-reflective coating sheen
    const Rs = r * 5, th = Math.asin(Math.min(0.99, r / Rs));
    const geo = new THREE.SphereGeometry(Rs, 64, 8, 0, Math.PI * 2, 0, th);
    geo.translate(0, -Rs * Math.cos(th) + y, 0);
    g.add(new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0, transmission: 1, thickness: 0.4, ior: 1.77,
      transparent: true, clearcoat: 1, clearcoatRoughness: 0, iridescence: 0.4, iridescenceIOR: 1.3, iridescenceThicknessRange: [400, 480],
      specularIntensity: 1, envMapIntensity: 1.6 })));
  };
  if (l.type === 'lens') {
    const h = l.h, ri = R * 0.8, rg = R * 0.68;
    g.add(new THREE.Mesh(lathe([[ri, h], [R - 0.35, h], [R - 0.12, h - 0.06], [R, h - 0.3], [R, 0]]), ringMat));               // metal housing
    g.add(new THREE.Mesh(lathe([[ri, h], [ri, h - 0.3], [rg, h - 0.4], [rg * 0.98, h - 0.45]]), new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.55 })));
    const elem = new THREE.Mesh(new THREE.CircleGeometry(rg, 64), new THREE.MeshPhysicalMaterial({ color: 0x020206, roughness: 0.1, metalness: 0.2,
      iridescence: 0.55, iridescenceIOR: 1.6, iridescenceThicknessRange: [380, 520], clearcoat: 1, envMapIntensity: 0.7 }));
    elem.rotation.x = -Math.PI / 2; elem.position.y = h - 0.45; g.add(elem);
    for (const [f, col] of [[0.62, 0x14161c], [0.38, 0x1d2029]]) {   // inner lens element rings
      const t = new THREE.Mesh(new THREE.TorusGeometry(rg * f, rg * 0.035, 8, 64), new THREE.MeshPhysicalMaterial({ color: col, metalness: 0.9, roughness: 0.2, iridescence: 0.7 }));
      t.rotation.x = -Math.PI / 2; t.position.y = h - 0.43; g.add(t);
    }
    const pupil = new THREE.Mesh(new THREE.CircleGeometry(rg * 0.2, 48), new THREE.MeshStandardMaterial({ color: 0x010102, roughness: 0.3 }));
    pupil.rotation.x = -Math.PI / 2; pupil.position.y = h - 0.42; g.add(pupil);
    coverGlass(ri, h - 0.04);
  } else if (l.type === 'flash' || l.type === 'sensor') {
    const h = 0.55, ri = R * 0.86;
    g.add(new THREE.Mesh(lathe([[ri, h], [R - 0.15, h], [R, h - 0.15], [R, 0]], 48), ringMat));
    const disk = new THREE.Mesh(new THREE.CircleGeometry(ri, 48), l.type === 'flash'
      ? new THREE.MeshPhysicalMaterial({ color: 0xf1ead6, roughness: 0.75, emissive: 0x1a1710, sheen: 0.6 })      // frosted flash diffuser
      : new THREE.MeshPhysicalMaterial({ color: 0x050506, roughness: 0.15, metalness: 0.3, iridescence: 0.6 }));  // LiDAR window
    disk.rotation.x = -Math.PI / 2; disk.position.y = h - 0.2; g.add(disk);
    coverGlass(ri, h - 0.03);
  } else if (l.type === 'glyph') {
    const disk = new THREE.Mesh(new THREE.CircleGeometry(R, 72), new THREE.MeshPhysicalMaterial({ map: glyphTexture(), roughness: 0.25, clearcoat: 1 }));
    disk.rotation.x = -Math.PI / 2; disk.position.y = 0.25; g.add(disk);
    g.add(new THREE.Mesh(lathe([[R, 0.3], [R + 0.4, 0.3], [R + 0.6, 0]], 72), ringMat));
    coverGlass(R, 0.32);
  } else {   // microphone hole
    const r = Math.max(R, 0.5);
    g.add(new THREE.Mesh(lathe([[r + 0.15, 0.02], [r, 0.0], [r, -0.6], [0.001, -0.6]], 32), new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.8 })));
  }
  g.rotation.x = Math.PI / 2;   // +Y (out of the part) -> +Z (out of the phone back)
  return g;
}
const _photoTex = {};
function photoTexture(url) {
  if (_photoTex[url]) return _photoTex[url];
  const t = new THREE.TextureLoader().load(url);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return (_photoTex[url] = t);
}
// Part of polygon `poly` (template mm) inside the case camera opening it overlaps most, shrunk by `inset` mm (room for the
// extrusion bevel). Both shapes are convex (rounded rectangles / stadiums), so the overlap is the convex hull of the
// densely resampled points of each shape that lie inside the other - no dependence on which way an outline runs.
function clipToHoles(L, poly, inset) {
  const inPoly = (x, y, P) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  const area = (P) => { let a = 0; for (let i = 0, j = P.length - 1; i < P.length; j = i++) a += P[j][0] * P[i][1] - P[i][0] * P[j][1]; return Math.abs(a / 2); };
  const hull = (pts) => {
    pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
    for (const p of pts) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (const p of pts.reverse()) { while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  };
  const A = resample(poly, 0.25);
  let best = poly, bestA = 0;
  for (const h of L.holes) {
    const w1 = offset(h, normals(h), -inset), w2 = offset(h, normals(h), inset);
    const win = resample(area(w1) < area(w2) ? w1 : w2, 0.25);   // the shrunk one, whichever way the outline runs
    const pts = [...A.filter(q => inPoly(q[0], q[1], win)), ...win.filter(q => inPoly(q[0], q[1], A))];
    if (pts.length < 3) continue;
    const c = hull(pts), a = area(c);
    if (a > bestA) { bestA = a; best = c; }
  }
  return best;
}

function buildPhone(L, m, col) {
  const grp = new THREE.Group(), fin = m.finish || { frame: 'alu', back: 'gloss', plateau: 'gloss' };
  const cBack = col.back || col.hex, cPlat = col.plateau || cBack, cFrame = col.frame || cBack;   // colours sampled from Apple photos
  const fit = col.fit || {};   // per-colour material values fitted so the Back view matches the photo exactly
  const outline = rrect(L.pxo, L.pyo, m.W, m.H, m.corner, m.n, 32);
  const shape = new THREE.Shape(outline.map(p => toXY(L, p)));
  const bev = 0.5;
  const body = new THREE.ExtrudeGeometry(shape, { depth: m.D - 2 * bev, bevelEnabled: true, bevelThickness: bev, bevelSize: 0.45, bevelSegments: 4, curveSegments: 6 });
  body.translate(0, 0, -TB - m.D + bev);
  const frameMat = fin.frame === 'alu-unibody' && fit.plateau ? frameMaterial(fin.frame, fit.plateau, true) : frameMaterial(fin.frame, cFrame);
  grp.add(new THREE.Mesh(body, frameMat));
  if (col.tex) {
    // Real photo of this phone's back (Nano Banana from Apple's product photo, colour-corrected to Apple's sampled
    // colour): shown unlit and un-tone-mapped so its pixels appear exactly as in the photo, camera included.
    const shp = new THREE.Shape(rrect(L.pxo + 0.6, L.pyo + 0.6, m.W - 1.2, m.H - 1.2, m.corner - 0.6, m.n, 32).map(p => toXY(L, p)));
    const g = new THREE.ShapeGeometry(shp, 24), pos = g.attributes.position, uv = new Float32Array(pos.count * 2);
    for (let k = 0; k < pos.count; k++) {
      const xmm = pos.getX(k) + L.aw / 2 - L.pxo, ymm = L.ah / 2 - pos.getY(k) - L.pyo;
      uv[2 * k] = xmm / m.W; uv[2 * k + 1] = 1 - ymm / m.H;
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.translate(0, 0, -TB + 0.02);
    grp.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: photoTexture(col.tex + VER), toneMapped: false })));
  } else {
    const backGlass = faceGeometry(L, rrect(L.pxo + 0.6, L.pyo + 0.6, m.W - 1.2, m.H - 1.2, m.corner - 0.6, m.n, 32), [], -TB + 0.02, false);
    grp.add(new THREE.Mesh(backGlass, fin.frame === 'alu-unibody' ? frameMat : glassMaterial(fin.back, fit.back || cBack, !!fit.back)));
  }
  const scr = faceGeometry(L, rrect(L.pxo + 0.9, L.pyo + 0.9, m.W - 1.8, m.H - 1.8, m.corner - 0.9, m.n, 32), [], -TB - m.D - 0.03, false);
  grp.add(new THREE.Mesh(scr, new THREE.MeshPhysicalMaterial({ color: 0x050507, roughness: 0.04, metalness: 0.1, clearcoat: 1, side: THREE.DoubleSide })));
  if (col.tex) return grp;   // the photo already shows the real camera
  let zTop = -TB;
  if (m.plateau) {
    const p = m.plateau, ph = 1.6;
    // Only the part of the bump inside the case's camera opening can be seen: the case edge overlaps the rest. Drawing the
    // whole bump made it poke up through the print on every model (the opening is smaller than the bump).
    const ps = new THREE.Shape(clipToHoles(L, rrect(L.pxo + p.x, L.pyo + p.y, p.w, p.h, p.r, 2, 20), 0.55).map(q => toXY(L, q)));
    const pg = new THREE.ExtrudeGeometry(ps, { depth: ph - 0.8, bevelEnabled: true, bevelThickness: 0.4, bevelSize: 0.4, bevelSegments: 4, curveSegments: 10 });
    pg.translate(0, 0, -TB + 0.4);
    grp.add(new THREE.Mesh(pg, fin.plateau === 'metal' ? frameMaterial(fin.frame, fit.plateau || cPlat, !!fit.plateau) : glassMaterial(fin.plateau, fit.plateau || cPlat, !!fit.plateau)));
    zTop = -TB + ph;
  }
  // lens housings: colour-matched aluminium on base models, polished/brushed metal on Pro models
  const ringMat = frameMaterial(fin.frame === 'alu-unibody' ? 'alu' : fin.frame, fin.frame === 'alu' ? cPlat : cFrame);
  for (const l of m.lenses) {
    const part = cameraPart({ ...l, h: m.plateau ? 1.15 : 1.9 }, ringMat);
    part.position.set(L.pxo + l.x - L.aw / 2, L.ah / 2 - (L.pyo + l.y), zTop);
    grp.add(part);
  }
  return grp;
}

// ---------- texture ----------
function drawTexture() {
  if (!texCanvas) return;
  const L = layout, c = texCanvas.getContext('2d'), W = texCanvas.width, H = texCanvas.height, k = TEX_PX_PER_MM;
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H);
  if (designImg) c.drawImage(designImg, 0, 0, W, H);
  if ($('guides').checked) {
    c.lineWidth = 3; c.strokeStyle = '#ff2d8a';
    const path = (pts) => { c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(p[0] * k, p[1] * k) : c.moveTo(p[0] * k, p[1] * k)); c.closePath(); c.stroke(); };
    path(L.P); L.holes.forEach(path);
    c.setLineDash([12, 10]); c.strokeStyle = '#00a0e9';
    path(offset(L.P, L.N, -3)); c.setLineDash([]);
  }
  texture.needsUpdate = true;
}

let _sampleSrc = null;
function sampleDesign() {          // sample.svg (gingham print), cover-fitted to this phone's template so its squares stay square
  const side = curSide();
  const draw = (src) => runOn(side, () => {
    const L = layout, k = TEX_PX_PER_MM, cv = document.createElement('canvas');
    cv.width = Math.round(L.aw * k); cv.height = Math.round(L.ah * k);
    const c = cv.getContext('2d'), sc = Math.max(cv.width / src.naturalWidth, cv.height / src.naturalHeight);
    const w = src.naturalWidth * sc, h = src.naturalHeight * sc;
    c.drawImage(src, (cv.width - w) / 2, (cv.height - h) / 2, w, h);
    const img = new Image(); img.onload = () => runOn(side, () => { designImg = img; designName = 'sample'; if (curSide() === side || !compare) updateInfo(); drawTexture(); }); img.src = cv.toDataURL();
  });
  if (_sampleSrc) return draw(_sampleSrc);
  const s = new Image(); s.onload = () => { _sampleSrc = s; draw(s); }; s.src = 'sample.svg' + VER;
}

function loadFile(f) {
  const url = URL.createObjectURL(f), side = curSide();
  const img = new Image();
  img.onload = () => runOn(side, () => {
    designImg = img; designName = f.name; designImg._file = true; if (curSide() === side || !compare) updateInfo(img); drawTexture();
  });
  img.onerror = () => { $('fileInfo').innerHTML = '<span class="warn">Could not read that file. For SVG, export with width/height set (e.g. in mm).</span>'; };
  img.src = url;
}

function updateInfo(img) {
  const L = layout, pxW = Math.round(L.aw * 300 / 25.4), pxH = Math.round(L.ah * 300 / 25.4);
  $('sizeInfo').innerHTML = `Design canvas for <b>${model.name}</b>: <b>${L.aw} × ${L.ah} mm</b> (${pxW} × ${pxH} px at 300 dpi). Case back ${L.cw.toFixed(1)} × ${L.ch.toFixed(1)} mm, centred.` + (model.templateExact ? '' : ' <span class="warn">(estimated template)</span>');
  if (!designImg) { $('fileInfo').textContent = 'No design loaded: showing a blank white case.'; return; }
  let msg = `Loaded: <b>${designName}</b>`;
  if (img && img.naturalWidth && img.naturalHeight) {
    const r1 = img.naturalWidth / img.naturalHeight, r0 = L.aw / L.ah;
    if (Math.abs(r1 / r0 - 1) > 0.02) msg += `<br><span class="warn">Its shape (${img.naturalWidth}×${img.naturalHeight}) doesn't match ${L.aw}×${L.ah} mm, so it is stretched to fit.</span>`;
  }
  $('fileInfo').innerHTML = msg;
}

function templateSVG() {
  const L = layout, d = (pts) => 'M' + pts.map(p => `${p[0].toFixed(3)},${p[1].toFixed(3)}`).join(' L') + ' Z';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${L.aw}mm" height="${L.ah}mm" viewBox="0 0 ${L.aw} ${L.ah}">
  <title>${model.name} 3D sublimation template ${L.aw}x${L.ah} mm</title>
  <rect width="${L.aw}" height="${L.ah}" fill="#ffffff"/>
  <g id="case-outline-hide-before-print" fill="none" stroke="#000" stroke-width="0.25">
    <path d="${d(L.P)}"/>
    ${L.holes.map(h => `<path d="${d(h)}"/>`).join('\n    ')}
  </g>
</svg>`;
}

// ---------- scene assembly ----------
function rebuild() {
  if (caseGroup) { root.remove(caseGroup); disposeTree(caseGroup); }
  if (phoneGroup) { root.remove(phoneGroup); disposeTree(phoneGroup); }
  layout = makeLayout(model);
  caseGroup = buildCase(layout); root.add(caseGroup);
  phoneGroup = buildPhone(layout, model, model.colors[colorIdx]); phoneGroup.visible = $('showPhone').checked; root.add(phoneGroup);
  // centre the assembly on the case centre
  root.position.set(-(layout.mx + layout.cw / 2 - layout.aw / 2), (layout.my + layout.ch / 2 - layout.ah / 2), layout.Hc / 2);
  drawTexture(); updateInfo(designImg && designName !== 'sample' ? designImg : null);
  badgeEl().textContent = `${model.name} · ${model.colors[colorIdx].name}`;
}
function disposeTree(o) { o.traverse(x => { if (x.geometry) x.geometry.dispose(); if (x.material && x.material !== printMat) x.material.dispose?.(); }); }

function setColor(i) {
  colorIdx = i;
  [...$('swatches').children].forEach((b, j) => b.classList.toggle('on', j === i));
  $('colorName').textContent = model.colors[i].name;
  if (phoneGroup) { root.remove(phoneGroup); disposeTree(phoneGroup); }
  phoneGroup = buildPhone(layout, model, model.colors[i]); phoneGroup.visible = $('showPhone').checked; root.add(phoneGroup);
  badgeEl().textContent = `${model.name} · ${model.colors[i].name}`;
}

function renderSwatches() {
  const sw = $('swatches'); sw.innerHTML = '';
  model.colors.forEach((c, i) => { const b = document.createElement('button'); b.className = 'sw'; b.title = c.name; b.style.background = c.hex; b.onclick = () => setColor(i); sw.appendChild(b); });
  [...sw.children].forEach((b, j) => b.classList.toggle('on', j === colorIdx));
  $('colorName').textContent = model.colors[colorIdx].name;
}

function setActive(i) {          // pick which side the sidebar edits
  if (!compare || i === active) return;
  saveSide(sides[active]); active = i; loadSide(sides[i]);
  syncSideUI();
}
function syncSideUI() {          // sidebar + highlight follow the side being edited
  const i = active;
  $('model').value = model.id; renderSwatches();
  updateInfo(designImg && designImg._file ? designImg : null);
  document.querySelectorAll('[data-side]').forEach(b => b.classList.toggle('on', +b.dataset.side === i));
  $('frameA').classList.toggle('on', i === 0); $('frameB').classList.toggle('on', i === 1);
  $('badge').classList.toggle('on', i === 0); $('badgeB').classList.toggle('on', i === 1);
}

function setCompare(on) {
  if (on === compare) return;
  if (on) {
    sides = [{}]; saveSide(sides[0]);
    const [cam, ctl] = makeCamCtl($('paneB'));
    cam.position.copy(camera.position); ctl.target.copy(controls.target); ctl.update();
    const b = { model, colorIdx, designImg, designName, caseGroup: null, phoneGroup: null, printMat: null, texCanvas: null, texture: null, layout: null, root: new THREE.Group(), camera: cam, controls: ctl };
    scene.add(b.root); sides.push(b);
    compare = true; document.body.classList.add('compare'); $('compareBtn').classList.add('primary'); $('compareBtn').textContent = 'Exit compare';
    active = 1; loadSide(b);
    rebuild(); setColor((colorIdx + 1) % model.colors.length);   // start the right side on the next colour so the difference shows
    syncSideUI(); resize();
  } else {
    setActive(0);
    const b = sides[1]; scene.remove(b.root); disposeTree(b.root); b.printMat?.dispose(); b.texture?.dispose(); b.controls.dispose();
    sides = []; compare = false; root.visible = true;
    document.body.classList.remove('compare'); $('compareBtn').classList.remove('primary'); $('compareBtn').textContent = 'Compare side by side';
    $('badge').classList.remove('on'); resize();
  }
}

function setModel(id) {
  model = MODELS.find(m => m.id === id); colorIdx = 0;
  renderSwatches();
  rebuild(); setColor(0);
  if (designName === 'sample') sampleDesign();   // re-fit the sample to the new template size
}

function view(name) {
  if (name === 'camera') {          // close-up on the camera cutout
    const m = model, L = layout, p = m.plateau;
    const xs = m.lenses.map(l => l.x), ys = m.lenses.map(l => l.y);
    const cx = p ? p.x + p.w / 2 : (Math.min(...xs) + Math.max(...xs)) / 2, cy = p ? p.y + p.h / 2 : (Math.min(...ys) + Math.max(...ys)) / 2;
    const t = new THREE.Vector3(L.pxo + cx - L.aw / 2, L.ah / 2 - (L.pyo + cy), 0).add(root.position);
    controls.target.copy(t); camera.position.set(t.x + 55, t.y - 30, t.z + 120); controls.update(); return;
  }
  const d = 420; const v = { back: [0, 0, d], front: [0, 0, -d], side: [d, 0, 0], angle: [d * 0.62, d * 0.25, d * 0.74] }[name];
  camera.position.set(...v); controls.target.set(0, 0, 0); controls.update();
}

function resize() {
  const r = canvas.parentElement.getBoundingClientRect();
  renderer.setSize(r.width, r.height, false); camera.aspect = (compare ? r.width / 2 : r.width) / r.height; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

function loop() { renderFrame(true); requestAnimationFrame(loop); }
function renderFrame(tick) {
  const spin = $('spin').checked;
  if (!compare) {
    controls.autoRotate = spin; controls.autoRotateSpeed = 2.2; controls.update(); renderer.render(scene, camera);
  } else {
    const r = canvas.getBoundingClientRect(), w = r.width / 2;
    renderer.setScissorTest(true);
    sides.forEach((o, i) => {
      sides.forEach(x => { x.root.visible = x === o; });
      o.controls.autoRotate = spin; o.controls.autoRotateSpeed = 2.2; o.controls.update();
      o.camera.aspect = w / r.height; o.camera.updateProjectionMatrix();
      renderer.setViewport(i * w, 0, w, r.height); renderer.setScissor(i * w, 0, w, r.height);
      renderer.render(scene, o.camera);
    });
    sides.forEach(x => { x.root.visible = true; });
    renderer.setScissorTest(false); renderer.setViewport(0, 0, r.width, r.height);
  }
}

// ---------- UI ----------
async function init() {
  MODELS = await (await fetch('models.json' + VER)).json();
  const sel = $('model');
  const groups = {};
  for (const m of MODELS) { const g = m.id.startsWith('nothing') ? 'Nothing' : 'iPhone ' + (m.id.match(/^\d+/)?.[0] || '17'); (groups[g] ||= []).push(m); }
  for (const [g, list] of Object.entries(groups)) {
    const og = document.createElement('optgroup'); og.label = g;
    for (const m of list) { const o = document.createElement('option'); o.value = m.id; o.textContent = m.name + (m.templateExact ? '' : ' (est.)'); og.appendChild(o); }
    sel.appendChild(og);
  }
  sel.value = '17-pro-max';
  sel.onchange = () => setModel(sel.value);
  $('file').onchange = (e) => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; };
  $('sample').onclick = sampleDesign;
  $('clear').onclick = () => { designImg = null; designName = ''; updateInfo(); drawTexture(); };
  $('guides').onchange = () => forEachSide(drawTexture);
  $('showPhone').onchange = () => forEachSide(() => { if (phoneGroup) phoneGroup.visible = $('showPhone').checked; });
  $('compareBtn').onclick = () => setCompare(!compare);
  document.querySelectorAll('[data-side]').forEach(b => b.onclick = () => setActive(+b.dataset.side));
  canvas.addEventListener('pointerdown', () => setActive(0));
  $('paneB').addEventListener('pointerdown', () => setActive(1));
  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => view(b.dataset.view));
  $('dlTemplate').onclick = () => {
    const blob = new Blob([templateSVG()], { type: 'image/svg+xml' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${model.name.replace(/[^\w()]+/g, '_')}_3D_${layout.aw}x${layout.ah}mm_template.svg`; a.click();
  };
  $('shot').onclick = () => {   // in compare mode the picture holds both cases, as on screen
    if (compare) saveSide(sides[active]);
    renderFrame(); const a = document.createElement('a'); a.href = canvas.toDataURL('image/png');
    const nm = m => m.name.replace(/[^\w()]+/g, '_');
    a.download = compare ? `${nm(sides[0].model)}_vs_${nm(sides[1].model)}_compare.png` : `${nm(model)}_case_preview.png`; a.click();
  };
  // drag & drop
  const main = canvas.parentElement;
  main.addEventListener('dragover', e => { e.preventDefault(); });
  main.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (!f) return; if (compare) { const r = main.getBoundingClientRect(); setActive(e.clientX - r.left > r.width / 2 ? 1 : 0); } loadFile(f); });
  resize(); setModel('17-pro-max'); sampleDesign(); view('angle'); sides = [{}]; saveSide(sides[0]); loop();
}
init();

// ---------- debug hook (only with ?debug in the URL): used to calibrate colours ----------
if (new URLSearchParams(location.search).has('debug')) {
  window.__dbg = { RESP, THREE, scene, camera, renderer, root, controls, frameMaterial, glassMaterial, view,
    get caseGroup() { return caseGroup; }, get phoneGroup() { return phoneGroup; }, get model() { return model; }, get layout() { return layout; }, setColor: (i) => setColor(i), setModel: (id) => { $("model").value = id; setModel(id); } };
}
