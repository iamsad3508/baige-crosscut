/* Copyright (C) 2026 iamsad3508
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * Part of Baige (百格附着力分析). Commercial licence: see COMMERCIAL.md */
/* 百格分析 · 界面多语言（zh / en）
 *
 * 用法：
 *   HTML：<button data-i18n="btn.open">打开图片</button>   ← 英文时按 key 换成译文
 *         <label data-i18n-title="chk.semi.tip" title="…">…</label>
 *   JS  ：t('btn.calc')            → 当前语言的文案（缺译文时回退中文）
 *         tf('res.row', 3, 12.5)   → 带 %s / %d 占位（用 {0} {1} 也行，见 tf）
 *
 * 语言优先级：?lang=zh|en > localStorage['baige.lang'] > navigator.language（zh 开头=中文）> 英文
 * 切换语言：左上角下拉，写 localStorage 后整页刷新（比逐处重渲染稳）。
 *
 * 注意：服务端拼出来的诊断长文本、CSV 表头、PNG 标注条仍是中文（第二阶段）。
 */
(function () {
  'use strict';

  var ZH = {
    'brand.name': '百格分析',
    'btn.open': '打开图片',
    'btn.calc': '▶ 计算',
    'btn.report': '导出报告',
    'btn.png': '导出标注图',
    'btn.rec': '记录',
    'chk.semi': '半自动',
    'chk.semi.tip': '框完就自动吸色+定阈值+出结果（不可盲信，只当起点）',
    'chk.roinative': '选区原生',
    'chk.roinative.tip': '只把选区那一块按原图像素分析（不降到 6MP）：小选区更细、更快、更省内存；刀缝阈值仍按画布口径',
    'chk.detail': '诊断明细',
    'chk.detail.tip': '勾上才显示判定余量、露底厚度分布、色差/容差敏感性、每选区像素构成等明细；关着只给总判级 + 每个选区的脱落率与判级 + 合计',
    'pill.knee': '⚠ 判法没定出刀缝宽度',
    'rec.title': '记录',
    'rec.close': '关闭',
    'rec.loading': '加载中…',
    'rec.foot': '记录只有你点 × 才会从服务器删除。存档图是原始上传文件（不重新编码），重开时数字逐位一致。',
    'file.none': '未打开图片',
    'chk.overlay': '覆盖层',
    'chk.overlay.tip': '把分类结果显示在图上：红=露底（刀缝+脱落，原样显示），绿=完好漆膜；想区分刀缝和脱落，看「刀缝判法」和结果文字',
    'btn.fit': '适应窗口',
    'btn.fit.tip': 'Ctrl+0 / 双击画布',
    'btn.one': '1:1',
    'btn.one.tip': 'Ctrl+1：1 图像像素 = 1 屏幕像素',
    'up.cancel': '取消上传',
    'up.title': '上传中…',
    'drop.text': '拖一张测试照片到这里，或点左上「打开图片」',
    'drop.hint': '建议垂直拍摄、光照均匀；刀缝越清晰，量化越准',
    'hint.needImage': '先打开一张测试照片',
    'side.title': '参数与结果',
    'tab.roi': '框选',
    'tab.pick': '吸色',
    'tab.ruler': '量尺',
    'tab.annot': '块确认',
    'roi.h': '选区',
    'roi.side': '图上拖出划格区，可拖多个',
    'roi.empty': '还没有选区：在图上拖出划格区',
    'roi.clear': '清空全部',
    'roi.hint': '拖动平移 · 拖边角缩放 · 右键删除',
    'roi.keys.h': '快捷键与操作说明',
    'roi.keys.tips': '方向键微移 1px，Shift+方向键 10px；Delete 删除选中框；Ctrl+0 适应窗口；Ctrl+1 切 1:1；滚轮缩放；中键拖平移。',
    'pick.h': '颜色样本',
    'pick.side': '点色块可选中，再改它的类型',
    'pick.empty': '还没有样本：图上点一下完好漆膜，再点一下露底基材',
    'pick.coat': '设为漆膜',
    'pick.sub': '设为基材',
    'tol.h': '颜色容差',
    'tol.auto': '自动容差',
    'tol.auto.factor': '按样本间距 × 45%',
    'tol.span': '样本间距：—（先吸漆膜和基材）',
    'pur.h': '露底纯度',
    'pur.info': '0.50 = 不剔除过渡带',
    'tips.h': '调参说明（点开）',
    'tips.body': '① 容差：先留「自动」。未分类 >10% 说明容差太小或颜色没吸全；② 露底纯度：反光或边缘模糊时调到 0.75；③ 忽略刀缝宽度：量一条刀缝，厚度分布里 1–3 px 占多数时把宽度调大 2~3。',
    'ruler.h': '标尺标定',
    'ruler.hint_short': '点 4 下：第 1 条刻度两端 → 第 2 条两端',
    'calib.len': '这段实际长度',
    'calib.ok': '确定',
    'ruler.groove.h': '顺便量刀缝（平时不用）',
    'ruler.groove.on': '拖动改成量刀缝',
    'ruler.msg': '',
    'ruler.use': '用测量值',
    'ruler.mean': '用平均值',
    'ruler.clear': '清空',
    'ruler.clear.x': '×',
    'ruler.clear.tip': '清掉 4 个点和标定值（不是删图）',
    'line.h': '刀缝宽度 (px)',
    'line.mode': '刀缝判法',
    'mode.auto': '按块数回落',
    'mode.width': '按露底分布',
    'mode.grid': '按标准百格',
    'mode.tip': '按块数回落：自动试不同刀缝宽度；按露底分布：按露底厚度分布；按标准百格：自动认线围格并扣掉刀缝宽度（崩边计入脱落）',
    'annot.h': '点块确认',
    'annot.side': '点块号排除误判，再点恢复',
    'annot.chk': '图上显示块号',
    'annot.chk.tip': '勾上：算完自动列块并画块号与轮廓；取消：不显示、不计算',
    'annot.reset': '全部恢复',
    'annot.tips': '点图上的块号排除误判刀缝，再点恢复。',
    'block.h': '块列表',
    'block.empty': '还没列出：框好选区并计算后会自动列块。',
    'block.info.h': '确认口径',
    'res.h': '结果',
    'res.save': '保存到记录',
    'res.save.tip': '把这张图和当前参数存进「记录」，服务器不会自动删除',
    'res.copy': '复制',
    'res.copy.tip': '复制成表格（制表符分隔），可直接粘进 Excel 自动分列',
    'res.placeholder': '打开图片 → 吸两个颜色 → 框出划格区 → 计算',
    'res.total': '合计',
    'res.worst': '最差',
    'res.dropPct': '脱落',
    'res.refOnly': '仅参考',
    'res.noRoi': '还没有选区：先在图上框出划格区，再计算。',
    'res.needColors': '请先吸两个颜色（完好漆膜 + 露底基材）',
    'res.calculating': '计算中…',
    'res.uploading': '上传中…',
    'res.uploaded': '已上传，正在解析…',
    'res.restore': '已恢复',
    'res.copied': '已复制',
    'file.info': '存档 {0}×{1} → 分析 {2}×{3}（缩小 {4}×）',
    'file.roinative': '选区原生 {0}×{1}（{2}× 于画布）',
    'file.rotated': '旋转 {0}°',
    'status.autoBlocks': '已自动更新：{0} 块（点块可排除）',
    'status.autoBlocksBasic': '已自动更新：{0} 块',
    'src.link': '源码 · AGPL-3.0',
    'lang.label': '语言',
    'ver.tip': '页面版本：跟服务端不一致说明浏览器用了缓存',
    'resol.h': '分析分辨率',
    'resol.full': '全画质（原图像素，上限 6 MP）',
    'resol.1800': '1800 px（标准，快）',
    'resol.1500': '1500 px（最快）',
    'pur.h.tip': '控制漆膜/基材混色过渡带的剔除宽度：0.50 不剔除，0.75 剔除混色带',
    'rz.zoom': '放大到 100%',
    'rz.fit': '适应窗口',
    'res.grip.tip': '上下拖动调整结果栏高度（双击复原）',
    'ui.basic': '简单',
    'ui.pro': '专业',
    'ui.tip': '简单：只留必用的几步；专业：全部参数',
    'line.mode.h': '刀缝判法',
    'pick.canvas': '图上点色',
    'pick.canvas.tip': '勾上后，在图上点一下取一个颜色；吸到两个颜色就自动关掉',
    'ui.guide.h': '两步出结果',
    'ui.guide.1': '左上「打开图片」选一张划格照片',
    'ui.guide.2': '在图上拖出划格区，松手就自动出结果',
    'ui.guide.3': '颜色点错了：切「吸色」，点一下漆膜、点一下基材',
    'ui.guide.x': '关掉这条提示',
    'ui.roi.hint': '在图上拖出划格区；右键删框；图上 R1 标签带脱落率与等级',
    'demo.tip': '示范：拖框出结果 · 右键/长按删框',
    'demo.sub': '颜色自动识别，不用点颜色',
    'demo.close': '关掉示范',
    'demo.again': '▶ 看一遍框选示范',
    'demo.again.sub': '颜色是自动取的，不用点颜色',
    'rdemo.btn': '▶ 看示范',
    'rdemo.close': '关闭示范（Esc）',
    'rdemo.tip': '示范：标尺标定',
    'rdemo.sub': '点 4 下 → 填长度 → 确定 · 不会改动当前标定',
    'rdemo.btn2': '▶ 标尺标定示范',
    'rdemo.btn2.sub': '钢尺怎么标定，看一遍就会',
    'demo.pro': '▶ 看示范',
    'pickdemo.tip': '示范：吸色',
    'pickdemo.sub': '点漆膜、再点基材，两个颜色就够',
    'pickdemo.btn': '▶ 看示范',
    'blockdemo.tip': '示范：块确认',
    'blockdemo.sub': '点块号排除误判，再点恢复',
    'blockdemo.btn': '▶ 看示范'
  };

  var EN = {
    'brand.name': 'Baige',
    'ui.basic': 'Simple',
    'ui.pro': 'Pro',
    'ui.tip': 'Simple: only the few steps you need; Pro: every parameter',
    'line.mode.h': 'Cut-width rule',
    'pick.canvas': 'Pick on photo',
    'pick.canvas.tip': 'Tick, then click a colour on the photo; turns off automatically after two samples',
    'ui.guide.h': 'Two steps to a result',
    'ui.guide.1': 'Pick a cross-cut photo with “Open image” (top left)',
    'ui.guide.2': 'Drag a frame over the scored area — the result appears on release',
    'ui.guide.3': 'Wrong colours? Switch to “Pick”, tap the coating once, then the exposed substrate',
    'ui.guide.x': 'Dismiss this note',
    'ui.roi.hint': 'Drag a frame on the photo; right-click deletes it; the R1 tag shows bare area and grade',
    'demo.tip': 'Demo: drag to frame · right-click/long-press deletes',
    'demo.sub': 'Colours are automatic — no tapping needed',
    'demo.close': 'Hide this demo',
    'demo.again': '▶ Watch the framing demo',
    'demo.again.sub': 'Colours are automatic — no need to tap them',
    'rdemo.btn': '▶ Demo',
    'rdemo.close': 'Close demo (Esc)',
    'rdemo.tip': 'Demo: ruler calibration',
    'rdemo.sub': '4 clicks → enter length → confirm · your calibration is untouched',
    'rdemo.btn2': '▶ Ruler calibration demo',
    'rdemo.btn2.sub': 'See how a steel ruler is calibrated',
    'demo.pro': '▶ Demo',
    'pickdemo.tip': 'Demo: colour sampling',
    'pickdemo.sub': 'Click the coating, then the substrate — two colours are enough',
    'pickdemo.btn': '▶ Demo',
    'blockdemo.tip': 'Demo: block check',
    'blockdemo.sub': 'Click a block number to exclude it, click again to restore',
    'blockdemo.btn': '▶ Demo',
    'btn.open': 'Open image',
    'btn.calc': '▶ Calculate',
    'btn.report': 'Export report',
    'btn.png': 'Export PNG',
    'btn.rec': 'Records',
    'chk.semi': 'Semi-auto',
    'chk.semi.tip': 'After framing: auto-pick colours, pick the threshold and calculate (a starting point, not authoritative)',
    'chk.roinative': 'Native ROI',
    'chk.roinative.tip': 'Analyse the ROI at native pixels instead of downscaling to 6 MP: finer, faster, less memory; k stays in canvas units',
    'chk.detail': 'Diagnostics',
    'chk.detail.tip': 'Show grading margin, exposure-thickness histogram, tolerance sensitivity, per-ROI pixel composition; off = grade + per-ROI percentages + total only',
    'pill.knee': '⚠ cut width not determined',
    'rec.title': 'Records',
    'rec.close': 'Close',
    'rec.loading': 'Loading…',
    'rec.foot': 'Records are deleted only when you click ×. The stored image is the original upload (never re-encoded), so reopening gives identical numbers.',
    'file.none': 'No image open',
    'chk.overlay': 'Overlay',
    'chk.overlay.tip': 'Show the classification on the image: red = exposed substrate (cuts + loss, as-is), green = intact coating',
    'btn.fit': 'Fit',
    'btn.fit.tip': 'Ctrl+0 / double-click canvas',
    'btn.one': '1:1',
    'btn.one.tip': 'Ctrl+1: one image pixel = one screen pixel',
    'up.cancel': 'Cancel upload',
    'up.title': 'Uploading…',
    'drop.text': 'Drop a test photo here, or click “Open image”',
    'drop.hint': 'Shoot straight down with even lighting; sharper cuts give better numbers',
    'hint.needImage': 'Open a test photo first',
    'side.title': 'Parameters & result',
    'tab.roi': 'ROI',
    'tab.pick': 'Colours',
    'tab.ruler': 'Ruler',
    'tab.annot': 'Blocks',
    'roi.h': 'Regions',
    'roi.side': 'Drag to frame a region; several allowed',
    'roi.empty': 'No region yet: drag a box over the cross-hatch area',
    'roi.clear': 'Clear all',
    'roi.hint': 'Drag to move · drag edges/corners to resize · right-click to delete',
    'roi.keys.h': 'Shortcuts & help',
    'roi.keys.tips': 'Arrows nudge 1 px, Shift+arrows 10 px; Delete removes the selected box; Ctrl+0 fit; Ctrl+1 1:1; wheel zooms; middle-drag pans.',
    'pick.h': 'Colour samples',
    'pick.side': 'Click a swatch to select it, then set its role',
    'pick.empty': 'No sample yet: click intact coating, then click exposed substrate',
    'pick.coat': 'Set as coating',
    'pick.sub': 'Set as substrate',
    'tol.h': 'Colour tolerance',
    'tol.auto': 'Auto tolerance',
    'tol.auto.factor': 'sample gap × 45%',
    'tol.span': 'Sample gap: — (pick coating and substrate first)',
    'pur.h': 'Substrate purity',
    'pur.info': '0.50 = no transition band removed',
    'tips.h': 'Tuning notes (click to expand)',
    'tips.body': '① Tolerance: keep “auto”. If unclassified >10%, the tolerance is too tight or colours are not sampled fully. ② Purity: raise to 0.75 for glare or blurred edges. ③ Ignored cut width: measure one cut; raise the width by 2–3 when 1–3 px dominates the thickness profile.',
    'ruler.h': 'Ruler calibration',
    'ruler.hint_short': 'Tap 4: ends of mark 1, then mark 2',
    'calib.len': 'Real length of span',
    'calib.ok': 'Confirm',
    'ruler.groove.h': 'Also measure a cut (rarely needed)',
    'ruler.groove.on': 'Drag measures a cut instead',
    'ruler.msg': '',
    'ruler.use': 'Use measured',
    'ruler.mean': 'Use average',
    'ruler.clear': 'Clear',
    'ruler.clear.x': '×',
    'ruler.clear.tip': 'Clear the 4 points and the calibration (not the image)',
    'line.h': 'Cut width (px)',
    'line.mode': 'Cut-width rule',
    'mode.auto': 'By block count',
    'mode.width': 'By exposure distribution',
    'mode.grid': 'By standard cross-cut',
    'mode.tip': 'By block count: tries cut widths automatically; By exposure distribution: from bare thickness; By standard cross-cut: detects lines and subtracts the cut width (edge flaking counts as removal)',
    'annot.h': 'Block review',
    'annot.side': 'Click a block number to exclude it; click again to restore',
    'annot.chk': 'Show block numbers',
    'annot.chk.tip': 'On: list blocks and draw outlines/numbers; off: skip block computation',
    'annot.reset': 'Restore all',
    'annot.tips': 'Click a block number on the image to exclude/restore false positives.',
    'block.h': 'Block list',
    'block.empty': 'Nothing listed yet — frame a region and calculate.',
    'block.info.h': 'Counting basis',
    'res.h': 'Result',
    'res.save': 'Save to records',
    'res.save.tip': 'Store this image and the current parameters; the server never deletes records automatically',
    'res.copy': 'Copy',
    'res.copy.tip': 'Copy as a tab-separated table, ready to paste into Excel',
    'res.placeholder': 'Open image → pick two colours → frame the cross-hatch area → calculate',
    'res.total': 'total',
    'res.worst': 'worst',
    'res.dropPct': 'removed',
    'res.refOnly': 'reference only',
    'res.noRoi': 'No region yet: frame the cross-hatch area first, then calculate.',
    'res.needColors': 'Pick two colours first (intact coating + exposed substrate)',
    'res.calculating': 'Calculating…',
    'res.uploading': 'Uploading…',
    'res.uploaded': 'Uploaded, decoding…',
    'res.restore': 'restored',
    'res.copied': 'copied',
    'file.info': 'stored {0}×{1} → analysed {2}×{3} (downscaled {4}×)',
    'file.roinative': 'native ROI {0}×{1} ({2}× of canvas)',
    'file.rotated': 'rotated {0}°',
    'status.autoBlocks': 'updated: {0} blocks (click to exclude)',
    'status.autoBlocksBasic': 'updated: {0} blocks',
    'src.link': 'Source · AGPL-3.0',
    'lang.label': 'Language',
    'ver.tip': 'Page build — if it differs from the server version the browser is using a cached copy',
    'resol.h': 'Analysis resolution',
    'resol.full': 'Full (native pixels, ≤6 MP)',
    'resol.1800': '1800 px (standard, fast)',
    'resol.1500': '1500 px (fastest)',
    'pur.h.tip': 'Width of the coating/substrate blend band that is discarded: 0.50 keeps it, 0.75 drops it',
    'rz.zoom': 'Zoom to 100%',
    'rz.fit': 'Fit',
    'res.grip.tip': 'Drag up/down to resize the result panel (double-click to reset)'
  };

  var DICT = { zh: ZH, en: EN };
  // 优先级：?lang=zh|en（自测/截图用）> localStorage > navigator.language
  var saved = null;
  try { saved = localStorage.getItem('baige.lang'); } catch (e) { saved = null; }
  var qs = '';
  try { qs = (new URLSearchParams(location.search).get('lang') || '').toLowerCase(); } catch (e) { qs = ''; }
  if (qs === 'zh' || qs === 'en') {
    saved = qs;
    try { localStorage.setItem('baige.lang', qs); } catch (e) {}
  }
  var nav = (navigator.language || navigator.userLanguage || 'zh').toLowerCase();
  var LANG = (saved === 'zh' || saved === 'en') ? saved : (nav.indexOf('zh') === 0 ? 'zh' : 'en');

  function t(key) {
    var table = DICT[LANG] || ZH;
    if (table[key] != null) return table[key];
    if (ZH[key] != null) return LANG === 'en' ? ZH[key] : ZH[key];   // 缺译文：退回中文
    return key;
  }

  var tOriginals = [];          // 记住被翻译过的节点原文，切回中文时用

  function applyI18n(root) {
    root = root || document;
    if (LANG === 'zh') return;
    root.querySelectorAll('[data-i18n]').forEach(function (el) {
      var k = el.getAttribute('data-i18n');
      if (!el.__zh) { el.__zh = el.textContent; tOriginals.push(el); }
      var v = DICT.en[k];
      if (v != null) el.textContent = v;
    });
    root.querySelectorAll('[data-i18n-tip]').forEach(function (el) {
      var k = el.getAttribute('data-i18n-tip');
      if (!el.__zhTip) { el.__zhTip = el.getAttribute('title') || ''; }
      var v = DICT.en[k];
      if (v != null) el.setAttribute('title', v);
    });
    root.querySelectorAll('[data-i18n-ph]').forEach(function (el) {
      var k = el.getAttribute('data-i18n-ph');
      var v = DICT.en[k];
      if (v != null) el.setAttribute('placeholder', v);
    });
  }

  function setLang(lang) {
    try { localStorage.setItem('baige.lang', lang); } catch (e) {}
    location.reload();
  }

  function tf(key) {
    var args = Array.prototype.slice.call(arguments, 1);
    return String(t(key)).replace(/\{(\d+)\}/g, function (m, i) {
      return args[+i] != null ? args[+i] : m;
    });
  }

  /* T(zh, en)：给 app.js 里那些一次性/带变量的文案用——不用为每句都在字典里加 key。
     en 缺省时退回中文，缺译文不会变空白。 */
  function T(zh, en) {
    return (LANG === 'en' && en != null) ? en : zh;
  }

  window.I18N = { lang: LANG, t: t, tf: tf, setLang: setLang, apply: applyI18n, dict: DICT };
  window.t = t;
  window.tf = tf;
  window.T = T;
  window.setLang = setLang;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { applyI18n(); });
  } else {
    applyI18n();
  }
})();
