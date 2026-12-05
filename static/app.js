'use strict';
/* Copyright (C) 2026 iamsad3508
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * Part of Baige (百格附着力分析). Commercial licence: see COMMERCIAL.md */
/* 百格分析 — 前端
   坐标：canvas 屏幕坐标 <-> 分析图像素坐标（图像像素 = 服务端 work 图，长边 res 指定）
   所有像素级算法在服务端（复用 crosscut.py 纯函数），前端只负责交互与显示。 */

/* 一次性/带变量的文案：T(中文, English)。静态 HTML 用 data-i18n，这里用 T 少加一堆 key。 */
const T = (window.T || ((zh, en) => (en != null ? zh : zh)));

const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

const S = {
  id: null, name: '', ow: 0, oh: 0, w: 0, h: 0, res: 'full', rot: 0,
  img: null,
  fit: 1, zoom: 1, zoomMode: 'fit', panX: 0, panY: 0, cw: 1, ch: 1, dpr: 1,
  mode: 'rect',
  rois: [], sel: -1,
  samples: [], selSample: -1,
  tol: 25, purity: 0.5, line: 1, exmode: 'width', widthTouched: false, suggRetry: false, lineSrc: 'default',
  autoTol: true, semi: true, detail: false, showOverlay: true, softOn: false, soft: null, kneeWarn: '',
  curRid: (() => { try { return localStorage.getItem('baige.curRid') || null; } catch (_) { return null; } })(),
  roiNative: true, analysis: null,
  overlayUrl: null, overlayImg: null, contourUrl: null, contourImg: null,
  rows: null, total: null, lines: [], suggest: null, suggestSrc: '',
  span: null,
  rulerHist: [], rulerFull: [], rulerLast: null, rulerSeg: null, rulerDone: null, rulerFadeT: null,
  calib: null, calibLast: null, calibMarks: null, grooveMode: false,
  calibPts: [], calibGeo: null, grooveLab: null,
  suggestHold: null,
  drag: null, busy: false, seq: 0, autoAbort: null,
  annot: { tool: 1, r: 15, strokes: [], cur: null, res: null },
  blocks: null, blocksOn: true, blocksTimer: null, ants: 0,
  blocksSeq: 0,
  grid: null, gridCells: false,
  gm: null, gmPitch: 0, gmArea: false, gmOff: { ox: 0, oy: 0, dx: [], dy: [] }, gmDrag: null,
  // 格网里「人改过」的标记：改了就不再让自动值覆盖（用户明确要求保留手改）
  gmColsManual: false, gmRowsManual: false, gmAngManual: false,
  gmCountsSig: '', gmAutoSig: '', samplesManual: false,
  gmLine: true, gmLines: null, lastGm: null,    // 默认统一走逐线四边形几何（支持非直角/不平行/不等距）
  gmLinesSig: '', gmLinesManual: false,         // 线集合是按哪个选区算的 / 是不是人手工改过的
};

/* 顶栏那些复选框：一律记住上次的选择。用户预期是"取消勾 → 刷新也还是取消"，
   以前只记住了少数几个，半自动/诊断明细每次刷新都被强制回默认。 */
const PREFKEY = { semi: 'baige.semi', detail: 'baige.detail', overlay: 'baige.overlay', roiNative: 'baige.roiNative' };
function prefGet(k, d) {
  try { const v = localStorage.getItem(PREFKEY[k]); return v === null ? d : v === '1'; } catch (_) { return d; }
}
function prefSet(k, v) { try { localStorage.setItem(PREFKEY[k], v ? '1' : '0'); } catch (_) {} }

/* ------------------------------------------------------------------ 工具 */
function post(path, body, method, signal) {
  const opt = { method: method || 'POST', headers: { 'Content-Type': 'application/json', 'X-Baige-Lang': I18N.lang } };
  if (body !== undefined) opt.body = JSON.stringify(body);
  if (signal) opt.signal = signal;
  return fetch(path, opt).then(async r => {
    if (r.status === 404) throw new Error(T('图片已过期（分析缓存被换出），请重新「打开图片」上传一次', 'The image expired (analysis cache evicted) — upload it again with “Open image”'));
    if (!r.ok) {
      // 422（pydantic）的 detail 是数组，直接显示原文用户只看到 "Input should be a valid number"，
      // 看不出是哪个输入框的锅 —— 把字段名提出来
      const txt = await r.text();
      let msg = '';
      try {
        const j = JSON.parse(txt);
        if (Array.isArray(j.detail)) {
          msg = j.detail.map(d => ((d.loc || []).slice(1).join('.') || 'body') + ': ' + d.msg).join(' / ');
        } else if (typeof j.detail === 'string') msg = j.detail;
      } catch (_) {}
      throw new Error(msg || txt.slice(0, 200) || ('HTTP ' + r.status));
    }
    return r.json();
  });
}
function fmt(n, d = 2) { return (Math.round(n * Math.pow(10, d)) / Math.pow(10, d)).toFixed(d); }
function debounce(fn, ms) {
  let t;
  const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  f.cancel = () => clearTimeout(t);          // 双指缩放时要把待发的重算掐掉
  return f;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ------------------------------------------------------------------ 画布几何 */
const cv = $('#cv'), ctx = cv.getContext('2d');
const wrap = $('#wrap');

function scale() { return S.fit * S.zoom; }
function toImg(ex, ey) { const s = scale(); return { x: (ex - S.panX) / s, y: (ey - S.panY) / s }; }
function toScreen(x, y) { const s = scale(); return { x: S.panX + x * s, y: S.panY + y * s }; }

/* 指针 → 画布逻辑坐标：用实时 rect 并按 CSS/位图比例换算，
   这样侧栏变化导致画布尺寸变动时坐标也不会跳 */
function evPos(e) {
  const r = cv.getBoundingClientRect();
  const kx = S.cw / (r.width || 1), ky = S.ch / (r.height || 1);
  return { x: (e.clientX - r.left) * kx, y: (e.clientY - r.top) * ky };
}

let resizePending = null;
/* 尺寸变化入口：必须【同步】处理。
   若推迟到 rAF，会有一帧「CSS 尺寸已变、canvas 位图还是旧尺寸」，
   浏览器把旧位图拉伸铺满 → 就是看到的跳动/重影。 */
function scheduleResize() {
  resizeCanvas();
}

function resizeCanvas() {
  if (S.drag) { resizePending = true; return; }   // 拖拽中不改几何，避免画布突然缩放
  const r = wrap.getBoundingClientRect();
  const nw = Math.max(80, Math.ceil(r.width));
  const nh = Math.max(80, Math.ceil(r.height));
  if (nw === S.cw && nh === S.ch && cv.width) return;   // 尺寸没变：不动位图、不重算，避免无谓闪烁
  const anchor = S.img ? toImg(S.cw / 2, S.ch / 2) : null;
  const zoomed = S.zoom > 1.001;
  S.dpr = Math.min(2, window.devicePixelRatio || 1);
  S.cw = nw; S.ch = nh;
  cv.width = Math.round(S.cw * S.dpr);
  cv.height = Math.round(S.ch * S.dpr);
  /* 显式像素尺寸：CSS 盒宽高与位图逻辑宽高严格相等。用 100% 时窗口宽度出现小数
     （如 1048.6px）会让浏览器每次重采样，看起来发虚、像有重影 */
  cv.style.width = S.cw + 'px';
  cv.style.height = S.ch + 'px';
  if (S.img) {
    S.fit = Math.min(S.cw / S.w, S.ch / S.h);
    if (S.zoomMode === 'px1') S.zoom = 1 / S.fit;      // 1:1 永远是 1 图像像素 = 1 屏幕像素
    else if (S.zoomMode === 'fit') S.zoom = 1;
    if (zoomed && anchor) {                // 缩放状态：保持"画布中心那个像素"不动，视觉上不跳
      const s = S.fit * S.zoom;
      S.panX = S.cw / 2 - anchor.x * s;
      S.panY = S.ch / 2 - anchor.y * s;
    }
  }
  clampPan();
  draw();
}

function fitView() {
  if (!S.img) return;
  S.fit = Math.min(S.cw / S.w, S.ch / S.h);
  S.zoom = 1; S.zoomMode = 'fit';
  S.panX = (S.cw - S.w * S.fit) / 2;
  S.panY = (S.ch - S.h * S.fit) / 2;
  draw();
}
function zoomOne() {
  if (!S.img) return;
  const c = toImg(S.cw / 2, S.ch / 2);
  S.zoom = 1 / S.fit; S.zoomMode = 'px1';
  S.panX = S.cw / 2 - c.x * scale();
  S.panY = S.ch / 2 - c.y * scale();
  clampPan(); draw();
}
function zoomAt(factor, ax, ay) {
  if (!S.img) return;
  const p = toImg(ax, ay);
  S.zoom = clamp(S.zoom * factor, 0.05, 40); S.zoomMode = 'free';
  const s = scale();
  S.panX = ax - p.x * s;
  S.panY = ay - p.y * s;
  clampPan(); draw();
}
function clampPan() {
  if (!S.img) return;
  const s = scale(), dw = S.w * s, dh = S.h * s, m = 60;
  if (dw <= S.cw) S.panX = (S.cw - dw) / 2; else S.panX = clamp(S.panX, S.cw - dw - m, m);
  if (dh <= S.ch) S.panY = (S.ch - dh) / 2; else S.panY = clamp(S.panY, S.ch - dh - m, m);
}

/* ------------------------------------------------------------------ 旋转与手柄 */
function boxCenter(r) { return { x: (r.box[0] + r.box[2]) / 2, y: (r.box[1] + r.box[3]) / 2 }; }
function rot(p, c, deg) {
  const t = deg * Math.PI / 180, dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * Math.cos(t) - dy * Math.sin(t), y: c.y + dx * Math.sin(t) + dy * Math.cos(t) };
}
function unrot(p, c, deg) {
  const t = deg * Math.PI / 180, dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * Math.cos(t) + dy * Math.sin(t), y: c.y - dx * Math.sin(t) + dy * Math.cos(t) };
}
function cornersOf(r) {
  const c = boxCenter(r), hw = (r.box[2] - r.box[0]) / 2, hh = (r.box[3] - r.box[1]) / 2;
  const local = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  return local.map(([dx, dy]) => rot({ x: c.x + dx, y: c.y + dy }, c, r.ang || 0));
}
/* 8 个缩放手柄（sx,sy ∈ {-1,0,1}） */
function handleDefs(r) {
  const c = boxCenter(r), hw = (r.box[2] - r.box[0]) / 2, hh = (r.box[3] - r.box[1]) / 2;
  const defs = [];
  for (const sx of [-1, 0, 1]) for (const sy of [-1, 0, 1]) {
    if (!sx && !sy) continue;
    defs.push({ sx, sy, p: rot({ x: c.x + sx * hw, y: c.y + sy * hh }, c, r.ang || 0) });
  }
  return defs;
}
function rotateHandlePoint(r) {
  const c = boxCenter(r), hh = (r.box[3] - r.box[1]) / 2;
  const top = rot({ x: c.x, y: c.y - hh }, c, r.ang || 0);
  const cs = toScreen(c.x, c.y), ts = toScreen(top.x, top.y);
  let dx = ts.x - cs.x, dy = ts.y - cs.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: ts.x + dx / d * 24, y: ts.y + dy / d * 24 };
}

/* ------------------------------------------------------------------ 绘制 */
let lastZoomLabel = '', drawQueued = false;
/* 拖动过程里用这个：一帧最多重绘一次。直接每次 pointermove 都全量重绘，
   高刷新率鼠标会把主线程塞满，画面反而落后指针、一顿一顿地追 */
function drawSoon() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

function draw() {
  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  ctx.clearRect(0, 0, S.cw, S.ch);
  if (!S.img) return;
  const s = scale(), dw = S.w * s, dh = S.h * s;
  ctx.imageSmoothingEnabled = s < 2;
  ctx.drawImage(S.img, S.panX, S.panY, dw, dh);
  if (S.showOverlay && S.overlayImg) {
    // 标准百格：露底（红）/ 完好（绿）只上在「有效格子」里；框内边距、格网外的空地不再染色
    const _cp = (S.exmode === 'grid') ? gmCellPath() : null;
    ctx.save();
    if (_cp) ctx.clip(_cp);
    ctx.globalAlpha = 0.96;
    ctx.drawImage(S.overlayImg, S.panX, S.panY, dw, dh);
    ctx.restore();
  }

  drawAnnotations();
  drawBlockAnts();
  drawBlocks();
  drawRois();
  drawGrid();
  drawModelGrid();
  drawRuler();
  if (S.drag && S.drag.kind === 'new') {
    const { a, b } = S.drag;
    const p0 = toScreen(a.x, a.y), p1 = toScreen(b.x, b.y);
    ctx.save();
    const rw = Math.abs(p1.x - p0.x), rh = Math.abs(p1.y - p0.y);
    const rx = Math.min(p0.x, p1.x), ry = Math.min(p0.y, p1.y);
    ctx.setLineDash([]);                       // 深色底：任何底色上都看得见
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.lineWidth = 4.5;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.setLineDash([8, 5]);
    ctx.strokeStyle = '#ffe14d';
    ctx.lineWidth = 2;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
  }
  const zl = Math.round(s * 100) + '%';
  if (zl !== lastZoomLabel) { lastZoomLabel = zl; $('#zoomLabel').textContent = zl; }
}

/* --- 格网（实验）：把自动铺出来的格子画上去，按脱落率上色 --- */
function gridColor(pct) {
  // 0% 绿 → 35% 黄 → 65%+ 红，和结果区的分级口径一致
  const t = Math.max(0, Math.min(1, pct / 65));
  const r = Math.round(60 + t * 195), g = Math.round(200 - t * 150), b = Math.round(90 - t * 40);
  return `rgba(${r},${g},${b},`;
}

function drawGrid() {
  if (!S.grid) return;
  const s = scale();
  ctx.save();
  // 格线：只当参考线（细、半透明），不再是“每格一个等级”
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,62,165,.45)';
  for (const x of S.grid.xs) {
    const p0 = toScreen(x, 0), p1 = toScreen(x, S.h);
    ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
  }
  for (const y of S.grid.ys) {
    const p0 = toScreen(0, y), p1 = toScreen(S.w, y);
    ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
  }
  // 整片视场一个框 + 一个数
  const b = S.grid.box;
  const a0 = toScreen(b[0], b[1]), a1 = toScreen(b[2], b[3]);
  const w = a1.x - a0.x, h = a1.y - a0.y;
  const col = gridColor(S.grid.total.pct);
  ctx.fillStyle = col + '0.10)';
  ctx.fillRect(a0.x, a0.y, w, h);
  ctx.strokeStyle = col + '0.95)';
  ctx.lineWidth = 2;
  ctx.strokeRect(a0.x, a0.y, w, h);
  if (S.gridCells) {               // 诊断：每格上色 + 百分比（默认关）
    for (const c of S.grid.cells) {
      const p0 = toScreen(c.box[0], c.box[1]), p1 = toScreen(c.box[2], c.box[3]);
      const cw = p1.x - p0.x, ch = p1.y - p0.y;
      ctx.fillStyle = gridColor(c.pct) + '0.18)';
      ctx.fillRect(p0.x, p0.y, cw, ch);
      if (cw > 40 && ch > 24) {
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const txt = c.pct.toFixed(1) + '%';
        ctx.fillStyle = 'rgba(0,0,0,.55)';
        ctx.fillText(txt, p0.x + cw / 2 + 1, p0.y + ch / 2 + 1);
        ctx.fillStyle = '#fff';
        ctx.fillText(txt, p0.x + cw / 2, p0.y + ch / 2);
      }
    }
  }
  // 总量写在框的上沿
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  const lab = T('视场脱落 ', 'field removal ') + S.grid.total.pct.toFixed(2) + '%';
  const tw = ctx.measureText(lab).width;
  ctx.fillStyle = 'rgba(0,0,0,.66)';
  ctx.fillRect(a0.x, a0.y - 24, tw + 16, 22);
  ctx.fillStyle = '#fff';
  ctx.fillText(lab, a0.x + 8, a0.y - 4);
  ctx.restore();
}

/* --- 模型格网（旧图/翻拍图）：刀路按人给的宽度画，逐格统计格内剩余漆膜面积 --- */
function gmAreaText(px2) {
  const g = S.gm;
  if (S.gmPitch > 0 && g && g.pitch_x > 0) {          // 给了格距就换算成 mm²
    const f = S.gmPitch / g.pitch_x;
    return fmt(px2 * f * f, 2) + ' mm²';
  }
  if (px2 >= 1e6) return fmt(px2 / 1e6, 2) + 'M px²';
  if (px2 >= 1e3) return fmt(px2 / 1e3, 1) + 'k px²';
  return Math.round(px2) + ' px²';
}

function gmPath(q) {
  ctx.beginPath();
  q.forEach((p, i) => {
    const s = toScreen(p[0], p[1]);
    if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y);
  });
  ctx.closePath();
}

/* 有效格子（服务端真正计进结果的那些）拼成的路径，屏幕坐标；没有格子/格网过期 → null。
   opt.pad：每个格子从重心往外扩多少 wire px（画刀带时用 k/2，让带子的两半边都落在里面）；
   opt.roi：只取某一个选区的格子（多选区各裁各的）。 */
function gmCellPath(opt) {
  const g = S.gm;
  if (!g || !Array.isArray(g.cells) || !g.cells.length) return null;
  if (S.gmGridSig && gmRoiSig() !== S.gmGridSig) return null;
  const pad = (opt && opt.pad) || 0;
  const only = (opt && opt.roi != null) ? opt.roi : null;
  const p = new Path2D();
  let n = 0;
  for (const c of g.cells) {
    if (only != null && c.roi !== only) continue;
    const q = c.quad || [];
    if (q.length < 3) continue;
    let qx = 0, qy = 0;
    for (const pt of q) { qx += pt[0]; qy += pt[1]; }
    qx /= q.length; qy /= q.length;
    for (let i = 0; i < q.length; i++) {
      let x = q[i][0], y = q[i][1];
      if (pad > 0) {
        const vx = x - qx, vy = y - qy, L = Math.hypot(vx, vy) || 1;
        x += vx / L * pad; y += vy / L * pad;
      }
      const s = toScreen(x, y);
      if (i) p.lineTo(s.x, s.y); else p.moveTo(s.x, s.y);
    }
    p.closePath(); n++;
  }
  return n ? p : null;
}

/* 有效格子的凸包 = 这片格网的边界（含刀缝带）。用它裁刀带，框内边距
   （最外一条线以外的空地）就不再被橙色铺满。往外扩 k/2，让最外一圈带的半边也在里面。 */
function gmHullPath() {
  const g = S.gm;
  if (!g || !Array.isArray(g.cells) || !g.cells.length) return null;
  if (S.gmGridSig && gmRoiSig() !== S.gmGridSig) return null;
  return hullPathOfQuads(g.cells.map(c => c.quad), g.k);
}

/* 一组四边形的凸包路径（屏幕坐标）；half 是往外扩的像素（刀带半宽）。
   把「这一组格子」的凸包当裁剪区=这片格网的边界（含刀缝带），最外一条线以外的空地不铺。 */
function hullPathOfQuads(quads, k) {
  const seen = Object.create(null), pts = [];
  for (const q of quads) for (const p of (q || [])) {
    const key = Math.round(p[0] * 2) + ',' + Math.round(p[1] * 2);
    if (seen[key]) continue;
    seen[key] = 1; pts.push([p[0], p[1]]);
  }
  if (pts.length < 3) return null;
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  if (hull.length < 3) return null;
  let cx = 0, cy = 0;
  for (const p of hull) { cx += p[0]; cy += p[1]; }
  cx /= hull.length; cy /= hull.length;
  const half = Math.max(0, (+k || 0) / 2);           // 刀带宽的一半（wire px）
  const path = new Path2D();
  hull.forEach((p, i) => {
    const vx = p[0] - cx, vy = p[1] - cy, L = Math.hypot(vx, vy) || 1;
    const s = toScreen(p[0] + vx / L * half, p[1] + vy / L * half);
    if (i) path.lineTo(s.x, s.y); else path.moveTo(s.x, s.y);
  });
  path.closePath();
  return path;
}

/* 选区多边形（含旋转）的并集路径，屏幕坐标 */
function roiUnionPath() {
  if (!S.rois.length) return null;
  const p = new Path2D();
  for (const r of S.rois) {
    const cps = cornersOf(r).map(q => toScreen(q.x, q.y));
    p.moveTo(cps[0].x, cps[0].y);
    for (let i = 1; i < cps.length; i++) p.lineTo(cps[i].x, cps[i].y);
    p.closePath();
  }
  return p;
}

/* 刀带的裁剪组：**按选区、按格子**各裁各的。
   多选区 → 每个选区一组，只用属于它的「有效格子」并集（外扩 k/2），框与框之间、以及
   格子里没有闭合格子的空档都不铺刀带；
   单选区 → 全体有效格子的并集；格网过期/没有格子 → 返回空数组，调用方退回选区多边形。
   这样那些「叉出来、又跟谁都不闭合」的多余刀缝带就不会被画出来。 */
function gmClipGroups() {
  const g = S.gm;
  if (!g) return [];
  if (S.gmGridSig && gmRoiSig() !== S.gmGridSig) return [];
  const pad = Math.max(0, (+g.k || 0) / 2);
  if (S.rois.length < 2) {
    const one = gmCellPath({ pad });
    return one ? [one] : [];
  }
  const out = [];
  for (let i = 0; i < S.rois.length; i++) {
    let p = gmCellPath({ roi: i, pad });
    if (!p) {
      const cps = cornersOf(S.rois[i]).map(q => toScreen(q.x, q.y));
      p = new Path2D();
      p.moveTo(cps[0].x, cps[0].y);
      for (let j = 1; j < cps.length; j++) p.lineTo(cps[j].x, cps[j].y);
      p.closePath();
    }
    out.push(p);
  }
  return out;
}

function drawModelGrid() {
  const g = S.gm;
  // 注意：没有格子（比如还没吸色、或格子全落在刀带里）也必须继续画刀带和框，
  // 否则"点了铺格什么都没出现"——几何跟分类无关，该画就得画
  if (!g) return;
  // 这一份格网/刀带只属于「算它时那组选区」：选区一变就不许再画，
  // 否则删框、在别处重画框、拖框之后，橙色刀带仍赖在旧位置（用户实测 2.jpg）。
  try { if (S.gmGridSig && gmRoiSig() !== S.gmGridSig) return; } catch (_) {}
  ctx.save();
  const dg = S.gmDrag || {};
  const gx = dg.kind === 'move' ? dg.gdx : 0, gy = dg.kind === 'move' ? dg.gdy : 0;
  const sh = q => (gx || gy) ? q.map(p => [p[0] + gx, p[1] + gy]) : q;
  // 裁剪组：**按选区各裁各的**。多选区时原来用「全体格子的凸包」把两个框连成一片，
  // 刀带就会横穿两框之间的空档（用户：两个选区的刀带连在一起了）。
  const _groups = gmClipGroups();
  if (!_groups.length) {
    const _hp = gmHullPath();
    if (_hp) _groups.push(_hp);
    else if (S.rois.length) _groups.push(roiUnionPath());
  }
  // 刀缝带：给定宽度，所见即所扣。
  // 带内**不铺露底红**：红色是「露底/脱落」标记，可刀缝里本来就该是缝；
  // 半透明橙直接盖在红上会串成橙红，一眼看不出缝在哪。所以先把所有带子合成一条路径，
  // 再用原图把带内的覆盖层擦掉，最后上橙色（同一路径只填一次，交叉处不会叠得更黑）。
  const _bands = (g.bands || []).map(b => {
    const dragging = dg.kind === 'line' && dg.axis === b.axis && dg.idx === b.idx;
    let q = b.quad || b;
    if (dragging) q = q.map(p => [p[0] + dg.ldx, p[1] + dg.ldy]);
    return { q: sh(q), dragging };
  });
  if (_bands.length) {
    const p2 = new Path2D();
    for (const it of _bands) {
      it.q.forEach((p, i) => {
        const s = toScreen(p[0], p[1]);
        if (i) p2.lineTo(s.x, s.y); else p2.moveTo(s.x, s.y);
      });
      p2.closePath();
    }
    const _paintBands = () => {
      // 带内的覆盖层用「原图」重画一遍擦掉，再上橙色半透明 ——
      // 带子仍然是半透明的（底下是原始照片），但露底红不会从缝里透出来串成橙红。
      ctx.save();
      ctx.clip(p2);
      if (S.img) {
        const _s = scale();
        ctx.drawImage(S.img, S.panX, S.panY, S.w * _s, S.h * _s);
      }
      ctx.restore();
      ctx.fillStyle = 'rgba(255,150,40,.30)';   // 保留半透明橙色
      ctx.fill(p2);
      for (const it of _bands) {
        gmPath(it.q);
        if (it.dragging) { ctx.fillStyle = 'rgba(255,190,70,.55)'; ctx.fill(); }
        ctx.strokeStyle = it.dragging ? '#fff3c4' : 'rgba(255,205,120,.9)';
        ctx.lineWidth = it.dragging ? 2 : 1;
        ctx.stroke();
      }
    };
    if (_groups.length) {
      for (const gp of _groups) {
        ctx.save();
        ctx.clip(gp);          // 只画在这一组（这个选区）的格网里
        _paintBands();
        ctx.restore();
      }
    } else {
      _paintBands();
    }
  }
  ctx.strokeStyle = 'rgba(70,225,255,.65)';
  ctx.lineWidth = 1;
  for (const c of g.cells) { gmPath(sh(c.quad)); ctx.stroke(); }

  // 仅画有效闭合百格格子与橙色刀带，不再绘制单线拖拽圆点把手（纯自动识别+手调刀宽 k）
  // 角上的数字不在这儿画：跟别的判法一样，统一由 drawRois 的 R1 小标签出（同一字号、同一内容）。
  ctx.restore();
}

function distSeg(px, py, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy;
  let t = L2 ? ((px - a.x) * vx + (py - a.y) * vy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * vx), py - (a.y + t * vy));
}

/* 画布上抓格网：靠近某根刀缝带 → 拖这一根；在框内空白处 → 整体平移 */
function gmHitAt(ex, ey) {
  return null;
}

/* 数字框被清空时 parseFloat('') = NaN，NaN 经 JSON 变成 null，后端直接 422，
   界面上就只剩一句 "input should be a valid number"，所有按钮跟着失效。 */
function sanNums(o) {
  // 对象里的 NaN/Infinity 直接**删掉这个键**（= 没给，用服务端默认值），别替换成 0：
  // purity=0 与「没给」是两回事，替换成 0 会让未分类像素全算进去，数直接翻倍。
  if (Array.isArray(o)) return o.map(v => (typeof v === 'number' && !isFinite(v)) ? 0 : sanNums(v));
  if (o && typeof o === 'object') {
    const out = {};
    for (const k in o) {
      const v = o[k];
      if (typeof v === 'number' && !isFinite(v)) continue;
      out[k] = sanNums(v);
    }
    return out;
  }
  return o;
}

function gmBody(extra) {
  return sanNums(Object.assign({
    // 标准百格一律用 full（= 画布 wire 图）并由服务端自动认线（不允许拿选区框边强行充当格子边）
    id: S.id, res: 'full', rois: S.rois.map(r => ({ box: r.box, ang: r.ang })),
    samples: S.samples.map(x => ({ rgb: x.rgb, role: x.role, manual: !!x.manual })),
    tol: S.tol, purity: S.purity, line_px: S.line, mode: S.exmode,
    k_auto: !S.lineManual,      // 人没填过刀宽 → 服务端用认线量到的缝宽；填过（哪怕是 1 px）就听他的
    loc_tile: 64, loc_factor: 1.6, roi_native: S.roiNative,
    model: false,
    auto_cols: false,
    auto_rows: false,
    auto_angle: false,
    roles_auto: !S.samplesManual,
    auto_lines: !S.gmLines,
    lines: S.gmLines || null,
    cols: 0,
    rows: 0,
    angle: 0,
    k_band: S.line || 0,
    ox: 0, oy: 0,
    line_dx: [], line_dy: [],
    overlay: !!S.showOverlay,
  }, extra || {}));
}

/* 选区的“位置签名”：框挪了才重新认格数/重新分色，参数一动就重来只会让数字跳 */
function gmRoiSig() {
  return JSON.stringify(S.rois.map(r => r.box.map(v => Math.round(v))));
}

/* 列/行填的是「格子」数，刀线 = 格子数 + 1；把这层换算直接写在界面上，免得填反 */
function updateGmLines() {}

function gmSummary(g) {
  const n = (g.cells || []).length;
  const intact = (g.cells || []).filter(c => c.pct != null && c.pct <= 10).length;
  const gone = (g.cells || []).filter(c => c.pct != null && c.pct > 60).length;
  if (g.total.pct == null) {
    return T('完整百格已识别（' + n + ' 格），请先吸取漆膜和基材颜色',
             'Complete grid detected (' + n + ' cells), sample coating & substrate colours first');
  }
  const _rs = (Array.isArray(g.rois) ? g.rois : []).filter(r => r && r.pct != null);
  const _per = _rs.length > 1 ? ' · ' + _rs.map(r => `R${r.i + 1} ${fmt(r.pct, 2)}%`).join(' / ') : '';
  return T('脱落率 ', 'removal ') + fmt(g.total.pct, 2) + '% · '
    + (g.total.pct_eq != null && Math.abs(g.total.pct_eq - g.total.pct) >= 0.8
       ? T('等格平均 ', 'cell-avg ') + fmt(g.total.pct_eq, 1) + '% · ' : '')
    + T('有效格 ', 'cells ') + n + '（' + g.cols + '×' + g.rows + '）· '
    + T('刀宽 ', 'blade ') + Math.round(g.k) + 'px · '
    + T('未脱落 ', 'intact ') + intact + '/' + n
    + (gone ? ' · ' + T('重度脱落 ', 'severe ') + gone : '')
    + _per;
}

/* 自动分色：按亮度把选区像素分两簇给一对色样。只是起点，图上点一下可改 */
async function gmAutoSample(silent) {
  if (!S.id || !S.rois.length) return false;
  if (S.samplesManual && S.samples.length) return false;   // 人定过的颜色：换框/重算都不重分（没样本时不算"定过"）
  try {
    const r = await post('api/autosample', {
      id: S.id, res: S.res, rois: S.rois.map(x => ({ box: x.box, ang: x.ang || 0 })),
    });
    if (!r.ok) { if (!silent) setStatus(r.reason || T('自动分色失败', 'Auto colours failed')); return false; }
    S.samples = r.samples.map(x => ({ rgb: x.rgb.slice(), role: x.role }));
    S.selSample = -1; S.span = r.span; S.gmAuto = true; S.samplesManual = false;
    if (S.autoTol && typeof r.auto_tol === 'number') S.tol = r.auto_tol;
    syncSampleUI(); updateSpan(); draw();
    if (r.warn) setStatus(r.warn);
    return true;
  } catch (e) {
    if (!silent) setStatus(T('自动分色失败：', 'Auto colours failed: ') + e.message);
    return false;
  }
}

/* 判法=格网 时的半自动：框完/改参数就自己跑一遍（合并连点，别每次拖动都发请求） */
let gmTimer = null, gmPending = false;
function scheduleGm(ms) {
  if (S.exmode !== 'grid' || !S.id || !S.rois.length) return;
  gmPending = true;
  if (gmTimer) clearTimeout(gmTimer);
  gmTimer = setTimeout(pumpGm, ms || 700);
}
/* 忙的时候不能把请求丢掉：改刀宽会同时触发 analyze()，analyze() 一进来就 busy，
   老代码在定时器到点那一刻直接 return（且不重试）→ 刀宽/「计算」永远不生效，
   只有「自动定角」那种 await 完再直调的路径能跑。这里改成等它闲下来再跑。 */
function pumpGm() {
  gmTimer = null;
  if (!gmPending) return;
  if (S.busy) { gmTimer = setTimeout(pumpGm, 180); return; }
  gmPending = false;
  runModelGrid();
}
/* 刀宽与「忽略细线宽度」合并成一个数之后，格网块里那行只显示“沿用 = N px” */
function refreshGmK() {
  const on = S.exmode === 'grid';
  const row = $('#gmKRow'), inh = $('#gmKInheritRow');
  if (row) row.hidden = on;
  if (inh) inh.hidden = !on;
  const t = $('#gmKInherit');
  if (t) {
    t.textContent = on
      ? T(`沿用「忽略刀缝宽度」= ${S.line} px（在「量尺」页改这个数）`,
          `same as the ignored cut width = ${S.line} px (change it on the ruler tab)`)
      : '';
  }
}

/* 判法=格网 时，结果卡直接显示格网口径的数（框选区百分比 + 等级），
   不再让主卡显示像素判法那个数——两个数并排只会让人不知道信哪个 */
function setGridCard(g) {
  const pct = +((g.total || {}).pct || 0);
  const grd = g.grade || '—';
  const head = $('#summary');
  if (head) {
    head.textContent = `${T('框选区', 'Region')} ${pct.toFixed(2)}%  ${grd}`
      + `（${g.cols}×${g.rows}，${T('标准百格', 'cross-cut')}）`;
    head.className = 'summary' + ((grd === '0B' || grd === '1B') ? ' bad' : '');
  }
  const ss = $('#sideSummary');
  if (ss) ss.textContent = `${pct.toFixed(2)}% ${grd}`;
  const bd = $('#resBadge');
  if (bd) { bd.textContent = grd; bd.className = 'rg ' + gcls(grd); bd.title = ''; }
  const pc = $('#resCardPct');
  if (pc) pc.textContent = `${pct.toFixed(2)}% ${T('脱落（按标准百格）', 'removal (standard cross-cut)')}`;
  const box = $('#resCardRows');
  if (box) {
    // 一格一行：标签写成「R1 · 20×21 · 191格」放进 auto 列（.gmrow），
    // 原来塞进 34px 的 R1 列，一长就被挤成「20×21,」/「191」/「格）」三行。
    const nC = (g.cells || []).length;
    const _row = (name, p, gr, ncell, extra) =>
      `<div class="rrow gmrow"${extra || ''}><span class="gmlbl">${name} · ${g.cols}×${g.rows} · ${ncell}${T('格', ' cells')}</span>`
      + `<span>${(+p || 0).toFixed(2)}%</span><span class="rg ${gcls(gr)}">${gr}</span></div>`;
    const rs = (Array.isArray(g.rois) ? g.rois : []).filter(r => r && r.pct != null);
    let rows;
    if (rs.length) {
      rows = rs.map(r => _row('R' + (r.i + 1), r.pct, r.grade || '—',
                              r.cells != null ? r.cells : nC));
    } else {
      rows = S.rois.map((_, i) => _row('R' + (i + 1), pct, grd, nC));
      if (!rows.length) rows = [_row('R1', pct, grd, nC)];
    }
    if (rs.length > 1 || S.rois.length > 1) {
      rows.push(`<div class="rrow gmrow" style="border-top:1px dashed var(--line);margin-top:3px;padding-top:3px">`
        + `<span class="gmlbl">${window.t('res.total')}</span><span>${pct.toFixed(2)}%</span>`
        + `<span class="rg ${gcls(grd)}">${grd}</span></div>`);
    }
    box.innerHTML = rows.join('');
  }
  try { refreshRoiList(); } catch (_) {}
}

async function runModelGrid(extra) {
  if (!S.id) { setStatus(T('先打开一张图', 'Open an image first')); return; }
  if (!S.rois.length) { setStatus(T('先在图上拖一个选区，把整片百格框住', 'Draw a region around the grid first')); return; }
  if (S.busy) { scheduleGm(200); return; }
  const _rsig = gmRoiSig();
  if (S.gmGridSig && S.gmGridSig !== _rsig) {
    S.gmLines = null; S.gmLinesSig = ''; S.gmLinesManual = false;
  }
  S.gmGridSig = _rsig;
  const needSeed = !S.gmLines;
  setBusy(true,
          needSeed ? T('识别百格刀缝…', 'Tracing cross-cut lines…') : T('计算标准百格…', 'Computing cross-cut grid…'),
          [bgBoxText(), T('按标准百格', 'cross-cut')].filter(Boolean).join(' · '));
  setStatus(T(needSeed ? '正在识别有效百格…' : '正在按刀宽扣缝统计…',
              needSeed ? 'Detecting complete cross-cut cells…' : 'Computing removal excluding cut width…'));
  const rsig0 = gmRoiSig();
  try {
    if (!S.samples.length || (!S.samplesManual && S.gmAutoSig !== rsig0)) {
      if (await gmAutoSample(true)) S.gmAutoSig = rsig0;
    }
    const g = await post('api/grid', gmBody(extra));
    if (rsig0 !== gmRoiSig()) return;
    if (!g.ok) {
      S.gm = null;
      S.blocks = null;                                  // 格网没算出来 → 旧格子的块也不能留
      try { renderBlocks(); } catch (_) {}
      try { syncLineSrcForMode(); } catch (_) {}     // 没算出格子 → 「格网未识别·沿用」
      const msg = g.reason || T('未识别出完整百格：请把选区框完整盖住划格区后再试',
                                'No complete cross-cut grid detected — frame the full cross-cut area and try again');
      if ($('#gmTrace')) $('#gmTrace').textContent = '';
      if ($('#gmInfo')) $('#gmInfo').textContent = msg;
      setStatus(msg);
      draw();
      return;
    }
    S.gm = g; S.lastGm = g;
    try { syncLineSrcForMode(); } catch (_) {}        // 格网算出来了 → 「格网实测缝宽」
    if (g.lines_a) {
      S.gmLines = { a: g.lines_a.slice(), b: g.lines_b.slice() };
      S.gmLinesSig = rsig0;
    }
    // 初次自动认到刀缝且人还没改过刀宽时，用实测缝宽作为初始刀宽（之后人调 k 不再被覆盖）
    if (g.k_auto && !S.lineManual) {
      // 服务端已按实测缝宽算完（k_auto），直接采用，不用再跑一遍
      const wAuto = Math.max(1, Math.min(60, Math.round(g.k)));
      if (wAuto !== S.line) {
        S.line = wAuto;
        S.lineAuto = wAuto;
        if ($('#rngLine')) $('#rngLine').value = Math.min(25, S.line);
        if ($('#numLine')) $('#numLine').value = S.line;
        try { localStorage.setItem('baige.line', String(S.line)); } catch (_) {}
      }
      markLineSrc('grid');
    } else if (!S.lineManual && !['record', 'ruler', 'manual', 'suggest'].includes(S.lineSrc)
        && g.trace && g.trace.w_x > 1.5 && Math.abs(g.trace.w_x - S.line) > 0.5) {
      const wInit = Math.max(2, Math.min(60, Math.round(g.trace.w_x)));
      S.line = wInit;
      S.lineAuto = wInit;
      markLineSrc('grid');                            // 宽度是格网实测出来的，不是别的判法沿用的
      if ($('#rngLine')) $('#rngLine').value = Math.min(25, S.line);
      if ($('#numLine')) $('#numLine').value = S.line;
      setStatus(T('刀宽按实测缝宽起算 ' + S.line + ' px（可在上方滑块调整）',
                  `Blade width starts from measured cut width ${S.line} px (adjust with slider above)`));
      scheduleGm(30);
      return;
    }
    if (g.roles_flipped && !S.samplesManual && S.samples.length >= 2) {
      S.samples = S.samples.map(s => ({ rgb: s.rgb,
        role: s.role === 'coat' ? 'sub' : (s.role === 'sub' ? 'coat' : s.role) }));
      try { syncSampleUI(); } catch (_) {}
    }
    if (g.overlay_url) loadOverlay(g.overlay_url);
    if (S.gmAuto) g.auto_samples = true;
    S.gmPitch = 0;
    const nC = (g.cells || []).length;
    const nA = g.lines_a ? g.lines_a.length : (g.cols + 1);
    const nB = g.lines_b ? g.lines_b.length : (g.rows + 1);
    const _kHow = g.k_auto
      ? T(`实测缝宽 ${fmt(g.k_est != null ? g.k_est : g.k, 1)} px，自动采用`, `measured ${fmt(g.k_est != null ? g.k_est : g.k, 1)} px, adopted`)
      : (g.k_est != null
         ? T(`实测缝宽 ${fmt(g.k_est, 1)} px，当前按 ${Math.round(g.k)} px 算`, `measured ${fmt(g.k_est, 1)} px, using ${Math.round(g.k)} px`)
         : T('按你设的刀宽', 'your cut width'));
    if ($('#gmTrace')) {
      $('#gmTrace').textContent = T(
        `识别 ${nA}×${nB} 条刀缝 → 有效完整格 ${nC} 个 · 实扣刀宽 ${Math.round(g.k)} px（${_kHow}；仅统计闭合百格内，线外边缘不计入）`,
        `Detected ${nA}×${nB} cuts → ${nC} complete cells · blade width ${Math.round(g.k)} px (${_kHow}; outer margins excluded)`
      );
    }
    if ($('#gmInfo')) $('#gmInfo').textContent = gmSummary(g);
    if (S.exmode === 'grid') { try { setGridCard(g); } catch (_) {} }
    bgDone(T(`${nC} 格 · 脱落 ${fmt((g.total || {}).pct, 2)}%`, `${nC} cells · ${fmt((g.total || {}).pct, 2)}%`), false);
    setStatus(T(`按标准百格：有效完整格 ${nC} 个，刀宽 ${Math.round(g.k)} px，脱落 ${fmt((g.total || {}).pct, 2)}%`,
                `Standard cross-cut: ${nC} complete cells, blade ${Math.round(g.k)} px, removal ${fmt((g.total || {}).pct, 2)}%`));
    // 标准百格的蚂蚁线：与这份格网同源（有效格内、扣刀缝带的露底），格网一更新就重列一次
    if (S.blocksOn && S.samples.length >= 2 && (g.cells || []).length) {
      clearTimeout(S.blocksTimer);
      S.blocksDue = true; refreshCalcBtn();
      S.blocksTimer = setTimeout(() => listBlocks(true), 250);
    } else if (S.blocks && S.blocks.sig !== blocksSig()) {
      S.blocks = null; try { renderBlocks(); } catch (_) {}
    }
    draw();
    try { updateKneeHint(); } catch (_) {}
  } catch (e) {
    setStatus(String(e.message || e));
  } finally {
    setBusy(false);
  }
}

async function gmAutoAngle() {
  if (!S.id || !S.rois.length) { setStatus(T('先框住整片百格', 'Frame the grid first')); return; }
  setStatus(T('正在估歪角…', 'Estimating tilt…'));
  try {
    const g = await post('api/grid', gmBody({ auto_angle: true, cols: 2, rows: 2 }));
    const a = (g && g.angle_est);
    if (a === undefined || a === null) { setStatus(T('估不出角度', 'Could not estimate')); return; }
    $('#gmAng').value = a;
    setStatus(T('估到歪角 ' + a + '°，可以再手调', 'Tilt ≈ ' + a + '° — adjust if needed'));
    await runModelGrid();
  } catch (e) { setStatus(String(e.message || e)); }
}

function gridSummary(g) {
  const n = g.cells.length;
  if (!n) return T('没找到格子', 'No cell found');
  const cols = new Set(g.cells.map(c => c.i)).size, rows = new Set(g.cells.map(c => c.j)).size;
  const worst = g.cells.reduce((a, b) => (b.pct > a.pct ? b : a));
  let s = T(`视场 ${cols} 列 × ${rows} 行 · 周期 ${Math.round(g.period_x)}px · 槽宽 ${Math.round(g.k_x)}px · 脱落 `,
            `field ${cols} × ${rows} · pitch ${Math.round(g.period_x)}px · groove ${Math.round(g.k_x)}px · removal `)
    + g.total.pct.toFixed(2) + '%';
  s += ' · ' + T('格内最多 ', 'worst cell ') + worst.pct.toFixed(1) + '%';
  return s;
}

async function runGrid() {
  if (!S.id) { setStatus(T('先打开一张图', 'Open an image first')); return; }
  if (!S.rois.length) { setStatus(T('先在图上拖一个选区，再自动找格子', 'Draw a region first')); return; }
  if (S.busy) return;
  setBusy(true, T('找格子（投影计数）…', 'Fitting the grid (projection)…'));
  setStatus(T('正在找格子…', 'Fitting the grid…'));
  try {
    const g = await post('api/grid', {
      id: S.id, res: S.res, rois: S.rois.map(r => ({ box: r.box, ang: r.ang })),
      samples: S.samples.map(x => ({ rgb: x.rgb, role: x.role, manual: !!x.manual })),
      tol: S.tol, purity: S.purity, line_px: S.line, mode: S.exmode,
      loc_tile: 64, loc_factor: 1.6, roi_native: S.roiNative, inset: 0,
    });
    if (!g.ok) {
      S.grid = null;
      const msg = g.warn === 'grid.tilted'
        ? T(`照片歪了约 ${Math.abs(g.angle).toFixed(1)}°，先把图转正再找：工具-旋转`, `Image is tilted ~${Math.abs(g.angle).toFixed(1)}° — rotate it first (Tools · Rotate)`)
        : T('没找到规则的格线：确认选区盖住了整片格子，且刀缝/烧蚀线在画面里看得清',
            'No regular grid found: make sure the region covers the whole grid and the grooves are visible');
      $('#gridInfo').textContent = msg;
      setStatus(msg);
      draw();
      return;
    }
    S.grid = g;
    let info = gridSummary(g);
    if (S.purity < 0.70 && g.total.pct > 2) {
      // 亮面/高光多的涂层：白色高光会被算成露底，纯度提到 0.75 基本就干净了（实测 2.56% → 0.18%）
      info += ' · ' + T('高光可能被当成露底了：把「露底纯度」提到 0.75 再找一次',
                        'Highlights may read as bare substrate — raise “bare purity” to 0.75 and refit');
    }
    $('#gridInfo').textContent = info;
    setStatus(T('格网已铺好：每格单独算脱落率，可对照图上的百分比', 'Grid fitted — each cell is graded on its own'));
    draw();
  } catch (e) {
    setStatus(String(e.message || e));
  } finally {
    setBusy(false);
  }
}

/* --- 手绘三色笔：红=确认脱落，蓝=确认刀缝，黄=无法判断 --- */
const ANNOT_COLOR = { 1: 'rgba(255,70,70,.42)', 2: 'rgba(58,168,255,.42)', 3: 'rgba(255,205,60,.42)' };
const ANNOT_NAME = { 1: '确认脱落', 2: '确认刀缝', 3: '无法判断' };

function drawAnnotations() {
  const list = S.annot.strokes.length ? (S.annot.cur ? S.annot.strokes.concat([S.annot.cur]) : S.annot.strokes) : (S.annot.cur ? [S.annot.cur] : []);
  if (!list.length) return;
  const s = scale();
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const k of list) {
    const col = ANNOT_COLOR[k.t] || 'rgba(255,255,255,.35)';
    const w = Math.max(1, k.r * 2 * s);
    const strokes = () => {
      ctx.beginPath();
      if (k.pts.length === 1) {
        const p = toScreen(k.pts[0][0], k.pts[0][1]);
        ctx.arc(p.x, p.y, Math.max(1, k.r * s), 0, Math.PI * 2);
      } else {
        for (let i = 0; i < k.pts.length; i++) {
          const p = toScreen(k.pts[i][0], k.pts[i][1]);
          if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
      }
      ctx.stroke();
    };
    // 先描一道浅白边，笔迹压在红/黄漆面上才不会糊成一片
    ctx.strokeStyle = 'rgba(255,255,255,.5)';
    ctx.lineWidth = w + 2.5;
    strokes();
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    strokes();
  }
  ctx.restore();
}

/* 逐块确认：在每块露底的中心画编号圆点，点一下就排除 */

/* 块轮廓：1 px 蚂蚁线（和 PS 选框一个意思）。
   用矢量路径描边，线宽永远是 1 屏幕像素——位图轮廓一放大就变成和像素一样粗，细不下去。 */
function drawBlockAnts() {
  const B = S.blocks;
  if (!B || !B.rois || !S.blocksOn) return;
  // 标准百格：蚂蚁线只许画在「有效格」内部（pad=0 的格子并集）。格网还没出来 / 选区
  // 签名已变 → gmCellPath() 为 null，直接不画：宁可没有线，也不画一条过期、没对齐的线。
  // draw() 里紧随其后的 drawModelGrid() 会用原图把刀缝带擦掉、铺上橙色，所以最终
  // 蚂蚁线只出现在「有效格内、刀缝带外」的红色露底区。
  let _gcp = null;
  if (S.exmode === 'grid') {
    _gcp = gmCellPath();
    if (!_gcp) return;
  }
  ctx.save();
  if (_gcp) ctx.clip(_gcp);
  ctx.globalAlpha = (B.sig === blocksSig()) ? 1 : 0.32;   // 参数刚改、新块还没回来：淡一点，别让它看着像结果
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';
  ctx.setLineDash([4, 4]);
  B.rois.forEach((r, ri) => {
    r.blocks.forEach(b => {
      const ex = B.excluded[ri].has(b.i);
      // 外轮廓 + 每个孔：只画外圈的话，成片脱落里那些“没掉干净的岛”一个都不描（用户说的"覆盖不到洞"）
      const polys = [b.outline].concat(b.holes || []);
      polys.forEach(ol => {
      if (!ol || ol.length < 2) return;
      const sp = ol.map(p => toScreen(p[0], p[1]));
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of sp) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
      ctx.beginPath();
      if (x1 - x0 < 9 || y1 - y0 < 9) {
        // 小块/细条在屏幕上只有几个像素：4-4 的虚线根本画不出来，看着就像“没有蚂蚁线”。
        // 这种情况至少给一个 9 屏幕像素的方框，保证眼睛能看到它在哪。
        // 标准百格例外：9×9 方框可能跨进刀缝带（带内不该有蚂蚁线），只按多边形轮廓描。
        if (S.exmode === 'grid') {
          sp.forEach((q, k) => { if (k) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
          ctx.closePath();
        } else {
          const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
          const hw = Math.max(9, x1 - x0) / 2, hh = Math.max(9, y1 - y0) / 2;
          ctx.rect(cx - hw, cy - hh, hw * 2, hh * 2);
        }
      } else {
        sp.forEach((q, k) => { if (k) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
        ctx.closePath();
      }
      // 黑一段 + 白一段交替：任何底色上都读得出，还能看出“在动”
      ctx.strokeStyle = ex ? 'rgba(120,120,128,.85)' : 'rgba(0,0,0,.88)';
      ctx.lineDashOffset = -S.ants;
      ctx.stroke();
      ctx.strokeStyle = ex ? 'rgba(200,200,206,.55)' : 'rgba(255,255,255,.95)';
      ctx.lineDashOffset = -S.ants + 4;
      ctx.stroke();
      });                                    // polys.forEach
    });
  });
  ctx.restore();
}

let antsTimer = null;
function startAnts() {
  if (antsTimer) return;
  let last = 0;
  const tick = (t) => {
    if (t - last > 70) {                       // ~14 fps 足够，别把主线程占满
      last = t;
      if (S.blocks && S.blocks.rois && S.blocksOn) { S.ants = (S.ants + 1) % 8; draw(); }
    }
    antsTimer = requestAnimationFrame(tick);
  };
  antsTimer = requestAnimationFrame(tick);
}

function drawBlocks() {
  if (uiIsBasic()) return;                    // 简单模式：只给蚂蚁线，不给块号
  const B = S.blocks;
  if (!B || !B.rois || !S.blocksOn) return;   // 换判法/换图时会置空，别当成有块
  // 标准百格：块号同样只画在有效格内（刀缝带由 drawModelGrid() 覆盖擦掉）
  let _gcpB = null;
  if (S.exmode === 'grid') {
    _gcpB = gmCellPath();
    if (!_gcpB) return;
  }
  ctx.save();
  if (_gcpB) ctx.clip(_gcpB);
  ctx.globalAlpha = (B.sig === blocksSig()) ? 1 : 0.32;
  ctx.font = '600 10px ui-monospace,Menlo,Consolas,monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // 轮廓由服务端的 contour 层画（细线只描边），这里只标块号：
  // 黑描边 + 白字，任何底色都读得出，又不遮住块内的像素。
  B.rois.forEach((r, ri) => {
    r.blocks.forEach(b => {
      const ex = B.excluded[ri].has(b.i);
      const p = toScreen(b.cx, b.cy);
      if (p.x < -24 || p.y < -24 || p.x > S.cw + 24 || p.y > S.ch + 24) return;
      const s = String(b.i + 1);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,.72)';
      ctx.strokeText(s, p.x, p.y + 0.5);
      ctx.fillStyle = ex ? 'rgba(215,215,220,.95)' : '#fff';
      ctx.fillText(s, p.x, p.y + 0.5);
      if (ex) {
        ctx.beginPath();
        ctx.moveTo(p.x - 8, p.y - 8); ctx.lineTo(p.x + 8, p.y + 8);
        ctx.moveTo(p.x + 8, p.y - 8); ctx.lineTo(p.x - 8, p.y + 8);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(215,215,220,.85)';
        ctx.stroke();
      }
    });
  });
  ctx.restore();
}

function blockHit(ex, ey) {
  const B = S.blocks;
  if (!B) return null;
  let best = null, bd = 16;
  B.rois.forEach((r, ri) => {
    r.blocks.forEach(b => {
      const p = toScreen(b.cx, b.cy);
      const d = Math.hypot(p.x - ex, p.y - ey);
      if (d < bd) { bd = d; best = { ri, i: b.i }; }
    });
  });
  return best;
}

function drawRois() {
  const boxes = [], texts = [];
  S.rois.forEach((r, i) => {
    const cps = cornersOf(r).map(p => toScreen(p.x, p.y));
    const sel = i === S.sel;

    ctx.beginPath();
    ctx.moveTo(cps[0].x, cps[0].y);
    for (let k = 1; k < 4; k++) ctx.lineTo(cps[k].x, cps[k].y);
    ctx.closePath();
    // 先粗黑底、再亮线：黄漆膜、蓝漆膜、白纸上都能看清
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = sel ? 6.5 : 5;
    ctx.strokeStyle = 'rgba(0,0,0,.62)';
    ctx.stroke();
    ctx.setLineDash(sel ? [] : [8, 5]);        // 选中=实线，未选中=虚线（不靠颜色区分）
    ctx.lineWidth = sel ? 2.8 : 2;
    ctx.strokeStyle = sel ? '#ffd400' : '#ffffff';
    ctx.stroke();
    ctx.restore();
    if (sel) {
      const sq = (x, y, s) => {
        ctx.fillStyle = 'rgba(0,0,0,.75)'; ctx.fillRect(x - s - 1.5, y - s - 1.5, (s + 1.5) * 2, (s + 1.5) * 2);
        ctx.fillStyle = '#ffd400'; ctx.fillRect(x - s, y - s, s * 2, s * 2);
      };
      for (const p of cps) sq(p.x, p.y, 3.5);
      const defs = handleDefs(r);
      for (const d of defs) {
        if (d.sx && d.sy) continue;            // 四角已画
        const p = toScreen(d.p.x, d.p.y);
        sq(p.x, p.y, 3);
      }
      const rp = rotateHandlePoint(r);
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 7.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,.65)'; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 6, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffd400'; ctx.lineWidth = 1.8; ctx.stroke();
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd400'; ctx.fill();
    }
    const xs = cps.map(p => p.x), ys = cps.map(p => p.y);
    const bb = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    boxes.push(bb);
    let t = 'R' + (i + 1);
    if (S.exmode === 'grid' && S.gm && S.gm.total && S.gm.total.pct != null && S.gm.box) {
      // 标准百格判法只认 S.gm 的最新算结果（S.rows 可能残留之前其他判法的值，决不能在 grid 下抢先显示）
      // 多选区时这个 R 标签要显示它自己的数（out.rois），别再一律显示合计
      const _gr = (Array.isArray(S.gm.rois) ? S.gm.rois.find(x => x.i === i) : null);
      const _p = (_gr && _gr.pct != null) ? _gr.pct : S.gm.total.pct;
      const _g = (_gr && _gr.grade) || S.gm.grade || '';
      t += '  ' + fmt(_p, 2) + '%  ' + _g;
      if (Math.abs(S.gm.angle || 0) > 0.5) t += '  ' + (S.gm.angle > 0 ? '+' : '') + Math.round(S.gm.angle) + '°';
    } else if (S.exmode !== 'grid' && S.rows && S.rows.length === S.rois.length) {
      t += '  ' + fmt(S.rows[i].pct, 1) + '%  ' + S.rows[i].astm;
      if (Math.abs(r.ang) > 0.5) t += '  ' + (r.ang > 0 ? '+' : '') + Math.round(r.ang) + '°';
    }
    texts.push(t);
  });
  if (!boxes.length) return;
  const placed = placeLabels(boxes, texts);
  ctx.font = '600 12px ui-monospace,Menlo,Consolas,monospace';
  ctx.textBaseline = 'middle';
  placed.forEach((p, i) => {
    ctx.fillStyle = 'rgba(12,13,16,.88)';
    ctx.strokeStyle = '#7a7a7a';
    ctx.lineWidth = 1;
    ctx.fillRect(p.x, p.y, p.w, p.h);
    ctx.strokeRect(p.x + .5, p.y + .5, p.w - 1, p.h - 1);
    ctx.fillStyle = '#ffd54a';
    ctx.fillText(texts[i], p.x + 6, p.y + p.h / 2);
  });
}

function placeLabels(boxes, texts) {
  ctx.font = '600 12px ui-monospace,Menlo,Consolas,monospace';
  const placed = [], out = [];
  const h = 18, pad = 4;
  boxes.forEach((b, i) => {
    const w = ctx.measureText(texts[i]).width + 12;
    const cands = [
      [b[0], b[1] - h - pad], [b[2] - w, b[1] - h - pad],
      [b[0], b[3] + pad], [b[2] - w, b[3] + pad],
      [b[2] + pad, b[1]], [b[0] - w - pad, b[1]],
      [b[2] + pad, b[3] - h], [b[0] - w - pad, b[3] - h],
    ];
    let best = null;
    for (let [x, y] of cands) {
      x = clamp(x, 1, S.cw - w - 1); y = clamp(y, 1, S.ch - h - 1);
      const r = [x, y, x + w, y + h];
      const hit = placed.some(q => !(r[2] < q[0] || r[0] > q[2] || r[3] < q[1] || r[1] > q[3]));
      if (!hit) { best = r; break; }
    }
    if (!best) {
      let [x, y] = cands[0];
      x = clamp(x, 1, S.cw - w - 1); y = clamp(y, 1, S.ch - h - 1);
      best = [x, y, x + w, y + h];
    }
    placed.push(best);
    out.push({ x: best[0], y: best[1], w, h });
  });
  return out;
}

/* 量完的线放 6 秒就自己隐去（数值、均值、用测量值都还在） */
function rulerFadeSoon() {
  clearTimeout(S.rulerFadeT);
  S.rulerFadeT = setTimeout(() => {
    S.rulerDone = null; S.rulerSeg = null; S.calibMarks = null;
    S.calibPts = [];                                             // 四点、两条刻度线、法线一起收掉（数值仍保留）
    S.grooveLab = null;                                          // 刀缝读数也只显示一会儿
    if (S.calibGeo) S.calibGeo = { ...S.calibGeo, faded: true };
    draw();
  }, 6000);
}

function drawRuler() {
  for (const [seg, color] of [[S.rulerDone, '#ff66ff'], [S.rulerSeg, '#ffffff']]) {
    if (!seg) continue;
    const a = toScreen(seg[0], seg[1]), b = toScreen(seg[2], seg[3]);
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(a.x - 4, a.y); ctx.lineTo(a.x + 4, a.y);
    ctx.moveTo(b.x - 4, b.y); ctx.lineTo(b.x + 4, b.y);
    ctx.stroke();
  }
  // 标定：把认到的刻度逐个画成小横线，量到哪两条一眼能对上
  if (S.rulerDone && S.calibMarks && S.calibMarks.length) {
    const d = S.rulerDone;
    const len = Math.hypot(d[2] - d[0], d[3] - d[1]) || 1;
    const ux = (d[2] - d[0]) / len, uy = (d[3] - d[1]) / len;
    ctx.strokeStyle = 'rgba(255,102,255,.9)'; ctx.lineWidth = 1.5;
    for (const t of S.calibMarks) {
      const sp = toScreen(d[0] + ux * t, d[1] + uy * t);
      const nx = -uy * 4, ny = ux * 4;
      ctx.beginPath(); ctx.moveTo(sp.x - nx, sp.y - ny); ctx.lineTo(sp.x + nx, sp.y + ny); ctx.stroke();
    }
  }
  drawCalib3();
  if (S.grooveLab && S.grooveLab.a && S.grooveLab.b) {
    ctx.save();
    const ga = toScreen(S.grooveLab.a[0], S.grooveLab.a[1]);
    const gb = toScreen(S.grooveLab.b[0], S.grooveLab.b[1]);
    const gtxt = S.grooveLab.text;
    ctx.font = '600 13px ui-monospace,Menlo,Consolas,monospace';
    const gw = ctx.measureText(gtxt).width + 12;
    const gx = clamp((ga.x + gb.x) / 2 - gw / 2, 4, Math.max(4, S.cw - gw - 4));
    let gy = (ga.y + gb.y) / 2 - 26;
    if (gy < 4) gy = (ga.y + gb.y) / 2 + 8;
    gy = clamp(gy, 4, Math.max(4, S.ch - 24));
    ctx.fillStyle = 'rgba(12,13,16,.9)'; ctx.fillRect(gx, gy, gw, 20);
    ctx.strokeStyle = 'rgba(255,211,74,.45)'; ctx.lineWidth = 1;
    ctx.strokeRect(gx + 0.5, gy + 0.5, gw - 1, 19);
    ctx.fillStyle = '#ffd34a'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(gtxt, gx + 6, gy + 10);
    ctx.restore();
  }
}

/* ------------------------------------------------------------------ 命中测试 */
function poi(r, x, y) {
  // 图像坐标 x,y 是否在（可旋转的）框内
  const c = boxCenter(r);
  const l = unrot({ x, y }, c, r.ang || 0);
  const hw = (r.box[2] - r.box[0]) / 2, hh = (r.box[3] - r.box[1]) / 2;
  return Math.abs(l.x - c.x) <= hw && Math.abs(l.y - c.y) <= hh;
}

function hitAt(ex, ey) {
  const p = toImg(ex, ey);
  // 1) 选中框的旋转手柄 / 缩放手柄（屏幕坐标，容差 8px）
  if (S.sel >= 0 && S.rois[S.sel]) {
    const r = S.rois[S.sel];
    const rp = rotateHandlePoint(r);
    if (Math.hypot(rp.x - ex, rp.y - ey) <= 9) return { i: S.sel, part: 'rotate' };
    for (const d of handleDefs(r)) {
      const q = toScreen(d.p.x, d.p.y);
      if (Math.abs(q.x - ex) <= 7 && Math.abs(q.y - ey) <= 7) {
        return { i: S.sel, part: 'resize', sx: d.sx, sy: d.sy };
      }
    }
  }
  // 2) 内部 → 平移（从上层往下找）
  for (let i = S.rois.length - 1; i >= 0; i--) {
    if (poi(S.rois[i], p.x, p.y)) return { i, part: 'move' };
  }
  return null;
}

/* ------------------------------------------------------------------ 指针交互 */
let spaceDown = false;

/* 双指缩放/平移：Pointer Events 在 iOS/Android 都是一套，不需要额外手势库 */
const ptrs = new Map();
let pinch = null;
/* 单指“点”的候选：手指落下时先不执行动作，等抬手确认这是点、不是双指缩放或拖动。
   手机上双指缩放时第一根手指已经落在图上，立刻响应就等于把“缩放”当成“点了块/取了色”。 */
let tapPending = null;
let pinchSeen = false;      // 这次手势里出现过双指
const TAP_SLOP = 8;         // 抬手时位移超过这么多像素就不算“点”

function pinchStart() {
  pinchSeen = true;
  tapPending = null;                                   // 双指了，任何“点”都作废
  if (S.dragSnap) {                                    // 第一根手指可能已经把选区挪了一点，退回去
    S.rois = S.dragSnap; S.dragSnap = null;
    refreshRoiList(); syncRoiAngle(); draw();
  }
  S.annot.cur = null;                                  // 注释笔画也别留在半途
  if (S.rulerSeg) { S.rulerSeg = null; draw(); }
  if (debouncedAnalyze && debouncedAnalyze.cancel) debouncedAnalyze.cancel();
  const p = [...ptrs.values()];
  if (p.length < 2) return;
  const mid = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
  pinch = {
    d0: Math.max(1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)),
    zoom0: S.zoom,
    anchor: toImg(mid.x, mid.y),
  };
  S.drag = null; pinch._seen = true;
}
function pinchMove() {
  const p = [...ptrs.values()];
  if (p.length < 2 || !pinch) return;
  const mid = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
  const d = Math.max(1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y));
  S.zoom = clamp(pinch.zoom0 * (d / pinch.d0), 0.05, 40);
  S.zoomMode = 'free';
  const s = scale();
  S.panX = mid.x - pinch.anchor.x * s;
  S.panY = mid.y - pinch.anchor.y * s;
  clampPan();
  drawSoon();
}

cv.addEventListener('pointerdown', e => {
  if (!S.img) return;
  if (rdOn) return;                         // 标尺示范放着的时候不让人误拖出选区
  if (demoOn) demoStop();                   // 用户自己动手了：示范让位（抬手后若还没框再回来）
  e.preventDefault();                       // 关键：阻止浏览器默认的文本选择/图片拖拽
  document.body.classList.add('dragging');
  cv.setPointerCapture(e.pointerId);
  const { x: ex, y: ey } = evPos(e);
  ptrs.set(e.pointerId, { x: ex, y: ey });
  if (ptrs.size === 2) { pinchStart(); return; }
  if (e.button === 1 || spaceDown || (e.button === 0 && e.altKey)) {
    S.drag = { kind: 'pan', ex, ey, px: S.panX, py: S.panY };
    cv.style.cursor = 'grabbing';
    return;
  }
  if (e.button !== 0) return;

  if (S.mode === 'blocks') {
    const hit = blockHit(ex, ey);
    if (hit) tapPending = { kind: 'block', ri: hit.ri, i: hit.i, x: ex, y: ey };
    return;                        // 点在空白处什么都不做，免得误拖出选区
  }
  if (S.mode === 'annot') {
    const p = toImg(ex, ey);
    if (p.x < 0 || p.y < 0 || p.x >= S.w || p.y >= S.h) return;
    S.annot.cur = { t: S.annot.tool, r: S.annot.r, pts: [[p.x, p.y]] };
    S.drag = { kind: 'annot' };
    draw();
    return;
  }
  if (S.mode === 'pick') { tapPending = { kind: 'pick', x: ex, y: ey }; return; }
  // 模型格网：只在「量尺」页才抓线/整体拖。框选页要能安心编辑选区（以前刀缝会抢点击），
  // 量尺页则相反——只跟量尺和格网打交道。
  if (S.mode === 'ruler' && S.gm) {
    const gh = gmHitAt(ex, ey);
    if (gh) {
      const pi = toImg(ex, ey);
      S.drag = gh.move
        ? { kind: 'gmmove', p0x: pi.x, p0y: pi.y }
        : { kind: 'gmline', axis: gh.axis, idx: gh.idx, n: gh.n, p0x: pi.x, p0y: pi.y, off: 0,
            end: gh.end, lx: pi.x, ly: pi.y,
            pivot: (gh.end === 0 || gh.end === 1)
              ? (() => { const f2 = gh.axis === 'x' ? 'a' : 'b';
                         const L0 = S.gmLines && S.gmLines[f2] ? S.gmLines[f2][gh.idx] : null;
                         const pt = L0 ? (gh.end === 0 ? L0.p1 : L0.p0) : null;
                         return pt ? [pt[0], pt[1]] : null; })()
              : null,
            rot: !!(e && e.shiftKey) };      // 逐线模式：Shift+拖 = 转这一根线
      if (S.gmLine) S.gmLinesManual = true;         // 拖过的线是人摆的，别再被自动认线覆盖
      cv.style.cursor = 'move';
      return;
    }
  }
  if (S.mode === 'ruler') {
    const p = toImg(ex, ey);
    S.drag = { kind: 'ruler', a: p, b: p };
    clearTimeout(S.rulerFadeT);
    S.rulerSeg = [p.x, p.y, p.x, p.y];
    return;
  }
  if (S.mode !== 'rect') return;          // 其余页签不碰选区
  // rect 模式
  const hit = hitAt(ex, ey);
  const p = toImg(ex, ey);
  if (hit && hit.part === 'rotate') {
    S.dragSnap = JSON.parse(JSON.stringify(S.rois));
    const r = S.rois[hit.i], c = boxCenter(r);
    const cs = toScreen(c.x, c.y);
    S.drag = {
      kind: 'rotate', i: hit.i, p0: p,
      startPointer: Math.atan2(ey - cs.y, ex - cs.x) * 180 / Math.PI,
      startAng: r.ang || 0,
    };
    return;
  }
  if (hit && hit.part === 'resize') {
    S.dragSnap = JSON.parse(JSON.stringify(S.rois));
    const r = S.rois[hit.i];
    S.drag = {
      kind: 'resize', i: hit.i, sx: hit.sx, sy: hit.sy,
      p0: p, c0: boxCenter(r), ang: r.ang || 0,
      hw0: (r.box[2] - r.box[0]) / 2, hh0: (r.box[3] - r.box[1]) / 2, moved: false,
    };
    return;
  }
  if (hit && hit.part === 'move') {
    S.dragSnap = JSON.parse(JSON.stringify(S.rois));
    S.sel = hit.i;
    S.drag = { kind: 'move', i: hit.i, p0: p, box0: S.rois[hit.i].box.slice(), moved: false };
    refreshRoiList(); syncRoiAngle(); draw();
    return;
  }
  S.drag = { kind: 'new', a: p, b: p };
  S.sel = -1;
  draw();
});

cv.addEventListener('pointermove', e => {
  if (!S.img) return;
  if (S.lpLock) return;                          // 长按刚删过框：这次手势剩余部分一律不动画布
  const { x: ex, y: ey } = evPos(e);
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: ex, y: ey });
  if (pinch && ptrs.size >= 2) { e.preventDefault(); pinchMove(); return; }
  if (tapPending && Math.hypot(ex - tapPending.x, ey - tapPending.y) > TAP_SLOP) tapPending = null;
  if (!S.drag) {
    if (S.mode === 'pan' || spaceDown) cv.style.cursor = 'grab';
    else if (S.mode === 'pick') cv.style.cursor = 'crosshair';
    else if (S.mode === 'ruler') cv.style.cursor = 'cell';
    else if (S.mode === 'annot') cv.style.cursor = 'crosshair';
    else if (S.mode === 'blocks') cv.style.cursor = blockHit(ex, ey) ? 'pointer' : 'default';
    else {
      const hit = hitAt(ex, ey);
      cv.style.cursor = !hit ? 'crosshair'
        : hit.part === 'move' ? 'move'
          : hit.part === 'rotate' ? 'alias' : 'nwse-resize';
    }
    return;
  }
  const d = S.drag;
  if (d.kind === 'pan') { S.panX = d.px + (ex - d.ex); S.panY = d.py + (ey - d.ey); clampPan(); drawSoon(); return; }
  const p = toImg(ex, ey);

  if (d.kind === 'gmline') {
    if (S.gmLine && (d.end === 0 || d.end === 1)) {   // 拖一头：另一头钉住，绕它转
      const fam = d.axis === 'x' ? 'a' : 'b';
      const L = (S.gmLines && S.gmLines[fam]) ? S.gmLines[fam][d.idx] : null;
      if (L) {
        const F = d.pivot || ((d.end === 0) ? L.p1 : L.p0);   // 按下时钉住的那一头，全程不动
        if (F) {
          const ang = Math.atan2(p.y - F[1], p.x - F[0]) * 180 / Math.PI;
          const a2 = ang * Math.PI / 180;
          L.ang = Math.round(ang * 10) / 10;
          L.rho = -F[0] * Math.sin(a2) + F[1] * Math.cos(a2);
          const sp = gmLineSpan(L);
          L.p0 = sp[0]; L.p1 = sp[1]; L._ctr = sp[2];
        }
        drawSoon(); return;
      }
    }
    if (S.gmLine && d.end === -1) {          // 拖中心点：整根线跟着鼠标走（不再只沿法线投）
      const fam = d.axis === 'x' ? 'a' : 'b';
      const L = (S.gmLines && S.gmLines[fam]) ? S.gmLines[fam][d.idx] : null;
      if (L) {
        const ddx = p.x - (d.lx != null ? d.lx : d.p0x), ddy = p.y - (d.ly != null ? d.ly : d.p0y);
        L.p0 = [L.p0[0] + ddx, L.p0[1] + ddy];
        L.p1 = [L.p1[0] + ddx, L.p1[1] + ddy];
        const a3 = L.ang * Math.PI / 180;
        L.rho = -L.p0[0] * Math.sin(a3) + L.p0[1] * Math.cos(a3);
        d.lx = p.x; d.ly = p.y;
        const sp = gmLineSpan(L);
        L._ctr = sp[2];
        drawSoon(); return;
      }
    }
    if (S.gmLine && d.rot) {                 // 逐线模式：绕线的中点转这一根
      const fam = d.axis === 'x' ? 'a' : 'b';
      const L = (S.gmLines && S.gmLines[fam]) ? S.gmLines[fam][d.idx] : null;
      if (L) {
        const mx = (L.p0[0] + L.p1[0]) / 2, my = (L.p0[1] + L.p1[1]) / 2;
        const a = Math.round(Math.atan2(p.y - my, p.x - mx) * 1800 / Math.PI) / 10;
        const rad = a * Math.PI / 180;
        const half = Math.hypot(L.p1[0] - L.p0[0], L.p1[1] - L.p0[1]) / 2;
        L.ang = a;
        L.p0 = [mx - Math.cos(rad) * half, my - Math.sin(rad) * half];
        L.p1 = [mx + Math.cos(rad) * half, my + Math.sin(rad) * half];
        drawSoon(); return;
      }
    }
    const off = (p.x - d.p0x) * d.n[0] + (p.y - d.p0y) * d.n[1];   // 沿这根线的法线投位移
    d.off = off;
    S.gmDrag = { kind: 'line', axis: d.axis, idx: d.idx, ldx: off * d.n[0], ldy: off * d.n[1] };
    drawSoon(); return;
  }
  if (d.kind === 'gmmove') {
    S.gmDrag = { kind: 'move', gdx: p.x - d.p0x, gdy: p.y - d.p0y };
    drawSoon(); return;
  }

  if (d.kind === 'annot') {
    const c = S.annot.cur;
    if (!c) { S.drag = null; return; }
    const last = c.pts[c.pts.length - 1];
    if (Math.hypot(p.x - last[0], p.y - last[1]) >= Math.max(1, c.r * 0.3)) {
      c.pts.push([Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);
      drawSoon();
    }
    return;
  }

  if (d.kind === 'new') { d.b = p; drawSoon(); return; }

  if (d.kind === 'ruler') {
    d.b = p;
    S.rulerSeg = [d.a.x, d.a.y, p.x, p.y];
    drawSoon(); return;
  }

  if (d.kind === 'move') {
    const r = S.rois[d.i];
    if (!r) { S.drag = null; return; }
    /* 位移一律相对“按下那一刻”算，并且先过 4 屏幕像素的死区：
       手指轻点选区的抖动（1~3 px）不该被当成拖动，否则一碰框就重算。 */
    const dx = p.x - d.p0.x, dy = p.y - d.p0.y;
    if (!d.moved && Math.hypot(dx, dy) * scale() < 4) return;
    d.moved = true;
    const bw = d.box0[2] - d.box0[0], bh = d.box0[3] - d.box0[1];
    const x0 = clamp(d.box0[0] + dx, 0, S.w - bw), y0 = clamp(d.box0[1] + dy, 0, S.h - bh);
    r.box = [x0, y0, x0 + bw, y0 + bh];
    drawSoon(); return;
  }

  if (d.kind === 'rotate') {
    const r = S.rois[d.i];
    if (!r) { S.drag = null; return; }
    if (!d.moved && Math.hypot((p.x - d.p0.x) * scale(), (p.y - d.p0.y) * scale()) < 4) return;
    const c = boxCenter(r), cs = toScreen(c.x, c.y);
    const cur = Math.atan2(ey - cs.y, ex - cs.x) * 180 / Math.PI;
    let ang = d.startAng + (cur - d.startPointer);
    if (e.shiftKey) ang = Math.round(ang / 5) * 5;
    r.ang = Math.round(ang * 10) / 10;
    d.moved = true;
    syncRoiAngle(); drawSoon(); return;      // 侧栏等松手后统一刷新，避免每帧重排
  }

  if (d.kind === 'resize') {
    const r = S.rois[d.i];
    if (!r) { S.drag = null; return; }
    if (!d.moved && Math.hypot((p.x - d.p0.x) * scale(), (p.y - d.p0.y) * scale()) < 4) return;
    const ang = d.ang;
    /* 指针位移换算到框的局部坐标系（相对按下那一刻），永远从初始状态重算：
       ① 抓住手柄时不会把边缘“吸附”到指点处（不再有起步一跳）
       ② 不会累积误差、不会来回振荡 */
    const lp = unrot(p, d.c0, ang), lp0 = unrot(d.p0, d.c0, ang);
    const dlx = lp.x - lp0.x, dly = lp.y - lp0.y;
    /* 关键：拖动的是「一条边」，而半宽 = (另一条边到这条边的距离)/2，
       所以半宽只增加位移的一半、中心也只移一半；否则边会以两倍速度跑开（看起来就是跳） */
    const hw = d.sx ? Math.max(3, d.hw0 + d.sx * dlx / 2) : d.hw0;
    const hh = d.sy ? Math.max(3, d.hh0 + d.sy * dly / 2) : d.hh0;
    const t = ang * Math.PI / 180, cs = Math.cos(t), sn = Math.sin(t);
    const mvx = d.sx ? (hw - d.hw0) * d.sx : 0, mvy = d.sy ? (hh - d.hh0) * d.sy : 0;
    const c1 = { x: d.c0.x + mvx * cs - mvy * sn, y: d.c0.y + mvx * sn + mvy * cs };
    r.box = [c1.x - hw, c1.y - hh, c1.x + hw, c1.y + hh];
    d.moved = true;
    drawSoon(); return;
  }
});

cv.addEventListener('pointerup', e => {
  ptrs.delete(e.pointerId);
  if (ptrs.size < 2) pinch = null;
  const wasPinch = pinchSeen;
  if (ptrs.size === 0) pinchSeen = false;
  S.dragSnap = null;
  /* 抬手才落地“点”：双指缩放结束后第一根手指也会走这里，所以必须看 wasPinch */
  if (tapPending) {
    const t = tapPending; tapPending = null;
    if (!wasPinch) {
      if (t.kind === 'block') toggleBlock(t.ri, t.i);
      else if (t.kind === 'pick') { pickAt(t.x, t.y); return; }
    }
  }
  if (_lpFired) {                                  // 长按已经删过框：解冻，这次抬手不再画框/改选中
    _lpFired = false; S.lpLock = false; tapPending = null; S.drag = null;
    document.body.classList.remove('dragging');
    draw(); return;
  }
  const d = S.drag;
  S.drag = null;
  document.body.classList.remove('dragging');
  if (resizePending) { resizePending = null; resizeCanvas(); }
  cv.style.cursor = 'crosshair';
  if (!d) { draw(); return; }
  if (d.kind === 'pan') { draw(); return; }
  if (d.kind === 'gmline') {
    S.gmDrag = null;
    if (S.gmLine) {                          // 逐线模式：改的是线本身，不是"偏移量"
      const fam = d.axis === 'x' ? 'a' : 'b';
      const L = (S.gmLines && S.gmLines[fam]) ? S.gmLines[fam][d.idx] : null;
      if (!L) { draw(); return; }
      if (d.end == null && !d.rot && d.off) {
        const rad = L.ang * Math.PI / 180, nx = -Math.sin(rad), ny = Math.cos(rad);
        L.p0 = [L.p0[0] + nx * d.off, L.p0[1] + ny * d.off];
        L.p1 = [L.p1[0] + nx * d.off, L.p1[1] + ny * d.off];
      }
      runModelGrid(); return;
    }
    if (!d.off) { draw(); return; }
    if (d.axis === 'x') S.gmOff.dx[d.idx - 1] = (S.gmOff.dx[d.idx - 1] || 0) + d.off;
    else S.gmOff.dy[d.idx - 1] = (S.gmOff.dy[d.idx - 1] || 0) + d.off;
    runModelGrid(); return;
  }
  if (d.kind === 'gmmove') {
    const dd = S.gmDrag || { gdx: 0, gdy: 0 };
    S.gmDrag = null;
    if (!dd.gdx && !dd.gdy) { draw(); return; }
    S.gmOff.ox += dd.gdx; S.gmOff.oy += dd.gdy;
    runModelGrid(); return;
  }
  if (d.kind === 'annot') {
    const c = S.annot.cur;
    S.annot.cur = null;
    if (c && c.pts.length) { S.annot.strokes.push(c); debouncedAnnot(); }
    draw();
    return;
  }
  if (d.kind === 'new') {
    const a = d.a, b = d.b;
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
    if (x1 - x0 < 6 || y1 - y0 < 6) {
      const q = evPos(e);
      const hit = hitAt(q.x, q.y);
      S.sel = hit ? hit.i : -1;
      refreshRoiList(); syncRoiAngle(); draw();
      demoResumeSoon();                     // 只是点了一下、没框成：示范过一会儿再回来教
      return;
    }
    S.rois.push({ box: [x0, y0, x1, y1], ang: 0 });
    S.sel = S.rois.length - 1;
    // 重新框选 = 换了一片样品：行列/歪角的手改标记作废，让程序按新框再认一次
    // （拖已有框的边只算微调，不清标记——否则刚手填的列数会被自己挪一下就覆盖掉）
    S.gmColsManual = false; S.gmRowsManual = false; S.gmAngManual = false;
    S.gmCountsSig = ''; S.gmAutoSig = ''; S.gmLines = null;   // 新框：逐线的线集合重新认
    S.gm = null; S.gmGridSig = '';              // 旧格网/刀带对应上一组选区，新框一出现就作废
    if (S.exmode === 'grid' && S.blocks) {      // 块也属于旧格网 → 一起清掉，别留过期蚂蚁线
      S.blocks = null; try { renderBlocks(); } catch (_) {}
    }
    dropOverlay();                              // 旧覆盖层是按上一组选区算的
    refreshRoiList(); syncRoiAngle(); draw();
    try { syncSampleUI(); } catch (_) {}        // 简单模式空态文案要按“已框/未框”换
    // 半自动没开 → 框完**不自动算**（用户要求：别替他先跑一遍，等他按「计算」或勾半自动）
    if (S.semi) {
      if (S.exmode === 'grid') scheduleGm();          // 判法=格网：只跑格网，不跑像素分析/扫 k
      else scheduleSemi();
    }
    // 半自动没开：到这里就结束，什么都不跑（以前这里有一句 else analyze()，
    // 于是“关闭半自动”照样会 analyze → knee → autosample → blocks → grid 全跑一遍）
    return;
  }
  if (d.kind === 'ruler') {
    const a = d.a, b = d.b;
    S.rulerSeg = null;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg >= 12) measureGroove(a, b);          // 拖一段 = 量刀缝（读数只画在画布上）
    else addCalibPoint(b);                       // 轻点 = 四点标定（第 1 条刻度线两端 → 第 2 条两端）
    draw(); return;
  }
  if (d.moved) {
    refreshRoiList();
    // 半自动没开：拖动框图也不自动重算（等用户按「计算」）
    if (!S.semi) { draw(); return; }
    if (S.exmode === 'grid') scheduleGm(); else { analyze(); scheduleGm(); }
  }
  draw();
});

cv.addEventListener('dblclick', () => fitView());
cv.addEventListener('pointercancel', e => {
  if (e && e.pointerId != null) ptrs.delete(e.pointerId);
  if (ptrs.size < 2) pinch = null;
  if (ptrs.size === 0) pinchSeen = false;
  demoResumeSoon();
  tapPending = null; S.dragSnap = null;
  S.drag = null; document.body.classList.remove('dragging');
  if (resizePending) { resizePending = null; resizeCanvas(); }
});
cv.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (!S.img) return;
  // Android 长按 = contextmenu（约 500ms 就发，比 550ms 定时器还早）：
  // 这条必须走 _lpDeleteAt，把拖拽冻结掉，否则删完 R1 剩下的框会跟着手指滑。
  if (_touches.size > 0 || (e.pointerType && e.pointerType !== 'mouse')) { _lpDeleteAt(e.clientX, e.clientY); return; }
  const q = evPos(e), p = toImg(q.x, q.y);
  if (S.mode !== 'rect') return;                 // 只在「框选」页右键才动选区
  for (let i = S.rois.length - 1; i >= 0; i--) {
    if (poi(S.rois[i], p.x, p.y)) { deleteRoi(i); return; }
  }
  // 点在框**外**也当删除（以前框外右键没反应）——只删一个，别把别的选区一起清掉；
  // 并且只在「框选」页生效：吸色/量尺/块确认页右键不该动选区
  if (S.mode === 'rect') _delOneRoi(p);
});

/* 手机没有右键：画布上「框外」长按 550ms（手指不动）＝删除框选区。
   三条护栏，都是为了不把双指缩放/拖框搞坏：
   ① 只对触摸/笔生效（鼠标有右键）；
   ② 双指手势（ptrs.size > 1）一律不武装，第二根手指一落就取消；
   ③ 手指移动超过 10px 取消。 */
let _lpT = null, _lpXY = null, _lpFired = false, _lpTarget = -1;
function _lpCancel() { if (_lpT) { clearTimeout(_lpT); _lpT = null; } _lpXY = null; }

/* 删「手指底下那一个」选区。
   早期版本按 S.sel 删 → 用户长按 R2 却删掉了正激活的 R3；
   再早还一律 clearAllRois() → 一删整片都没了。现在只认点击位置：
   压在哪个框上就删哪个，压不到框就什么都不做。 */
function _delOneRoi(p) {
  for (let i = S.rois.length - 1; i >= 0; i--) {
    if (poi(S.rois[i], p.x, p.y)) { deleteRoi(i); return true; }
  }
  return false;
}

/* 手机长按删框的唯一入口：删掉手指底下那个，并把这次手势彻底冻住。
   Android 长按会先发 contextmenu（约 500ms），比我们的 550ms 定时器还早，
   所以两条路必须都走这里，并用 _lpDone 去重，否则会各删一个。 */
let _lpDone = 0;
function _lpDeleteAt(cx, cy) {
  if (!S.img || S.mode !== 'rect' || !S.rois.length) return false;
  const q = evPos({ clientX: cx, clientY: cy });
  const p = toImg(q.x, q.y);
  let on = -1;
  for (let i = S.rois.length - 1; i >= 0; i--) {
    if (poi(S.rois[i], p.x, p.y)) { on = i; break; }
  }
  if (on < 0) return false;                      // 没压着框：什么都不做
  _lpDone = Date.now();
  _lpFired = true;
  S.lpLock = true;                               // 手指还按着：这次手势剩余部分不动画布
  S.drag = null;
  document.body.classList.remove('dragging');
  deleteRoi(on);
  draw();
  return true;
}

/* 自己数触摸指头：不能用 ptrs —— 双指缩放时 ptrs 里有没有值取决于是谁先注册的，
   实测合成事件下它是 0，靠它挡不住误删。 */
const _touches = new Set();
cv.addEventListener('pointerdown', e => {
  if (!S.img) return;
  if (e.pointerType !== 'mouse') {
    if (e.isPrimary) _touches.clear();       // 新的一次触摸：先清掉可能残留的旧指头
    // 手机上手指抬在画布外时 cv 收不到 pointerup，残一条旧记录就再也长按不动了
    _touches.add(e.pointerId);
  }
  _lpCancel();                                  // 任何新按下都先取消上一次的倒计时
  if (e.pointerType === 'mouse') return;        // 鼠标用右键
  if (S.mode !== 'rect') return;                // 只在「框选」页长按才删（吸色/量尺/块确认页不删）
  if (_touches.size > 1) return;                // 双指：这是缩放，不删
  _lpXY = [e.clientX, e.clientY];
  _lpT = setTimeout(() => {
    _lpT = null;
    if (_touches.size > 1) return;
    if (S.mode !== 'rect') return;
    const q = evPos(e), p = toImg(q.x, q.y);
    // 只在「压着某个框」时才算长按删除。框外长按不删（以前会删 S.sel，删错人）
    let on = -1;
    for (let i = S.rois.length - 1; i >= 0; i--) {
      if (poi(S.rois[i], p.x, p.y)) { on = i; break; }
    }
    if (on < 0) return;
    if (Date.now() - _lpDone < 800) return;    // contextmenu 那条路已经删过了
    _lpDeleteAt(e.clientX, e.clientY);
  }, 550);
});
cv.addEventListener('pointermove', e => {
  if (S.lpLock) return;                      // 长按已经删过框：这次手势剩余部分一律不动画布
  if (!_lpT || !_lpXY) return;
  if (_touches.size > 1 || Math.hypot(e.clientX - _lpXY[0], e.clientY - _lpXY[1]) > 10) _lpCancel();
});
// 抬手/取消挂在 window 上（capture）：手指在画布外抬起也能收到，否则 _touches 会留残指
['pointerup', 'pointercancel'].forEach(ev => window.addEventListener(ev, e => {
  if (e && e.pointerType !== 'mouse' && e.pointerId != null) _touches.delete(e.pointerId);
  _lpCancel();
}, true));
cv.addEventListener('pointerleave', _lpCancel);
cv.addEventListener('wheel', e => {
  if (!S.img) return;
  e.preventDefault();
  const q = evPos(e);
  zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, q.x, q.y);
}, { passive: false });

window.addEventListener('keydown', e => {
  if (e.code === 'Space') { spaceDown = true; }
  if (e.target.matches('input,select,textarea')) return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (S.sel >= 0) { e.preventDefault(); deleteRoi(S.sel); }
  } else if (e.key.startsWith('Arrow')) {
    if (S.sel < 0) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const r = S.rois[S.sel];
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    const bw = r.box[2] - r.box[0], bh = r.box[3] - r.box[1];
    const x0 = clamp(r.box[0] + dx, 0, S.w - bw), y0 = clamp(r.box[1] + dy, 0, S.h - bh);
    r.box = [x0, y0, x0 + bw, y0 + bh];
    dropOverlay();
    draw();
    debouncedAnalyze();
  } else if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); fitView(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === '1') { e.preventDefault(); zoomOne(); }
});
window.addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });

/* 画布尺寸跟着容器走：侧栏内容变化（列表变长、滚动条出现）时位图不会和 CSS 尺寸脱节，
   否则“画布逻辑像素 ≠ 屏幕像素”，拖动就会一格一格地跳 */
if (window.ResizeObserver) {
  const ro = new ResizeObserver(() => {
    const r = wrap.getBoundingClientRect();
    if (Math.abs(Math.round(r.width) - S.cw) > 0.5 || Math.abs(Math.round(r.height) - S.ch) > 0.5) {
      if (S.drag) resizePending = true; else scheduleResize();
    }
  });
  ro.observe(wrap);
}
window.addEventListener('resize', scheduleResize);

/* ------------------------------------------------------------------ 图片装载 */
function loadImage(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => { S.img = im; res(im); };
    im.onerror = () => rej(new Error(T('图片加载失败', 'Failed to load the image')));
    im.src = url;
  });
}

/* 带字节进度的图片加载（打开记录时用：WAN 上要几秒，得让人看见在动） */
async function loadImageProgress(url, onProg, signal) {
  const resp = await fetch(url, { signal, cache: 'force-cache' });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  const total = +(resp.headers.get('content-length') || 0);
  const ct = resp.headers.get('content-type') || 'image/jpeg';
  if (!resp.body || !resp.body.getReader) {
    const b = await resp.blob();
    return await loadImage(URL.createObjectURL(b));
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    if (onProg) onProg(got, total);
  }
  return await loadImage(URL.createObjectURL(new Blob(chunks, { type: ct })));
}

/* ---------------- 上传进度 ---------------- */
function upShow(title) {
  const w = $('#upWrap');
  if (!w) return;
  $('#upTitle').textContent = title;
  upSet(0, T('准备中…', 'Preparing…'));
  w.classList.remove('hide');
}
function upHide() { const w = $('#upWrap'); if (w) w.classList.add('hide'); }

/* 不知道还要多久的阶段，让进度条慢慢爬，别停在原地像卡死 */
function creepStart(from, to, sub, ms) {
  let v = from;
  upSet(v, sub);
  const t = setInterval(() => { v = Math.min(to, v + 1.2); upSet(v, sub); }, ms || 400);
  return () => clearInterval(t);
}
function upSet(pct, sub) {
  const f = $('#upFill');
  if (f) f.style.width = Math.max(0, Math.min(100, pct)) + '%';
  const s = $('#upSub');
  if (s) s.textContent = sub;
}

let upXhr = null;          // 当前上传请求，供右上角 × 取消
document.addEventListener('DOMContentLoaded', () => {
  startAnts();
  // 分页用法说明：× 关掉后记住（localStorage），下次进来不再显示
  [['guideRuler', 'guideRulerX', 'baige.guide.ruler'],
   ['guideAnnot', 'guideAnnotX', 'baige.guide.annot']].forEach(([boxId, btnId, key]) => {
    const box = $('#' + boxId), btn = $('#' + btnId);
    let off = false;
    try { off = localStorage.getItem(key) === '1'; } catch (_) { off = false; }
    if (box && off) box.classList.add('hide');
    if (btn) btn.onclick = e => {
      e.preventDefault(); e.stopPropagation();
      if (box) box.classList.add('hide');
      try { localStorage.setItem(key, '1'); } catch (_) {}
    };
  });
  const x = $('#upCancel');
  if (x) x.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    if (upXhr) { setStatus(T('取消中…', 'Cancelling…')); upXhr.abort(); }
    else if (S.openAbort) { try { S.openAbort.abort(); } catch (_) {} S.openAbort = null; upHide(); setStatus(T('已取消', 'Cancelled')); }
  };
});

function uploadXHR(fd, onProg) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    upXhr = xhr;
    const t0 = performance.now();
    xhr.open('POST', 'api/upload');
    xhr.setRequestHeader('X-Baige-Lang', I18N.lang);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch (e) { reject(new Error(T('响应解析失败', 'Malformed server response'))); }
      } else {
        reject(new Error((xhr.responseText || ('HTTP ' + xhr.status)).slice(0, 200)));
      }
    };
    xhr.onerror = () => reject(new Error(T('网络中断（检查网络或代理）', 'Network interrupted (check your connection or proxy)')));
    xhr.onabort = () => reject(new Error(T('已取消', 'Cancelled')));
    xhr.onloadend = () => { if (upXhr === xhr) upXhr = null; };
    if (xhr.upload) {
      xhr.upload.onprogress = e => {
        if (!e.lengthComputable) return;
        onProg(e.loaded, e.total, performance.now() - t0);
      };
    }
    xhr.send(fd);
  });
}

/* 外层反代对 >1 MB 的请求体直接 500（nginx+oauth2 那层），所以大图走分片：
   切成 400 KB 小块逐个 POST，服务端拼回同一份字节（sha1 不变，判重口径不受影响）。 */
const CHUNK_BYTES = 400 * 1024;
const CHUNK_OVER = 900 * 1024;          // 超过这个大小就改走分片

function chunkXHR(url, body, isJSON) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    upXhr = xhr;
    xhr.open('POST', url);
    if (isJSON) xhr.setRequestHeader('Content-Type', 'application/json');
    else xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText || '{}')); }
        catch (e) { reject(new Error(T('响应解析失败', 'Malformed server response'))); }
      } else {
        reject(new Error((xhr.responseText || ('HTTP ' + xhr.status)).slice(0, 200)));
      }
    };
    xhr.onerror = () => reject(new Error(T('网络中断（检查网络或代理）', 'Network interrupted (check your connection or proxy)')));
    xhr.onabort = () => reject(new Error(T('已取消', 'Cancelled')));
    xhr.onloadend = () => { if (upXhr === xhr) upXhr = null; };
    xhr.send(body);
  });
}

async function uploadChunked(file, onProg) {
  const uid = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const n = Math.max(1, Math.ceil(file.size / CHUNK_BYTES));
  const t0 = performance.now();
  let sent = 0;
  for (let i = 0; i < n; i++) {
    const blob = file.slice(i * CHUNK_BYTES, Math.min(file.size, (i + 1) * CHUNK_BYTES));
    await chunkXHR(`api/upload/chunk?uid=${encodeURIComponent(uid)}&idx=${i}&total=${n}`
                   + `&name=${encodeURIComponent(file.name || '')}`, blob, false);
    sent += blob.size;
    onProg(sent, file.size, performance.now() - t0, i + 1, n);
  }
  return chunkXHR('api/upload/finish', JSON.stringify({ uid, name: file.name || '' }), true);
}

async function upload(file) {
  if (!file) return;
  setStatus(t('res.uploading'));
  const fd = new FormData();
  fd.append('file', file);
  const mb = (file.size || 0) / 1e6;
  upShow(T(`上传 ${file.name || '图片'}（${mb.toFixed(1)} MB）`,
      `Uploading ${file.name || 'image'} (${mb.toFixed(1)} MB)`));
  try {
    const onProg = (loaded, total, ms, part, parts) => {
      const pct = total ? 100 * loaded / total : 0;
      const secs = ms / 1000;
      const spd = secs > 0.35 ? (loaded / 1e6) / secs : 0;
      const tag = parts ? T(`　分片 ${part}/${parts}`, ` · chunk ${part}/${parts}`) : '';
      if (loaded >= total) {
        upSet(100, T(`上传完成 ${mb.toFixed(1)} MB${tag}　服务器解码中…`,
      `Uploaded ${mb.toFixed(1)} MB${tag} — server decoding…`));
      } else {
        upSet(pct, `${pct.toFixed(0)}%　${(loaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`
          + (spd ? `　${spd.toFixed(1)} MB/s` : '') + tag);
      }
    };
    let meta;
    try {
      meta = await uploadXHR(fd, onProg);          // 正常就一次整传
    } catch (err) {
      // 外层反代的 body 上限（曾把 >1 MB 回成 500）偶尔复发：大图自动退到分片再试一次
      if (file.size > CHUNK_OVER && !/已取消/.test(err.message || '')) {
        upSet(0, T('整传被反代拦下，改用分片重传…', 'The proxy rejected the single-shot upload — retrying in chunks…'));
        meta = await uploadChunked(file, onProg);
      } else {
        throw err;
      }
    }
    S.id = meta.id; S.name = meta.name; S.ow = meta.ow; S.oh = meta.oh;
    S.shrunkNote = meta.shrunk_note || ''; S.origW = meta.orig_w || meta.ow; S.origH = meta.orig_h || meta.oh;
    S.res = meta.default_res || 'full'; S.rot = 0;
    await refetchImage();
    S.rois = []; S.sel = -1; S.samples = []; S.selSample = -1;
    S.overlayUrl = null; S.overlayImg = null; S.contourUrl = null; S.contourImg = null;
    S.annot.strokes = []; S.annot.cur = null; S.annot.res = null;
    S.tol = 25; S.purity = 0.5;              // 容差/纯度跟着图走，重置
    S.widthTouched = false; S.suggRetry = false;
    // 刀缝宽度也不沿用：上一张手设的 k 是那张图的（不同相机/倍率下同一个数不是同一段宽度），
    // 新图一律回到"没量过"的初值，交给判法重定——半自动会带 r.line_px 回来，
    // 或用「建议值」按钮按露底厚度算。手改标记一并作废，否则自动值会被 lineManual 挡住。
    S.line = 1; S.lineSrc = 'default'; S.lineManual = false;
    S.gmColsManual = false; S.gmRowsManual = false; S.gmAngManual = false;
    S.gmCountsSig = ''; S.gmAutoSig = ''; S.samplesManual = false;   // 新图：格数/歪角/分色都可以重新自动
    S.suggest = null; S.suggestSrc = ''; S.suggestHold = null; S.knee = null; S.kneeWarn = '';
    clearImageState();                      // 结果卡/胶囊/建议阈值/诊断全部清空
    $('#chkAutoTol').checked = true; S.autoTol = true;
    syncParams(); syncSampleUI(); refreshRoiList();
    $('#fileName').textContent = meta.name || T('未命名', 'untitled');
    $('#drop').classList.add('hide');
    fitView();
    const resTxt = (meta.default_res === 'full') ? T('全画质', 'full resolution') : (T('长边 ', 'long edge ') + meta.default_res);
    setResult(T(`已打开：${meta.name}\n原图 ${meta.ow}×${meta.oh} → 分析 ${meta.w}×${meta.h}（${resTxt}）\n` +
      (meta.dng ? `DNG：${meta.dng}\n` : '') +
      (uiIsBasic()
        ? `\n下一步：在图上拖出划格区，松手就自动出结果。`
        : `\n下一步：切到「吸色」页 → 在完好漆膜上点一下，在露底基材上点一下 → 回「框选」页框出划格区。`),
      `Opened: ${meta.name}\noriginal ${meta.ow}×${meta.oh} → analysed ${meta.w}×${meta.h} (${resTxt})\n` +
      (meta.dng ? `DNG: ${meta.dng}\n` : '') +
      `\nNext: go to “Pick” → click the intact coating, click the exposed substrate → back to “Frame” and frame the cross-hatch area.`));
    updateFileInfo();
    idleHint();
    upHide();
    demoSync();                             // 简单模式：教一次“在图上拖框”，框一出现就自动收
  } catch (err) {
    upHide();
    setStatus('');
    if (err.message === T('已取消', 'Cancelled')) setResult(T('已取消这次上传，可以重新拖一张进来。', 'Upload cancelled — drop another image when you are ready.'));
    else setResult(T('打开失败：', 'Failed to open: ') + err.message);
  }
}

async function refetchImage(onProg, signal) {
  const meta = await post('api/load', { id: S.id, res: S.res }, 'POST', signal);
  S.w = meta.w; S.h = meta.h; S.note = meta.note || '';
  S.shrunkNote = meta.shrunk_note || S.shrunkNote || '';
  const url = 'api/image/' + S.id + '?res=' + encodeURIComponent(S.res) + '&v=' + Date.now();
  if (onProg) await loadImageProgress(url, onProg, signal);
  else await loadImage(url);
  S.fit = Math.min(S.cw / S.w, S.ch / S.h);
  updateFileInfo();
}

function updateFileInfo() {
  if (!S.id) return;
  const k = (S.ow / S.w);
  const an = S.analysis;
  const extra = (S.roiNative && an && an.roi_native && an.w)
    ? ' · ' + tf('file.roinative', an.w, an.h, an.scale.toFixed(2))
    : '';
  $('#fileInfo').textContent = (S.shrunkNote ? `⚠ ${noteText(S.shrunkNote)} · ` : '') +
    tf('file.info', S.ow, S.oh, S.w, S.h, k.toFixed(2)) +
    extra +
    (Math.abs(S.rot) > 1e-6 ? ' · ' + tf('file.rotated', S.rot.toFixed(1)) : '') +
    (S.note ? ` · ${noteText(S.note)}` : '');
}

/* 服务端给的是中文提示（第二阶段才做服务端 i18n）：英文界面按已知形状就地翻译 */
function noteText(s) {
  if (!s || I18N.lang !== 'en') return s || '';
  let m;
  if ((m = s.match(/^已按内存上限（([\d.]+) MP）降采样分析$/)))
    return `downscaled to the ${m[1]} MP analysis cap`;
  if ((m = s.match(/^已启用「选区原生像素」：只分析框内 ([\d.]+) MP/)))
    return `native ROI: analysing ${m[1]} MP inside the box, no downscaling (k stays in canvas units)`;
  if ((m = s.match(/^已解码 DNG：点白平衡 \+ 曝光对齐（×([\d.]+)），未做锐化$/)))
    return `DNG decoded: white balance + exposure aligned (×${m[1]}), not sharpened`;
  if ((m = s.match(/^原图 (\d+)×(\d+)，上传时超过 (\d+) MP 上限，存档已缩到 (\d+)×(\d+)（(\d+)%）$/)))
    return `original ${m[1]}×${m[2]} exceeded the ${m[3]} MP cap; stored at ${m[4]}×${m[5]} (${m[6]}%)`;
  return s;
}

/* ------------------------------------------------------------------ 分析 */
/* 判法 = auto 时只是“先自动定个 k”，真正算的时候仍按宽度判法 */
function srvMode() { return (S.exmode === 'auto' || S.exmode === 'auto_blk' || S.exmode === 'grid') ? 'width' : S.exmode; }
function payload() {
  return {
    id: S.id, res: S.res,
    rois: S.rois.map(r => ({ box: r.box, ang: r.ang || 0 })),
    samples: S.samples.map(s => ({ rgb: s.rgb, role: s.role, manual: !!s.manual })),
    tol: S.tol, purity: S.purity, line_px: S.line, mode: srvMode(),
    want_hist: true, detail: S.detail, overlay: true,
    ruler_hist: S.rulerHist, ruler_full: S.rulerFull,
    soft: false,                      // 软权重已撤下，不再参与计算
    roi_native: !!S.roiNative,
    want_suggest: (S.exmode === 'width'),    // 按块数回落时 k 由判法定，别让服务器再猜一遍
    auto_suggest: (S.exmode === 'width' && !S.widthTouched && !S.suggRetry && S.line <= 1),
    want_tol_sens: !!S.detail,               // 仅开「诊断明细」才额外算 0.75/1.25× 容差敏感性，平时省 2 遍形态学
    // 标定过就带上「原图尺度」：导出图按自己的栅格换算，报告里也写 1 cm = N px
    // mm_per_px 是「分析图口径」：k 也在这套栅格上，所以服务端直接乘就行；
    // mm_per_px_full 只留给老的整图换算（ROI 原生裁剪时图宽比值不等于缩放，别用它）
    ...(S.calib ? { mm_per_px: 1 / S.calib.px_per_mm,
                    bar_px_per_mm_full: S.calib.px_per_mm_full || S.calib.px_per_mm,
                    mm_per_px_full: 1 / (S.calib.px_per_mm_full || S.calib.px_per_mm) } : {}),
  };
}

/* 按钮的“计算中…”要盖住两段：分析 + 列块/画蚂蚁线。只盖分析的话，
   分析一结束按钮就变回“计算”，但蚂蚁线还是淡色（块还没回来），看着像算完了其实没有。 */
function refreshCalcBtn() {
  const b = !!(S.busy || S.blocksBusy || S.blocksDue);
  $('#btnCalc').disabled = b;
  $('#btnCalc').textContent = b ? t('res.calculating') : t('btn.calc');
}
function setBusy(b, label, sub) { S.busy = b; refreshCalcBtn(); bgTask(b ? (label || T('正在计算…', 'Working…')) : '', b ? sub : ''); }

/* 左下角「后台在算什么」：一直转到算完，带秒数。
   用户原话「干等会以为挂掉的」——服务端认线最坏要几秒，没这个提示就像死机。 */
let bgT0 = 0, bgLabel = '', bgSub = '', bgTimer = null, bgHold = null;

/* 左下角那块「后台在算什么」。三行：
   第 1 行 阶段 + 秒数；第 2 行 这次算的是哪个框、什么判法；第 3 行 算完的收尾数字。 */
function bgTask(label, sub) {
  const el = $('#bgTask');
  if (bgTimer) { clearInterval(bgTimer); bgTimer = null; }
  if (bgHold) { clearTimeout(bgHold); bgHold = null; }
  if (!el) return;
  if (!label) {
    if (bgHold) return;                  // 收尾那行还挂着（bgDone），别被 setBusy(false) 提前关掉
    el.hidden = true; el.innerHTML = ''; bgLabel = ''; bgSub = ''; return;
  }
  bgLabel = label; bgSub = sub || ''; bgT0 = Date.now();
  el.hidden = false;
  el.innerHTML = '<div class="bg1"><b>' + label + '</b><span class="bgt">0.0s</span></div>' +
                 (bgSub ? '<div class="bg2">' + bgSub + '</div>' : '') +
                 '<div class="bg3" hidden></div>';
  bgTimer = setInterval(() => {
    const e2 = $('#bgTask');
    if (!e2 || e2.hidden) return;
    const s = (Date.now() - bgT0) / 1000;
    const t = e2.querySelector('.bgt');
    if (t) t.textContent = (s < 10 ? s.toFixed(1) : s.toFixed(0)) + 's';
  }, 200);
}

/* 算完停 2.6 秒再收：留一行收尾数字，否则一闪就没了，用户不知道刚才算了什么 */
function bgDone(text, warn) {
  const el = $('#bgTask');
  if (!el || el.hidden) return;
  if (bgTimer) { clearInterval(bgTimer); bgTimer = null; }
  const s = ((Date.now() - bgT0) / 1000).toFixed(1);
  const t = el.querySelector('.bgt');
  if (t) t.textContent = s + 's';
  const l3 = el.querySelector('.bg3');
  if (l3 && text) {
    l3.hidden = false;
    l3.innerHTML = (warn ? '<span class="bgw">⚠ ' : '<span>✓ ') + text + '</span>';
  }
  bgHold = setTimeout(() => { const e3 = $('#bgTask'); if (e3) { e3.hidden = true; e3.innerHTML = ''; } }, 2600);
}

/* 当前那个框的尺寸，给进度条第二行当上下文 */
function bgBoxText() {
  const r = (S.rois && S.rois[0] && S.rois[0].box) || null;
  if (!r) return '';
  return '框 ' + Math.round(r[2] - r[0]) + '×' + Math.round(r[3] - r[1]) + 'px';
}

/* 刀缝值从哪来：自动算的 / 沿用的 / 手设的 / 量尺量的 / 记录里的。
   “沿用”是最容易被误当成结果的一种——算不出 k 时它就是上一次的值。 */
function markLineSrc(src) {
  if (src) S.lineSrc = src;
  const el = $('#lineSrc'); if (!el) return;
  const map = {
    auto:   ['自动算出', 'derived'],
    keep:   ['沿用·未算出', 'inherited (not derived)'],
    manual: ['手设', 'set by hand'],
    suggest:['建议值·按露底', 'suggested (bare thickness)'],
    fallback:['沿用·未算出', 'inherited (not derived)'],   // 旧状态：算不出阈值时已改为沿用，不再切 1 px
    ruler:  ['量尺量的', 'measured'],
    record: ['记录里的', 'from record'],
    grid:   ['格网实测缝宽', 'measured on the grid'],
    grid_keep:['格网未识别·沿用', 'grid not found · inherited'],
    default:['默认值·未量', 'default (never measured)'],
  };
  const x = map[S.lineSrc] || map.default;
  el.textContent = '（' + T(x[0], x[1]) + '）';
  const warn = (S.lineSrc === 'keep' || S.lineSrc === 'default'
                || S.lineSrc === 'fallback' || S.lineSrc === 'grid_keep');
  el.style.color = warn ? '#d29922' : '';
  el.title = warn
    ? T('这个宽度不是算法算出来的，请到量尺页量一条刀缝，或在「刀缝宽度」表里点一行',
        'This width was not derived — measure a cut on the ruler tab, or click a row in the cut-width table')
    : '';
}

/* 换判法 = 换「这个宽度是怎么来的」，旧标签必须一起换掉。
   否则从「按露底分布」（给不出阈值·用 1 px）切到「按标准百格」，
   刀缝旁边还挂着上一套判法的结论，看着像格网算出来的。 */
function syncLineSrcForMode() {
  if (S.lineManual) { markLineSrc('manual'); return; }
  if (S.lineSrc === 'record' || S.lineSrc === 'ruler') return;   // 这两种来源跟判法无关
  if (S.exmode === 'grid') markLineSrc((S.gm && S.gm.ok) ? 'grid' : 'grid_keep');
  else markLineSrc('keep');                                      // 等判法定出 k 再改成 auto/suggest
}
function setBlocksBusy(b) { S.blocksBusy = b; refreshCalcBtn(); }

/* 自动定刀缝：扫 k 曲线，取“再降 1 px 露底就突增”的上侧那一档 */
let kneeBusy = false;
function kneeSig() {
  return JSON.stringify({
    r: S.rois.map(r => [Math.round(r.box[0]), Math.round(r.box[1]), Math.round(r.box[2]), Math.round(r.box[3]), r.ang || 0]),
    s: S.samples.map(s => s.rgb.join(',') + s.role),
    t: S.tol, p: S.purity, n: S.roiNative ? 1 : 0, res: S.res,
  });
}
function renderKneeWarn() {
  const el = $('#kneeWarn');
  const t = (S.kneeWarn || '').trim();   // 判法无关：没检出露底 / 两种判据都没有台阶时，任何判法都要显示
  if (el) { el.textContent = t; el.style.display = t ? 'block' : 'none'; }
  // 顶栏那个常驻小黄标：判法在「量尺」标签页里，平时看不见，别让人漏掉
  const pill = $('#warnPill');
  if (pill) {
    pill.style.display = t ? '' : 'none';
    pill.title = t;
    pill.onclick = () => {
      const b = $$('.tabs button').find(x => x.dataset.tab === 'ruler');
      if (b) b.click();
    };
  }
  try { renderBasicAuto(); } catch (_) {}
}

function goRulerTab() {
  const b = $$('.tabs button').find(x => x.dataset.tab === 'ruler');
  if (b) b.click();
}

function renderKnee() {
  const el = $('#kneeInfo'); if (!el) return;
  if (S.exmode === 'grid') { el.innerHTML = ''; try { renderKneeWarn(); } catch (_) {} return; }
  if (S.exmode === 'width') {
    // 判法说明已经写在「刀缝判法」下面那行小字里，这里不再重复长段落
    el.innerHTML = ''; try { renderKneeWarn(); } catch (_) {} return;
  }
  if (!S.knee || !S.knee.rows) { el.textContent = ''; return; }
  const autoNow = (S.exmode === 'auto' || S.exmode === 'auto_blk');
  const isGrid = (S.exmode === 'grid');
  // 每一行都能点：点哪档就把刀缝设成哪档，边看蚂蚁线边挑
  const rows = S.knee.rows.map(r => {
    const on = r.k === S.line;
    return '<div class="krow' + (on ? ' on' : '') + '" data-k="' + r.k + '" style="cursor:pointer;padding:1px 4px;border-radius:3px;'
      + (on ? 'background:rgba(88,166,255,.18);color:#8cc8ff;font-weight:600' : '') + '">'
      + (on ? '▶ ' : '&nbsp;&nbsp;') + String(r.k).padStart(2) + ' px' + T('   块 ', '  blocks ')
      + String(r.n).padStart(3) + T('   露底 ', '  bare ') + r.pct.toFixed(2) + '%</div>';
  }).join('');
  const label = isGrid ? T('刀缝宽度与块数', 'Cut width vs. blocks')
    : (S.exmode === 'auto_blk') ? T('刀缝宽度与块数', 'Cut width vs. blocks') : T('按露底分布', 'By bare area');
  el.innerHTML = (isGrid
      ? '<b>' + T('刀缝宽度与块数（当前 ' + S.line + ' px）', 'Cut width vs. blocks (now ' + S.line + ' px)') + '</b>'
        + T('：点一行就用该宽度（橙色带随之变宽），格网立刻重算。'
            + (S.knee.derived ? '算法建议 ' + S.knee.k + ' px。' : '算法没给出建议，自己挑一行。'),
            ': click a row to use that width; the grid recomputes at once. '
            + (S.knee.derived ? 'Algorithm suggests ' + S.knee.k + ' px.' : 'No suggestion was derived; pick a row.'))
      : autoNow
      ? (S.knee.derived
          ? '<b>' + label + T('：', ': ') + S.knee.k + ' px</b>' + T('（', ' (') + (S.knee.why || '') + T('）', ')')
          : '<b style="color:#d29922">' + label + T('：没定出</b>', ': no width derived</b>')
            + T('（', ' (') + (S.knee.why || '') + T('）—— 下面 ▶ 是沿用的 ' + S.line + ' px，不是算出来的',
                ') — the ▶ row below is the inherited ' + S.line + ' px, not a derived value'))
      : '<b>' + T('刀缝宽度与块数', 'Cut width vs. blocks') + '</b>'
        + T('（建议 ' + (S.knee.k || '—') + ' px，当前按你设的 ' + S.line + ' px；点下面任意一行就改用它）',
          ` (suggested ${S.knee.k || '—'} px, currently using your ${S.line} px; click any row below to switch)`))
    + '<div style="margin-top:6px;font-size:11.5px;line-height:1.5">' + rows + '</div>'
    + '<div style="opacity:.65;font-size:11px;margin-top:2px">'
    + T('点任意一行 = 用它当刀缝宽度（▶ 是当前用的）', 'Click any row = use that cut width (▶ marks the current one)')
    + '</div>';
  el.querySelectorAll('.krow').forEach(d => {
    d.onclick = () => { setLine(+d.dataset.k); renderKnee(); };
  });
  try { renderKneeWarn(); } catch (_) {}
}

/* 没有 k 曲线时给一句话，别让面板空着让人以为功能没了 */
function updateKneeHint() {
  const el = $('#kneeInfo'); if (!el) return;
  if (S.exmode === 'grid') { el.innerHTML = ''; try { renderKneeWarn(); } catch (_) {} return; }
  if (S.knee && S.knee.rows && S.knee.rows.length) { renderKnee(); return; }
  if (S.exmode === 'width') { renderKnee(); return; }             // 按露底分布：统一由 renderKnee 出一句“扫没扫/定没定”
  el.innerHTML = '<span style="opacity:.65">'
    + T('框好选区、吸好两个颜色（或打开已有记录）后会自动试一遍 1…16 px 的刀缝宽度；'
      + '这里列出各档的块数与露底，点任意一行就用它。',
      'Once a region is framed and two colours are sampled (or a record is opened), cut widths from 1 to '
      + '16 px are tried automatically. Each row shows the block count and bare area; click one to use it.')
    + '</span>';
}

async function ensureKnee(force) {
  if (!S.id || !S.rois.length || S.samples.length < 2) return false;
  const sig = kneeSig();
  const rule = (S.exmode === 'auto_blk' || S.exmode === 'grid') ? 'count' : 'area';
  const autoNow = (S.exmode === 'auto' || S.exmode === 'auto_blk');
  if (!force && S.knee && S.knee.sig === sig && S.knee.rule === rule) {
    // 切回自动判法：即便曲线是缓存的，也要把刀缝重新按判法对齐（用户手改过的除外）
    if (autoNow && !S.lineManual && S.knee.k && S.line !== S.knee.k) {
      S.line = S.knee.k;
      if ($('#rngLine')) $('#rngLine').value = Math.min(25, S.line);
      if ($('#numLine')) $('#numLine').value = S.line;
      setStatus(T('按块数回落：刀缝宽度 ' + S.knee.k + ' px（已按判法重设）',
        `By block count: cut width ${S.knee.k} px (reset by the rule)`));
    }
    renderKnee();
    return true;
  }
  if (kneeBusy) return false;
  kneeBusy = true;
  try {
    setStatus(T('自动定刀缝：正在试 1…15 px 的刀缝宽度…', 'Auto cut width: trying widths 1–15 px…'));
    const r = await post('api/knee', { ...payload(), mode: 'width', k_max: 16, rule });
    if (!r.ok) { setStatus(r.reason || T('自动定刀缝失败', 'Automatic cut width failed')); return false; }
    // derived=false 表示算法没定出 k：这时表里 ▶ 那档只是"当前沿用"的宽度，
    // 别把它印成"按块数回落：k=8"，否则看着像算出来的（用户就是被这个骗到）。
    S.knee = { sig, rule, k: r.k_wire || null, derived: !!r.k_wire, rows: r.rows || [], why: r.why || '',
               k_area: r.k_area, k_count: r.k_count, why_area: r.why_area, why_count: r.why_count,
               warn: r.warn || '', no_bare: !!r.no_bare };
    const autoMode = (S.exmode === 'auto' || S.exmode === 'auto_blk');
    if (!S.lineManual) markLineSrc(r.k_wire ? 'auto' : 'keep');
    if (r.k_wire && !S.lineManual && autoMode) {
      S.line = r.k_wire;
      if ($('#rngLine')) $('#rngLine').value = Math.min(25, S.line);
      if ($('#numLine')) $('#numLine').value = S.line;
    }
    // 判法没定出 k：留一条常驻黄条（不是状态栏那种一眨眼就没的提示）
    if (autoMode && rule === 'count' && r.k_from === 'suggest' && r.k_wire) {
      const rows0 = (r.rows || []).filter(x => x && typeof x.n === 'number');
      let pk0 = rows0[0]; for (const x of rows0) if (pk0 && x.n > pk0.n) pk0 = x;
      const last0 = rows0[rows0.length - 1];
      const hit0 = rows0.find(x => x.k === r.k_wire) || {};
      S.kneeWarn = T('⚠ 按块数回落没找到台阶（块数峰值 ' + (pk0 ? pk0.n : '?') + '，刀缝宽度到 ' + (last0 ? last0.k : '?')
        + ' px 还有 ' + (last0 ? last0.n : '?') + ' 块）→ 已改用露底分布的建议 ' + r.k_wire
        + (hit0.pct != null ? '（露底 ' + hit0.pct.toFixed(2) + '%）' : '')
        + '。这是兜底值，请在下面曲线点一档确认。',
        '⚠ No step found by block count (peak ' + (pk0 ? pk0.n : '?') + ' blocks, still '
        + (last0 ? last0.n : '?') + ' blocks at ' + (last0 ? last0.k : '?') + ' px) → fell back to the '
        + 'bare-distribution suggestion of ' + r.k_wire
        + (hit0.pct != null ? ' (bare ' + hit0.pct.toFixed(2) + '%)' : '')
        + '. That is a fallback: confirm it by clicking a row in the curve below.');
    } else if (autoMode && rule === 'count' && !r.k_wire) {
      const rows = (r.rows || []).filter(x => x && typeof x.n === 'number');
      if (rows.length) {
        let pk = rows[0]; for (const x of rows) if (x.n > pk.n) pk = x;
        const last = rows[rows.length - 1];
        const thr = Math.round(pk.n * 0.25);
        S.kneeWarn = T('⚠ 按块数回落没找到台阶：块数峰值 ' + pk.n + '（刀缝宽度 ' + pk.k + ' px），到 ' + last.k + ' px'
          + ' 还有 ' + last.n + ' 块（要 ≤' + thr + ' 才算回落）。现在沿用 ' + S.line + ' px —— '
          + '请在下面曲线里点一档确认。',
          '⚠ No step found by block count: peak ' + pk.n + ' blocks (width ' + pk.k + ' px), still ' + last.n
          + ' blocks at ' + last.k + ' px (needs ≤' + thr + ' to count as a fall). Keeping ' + S.line
          + ' px — confirm by clicking a row in the curve below.');
      } else {
        S.kneeWarn = T('⚠ 按块数回落没定出宽度，现在沿用 ' + S.line + ' px，建议手挑一档。',
        '⚠ Block count did not produce a width; keeping ' + S.line + ' px — pick a row by hand.');
      }
    } else if (r.k_wire) {
      S.kneeWarn = '';
    }
    // 服务端现在会给一条「与判法无关」的告警：没检出露底 / 两种判据都没定出 k。
    // 以前只有 rule=count 才会写提示，判法=按露底分布（rule=area）时一句都没有。
    if (r.warn) S.kneeWarn = r.warn;
    renderKnee();
    setStatus(!autoMode
      ? T('各档已试（建议 ' + (r.k_wire || '—') + ' px，当前按你设的 ' + S.line + ' px 算；点任意一行可改用它）',
          `Widths tried (suggested ${r.k_wire || '—'} px; currently using your ${S.line} px; click a row to switch)`)
      : (r.k_wire
         ? (S.lineManual
            ? T('按块数回落：刀缝宽度 ' + r.k_wire + ' px；你已手设 ' + S.line + '，按你的算（重选「按块数回落」可恢复）',
                `By block count: cut width ${r.k_wire} px; you set ${S.line} by hand, so yours is used (re-select “By block count” to restore)`)
            : T('按块数回落：刀缝宽度 ' + r.k_wire + ' px（' + (r.why || '') + '）', `By block count: cut width ${r.k_wire} px (${r.why || ''})`))
         : T('按块数回落：没找到明显台阶，仍用当前值', 'By block count: no clear step, keeping the current value')));
    return true;
  } finally { kneeBusy = false; }
}

async function analyze() {
  if (!S.id) return;
  if (!S.rois.length) {                       // 选区全删了：不许拿整图凑数（会得 0B）
    S.rows = null; S.total = null; S.autoTotal = null; S.autoRows = null;
    S.gm = null; S.gmDrag = null; S.gmOff = { ox: 0, oy: 0, dx: [], dy: [] };   // 格网也跟着走
    if ($('#gmInfo')) $('#gmInfo').textContent = '';
    if ($('#gmTrace')) $('#gmTrace').textContent = '';
    S.lines = []; S.soft = null;
    setResult(t('res.noRoi'));
    const sum0 = $('#summary');
    if (sum0) { sum0.textContent = '—'; sum0.className = 'summary'; }
    const bd = $('#resBadge');
    if (bd) { bd.textContent = '—'; bd.className = 'rg'; }
    const pc0 = $('#resCardPct');
    if (pc0) pc0.textContent = '';
    const rb0 = $('#resCardRows');
    if (rb0) rb0.innerHTML = '<div class="rrow"><span>—</span></div>';
    const ss0 = $('#sideSummary');
    if (ss0) ss0.textContent = '—';
    renderDiag();
    dropOverlay();
    draw();
    return;
  }
  if (!S.samples.length) {
    setResult(t('res.needColors'));
    return;
  }
  if (S.samples.length < 2) {
    setResult(T('只吸了一个颜色。还需要另一个（漆膜 / 基材），否则没法算占比。', 'Only one colour sampled. Sample the other one (coating / substrate) — without both there is no ratio to compute.'));
    return;
  }
  // 两种判法各走各的：按块数回落 → 先扫 k；按宽度 → 只等服务器的露底分布建议值，不扫 k（免得两套规则重复算）
  const my = ++S.seq;
  setBusy(true, T('像素分析（刀缝宽度 / 逐行统计）…', 'Pixel analysis (cut width / per-row)…'),
          [bgBoxText(), T('刀缝宽度 ', 'cut width ') + S.line + ' px',
           T('判法 ', 'mode ') + S.exmode].filter(Boolean).join(' · '));
  try {
    // 扫 k 曲线（按块数回落）也要算进"计算中"：这一趟要 4 秒左右，之前按钮在这段时间还写着
    // "计算"，而后台其实已经在忙，看着像没点动。按露底分布不扫 k（只用建议值），所以那边切换及时。
    if (S.exmode === 'auto' || S.exmode === 'auto_blk') await ensureKnee();
    const r = await post('api/analyze', payload());
    if (my !== S.seq) return;
    if (!r.ok) { setResult(r.reason || T('分析失败', 'Analysis failed')); return; }
    S.rows = r.rows; S.total = r.total; S.lines = r.lines;
    // 存档值 vs 当前算法：改了吸色/判级规则以后，重开旧记录的数字会漂，必须当场说，别让人以为记错了
    if (!S.driftChecked && S.recPct != null && Math.abs(r.total.pct - S.recPct) > 0.05) {
      const _d = r.total.pct - S.recPct;
      const _f = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
      S.lines.unshift(T(`· 存档 ${S.recPct.toFixed(2)}%（算法 ${S.recAlgo || '旧版'}）≠ 现在 ${r.total.pct.toFixed(2)}%（算法 ${r.total.algo || '?'}），差 ${_f(_d)} pp —— 算法或参数改过了，以现在为准`,
        `· Archived ${S.recPct.toFixed(2)}% (algorithm ${S.recAlgo || 'older'}) ≠ now ${r.total.pct.toFixed(2)}% `
        + `(algorithm ${r.total.algo || '?'}), Δ ${_f(_d)} pp — the algorithm or parameters changed; the current value wins`));
      setStatus(T('注意：这条记录的存档值和现在的算法不一致（见结果栏第一行）',
        'Note: this record was saved with a different algorithm — see the first line of the result panel'));
    }
    S.driftChecked = true;
    // 每次算完都刷一次 k 面板：按露底分布这条判法不进 ensureKnee()，
    // 不刷的话面板上留的是上一次（可能是另一种判法）的说明。
    try { renderKnee(); } catch (_) {}
    S.analysis = r.analysis || null; updateFileInfo();
    S.autoTotal = { ...r.total, worst: r.total.worst ? { ...r.total.worst } : null };
    S.autoRows = r.rows.map(x => ({ ...x }));
    S.autoLines = r.lines.slice();
    S.soft = r.soft || null;
    // 开着的时候绝不把块清空：清了蚂蚁线会空一段（后端列块要 1~3 s，用户看到的就是“线消失了”）。
    // 旧块留着半透明继续画，新结果一到就替换；只有“已关闭”状态下才按签名清缓存。
    if (S.blocks && S.blocks.sig !== blocksSig() && !S.blocksOn) { S.blocks = null; renderBlocks(); }
    else if (S.blocks) applyBlocks();
    if (S.blocksOn) {
      clearTimeout(S.blocksTimer);
      S.blocksDue = true; refreshCalcBtn();                     // 分析刚结束、块还没开始算的 450ms 空档也要显示“计算中”
      S.blocksTimer = setTimeout(() => listBlocks(true), 450);   // 拖框/调 k 时合并成一次
    }
    if (S.suggestHold == null) { S.suggest = r.suggest_px; S.suggestSrc = r.suggest_src; }
    // 按宽度模式：只有服务器真的给出 suggest_px 才算「建议值」；
    // analysis.k_wire 只是把请求里的 k 回显，不是建议。
    // 给不出可信阈值时**不动当前宽度**（以前写死切 1 px，实际又没切，标签和数值自相矛盾）。
    if (S.exmode === 'width' && !S.widthTouched && !S.suggRetry) {
      const hasSug = (typeof r.suggest_px === 'number' && r.suggest_px >= 1);
      S.suggRetry = true;
      if (hasSug) {
        const want = clamp(Math.round(r.suggest_px), 1, 60);
        if (!S.lineManual) markLineSrc('suggest');
        if (want !== S.line) {
          S.line = want;
          $('#rngLine').value = Math.min(25, S.line); $('#numLine').value = S.line;
          try { localStorage.setItem('baige.line', String(S.line)); } catch (_) {}
          setStatus(T('按露底分布：已用建议值 ' + S.line + ' px 起算（' + (r.suggest_src || '按露底厚度') + '，可自己改）',
              'By bare distribution: starting from the suggested ' + S.line + ' px (' + (r.suggest_src || 'bare thickness') + ', you can change it)'));
          const _my = my; setTimeout(() => { if (S.seq === _my) analyze(); }, 0); return;
        }
      } else {
        // 给不出可信阈值：沿用当前值（不改数、也不写 localStorage）
        if (!S.lineManual) markLineSrc('keep');
        try { renderKnee(); } catch (_) {}
        setStatus(T('按露底分布：这张图给不出可信阈值（照建议会把真实脱落一起删掉），沿用当前 ' + S.line + ' px；'
          + '要改就到「刀缝宽度」表里点一行，或去量尺页量一条刀缝',
          'By bare distribution: no trustworthy threshold here (following the suggestion would delete real removal) — '
          + 'keeping the current ' + S.line + ' px; pick a row in the cut-width table or measure a cut on the ruler tab'));
      }
    }
    S.span = r.span;
    updateTolHint(r);
    renderResult(); refreshRoiList(); updateSuggest(); updateSpan();
    if (r.overlay_url) loadOverlay(r.overlay_url); else { S.overlayImg = null; }
    draw();
  } catch (err) {
    setResult(T('分析失败：', 'Analysis failed: ') + err.message);
  } finally {
    if (my === S.seq) {
      setBusy(false);
      // 格网判法：像素分析跑完再铺格（以前 setLine→scheduleGm 在 busy 时被丢掉，刀宽看着“不生效”），
      // 并顺手把 k 曲线扫出来——这条判法下 k 就是刀宽，表要能看、能点。
      if (S.exmode === 'grid') {
        scheduleGm(30);
        if (S.samples.length >= 2) ensureKnee().catch(() => {});
      }
    }
  }
}
const debouncedAnalyze = debounce(analyze, 220);

const THR = [0.5, 5, 15, 35, 65];
const GRADE_ABOVE = ['4B', '3B', '2B', '1B', '0B'];

/* 复刻 crosscut.margin_hint 的文案，用于“手动排除块之后”改写那一行 */
function marginHint(pct) {
  const L = [0.5, 5.0, 15.0, 35.0, 65.0];
  const en = I18N.lang === 'en';
  const parts = [en ? `Margin: ${pct.toFixed(2)}% is ${gradeOf(pct)}`
                    : `判定余量：${pct.toFixed(2)}% 属 ${gradeOf(pct)}`];
  for (const lim of L) {
    if (pct < lim - 1e-9) {
      parts.push(en ? `+${(lim - pct).toFixed(2)} pp (to ${lim.toFixed(1)}%) becomes ${gradeOf(lim + 1e-6)}`
                    : `再多 ${(lim - pct).toFixed(2)} pp（到 ${lim.toFixed(1)}%）即 ${gradeOf(lim + 1e-6)}`);
      break;
    }
  }
  for (const lim of [...L].reverse()) {
    if (pct >= lim - 1e-9) {
      if (lim === 0.5) parts.push(en ? `below 0.5% becomes 5B (-${(pct - 0.5).toFixed(2)} pp)`
                                     : `降到 0.5% 以下即 5B（少 ${(pct - 0.5).toFixed(2)} pp）`);
      else parts.push(en ? `-${(pct - lim).toFixed(2)} pp (to ${lim.toFixed(0)}%) becomes ${gradeOf(lim - 1e-6)}`
                         : `少 ${(pct - lim).toFixed(2)} pp（到 ${lim.toFixed(0)}%）即 ${gradeOf(lim - 1e-6)}`);
      break;
    }
  }
  return parts.join(en ? '; ' : '；');
}

function marginText(pct) {
  let best = null;
  THR.forEach((b, i) => {
    const d = Math.abs(pct - b);
    if (!best || d < best.d) best = { d, b, i };
  });
  if (!best) return '';
  const en = I18N.lang === 'en';
  const dir = pct < best.b
    ? (en ? `${best.d.toFixed(2)} pp up crosses into ${GRADE_ABOVE[best.i]}`
          : `再高 ${best.d.toFixed(2)} pp 就越到 ${GRADE_ABOVE[best.i]}`)
    : (en ? `${best.d.toFixed(2)} pp down crosses into ${best.i === 0 ? '5B' : GRADE_ABOVE[best.i - 1]}`
          : `再低 ${best.d.toFixed(2)} pp 就越到 ${best.i === 0 ? '5B' : GRADE_ABOVE[best.i - 1]}`);
  return en ? `${best.d.toFixed(2)} pp from the ${best.b}% boundary (${dir})`
            : `距分界 ${best.b}% 仅 ${best.d.toFixed(2)} pp（${dir}）`;
}

function renderDiag() {
  const dg = $('#diagx'), v1 = S.total;
  if (!v1 || !S.detail) { dg.innerHTML = ''; return; }   // 诊断明细关着就不铺这些数
  const rows = [
    [T('判级余量', 'Grade margin'), marginText(v1.pct)],
    [T('已剔除', 'Excluded'), v1.groove_px > 0
      ? T(`${areaTxt(v1.groove_px)}（占统计面积 ${fmt(v1.groove_share, 2)}%，刀缝宽度 ${lenShort(S.line)}）`,
          `${areaTxt(v1.groove_px)} (${fmt(v1.groove_share, 2)}% of the counted area, cut width ${lenShort(S.line)})`)
      : T(`0 px²（刀缝宽度 ${lenShort(S.line)}，没有剔除任何刀缝）`,
          `0 px² (cut width ${lenShort(S.line)}, nothing excluded)`)],
    [T('未分类', 'Unclassified'), `${fmt(v1.unassigned_pct, 2)}%`],
  ];
  dg.innerHTML = rows.map(([k, v]) => `<div class="diagrow"><span class="dk">${k}</span><span>${v}</span></div>`).join('');
}

/* 软权重（实验口径）—— 只追加显示，上面 v1 的数字一个字都不改 */
function softText() {
  const s = S.soft;
  if (!s || !s.ok) return '';
  const base = S.total ? S.total.pct : 0;
  const d = s.pct - base;
  const out = [
    '——— 软权重（实验口径）———',
    `主值 ${fmt(s.pct, 2)}% → ${s.astm} / ${s.iso}　（硬口径 ${fmt(base, 2)}%，差 ${d >= 0 ? '+' : ''}${fmt(d, 2)} pp）`,
    `不确定 ${fmt(s.unc_pct, 1)}%　区间 ${fmt(s.lo, 2)}% ~ ${fmt(s.hi, 2)}%`,
  ];
  if (s.cross) {
    out.push(`⚠ 区间跨档 ${s.lo_cls}~${s.hi_cls}：这张图只够给"临界"，别写成单一等级`);
  } else {
    out.push(`区间落在同一档（${s.astm}），可以按这个数报`);
  }
  return out.join('\n');
}

/* 手绘口径：三色笔 + 纯面积统计，和自动分类完全无关 */
let annotSeq = 0;
async function annotCalc() {
  if (!S.id) return;
  if (!S.annot.strokes.length) { S.annot.res = null; renderAnnot(); if (S.total) renderResult(); return; }
  const my = ++annotSeq;
  try {
    const r = await post('api/annot', {
      id: S.id, res: S.res,
      rois: S.rois.map(x => ({ box: x.box, ang: x.ang || 0 })),
      strokes: S.annot.strokes.map(k => ({ t: k.t, r: k.r, pts: k.pts })),
    });
    if (my !== annotSeq) return;
    S.annot.res = r.ok ? r : null;
  } catch (err) {
    if (my !== annotSeq) return;
    S.annot.res = null;
  }
  renderAnnot();
  if (S.total) renderResult();
}
const debouncedAnnot = debounce(annotCalc, 450);

function annotText() {
  const r = S.annot.res;
  if (!r || !r.ok) return '';
  const out = [
    '——— 手绘口径（你自己涂的）———',
    `脱落 ${fmt(r.d_pct, 2)}%｜刀缝 ${fmt(r.g_pct, 2)}%｜不确定 ${fmt(r.u_pct, 2)}%｜其余 ${fmt(r.bg_pct, 1)}%（完好／没标）`,
    `主值 ${fmt(r.pct, 2)}%（扣刀缝）→ ${r.astm} / ${r.iso}　范围 ${fmt(r.lo, 2)}% ~ ${fmt(r.hi, 2)}%`,
  ];
  out.push(r.cross ? `⚠ 范围跨档 ${r.lo_cls}~${r.hi_cls}：只够给"临界"` : `范围落在同一档（${r.astm}）`);
  return out.join('\n');
}

function renderAnnot() {
  const el = $('#annotInfo');
  if (!el) return;
  const r = S.annot.res;
  if (!r || !r.ok) {
    el.textContent = S.annot.strokes.length
      ? '算不出来：先框一个选区，再涂。'
      : '还没涂。切到这一页后直接在图上按住拖动。';
    return;
  }
  el.textContent = [
    `笔迹 ${r.n_stroke} 笔`,
    `脱落 ${fmt(r.d_pct, 2)}%　刀缝 ${fmt(r.g_pct, 2)}%　不确定 ${fmt(r.u_pct, 2)}%　其余 ${fmt(r.bg_pct, 1)}%（完好漆膜／没标）`,
    `主值 ${fmt(r.pct, 2)}%（扣刀缝）→ ${r.astm} / ${r.iso}`,
    `范围 ${fmt(r.lo, 2)}% ~ ${fmt(r.hi, 2)}%（刀缝不扣 ~ 不确定全算脱落）`,
    r.cross ? `⚠ 范围跨档 ${r.lo_cls}~${r.hi_cls}：只够给"临界"` : `范围同一档（${r.astm}），可以按这个数报`,
  ].join('\n');
}

/* 容差提示：mind 落在 tol 附近的像素才会因为调 tol 改变分类。
   带内占比≈0 就说明这张图调容差不会有任何反应，直接说清楚，别让人在滑块上白试。 */
function updateTolHint(r) {
  const el = $('#tolHint');
  if (!el) return;
  const te = r && r.tol_eff;
  if (!te) { el.style.display = 'none'; return; }
  if (Math.abs(te.delta) >= 0.05) { el.style.display = 'none'; return; }   // 有差就不提示
  // 注意措辞：这是“用不上”，不是“没调好”。容差本来就是干“兜底模糊像素”这一件事的，
  // 图上没有那种像素，它自然闲着；结果完全正常，用户什么都不用做。
  el.style.display = 'block';
  el.style.color = '';
  el.innerHTML = '<b>容差在这张图上用不上，不用调</b>：'
    + (r.tol * 0.75).toFixed(0) + ' / ' + r.tol + ' / ' + (r.tol * 1.25).toFixed(0)
    + ' 算出来都是 ' + te.lo.toFixed(2) + '%'
    + ((r.total && r.total.astm) ? ' · ' + r.total.astm : '') + '。'
    + '图里每个像素都能明确归到漆膜或基材，没有需要容差兜底的模糊像素，所以它闲着不影响结果；'
    + '当前值是按取样间距自动定的，保持自动就行。';
}

function renderResult() {
  // 判法=格网 时结果卡只认格网的数：像素判法算完会再刷一次卡，会把格网的数字盖掉
  // （截图里出现过：卡上 45.62%、画布上 47.5%，两个数并排没法看）
  if (S.exmode === 'grid' && S.gm) { try { setGridCard(S.gm); return; } catch (_) {} }
  if (S.blocks) applyBlocks();
  if (!S.total) return;
  const t = S.total;
  const st = '';                    // 软权重已撤下
  const bt = S.detail ? blocksText() : '';     // 逐块确认摘要归诊断明细
  let lines = S.lines || [];
  if (!S.detail) {                  // 只显示：总判级 + 各选区脱落率/判级 + 合计
    const keep = [];
    for (const ln of lines) {
      if (/^(判定余量|判级余量|露底厚度|—— 诊断明细)/.test(ln)
          || /^(Margin:|Bare-area thickness:|— diagnostics —)/.test(ln)) break;
      keep.push(ln);
    }
    lines = keep;
  }
  const rel = $('#result');
  rel.textContent = lines.join('\n') + '\n' + (bt ? bt + '\n' : '');
  rel.style.display = S.detail ? '' : 'none';     // 关闭诊断明细：卡片已经说清了，不再重复一层文本
  renderDiag();
  const sum = $('#summary');
  const w = t.worst;
  const G = w ? w.astm : t.astm;
  const B = w ? w.iso : t.iso;
  const unrel = (t.credible === false);     // 参数不可信：不给等级（未分类>12% 或漆膜<5%）
  // 顶栏胶囊只放最关键的：最差选区 + 等级；完整句子进 title（避免窄屏被省略号截断）
  const fullTxt = w
    ? (I18N.lang === 'en'
        ? `worst R${w.roi} ${fmt(w.pct, 2)}% → ASTM ${w.astm} / ISO ${w.iso} (total ${fmt(t.pct, 2)}% ${t.astm}, reference only)`
        : `${window.t('res.worst')} R${w.roi}　${window.t('res.dropPct')} ${fmt(w.pct, 2)}%  →  ASTM ${w.astm}  /  ISO ${w.iso}　（${window.t('res.total')} ${fmt(t.pct, 2)}% ${t.astm}，${window.t('res.refOnly')}）`)
    : (I18N.lang === 'en'
        ? `${fmt(t.pct, 2)}% → ASTM ${t.astm} / ISO ${t.iso}`
        : `${window.t('res.dropPct')} ${fmt(t.pct, 2)}%  →  ASTM ${t.astm}  /  ISO ${t.iso}`);
  const baseSum = w
    ? (I18N.lang === 'en' ? `worst R${w.roi} ${fmt(w.pct, 2)}% → ${w.astm}/${w.iso}`
                          : `${window.t('res.worst')} R${w.roi} ${fmt(w.pct, 2)}% → ${w.astm}/${w.iso}`)
    : (I18N.lang === 'en' ? `${fmt(t.pct, 2)}% → ${t.astm}/${t.iso}`
                          : `${fmt(t.pct, 2)}% → ${t.astm}/${t.iso}`);
  sum.textContent = unrel ? T('⚠ 参数不可信（' + fmt(t.pct, 2) + '%，等级仅供参考）',
                              '⚠ Parameters unreliable (' + fmt(t.pct, 2) + '%, grade for reference only)')
                          : baseSum;
  sum.title = (unrel && t.unreliable) ? (t.unreliable + '\n' + fullTxt) : fullTxt;
  sum.className = 'summary' + ((G === '0B' || G === '1B') ? ' bad' : '');
  const ss = $('#sideSummary');
  if (ss) ss.textContent = unrel ? T('参数不可信', 'unreliable')
                                 : (w ? `R${w.roi} ${fmt(w.pct, 2)}% ${G}` : `${fmt(t.pct, 2)}% ${G}`);
  // 保险一：输入不可信（未分类过高 / 漆膜占比过低）→ 徽章不给等级，免得 0B 被当真（unrel 在函数上方声明）
  const badge = $('#resBadge');
  if (badge) {
    if (unrel) {
      badge.textContent = '—';
      badge.className = 'rg gq';
      badge.title = t.unreliable || T('参数不可信', 'unreliable parameters');
    } else {
      badge.textContent = G; badge.className = 'rg ' + gcls(G); badge.title = '';
    }
  }
  const pc = $('#resCardPct');
  if (pc) pc.textContent = (w ? `R${w.roi} ${fmt(w.pct, 2)}%（${window.t('res.worst')}）` : `${fmt(t.pct, 2)}% ${window.t('res.dropPct')}`)
    + (unrel ? T('　· 参数不可信', ' · unreliable parameters') : '');
  const box = $('#resCardRows');
  if (box) {
    const rows = (S.rows || []).map((r, i) =>
      `<div class="rrow"><span>R${i + 1}</span><span>${fmt(r.pct, 2)}%</span>` +
      `<span class="rg ${unrel ? 'gq' : gcls(r.astm)}">${unrel ? '—' : (r.astm || '—')}</span></div>`);
    if (rows.length > 1) {
      rows.push(`<div class="rrow" style="border-top:1px dashed var(--line);margin-top:3px;padding-top:3px">` +
        `<span>${window.t('res.total')}</span><span>${fmt(t.pct, 2)}%</span>` +
        `<span class="rg ${unrel ? 'gq' : gcls(t.astm)}">${unrel ? '—' : (t.astm || '—')}</span></div>`);
    }
    box.innerHTML = rows.join('') || '<div class="rrow"><span>—</span></div>';
  }
  if (S.needRedraw) { S.needRedraw = false; draw(); }   // 让画布上的 R1 标签跟着变
}

function gcls(g) {
  const m = /(\d)B/.exec(g || '');
  return m ? 'g' + m[1] : 'g3';
}

async function copyText(txt) {
  try { await navigator.clipboard.writeText(txt); return true; } catch (_) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = txt;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) { return false; }
}

/* 复制成 TSV（制表符分隔）：就复制眼睛看到的这几行——选区 / 脱落率 / 等级，
   粘进 Excel 自动分列；要看面积/露底/未分类这些明细，用「导出报告」。 */
$('#resCopy').onclick = async () => {
  // 结果有两个来源：像素判法在 S.total/S.rows；按标准百格在 S.gm.total（整组选区一个数）。
  // 以前只认 S.total，标准百格里点「复制」永远说「还没有结果可复制」。
  const gm = (S.exmode === 'grid' && S.gm && S.gm.total && S.gm.total.pct != null) ? S.gm : null;
  if (!S.total && !gm) { setStatus(T('还没有结果可复制', 'No result to copy yet')); return; }
  const pc = v => (v === undefined || v === null) ? '' : fmt(v, 2) + '%';
  let out;
  if (gm) {
    // 标准百格：多选区就一个框一行（服务端按框分开统计），最后一行合计；
    // 和像素判法保持同一套「选区 / 脱落率 / 等级」三列，粘进 Excel 直接分列。
    const rs = (Array.isArray(gm.rois) ? gm.rois : []).filter(r => r && r.pct != null);
    if (rs.length > 1) {
      out = rs.map(r => ['R' + (r.i + 1), pc(r.pct), r.grade || ''].join('\t'));
      out.push([T('合计', 'Total'), pc(gm.total.pct), gm.grade || ''].join('\t'));
    } else {
      const r0 = rs[0];
      out = [['R1', pc(r0 ? r0.pct : gm.total.pct), (r0 && r0.grade) || gm.grade || ''].join('\t'),
             [T('合计', 'Total'), pc(gm.total.pct), gm.grade || ''].join('\t')];
    }
  } else {
    out = (S.rows || []).map((r, i) => ['R' + (i + 1), pc(r.pct), r.astm || ''].join('\t'));
    out.push([T('合计', 'Total'), pc(S.total.pct), S.total.astm || ''].join('\t'));
  }
  const ok = await copyText(out.join('\r\n'));
  const btn = $('#resCopy');
  if (ok) {
    btn.textContent = T('✓ 已复制', '✓ Copied');
    btn.classList.add('ok');
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = T('复制', 'Copy'); btn.classList.remove('ok'); }, 1600);
    setStatus(T(`已复制 ${out.length} 行（选区 / 脱落率 / 等级），粘到 Excel 自动分列；明细请用「导出报告」`,
      `Copied ${out.length} rows (region / removal / grade) — paste into Excel; use “Export CSV” for the details.`));
  } else {
    setStatus(T('复制失败：浏览器不让写剪贴板，手动选中结果框复制吧', 'Copy failed: the browser blocked clipboard access — select the result box and copy manually.'));
  }
};

function loadContour(url) {
  if (!url) { S.contourUrl = null; S.contourImg = null; draw(); return; }
  if (S.contourUrl === url && S.contourImg) { draw(); return; }
  const im = new Image();
  im.onload = () => { S.contourUrl = url; S.contourImg = im; draw(); };
  im.src = url;
}

function loadOverlay(url) {
  if (S.overlayUrl === url && S.overlayImg) { draw(); return; }
  const im = new Image();
  im.onload = () => {
    S.overlayUrl = url; S.overlayImg = im;
    if (S.showOverlay) draw();
  };
  im.src = url;
}

/* 连续操作（拖第二个框、删框、调参）时把半自动合并成一次：
   350ms 内的多次触发只跑最后一次，并中断还在飞的上一次请求，避免服务器排队算没人看的结果 */
let semiTimer = null;
function scheduleSemi(delay = 350) {
  if (!S.semi) { if (S.samples.length >= 2 && S.rois.length) analyze(); return; }
  clearTimeout(semiTimer);
  semiTimer = setTimeout(() => { semiTimer = null; runSemi(); }, delay);
}

async function runSemi() {
  if (!S.id) return;
  if (!S.rois.length) { setResult(T('半自动已开：先在图上框出划格区，框完自动出结果。', 'Semi-auto is on: frame the cross-hatch area and the result appears automatically.')); return; }
  const my = ++S.seq;
  if (S.autoAbort) { try { S.autoAbort.abort(); } catch (_) {} }
  const ac = new AbortController(); S.autoAbort = ac;
  setBusy(true, T('半自动：认色…', 'Semi-auto: detecting colours…'),
          [bgBoxText(), T('判法 ', 'mode ') + S.exmode].filter(Boolean).join(' · '));
  try {
    const prevRows = S.autoRows ? S.autoRows.map(x => ({ ...x })) : null;
    const semiBody = { id: S.id, res: S.res, soft: false, roi_native: !!S.roiNative,
                       purity: S.purity,
                       rois: S.rois.map(x => ({ box: x.box, ang: x.ang || 0 })) };
    // 半自动不再自己判 k：第一步只认色，k 交给当前判法定，再回来算一次
    const det = await post('api/autorun', { ...semiBody, detect_only: true }, undefined, ac.signal);
    if (my !== S.seq) return;
    if (!det.ok) throw new Error(det.reason || T('认色失败', 'colour detection failed'));
    if (det.samples && !S.samplesManual) { S.samples = det.samples.map(s => ({ rgb: s.rgb, role: s.role })); S.selSample = -1; }
    if (typeof det.tol === 'number') { S.tol = det.tol; $('#rngTol').value = S.tol; $('#numTol').value = S.tol; }
    if (det.span != null) S.span = det.span;
    syncParams(); syncSampleUI();
    // 仅当当前判法是刀缝格网时才走格网分支；不能再用 S.gmLine（它默认恒为 true）
    const _gridMode = (S.exmode === 'grid');
    if (_gridMode) {
      // 色样已经认好，剩下的交给格网那条路（它自己认缝、铺格、统计，并且自己管左下角的进度）
      if (my !== S.seq) return;
      setBusy(false);
      S.gmAutoSig = gmRoiSig();              // 这一轮已经自动分过色，别在格网里再分一次
      scheduleGm(0);
      return;
    }
    await ensureKnee();                     // 判法定 k（面板里那张表也在这步出来）
    if (my !== S.seq) return;
    // 哪种判法定 k：按块数回落 → 用判法的 k；按宽度 → 不传，让服务器按露底分布猜（就是它原来的做法）
    const autoMode = (S.exmode === 'auto' || S.exmode === 'auto_blk');
    const r = await post('api/autorun', autoMode ? { ...semiBody, line_px: S.line } : semiBody, undefined, ac.signal);
    if (my !== S.seq) return;
    if (!r.ok && r.reason === 'superseded') return;      // 已被更新的请求取代，静默丢掉
    if (!r.ok) {
      setStatus('');
      setResult(T('半自动没认出来：' + (r.reason || '未知原因') + '。\n请取消「半自动」后在图上手动吸两个色。',
                 'Semi-auto could not detect the colours: ' + (r.reason || 'unknown reason') +
                 '.\nTurn off “Semi-auto” and sample the two colours by hand on the image.'));
      $('#chkSemi').checked = false; S.semi = false;
      setBusy(false);
      return;
    }
    if (r.samples && !S.samplesManual) { S.samples = r.samples.map(s => ({ rgb: s.rgb, role: s.role })); S.selSample = -1; }
    if (typeof r.tol === 'number') S.tol = r.tol;
    if (typeof r.line_px === 'number' && !(S.exmode === 'auto' || S.exmode === 'auto_blk')) {
      S.line = r.line_px; S.widthTouched = true;      // 半自动给的就是这张图的宽度，别再被建议值顶掉
      markLineSrc('auto');                             // 半自动按线宽估的，算“算出来的”
      if ($('#rngLine')) $('#rngLine').value = Math.min(25, S.line);
      if ($('#numLine')) $('#numLine').value = S.line;
      try { localStorage.setItem('baige.line', String(S.line)); } catch (_) {}
    }
    syncParams(); syncSampleUI();
    S.rows = r.rows; S.total = r.total;
    S.analysis = r.analysis || null; updateFileInfo();
    S.autoTotal = { ...r.total, worst: r.total.worst ? { ...r.total.worst } : null };
    S.autoRows = r.rows.map(x => ({ ...x }));
    S.autoLines = r.lines.slice();
    S.soft = r.soft || null;
    S.lines = (r.note ? [r.note] : []).concat(r.lines);
    if (S.blocksOn && S.rois.length && S.samples.length >= 2) {
      clearTimeout(S.blocksTimer);
      S.blocksTimer = setTimeout(() => listBlocks(true), 450);
    }
    if (r.ignored && r.ignored.length) {
      const ps = r.ignored.map(o => `${o.pct}%`).join('、');
      const at = r.note ? 1 : 0;
      S.lines.splice(at, 0, T(`· 程序自动忽略了 ${r.ignored.length} 类颜色（占选区 ${ps}）`
        + (uiIsBasic() ? `——在「颜色样本」里可改角色或删除` : `——在「吸色」页可改角色或删除`),
        `· ${r.ignored.length} colour cluster(s) were ignored automatically (${ps} of the region)`
        + (uiIsBasic() ? ` — change or delete them in “Colour samples”` : ` — change the role or delete them on the “Pick” tab`)));
    }
    // 新加的框会让整张图重新认色（KMeans 跑全部选区的并集），旧 ROI 的数字可能跟着变——明说，别让它悄悄变
    if (prevRows && prevRows.length && prevRows.length < r.rows.length) {
      const diffs = [];
      prevRows.forEach((o, i) => {
        const n = r.rows[i];
        if (n && Math.abs(n.pct - o.pct) > 0.02) diffs.push(`R${i + 1} ${fmt(o.pct, 2)}% → ${fmt(n.pct, 2)}%`);
      });
      if (diffs.length) {
        const at = r.note ? 1 : 0;
        S.lines.splice(at, 0, T(`· 加了这个选区后重新认色，之前的结果跟着变了：${diffs.join('、')}`
          + `（同一张图只认一套颜色；想固定就先只框一个、确认后再框下一个）`,
          `· Adding this region re-detected the colours, so earlier numbers moved: ${diffs.join(', ')}`
          + ` (one colour set per image; to keep them, frame one region at a time)`));
      }
    }
    if (S.suggestHold == null) { S.suggest = r.suggest_px; S.suggestSrc = r.suggest_src; }
    S.span = r.span;
    renderResult(); refreshRoiList(); updateSuggest(); updateSpan();
    if (S.exmode === 'auto' || S.exmode === 'auto_blk') ensureKnee().then(() => updateKneeHint()).catch(() => {});
    if (r.overlay_url) loadOverlay(r.overlay_url);
    draw();
  } catch (err) {
    if (err && err.name === 'AbortError') return;        // 被更新的请求中断，正常
    setResult(T('半自动失败：', 'Semi-auto failed: ') + err.message);
  } finally {
    if (my === S.seq) setBusy(false);
  }
}

/* ------------------------------------------------------------------ 吸色 / 量尺 */
async function pickAt(ex, ey) {
  if (!S.id) return;
  const p = toImg(ex, ey);
  if (p.x < 0 || p.y < 0 || p.x >= S.w || p.y >= S.h) return;
  try {
    const r = await post('api/pick', {
      id: S.id, res: S.res, x: p.x, y: p.y,
      samples: S.samples.map(s => ({ rgb: s.rgb, role: s.role, manual: !!s.manual })),
    });
    if (!r.ok) { setStatus(r.reason); return; }
    S.samples = r.samples;
    S.samplesManual = true;               // 人点过的颜色：自动分色以后不许再覆盖
    S.selSample = S.samples.length - 1;
    S.span = r.span;
    const autoApplied = S.autoTol && typeof r.auto_tol === 'number';
    if (autoApplied) {
      S.tol = r.auto_tol;                   // 服务端给的是整数
      $('#rngTol').value = S.tol; $('#numTol').value = S.tol;
    }
    syncParams(); syncSampleUI(); updateSpan();
    setStatus(T(`取到 ${r.role_name} RGB(${r.rgb.join(',')}) ${r.note}`,
                `Sampled ${r.role_name} RGB(${r.rgb.join(',')}) ${r.note}`) +
      (autoApplied ? T(`　自动容差 → ${S.tol}`, ` · auto tolerance → ${S.tol}`) : ''));
    if (S.samples.length >= 2) analyze(); else setResult(T('再点一下另一个颜色：' +
      (S.samples[0].role === 'coat' ? '露底基材' : '完好漆膜'),
      'Now click the other one: ' + (S.samples[0].role === 'coat' ? 'exposed substrate' : 'intact coating')));
  } catch (err) { setStatus(T('吸色失败：', 'Sampling failed: ') + err.message); }
}

async function measureGroove(a, b) {
  try {
    const r = await post('api/ruler', { id: S.id, res: S.res, p0: [a.x, a.y], p1: [b.x, b.y], on_full: true });
    S.rulerDone = [a.x, a.y, b.x, b.y];
    if (r.ok === false || r.width_full == null) {
      S.rulerLast = null;
      setStatus(r.reason || T('没测到明显的沟槽：让线段垂直于刀缝、长度 30px 以上',
        'No clear groove measured: keep the segment perpendicular to the cut and at least 30 px long'));
      draw(); return;
    }
    S.rulerLast = r;
    if (r.reliable) {
      S.rulerHist.push(r.width_analysis);
      if (r.full_analysis) S.rulerFull.push(r.full_analysis);
    }
    const avg = S.rulerHist.length ? S.rulerHist.reduce((x, y) => x + y, 0) / S.rulerHist.length : 0;
    const avgF = S.rulerFull.length ? S.rulerFull.reduce((x, y) => x + y, 0) / S.rulerFull.length : 0;
    const wFullA = r.full_analysis || r.width_analysis;
    if (r.reliable) {
      // 刀缝只写在画布上（右侧面板不显示），6 秒后跟着线一起淡出
      const mmg = mmTxt(wFullA, 2);
      S.grooveLab = { text: T(mmg ? `刀缝 ${mmg}（${fmt(wFullA, 1)} px）` : `刀缝 ${fmt(wFullA, 1)} px`,
                             mmg ? `cut ${mmg} (${fmt(wFullA, 1)} px)` : `cut ${fmt(wFullA, 1)} px`),
                      a: [a.x, a.y], b: [b.x, b.y] };
    } else {
      S.grooveLab = null;
      setStatus(T(`对比度只有 ${Math.round(r.contrast)}，这条不可靠：换个位置重拖，或先放大到 100%`,
        `Contrast only ${Math.round(r.contrast)} — unreliable; try another spot or zoom in`));
    }
    S.suggestHold = null;                        // 量到新刀缝了，建议重新算
    updateSuggest(); draw();
    rulerFadeSoon();
  } catch (err) { setStatus(T('量尺失败：', 'Measurement failed: ') + err.message); }
}

/* ---------------------------------------------------------------- 标尺标定
   四点吸附标定：在第一条刻度线附近点两下（P1, P2），在第二条刻度线附近点两下（P3, P4）。
   服务端沿法向把两组点局部吸附到刻度中心（或端面边缘），前端算两线夹角与法线距离。
   这样无论尺子横放、竖放、斜放，也无论刻度长短不一，都能稳稳压死两条目标刻度。 */
function calibGeom4(p1, p2, p3, p4, scaleFactor) {
  const v0 = { x: p2.x - p1.x, y: p2.y - p1.y };
  const v5 = { x: p4.x - p3.x, y: p4.y - p3.y };
  const l0 = Math.hypot(v0.x, v0.y), l5 = Math.hypot(v5.x, v5.y);
  if (l0 < 4 || l5 < 4) return null;
  const u0 = { x: v0.x / l0, y: v0.y / l0 }, u5 = { x: v5.x / l5, y: v5.y / l5 };
  const dot = u0.x * u5.x + u0.y * u5.y;
  const ang = Math.acos(Math.min(1, Math.abs(dot))) * 180 / Math.PI;
  let ux = u0.x + (dot >= 0 ? u5.x : -u5.x);
  let uy = u0.y + (dot >= 0 ? u5.y : -u5.y);
  const ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
  const n = { x: -uy, y: ux };
  const m0 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const m5 = { x: (p3.x + p4.x) / 2, y: (p3.y + p4.y) / 2 };
  const dist = Math.abs((m5.x - m0.x) * n.x + (m5.y - m0.y) * n.y);
  const sf = scaleFactor || 1;
  return { P1: p1, P2: p2, P3: p3, P4: p4, m0, m5, u: { x: ux, y: uy }, n, dist,
           dist_full: dist * sf, ang, l0, l5, u0, u5 };
}

function drawCalib3() {
  const P = S.calibPts || [];
  const g = (S.calibGeo && !S.calibGeo.faded) ? S.calibGeo : null;
  if (!P.length && !g) return;
  const z = scale() || 1;
  const seg = (p, q, color, w) => {
    const a = toScreen(p.x, p.y), b = toScreen(q.x, q.y);
    ctx.strokeStyle = color; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  };
  // 第 2 点已点完但还没点满 4 点时，先画出第一条预览线
  if (P.length >= 2 && (!g || !g.dist)) {
    seg(P[0], P[1], 'rgba(94,214,255,.85)', 2);
  }
  if (g && g.dist > 0) {
    const ext = 24 / z;
    const sq = 13 / z;
    // 两条青色刻度线（穿过吸附后的两点，两端略延长）
    for (const [m, pA, pB] of [[g.m0, g.P1, g.P2], [g.m5, g.P3, g.P4]]) {
      const dx = pB.x - pA.x, dy = pB.y - pA.y, ll = Math.hypot(dx, dy) || 1;
      const lu = { x: dx / ll, y: dy / ll };
      seg({ x: m.x - lu.x * (ll / 2 + ext), y: m.y - lu.y * (ll / 2 + ext) },
          { x: m.x + lu.x * (ll / 2 + ext), y: m.y + lu.y * (ll / 2 + ext) }, 'rgba(94,214,255,.95)', 2);
    }
    // 法线：从第一条线中点 m0 垂直指向第二条线
    const sgn = ((g.m5.x - g.m0.x) * g.n.x + (g.m5.y - g.m0.y) * g.n.y) >= 0 ? 1 : -1;
    const foot = { x: g.m0.x, y: g.m0.y };
    const tip = { x: g.m0.x + g.n.x * g.dist * sgn, y: g.m0.y + g.n.y * g.dist * sgn };
    seg(foot, tip, '#ff66ff', 2);
    // 两端放大直角符号
    for (const [c, dir] of [[foot, sgn], [tip, -sgn]]) {
      const q1 = { x: c.x + g.n.x * sq * dir, y: c.y + g.n.y * sq * dir };
      const q2 = { x: q1.x + g.u.x * sq, y: q1.y + g.u.y * sq };
      const q3 = { x: c.x + g.u.x * sq, y: c.y + g.u.y * sq };
      const A1 = toScreen(q1.x, q1.y), B1 = toScreen(q2.x, q2.y), C1 = toScreen(q3.x, q3.y);
      ctx.strokeStyle = 'rgba(94,214,255,.95)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(A1.x, A1.y); ctx.lineTo(B1.x, B1.y); ctx.lineTo(C1.x, C1.y); ctx.stroke();
    }
    const a = toScreen(foot.x, foot.y), b = toScreen(tip.x, tip.y);
    const _u = calibUnitText(), _v = calibPxPerUnit();
    const txt = (S.calib && _v != null)
      ? `1 ${_u} = ` + fmt(_v, _v >= 100 ? 1 : 2) + ' px'
      : fmt(g.dist, 1) + ' px';
    ctx.font = '600 12px ui-monospace,Menlo,Consolas,monospace';
    const w = ctx.measureText(txt).width + 10;
    const x = (a.x + b.x) / 2 + 10, y = (a.y + b.y) / 2 - 22;
    ctx.fillStyle = 'rgba(12,13,16,.88)'; ctx.fillRect(x, y, w, 18);
    ctx.fillStyle = '#ff9cff'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, x + 5, y + 9);
  }
  ctx.fillStyle = '#ffcc00'; ctx.strokeStyle = 'rgba(10,10,10,.85)'; ctx.lineWidth = 1.5;
  for (const q of P) {
    const sp = toScreen(q.x, q.y);
    ctx.beginPath(); ctx.arc(sp.x, sp.y, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
}

function addCalibPoint(p) {
  if (!S.calibPts || S.calibPts.length >= 4) S.calibPts = [];
  S.calibPts.push({ x: p.x, y: p.y });
  S.calibGeo = null; S.calib = null; S.calibLast = null; S.calibMarks = null; S.rulerDone = null;
  const names = [
    T('第 1 条刻度线的左/上端', '1st end of mark 1'),
    T('第 1 条刻度线的右/下端', '2nd end of mark 1'),
    T('第 2 条刻度线的左/上端', '1st end of mark 2'),
    T('第 2 条刻度线的右/下端', '2nd end of mark 2'),
  ];
  if (S.calibPts.length === 4) {
    computeCalib4();
  } else {
    setStatus(T(`已点 ${S.calibPts.length}/4，下一个：${names[S.calibPts.length]}`,
      `${S.calibPts.length}/4 — next: ${names[S.calibPts.length]}`));
    renderCalib();
  }
  draw();
}

async function computeCalib4() {
  const [p1, p2, p3, p4] = S.calibPts;
  if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 8 || Math.hypot(p4.x - p3.x, p4.y - p3.y) < 8) {
    setStatus(T('同一条刻度线的两点太近：请分别点在这条刻度线的两头',
      'Two points on the same mark are too close: tap both ends of the mark'));
    S.calibPts = []; renderCalib(); draw(); return;
  }
  setStatus(T('正在吸附刻度中心并计算法线距离…', 'Snapping to graduations…'));
  try {
    const r = await post('api/scale_snap', {
      id: S.id, res: S.res,
      l1: [[p1.x, p1.y], [p2.x, p2.y]],
      l2: [[p3.x, p3.y], [p4.x, p4.y]],
    });
    const a1 = { x: r.l1[0][0], y: r.l1[0][1] }, a2 = { x: r.l1[1][0], y: r.l1[1][1] };
    const b1 = { x: r.l2[0][0], y: r.l2[0][1] }, b2 = { x: r.l2[1][0], y: r.l2[1][1] };
    S.calibPts = [a1, a2, b1, b2];
    const g = calibGeom4(a1, a2, b1, b2, r.scale);
    if (!g || g.dist < 4) {
      S.calibGeo = null;
      setStatus(T('两条刻度线重合或太近，请重新点 4 下', 'The two marks overlap or are too close'));
    } else {
      g.snapped = r.snapped || [false, false];
      S.calibGeo = g;
      S.calibLast = r.check || null;
      S.calibMarks = null;
      const warn = [];
      if (!g.snapped[0] || !g.snapped[1]) warn.push(T('部分点未找到明显刻度中心，已按点击位置连线',
        'Some points could not snap to a mark — used raw tap points'));
      if (g.ang > 5) warn.push(T(`两条刻度线夹角 ${fmt(g.ang, 1)}° 偏大，建议重选两端点`,
        `Marks ${fmt(g.ang, 1)}° apart — consider re-tapping`));
      setStatus(warn.join('；'));
    }
  } catch (err) {
    setStatus(T('标定失败：', 'Calibration failed: ') + err.message);
  }
  renderCalib();
  rulerFadeSoon();
}

function calibLenMm() {
  const el = $('#calibLen');
  const v = el ? parseFloat(el.value) : NaN;
  const u = ($('#calibUnit') || {}).value || 'cm';
  if (!isFinite(v) || v <= 0) return 0;
  return u === 'cm' ? v * 10 : v;
}

/* 标定过的 mm 换算：wire px（= 分析图 px，画布和结果栏都用这一套）→ mm */
function mmPerPx() {
  const c = S.calib;
  return (c && c.px_per_mm > 0) ? 1 / c.px_per_mm : 0;
}

function mmTxt(px, digits) {
  const m = mmPerPx();
  if (!(m > 0) || !isFinite(px)) return '';
  return fmt(px * m, digits == null ? 2 : digits) + ' mm';
}

/* 长度：标定过就 mm 为主、px 括号里带着；没标定就只给 px */
function lenTxt(px, digits) {
  const m = mmTxt(px, digits);
  return m ? `${m}（${fmt(px, 1)} px）` : `${fmt(px, 1)} px`;
}

/* 紧凑长度（括号里用，避免括号套括号）：有标定给 mm，没有就给 px */
function lenShort(px, digits) {
  const m = mmTxt(px, digits);
  return m || `${fmt(px, 1)} px`;
}

/* 面积：px² → mm²（同一标定换算，别把 px² 当长度乘） */
function areaTxt(px2) {
  const m = mmPerPx();
  if (!(m > 0) || !isFinite(px2)) return `${fmt(px2, 0)} px²`;
  return `${fmt(px2 * m * m, 2)} mm²（${fmt(px2, 0)} px²）`;
}

/* 当前单位下的「1 单位 = N px」：标定只存 px/mm，单位只是换个说法 */
function calibUnitText() {
  const u = (($('#calibUnit') || {}).value === 'mm') ? 'mm' : 'cm';
  return u;
}
function calibPxPerUnit() {
  const g = S.calibGeo, mm = calibLenMm();
  if (S.calib) {
    const v = (calibUnitText() === 'mm') ? S.calib.px_per_mm : S.calib.px_per_cm;
    return isFinite(v) ? v : (isFinite(S.calib.px_per_mm) ? S.calib.px_per_mm * (calibUnitText() === 'mm' ? 1 : 10) : null);
  }
  if (g && g.dist > 0 && mm > 0) return g.dist / mm * (calibUnitText() === 'mm' ? 1 : 10);
  return null;
}

/* 标尺「确定」按钮两态：未确定 =「确定」（灰）、已确定 =「已确定」（绿）。
   换图/改长度/清空都要退回「确定」，否则按钮一直绿着，让人以为标定还生效。 */
function setCalibBtn(ok) {
  const btn = $('#calibOk'); if (!btn) return;
  btn.classList.toggle('ok', !!ok);
  btn.textContent = ok ? T('已确定', 'Confirmed') : T('确定', 'Confirm');
  btn.title = ok ? T('已生效：1 单位 = N px（改长度或清空即作废）',
                     'Applied: 1 unit = N px (changing the length or clearing voids it)') : '';
}

function renderCalib() {
  const out = $('#rulerMsg');
  if (!out) return;
  // 面板只留一行：1 cm = N px / 1 mm = N px（跟着单位下拉走，别写死 cm）
  const v = calibPxPerUnit(), u = calibUnitText();
  const txt = `1 ${u} = ${v == null ? '—' : fmt(v, v >= 100 ? 1 : 2)} px`;
  out.innerHTML = (S.calib ? '<b style="color:#2563eb">' : '<span class="muted">')
    + T(txt, txt) + (S.calib ? '</b>' : '</span>');
  try { setCalibBtn(!!S.calib); } catch (_) {}     // 按钮文字始终跟 S.calib 一致
  draw();
}

/* 按下「确定」才生效：把 4 点吸附出的法线距离换算成 px/cm */
function confirmCalib() {
  const g = S.calibGeo, mm = calibLenMm();
  if (!g || !(g.dist > 0)) {
    setStatus(T('先在图上点 4 下（两条刻度线各点两端）', 'Tap 4 points on the two marks first'));
    return;
  }
  if (!(mm > 0)) {
    setStatus(T('先填这段实际长度（cm 或 mm）', 'Enter the real length first'));
    return;
  }
  const pxPerMm = g.dist / mm;
  S.calib = { px_per_mm: pxPerMm, px_per_cm: pxPerMm * 10, mm, span: g.dist,
              px_per_mm_full: (g.dist_full || g.dist) / mm, by: 'snap4' };
  setCalibBtn(true);                              // 变绿 + 文字改成「已确定」
  renderCalib();
  const _u = calibUnitText(), _v = calibPxPerUnit();
  const _msg = `1 ${_u} = ${fmt(_v, _v >= 100 ? 1 : 2)} px`;
  setStatus(T('标定：' + _msg, 'Calibrated: ' + _msg));
}

async function measureRuler(a, b, keepPoints) {
  if (!S.id) return;
  try {
    const r = await post('api/scale', { id: S.id, res: S.res, p0: [a.x, a.y], p1: [b.x, b.y] });
    S.rulerDone = [a.x, a.y, b.x, b.y];
    if (r.ok === false) {
      S.calibLast = null; S.calibMarks = null; S.calib = null;
      setStatus(r.reason || T('没认出刻度', 'No ruler marks found'));
      renderCalib(); draw(); return;
    }
    S.calibLast = r;
    S.calibMarks = r.centers || [];
    renderCalib();
    rulerFadeSoon();                    // 线和刻度点 6 秒后淡出，数值留在面板
  } catch (err) {
    setStatus(T('标定失败：', 'Calibration failed: ') + err.message);
  }
}

/* ------------------------------------------------------------------ 分辨率 / 旋转 */
async function changeRes(res) {
  if (!S.id) { S.res = res; return; }
  const oldW = S.w, oldLine = S.line;
  const meta = await post('api/load', { id: S.id, res });
  const f = oldW ? meta.w / oldW : 1;
  S.res = res;
  S.rois = S.rois.map(r => ({ box: r.box.map(v => v * f), ang: r.ang }));
  S.line = oldLine > 1 ? Math.max(1, Math.round(oldLine * f)) : 1;
  if (S.annot.strokes.length && Math.abs(f - 1) > 1e-6) {
    S.annot.strokes.forEach(k => { k.r = k.r * f; k.pts = k.pts.map(([x, y]) => [x * f, y * f]); });
    S.annot.res = null;
  }
  S.overlayUrl = null; S.overlayImg = null; S.contourUrl = null; S.contourImg = null;
  await refetchImage();
  syncParams(); fitView();
  if (S.samples.length) analyze(); else setResult(T('分辨率已切换，选区与刀缝阈值已按比例换算。', 'Resolution changed; regions and cut threshold were rescaled.'));
}

/* ------------------------------------------------------------------ 导出 */
async function download(path, name, extra) {
  const body = Object.assign(payload(), { name: S.name || T('结果', 'result') }, extra || {});
  const r = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Baige-Lang': I18N.lang }, body: JSON.stringify(body),
  });
  if (!r.ok) { setStatus(T('导出失败：', 'Export failed: ') + (await r.text()).slice(0, 200)); return; }
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ------------------------------------------------------------------ UI 同步 */
function setResult(text) {
  const el = $('#result'); if (!el) return;
  el.textContent = text; el.style.display = '';   // 提示/报错一律要看得到
}

/* 换图/换记录前，把上一张图的所有派生结果清干净：
   结果卡（大等级、百分比、每选区行）、右上角胶囊、建议刀缝阈值、诊断、块确认、软权重、量尺结果 */
function clearImageState() {
  S.rows = null; S.total = null; S.lines = [];
  S.suggest = null; S.suggestSrc = ''; S.span = null;
  S.autoTotal = null; S.autoRows = null; S.autoLines = null;
  S.blocks = null; S.soft = null;
  S.gm = null; S.grid = null; S.gmDrag = null; S.gmOff = { ox: 0, oy: 0, dx: [], dy: [] };
  S.gmGridSig = '';                     // 新图的选区签名对不上旧格网，别让刀带被误判成"还有效"
  S.rulerHist = []; S.rulerFull = []; S.rulerLast = null; S.rulerSeg = null; S.rulerDone = null;
  // 标尺标定是跟着这张图走的：换图必须清掉，不然新图会沿用上一张的 px/mm
  S.calib = null; S.calibGeo = null; S.calibPts = []; S.calibLast = null; S.calibMarks = null;
  S.grooveLab = null;
  setCalibBtn(false);
  const lenEl = $('#calibLen');          // 长度也是这张图的：换图连它一起清（回到默认 1）
  if (lenEl) lenEl.value = '1';
  const unitEl = $('#calibUnit');
  if (unitEl) unitEl.value = 'cm';
  try { renderCalib(); } catch (_) {}
  S.suggestHold = null;
  clearTimeout(S.rulerFadeT);
  renderResultPlaceholder();     // 简单模式写两步、专业模式写四段
  setStatus('');
  const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
  const sum = $('#summary');
  if (sum) { sum.textContent = ''; sum.className = 'summary'; }
  const ss = $('#sideSummary');
  if (ss) ss.textContent = '';
  const badge = $('#resBadge');
  if (badge) { badge.textContent = '—'; badge.className = 'rg'; }
  set('#resCardPct', '');
  const rowsBox = $('#resCardRows');
  if (rowsBox) rowsBox.innerHTML = '<div class="rrow"><span>—</span></div>';
  const dx = $('#diagx'); if (dx) dx.innerHTML = '';
  const cm = $('#cmp'); if (cm) cm.innerHTML = '';
  const bl = $('#blockList'); if (bl) bl.innerHTML = '';
  const bi = $('#blockInfo'); if (bi) bi.textContent = '—';
  updateSuggest();          // 建议阈值回到占位提示，不再显示上一张图的 n px
  updateKneeHint();
}
function setStatus(text) { $('#hint').textContent = text || ''; }

function syncParams() {
  $('#rngTol').value = S.tol; $('#numTol').value = S.tol;
  $('#rngPurity').value = S.purity; $('#numPurity').value = S.purity;
  $('#rngLine').value = S.line; $('#numLine').value = S.line;
  try { markLineSrc(); } catch (_) {}
  if ($('#selExmode')) $('#selExmode').value = S.exmode;   // 已撤下（只剩固定宽度一种）
  $('#selRes').value = String(S.res);
  $('#chkAutoTol').checked = S.autoTol;
  $('#chkDetail').checked = S.detail;
  $('#chkSemi').checked = S.semi;
  $('#chkOverlay').checked = S.showOverlay;
  updatePurityInfo();
  try { renderBasicAuto(); } catch (_) {}
}

/* 与服务端 _auto_tol_of 同一套换算：整数，6~120 */
const autoTolOf = span => (span == null ? null
  : Math.round(Math.max(6, Math.min(120, span * 0.45))));

function updateSpan() {
  const el = $('#spanInfo');
  if (S.span == null) {
    el.textContent = uiIsBasic()
      ? T('样本间距：—（拖框后自动取色）', 'Colour distance: — (automatic after framing)')
      : T('样本间距：—（还缺漆膜或基材）', 'Colour distance: — (coating or substrate missing)');
    return;
  }
  el.textContent = T(`样本间距 ${Math.round(S.span)}（Lab 距离）→ 建议容差 ${autoTolOf(S.span)}`,
                     `Colour distance ${Math.round(S.span)} (Lab) → suggested tolerance ${autoTolOf(S.span)}`) +
    (S.autoTol ? T(`　· 当前自动采用 ${S.tol}`, ` · using ${S.tol} automatically`)
               : T(`　· 手动 ${S.tol}`, ` · manual ${S.tol}`));
}

/* 向服务端要真实的样本间距 / 建议容差；自动容差开着就立刻套用 */
async function refreshSpan() {
  if (!S.samples.length) { S.span = null; updateSpan(); return; }
  try {
    const r = await post('api/samples', {
      samples: S.samples.map(s => ({ rgb: s.rgb, role: s.role, manual: !!s.manual })),
    });
    S.span = r.span;
    if (S.autoTol && r.auto_tol != null) {
      S.tol = r.auto_tol;                       // 服务端给的就是整数
      $('#rngTol').value = S.tol;
      $('#numTol').value = S.tol;
    }
  } catch (err) { /* 间距算不出来不影响主流程 */ }
  updateSpan();
}

function updateSuggest() {
  const btn = $('#btnSuggest'), info = $('#suggestInfo');
  if (!btn || !info) return;      // 采用建议按钮与提示行已撤下
  if (S.suggestHold != null) {
    info.textContent = T(`已采用 ${S.suggestHold} px（改容差/纯度/选区/量尺后会重新建议）`,
      `Using ${S.suggestHold} px (re-suggested after changing tolerance, purity, region or the ruler)`);
    btn.disabled = false; btn.textContent = T(`采用 ${S.suggestHold} px`, `Use ${S.suggestHold} px`);
    return;
  }
  if (S.suggest == null) {
    info.textContent = T('建议刀缝阈值：先吸色算一次，或量一条刀缝（成片脱落为主的图只能靠量尺）',
      'Suggested cut threshold: sample the colours and calculate once, or measure a cut (images dominated by sheet removal can only be measured)');
    btn.disabled = true; btn.textContent = T('采用建议', 'Use suggestion');
  } else {
    info.textContent = T(`建议刀缝阈值 ≈ ${S.suggest} px（${S.suggestSrc || '按露底厚度'}）`,
      `Suggested cut threshold ≈ ${S.suggest} px (${S.suggestSrc || 'from bare thickness'})`);
    btn.disabled = false; btn.textContent = T(`采用 ${S.suggest} px`, `Use ${S.suggest} px`);
  }
}

function refreshRoiList() {
  const box = $('#roiList');
  if (!S.rois.length) {
    box.innerHTML = '<div class="empty">' + T('还没有选区：在图上拖出划格区', 'No region yet — drag a box around the cross-hatch area') + '</div>';
    return;
  }
  box.innerHTML = '';
  S.rois.forEach((r, i) => {
    let st;
    if (S.exmode === 'grid') {
      // 标准百格：多选区时一框一个数（服务端 out.rois 按框分开统计），
      // 只有单选区或服务端没给逐框数据时才退回整组的总数。
      const gr = (S.gm && Array.isArray(S.gm.rois)) ? S.gm.rois.find(x => x.i === i) : null;
      st = (gr && gr.pct != null) ? { pct: gr.pct, astm: gr.grade || '—' }
         : ((S.gm && S.gm.total && S.gm.total.pct != null && S.rois.length === 1)
            ? { pct: S.gm.total.pct, astm: S.gm.grade || '—' } : null);
    } else {
      st = (S.rows && S.rows.length === S.rois.length) ? S.rows[i] : null;
    }
    const el = document.createElement('div');
    el.className = 'roiitem' + (i === S.sel ? ' on' : '');
    el.innerHTML = `<span class="nm">R${i + 1}</span>
      <span class="pc">${st ? fmt(st.pct, 2) + '%' : '—'}</span>
      <span class="cl">${st ? st.astm : '—'}</span>
      <button class="del" title="删除">×</button>`;
    el.onclick = ev => {
      if (ev.target.classList.contains('del')) { deleteRoi(i); return; }
      S.sel = i; refreshRoiList(); syncRoiAngle(); draw();
    };
    box.appendChild(el);
  });
}

function dropOverlay() {
  // 覆盖层是按"当前这组选区"算的；选区一改，旧的那张就是错的，立刻撤掉。
  // seq 一定要跟着 +1：在飞的分析算的是旧的这组选区，回来时不能再往画布上贴图
  // （否则删完框等一两秒，浅色区域会自己"变回来"）。
  S.seq++;
  if (S.autoAbort) { try { S.autoAbort.abort(); } catch (_) {} S.autoAbort = null; }
  setBusy(false);
  if (!S.overlayUrl && !S.overlayImg) return;
  S.overlayUrl = null; S.overlayImg = null; S.contourUrl = null; S.contourImg = null;
}

/* 清空全部选区（按钮以前没接事件，点了没反应） */
function clearAllRois() {
  if (!S.rois.length) return;
  S.rois = []; S.sel = -1;
  resetColourState();          // 框全没了 → 色样也回到「未吸色」（下面重框时能自动吸）
  S.gm = null; S.gmDrag = null; S.gmOff = { ox: 0, oy: 0, dx: [], dy: [] };   // 没选区了，格网不该还挂在那儿
  // 取消选区 = 一切按框算的东西全作废：线集合、手填列/行、格数签名。
  // 少清一样，重画的框就会沿用旧线数/旧列行（用户：“数量也对不上”）。
  S.gmLines = null; S.gmLinesManual = false; S.gmLinesSig = ''; S.gmLinesFromDetect = false;
  S.gmColsManual = false; S.gmRowsManual = false; S.gmCountsSig = ''; S.gmGridSig = ''; S.gmLatticeTry = false;
  if ($('#gmInfo')) $('#gmInfo').textContent = '';
  if ($('#gmTrace')) $('#gmTrace').textContent = '';
  dropOverlay();
  refreshRoiList(); syncRoiAngle(); draw();
  analyze();                       // 没选区 → 走"清空结果"分支
}

function deleteRoi(i) {
  S.rois.splice(i, 1);
  if (S.sel >= S.rois.length) S.sel = S.rois.length - 1;
  // 最后一个选区也没了 → 色样一起清（含「手动改过 RGB / 手动定过角色」的标记），
  // 否则重新框选区时自动吸色会被 samplesManual 挡死，等于吸色不工作。
  if (!S.rois.length) resetColourState();
  // 删掉选区，属于它的块（蚂蚁线/块号）必须跟着消失。原来的 block 数据是按 ROI 下标存的，
  // 不删就会留在画布上；而且 rois 一变 blocksSig() 就对不上 → 整片被画成 32% 透明，
  // 用户看到的就是“块没消失、只是变浅了”。这里连数据和签名一起收拾干净。
  // 标准百格例外：块是按整份格网算的，删框后 S.gm 已作废，直接整份清掉（不 splice 留着画）。
  let hadBlocks = false;
  if (S.exmode !== 'grid' && S.blocks && Array.isArray(S.blocks.rois)) {
    if (i < S.blocks.rois.length) { S.blocks.rois.splice(i, 1); hadBlocks = true; }
    if (Array.isArray(S.blocks.excluded) && i < S.blocks.excluded.length) S.blocks.excluded.splice(i, 1);
    if (!S.blocks.rois.length) S.blocks = null;          // 一个选区都不剩 → 别再画
    else {
      try { S.blocks.sig = blocksSig(); } catch (_) {}    // 剩下的块仍然有效，别让它们变淡
      try { renderBlocks(); } catch (_) {}
    }
  }
  if (hadBlocks) { try { applyBlocks(); } catch (_) {} }
  // 格网/刀带是「这一组选区」算出来的：删掉任何一个框，旧结果就作废，必须立刻撤掉。
  // 原来只在「判法=标准百格 且 最后一个框被删」时才清 S.gm，于是删框后（以及在别处
  // 重画框后）橙色刀带还赖在原来的位置，怎么点都不消失（用户实测 2.jpg）。
  const noRoi = !S.rois.length;
  S.gm = null;
  if (S.exmode === 'grid' && S.blocks) {
    S.blocks = null;
    try { renderBlocks(); } catch (_) {}
  }
  dropOverlay();
  refreshRoiList(); syncRoiAngle(); draw();
  // 半自动没开 → 删除也不自动重算（用户要求：没开半自动就别替他跑；要算按「计算」）
  if (!S.semi) {
    if (noRoi) { if ($('#gmInfo')) $('#gmInfo').textContent = ''; if ($('#gmTrace')) $('#gmTrace').textContent = ''; }
  } else if (S.exmode === 'grid') {
    if (S.rois.length) scheduleGm();
    else if (noRoi) { if ($('#gmInfo')) $('#gmInfo').textContent = ''; if ($('#gmTrace')) $('#gmTrace').textContent = ''; }
  }
  else if (S.samples.length) debouncedAnalyze();
  if (noRoi) { idleHint(); demoSync(); }    // 框都删光了：示范和“拖框”提示回到常态
}

/* 色样只对「这张图的这次框」有意义：样本删光、或最后一个选区被删掉，就回到「还没吸色」。
   以前只把数组清空、samplesManual 留着 true，那个 true 会让 gmAutoSample() 直接返回，
   自动吸色/半自动全哑火（用户实测：删掉选区重新框，吸色一点不工作）。 */
function resetColourState() {
  S.samples = []; S.selSample = -1;
  S.samplesManual = false; S.span = null; S.gmAuto = false; S.gmAutoSig = '';
  try { syncSampleUI(); } catch (_) {}
  try { updateSpan(); } catch (_) {}
}

function syncSampleUI() {
  const side = $('#pickSide'), btns = $('#sampleBtns');
  if (side) side.textContent = uiIsBasic()
    ? (S.samples.length
        ? T('自动识别，判反了点一行再改类型', 'Detected automatically — select a row to swap its role')
        : T('不用点颜色：拖框后自动识别', 'No tapping — colours appear after you frame the grid'))
    : T('点色块可选中，再改它的类型', 'Click a swatch to select it, then change its role');
  if (btns) btns.style.display = (uiIsBasic() && !S.samples.length) ? 'none' : '';
  updateKneeHint();
  const box = $('#sampleList');
  if (!S.samples.length) {
    box.innerHTML = '<div class="empty">' + (uiIsBasic()
      ? (S.rois.length
          ? T('没识别出颜色：切到「专业」后，在图上点一下漆膜和基材',
              'No colours detected — switch to “Pro” and tap the coating and substrate')
          : T('还没有颜色样本——在图上拖出百格区后自动识别',
              'No colour samples yet — they appear automatically once you frame the grid'))
      : T('还没有样本：图上点一下完好漆膜，再点一下露底基材',
          'No colour samples yet — click the intact coating, then the exposed substrate')) + '</div>';
    $('#spanInfo').textContent = uiIsBasic()
      ? T('样本间距：—（拖框后自动取色）', 'Colour distance: — (automatic after framing)')
      : T('样本间距：—（先吸漆膜和基材）', 'Colour distance: — (sample coating and substrate first)');
    return;
  }
  box.innerHTML = '';
  S.samples.forEach((s, i) => {
    const el = document.createElement('div');
    el.className = 'sitem' + (i === S.selSample ? ' on' : '');
    el.innerHTML = `<span class="chip" style="background:rgb(${s.rgb.join(',')})"></span>
      <span class="rl">${roleName(s.role)}</span>
      <span class="rgbwrap"><span class="rgb" title="${T('点数字改 RGB', 'Click the numbers to edit')}">RGB ${s.rgb.join(',')}</span>${s.manual ? `<span class="manu">${T('手动', 'manual')}</span>` : ''}</span>
      <button class="x" title="${T('删除', 'Delete')}">×</button>`;
    el.onclick = ev => {
      if (ev.target.classList.contains('x')) {
        S.samples.splice(i, 1);
        if (S.selSample >= S.samples.length) S.selSample = S.samples.length - 1;
        afterSamplesChanged();
        return;
      }
      if (ev.target.classList.contains('rgb')) { ev.stopPropagation(); startSampleEdit(i, ev.target); return; }
      S.selSample = i; syncSampleUI();
    };
    box.appendChild(el);
  });
  updateSpan();
}

/* 手改色样 RGB：把那一格里换成输入框，回车/失焦生效，Esc 撤销。
   改过的样本标 s.manual = true，界面上写「手动」，导出图和报告里也标出来。 */
function startSampleEdit(i, span) {
  const s = S.samples[i];
  if (!s || span.querySelector('input')) return;
  const old = s.rgb.slice();
  const inp = document.createElement('input');
  inp.className = 'rgbedit';
  inp.value = s.rgb.join(',');
  inp.maxLength = 15;
  inp.spellcheck = false;
  span.textContent = '';
  span.appendChild(inp);
  inp.focus(); inp.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const parts = String(inp.value).split(/[^0-9]+/).filter(x => x !== '');
    const rgb = parts.length === 3 ? parts.map(Number) : null;
    if (save) {
      if (!rgb || rgb.some(v => !isFinite(v) || v < 0 || v > 255)) {
        s.rgb = old;                                  // 格式不对就退回原值
        setStatus(T('RGB 要三个 0~255 的数，例如 172,176,187', 'RGB needs three numbers 0–255, e.g. 172,176,187'));
      } else if (rgb[0] === old[0] && rgb[1] === old[1] && rgb[2] === old[2]) {
        /* 数值没改：点开又原样关掉，不算手动，也别白重算一遍 */
      } else {
        s.rgb = rgb;
        s.manual = true;                              // 真改了 → 界面/导出/报告都标「手动」
        afterSamplesChanged();
      }
    }
    syncSampleUI();
  };
  inp.onkeydown = ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    ev.stopPropagation();
  };
  inp.onblur = () => finish(true);
  inp.onclick = ev => ev.stopPropagation();
}

function roleName(r) { return I18N.lang === 'en' ? (r === 'sub' ? 'substrate' : 'coating')
                                                  : (r === 'sub' ? '基材' : '漆膜'); }   // v1.42：只有两个角色

/* 样本角色改动后的统一收尾：刷新列表 → 重算自动容差 → 重算结果 */
async function afterSamplesChanged() {
  S.overlayUrl = null; S.overlayImg = null; S.contourUrl = null; S.contourImg = null;
  if (!S.samples.length) {
    // 色样删光了 → 回到「还没吸色」，否则 samplesManual 一直挂着 true，
    // 后面的自动吸色/半自动/标准百格自动分色全被它挡住（实测：重新框选区后吸色不工作）
    resetColourState();
    setResult(T('颜色样本已清空：在图上点一下完好漆膜，再点一下露底基材',
      'Colour samples cleared — click the intact coating, then the exposed substrate'));
    draw();
    return;
  }
  syncSampleUI();
  await refreshSpan();                 // 角色变了间距就变，自动容差跟着走
  const hasCoat = S.samples.some(s => s.role === 'coat');
  const hasSub = S.samples.some(s => s.role === 'sub');
  if (S.samples.length >= 2 && hasCoat && hasSub) {
    if (S.exmode === 'grid') scheduleGm(); else analyze();     // 格网判法只重算格网
  }
  else setResult(T('颜色角色还没齐：至少需要一行「漆膜」和一行「基材」。\n' +
    '在下面的列表里点一行选中，再点上面的「设为漆膜 / 设为基材」按钮改过来。',
    'The colour roles are not complete: you need at least one coating and one substrate row.\n' +
    'Select a row in the list below, then use the “Set as coating / Set as substrate” buttons.'));
}

function setSampleRole(role) {
  if (S.selSample < 0 && S.samples.length) { S.selSample = 0; syncSampleUI(); }
  const i = S.selSample;
  if (i < 0 || !S.samples[i]) {
    if (uiIsBasic()) {
      // 简单模式没有取色入口：颜色由半自动取。这里绝不能教“点图上颜色”，那是专业模式的流程。
      setStatus(T('颜色是自动取的：先在图上拖出百格区（框住整片划格），拖完自动识别漆膜和基材',
        'Colours are sampled automatically — drag a frame around the grid first'));
      demoPlayOnce();
    } else {
      setStatus(T('还没有颜色样本：先在图上点一下漆膜、再点一下基材',
        'No colour samples yet — click the coating, then the substrate'));
    }
    return;
  }
  if (S.samples[i].role === role) { setStatus(T('这一行已经是「' + roleName(role) + '」了', 'This row is already “' + roleName(role) + '”')); return; }
  S.samples[i].role = role;
  S.samplesManual = true;          // 人改过的颜色：换框、自动分色都不许再动
  setStatus(T(`第 ${i + 1} 个样本（RGB ${S.samples[i].rgb.join(',')}）→ ${roleName(role)}`,
    `Sample ${i + 1} (RGB ${S.samples[i].rgb.join(',')}) → ${roleName(role)}`));
  afterSamplesChanged();
}

/* 已不绑按钮，保留给键盘 Delete 用；样本行右侧的 × 也走这里 */
function delSampleSel() {
  if (S.selSample < 0 && S.samples.length) { S.selSample = 0; syncSampleUI(); }
  const i = S.selSample;
  if (i < 0 || !S.samples[i]) { setStatus(T('还没有颜色样本可删', 'No colour sample to delete')); return; }
  S.samples.splice(i, 1);
  S.samplesManual = true;          // 删掉的也是人定的
  S.selSample = Math.min(S.samples.length - 1, i);
  afterSamplesChanged();
}

function syncRoiAngle() {
  const el = $('#roiAng');           // 数值旋转已从界面撤下（只在画布上拖手柄转）
  if (!el) return;
  if (S.sel >= 0 && S.rois[S.sel]) el.value = (S.rois[S.sel].ang || 0).toFixed(1);
  else el.value = '0';
}

/* ------------------------------------------------------------------ 事件绑定 */
$('#btnOpen').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = e => { upload(e.target.files[0]); e.target.value = ''; };
$('#btnCalc').onclick = () => {
  if (S.exmode === 'grid') { scheduleGm(60); return; }   // 格网判法下「计算」= 重算格网，不跑像素分析
  analyze();
};
$('#btnFit').onclick = fitView;
$('#btnOne').onclick = zoomOne;
$('#btnReport').onclick = () => download('api/export/report',
  (S.name || T('结果', 'result')).replace(/\.[^.]+$/, '') + T('_百格报告.pdf', '_crosscut_report.pdf'),
  // 报告要用「当前判法」重算：payload() 里 mode 会被 srvMode() 折成 width（像素分析用），
  // 但报告必须照界面上的判法出数，否则标准百格的报告会和屏幕上的数不一样
  { mode: S.exmode });
$('#btnPng').onclick = () => download('api/export/png',
  (S.name || T('结果', 'result')).replace(/\.[^.]+$/, '') + T('_标注.png', '_annotated.png'));

/* ---- 结果栏高度：拖顶部把手上下调（往上 = 变高），双击复原 ----
   上下都留位置：最少 120px，上面固定留 110px 给参数区，拉不出视野。 */
(function () {
  const grip = document.getElementById('resGrip');
  const box = document.getElementById('resultBox');
  if (!grip || !box) return;
  const MIN = 120, DEF = 300, PANE_KEEP = 100;   // 上面给参数区至少留 100px（不含页签）
  const tabsH = () => (document.querySelector('.side .tabs') || {}).offsetHeight || 42;
  const maxH = () => Math.max(MIN, (box.parentElement.clientHeight || 600) - tabsH() - PANE_KEEP);
  const apply = h => { box.style.height = Math.min(maxH(), Math.max(MIN, h)) + 'px'; };
  const saved = parseInt(localStorage.getItem('baige.resH'), 10);
  if (saved > 0) apply(saved);

  let sy = 0, sh = 0, on = false;
  grip.addEventListener('pointerdown', e => {
    on = true; sy = e.clientY; sh = box.getBoundingClientRect().height;
    grip.classList.add('drag');
    try { grip.setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  });
  grip.addEventListener('pointermove', e => { if (on) apply(sh - (e.clientY - sy)); });
  const end = e => {
    if (!on) return;
    on = false; grip.classList.remove('drag');
    try { grip.releasePointerCapture(e.pointerId); } catch (_) {}
    localStorage.setItem('baige.resH', String(parseInt(box.style.height, 10) || DEF));
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', () => { apply(DEF); localStorage.setItem('baige.resH', String(DEF)); });
  window.addEventListener('resize', () => {
    const h = parseInt(box.style.height, 10);
    if (h) apply(h);
  });
})();
$('#chkOverlay').onchange = e => { S.showOverlay = e.target.checked; prefSet('overlay', S.showOverlay); draw(); };
$('#chkSemi').onchange = e => {
  S.semi = e.target.checked;
  prefSet('semi', S.semi);
  if (S.semi) runSemi();
};
$('#chkDetail').onchange = e => {
  S.detail = e.target.checked;
  prefSet('detail', S.detail);
  renderResult();                                  // 先按本地数据立刻切换显示
  if (S.samples.length >= 2) analyze();            // 再让服务器按需补算/省算明细
};
function setSoft(on) {
  S.softOn = on;
  const a = $('#chkSoft'); if (a) a.checked = on;
  const b = $('#chkSoftR'); if (b) b.checked = on;
  try { localStorage.setItem('baige.soft', on ? '1' : '0'); } catch (_) {}
  if (!S.id) return;
  if (on) { analyze(); }
  else { S.soft = null; if (S.total) renderResult(); setStatus(T('已关闭软权重，只显示 v1 口径', 'Soft weighting off — showing the v1 figures only')); }
}
if ($('#chkSoftR')) $('#chkSoftR').onchange = e => setSoft(e.target.checked);   // 开关已撤下

/* 选区原生：只把框里那一点按原图像素算（v1.31，默认关） */
function setRoiNative(on) {
  S.roiNative = !!on;
  const cb = $('#chkRoiNative');
  if (cb) cb.checked = S.roiNative;
  prefSet('roiNative', S.roiNative);          // 记住（以前每次刷新都强制回"开"，改了不生效）
  S.blocks = null;
  try { renderBlocks(); } catch (_) {}
  if (!S.id) return;
  if (!S.rois.length) {
    setStatus(S.roiNative ? T('已开「选区原生」：框完选区再生效（只分析框内那块）',
                              'Native region on: applies once a region is framed (only the box is analysed)')
                          : T('已关「选区原生」：按整图 6MP 分析',
                              'Native region off: the whole image is analysed at 6 MP'));
    return;
  }
  if (S.samples.length >= 2) analyze();
  else setStatus(S.roiNative ? T('已开「选区原生」：吸两个颜色后再计算', 'Native region on: sample two colours to calculate')
                             : T('已关「选区原生」', 'Native region off'));
}

$('#chkRoiNative').onchange = e => setRoiNative(e.target.checked);

/* 刀缝判法只剩两种：按块数回落（默认）/ 按宽度。
   旧记录里存的 shape/local/auto 已停用，打开时一律按「按宽度」+ 记录里的 k 还原，
   并在状态栏说明数字可能与存档不同。*/
const EXMODE_TXT = {
  auto_blk: ['块数随刀缝宽度骤降处即为刀缝；适合成片脱落、无崩边的图。',
             'The cut is where the block count drops off; best for flaking sheets without chipped edges.'],
  width: ['按露底厚度分布定宽度；适合细线状磨损、看不出格块的图。',
          'Width from the bare-thickness profile; best for fine wear without visible cells.'],
  grid: ['自动认线围格；适合有崩边的划格图。',
         'Detects the cuts and frames the cells; best for cross-cut patterns with chipped edges.'],
};
function exmodeTxt(v) { const a = EXMODE_TXT[v]; return a ? T(a[0], a[1]) : ''; }
const RETIRED_MODES = { auto: 1, shape: 1, local: 1 };
/* 只同步状态与界面，不触发计算（打开记录时要用它，否则会先按错的判法算一遍） */
function applyExmode(v) {
  const retired = !!RETIRED_MODES[v];
  S.exmode = (v === 'auto_blk' || v === 'grid') ? v : 'width';   // 停用的判法一律回落到按宽度
  S.kneeWarn = '';                                    // 上一条判法的告警不能留到这一条
  try { updateKneeHint(); } catch (_) {}               // 面板立刻换成这一条判法的说明
  const el = $('#selExmode'); if (el) el.value = S.exmode;
  if (retired && S.line > 0) {
    setStatus(T('这条记录原来用的是「' + ({ auto: '按露底突增', shape: '按形状', local: '按局部宽度' }[v])
      + '」（已停用），现按「按露底分布 ' + S.line + ' px」重算，数字可能与存档略有不同',
      'This record used “' + ({ auto: 'by bare jump', shape: 'by shape', local: 'by local width' }[v])
      + '” (retired); it is recomputed with “by bare distribution, ' + S.line + ' px”, so numbers may differ '
      + 'slightly from the archive'));
  }
  try { localStorage.setItem('baige.exmode', S.exmode); } catch (_) {}
  const info = $('#exmodeInfo');
  if (info) info.textContent = exmodeTxt(S.exmode);
  // 判法=刀缝格网 → 格网块（列/行/歪角）直接露出来，这就是半自动的操作面
  try { syncGmWrap(); } catch (_) {}          // 判法=grid 才把格网参数露出来
  try { refreshGmK(); } catch (_) {}
  try { syncLineSrcForMode(); } catch (_) {}  // 刀缝来源标签（记录/量尺/手设 不覆盖）
  try { updateKneeHint(); } catch (_) {}     // 换判法立刻刷新/隐藏 k 曲线
  try { renderBasicAuto(); } catch (_) {}    // 简单模式那行只读跟着判法换
}
function setExmode(v) {
  applyExmode(v);
  S.lineManual = false;                                  // 只要切换判法，手改标记一律作废
  S.widthTouched = false; S.suggRetry = false;            // 新判法要能覆盖你之前设的宽度
  S.kneeWarn = '';                                        // 换判法 = 换判据，上一条黄条的理由不一定还成立
  try { syncLineSrcForMode(); } catch (_) {}              // 刀缝旁边的来源标签跟着换判法走
  if (v === 'auto' || v === 'auto_blk') S.knee = null;    // 重选自动判法 = 重新扫、重新套用
  else if (v === 'width') setStatus(T('按露底分布：沿用当前 ' + S.line + ' px（手改标记已清；切回按块数回落会重新按判法定 k）',
        `By bare distribution: keeping ${S.line} px (the manual flag is cleared; switching back to block count re-derives k)`));
  else if (v === 'grid') {
    S.knee = null;
    setStatus(T('按标准百格：在图上框住划格区自动识别完整格子，上方滑块调整刀缝宽度',
      'By standard cross-cut: frame the grid to detect complete cells; adjust the cut width above'));
    scheduleGm(300);
  }
  S.blocks = null;
  try { renderBlocks(); } catch (_) {}
  if (S.exmode === 'grid') {
    S.rows = null; S.total = null; S.autoRows = null; S.autoTotal = null;
    try { refreshRoiList(); } catch (_) {}
    try { renderKnee(); } catch (_) {}
    scheduleGm(300);
  } else {
    S.gm = null;
    try { refreshRoiList(); } catch (_) {}
    if (S.id && S.samples.length >= 2 && S.rois.length) analyze();
  }
}
$('#selExmode').onchange = e => setExmode(e.target.value);

/* 点块确认：不用画笔，点一下某块 = 排除 */
function blocksSig() {
  // 判法(mode)、样本颜色也会改变块的分法，必须进签名——否则换了判法还拿旧编号沿用排除，
  // 那就是把“排除第 7 块”套到一个完全不同的块上。
  const o = { k: S.line, tol: S.tol, pur: S.purity, res: S.res, rn: S.roiNative ? 1 : 0,
              md: S.exmode, lt: S.locTile || null, lf: S.locFactor || null,
              s: S.samples.map(x => x.rgb.join(',') + x.role),
              r: S.rois.map(x => x.box.map(v => Math.round(v * 10) / 10).concat([x.ang || 0])) };
  // 标准百格：块的分布来自格网本身，重认线 / 改刀宽 / 换格子都要让旧块签名立刻失效
  if (S.exmode === 'grid') {
    o.gm = (S.gm && S.gm.ok)
      ? (gmRoiSig() + '|' + ((S.gm.cells || []).length) + '|' + ((S.gm.bands || []).length)
         + '|' + Math.round((S.gm.k || 0) * 10))
      : 'none';
  }
  return JSON.stringify(o);
}

async function listBlocks(silent) {
  S.blocksDue = false; refreshCalcBtn();
  if (!S.id) return;
  if (!S.samples.length) { if (!silent) setStatus(T('先吸两个颜色再列块', 'Sample two colours before listing blocks')); return; }
  if (!S.rois.length) { if (!silent) setStatus(T('先框一个选区', 'Frame a region first')); return; }
  // 标准百格：块来自格网本身，不能退回 'width' 像素口径。格网没出来 / 选区签名已变 → 直接清空，
  // 等 runModelGrid() 算完再排一轮（否则会拿上一组格子的块套到新选区上）。
  if (S.exmode === 'grid') {
    if (!S.gm || !S.gm.ok || !(S.gm.cells || []).length
        || (S.gmGridSig && gmRoiSig() !== S.gmGridSig)) {
      S.blocks = null;
      try { renderBlocks(); } catch (_) {}
      draw();
      return;
    }
  }
  if (!silent) setStatus(T('列出露底块…', 'Listing bare blocks…'));
  const my = ++S.blocksSeq;
  const sig = blocksSig();
  setBlocksBusy(true);
  const keepEx = (S.blocks && S.blocks.sig === sig) ? S.blocks.excluded : null;
  try {
    const body = {
      id: S.id, res: S.res,
      rois: S.rois.map(x => ({ box: x.box, ang: x.ang || 0 })),
      samples: S.samples.map(s => ({ rgb: s.rgb, role: s.role, manual: !!s.manual })),
      tol: S.tol, purity: S.purity, line_px: S.line, mode: srvMode(),
      loc_tile: S.locTile || 64, loc_factor: S.locFactor || 1.6,
      roi_native: !!S.roiNative,
    };
    if (S.exmode === 'grid') {
      body.res = 'full';                                   // 和 gmBody 一致（格子是 wire 坐标）
      body.line_px = Math.max(1, Math.round(S.gm.k || S.line || 1));   // 必须取整，否则 422
      body.mode = 'grid';
      body.gm_cells = S.gm.cells.map(c => ({ quad: c.quad, roi: c.roi != null ? c.roi : 0 }));
      body.gm_bands = (S.gm.bands || []).map(b => ({ quad: b.quad, roi: b.roi != null ? b.roi : 0 }));
    }
    const r = await post('api/blocks', body);
    if (my !== S.blocksSeq) return;                 // 又来了新的一次，这次结果作废
    if (!r.ok) { if (!silent) setStatus(r.reason || T('列块失败', 'Listing blocks failed')); return; }
    const excluded = r.rois.map((x, ri) => {
      const old = keepEx && keepEx[ri];
      if (!old) return new Set();
      return new Set([...old].filter(i => i < x.blocks.length));   // 同参数改回来时保留排除
    });
    S.blocks = { k: r.k, rois: r.rois, excluded, sig, hover: -1 };
    draw(); renderBlocks();
    const n = r.rois.reduce((a, x) => a + x.blocks.length, 0);
    if (!silent) setStatus(T(`列出 ${n} 块`, `${n} blocks listed`));
    else setStatus(tf(uiIsBasic() ? 'status.autoBlocksBasic' : 'status.autoBlocks', n));
  } catch (err) {
    if (!silent) setStatus(T('列块失败：', 'Listing blocks failed: ') + err.message);
  } finally {
    if (my === S.blocksSeq) setBlocksBusy(false);
  }
}

function blocksCalc() {
  const B = S.blocks;
  if (!B || !B.rois || !B.rois.length) return null;
  let num = 0, den = 0, keptAll = 0, exN = 0, exA = 0;
  const per = [];
  B.rois.forEach((r, ri) => {
    const ex = B.excluded[ri];
    let inc = r.kept;
    r.blocks.forEach(b => { if (ex.has(b.i)) { inc -= b.area; exN++; exA += b.area; } });
    per.push({ pct: r.denom ? 100 * inc / r.denom : 0, auto: r.denom ? 100 * r.kept / r.denom : 0 });
    num += inc; den += r.denom; keptAll += r.kept;
  });
  if (!den) return null;
  const pct = 100 * num / den;
  return { pct, lo: 100 * num / B.rois.reduce((a, r) => a + r.A, 0), astm: gradeOf(pct), iso: isoOf(pct),
           auto: 100 * keptAll / den, exN, exA, n: B.rois.reduce((a, r) => a + r.blocks.length, 0), per };
}

function gradeOf(p) {
  if (p <= 0.5) return '5B';
  if (p < 5) return '4B';
  if (p < 15) return '3B';
  if (p < 35) return '2B';
  if (p < 65) return '1B';
  return '0B';
}
function isoOf(p) {
  if (p <= 0.5) return 'Gt0';
  if (p < 5) return 'Gt1';
  if (p < 15) return 'Gt2';
  if (p < 35) return 'Gt3';
  if (p < 65) return 'Gt4';
  return 'Gt5';
}

/* 逐块排除要影响所有显示（右上胶囊、R1 标签、结果区），不能让用户再点一次计算 */
function applyBlocks() {
  if (S.exmode === 'grid') return;   // 标准百格的块只作标注展示，绝不让像素口径覆盖百格结果
  if (!S.autoTotal) return;
  const R = blocksCalc();
  const t = S.autoTotal;
  if (!R || R.exN === 0) {
    S.total = { ...t, worst: t.worst ? { ...t.worst } : null };
  } else {
    S.total = { ...t, pct: R.pct, astm: R.astm, iso: R.iso, worst: null, manual: R.exN };
  }
  if (S.autoRows && S.rows && R && R.per.length === S.rows.length) {
    const prev = S.rows.map(x => x.pct);
    S.rows = S.autoRows.map(x => ({ ...x }));
    R.per.forEach((p, i) => {
      S.rows[i].pct = p.pct;
      S.rows[i].astm = gradeOf(p.pct);
      S.rows[i].iso = isoOf(p.pct);
    });
    if (S.rows.some((x, i) => Math.abs((prev[i] ?? -1) - x.pct) > 1e-9)) S.needRedraw = true;
  }
  // 结果区里 "R1  1.96%  4B" 这行也要跟着改，否则跟上面的胶囊对不上
  const base = S.autoLines || S.lines;
  const out = base.slice();
  if (R && R.exN > 0 && S.rows) {
    S.rows.forEach((row, i) => {
      const re = new RegExp('^R' + (i + 1) + '\\s');
      const k = out.findIndex(s => re.test(s));
      if (k >= 0) out[k] = out[k].replace(/(R\d+\s+)[\d.]+%(\s+)\S+/, `$1${fmt(row.pct, 2)}%$2${row.astm}`);
    });
    const mi = out.findIndex(s => s.startsWith('判定余量') || s.startsWith('Margin:'));
    if (mi >= 0) out[mi] = marginHint(R.per.length === 1 ? R.per[0].pct : R.pct);
  }
  S.lines = out;
  // 选区列表（框选页左上「R1 29.89% 3B」）也要跟着手动排除变，否则同一屏上两处数字不一样。
  // 点块排除走的是 applyBlocks → 以前没人刷这个列表。
  try { refreshRoiList(); } catch (_) {}
}

function blocksText() {
  const R = blocksCalc();
  if (!R) return '';
  const d = R.pct - R.auto;
  const dTxt = R.exN ? `${d < 0 ? '−' : '+'}${fmt(Math.abs(d), 2)} pp`
                     : T('未排除任何块', 'no blocks excluded');
  return [
    T('——— 逐块确认（自动重算，不用点「计算」）———', '——— block review (recomputed automatically, no need to press Calculate) ———'),
    T(`共 ${R.n} 块，已排除 ${R.exN} 块（${fmt(R.exA, 0)} px）`,
      `${R.n} blocks, ${R.exN} excluded (${fmt(R.exA, 0)} px)`),
    T(`脱落 ${fmt(R.pct, 2)}% → ${R.astm} / ${R.iso}　${dTxt}（自动 ${fmt(R.auto, 2)}%）`,
      `removal ${fmt(R.pct, 2)}% → ${R.astm} / ${R.iso}  ${dTxt} (auto ${fmt(R.auto, 2)}%)`),
  ].join('\n');
}

function renderBlocks() {
  const box = $('#blockList'), info = $('#blockInfo');
  const B = S.blocks;
  const _grid = S.exmode === 'grid';
  if (!B) {
    box.innerHTML = '<div class="empty">' + T('还没列出。框好选区后会自动列（勾着「自动列出」时）。',
      'Nothing listed yet — with the switch on, blocks appear once a region is framed.') + '</div>';
    info.textContent = '—';
    if (S.total) renderResult();
    return;
  }
  const R = _grid ? null : blocksCalc();
  const rows = [];
  if (!S.blocksOn) {
    rows.push('<div class="recnone" style="padding:6px 8px">'
      + T('块显示已关闭：不再计算、图上也不画。已排除的记录（'
          + B.excluded.reduce((a, x) => a + x.size, 0) + ' 个）先留着，参数或判法一改就清空。',
          'Block display is off: nothing is computed or drawn. The ' 
          + B.excluded.reduce((a, x) => a + x.size, 0)
          + ' exclusions are kept until the parameters or method change.')
      + '</div>');
  }
  // 每个选区自己的块号都从 1 开始，必须分组显示，否则 4 个选区就有 4 个“1”，看不出谁是谁
  B.rois.forEach((r, ri) => {
    const sr = (S.rows && S.rows[ri]) || null;
    // 标准百格：分组头必须用「同一份格网」的百分比与等级（S.gm.rois / 单选区 S.gm.total），
    // 否则块清单旁边会并排一个像素口径的数，用户不知道信哪个。
    const _gmr = _grid ? (((S.gm && S.gm.rois) || []).find(x => x && x.i === ri) || null) : null;
    const _gpct = _grid ? (_gmr && _gmr.pct != null ? _gmr.pct
                           : (((S.gm && S.gm.total) || {}).pct != null ? S.gm.total.pct : null)) : null;
    const _ggrd = _grid ? ((_gmr && _gmr.grade) || (S.gm && S.gm.grade)
                           || (_gpct != null ? gradeOf(_gpct) : '—')) : '';
    const _mtxt = _grid
      ? (_gpct != null ? fmt(_gpct, 2) + '% · ' + _ggrd : '—')
      : (sr ? fmt(sr.pct, 2) + '% · ' + sr.astm : '—');
    const exN = (!_grid && B.excluded[ri]) ? B.excluded[ri].size : 0;
    // 每个选区一个“独立盒子”：分组头只在自己的盒子里吸顶，滚出这个盒子就跟着走，
    // 否则多个 sticky 头都停在 top:0，滚到后面 R1 R2 R3 R4 会叠在一起。
    rows.push(`<div class="recgrp" data-roi="${ri}"><div class="recg">
      <span class="gname">R${ri + 1}</span>
      <span class="gmeta">${_mtxt} ｜ ${r.blocks.length}${T(' 块', ' blocks')}${exN ? T(' · 已排除 ' + exN, ' · ' + exN + ' excluded') : ''}</span>
    </div>`);
    if (!r.blocks.length) {
      rows.push('<div class="recnone">' + T('这个选区里没有够大的露底块。', 'No bare block large enough in this region.') + '</div></div>');
      return;
    }
    r.blocks.forEach(b => {
      const ex = B.excluded[ri].has(b.i);
      const share = r.kept ? 100 * b.area / r.kept : 0;
      rows.push(`<div class="reckitem" data-roi="${ri}" data-i="${b.i}">
        <span class="rk">${b.i + 1}</span>
        <span class="rv">${fmt(b.area, 0)} px · ${T('占露底 ', 'of bare ')}${fmt(share, 1)}%</span>
        <button class="mini ${ex ? '' : 'on'}" data-act="toggle" data-roi="${ri}" data-i="${b.i}"${_grid ? ' disabled' : ''}>${_grid ? T('仅展示', 'display only') : (ex ? T('已排除', 'excluded') : T('算脱落', 'counts as removal'))}</button>
      </div>`);
    });
    rows.push('</div>');
  });
  box.innerHTML = rows.join('') || ('<div class="empty">' + T('还没有块。框一个选区、或者调一下刀缝阈值就会自动列出来。',
    'No blocks yet — frame a region or change the cut threshold and they are listed automatically.') + '</div>');
  if (_grid) {
    // 标准百格：这些块只标注「有效格内、刀缝带外的露底红区」，不参与任何统计
    const _tg = (S.gm && S.gm.grade) || '—';
    const _tp = ((S.gm && S.gm.total) || {}).pct;
    const _n = B.rois.reduce((a, x) => a + x.blocks.length, 0);
    info.textContent = [
      T(`共 ${_n} 块（有效格内露底红区，仅作标注展示）`,
        `${_n} blocks (bare area inside complete cells — display only)`),
      _tp != null ? T(`按标准百格：脱落 ${fmt(_tp, 2)}% → ${_tg}`,
                      `standard cross-cut: removal ${fmt(_tp, 2)}% → ${_tg}`) : '—',
    ].join('\n');
  } else {
    info.textContent = R
      ? [T(`共 ${R.n} 块，已排除 ${R.exN} 块（${fmt(R.exA, 0)} px）`,
           `${R.n} blocks, ${R.exN} excluded (${fmt(R.exA, 0)} px)`),
         T(`脱落 ${fmt(R.pct, 2)}% → ${R.astm} / ${R.iso}`,
           `removal ${fmt(R.pct, 2)}% → ${R.astm} / ${R.iso}`),
         T(`自动口径 ${fmt(R.auto, 2)}%（不减任何块）`,
           `automatic basis ${fmt(R.auto, 2)}% (no blocks excluded)`)].join('\n')
      : '—';
  }
  if (S.total) renderResult();
}

function toggleBlock(ri, i) {
  if (uiIsBasic()) return;            // 简单模式不给排除块的操作（切档时也已拉回框选，双击保险）
  if (S.exmode === 'grid') return;    // 百格块仅作标注展示，排除操作一律不生效
  const B = S.blocks;
  if (!B || !B.rois[ri]) return;
  if (B.sig !== blocksSig()) { setStatus(T('块正在按新参数更新，稍等一下再点', 'Blocks are updating for the new parameters — wait a moment')); return; }
  const ex = B.excluded[ri];
  if (ex.has(i)) ex.delete(i); else ex.add(i);
  draw(); renderBlocks();
}

/* 一个开关管两件事：显示就自动列块（调参数实时更新），不显示就压根不算。
   以前是“自动列出 / 图上显示”两个勾，勾了不显示也照样算一遍，白跑。 */
function setShowBlocks(on) {
  S.blocksOn = !!on;
  const el = $('#chkBlocks'); if (el) el.checked = S.blocksOn;
  try { localStorage.setItem('baige.showBlocks', S.blocksOn ? '1' : '0'); } catch (_) {}
  if (!S.blocksOn) {
    // 只停“算”和“画”：已排除的块留在缓存里，勾回来不用重算也还在。
    // 一旦参数/判法/选区变了，blocksSig() 对不上，下面的分支和 analyze 回来的校验会把它清掉。
    clearTimeout(S.blocksTimer);
    renderBlocks();
  } else if (S.blocks && S.blocks.sig === blocksSig()) {
    draw(); renderBlocks();                              // 缓存还有效：不动后端
  } else {
    if (S.blocks) { S.blocks = null; renderBlocks(); }
    if (S.id && S.rois.length && S.samples.length >= 2) listBlocks(true);
  }
  draw();
}
$('#chkBlocks').onchange = e => {
  setShowBlocks(e.target.checked);
  setStatus(e.target.checked ? T('块已显示（调参数会实时更新）', 'Blocks shown (updates live as you change parameters)')
                             : T('块已隐藏，也不再计算', 'Blocks hidden and no longer computed'));
};
$('#bReset').onclick = () => {
  if (!S.blocks) return;
  S.blocks.excluded = S.blocks.rois.map(() => new Set());
  draw(); renderBlocks();
  setStatus(T('已恢复全部块', 'All blocks restored'));
};

$('#blockList').onclick = e => {
  const b = e.target.closest('[data-act="toggle"]');
  if (!b) return;
  toggleBlock(+b.dataset.roi, +b.dataset.i);
};

/* ------------------------------------------------------------------ 记录（手工保存） */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

async function refreshRecords() {
  const box = $('#recList'), stat = $('#recStat');
  try {
    const r = await post('api/records', undefined, 'GET');
    if (!r.ok) throw new Error(r.reason || T('读不到记录', 'cannot read records'));
    $('#recCount').textContent = r.total;
    const mb = r.bytes / 1e6;
    stat.textContent = T(`${r.total}/${r.max} 条 · ${fmt(mb, 1)} MB`, `${r.total}/${r.max} records · ${fmt(mb, 1)} MB`)
      + (r.free_mb != null ? T(` · 服务器剩 ${fmt(r.free_mb / 1000, 1)} GB`, ` · ${fmt(r.free_mb / 1000, 1)} GB free on the server`) : '');
    if (!r.items.length) {
      box.innerHTML = '<div class="empty">' + T('还没有记录。算完之后点结果栏右上角的「保存到记录」。',
        'No records yet — after an analysis, click “Save to records” at the top right of the result box.') + '</div>';
      return;
    }
    box.innerHTML = r.items.map(it => {
      const grade = it.worst_roi ? (it.worst_pct != null ? fmt(it.worst_pct, 2) : '—') : (it.pct != null ? fmt(it.pct, 2) : '—');
      const g = it.astm || '—';
      const cur = (it.id === S.curRid) ? ' cur' : '';
      return `<div class="recitem${cur}" data-id="${it.id}">
        <img src="api/records/${it.id}/thumb.jpg?v=${Date.now()}" alt="" loading="lazy">
        <div class="recmeta">
          <div class="recname" data-name="${it.id}">${esc(it.name)}</div>
          <div class="recsub">${esc(it.created || '')}　${it.w}×${it.h}　${recKText(it)}　tol=${it.tol}</div>
          <div class="recsub"><b>${grade}%</b> ${g}${it.manual ? T(`　✎排除${it.manual}块`, ` · ✎${it.manual} excluded`) : ''}${it.worst_roi ? T(`　最差 R${it.worst_roi}`, ` · worst R${it.worst_roi}`) : ''}${T(`　${it.n_roi} 个选区`, ` · ${it.n_roi} region(s)`)}</div>
          ${it.gm ? `<div class="recsub" data-i18n-skip>${T('格网', 'grid')} ${it.gm.cols}×${it.gm.rows}${it.gm.n ? ` · ${it.gm.n} 格` : ''}${it.gm.pct != null ? ` · ${fmt(it.gm.pct, 1)}%` : ''}${it.gm.angle ? ` · ${it.gm.angle}°` : ''}</div>` : ''}

        </div>
        <button class="ren" data-ren="${it.id}" title="${T('重命名', 'Rename')}">✎</button>
        <button class="del" data-del="${it.id}" title="${T('删除（服务器上一起删）', 'Delete (also from the server)')}">×</button>
      </div>`;
    }).join('');
  } catch (e) {
    box.innerHTML = `<div class="empty">${T('读取失败：', 'Load failed: ')}${esc(e.message)}</div>`;
  }
}

/* 记录里的刀宽：存过标定就写 mm（px 只是内部量） */
function recKText(it) {
  const c = it.calib;
  if (c && c.px_per_mm > 0 && it.line_px != null) {
    return `k=${fmt(it.line_px / c.px_per_mm, 2)} mm`;
  }
  return `k=${it.line_px} px`;
}

/* 重命名：把那行的名字换成输入框，回车保存，Esc 取消；空名字不提交 */
function startRename(rid) {
  const box = document.querySelector(`[data-name="${rid}"]`);
  if (!box || box.querySelector('input')) return;
  const old = box.textContent.trim();
  const inp = document.createElement('input');
  inp.className = 'renbox';
  inp.value = old;
  inp.maxLength = 60;
  box.innerHTML = '';
  box.appendChild(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    if (!save || !v || v === old) { refreshRecords(); return; }
    try {
      const r = await post('api/records/' + rid + '/rename', { name: v });
      if (!r.ok) throw new Error(r.reason || T('改名失败', 'rename failed'));
      if (rid === S.curRid) { S.name = v; updateFileInfo(); }
      setStatus(T('已改名为「' + v + '」', 'Renamed to “' + v + '”'));
    } catch (err) {
      setStatus(T('改名失败：', 'Rename failed: ') + err.message);
    }
    refreshRecords();
  };
  inp.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true));
}

function openDrawer() {
  $('#drawer').classList.add('on');
  $('#scrim').classList.add('on');
  refreshRecords();
}
function closeDrawer() {
  $('#drawer').classList.remove('on');
  $('#scrim').classList.remove('on');
}

async function saveRecord() {
  if (!S.id) { setStatus(T('先打开一张图', 'Open an image first')); return; }
  if (!S.rois.length) { setStatus(T('先框一个选区再存', 'Frame a region before saving')); return; }
  const btn = $('#btnSave');
  btn.disabled = true; btn.textContent = T('保存中…', 'Saving…');
  try {
    const B = S.blocks;
    const R = (S.exmode !== 'grid' && B) ? blocksCalc() : null;   // 百格块仅作展示，不写进 pct/excl
    const excl = B ? B.rois.map((r, ri) => [...B.excluded[ri]].sort((a, b) => a - b)) : null;
    const r = await post('api/records/save', {
      id: S.id, name: S.name || T('未命名', 'untitled'), res: S.res,
      rois: S.rois.map(x => ({ box: x.box, ang: x.ang || 0 })),
      samples: S.samples.map(s => ({ rgb: s.rgb, role: s.role, manual: !!s.manual })),
      tol: S.tol, purity: S.purity, line_px: S.line, mode: srvMode(), exmode: S.exmode,
      calib: S.calib ? { px_per_mm: S.calib.px_per_mm, px_per_mm_full: S.calib.px_per_mm_full,
                         mm: S.calib.mm, span: S.calib.span,
                         unit: calibUnitText(), len: parseFloat(($('#calibLen') || {}).value) || null } : null,
      pct: (R && R.exN > 0) ? R.pct : null,
      astm: (R && R.exN > 0) ? R.astm : '',
      iso: (R && R.exN > 0) ? R.iso : '',
      excl: (R && R.exN > 0) ? excl : null,
      knee_warn: S.kneeWarn || '', knee_k: (S.knee && S.knee.k) || null,
      gm: S.gm ? {
        cols: S.gm.cols, rows: S.gm.rows,
        // 存界面上的输入值本身（不是回传的换算值）：重开时按同一个数填回去，单位才不会再错一次
        k_wire: S.line || 0, angle: S.gm.angle,   // 刀宽与「忽略细线宽度」已合并成一个数
        ox: (S.gmOff && S.gmOff.ox) || 0, oy: (S.gmOff && S.gmOff.oy) || 0,
        line_dx: S.gm.line_dx || [], line_dy: S.gm.line_dy || [],
        // 逐线模式必须一起存：只存 cols/rows 的话，重开旧图按等分重铺，线永远对不上真缝
        line_mode: !!S.gmLine,
        lines: (S.gmLine && S.gmLines) ? {
          a: S.gmLines.a.map(L => ({ ang: L.ang, rho: L.rho, p0: L.p0, p1: L.p1, added: !!L.added })),
          b: S.gmLines.b.map(L => ({ ang: L.ang, rho: L.rho, p0: L.p0, p1: L.p1, added: !!L.added })),
        } : null,
        snap: !!S.gmSnap, total_pct: (S.gm.total || {}).pct,
        total_kept: (S.gm.total || {}).kept, total_area: (S.gm.total || {}).area,
        cells: (S.gm.cells || []).map(c => ({ i: c.i, j: c.j, pct: c.pct, kept: c.kept })),
        trace: S.gm.trace || null,        // 存下“这次认缝认到几条”，出问题时能回看
        pitch_x: S.gm.pitch_x, pitch_y: S.gm.pitch_y,
      } : null,
    });
    if (!r.ok) throw new Error(r.reason || T('保存失败', 'save failed'));
    const savedId = r.id || (r.record && r.record.id);
    if (savedId) { S.curRid = savedId; try { localStorage.setItem('baige.curRid', savedId); } catch (_) {} }
    btn.textContent = r.updated ? T('已更新 ✓', 'Updated ✓') : T('已保存 ✓', 'Saved ✓');
    setStatus(r.updated ? T('同一张图同一选区 → 已更新原记录（没有新增）', 'Same image and region — the existing record was updated (nothing added)')
                        : T('已保存到记录', 'Saved to records'));
    refreshRecCount();
    setTimeout(() => { btn.textContent = T('保存到记录', 'Save to records'); btn.disabled = false; }, 1600);
  } catch (e) {
    btn.textContent = T('保存到记录', 'Save to records'); btn.disabled = false;
    setStatus(T('保存失败：', 'Save failed: ') + e.message);
  }
}

async function openRecord(rid) {
  setStatus(T('打开记录…', 'Opening record…'));
  S.openAbort = new AbortController();
  const sig = S.openAbort.signal;
  let creep = null;
  const mb = n => (n / 1048576).toFixed(1) + ' MB';
  upShow(T('正在打开记录…', 'Opening record…'));
  let stopCreep = creepStart(2, 7, T('读取存档、解码原图…（约 1~2 秒）', 'Reading the archive and decoding the original… (~1–2 s)'), 350);
  try {
    const r = await post('api/records/' + rid + '/open', {}, 'POST', sig);
    if (!r.ok) throw new Error(r.reason || T('打开失败', 'open failed'));
    const meta = r.meta, rec = r.record;
    S.curRid = rid;
    try { localStorage.setItem('baige.curRid', rid); } catch (_) {}
    if ($('#drawer').classList.contains('on')) refreshRecords();
    clearImageState();                      // 先清上一张，再按记录恢复
    S.id = meta.id; S.name = rec.name || meta.name || T('记录', 'record');
    S.recAlgo = rec.algo || null;                       // 存档时的算法版本（老记录没有这个字段）
    S.recPct = (rec.result && typeof rec.result.pct === 'number') ? rec.result.pct : null;
    S.driftChecked = false;
    S.ow = meta.ow; S.oh = meta.oh; S.res = meta.default_res || 'full'; S.rot = 0;
    S.shrunkNote = meta.shrunk_note || ''; S.origW = meta.orig_w || meta.ow; S.origH = meta.orig_h || meta.oh;
    if (stopCreep) { stopCreep(); stopCreep = null; }
    upSet(8, T('取图…', 'Fetching image…'));
    await refetchImage((got, total) => {
      if (total) upSet(8 + 62 * (got / total), T(`载入图像 ${mb(got)} / ${mb(total)}　${Math.round(100 * got / total)}%`,
        `Loading image ${mb(got)} / ${mb(total)}  ${Math.round(100 * got / total)}%`));
      else upSet(40, T(`载入图像 ${mb(got)}…`, `Loading image ${mb(got)}…`));
    }, sig);
    S.rois = (rec.rois || []).map(x => ({ box: (x.box || [0, 0, 1, 1]).slice(), ang: x.ang || 0 }));
    // manual 也要还原：只回 rgb 不回标记，重开就看不到「手动」了（等于白改）
    S.samples = (rec.samples || []).map(s => ({ rgb: (s.rgb || [128, 128, 128]).slice(),
                                                role: s.role || 'coat', manual: !!s.manual }));
    if (S.samples.some(s => s.manual)) S.samplesManual = true;   // 手改过就别让自动吸色顶掉
    S.sel = -1; S.selSample = -1;
    S.tol = rec.tol != null ? rec.tol : 25;
    S.purity = rec.purity != null ? rec.purity : 0.5;
    S.line = rec.line_px != null ? rec.line_px : 1;
  markLineSrc(rec.line_px != null ? 'record' : 'default');
    S.widthTouched = true; S.suggRetry = false;   // 记录里的宽度就是当时的定论，别被建议值顶掉
    S.kneeWarn = rec.knee_warn || '';             // 存的时候判法没定出 k 的警告，重开还在
    applyExmode(rec.exmode || rec.mode || 'width');   // 先认 exmode（标准百格），老记录没有 exmode 才退回 mode
    // 判法也要还原：不然重开时按当前下拉算，和存下的数字对不上
    try { renderKneeWarn(); } catch (_) {}
    S.roiNative = !!rec.roi_native;          // 记录里存了分析口径，重开必须一致（这里只同步状态，别再触发一次计算）
    $('#chkRoiNative').checked = S.roiNative;
    // 记录里存过标定 → 尺寸继续按 mm 显示（px 只是内部量）；没存过就退回 px
    // 记录里只有 px_per_mm / px_per_mm_full / mm（还有 unit+len）：这里补齐派生字段，
    // 否则 renderCalib 拿不到 px_per_cm 会显示成蓝色的「1 cm = — px」
    const rc = rec.calib;
    const ppm = rc && (rc.px_per_mm > 0 ? rc.px_per_mm : (rc.px_per_cm > 0 ? rc.px_per_cm / 10 : 0));
    S.calib = ppm ? { px_per_mm: ppm, px_per_cm: ppm * 10,
                      px_per_mm_full: rc.px_per_mm_full || ppm, mm: rc.mm || null,
                      span: rc.span || null, by: 'record' } : null;
    if (rc && rc.unit && $('#calibUnit')) $('#calibUnit').value = rc.unit;
    if (rc && rc.len > 0 && $('#calibLen')) $('#calibLen').value = fmt(rc.len, 1);
    renderCalib();
    S.autoTol = false; S.detail = false;
    S.overlayUrl = null; S.overlayImg = null; S.contourUrl = null; S.contourImg = null;
    S.rulerHist = []; S.rulerFull = []; S.rulerLast = null; S.rulerSeg = null; S.rulerDone = null;
    S.annot.strokes = []; S.annot.cur = null; S.annot.res = null;
    syncParams(); syncSampleUI(); refreshRoiList();
    // 记录里存过模型格网 → 把参数与线位先摆回去（真正铺格在 analyze 之后）
    S.gmRec = (rec.gm && rec.gm.cols >= 2 && rec.gm.rows >= 2) ? rec.gm : null;
    if (S.gmRec) {
      if ($('#gmCols')) $('#gmCols').value = S.gmRec.cols;
      if ($('#gmRows')) $('#gmRows').value = S.gmRec.rows;
      if ($('#gmAng')) $('#gmAng').value = S.gmRec.angle || 0;
      S.gmOff = { ox: S.gmRec.ox || 0, oy: S.gmRec.oy || 0,
                  dx: (S.gmRec.line_dx || []).slice(), dy: (S.gmRec.line_dy || []).slice() };
      S.gmSnap = !!S.gmRec.snap;
      // 统一逐线几何还原：历史记录若有 lines 则沿用，否则清零由程序重新识别
      if ('line_mode' in S.gmRec) {
        S.gmLine = true;
        S.gmLines = (S.gmRec.lines && S.gmRec.lines.a && S.gmRec.lines.b)
          ? { a: S.gmRec.lines.a.slice(), b: S.gmRec.lines.b.slice() } : null;
      } else {
        S.gmLine = true;
        S.gmLines = null;
      }
      S.gmColsManual = false; S.gmRowsManual = false; S.gmAngManual = false;
    }
    $('#fileName').textContent = S.name;
    $('#drop').classList.add('hide');
    fitView();
    closeDrawer();
    if (S.samples.length >= 2 && S.rois.length) {
      if (stopCreep) { stopCreep(); stopCreep = null; }
      creep = creepStart(72, 93, T('重算中…（约 3 秒）', 'Recomputing… (~3 s)'), 400);
      await analyze();
      if (creep) { creep(); creep = null; }
      // 存档里记的是当时的数；重算如果对不上，必须说出来（口径/版本变过）
      const savedPct = rec.result && rec.result.pct;
      if (savedPct != null && S.total && Math.abs(S.total.pct - savedPct) > 0.05) {
        setStatus(T(`⚠ 重算结果 ${fmt(S.total.pct, 2)}% 与存档 ${fmt(savedPct, 2)}% 不一致（判法/阈值或程序版本变过）`,
          `⚠ Recomputed ${fmt(S.total.pct, 2)}% differs from the archived ${fmt(savedPct, 2)}% (method, threshold or version changed)`));
      }
      upSet(100, T('完成', 'Done'));
      const ex = (rec.result && rec.result.excl) || [];
      const nEx = ex.reduce((a, b) => a + (b ? b.length : 0), 0);
      if (nEx) {
        await listBlocks();
        if (S.blocks) {
          ex.forEach((arr, ri) => {
            if (S.blocks.excluded[ri]) (arr || []).forEach(i => S.blocks.excluded[ri].add(i));
          });
          draw(); renderBlocks();
          setStatus(T(`已按记录复原：手动排除 ${nEx} 块（自动 ${fmt(rec.result.auto_pct, 2)}% → ${fmt(rec.result.pct, 2)}%）`,
            `Restored from the record: ${nEx} blocks excluded by hand (auto ${fmt(rec.result.auto_pct, 2)}% → ${fmt(rec.result.pct, 2)}%)`));
        }
      }
      if (S.gmRec) {
        // 记录里带格网 → 用同一组参数把它铺回去（格数/刀宽/歪角/线位都一致），
        // 否则“打开记录”只回到主分析，格网那层就丢了（用户报的“格子没记下来”）
        try { syncGmWrap(); } catch (_) {}
        await runModelGrid({ snap: false });
        const gp0 = (S.gmRec.total || {}).pct, gp1 = (S.gm && S.gm.total || {}).pct;
        const gmOff = (gp0 != null && gp1 != null && Math.abs(gp0 - gp1) > 0.05);
        setStatus(gmOff
          ? T(`⚠ 格网复原后框选区 ${fmt(gp1, 2)}% 与存档 ${fmt(gp0, 2)}% 不一致（程序版本变过）`,
              `⚠ Grid restored but measures ${fmt(gp1, 2)}% vs archived ${fmt(gp0, 2)}% (version changed)`)
          : T(`记录里带模型格网 ${S.gmRec.cols}×${S.gmRec.rows} · 框选区 ${fmt(gp1, 2)}% → 已复原`,
              `Record had a model grid ${S.gmRec.cols}×${S.gmRec.rows} (${fmt(gp1, 2)}%) — restored`));
      }
    }
    else setResult(T(`已打开记录：${S.name}\n${rec.created || ''}\n` + (uiIsBasic()
        ? `参数已恢复，点「计算」出结果。`
        : `参数已恢复（吸色 ${S.samples.length} 个、阈值 ${S.line}、容差 ${S.tol}），点「计算」出结果。`),
      `Record opened: ${S.name}\n${rec.created || ''}\nParameters restored (${S.samples.length} colour samples, threshold ${S.line}, tolerance ${S.tol}). Press “Calculate” for the result.`));
  } catch (e) {
    if (e && e.name === 'AbortError') setStatus(T('已取消', 'Cancelled'));
    else setStatus(T('打开失败：', 'Open failed: ') + e.message);
  } finally {
    if (creep) { creep(); creep = null; }
    if (stopCreep) { stopCreep(); stopCreep = null; }
    S.openAbort = null;
    upHide();
  }
}

async function deleteRecord(rid) {
  if (!confirm(T('从服务器上删除这条记录？（图和参数都会删，无法恢复）', 'Delete this record from the server? The image and parameters go too; this cannot be undone.'))) return;
  try {
    const r = await post('api/records/' + rid, {}, 'DELETE');
    if (!r.ok) throw new Error(r.reason || T('删除失败', 'delete failed'));
    $('#recCount').textContent = r.total;
    refreshRecords();
  } catch (e) {
    setStatus(T('删除失败：', 'Delete failed: ') + e.message);
  }
}

/* 手机上把参数面板收起来，让画布占满 */
function setSideCollapsed(v) {
  $('#side').classList.toggle('collapsed', !!v);
  $('#sideChev').textContent = v ? '▾' : '▴';
  try { localStorage.setItem('baige.side', v ? '1' : '0'); } catch (e) {}
  requestAnimationFrame(() => { resizeCanvas(); });
}
$('#sideHandle').onclick = () => setSideCollapsed(!$('#side').classList.contains('collapsed'));
if (window.matchMedia('(max-width: 860px)').matches) {
  let saved = null;
  try { saved = localStorage.getItem('baige.side'); } catch (e) {}
  setSideCollapsed(saved === null ? true : saved === '1');   // 手机上默认收起，画布占满
} else {
  setSideCollapsed(false);
}

async function refreshRecCount() {
  try {
    const r = await post('api/records/count', undefined, 'GET');
    if (r && r.ok) $('#recCount').textContent = r.total;
  } catch (e) {}
}
if ($('#btnRec3')) $('#btnRec3').onclick = applyRecommended;
if ($('#btnGrid')) $('#btnGrid').onclick = runGrid;
if ($('#btnGridOff')) $('#btnGridOff').onclick = () => { S.grid = null; $('#gridInfo').textContent = ''; draw(); };
/* 模型格网：全部统一为逐线几何 */
const gmRerun = debounce(() => { if (S.gm) runModelGrid(); }, 420);
if ($('#btnGmRun')) $('#btnGmRun').onclick = () => runModelGrid();
if ($('#btnGmAngle')) $('#btnGmAngle').onclick = gmAutoAngle;
function applyGmShow(on) {
  const w = $('#gmWrap');
  if (w) w.hidden = !on;
  if (!on) {
    S.gm = null; S.gmDrag = null;
    S.grid = null; S.gridCells = false;
    if ($('#gmInfo')) $('#gmInfo').textContent = '';
    if ($('#gridInfo')) $('#gridInfo').textContent = '';
    if ($('#chkGridCells')) $('#chkGridCells').checked = false;
  }
  if (typeof draw === 'function') draw();
}
function syncGmWrap() { applyGmShow(S.exmode === 'grid'); }
try { syncGmWrap(); } catch (_) {}
if ($('#btnGmSnap')) $('#btnGmSnap').onclick = () => runModelGrid({ snap: true });
/* 模板铺线（5×5 6刃 / 10×10 11刃 / 按列×行铺）：直接生成统一线集合再算，支持后续单线拖/转 */
function gmSeedTemplate(cols, rows) {
  if (!S.id || !S.rois.length) {
    setStatus(T('先打开图并框出百格选区', 'Open an image and frame the grid first'));
    return;
  }
  if ($('#gmCols')) $('#gmCols').value = cols;
  if ($('#gmRows')) $('#gmRows').value = rows;
  S.gmColsManual = true; S.gmRowsManual = true;
  if (!S.gmLine) {
    S.gmLine = true;
    if ($('#chkLine')) $('#chkLine').checked = true;
    try { syncLineGate(); } catch (_) {}
  }
  const bb = (S.rois[0] && S.rois[0].box) || (S.gm && S.gm.box);
  const ang = +($('#gmAng') ? $('#gmAng').value : 0) || 0;
  const L0 = gmLinesFromLattice({ box: bb, cols, rows, angle: ang, lines_all: null, bands: null });
  if (L0) {
    S.gmLines = L0;
    S.gmLinesManual = true;
    S.gmLinesSig = gmRoiSig();
    S.gmLatticeTry = true;
    gmLinesSpanAll();
    updateGmLines();
    setStatus(T(`已按 ${cols}×${rows} 铺线（到量尺页可逐根微调或点「自动对线」）`,
                `Seeded ${cols}×${rows} lines (drag on the ruler tab or click Snap lines)`));
    runModelGrid();
  }
}
if ($('#btnTpl5')) $('#btnTpl5').onclick = () => gmSeedTemplate(5, 5);
if ($('#btnTpl10')) $('#btnTpl10').onclick = () => gmSeedTemplate(10, 10);
if ($('#btnTplCR')) $('#btnTplCR').onclick = () => {
  const c = Math.max(2, Math.min(40, +($('#gmCols') ? $('#gmCols').value : 9) || 9));
  const r = Math.max(2, Math.min(40, +($('#gmRows') ? $('#gmRows').value : 7) || 7));
  gmSeedTemplate(c, r);
};
/* 刀宽：滑块和数字框双向同步（手拖不好对小数时直接填） */
function syncGmK(v, rerun) {
  const k = Math.min(80, Math.max(2, Math.round(+v || 17)));
  if ($('#gmK')) $('#gmK').value = k;
  if ($('#gmKn')) $('#gmKn').value = k;
  if ($('#gmKv')) $('#gmKv').textContent = k;
  if (rerun) gmRerun();
}
if ($('#gmK')) $('#gmK').oninput = (e) => syncGmK(e.target.value, true);
if ($('#gmKn')) $('#gmKn').onchange = (e) => syncGmK(e.target.value, true);
const _ang = +($('#gmAng') ? $('#gmAng').value : 0) || 0;
if ($('#gmAng') && Math.abs(_ang - (+$('#gmAng').value || 0)) > 0.05) $('#gmAng').value = _ang;
if (S.gmLine && S.gmLines) {
  // 统一模式下改列/行时，只有用户自己点击「按列×行铺」才重铺等分线，避免误覆盖已认好的真缝；
  // 但直接改歪角且未点模板时不变，或者提示点模板按钮。
}
const GM_MANUAL = { '#gmCols': 'gmColsManual', '#gmRows': 'gmRowsManual', '#gmAng': 'gmAngManual' };
['#gmCols', '#gmRows', '#gmAng'].forEach(s => {
  if ($(s)) $(s).onchange = () => {
    S[GM_MANUAL[s]] = true;                    // 人改过 → 自动认格数/自动定角不再覆盖（保留手改）
    updateGmLines();
    if (S.gm) gmRerun(); else scheduleGm(300);
  };
});
updateGmLines();
if ($('#chkGmArea')) $('#chkGmArea').onchange = (e) => { S.gmArea = e.target.checked; draw(); };
if ($('#chkGridCells')) $('#chkGridCells').onchange = (e) => { S.gridCells = e.target.checked; draw(); };
async function applyRecommended() {
  if (!S.id) { setStatus(T('先打开图片', 'Open an image first')); return; }
  if (S.samples.length < 2) { setStatus(T('先吸两个颜色：漆膜 + 基材', 'Sample two colours first: coating + substrate')); return; }
  S.autoTol = true; $('#chkAutoTol').checked = true;
  S.purity = 0.75;
  syncParams();
  setStatus(T('按推荐参数：自动容差 / 纯度 0.75 / 刀缝取全宽+1 …', 'Recommended parameters: auto tolerance / purity 0.75 / cut = full width +1 …'));
  await refreshSpan();
  await analyze();
  let k = S.line;
  if (S.rulerFull.length) {
    k = Math.round(S.rulerFull.reduce((a, b) => a + b, 0) / S.rulerFull.length) + 1;
  } else if (S.suggest) {
    k = Math.round(S.suggest);
  }
  const before = S.line;
  S.line = Math.max(1, Math.round(k));
  syncParams();
  if (S.line !== before) await analyze();
  setStatus(T(`推荐参数已生效：容差 ${S.tol}（自动）· 纯度 ${S.purity} · 刀缝阈值 ${S.line}`,
    `Recommended parameters applied: tolerance ${S.tol} (auto) · purity ${S.purity} · cut threshold ${S.line}`));
}

$('#rZoom').onclick = zoomOne;
$('#rFit').onclick = fitView;
refreshRecCount();
$('#btnRec').onclick = openDrawer;
$('#recClose').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;
$('#btnSave').onclick = saveRecord;
$('#recList').addEventListener('click', e => {
  const ren = e.target.closest('[data-ren]');
  if (ren) { e.stopPropagation(); startRename(ren.getAttribute('data-ren')); return; }
  const del = e.target.closest('[data-del]');
  if (del) { e.stopPropagation(); deleteRecord(del.getAttribute('data-del')); return; }
  const it = e.target.closest('.recitem');
  if (it) openRecord(it.getAttribute('data-id'));
});

$$('.tabs button').forEach(b => {
  b.onclick = () => {
    $$('.tabs button').forEach(x => x.classList.toggle('on', x === b));
    const t = b.dataset.tab;
    $$('.pane').forEach(p => p.classList.toggle('on', p.id === 'pane-' + t));
    S.mode = t === 'roi' ? 'rect' : t === 'pick' ? 'pick' : t === 'ruler' ? 'ruler' : 'blocks';
    setStatus(T({
      rect: '拖动框选；右键删框', pick: '点击取色（第一次漆膜，第二次基材）',
      ruler: '横跨刀缝拖一下', annot: '点「列出露底块」，然后点块排除误判',
    }[t], {
      rect: 'Drag to frame a region; right-click to delete it',
      pick: 'Click to sample a colour (first coating, second substrate)',
      ruler: 'Drag across a cut',
      annot: 'Click a block to exclude a false positive',
    }[t]));
    if (t === 'annot') {
      draw(); renderBlocks();
      if (!S.blocks && S.blocksOn && S.id && S.rois.length && S.samples.length >= 2) listBlocks(true);
    }
  };
});

/* 容差 */
function setTol(v) {
  S.tol = clamp(Math.round(+v), 3, 120);        // 只认整数，和桌面版一致
  const wasAuto = S.autoTol;
  S.autoTol = false;                             // 手动一动就退出自动（同桌面版）
  $('#chkAutoTol').checked = false;
  $('#rngTol').value = S.tol; $('#numTol').value = S.tol;
  if (wasAuto) setStatus(T(`已切到手动容差 ${S.tol}（想恢复自动就勾回「自动容差」）`,
      `Switched to manual tolerance ${S.tol} (tick “Auto tolerance” to go back)`));
  updateSpan();
  if (S.exmode === 'grid') scheduleGm(); else debouncedAnalyze();   // 格网判法下只重算格网
}
$('#rngTol').oninput = e => setTol(e.target.value, true);
$('#numTol').onchange = e => setTol(e.target.value, false);
$('#chkAutoTol').onchange = async e => {
  S.autoTol = e.target.checked;
  if (S.autoTol) {
    await refreshSpan();
    if (S.span != null) {
      setStatus(T(`自动容差 = ${S.tol}（样本间距 ${Math.round(S.span)} × 45%）`,
        `Auto tolerance = ${S.tol} (colour distance ${Math.round(S.span)} × 45%)`));
      analyze();
    }
  } else setStatus(T('已取消自动容差，容差不再跟着样本间距走', 'Auto tolerance off — the tolerance no longer follows the colour distance'));
};

/* 纯度 */
function updatePurityInfo() {
  const el = $('#purityInfo');
  const p = S.purity;
  if (p <= 0.505) {
    el.textContent = T('0.50 = 不剔除过渡带：所有像素只按最近颜色归类，刀缝全靠「刀缝阈值」排掉',
      '0.50 = keep the blend band: every pixel is assigned to its nearest colour and cuts are removed only by the cut threshold');
  } else {
    el.textContent = T(`剔除混色比 t∈(${(1 - p).toFixed(2)}, ${p.toFixed(2)}) 的过渡像素（既不算漆膜也不算露底）`,
      `Blend pixels with mixing ratio t in (${(1 - p).toFixed(2)}, ${p.toFixed(2)}) are excluded (neither coating nor bare)`);
  }
}

function setPurity(v) {
  S.purity = Math.round(clamp(+v, 0.5, 0.99) * 100) / 100;
  $('#rngPurity').value = S.purity; $('#numPurity').value = S.purity.toFixed(2);
  updatePurityInfo();
  if (S.exmode === 'grid') scheduleGm(); else debouncedAnalyze();
}
$('#rngPurity').oninput = e => setPurity(e.target.value);
$('#numPurity').onchange = e => setPurity(e.target.value);

/* 刀缝阈值 */
function setLine(v, keepSuggest) {
  S.line = clamp(Math.round(+v), 1, 60);
  if (!keepSuggest) markLineSrc('manual');
  if (!keepSuggest) {                     // 只要是**人**改的，一律锁住（以前只在自动判法下锁，
    S.lineManual = true;                  // 格网/逐线模式里就会被“按格距估”反复覆盖 —— 用户看到刀宽改不动）
    S.lineAuto = null;
  }
  if (!keepSuggest && (S.exmode === 'auto' || S.exmode === 'auto_blk')) {   // 自动判法下用户自己改线宽：以他的为准
    if (S.knee && S.knee.k) setStatus(T('已按你设的刀缝 ' + S.line + ' 计算（自动值 ' + S.knee.k + '，重选「自动定刀缝」可恢复）',
      `Using your cut width ${S.line} (auto was ${S.knee.k}; re-select “automatic” to restore it)`));
  }
  $('#rngLine').value = Math.min(25, S.line); $('#numLine').value = S.line;
  try { scheduleGm(400); } catch (_) {}       // 改阈值＝改刀宽，格网立刻重算，不用再点按钮
  try { localStorage.setItem('baige.line', String(S.line)); } catch (_) {}
  if (!keepSuggest) { S.suggestHold = null; S.widthTouched = true; }   // 用户自己改的：本图内不再用建议值覆盖
  // 判法=格网时刀宽就是格网的刀带宽：只重算格网，别再跑一遍像素分析（会顺带扫 k、跑“按块数回落”）
  if (S.exmode !== 'grid') debouncedAnalyze();
}
/* 把当前这套「列×行 + 歪角」拆成一根根独立的线：每根线一个 (角度, 位置)。
   逐线模式默认走这条（不依赖认缝），认缝准不准都不影响，用户拖一下就能修。 */
function gmLinesFromLattice(opt) {
  // opt 用来在「还没有格网结果」时也能搭一套线（copy 一份，别改 S.gm）
  const g = opt ? Object.assign({ lines_all: null, bands: null }, S.gm || {}, opt) : S.gm;
  if (!g || !g.box) return null;
  // 优先用服务端回传的**完整线集**（含最外两刀）——比从 bands 推更准，也不会少掉边界
  if (g.lines_all && g.lines_all.a && g.lines_all.a.length >= 2) {
    return { a: g.lines_all.a.map(L => ({ ang: L.ang, rho: L.rho, p0: L.p0.slice(), p1: L.p1.slice() })),
             b: g.lines_all.b.map(L => ({ ang: L.ang, rho: L.rho, p0: L.p0.slice(), p1: L.p1.slice() })) };
  }
  /* 优先用服务端刚回的那套「刀缝带」——里面已经是认过的真缝位置（含歪角），
     直接拿带子的中心线当线；只有拿不到带子时才退回按框等分。 */
  const bands = (g.bands || []).slice();
  const mk = (b) => {
    const q = b.quad;
    // 刀缝带是个细长四边形，但「哪条边是长边」不固定（按列行铺的时候长边是第 2 条边，逐线模式是第 1 条）。
    // 早先固定用 0→1 当方向，结果竖缝全被当成 9px 的横线、rho 全相同 → 格子退化成 22 个。
    const e1 = [q[1][0] - q[0][0], q[1][1] - q[0][1]];
    const e2 = [q[2][0] - q[1][0], q[2][1] - q[1][1]];
    const l1 = Math.hypot(e1[0], e1[1]), l2 = Math.hypot(e2[0], e2[1]);
    const e = l1 >= l2 ? e1 : e2;
    const len = Math.max(l1, l2);
    if (len < 8) return null;
    const dx = e[0], dy = e[1];
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4;
    const cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    const ux = dx / len, uy = dy / len;
    const ang = Math.round(Math.atan2(uy, ux) * 1800 / Math.PI) / 10;
    return { ang, rho: 0, p0: [cx - ux * len / 2, cy - uy * len / 2],
             p1: [cx + ux * len / 2, cy + uy * len / 2] };
  };
  const A = bands.filter(b => b.axis === 'x').map(mk).filter(Boolean);
  const B = bands.filter(b => b.axis === 'y').map(mk).filter(Boolean);
  const addEnds = (arr, box, axis) => {
    /* 两端补边界线：直接用**选区边**（用户的框就是贴着最外那两刀画的）。
       早先按「中位间距外推一格」，结果两条边界线落在框外，最外圈格子全被裁掉 → 10×10 只剩 80 格。 */
    if (!arr.length) return;
    const L0 = arr[0], L1 = arr[arr.length - 1];
    const mkEdge = (coord, ang) => {
      const a = ang * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
      if (axis === 'x') {                       // 竖线：x 固定
        return { ang, rho: 0, p0: [coord, box[1] - 40], p1: [coord, box[3] + 40] };
      }
      return { ang, rho: 0, p0: [box[0] - 40, coord], p1: [box[2] + 40, coord] };
    };
    const e1 = mkEdge(axis === 'x' ? box[0] : box[1], L0.ang);
    const e2 = mkEdge(axis === 'x' ? box[2] : box[3], L1.ang);
    e1.edge = true; e2.edge = true;         // 服务端会把它吸附到最近的真缝上
    arr.push(e1); arr.push(e2);
    // 排序不能看 x：横线全都跨同一个 x 区间，按 x 排会把顺序打乱
    const a0 = arr[0].ang * Math.PI / 180, n0x = -Math.sin(a0), n0y = Math.cos(a0);
    const key = L => ((L.p0[0] + L.p1[0]) / 2) * n0x + ((L.p0[1] + L.p1[1]) / 2) * n0y;
    arr.sort((u, v) => key(u) - key(v));
  };
  if (A.length >= 2 && B.length >= 2) {
    addEnds(A, g.box, 'x'); addEnds(B, g.box, 'y');
    [...A, ...B].forEach(L => {
      const r = L.ang * Math.PI / 180;
      L.rho = -L.p0[0] * Math.sin(r) + L.p0[1] * Math.cos(r);
    });
    return { a: A, b: B };
  }
  // 兜底：按「框 + 列行 + 歪角」等分拆线
  if (!g.cols || !g.rows) return null;
  // 框以**选区**为准：逐线模式的响应里 box 是整张工作图，用它拆线会把线摊到整张图上
  const _bb = (S.rois && S.rois[0] && S.rois[0].box) || g.box;
  const [x0, y0, x1, y1] = _bb;
  const deg = (g.angle || 0) * Math.PI / 180, ca = Math.cos(deg), sa = Math.sin(deg);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const rot = (du, dv) => [cx + du * ca - dv * sa, cy + du * sa + dv * ca];
  const AA = [], BB = [];
  for (let i = 0; i <= g.cols; i++) {
    const du = (i - g.cols / 2) * ((x1 - x0) / g.cols);
    AA.push({ ang: Math.round((90 + g.angle) * 100) / 100, rho: 0,
              p0: rot(du, y0 - cy), p1: rot(du, y1 - cy) });
  }
  for (let j = 0; j <= g.rows; j++) {
    const dv = (j - g.rows / 2) * ((y1 - y0) / g.rows);
    BB.push({ ang: Math.round((g.angle || 0) * 100) / 100, rho: 0,
              p0: rot(x0 - cx, dv), p1: rot(x1 - cx, dv) });
  }
  [...AA, ...BB].forEach(L => {
    const r = L.ang * Math.PI / 180;
    L.rho = -L.p0[0] * Math.sin(r) + L.p0[1] * Math.cos(r);
  });
  return { a: AA, b: BB };
}

/* 列/行（以及 ＋列/－列/＋行/－行）只在「逐线」模式下影响结果：
   逐线关着的时候点了也不动（格网判法自己认刀缝），所以直接禁用——
   能按却没用＝用户以为坏了。 */
function syncLineGate() {
  S.gmLine = true;
}

/* 逐线模式的「增删线」：不依赖认线准不准。
   加线插在**最宽的那段**中间（间距不等时这才合理），删线删离框中心最近的那根。
   这样即便自动认线少认/多认一根，用户点两下就能修好，不用退回去填行列。 */
function lineNormalKey(L) {
  const a = L.ang * Math.PI / 180;
  const mx = (L.p0[0] + L.p1[0]) / 2, my = (L.p0[1] + L.p1[1]) / 2;
  return -mx * Math.sin(a) + my * Math.cos(a);
}
/* 没有线的时候先搭一套：＋/－ 按钮、拖线都得有东西可操作。
   以前认线失败 → S.gmLines 是 null → 点＋列直接 return，看着就是“按钮没反应”。 */
function ensureLines(cols, rows) {
  if (S.gmLines && S.gmLines.a && S.gmLines.a.length >= 2) return true;
  const bb = (S.rois && S.rois[0] && S.rois[0].box)
          || (S.lastGm && S.lastGm.box) || (S.gm && S.gm.box);
  if (!bb) return false;
  const nc = cols || (S.gm && S.gm.cols) || 10;
  const nr = rows || (S.gm && S.gm.rows) || 10;
  const ang = (S.gm && typeof S.gm.angle === 'number') ? S.gm.angle : (+($('#gmAng') ? $('#gmAng').value : 0) || 0);
  const L = gmLinesFromLattice({ box: bb, cols: nc, rows: nr, angle: ang });
  if (!L) return false;
  S.gmLines = L; S.gmLinesManual = true; S.gmLinesSig = gmRoiSig();
  gmLinesSpanAll();
  return true;
}

/* 框的位置以「线本身的范围」为准：服务端回的 box 是整张工作图，
   拿它来插线会把线插到图边上（实测点＋列直接抛 undefined）。 */
function gmBoxFromLines() {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  if (!S.gmLines) return null;
  for (const fam of ['a', 'b']) {
    for (const L of S.gmLines[fam] || []) {
      for (const q of [L.p0, L.p1]) {
        x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]);
        y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
      }
    }
  }
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
}

/* 线的三个把手：两个「与选区框的交点」（p0/p1）＋一个中心点（线上离框中心最近的点）。
   端点钉在框边上有个大好处：拖一头、另一头不动，转完仍然贯穿整个选区——
   用户担心的「线变长变短导致不密封」在这里不存在（格子本来就是按无限线的交点围的）。 */
function gmLineSpan(L, bx) {
  bx = bx || gmBoxFromLines() || (S.rois && S.rois[0] && S.rois[0].box);
  const a = L.ang * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
  const cx = bx ? (bx[0] + bx[2]) / 2 : S.w / 2, cy = bx ? (bx[1] + bx[3]) / 2 : S.h / 2;
  const nx = -Math.sin(a), ny = Math.cos(a);
  const rho = (L.rho != null) ? L.rho : (-cx * Math.sin(a) + cy * Math.cos(a));
  const off = rho - (-cx * Math.sin(a) + cy * Math.cos(a));
  const fx = cx + nx * off, fy = cy + ny * off;          // 中心点（垂足）
  if (!bx) { const t = 400; return [[fx - dx * t, fy - dy * t], [fx + dx * t, fy + dy * t], [fx, fy]]; }
  let tmin = -1e9, tmax = 1e9;
  const lim = (pp, dd, lo, hi) => {
    if (Math.abs(dd) < 1e-9) return;
    let t1 = (lo - pp) / dd, t2 = (hi - pp) / dd;
    if (t1 > t2) { const z = t1; t1 = t2; t2 = z; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
  };
  lim(fx, dx, bx[0], bx[2]); lim(fy, dy, bx[1], bx[3]);
  if (!(tmax > tmin)) { const t = 200; return [[fx - dx * t, fy - dy * t], [fx + dx * t, fy + dy * t], [fx, fy]]; }
  return [[fx + dx * tmin, fy + dy * tmin], [fx + dx * tmax, fy + dy * tmax], [fx, fy]];
}

/* 把所有线重新按选区框铺一遍（只改端点显示，不改 ang/rho → 不影响任何数字） */
function gmLinesSpanAll() {
  if (!S.gmLines) return;
  for (const fam of ['a', 'b']) {
    for (const L of (S.gmLines[fam] || [])) {
      const sp = gmLineSpan(L);
      L.p0 = sp[0]; L.p1 = sp[1]; L._ctr = sp[2];
    }
  }
}

/* 对缝：给每根线打 edge 标记，服务端会把每根各自挪到附近最强的刀缝上。
   这是「随便框一下」也能用的关键——线数由你（或拆线）定，位置交给缝。 */
function lineSnapAll(silent) {
  if (!ensureLines()) { if (!silent) setStatus(T('先在图上框一个选区', 'Frame a region first')); return; }
  for (const fam of ['a', 'b']) for (const L of (S.gmLines[fam] || [])) L.edge = true;
  S.gmLinesManual = true;
  if (!silent) setStatus(T('把每根线吸到最近的刀缝…', 'Snapping lines to the nearest seams…'));
  runModelGrid();
}

function lineInsert(fam) {
  if (!ensureLines()) { setStatus(T('先在图上框一个选区', 'Frame a region first')); return; }
  const arr = S.gmLines && S.gmLines[fam];
  if (!arr || arr.length < 2) return;
  S.gmLinesManual = true;
  const box = gmBoxFromLines(), axis = fam === 'a' ? 'x' : 'y';
  if (!box) return;
  const keyed = arr.map(L => ({ L, k: lineNormalKey(L) })).sort((u, v) => u.k - v.k);
  let best = -1, gap = -1;
  for (let i = 1; i < keyed.length; i++) {
    const d = keyed[i].k - keyed[i - 1].k;
    if (d > gap) { gap = d; best = i; }
  }
  if (best <= 0) return;
  const A = keyed[best - 1].L, B = keyed[best].L;
  const mid = { ang: (A.ang + B.ang) / 2 };
  const t = (keyed[best - 1].k + keyed[best].k) / 2;
  const mk = (p0, p1, ang, rho) => ({ ang, rho, p0, p1 });
  const a = mid.ang * Math.PI / 180;
  let NL;
  if (axis === 'x') {
    const x = (A.p0[0] + B.p0[0]) / 2;
    const p0 = [x, box[1] - 30], p1 = [x, box[3] + 30];
    NL = mk(p0, p1, mid.ang, -p0[0] * Math.sin(a) + p0[1] * Math.cos(a));
  } else {
    const y = (A.p0[1] + B.p0[1]) / 2;
    const p0 = [box[0] - 30, y], p1 = [box[2] + 30, y];
    NL = mk(p0, p1, mid.ang, -p0[0] * Math.sin(a) + p0[1] * Math.cos(a));
  }
  // 新线的位置只是「最宽那段的中间」，未必有真缝。打 edge 标记让服务端把它吸到 ±0.4 格距内
  // 最强的脊线上（就是边界线在用的那段逻辑）；added 标记让「－列」优先撤掉刚加的这根。
  NL.edge = true; NL.added = true;
  arr.push(NL);
  arr.sort((u, v) => u.rho - v.rho);
  setStatus(T('已插入一根线（会吸到最近的刀缝上）', 'Line inserted (snapped to the nearest seam)'));
  runModelGrid();
}
function lineDelete(fam) {
  if (!ensureLines()) { setStatus(T('先在图上框一个选区', 'Frame a region first')); return; }
  const arr = S.gmLines && S.gmLines[fam];
  if (!arr || arr.length <= 2) {
    setStatus(T('只剩 2 根了，再删就围不出格子', 'Only 2 lines left — cannot remove more'));
    return;
  }
  S.gmLinesManual = true;
  const box = gmBoxFromLines();
  if (!box) return;
  // 优先撤「刚用＋加进来的」那根（从后往前找），否则才撤最靠选区中心的：
  // 以前一律撤中心那根 → 连按几次就把真缝一根根删掉，用户看到的是“行开始消失了”。
  let bi = -1;
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i].added) { bi = i; break; }
  if (bi < 0) {
    const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
    let bd = Infinity;
    arr.forEach((L, i) => {
      const d = Math.hypot((L.p0[0] + L.p1[0]) / 2 - cx, (L.p0[1] + L.p1[1]) / 2 - cy);
      if (d < bd) { bd = d; bi = i; }
    });
  }
  arr.splice(bi, 1);
  arr.sort((u, v) => u.rho - v.rho);                  // 与服务端回传顺序对齐
  setStatus(T('删掉一根，还剩 ' + arr.length + ' 根', arr.length + ' lines left'));
  runModelGrid();
}
if ($('#btnLineAuto')) $('#btnLineAuto').onclick = async () => {
  S.gmAngManual = false;
  S.gmLines = null; S.gmLinesManual = false; S.gmLinesSig = '';
  setStatus(T('正在认线…', 'Detecting cuts…'));
  await runModelGrid();
};
if ($('#btnLineSnap')) $('#btnLineSnap').onclick = () => lineSnapAll(false);
if ($('#btnLineAddX')) $('#btnLineAddX').onclick = () => lineInsert('a');
if ($('#btnLineDelX')) $('#btnLineDelX').onclick = () => lineDelete('a');
if ($('#btnLineAddY')) $('#btnLineAddY').onclick = () => lineInsert('b');
if ($('#btnLineDelY')) $('#btnLineDelY').onclick = () => lineDelete('b');

$('#rngLine').oninput = e => setLine(e.target.value);
$('#numLine').onchange = e => setLine(e.target.value);

/* 样本角色 */
$('#btnClearRoi').onclick = clearAllRois;
$('#sCoat').onclick = () => setSampleRole('coat');
$('#sSub').onclick = () => setSampleRole('sub');
/* 删除靠样本行右侧的 × 或 Delete 键，不再单独放一个「删除」按钮 */

/* 量尺：设完必须在这里给出反馈（数值框在「吸色」页，用户看不见） */
function applyLineFromRuler(px, wFull, wHalf) {
  const v = Math.round(px) + 1;
  setLine(v);
  const chain = (wHalf && wHalf < px - 0.6)
    ? T(`量到的半高宽 ${fmt(wHalf, 1)} px 只是缝心，加上两侧发虚的边缘，基线全宽 ${fmt(wFull, 1)} px`,
        `the half-max width ${fmt(wHalf, 1)} px is only the centre; with the soft edges the full width is ${fmt(wFull, 1)} px`)
    : T(`基线全宽 ${fmt(wFull, 1)} px`, `full width ${fmt(wFull, 1)} px`);
  let msg = T(`已把「刀缝阈值」设为 ${S.line} px＝${chain}，再 +1 取整。\n` +
            `（k 的单位是分析图像素，值越大删得越狠；结果已重算，在「结果」栏看。）`,
            `Cut threshold set to ${S.line} px = ${chain}, +1 rounded.\n` +
            `(k is in analysis-image pixels; larger removes more. The result was recomputed — see the result box.)`);
  if (v > 14) {
    msg = T(`⚠️ ${chain} 比常见刀缝（2~10 px）宽得多，多半量到了格子内部或成片脱落。\n` +
          `已按 ${S.line} px 设置（可能把真实脱落一起删掉），建议换一条细缝重测。`,
          `⚠️ ${chain} is much wider than a normal cut (2–10 px) — you probably measured inside a square or across a flake.\n` +
          `Set to ${S.line} px anyway (it may erase real removal); measure a thin cut instead.`);
  }
  setStatus(msg);
}
$('#rUse').onclick = () => {
  if (!S.rulerLast) {
    setStatus(T('还没有测量记录：先在图上量一条刀缝',
      'Nothing measured yet: measure a cut first'));
    return;
  }
  const full = S.rulerLast.full_analysis || S.rulerLast.width_analysis;
  markLineSrc('ruler');
  applyLineFromRuler(full, full, S.rulerLast.width_analysis);
};
$('#rMean').onclick = () => {
  if (!S.rulerHist.length && !S.rulerFull.length) {
    setStatus(T('还没有可靠的测量记录：先量 1~2 条刀缝', 'No reliable measurements yet: measure one or two cuts first'));
    return;
  }
  const arr = S.rulerFull.length ? S.rulerFull : S.rulerHist.map(v => v * 1.8);
  const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
  markLineSrc('ruler');
  applyLineFromRuler(avg, avg);
};
/* 标尺标定：长度输入 / 快捷按钮 / 量刀缝开关 */
const unconfirmCalib = () => {
  if (!S.calib) return;
  S.calib = null;
  setCalibBtn(false);
};
if ($('#calibLen')) {
  // 原生箭头每次都按 step 取整（1.3 → 2），这里自己接管：从当前值 ±1，且保留 1 位小数
  let prevLen = parseFloat($('#calibLen').value);   // 输入框默认就是 1，直接拿它当起点
  if (!isFinite(prevLen)) prevLen = null;
  $('#calibLen').addEventListener('input', e => {
    const el = $('#calibLen');
    if (e.inputType == null && prevLen != null) {     // null = 原生 spinner/方向键，不是打字
      const cur = parseFloat(el.value);
      if (isFinite(cur)) {
        const v = prevLen + (cur > prevLen ? 1 : -1);
        el.value = Math.max(0, v).toFixed(1);
      }
    }
    prevLen = parseFloat(el.value);
    unconfirmCalib(); renderCalib();
  });
  $('#calibLen').addEventListener('change', () => {
    const el = $('#calibLen');
    const v = parseFloat(el.value);
    if (isFinite(v) && v > 0) el.value = v.toFixed(1);
    unconfirmCalib(); renderCalib();
  });
}
if ($('#calibUnit')) {
  // 改单位只改显示口径（px/mm 不变），别 unconfirmCalib，否则等于把标定丢了
  ['input', 'change'].forEach(ev =>
    $('#calibUnit').addEventListener(ev, () => renderCalib()));
}
if ($('#calibOk')) $('#calibOk').onclick = confirmCalib;
renderCalib();                      // 打开就是 1 cm = — px
if ($('#chkGroove')) $('#chkGroove').onchange = e => { S.grooveMode = e.target.checked; };
$('#rClear').onclick = () => {
  S.rulerHist = []; S.rulerLast = null; S.rulerDone = null; S.rulerSeg = null;
  S.calib = null; S.calibLast = null; S.calibMarks = null;
  S.calibPts = []; S.calibGeo = null; S.grooveLab = null;
  setCalibBtn(false);
  renderCalib();
  draw();
};

/* 分辨率 */
$('#selRes').onchange = e => changeRes(e.target.value);

/* 选区旋转 */
function setRoiAngle(v) {
  if (S.sel < 0 || !S.rois[S.sel]) return;
  S.rois[S.sel].ang = Math.round(+v * 10) / 10;
  syncRoiAngle(); refreshRoiList(); draw();
  if (S.exmode === 'grid') scheduleGm(); else debouncedAnalyze();
}
/* 拖拽上传 */
['dragenter', 'dragover'].forEach(ev => wrap.addEventListener(ev, e => {
  e.preventDefault(); $('#drop').classList.add('hover');
}));
['dragleave', 'drop'].forEach(ev => wrap.addEventListener(ev, e => {
  e.preventDefault();
  if (ev === 'drop' || e.target === wrap) $('#drop').classList.remove('hover');
}));
wrap.addEventListener('drop', e => {
  e.preventDefault();
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) upload(f);
});

/* ---------------- 界面模式：简单 / 专业 ----------------
   只切显示。控件的 id、默认值、事件绑定、payload() 与后端请求全部不动；
   简单模式把「半自动开 / 明细关 / 不画块」临时写进内存，切回专业时按
   localStorage 里用户自己的偏好恢复，不会把专业设置写坏。 */
function uiIsBasic() { return document.body.classList.contains('ui-basic'); }
function blocksPrefOn() { try { return localStorage.getItem('baige.showBlocks') !== '0'; } catch (_) { return true; } }

/* 简单模式没有「刀缝宽度」这个概念可调时，把生效值变成一行读数 */
function renderBasicAuto() {
  const el = $('#basicAuto'); if (!el) return;
  if (!uiIsBasic()) { el.textContent = ''; return; }
  const MO = { auto_blk: T('按块数回落', 'by block count'),
               width: T('按露底分布', 'by bare-area width'),
               grid: T('按标准百格', 'standard grid') };
  const srcEl = $('#lineSrc');
  const src = (srcEl && srcEl.textContent || '').trim();
  el.textContent = T('自动：', 'Auto: ') + (MO[S.exmode] || S.exmode)
    + '　·　' + T('刀缝宽度 ', 'cut width ') + S.line + ' px' + (src ? ' ' + src : '')
    + '　·　' + T('容差 ', 'tolerance ') + S.tol + (S.autoTol ? T('（自动）', ' (auto)') : '')
    + '　·　' + T('纯度 ', 'purity ') + (Math.round(S.purity * 100) / 100).toFixed(2);
}

/* 结果栏空态那句：简单模式只讲两步，专业模式保留原来的四段流程 */
function renderResultPlaceholder() {
  const el = $('#result'); if (!el) return;
  if (S.total || S.gm || (S.lines && S.lines.length)) return;   // 已经有结果/诊断：别覆盖
  el.textContent = uiIsBasic()
    ? T('打开图片 → 在图上拖出划格区 → 出结果', 'Open image → drag a region on the photo → result appears')
    : T('打开图片 → 吸两个颜色 → 框出划格区 → 计算', 'Open image → sample two colours → frame the cross-hatch area → calculate');
  el.style.display = '';          // 换图/清空后这句要能看见（有结果时 renderResult 会自己收起）
}

function applyUiMode(m) {
  const basic = m !== 'pro';
  document.body.classList.toggle('ui-basic', basic);
  // 简单模式没有取色入口：切档时若画布还停在 pick，拉回框选
  if (S.mode === 'pick') {
    const tb = $$('.tabs button').find(x => x.dataset.tab === 'roi');
    if (tb) tb.click();
  }
  $$('#uiModeSw button').forEach(b => b.classList.toggle('on', b.dataset.uimode === (basic ? 'basic' : 'pro')));
  if (basic) {
    // 简单模式：蚂蚁线（脱落块轮廓）默认开——它是“哪里被判成脱落”最直观的一层，
    // 比任何数字都好读；块号与排除操作仍然不给（drawBlocks/toggleBlock 里另有两道闸门）。
    S.semi = true; S.detail = false; S.blocksOn = true;
    // 画布默认按框选操作：从「量尺/吸色」切进简单模式时回到框选页，
    // 页签即画布模式，框选激活时不可能误触发量刀缝。
    const b0 = $$('.tabs button').find(x => x.dataset.tab === 'roi');
    if (b0 && !b0.classList.contains('on')) b0.click();
  } else {
    S.semi = prefGet('semi', true);
    S.detail = prefGet('detail', false);
    S.blocksOn = blocksPrefOn();
  }
  if ($('#chkSemi')) $('#chkSemi').checked = S.semi;
  if ($('#chkDetail')) $('#chkDetail').checked = S.detail;
  if ($('#chkBlocks')) $('#chkBlocks').checked = S.blocksOn;
  try { syncSampleUI(); } catch (_) {}     // 空态文案按档位分（简单模式不教"点图上颜色"）
  try { renderResultPlaceholder(); } catch (_) {}
  try { renderBlocks(); } catch (_) {}
  try { renderResult(); } catch (_) {}
  try { renderBasicAuto(); } catch (_) {}
  try { draw(); } catch (_) {}
  try { demoSync(); } catch (_) {}          // 简单模式：没框时继续教“拖框”；专业模式自动收
  try { if (!S.busy && !S.total && !S.gm) idleHint(); } catch (_) {}
  try { localStorage.setItem('baige.uiMode', basic ? 'basic' : 'pro'); } catch (_) {}
}
$$('#uiModeSw button').forEach(b => {
  b.onclick = e => { e.preventDefault(); applyUiMode(b.dataset.uimode); };
});
/* 简单模式的三步提示：× 关掉后记住（跟量尺/块确认的用法说明同一套做法） */
(function bindBasicGuide() {
  const box = $('#guideBasic'), btn = $('#guideBasicX');
  let off = false;
  try { off = localStorage.getItem('baige.guide.basic') === '1'; } catch (_) {}
  if (box && off) box.classList.add('hide');
  if (btn) btn.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    if (box) box.classList.add('hide');
    try { localStorage.setItem('baige.guide.basic', '1'); } catch (_) {}
  };
})();

/* ---------------- 框选示范动画（自带百格样板，不需要先导入图片） ----------------
   简单模式不教“点颜色”（颜色由半自动自动取），用户只要在图上拖一个框。
   这里用和吸色/块确认同一块合成样板，演一件事：按住 → 拖出框 → 松手判读 → 右键删框。
   只画在独立覆盖层 #cvDemo（pointer-events:none），不碰 S.rois / payload() / 任何计算。 */
const DEMO_CYCLE = 9800;
const demoCv = $('#cvDemo');
const demoG = demoCv ? demoCv.getContext('2d') : null;
let demoRaf = 0, demoT0 = 0, demoOn = false, demoOnce = false, demoDismissed = false;
try { demoDismissed = localStorage.getItem('baige.demo.basic') === '1'; } catch (_) {}

function demoWanted(force) {
  if (!demoG) return false;
  if (force) return true;                     // 手动点「看示范」：没导入图也能放
  if (!uiIsBasic() || !S.img) return false;   // 自动播放：有图、简单模式
  if (S.rois.length || demoDismissed) return false;
  return true;
}
function demoStart(force) {
  if (!demoWanted(force)) { demoStop(); return; }
  if (typeof rdStop === 'function') { rdStop(); pkStop(); blkStop(); }
  demoOn = true;
  const tip = $('#demoTip'); if (tip) tip.classList.add('on');
  demoCv.classList.add('on');
  document.body.classList.add('tut-open');   // 手机：和别的示范一样先收侧栏
  if (!demoRaf) { demoT0 = performance.now(); demoRaf = requestAnimationFrame(demoFrame); }
}
function demoPlayOnce() {
  demoOnce = demoDismissed;             // 用户关过这类提示：只放一遍，不恢复常驻
  demoStart(true);
}
function demoStop() {
  demoOn = false; demoOnce = false;
  if (demoRaf) { cancelAnimationFrame(demoRaf); demoRaf = 0; }
  if (demoCv) demoCv.classList.remove('on');
  if (demoG) { demoG.setTransform(1, 0, 0, 1, 0, 0); demoG.clearRect(0, 0, demoCv.width, demoCv.height); }
  const tip = $('#demoTip'); if (tip) tip.classList.remove('on');
  document.body.classList.remove('tut-open');
}
function demoSync() { demoStart(false); }
function demoResumeSoon() {
  setTimeout(() => { if (!S.drag) demoStart(false); }, 1400);
}
function demoRoundRect(g, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.lineTo(x + w - rr, y); g.quadraticCurveTo(x + w, y, x + w, y + rr);
  g.lineTo(x + w, y + h - rr); g.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  g.lineTo(x + rr, y + h); g.quadraticCurveTo(x, y + h, x, y + h - rr);
  g.lineTo(x, y + rr); g.quadraticCurveTo(x, y, x + rr, y);
  g.closePath();
}
function demoFrame(now) {
  demoRaf = 0;
  if (!demoOn || !demoG) return;
  const W = Math.max(1, S.cw), H = Math.max(1, S.ch), dpr = S.dpr || 1;
  if (demoCv.width !== Math.round(W * dpr) || demoCv.height !== Math.round(H * dpr)) {
    demoCv.width = Math.round(W * dpr); demoCv.height = Math.round(H * dpr);
    demoCv.style.width = W + 'px'; demoCv.style.height = H + 'px';
  }
  const g = demoG;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const t = (now - demoT0) % DEMO_CYCLE;
  const fade = Math.min(1, t / 260) * (t > DEMO_CYCLE - 620 ? Math.max(0, (DEMO_CYCLE - t) / 620) : 1);
  g.fillStyle = 'rgba(6,8,12,0.62)'; g.fillRect(0, 0, W, H);
  const L = rdLayout(W < 560 || H < 520);
  const f = Math.max(0.42, Math.min(L.narrow ? 1.3 : 1.25, (W - 18) / L.W, (H - 18) / L.H));
  const ox = (W - L.W * f) / 2, oy = (H - L.H * f) / 2;
  g.save(); g.translate(ox, oy); g.scale(f, f); g.globalAlpha = fade;
  demoDraw(g, t, L);
  g.restore();
  if (demoOnce && t > DEMO_CYCLE - 700) { demoStop(); return; }
  demoRaf = requestAnimationFrame(demoFrame);
}
function demoDraw(g, t, L) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 34; g.shadowOffsetY = 12;
  demoRoundRect(g, 0, 0, L.W, L.H, 16); g.fillStyle = '#11161e'; g.fill();
  g.restore();
  demoRoundRect(g, 0.5, 0.5, L.W - 1, L.H - 1, 16); g.strokeStyle = '#2c3542'; g.lineWidth = 1; g.stroke();

  const cap = t < 2000 ? T('在图上拖一个框，框住整片百格', 'Drag a box around the whole cross-cut')
    : t < 4400 ? T('按住并拖动，把整片百格框进去', 'Press and drag around the whole grid')
    : t < 6000 ? T('松手 → 框内自动判读', 'Release — it reads the box automatically')
    : t < 8000 ? T('长按或右键点框 → 删除选区', 'Long-press or right-click the box → delete')
    : T('删掉可以重新框，一个框算一次', 'Deleted — frame again; one box, one result');
  rdPill(g, cap, L.W / 2, L.narrow ? 24 : 26, L.W - 24, t >= 4400 && t < 8000);

  const side = L.narrow ? 300 : 340;
  const px = L.narrow ? (L.W - side) / 2 : 22;
  const py = L.narrow ? 44 : 56;
  const photo = ccSample(g, px, py, side, side);

  const ax = photo.x + 10, ay = photo.y + 10;
  const bx = photo.x + photo.w - 10, by = photo.y + photo.h - 10;
  const ccx = (ax + bx) / 2, ccy = (ay + by) / 2;

  // 0–2.0 开场；2.0–4.4 拖；4.4–6.0 停住（判读）；6.0–7.0 光标进框；7.0–8.0 右键；
  // 8.0–9.0 框淡出
  let k = 0, alpha = 1;
  if (t >= 2000 && t < 4400) k = (t - 2000) / 2400;
  else if (t >= 4400 && t < 8000) k = 1;
  if (t >= 8000 && t < 9000) alpha = 1 - (t - 8000) / 1000;
  if (t >= 9000) { k = 0; alpha = 0; }
  k = k * k * (3 - 2 * k);

  if (k > 0.004 && alpha > 0.01) {
    const cornerX = ax + (bx - ax) * k, cornerY = ay + (by - ay) * k;
    const rw = Math.max(2, cornerX - ax), rh = Math.max(2, cornerY - ay);
    g.save();
    g.globalAlpha *= alpha;
    demoRoundRect(g, ax, ay, rw, rh, 4);
    g.fillStyle = 'rgba(78,161,255,.10)'; g.fill();
    ccAnts(g, ax, ay, rw, rh, t);
    // 尺寸小字贴在框内右下
    if (k > 0.35) {
      const s = Math.round(rw) + ' × ' + Math.round(rh);
      g.font = '600 10px system-ui,sans-serif';
      g.fillStyle = 'rgba(255,255,255,.72)'; g.textAlign = 'right'; g.textBaseline = 'bottom';
      g.fillText(s, ax + rw - 6, ay + rh - 5);
    }
    g.restore();
  }

  // 判读完成的小绿标（贴在框右上）
  if (t >= 4400 && t < 6000 && alpha > 0.5) {
    const done = T('✓ 框内已判读', '✓ Box read');
    g.font = '600 12px system-ui,sans-serif';
    const w = g.measureText(done).width + 22, h = 26;
    let dx = bx - w, dy = by + 10;
    demoRoundRect(g, dx, dy, w, h, 7);
    g.fillStyle = 'rgba(14,32,20,.94)'; g.fill();
    g.strokeStyle = 'rgba(63,185,80,.65)'; g.lineWidth = 1; g.stroke();
    g.fillStyle = '#7ee787'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(done, dx + 11, dy + h / 2 + 0.5);
  }

  // 右侧 / 下方：三步清单，当前步高亮
  const cur = t < 4400 ? 0 : t < 6000 ? 1 : t < 8000 ? 2 : 1;
  const steps = [
    T('按住拖出一个框', 'Press and drag a box'),
    T('松手 → 自动判读', 'Release → auto result'),
    T('右键 / 长按 → 删除', 'Right-click / long-press → delete'),
  ];
  const sx = L.narrow ? px : px + side + 22;
  const sy = L.narrow ? py + side + 18 : py + 6;
  steps.forEach((txt, i) => {
    const y = sy + i * (L.narrow ? 24 : 30);
    const act = i === cur;
    g.beginPath(); g.arc(sx + 7, y + 9, 4.6, 0, Math.PI * 2);
    g.fillStyle = act ? '#4ea1ff' : 'rgba(255,255,255,.16)'; g.fill();
    g.fillStyle = act ? '#dbe8ff' : '#77808f';
    g.font = (act ? '600 ' : '') + (L.narrow ? 11.5 : 12.5) + 'px system-ui,"PingFang SC",sans-serif';
    g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(txt, sx + 20, y + 9.5);
  });

  // 右键/长按：两圈扩散
  if (t >= 7000 && t < 8000) {
    const u = Math.min(1, (t - 7000) / 900);
    [0, 0.18].forEach(d => {
      const uu = Math.max(0, Math.min(1, u - d));
      if (uu <= 0) return;
      g.beginPath(); g.arc(ccx, ccy, 10 + uu * 40, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(255,120,120,' + (0.75 * (1 - uu)).toFixed(3) + ')';
      g.lineWidth = 2; g.stroke();
    });
    // 「× 删除选区」小条
    const chip = T('× 删除选区', '× Delete region');
    g.font = '600 12px system-ui,"PingFang SC",sans-serif';
    const cw = g.measureText(chip).width + 20, chh = 26;
    let mx = ccx + 18, my = ccy - 46;
    if (mx + cw > L.W - 8) mx = ccx - cw - 16;
    if (my < 8) my = ccy + 22;
    demoRoundRect(g, mx, my, cw, chh, 7);
    g.fillStyle = 'rgba(28,16,18,.94)'; g.fill();
    g.strokeStyle = 'rgba(255,120,120,.6)'; g.lineWidth = 1; g.stroke();
    g.fillStyle = '#ffb4b4'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(chip, mx + 10, my + chh / 2 + 0.5);
  }

  // 光标
  const ca = Math.min(1, Math.max(0, (t - 380) / 260));
  if (ca > 0.01) {
    let cx, cy;
    if (t < 2000) { cx = px + side * 0.86; cy = py + side * 0.9; }
    else if (t < 4400) {
      const u = rdEase((t - 2000) / 2400);
      cx = ax + (bx - ax) * u; cy = ay + (by - ay) * u;
    } else if (t < 7000) {
      const u = rdEase((t - 6000) / 800);
      cx = bx + (ccx - bx) * u; cy = by + (ccy - by) * u;
    } else { cx = ccx; cy = ccy; }
    const press = (t >= 6900 && t < 7000) || (t >= 2000 && t < 2100) || (t >= 4300 && t < 4400);
    g.save(); g.globalAlpha *= ca;
    g.translate(cx, cy);
    if (press) g.scale(0.86, 0.86);
    g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2);
    g.fillStyle = 'rgba(78,161,255,' + (press ? 0.28 : 0.16) + ')'; g.fill();
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(0, 17); g.lineTo(4.2, 13.4); g.lineTo(7.8, 20.6);
    g.lineTo(10.8, 19.2); g.lineTo(7.4, 12.2); g.lineTo(13, 11.8); g.closePath();
    g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.3; g.strokeStyle = 'rgba(10,14,20,.85)'; g.stroke();
    g.restore();
  }
}

(function bindDemo() {
  const x = $('#demoTipX');
  if (x) x.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    demoDismissed = true;
    try { localStorage.setItem('baige.demo.basic', '1'); } catch (_) {}
    demoStop();
  };
  const again = $('#btnDemo');
  if (again) again.onclick = e => { e.preventDefault(); demoPlayOnce(); };
  const again2 = $('#btnDemoAgain');
  if (again2) again2.onclick = e => { e.preventDefault(); demoPlayOnce(); };
  document.addEventListener('keydown', e => {
    if (demoOn && (e.key === 'Escape' || e.key === 'Esc')) { e.preventDefault(); demoStop(); }
  });
})();

/* ---------------- 标尺标定示范（手动触发，循环播放） ----------------
   完整演示：对刻度线点 4 下（每条线两端）→ 填实际长度 → 按「确定」。
   全部画在 #cvRuleDemo 覆盖层上，不读也不写 S.calib / S.calibPts，不模拟真实点击。
   跟框选示范同一套风格：顶部一个提示气泡（#rdemoTip，带 ×）+ 画布上一个步骤气泡；
   循环播放，只有 × / Esc 才关。
   版式两套：宽屏横版 780×440；窄屏竖版 360×460（手机屏幕窄，横版字号会小到看不清）。 */
let rdRaf = 0, rdT0 = 0, rdOn = false;
const RD_CLICKS = [2500, 3000, 3800, 4300];    // 四次点击时刻（ms）；开场那句先停 2.2 s
const RD_CYCLE = 10200;                          // 一轮的时长，循环播放
const rdCv = $('#cvRuleDemo');
const rdG = rdCv ? rdCv.getContext('2d') : null;

function rdEase(u) { u = Math.max(0, Math.min(1, u)); return u * u * (3 - 2 * u); }
function rdUnit() { const u = $('#calibUnit'); return (u && u.value === 'mm') ? 'mm' : 'cm'; }
function rdLayout(narrow) {
  if (narrow) return {
    W: 360, H: 460, narrow: true,
    rx: 20, rw: 320, ry: 108, rh: 76, cm: 32,
    labelX: 20, inX: 96, inW: 60, unitX: 162, unitW: 46, btnX: 214, btnW: 112,
    fy: 258, fh: 34,
  };
  return {
    W: 780, H: 440, narrow: false,
    rx: 40, rw: 700, ry: 112, rh: 86, cm: 70,
    labelX: 40, inX: 150, inW: 80, unitX: 238, unitW: 64, btnX: 320, btnW: 110,
    fy: 322, fh: 36,
  };
}
function rdStart() {
  if (!rdG || rdOn) return;
  pkStop(); blkStop(); demoStop();
  rdOn = true;
  rdCv.classList.add('on');
  const tip = $('#rdemoTip'); if (tip) tip.classList.add('on');
  document.body.classList.add('tut-open');   // 手机上先把参数面板收起来，给示范腾地方
  rdT0 = performance.now();
  rdRaf = requestAnimationFrame(rdFrame);
}
function rdStop() {
  rdOn = false;
  if (rdRaf) { cancelAnimationFrame(rdRaf); rdRaf = 0; }
  if (rdCv) rdCv.classList.remove('on');
  if (rdG) { rdG.setTransform(1, 0, 0, 1, 0, 0); rdG.clearRect(0, 0, rdCv.width, rdCv.height); }
  const tip = $('#rdemoTip'); if (tip) tip.classList.remove('on');
  document.body.classList.remove('tut-open');
}
/* 光标轨迹：到达时刻略早于点击时刻；点完第 4 下直接去输入框（不再绕到旁边） */
function rdCursorAt(L, t) {
  const AX = L.rx + L.cm, BX = L.rx + L.cm * 6;
  const inC = [L.inX + L.inW / 2, L.fy + L.fh / 2];
  const btnC = [L.btnX + L.btnW / 2, L.fy + L.fh / 2];
  const stops = [
    [0, L.W * 0.34, L.H * 0.30], [2400, AX, L.ry + 3], [2900, AX, L.ry + 27],
    [3700, BX, L.ry + 3], [4200, BX, L.ry + 27],
    [4900, inC[0], inC[1]], [6100, inC[0], inC[1]], [6600, btnC[0], btnC[1]], [RD_CYCLE, btnC[0], btnC[1]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (t <= b[0]) {
      const u = rdEase((t - a[0]) / Math.max(1, b[0] - a[0]));
      return { x: a[1] + (b[1] - a[1]) * u, y: a[2] + (b[2] - a[2]) * u };
    }
  }
  const l = stops[stops.length - 1];
  return { x: l[1], y: l[2] };
}
function rdCaption(t) {
  if (t < 2200) return T('拍照片时，把钢尺压在样品旁边一起拍进去',
    'When you take the photo, put a steel ruler next to the sample');
  if (t < 3500) return T('① 点第一条刻度线的两端', '① Click both ends of the first graduation line');
  if (t < 4400) return T('② 再点另一条刻度线的两端（如 1 cm、6 cm）',
    '② Click both ends of a second line (say 1 cm and 6 cm)');
  if (t < 6000) return T('③ 填上两条刻度之间的实际长度', '③ Enter the real distance between the two lines');
  if (t < 6900) return T('④ 点「确定」，标定完成', '④ Press “Confirm” — calibration done');
  return T('✓ 标定完成：量刀缝就会换算成毫米', '✓ Calibrated: seam widths become millimetres');
}
function rdFrame(now) {
  rdRaf = 0;
  if (!rdOn || !rdG) return;
  const W = Math.max(1, S.cw), H = Math.max(1, S.ch), dpr = S.dpr || 1;
  if (rdCv.width !== Math.round(W * dpr) || rdCv.height !== Math.round(H * dpr)) {
    rdCv.width = Math.round(W * dpr); rdCv.height = Math.round(H * dpr);
    rdCv.style.width = W + 'px'; rdCv.style.height = H + 'px';
  }
  const g = rdG;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const el = now - rdT0;
  const t = el % RD_CYCLE;                      // 循环：每轮开头重新演
  const fade = Math.min(1, t / 260) * (t > RD_CYCLE - 620 ? Math.max(0, (RD_CYCLE - t) / 620) : 1);
  // 压暗整块画布（循环期间保持不变，避免整屏闪）
  g.fillStyle = 'rgba(6,8,12,0.58)';
  g.fillRect(0, 0, W, H);
  const L = rdLayout(W < 560 || H < 520);
  const f = Math.max(0.42, Math.min(L.narrow ? 1.3 : 1.25, (W - 18) / L.W, (H - 18) / L.H));
  const ox = (W - L.W * f) / 2, oy = (H - L.H * f) / 2;
  g.save();
  g.translate(ox, oy); g.scale(f, f);
  g.globalAlpha = fade;
  rdDraw(g, t, L);
  g.restore();
  rdRaf = requestAnimationFrame(rdFrame);
}
/* 步骤气泡：跟框选示范里那个贴在框上的黑胶囊同一套样子 */
function rdPill(g, text, cx, y, maxW, done) {
  let size = 13;
  g.font = '600 ' + size + 'px system-ui,"PingFang SC","Microsoft YaHei",sans-serif';
  let t = text;
  while (g.measureText(t).width + 22 > maxW && size > 11) {
    size -= 1; g.font = '600 ' + size + 'px system-ui,"PingFang SC","Microsoft YaHei",sans-serif';
  }
  while (g.measureText(t).width + 22 > maxW && t.length > 6) t = t.slice(0, -2) + '…';
  const bw = Math.min(maxW, g.measureText(t).width + 22), bh = 28;
  const x = Math.max(6, cx - bw / 2);
  demoRoundRect(g, x, y, bw, bh, 8);
  g.fillStyle = 'rgba(12,16,22,.9)'; g.fill();
  g.strokeStyle = done ? 'rgba(99,213,138,.65)' : 'rgba(120,170,255,.55)';
  g.lineWidth = 1; g.stroke();
  g.fillStyle = done ? '#8fe6ad' : '#dbe8ff'; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(t, x + 11, y + bh / 2 + 0.5);
}
function rdDraw(g, t, L) {
  const ry = L.ry, rh = L.rh, rx = L.rx, rw = L.rw, cm = L.cm;
  const AX = rx + cm * 1, BX = rx + cm * 6;     // 两条示范刻度线：1 cm / 6 cm
  const unit = rdUnit();
  const done = t >= 6900;

  // 卡片
  g.save();
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 34; g.shadowOffsetY = 12;
  demoRoundRect(g, 0, 0, L.W, L.H, 16); g.fillStyle = '#11161e'; g.fill();
  g.restore();
  demoRoundRect(g, 0.5, 0.5, L.W - 1, L.H - 1, 16); g.strokeStyle = '#2c3542'; g.lineWidth = 1; g.stroke();

  // 步骤气泡：① ② 在尺子上面，③ ④ 在输入行上面
  const cap = rdCaption(t);
  if (t < 4400) rdPill(g, cap, rx + rw / 2, ry - 38, L.W - 24, false);
  else rdPill(g, cap, (L.labelX + L.btnX + L.btnW) / 2, L.fy - 34, L.W - 24, done);

  // 尺子
  const wipe = Math.min(1, Math.max(0, (t - 120) / 420));
  g.save();
  g.beginPath(); g.rect(rx - 6, ry - 14, (rw + 12) * wipe, rh + 28); g.clip();
  demoRoundRect(g, rx, ry, rw, rh, 4); g.fillStyle = '#d8d3c6'; g.fill();
  g.strokeStyle = '#8f8a7c'; g.lineWidth = 1; g.stroke();
  g.strokeStyle = '#3a3a34'; g.lineWidth = 1;
  // 半厘米刻度（窄版只画到这里，1 mm 会糊成一片）
  for (let i = 0; i < 10; i++) {
    const x = Math.round(rx + i * cm + cm / 2) + 0.5;
    g.beginPath(); g.moveTo(x, ry + 1); g.lineTo(x, ry + 1 + (cm >= 60 ? 20 : 16)); g.stroke();
  }
  // 1 mm 小刻度（只有大尺子画）
  if (cm >= 60) {
    for (let i = 0; i <= 100; i++) {
      if (i % 5 === 0) continue;
      const x = Math.round(rx + i * 7) + 0.5;
      if (x > rx + rw) break;
      g.beginPath(); g.moveTo(x, ry + 1); g.lineTo(x, ry + 12); g.stroke();
    }
  }
  // 厘米主刻度
  g.lineWidth = 1.2;
  for (let i = 0; i <= 10; i++) {
    const x = Math.round(rx + i * cm) + 0.5;
    g.beginPath(); g.moveTo(x, ry + 1); g.lineTo(x, ry + 1 + (i % 5 === 0 ? 34 : 30)); g.stroke();
  }
  // cm 数字
  g.fillStyle = '#26261f'; g.textAlign = 'center'; g.textBaseline = 'top';
  g.font = (L.narrow ? 9 : 10) + 'px system-ui,sans-serif';
  for (let i = 0; i <= 10; i++) g.fillText(String(i), rx + i * cm, ry + (L.narrow ? 33 : 36));
  g.restore();

  // 四次点击：只画 4 个点（不画长竖线），落在刻度线的上下两端
  const pts = [[AX, ry + 3], [AX, ry + 27], [BX, ry + 3], [BX, ry + 27]];
  pts.forEach(([x, y], i) => {
    const ct = RD_CLICKS[i];
    if (t < ct) return;
    const e = t - ct;
    if (e < 650) {
      const u = e / 650;
      g.beginPath(); g.arc(x, y, 5 + u * 20, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(78,161,255,' + (0.85 * (1 - u)).toFixed(3) + ')';
      g.lineWidth = 2; g.stroke();
    }
    g.beginPath(); g.arc(x, y, 3.4, 0, Math.PI * 2); g.fillStyle = '#4ea1ff'; g.fill();
    const bx = x + (x > (AX + BX) / 2 ? -14 : 14), by = y;
    g.beginPath(); g.arc(bx, by, 8, 0, Math.PI * 2); g.fillStyle = 'rgba(12,16,22,.92)'; g.fill();
    g.strokeStyle = '#4ea1ff'; g.lineWidth = 1; g.stroke();
    g.fillStyle = '#dbe8ff'; g.font = '700 10px system-ui,sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(i + 1), bx, by + 0.5);
  });

  // 长度括号：第 4 个点之后、光标已经离开尺子时出现
  if (t >= 4500) {
    const a = Math.min(1, (t - 4500) / 220);
    const by = ry + rh + 16;
    g.save(); g.globalAlpha *= a;
    g.strokeStyle = '#8fb6ef'; g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(AX, by - 7); g.lineTo(AX, by); g.lineTo(BX, by); g.lineTo(BX, by - 7);
    g.stroke();
    const lbl = '5 ' + unit;
    g.font = '700 12px system-ui,"PingFang SC",sans-serif';
    const lw = g.measureText(lbl).width + 16;
    demoRoundRect(g, (AX + BX) / 2 - lw / 2, by - 21, lw, 20, 10);
    g.fillStyle = 'rgba(78,161,255,.16)'; g.fill();
    g.strokeStyle = 'rgba(120,170,255,.6)'; g.lineWidth = 1; g.stroke();
    g.fillStyle = '#cfe2ff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(lbl, (AX + BX) / 2, by - 10.5);
    g.restore();
  }

  // 模拟表单：实际长度 [ 5 ] cm [确定]
  const fy = L.fy, fh = L.fh;
  g.textAlign = 'left'; g.textBaseline = 'middle';
  g.font = '12px system-ui,"PingFang SC","Microsoft YaHei",sans-serif';
  g.fillStyle = '#9fb0c8';
  g.fillText(T('这段实际长度', 'Actual length'), L.labelX, fy + fh / 2);
  const inC = L.inX + L.inW / 2;
  demoRoundRect(g, L.inX, fy, L.inW, fh, 8);
  g.fillStyle = '#0b0f15'; g.fill();
  g.strokeStyle = (t >= 4800 && t < 6500) ? '#4ea1ff' : '#39445a';
  g.lineWidth = (t >= 4800 && t < 6500) ? 1.8 : 1; g.stroke();
  const typed = t >= 5200;
  g.font = '600 14px system-ui,sans-serif';
  g.fillStyle = typed ? '#e7eef9' : '#4b5668';
  g.textAlign = 'center';
  g.fillText(typed ? '5' : '—', inC, fy + fh / 2 + 1);
  if (typed && t < 6500 && (Math.floor(t / 480) % 2) === 0) {
    g.fillStyle = '#4ea1ff'; g.fillRect(inC + 7, fy + 9, 1.6, fh - 18);
  }
  // 单位
  const uC = L.unitX + L.unitW / 2;
  demoRoundRect(g, L.unitX, fy, L.unitW, fh, 8);
  g.fillStyle = '#0b0f15'; g.fill(); g.strokeStyle = '#39445a'; g.lineWidth = 1; g.stroke();
  g.fillStyle = '#c8d0dd'; g.font = '12px system-ui,sans-serif'; g.textAlign = 'center';
  g.fillText(unit + '  ▾', uC, fy + fh / 2 + 1);
  // 确定按钮
  const pressed = (t >= 6500 && t < 6630);
  const btnDone = t >= 6630;
  const bC = L.btnX + L.btnW / 2;
  g.save();
  if (pressed) { g.translate(bC, fy + fh / 2); g.scale(0.96, 0.96); g.translate(-bC, -(fy + fh / 2)); }
  demoRoundRect(g, L.btnX, fy, L.btnW, fh, 8);
  g.fillStyle = btnDone ? '#1f7a3d' : '#2563eb'; g.fill();
  if (pressed) { g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 2; g.stroke(); }
  g.fillStyle = '#fff'; g.font = '600 12.5px system-ui,"PingFang SC",sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(btnDone ? T('已确定', 'Confirmed') : T('确定', 'Confirm'), bC, fy + fh / 2 + 0.5);
  g.restore();

  // 光标
  const ca = Math.min(1, Math.max(0, (t - 380) / 260));
  if (ca > 0.01) {
    const p = rdCursorAt(L, t);
    const press = RD_CLICKS.some(ct => t >= ct - 90 && t < ct + 90) || pressed;
    g.save();
    g.globalAlpha *= ca;
    g.translate(p.x, p.y);
    if (press) g.scale(0.86, 0.86);
    g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2);
    g.fillStyle = 'rgba(78,161,255,' + (press ? 0.28 : 0.16) + ')'; g.fill();
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(0, 17); g.lineTo(4.2, 13.4); g.lineTo(7.8, 20.6);
    g.lineTo(10.8, 19.2); g.lineTo(7.4, 12.2); g.lineTo(13, 11.8); g.closePath();
    g.fillStyle = '#fff'; g.fill();
    g.lineWidth = 1.3; g.strokeStyle = 'rgba(10,14,20,.85)'; g.stroke();
    g.restore();
  }
}
(function bindRuleDemo() {
  ['#btnRulerDemo', '#btnRulerDemo2'].forEach(sel => {
    const b = $(sel);
    if (b) b.onclick = e => { e.preventDefault(); rdStart(); };
  });
  const x = $('#rdemoTipX');
  if (x) x.onclick = e => { e.preventDefault(); rdStop(); };
  document.addEventListener('keydown', e => {
    if (rdOn && (e.key === 'Escape' || e.key === 'Esc')) { e.preventDefault(); rdStop(); }
  });
})();

/* ---------------- 合成一块“百格样板”图（吸色 / 块确认示范共用） ----------------
   之前两段示范是抽象色块，用户看不出这是百格。这里改成画一块像照片的样板：
   暗漆 + 微噪点 + 亮银色的刀缝（缝里就是基材），6×6 格，几何完全可控，
   所以“在缝里吸色”“点块号排除”都能对得准。 */
let ccTex = null, ccPattern = null;
const CC_N = 6;                 // 6×6 格（7 条刀缝）

function ccTexture() {
  if (ccTex) return ccTex;
  const c = document.createElement('canvas'); c.width = c.height = 160;
  const x = c.getContext('2d');
  x.fillStyle = '#1a1b20'; x.fillRect(0, 0, 160, 160);
  for (let i = 0; i < 3000; i++) {
    const v = 16 + Math.random() * 30;
    x.fillStyle = 'rgba(' + (v | 0) + ',' + (v | 0) + ',' + ((v + 3) | 0) + ',' + (0.04 + Math.random() * 0.14).toFixed(2) + ')';
    x.fillRect(Math.random() * 160, Math.random() * 160, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
  ccTex = c; return c;
}

/* 画样板：返回每格的边界，方便把点击点/块号对上 */
function ccSample(g, x, y, w, h) {
  g.save();
  demoRoundRect(g, x, y, w, h, 8); g.clip();
  if (!ccPattern) ccPattern = g.createPattern(ccTexture(), 'repeat');
  g.fillStyle = ccPattern || '#1a1b20'; g.fillRect(x, y, w, h);
  // 上亮下暗的环境光
  const lg = g.createLinearGradient(0, y, 0, y + h);
  lg.addColorStop(0, 'rgba(255,255,255,.07)'); lg.addColorStop(.55, 'rgba(0,0,0,0)');
  lg.addColorStop(1, 'rgba(0,0,0,.28)');
  g.fillStyle = lg; g.fillRect(x, y, w, h);

  const cw = w / CC_N, chh = h / CC_N;
  // 刀缝：先暗边再亮缝，像刀切开的沟
  for (let i = 1; i < CC_N; i++) {
    const jx = (i % 2 ? 1.1 : -0.9), jy = (i % 3 ? -0.8 : 1.2);
    const lx = x + i * cw + jx, ly = y + i * chh + jy;
    g.fillStyle = 'rgba(0,0,0,.55)';
    g.fillRect(lx - 2.6, y, 5.2, h);
    g.fillStyle = 'rgba(0,0,0,.55)';
    g.fillRect(x, ly - 2.6, w, 5.2);
    g.fillStyle = '#c9ccd0'; g.fillRect(lx - 1.1, y, 2.2, h);
    g.fillStyle = '#cfd2d6'; g.fillRect(x, ly - 1.1, w, 2.2);
    g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(lx - 0.5, y, 0.9, h);
    g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(x, ly - 0.5, w, 0.9);
  }
  // 一点崩边碎屑（别太整齐）
  [[.22, .18, 3.2], [.63, .41, 2.6], [.78, .77, 3.6], [.35, .72, 2.4]].forEach(([fx, fy, r]) => {
    g.beginPath(); g.arc(x + w * fx, y + h * fy, r, 0, Math.PI * 2);
    g.fillStyle = 'rgba(190,193,198,.55)'; g.fill();
  });
  g.restore();
  demoRoundRect(g, x + .5, y + .5, w - 1, h - 1, 8);
  g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineWidth = 1; g.stroke();
  return { x: x, y: y, w: w, h: h, cw: cw, ch: chh };
}

/* 蚂蚁线框（和真实选区一样会爬） */
function ccAnts(g, x, y, w, h, t, ex) {
  g.save();
  g.setLineDash([7, 5]);
  g.lineDashOffset = -(t / 42) % 12;
  g.lineWidth = 3;
  g.strokeStyle = ex ? 'rgba(110,112,122,.8)' : 'rgba(0,0,0,.72)';
  g.strokeRect(x, y, w, h);
  g.lineDashOffset = -(t / 42) % 12 + 6;
  g.lineWidth = 1.3;
  g.strokeStyle = ex ? 'rgba(200,200,206,.55)' : '#eaf0f8';
  g.strokeRect(x, y, w, h);
  g.restore();
}

/* ---------------- 吸色示范（专业模式，手动触发，循环） ----------------
   点格子里=漆膜，点刀缝里=基材；右侧排成两行色样。
   数字圈只画在点上方的空白处，不再压在刀缝/蚂蚁线上。 */
const pkCv = $('#cvPickDemo');
const pkG = pkCv ? pkCv.getContext('2d') : null;
const PK_CYCLE = 9400;
const PK_CLICKS = [2100, 3600];
let pkRaf = 0, pkT0 = 0, pkOn = false;

function pkStart() {
  if (!pkG || pkOn) return;
  rdStop(); blkStop(); demoStop();          // 同一时间只放一个示范
  pkOn = true; pkCv.classList.add('on');
  const tip = $('#pickTip'); if (tip) tip.classList.add('on');
  document.body.classList.add('tut-open');
  pkT0 = performance.now(); pkRaf = requestAnimationFrame(pkFrame);
}
function pkStop() {
  pkOn = false;
  if (pkRaf) { cancelAnimationFrame(pkRaf); pkRaf = 0; }
  if (pkCv) pkCv.classList.remove('on');
  if (pkG) { pkG.setTransform(1, 0, 0, 1, 0, 0); pkG.clearRect(0, 0, pkCv.width, pkCv.height); }
  const tip = $('#pickTip'); if (tip) tip.classList.remove('on');
  document.body.classList.remove('tut-open');
}
function pkFrame(now) {
  pkRaf = 0;
  if (!pkOn || !pkG) return;
  const W = Math.max(1, S.cw), H = Math.max(1, S.ch), dpr = S.dpr || 1;
  if (pkCv.width !== Math.round(W * dpr) || pkCv.height !== Math.round(H * dpr)) {
    pkCv.width = Math.round(W * dpr); pkCv.height = Math.round(H * dpr);
    pkCv.style.width = W + 'px'; pkCv.style.height = H + 'px';
  }
  const g = pkG;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const t = (now - pkT0) % PK_CYCLE;
  const fade = Math.min(1, t / 260) * (t > PK_CYCLE - 620 ? Math.max(0, (PK_CYCLE - t) / 620) : 1);
  g.fillStyle = 'rgba(6,8,12,0.62)'; g.fillRect(0, 0, W, H);
  const L = rdLayout(W < 560 || H < 520);
  const f = Math.max(0.42, Math.min(L.narrow ? 1.3 : 1.25, (W - 18) / L.W, (H - 18) / L.H));
  const ox = (W - L.W * f) / 2, oy = (H - L.H * f) / 2;
  g.save(); g.translate(ox, oy); g.scale(f, f); g.globalAlpha = fade;
  pkDraw(g, t, L);
  g.restore();
  pkRaf = requestAnimationFrame(pkFrame);
}
/* 步骤小圆：画在点的左上方，避开刀缝 */
function pkDot(g, x, y, n, done) {
  g.beginPath(); g.arc(x, y, 8.5, 0, Math.PI * 2);
  g.fillStyle = done ? 'rgba(63,185,80,.92)' : 'rgba(78,161,255,.95)'; g.fill();
  g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.3; g.stroke();
  g.fillStyle = '#fff'; g.font = '700 11px system-ui,sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(n, x, y + 0.5);
}
const PK_COAT = [26, 27, 31];
const PK_SUB = [205, 207, 211];

function pkDraw(g, t, L) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 34; g.shadowOffsetY = 12;
  demoRoundRect(g, 0, 0, L.W, L.H, 16); g.fillStyle = '#11161e'; g.fill();
  g.restore();
  demoRoundRect(g, 0.5, 0.5, L.W - 1, L.H - 1, 16); g.strokeStyle = '#2c3542'; g.lineWidth = 1; g.stroke();

  const cap = t < 1800 ? T('吸色：在照片上点两个颜色', 'Sampling: click two colours on the photo')
    : t < 3400 ? T('① 点格子里 = 漆膜', '① Click inside a square = coating')
    : t < 4800 ? T('② 点刀缝里 = 基材', '② Click in a cut seam = substrate')
    : T('③ 两个颜色齐了，点「计算」', '③ Both colours set — press “Calculate”');
  rdPill(g, cap, L.W / 2, L.narrow ? 22 : 24, L.W - 24, t >= 4800);

  const side = L.narrow ? 292 : 322;
  const px = L.narrow ? (L.W - side) / 2 : 24;
  const py = L.narrow ? 62 : 70;
  const box = ccSample(g, px, py, side, side);

  const c1 = [px + box.cw * 1.5, py + box.ch * 1.5];          // 第一格中心：漆膜
  const c2 = [px + box.cw * 3, py + box.ch * 2.5];            // 第 3 条竖缝：基材

  [[c1, PK_CLICKS[0], '1'], [c2, PK_CLICKS[1], '2']].forEach(([p, ct, n]) => {
    if (t < ct) return;
    const e = t - ct;
    if (e < 700) {
      const u = e / 700;
      g.beginPath(); g.arc(p[0], p[1], 5 + u * 18, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(78,161,255,' + (0.9 * (1 - u)).toFixed(3) + ')';
      g.lineWidth = 2; g.stroke();
    }
    g.beginPath(); g.arc(p[0], p[1], 3.2, 0, Math.PI * 2); g.fillStyle = '#4ea1ff'; g.fill();
    g.beginPath(); g.arc(p[0], p[1], 8, 0, Math.PI * 2);
    g.strokeStyle = 'rgba(78,161,255,.5)'; g.lineWidth = 1.1; g.stroke();
    pkDot(g, p[0] - 16, p[1] - 16, n, t >= 4800);
  });

  // 右侧 / 下方：两行色样（出现时闪一下，代替浮在样板上的长标签）
  const rows = [
    { at: PK_CLICKS[0], rgb: PK_COAT, name: T('漆膜（格子里）', 'Coating (in a square)') },
    { at: PK_CLICKS[1], rgb: PK_SUB, name: T('基材（刀缝里）', 'Substrate (in a seam)') },
  ];
  const rx = L.narrow ? px : px + side + 22;
  const rw = L.narrow ? side : L.W - rx - 22;
  const ry0 = L.narrow ? py + side + 16 : py + 4;
  rows.forEach((r, i) => {
    const y = ry0 + i * 32;
    if (t < r.at) return;
    const flash = Math.max(0, 1 - (t - r.at) / 600);
    demoRoundRect(g, rx, y, rw, 28, 7);
    g.fillStyle = 'rgba(255,255,255,.05)'; g.fill();
    g.strokeStyle = flash > 0 ? 'rgba(78,161,255,' + (0.35 + 0.6 * flash).toFixed(2) + ')' : '#2c3542';
    g.lineWidth = flash > 0 ? 1.6 : 1; g.stroke();
    g.beginPath(); g.arc(rx + 15, y + 14, 7.5, 0, Math.PI * 2);
    g.fillStyle = 'rgb(' + r.rgb.join(',') + ')'; g.fill();
    g.strokeStyle = 'rgba(255,255,255,.4)'; g.stroke();
    g.fillStyle = '#c8d0dd'; g.font = '12px system-ui,"PingFang SC",sans-serif';
    g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(r.name, rx + 29, y + 14.5);
  });

  // 光标
  const ca = Math.min(1, Math.max(0, (t - 380) / 260));
  if (ca > 0.01) {
    const stops = [[0, px + side * 0.64, py + side * 0.94], [2000, c1[0], c1[1]], [3500, c2[0], c2[1]], [PK_CYCLE, c2[0], c2[1]]];
    let pos = { x: c2[0], y: c2[1] };
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i], b = stops[i + 1];
      if (t <= b[0]) {
        const u = rdEase((t - a[0]) / Math.max(1, b[0] - a[0]));
        pos = { x: a[1] + (b[1] - a[1]) * u, y: a[2] + (b[2] - a[2]) * u };
        break;
      }
    }
    const press = PK_CLICKS.some(ct => t >= ct - 90 && t < ct + 90);
    g.save(); g.globalAlpha *= ca;
    g.translate(pos.x, pos.y);
    if (press) g.scale(0.86, 0.86);
    g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2);
    g.fillStyle = 'rgba(78,161,255,' + (press ? 0.28 : 0.16) + ')'; g.fill();
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(0, 17); g.lineTo(4.2, 13.4); g.lineTo(7.8, 20.6);
    g.lineTo(10.8, 19.2); g.lineTo(7.4, 12.2); g.lineTo(13, 11.8); g.closePath();
    g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.3; g.strokeStyle = 'rgba(10,14,20,.85)'; g.stroke();
    g.restore();
  }
}

/* ---------------- 块确认示范（专业模式，手动触发，循环） ----------------
   和真实界面一致：选区是黄框（选中态），**蚂蚁线只圈住露底块**；
   左上角 R1 标签显示「百分比 + 等级」，排除一块后实时更新。 */
const blkCv = $('#cvBlockDemo');
const blkG = blkCv ? blkCv.getContext('2d') : null;
const BLK_CYCLE = 10400;
const BLK_T0 = 2800, BLK_T1 = 5500;            // 排除 / 恢复
const BLK_BAD = [8, 15, 26];                    // 被判“露底”的块（6×6）
const BLK_TARGET = 15;                          // 示范要排除的就是 15
const BLK_AREA = { 8: .19, 15: .24, 26: .21 };  // 每块露底面积占该块的比例（示例值，内部自洽）
let blkRaf = 0, blkT0 = 0, blkOn = false;

function blkStart() {
  if (!blkG || blkOn) return;
  rdStop(); pkStop(); demoStop();
  blkOn = true; blkCv.classList.add('on');
  const tip = $('#blockTip'); if (tip) tip.classList.add('on');
  document.body.classList.add('tut-open');
  blkT0 = performance.now(); blkRaf = requestAnimationFrame(blkFrame);
}
function blkStop() {
  blkOn = false;
  if (blkRaf) { cancelAnimationFrame(blkRaf); blkRaf = 0; }
  if (blkCv) blkCv.classList.remove('on');
  if (blkG) { blkG.setTransform(1, 0, 0, 1, 0, 0); blkG.clearRect(0, 0, blkCv.width, blkCv.height); }
  const tip = $('#blockTip'); if (tip) tip.classList.remove('on');
  document.body.classList.remove('tut-open');
}
function blkFrame(now) {
  blkRaf = 0;
  if (!blkOn || !blkG) return;
  const W = Math.max(1, S.cw), H = Math.max(1, S.ch), dpr = S.dpr || 1;
  if (blkCv.width !== Math.round(W * dpr) || blkCv.height !== Math.round(H * dpr)) {
    blkCv.width = Math.round(W * dpr); blkCv.height = Math.round(H * dpr);
    blkCv.style.width = W + 'px'; blkCv.style.height = H + 'px';
  }
  const g = blkG;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const t = (now - blkT0) % BLK_CYCLE;
  const fade = Math.min(1, t / 260) * (t > BLK_CYCLE - 620 ? Math.max(0, (BLK_CYCLE - t) / 620) : 1);
  g.fillStyle = 'rgba(6,8,12,0.62)'; g.fillRect(0, 0, W, H);
  const L = rdLayout(W < 560 || H < 520);
  const f = Math.max(0.42, Math.min(L.narrow ? 1.3 : 1.25, (W - 18) / L.W, (H - 18) / L.H));
  const ox = (W - L.W * f) / 2, oy = (H - L.H * f) / 2;
  g.save(); g.translate(ox, oy); g.scale(f, f); g.globalAlpha = fade;
  blkDraw(g, t, L);
  g.restore();
  blkRaf = requestAnimationFrame(blkFrame);
}
/* 选中态的选区框：黑底 + 黄线 + 四角小方块（和 drawRois 一个样子，没有蚂蚁线） */
function blkRoi(g, x, y, w, h) {
  g.save();
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.62)'; g.strokeRect(x, y, w, h);
  g.lineWidth = 2.6; g.strokeStyle = '#ffd400'; g.strokeRect(x, y, w, h);
  [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].forEach(([hx, hy]) => {
    g.fillStyle = 'rgba(0,0,0,.75)'; g.fillRect(hx - 4.5, hy - 4.5, 9, 9);
    g.fillStyle = '#ffd400'; g.fillRect(hx - 3, hy - 3, 6, 6);
  });
  g.restore();
}
/* 左上角 R 标签：深底灰边 + 等宽字，跟真实界面的 R1 标签一致 */
function blkLabel(g, x, y, text) {
  g.font = '600 11px ui-monospace,Menlo,Consolas,monospace';
  const w = g.measureText(text).width + 12, h = 18;
  g.fillStyle = 'rgba(12,13,16,.9)'; g.fillRect(x, y, w, h);
  g.strokeStyle = '#7a7a7a'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  g.fillStyle = '#e8e8ea'; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(text, x + 6, y + h / 2 + 0.5);
  return w;
}
function blkDraw(g, t, L) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 34; g.shadowOffsetY = 12;
  demoRoundRect(g, 0, 0, L.W, L.H, 16); g.fillStyle = '#11161e'; g.fill();
  g.restore();
  demoRoundRect(g, 0.5, 0.5, L.W - 1, L.H - 1, 16); g.strokeStyle = '#2c3542'; g.lineWidth = 1; g.stroke();

  const excluded = t >= BLK_T0 && t < BLK_T1;
  const badLeft = BLK_BAD.length - (excluded ? 1 : 0);
  const pctNow = (BLK_AREA[8] + (excluded ? 0 : BLK_AREA[15]) + BLK_AREA[26]) / (CC_N * CC_N) * 100;

  const cap = t < 1800 ? T('块确认：点块号排除误判，再点恢复', 'Block check: click a number to exclude, click again to restore')
    : t < 4300 ? T('① 点这块的编号，把它排除', '① Click this block number to exclude it')
    : t < 6400 ? T('② 再点一下同一块就恢复', '② Click the same block again to restore it')
    : T('③ 排除的块不计入脱落率，合计自动更新', '③ Excluded blocks drop out of the result');
  rdPill(g, cap, L.W / 2, L.narrow ? 20 : 24, L.W - 24, t >= 6400);

  const side = L.narrow ? 290 : 318;
  const px = L.narrow ? (L.W - side) / 2 : 24;
  const py = L.narrow ? 64 : 72;
  const box = ccSample(g, px, py, side, side);

  // 选区（黄框，选中态）
  blkRoi(g, box.x - 6, box.y - 6, box.w + 12, box.h + 12);
  // 左上角实时标签
  blkLabel(g, box.x, box.y - 26, 'R1  ' + pctNow.toFixed(2) + '%  4B');

  // 露底块：红底 + 蚂蚁线圈住这一块（不再是圈整张图）
  let targetBox = null;
  for (let r = 0; r < CC_N; r++) {
    for (let c = 0; c < CC_N; c++) {
      const n = r * CC_N + c + 1;
      if (!BLK_BAD.includes(n)) continue;
      const x = box.x + c * box.cw, y = box.y + r * box.ch;
      const isTarget = n === BLK_TARGET, ex = isTarget && excluded;
      const ix = x + 2, iy = y + 2, iw = box.cw - 4, ih = box.ch - 4;
      if (!ex) {
        g.fillStyle = 'rgba(248,81,73,.20)'; g.fillRect(ix, iy, iw, ih);
      }
      ccAnts(g, ix, iy, iw, ih, t, ex);
      // 块号：居中，白字黑边（和真实界面一样）
      g.font = '600 11px ui-monospace,Menlo,Consolas,monospace';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const s = String(n);
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.78)';
      g.strokeText(s, ix + iw / 2, iy + ih / 2 + 0.5);
      g.fillStyle = ex ? 'rgba(200,202,210,.95)' : '#fff';
      g.fillText(s, ix + iw / 2, iy + ih / 2 + 0.5);
      if (ex) {
        g.beginPath();
        g.moveTo(ix + iw / 2 - 11, iy + ih / 2 + 9); g.lineTo(ix + iw / 2 + 11, iy + ih / 2 + 9);
        g.lineWidth = 1.2; g.strokeStyle = 'rgba(200,202,210,.8)'; g.stroke();
      }
      if (isTarget) targetBox = { x: ix, y: iy, w: iw, h: ih };
    }
  }

  // 右侧 / 下方：实时计数
  const rx = L.narrow ? px : px + side + 24;
  const rw = L.narrow ? side : L.W - rx - 22;
  const ry = L.narrow ? py + side + 18 : py + 2;
  const flash = excluded && t < BLK_T0 + 700 ? 1 + (1 - (t - BLK_T0) / 700) * 0.22 : 1;
  g.save();
  g.translate(rx, ry);
  g.scale(flash, flash);
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.fillStyle = badLeft ? '#f85149' : '#3fb950';
  g.font = '700 26px system-ui,sans-serif';
  g.fillText(T('露底 ', 'Exposed ') + badLeft + T(' 块', ''), 0, 28);
  g.fillStyle = '#8b96a8'; g.font = '12px system-ui,sans-serif';
  g.fillText(excluded ? T('已排除 1 块 · 合计已更新', '1 block excluded · total updated')
    : T('共 ' + BLK_BAD.length + ' 块露底', BLK_BAD.length + ' exposed blocks'), 0, 50);
  g.fillStyle = 'rgba(200,208,221,.75)';
  if (L.narrow) {
    g.font = '11px system-ui,sans-serif';
    g.fillText(T('点红色编号排除 · 再点恢复', 'Click a red number to exclude; click again to restore'), 0, 72);
  } else {
    g.font = '11.5px system-ui,sans-serif';
    g.fillText(T('点红色编号排除刀缝误判', 'Click a red number to exclude it'), 0, 74);
    g.fillText(T('再点一下同一块就恢复', 'Click it again to restore'), 0, 92);
  }
  g.restore();

  // 点击波纹 + 光标
  if (targetBox) {
    const cx = targetBox.x + targetBox.w / 2, cy = targetBox.y + targetBox.h / 2;
    [BLK_T0, BLK_T1].forEach(ct => {
      if (t < ct) return;
      const e = t - ct;
      if (e < 700) {
        const u = e / 700;
        g.beginPath(); g.arc(cx, cy, 5 + u * 20, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(78,161,255,' + (0.9 * (1 - u)).toFixed(3) + ')';
        g.lineWidth = 2; g.stroke();
      }
    });
    const ca = Math.min(1, Math.max(0, (t - 380) / 260));
    if (ca > 0.01) {
      const stops = [[0, px + side * 0.92, py + side * 0.96], [2700, cx, cy], [5300, cx, cy], [BLK_CYCLE, cx, cy]];
      let pos = { x: cx, y: cy };
      for (let i = 0; i < stops.length - 1; i++) {
        const a = stops[i], b = stops[i + 1];
        if (t <= b[0]) {
          const u = rdEase((t - a[0]) / Math.max(1, b[0] - a[0]));
          pos = { x: a[1] + (b[1] - a[1]) * u, y: a[2] + (b[2] - a[2]) * u };
          break;
        }
      }
      const press = [BLK_T0, BLK_T1].some(ct => t >= ct - 90 && t < ct + 90);
      g.save(); g.globalAlpha *= ca;
      g.translate(pos.x, pos.y);
      if (press) g.scale(0.86, 0.86);
      g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2);
      g.fillStyle = 'rgba(78,161,255,' + (press ? 0.28 : 0.16) + ')'; g.fill();
      g.beginPath();
      g.moveTo(0, 0); g.lineTo(0, 17); g.lineTo(4.2, 13.4); g.lineTo(7.8, 20.6);
      g.lineTo(10.8, 19.2); g.lineTo(7.4, 12.2); g.lineTo(13, 11.8); g.closePath();
      g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.3; g.strokeStyle = 'rgba(10,14,20,.85)'; g.stroke();
      g.restore();
    }
  }
}
(function bindPickBlockDemo() {
  const b1 = $('#btnPickDemo');
  if (b1) b1.onclick = e => { e.preventDefault(); pkStart(); };
  const b2 = $('#btnBlockDemo');
  if (b2) b2.onclick = e => { e.preventDefault(); blkStart(); };
  const b3 = $('#btnDemoPro');            // 专业模式「选区」：手动放框选示范
  if (b3) b3.onclick = e => { e.preventDefault(); demoOnce = false; demoStart(true); };
  [['#pickTipX', pkStop], ['#blockTipX', blkStop]].forEach(([sel, fn]) => {
    const x = $(sel); if (x) x.onclick = e => { e.preventDefault(); fn(); };
  });
  document.addEventListener('keydown', e => {
    if ((pkOn || blkOn) && (e.key === 'Escape' || e.key === 'Esc')) {
      e.preventDefault(); pkStop(); blkStop();
    }
  });
})();

/* 左下角那句常态提示：简单模式只讲“拖框”，别在还没框的时候就教滚轮/取色 */
function idleHint() {
  if (!uiIsBasic()) { setStatus(T('滚轮缩放 · 中键拖动平移 · 双击适应窗口', 'Wheel to zoom · middle-drag to pan · double-click to fit')); return; }
  if (!S.id) { setStatus(T('打开图片 → 在图上拖出划格区', 'Open an image → drag a frame over the grid')); return; }
  if (!S.rois.length) { setStatus(T('在图上按住并拖动，框住整片划格（颜色会自动取）', 'Press and drag a frame around the scored area (colours are sampled automatically)')); return; }
  setStatus('');
}

/* 启动 */
S.softOn = false; try { localStorage.removeItem('baige.soft'); } catch (_) {}   // 软权重已撤下，旧开关作废
try { S.blocksOn = localStorage.getItem('baige.showBlocks') !== '0'; } catch (_) { S.blocksOn = true; }
$('#chkBlocks').checked = S.blocksOn;
if ($('#chkSoftR')) $('#chkSoftR').checked = false;
S.roiNative = prefGet('roiNative', true);        // 默认开「选区原生」，但记住用户改过的
$('#chkRoiNative').checked = S.roiNative;
S.semi = prefGet('semi', true);                  // 半自动：记住"取消勾"
$('#chkSemi').checked = S.semi;
try { syncLineGate(); } catch (_) {}             // 逐线关着 → 列/行与 ＋/－ 按钮不可按
S.detail = prefGet('detail', false);
$('#chkDetail').checked = S.detail;
S.showOverlay = prefGet('overlay', true);
$('#chkOverlay').checked = S.showOverlay;
try {
  const keep = localStorage.getItem('baige.exmode');
  // 旧的 auto 被 auto_blk 取代；shape/local 已撤下，支持 grid/width/auto_blk
  setExmode((keep === 'width' || keep === 'auto_blk' || keep === 'grid') ? keep : 'auto_blk');
} catch (_) { setExmode('auto_blk'); }
try { updateKneeHint(); } catch (_) {}
resizeCanvas();
syncParams();
/* 界面模式：默认简单，记住上次选择（只切显示，参数与请求不变） */
try { applyUiMode(localStorage.getItem('baige.uiMode') === 'pro' ? 'pro' : 'basic'); }
catch (_) { applyUiMode('basic'); }
try { idleHint(); } catch (_) {}             // 简单模式首屏就写“打开图片 → 拖框”

/* 版本自检：本页的 <meta page-ver> 与服务端 /api/version 不一致时，
   说明浏览器还拿着旧页面（改了界面却看不见），顶栏给一个「点此刷新」。 */
async function checkVersion() {
  try {
    const r = await fetch('api/version', { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    const meta = document.querySelector('meta[name="page-ver"]');
    const page = meta ? (meta.content || '').trim() : '';
    const btn = $('#verNew');
    if (!btn || !page || !j || !j.app) return;
    if (String(j.app) !== page) {
      btn.hidden = false;
      btn.textContent = T(`有新版本 v${j.app}，点此刷新`, `v${j.app} available — click to reload`);
      btn.onclick = () => location.reload();
    } else {
      btn.hidden = true;
    }
  } catch (_) { /* 版本自检失败不影响使用 */ }
}
try { checkVersion(); } catch (_) {}
setInterval(() => { try { checkVersion(); } catch (_) {} }, 120000);
window.addEventListener('focus', () => { try { checkVersion(); } catch (_) {} });
