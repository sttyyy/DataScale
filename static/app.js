/* 数衡 DataScale · 交互式可视化前端（本地计算，零依赖） */
(function () {
  'use strict';
  const PD = window.PD;
  const DIMS = PD.DIMS;
  let COLORS = ['#2563eb', '#0ea5e9', '#10b981', '#f59e0b', '#7c3aed', '#ef4444', '#0d9488', '#64748b'];
  let SERIES = ['#2563eb', '#0ea5e9', '#10b981', '#f59e0b', '#7c3aed'];
  const $ = (id) => document.getElementById(id);
  const hidden = {};
  let selected = -1;
  let snapshots = [];
  let lastParams = null, lastData = null;
  let lastValuation = null, lastPledge = null;   // V3.18 新增模块结果
  let rafOK = (typeof requestAnimationFrame === 'function');

  /* ================= 记忆与个性化偏好 ================= */
  const LS = {
    get(k, d) { try { if (typeof localStorage === 'undefined') return d; const s = localStorage.getItem(k); return s == null ? d : JSON.parse(s); } catch (e) { return d; } },
    set(k, v) { try { if (typeof localStorage !== 'undefined') localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
    del(k) { try { if (typeof localStorage !== 'undefined') localStorage.removeItem(k); } catch (e) { } },
  };
  /* 图表颜色主题感知：深色（封面同款）下网格/轴线/文字/系列色用柔和亮色，浅色保持原样 */
  const CC = k => { const d = document.body.className === 'dark'; return {
    grid: d ? 'rgba(148,178,210,.18)' : '#e2e8f0',
    grid2: d ? 'rgba(148,178,210,.42)' : '#cbd5e1',
    axis: d ? 'rgba(150,172,198,.8)' : '#94a3b8',
    mut: d ? '#8EA2BD' : '#64748b',
    ink: d ? '#E6EEF8' : '#334155',
    s1: d ? '#E5B84B' : '#2563eb',
    s2: d ? '#3FD0F0' : '#0ea5e9',
    s3: d ? '#7FA8C9' : '#10b981',
    s4: d ? '#F0D08A' : '#f59e0b',
    s5: d ? '#94A3B8' : '#7c3aed',
    bad: d ? '#F87171' : '#ef4444',
    teal: d ? '#2DD4BF' : '#0d9488'
  }[k]; };
  const DEFAULT_PREFS = { theme: 'dark', defaultTab: 'workbench', decimals: 1, autoSave: true, palette: 'blue', defaults: { delta: 0.04, alpha: 0.5, r_f: 0.025 } };
  const PALETTES = {
    blue: { series: [CC('s1'), CC('s2'), CC('s3'), CC('s4'), CC('s5')], colors: [CC('s1'), CC('s2'), CC('s3'), CC('s4'), CC('s5'), CC('bad'), CC('teal'), CC('mut')] },
    teal: { series: ['#0891b2', '#14b8a6', CC('teal'), '#22c55e', CC('s2')], colors: ['#0891b2', '#14b8a6', CC('teal'), '#22c55e', CC('s2'), '#f43f5e', '#8b5cf6', CC('mut')] },
    warm: { series: ['#ea580c', CC('s4'), CC('bad'), '#ec4899', '#a855f7'], colors: ['#ea580c', CC('s4'), CC('bad'), '#ec4899', '#a855f7', CC('s2'), CC('s3'), CC('mut')] },
  };
  let prefs = Object.assign({}, DEFAULT_PREFS, LS.get('pd_prefs', {}));
  prefs.defaults = Object.assign({}, DEFAULT_PREFS.defaults, prefs.defaults || {});
  function applyPrefs() {
    const P = PALETTES[prefs.palette] || PALETTES.blue;
    SERIES = P.series.slice(); COLORS = P.colors.slice();
    document.body.className = prefs.theme === 'dark' ? 'dark' : '';
    if ($('themeBtn')) $('themeBtn').textContent = prefs.theme === 'dark' ? '☀ 浅色' : '🌙 深色';
  }
  function savePrefs() { LS.set('pd_prefs', prefs); }
  function saveParams() { if (prefs.autoSave && lastParams) LS.set('pd_params', lastParams); }
  function loadParams() { return LS.get('pd_params', null); }
  function saveSnapshots() { LS.set('pd_snapshots', snapshots); }
  function loadSnapshots() { const a = LS.get('pd_snapshots', null); return Array.isArray(a) ? a : []; }
  function addHistory() {
    const d = lastData; if (!d) return;
    const h = LS.get('pd_history', []);
    h.unshift({ t: new Date().toLocaleString('zh-CN'), rmax: d.revenue.R_max, rev: d.value.revenue_cap, ok: d.value.ok, n: d.names.length, params: lastParams });
    LS.set('pd_history', h.slice(0, 20));
    renderHistory();
  }
  function renderHistory() {
    const box = $('historyBox'); if (!box) return;
    const h = LS.get('pd_history', []);
    if (!h.length) { box.innerHTML = '<div class="empty">暂无记录——点工作台「一键测算」后自动记录</div>'; return; }
    let rows = '';
    h.forEach((x, i) => {
      rows += '<tr><td>' + x.t + '</td><td>' + x.n + '</td><td>' + x.rmax + '</td><td>' + x.rev + '</td><td><span class="badge ' + (x.ok ? 'ok' : 'bad') + '">' + (x.ok ? '通过' : '超限') + '</span></td>' +
        '<td><button class="chip" data-h="' + i + '" style="padding:3px 10px">加载</button> <button class="chip" data-hd="' + i + '" style="padding:3px 10px">删</button></td></tr>';
    });
    box.innerHTML = '<div class="cmp-wrap"><table id="snapshotTable"><thead><tr><th>时间</th><th>产品数</th><th>R_max</th><th>组合收入</th><th>合规</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    const btns = box.querySelectorAll ? box.querySelectorAll('button[data-h]') : [];
    for (let i = 0; i < btns.length; i++) btns[i].onclick = function () { loadHistory(+this.getAttribute('data-h')); };
    const dbs = box.querySelectorAll ? box.querySelectorAll('button[data-hd]') : [];
    for (let i = 0; i < dbs.length; i++) dbs[i].onclick = function () { delHistory(+this.getAttribute('data-hd')); };
  }
  function loadHistory(i) {
    const h = LS.get('pd_history', []); if (!h[i] || !h[i].params) return;
    fillForms(h[i].params); selected = -1; run(); switchTab('workbench');
    setStatus('已加载历史记录（' + h[i].t + '）', 'ok');
  }
  function delHistory(i) { const h = LS.get('pd_history', []); h.splice(i, 1); LS.set('pd_history', h); renderHistory(); }
  function initPrefsUI() {
    if ($('prefTheme')) $('prefTheme').value = prefs.theme;
    if ($('prefTab')) $('prefTab').value = prefs.defaultTab;
    if ($('prefDecimals')) $('prefDecimals').value = String(prefs.decimals);
    if ($('prefPalette')) $('prefPalette').value = prefs.palette;
    if ($('prefAutoSave')) $('prefAutoSave').checked = !!prefs.autoSave;
    if ($('prefDelta')) $('prefDelta').value = prefs.defaults.delta;
    if ($('prefAlpha')) $('prefAlpha').value = prefs.defaults.alpha;
    if ($('prefRf')) $('prefRf').value = prefs.defaults.r_f;
  }
  function readPrefsUI() {
    if ($('prefTheme')) prefs.theme = $('prefTheme').value;
    if ($('prefTab')) prefs.defaultTab = $('prefTab').value;
    if ($('prefDecimals')) prefs.decimals = +$('prefDecimals').value;
    if ($('prefPalette')) prefs.palette = $('prefPalette').value;
    if ($('prefAutoSave')) prefs.autoSave = $('prefAutoSave').checked;
    if ($('prefDelta')) prefs.defaults.delta = +$('prefDelta').value;
    if ($('prefAlpha')) prefs.defaults.alpha = +$('prefAlpha').value;
    if ($('prefRf')) prefs.defaults.r_f = +$('prefRf').value;
    savePrefs(); applyPrefs(); run();
  }
  function exportAll() {
    const data = window.__dsExportBundle();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '数衡DataScale_全部设置与数据.json'; a.click();
    setStatus('已导出全部数据 ✓', 'ok');
  }
  function importAll(text) {
    try {
      const j = JSON.parse(text);
      if (j.prefs) { prefs = Object.assign({}, DEFAULT_PREFS, j.prefs); prefs.defaults = Object.assign({}, DEFAULT_PREFS.defaults, j.prefs.defaults || {}); savePrefs(); }
      if (j.bench && j.bench.length) { bench = j.bench; saveBench(); }
      if (j.snapshots) { snapshots = j.snapshots; saveSnapshots(); }
      if (j.history) LS.set('pd_history', j.history);
      if (j.versions && Array.isArray(j.versions)) { versions = j.versions; saveVersions(); renderVersions(); }
      if (j.params) LS.set('pd_params', j.params);
      applyPrefs(); initPrefsUI();
      if (j.params) fillForms(j.params);
      renderBench(); renderCompare(); run();
      if ($('settingsMsg')) $('settingsMsg').textContent = '备份导入成功 ✓';
    } catch (e) { if ($('settingsMsg')) $('settingsMsg').textContent = '导入失败：' + e.message; }
  }
  function clearAll() {
    ['pd_prefs', 'pd_params', 'pd_snapshots', 'pd_history', 'pd_bench', 'pd_versions'].forEach(k => LS.del(k));
    prefs = JSON.parse(JSON.stringify(DEFAULT_PREFS)); snapshots = []; bench = cloneBench(); benchSelIdx = 0; versions = [];
    applyPrefs(); initPrefsUI(); fillForms(PD.defaultParams()); renderBench(); renderCompare(); renderHistory(); renderVersions(); run();
  }

  /* ================= 交互基础设施 ================= */
  const tip = () => $('tooltip');
  function showTip(html, x, y) {
    const t = tip(); if (!t) return;
    t.innerHTML = html; t.className = 'tooltip show';
    const w = 240, h = 60;
    t.style.left = Math.min(x + 14, (window.innerWidth || 1200) - w) + 'px';
    t.style.top = Math.max(y - h, 8) + 'px';
  }
  function hideTip() { const t = tip(); if (t) t.className = 'tooltip'; }
  function isHidden(cv, s) { return hidden[cv.id] && hidden[cv.id][s]; }
  function setup(cv) {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 420, h = cv.clientHeight || 240;
    cv.width = w * dpr; cv.height = h * dpr;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    cv.__hit = { rects: [], points: [], sectors: [], legends: [] };
    return { ctx, w, h };
  }
  function addLegend(cv, items, w, y) {
    const ctx = cv.getContext('2d');
    ctx.font = '11px sans-serif';
    const widths = items.map(it => 16 + ctx.measureText(it.label).width + 14);
    let x = (w - widths.reduce((a, b) => a + b, 0)) / 2;
    items.forEach((it, i) => {
      const on = !isHidden(cv, it.label);
      ctx.globalAlpha = on ? 1 : .32;
      ctx.fillStyle = it.color; ctx.fillRect(x, y - 9, 11, 9);
      ctx.fillStyle = CC('mut'); ctx.textAlign = 'left';
      ctx.fillText(it.label, x + 15, y);
      ctx.globalAlpha = 1;
      cv.__hit.legends.push({ x, y: y - 12, w: widths[i], h: 16, series: it.label });
      x += widths[i];
    });
  }
  function bindInteract(cv, redraw) {
    cv.onmousemove = function (e) {
      const ox = e.offsetX, oy = e.offsetY, H = cv.__hit;
      let found = null;
      for (const r of H.rects) if (ox >= r.x && ox <= r.x + r.w && oy >= r.y && oy <= r.y + r.h) { found = r; break; }
      if (!found) for (const p of H.points) if (Math.hypot(ox - p.x, oy - p.y) < 11) { found = p; break; }
      if (!found) for (const s of H.sectors) {
        const d = Math.hypot(ox - s.cx, oy - s.cy);
        if (d >= s.r0 && d <= s.r1) {
          let a = Math.atan2(oy - s.cy, ox - s.cx); if (a < -Math.PI / 2) a += Math.PI * 2;
          if (a >= s.a0 - 1e-6 && a <= s.a1 + 1e-6) { found = s; break; }
        }
      }
      cv.style.cursor = (found ? 'pointer' : 'crosshair');
      if (found) showTip(found.tip, e.clientX, e.clientY); else hideTip();
    };
    cv.onmouseleave = function () { hideTip(); };
    cv.onclick = function (e) {
      const ox = e.offsetX, oy = e.offsetY, H = cv.__hit;
      for (const lg of H.legends) {
        if (ox >= lg.x && ox <= lg.x + lg.w && oy >= lg.y && oy <= lg.y + lg.h) {
          hidden[cv.id] = hidden[cv.id] || {};
          hidden[cv.id][lg.series] = !hidden[cv.id][lg.series];
          redrawAll(); return;
        }
      }
      for (const r of H.rects.concat(H.sectors)) {
        const inside = r.kind === 'sector'
          ? (Math.hypot(ox - r.cx, oy - r.cy) >= r.r0 && Math.hypot(ox - r.cx, oy - r.cy) <= r.r1)
          : (ox >= r.x && ox <= r.x + r.w && oy >= r.y && oy <= r.y + r.h);
        if (inside && r.pidx !== undefined) { selected = (selected === r.pidx ? -1 : r.pidx); redrawAll(); return; }
      }
    };
  }

  /* ================= 绘图 ================= */
  function axes(ctx, padL, padR, padT, ph, maxY, w) {
    ctx.strokeStyle = '#94a3b855'; ctx.lineWidth = 1; ctx.font = '10.5px sans-serif';
    for (let i = 0; i <= 5; i++) {
      const y = padT + ph - ph * i / 5;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = CC('axis'); ctx.textAlign = 'right';
      ctx.fillText((maxY * i / 5).toFixed(maxY < 12 ? 1 : 0), padL - 6, y + 3.5);
    }
  }
  function drawBar(cv, labels, datasets, o) {
    o = o || {};
    const { ctx, w, h } = setup(cv);
    const padL = o.horizontal ? 78 : 48, padR = 14, padT = 30, padB = 34;
    const pw = w - padL - padR, ph = h - padT - padB;
    const vis = datasets.filter(ds => !isHidden(cv, ds.label));
    const maxY = Math.max(1, ...vis.flatMap(d => d.data)) * 1.12;
    axes(ctx, padL, padR, padT, ph, maxY, w);
    const hl = o.highlight;   // 是否按 selected 高亮
    if (o.horizontal) {
      const gh = ph / (labels.length || 1);
      const bh = Math.max(5, Math.min(gh * 0.55 / (vis.length || 1), 20));
      labels.forEach((lab, i) => {
        const dim = hl && selected >= 0 && selected !== i;
        ctx.fillStyle = dim ? CC('axis') : CC('mut'); ctx.font = '10.5px sans-serif'; ctx.textAlign = 'right';
        ctx.fillText(lab.length > 8 ? lab.slice(0, 8) : lab, padL - 8, padT + gh * i + gh / 2 + 3);
        vis.forEach((ds, k) => {
          const v = ds.data[i];
          const y = padT + gh * i + (gh - bh * vis.length) / 2 + k * bh;
          const bw = pw * v / maxY;
          ctx.globalAlpha = dim ? .32 : 1;
          ctx.fillStyle = ds.color; ctx.fillRect(padL, y, bw, bh - 2);
          ctx.globalAlpha = 1;
          cv.__hit.rects.push({ x: padL, y, w: Math.max(bw, 1), h: bh - 2, pidx: i, tip: `<b>${lab}</b><br>${ds.label}：${v.toFixed(2)}` });
        });
      });
    } else {
      const gw = pw / (labels.length || 1);
      const bw = Math.max(4, Math.min(gw * 0.62 / (vis.length || 1), 26));
      labels.forEach((lab, i) => {
        const dim = hl && selected >= 0 && selected !== i;
        vis.forEach((ds, k) => {
          const v = ds.data[i];
          const x = padL + gw * i + (gw - bw * vis.length) / 2 + k * bw;
          const bh = ph * v / maxY;
          ctx.globalAlpha = dim ? .32 : 1;
          ctx.fillStyle = ds.color; ctx.fillRect(x, padT + ph - bh, bw - 2, bh);
          ctx.globalAlpha = 1;
          cv.__hit.rects.push({ x, y: padT + ph - bh, w: bw - 2, h: bh, pidx: i, tip: `<b>${lab}</b><br>${ds.label}：${v.toFixed(2)}` });
        });
        ctx.fillStyle = dim ? CC('grid2') : CC('mut'); ctx.textAlign = 'center'; ctx.font = '10.5px sans-serif';
        ctx.fillText(lab.length > 6 ? lab.slice(0, 6) : lab, padL + gw * i + gw / 2, h - padB + 15);
      });
    }
    addLegend(cv, datasets.map(d => ({ label: d.label, color: d.color })), w, 16);
  }
  function drawStack(cv, labels, segments, o) {
    o = o || {};
    const { ctx, w, h } = setup(cv);
    const padL = 78, padR = 14, padT = 30, padB = 34;
    const pw = w - padL - padR, ph = h - padT - padB;
    const totals = labels.map((_, i) => segments.reduce((a, s) => a + s.data[i], 0));
    const maxY = Math.max(1, ...totals) * 1.12;
    axes(ctx, padL, padR, padT, ph, maxY, w);
    const gh = ph / (labels.length || 1);
    let legendItems = [];
    labels.forEach((lab, i) => {
      const dim = selected >= 0 && selected !== i;
      const y0 = padT + gh * i + gh * 0.22;
      const bh = gh * 0.5;
      let x = padL;
      ctx.fillStyle = dim ? CC('grid2') : '#475569'; ctx.font = '10.5px sans-serif'; ctx.textAlign = 'right';
      ctx.fillText(lab.length > 8 ? lab.slice(0, 8) : lab, padL - 8, y0 + bh / 2 + 3.5);
      segments.forEach(seg => {
        const bw = pw * seg.data[i] / maxY;
        ctx.globalAlpha = dim ? .3 : 1;
        ctx.fillStyle = seg.color; ctx.fillRect(x, y0, bw, bh);
        ctx.globalAlpha = 1;
        cv.__hit.rects.push({ x, y: y0, w: Math.max(bw, 1), h: bh, pidx: i, tip: `<b>${lab}</b><br>${seg.label}：${seg.data[i].toFixed(1)} 万元` });
        x += bw;
        if (!legendItems.find(z => z.label === seg.label)) legendItems.push({ label: seg.label, color: seg.color });
      });
      ctx.fillStyle = dim ? CC('grid2') : CC('ink'); ctx.font = 'bold 10.5px sans-serif'; ctx.textAlign = 'left';
      ctx.fillText(totals[i].toFixed(1), x + 6, y0 + bh / 2 + 3.5);
    });
    addLegend(cv, legendItems, w, 16);
  }
  function drawLine(cv, labels, data, color, xLabel, yLabel, o) {
    o = o || {};
    const { ctx, w, h } = setup(cv);
    const padL = 50, padR = 14, padT = 26, padB = 32;
    const pw = w - padL - padR, ph = h - padT - padB;
    const maxY = Math.max(...data) * 1.12 || 1;
    axes(ctx, padL, padR, padT, ph, maxY, w);
    const pts = data.map((v, i) => [padL + pw * i / (data.length - 1), padT + ph - ph * v / maxY]);
    ctx.beginPath();
    pts.forEach((p, i) => i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]));
    ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.lineTo(pts[pts.length - 1][0], padT + ph); ctx.lineTo(pts[0][0], padT + ph); ctx.closePath();
    ctx.fillStyle = color + '22'; ctx.fill();
    pts.forEach((p, i) => {
      cv.__hit.points.push({ x: p[0], y: p[1], tip: `<b>${labels[i]}</b><br>${yLabel}：${data[i].toFixed(2)}` });
      ctx.beginPath(); ctx.arc(p[0], p[1], 2.6, 0, 7); ctx.fillStyle = color; ctx.fill();
    });
    const ticks = 6;
    for (let i = 0; i < ticks; i++) {
      const idx = Math.round(i * (labels.length - 1) / (ticks - 1));
      ctx.fillStyle = CC('axis'); ctx.textAlign = 'center'; ctx.font = '10.5px sans-serif';
      ctx.fillText(labels[idx], padL + pw * idx / (labels.length - 1), h - padB + 15);
    }
    addLegend(cv, [{ label: yLabel, color }], w, 16);
    if (xLabel) { ctx.fillStyle = CC('axis'); ctx.textAlign = 'right'; ctx.fillText(xLabel, w - padR, h - 4); }
  }
  function drawRadar(cv, labels, datasets) {
    const { ctx, w, h } = setup(cv);
    const cx = w / 2, cy = h / 2 + 8, R = Math.min(w, h) / 2 - 38, k = labels.length;
    const ang = (i) => -Math.PI / 2 + i * 2 * Math.PI / k;
    ctx.strokeStyle = '#94a3b855'; ctx.lineWidth = 1;
    for (let lev = 1; lev <= 4; lev++) {
      ctx.beginPath();
      for (let i = 0; i <= k; i++) {
        const a = ang(i % k), x = cx + R * lev / 4 * Math.cos(a), y = cy + R * lev / 4 * Math.sin(a);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.font = '10.5px sans-serif';
    for (let i = 0; i < k; i++) {
      const a = ang(i);
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + R * Math.cos(a), cy + R * Math.sin(a)); ctx.stroke();
      ctx.fillStyle = CC('mut');
      ctx.textAlign = Math.cos(a) > 0.3 ? 'left' : (Math.cos(a) < -0.3 ? 'right' : 'center');
      ctx.fillText(labels[i], cx + (R + 9) * Math.cos(a), cy + (R + 9) * Math.sin(a) + 3);
    }
    datasets.forEach((ds, di) => {
      const dim = selected >= 0 && selected !== di;
      ctx.beginPath();
      ds.data.forEach((v, i) => {
        const a = ang(i), x = cx + R * v * Math.cos(a), y = cy + R * v * Math.sin(a);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        cv.__hit.points.push({ x, y, tip: `<b>${ds.label}</b><br>${labels[i]}：${v.toFixed(3)}` });
      });
      ctx.closePath();
      ctx.globalAlpha = dim ? .22 : 1;
      ctx.strokeStyle = ds.color; ctx.lineWidth = selected === di ? 2.8 : 1.9; ctx.stroke();
      ctx.fillStyle = ds.color + '14'; ctx.fill();
      ctx.globalAlpha = 1;
    });
    addLegend(cv, datasets.map(d => ({ label: d.label, color: d.color })), w, 15);
  }
  function drawPie(cv, labels, data) {
    const { ctx, w, h } = setup(cv);
    const cx = w / 2, cy = h / 2 - 8, R = Math.min(w, h) / 2 - 22, r = R * 0.56;
    const total = data.reduce((a, b) => a + b, 0) || 1;
    let a0 = -Math.PI / 2;
    data.forEach((v, i) => {
      const a1 = a0 + v / total * Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx, cy, R, a0, a1); ctx.arc(cx, cy, r, a1, a0, true); ctx.closePath();
      ctx.fillStyle = COLORS[i % COLORS.length]; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      cv.__hit.sectors.push({
        kind: 'sector', cx, cy, r0: r, r1: R, a0: Math.min(a0, a1), a1: Math.max(a0, a1),
        tip: `<b>${labels[i]}</b><br>分配额：${v.toFixed(1)} 万元<br>占比：${(v / total * 100).toFixed(1)}%`
      });
      const mid = (a0 + a1) / 2;
      if (v / total > 0.04) {
        ctx.fillStyle = '#fff'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText((v / total * 100).toFixed(1) + '%', cx + (R + r) / 2 * Math.cos(mid), cy + (R + r) / 2 * Math.sin(mid) + 3.5);
      }
      a0 = a1;
    });
    addLegend(cv, labels.map((l, i) => ({ label: l, color: COLORS[i % COLORS.length] })), w, h - 8);
  }

  /* ================= 表单 ================= */
  function productRow(p) {
    const row = document.createElement('div');
    row.className = 'prod-row';
    const scores = (p.score || [3, 3, 3, 3, 3]).map(v =>
      `<input type="number" class="p-score" min="1" max="5" step="1" value="${v}">`).join('');
    row.innerHTML = `<input type="text" class="p-name" value="${p.name}">
      <input type="number" class="p-cost" value="${p.var_cost}">
      <input type="number" class="p-base" step="0.1" value="${p.base_price}">
      <input type="number" class="p-q" value="${p.q_expect}">
      <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:3px">${scores}</div>
      <div class="del" title="删除">✕</div>`;
    row.querySelector('.del').onclick = () => row.remove();
    return row;
  }
  function renderProducts(ps) { const b = $('productList'); b.innerHTML = ''; ps.forEach(p => b.appendChild(productRow(p))); }
  function renderParties(ps) {
    const b = $('partyList'); b.innerHTML = '';
    const LAYERS = ['供给层', '加工层', '运营层', '平台层', '其他'];
    ps.forEach(x => {
      const row = document.createElement('div');
      row.className = 'prod-row'; row.style.gridTemplateColumns = '1.25fr .7fr 1fr .35fr';
      const ly = x.layer || PD.guessLayer(x.name);
      row.innerHTML = `<input type="text" class="a-name" value="${x.name}">
        <input type="number" class="a-contrib" step="0.01" value="${x.contrib}">
        <select class="a-layer">${LAYERS.map(l => `<option${l === ly ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <div class="del">✕</div>`;
      row.querySelector('.del').onclick = () => row.remove();
      b.appendChild(row);
    });
  }
  function fillForms(d) {
    $('shared_cost').value = d.shared_cost; $('synergy').value = d.synergy;
    $('RAB').value = d.RAB; $('r_f').value = d.r_f; $('delta').value = d.delta;
    $('tax_rate').value = d.tax_rate; $('alpha').value = d.alpha;
    $('tier_edges').value = d.tiers.edges.join(','); $('tier_prices').value = d.tiers.prices.join(',');
    if ($('tp_fixed')) $('tp_fixed').value = (d.twoPart && d.twoPart.fixed_fee) || 0;
    if ($('tp_free')) $('tp_free').value = (d.twoPart && d.twoPart.free_quota) || 0;
    if ($('svc_scen')) $('svc_scen').value = (d.serviceCoef && d.serviceCoef.scen) || 1;
    if ($('svc_cplx')) $('svc_cplx').value = (d.serviceCoef && d.serviceCoef.cplx) || 1;
    $('elasticity').value = d.elasticity; $('price_change').value = d.price_change;
    $('profit_total').value = d.profit_total;
    renderProducts(d.products); renderParties(d.parties);
  }
  function collect() {
    const products = [...$('productList').children].map(row => ({
      name: row.querySelector('.p-name').value,
      var_cost: +row.querySelector('.p-cost').value || 0,
      base_price: +row.querySelector('.p-base').value || 0,
      q_expect: +row.querySelector('.p-q').value || 0,
      score: [...row.querySelectorAll('.p-score')].map(i => +i.value || 3),
    }));
    const parties = [...$('partyList').children].map(row => ({
      name: row.querySelector('.a-name').value, contrib: +row.querySelector('.a-contrib').value || 0,
    }));
    const nums = (s) => s.split(',').map(x => +x.trim()).filter(x => !isNaN(x));
    return {
      products, shared_cost: +$('shared_cost').value, synergy: +$('synergy').value,
      RAB: +$('RAB').value, r_f: +$('r_f').value, delta: +$('delta').value,
      tax_rate: +$('tax_rate').value, alpha: +$('alpha').value,
      w_ahp: readWeights() || [0.30, 0.20, 0.25, 0.15, 0.10],
      tiers: { edges: nums($('tier_edges').value), prices: nums($('tier_prices').value) },
      twoPart: { fixed_fee: +($('tp_fixed') ? $('tp_fixed').value : 0) || 0, free_quota: +($('tp_free') ? $('tp_free').value : 0) || 0 },
      serviceCoef: {
        scen: ($('svc_scen') && $('svc_scen').value !== '') ? +$('svc_scen').value : 1,
        cplx: ($('svc_cplx') && $('svc_cplx').value !== '') ? +$('svc_cplx').value : 1,
      },
      elasticity: +$('elasticity').value, price_change: +$('price_change').value,
      parties, profit_total: +$('profit_total').value,
    };
  }

  /* ================= 渲染 ================= */
  function setStatus(t, cls) { const s = $('status'); s.textContent = t; s.className = 'status ' + (cls || ''); }
  function kpiHTML(d) {
    const ok = d.value.ok, dec = prefs.decimals;
    return `<div class="kpi"><div class="k">经营成本 C_op</div><div class="v"><span data-num="${d.cost.C_op}" data-dec="${dec}">0</span><small> 万元</small></div></div>
      <div class="kpi"><div class="k">最高准许收入 R_max</div><div class="v"><span data-num="${d.revenue.R_max}" data-dec="${dec}">0</span><small> 万元</small></div></div>
      <div class="kpi"><div class="k">上限价组合收入</div><div class="v"><span data-num="${d.value.revenue_cap}" data-dec="${dec}">0</span><small> 万元</small></div></div>
      <div class="kpi ${ok ? 'ok' : 'bad'}"><div class="k">合规校验</div><div class="v">${ok ? '通过 ✓' : '超限 ✗'}</div></div>`;
  }
  function animateNums(root) {
    const els = root.querySelectorAll ? root.querySelectorAll('[data-num]') : [];
    for (let i = 0; i < els.length; i++) {
      (function (el) {
        const to = parseFloat(el.getAttribute('data-num'));
        const dec = +(el.getAttribute('data-dec') || 0);
        if (!rafOK) { el.textContent = to.toFixed(dec); return; }
        let start = null;
        const step = (t) => {
          if (!start) start = t;
          const p = Math.min(1, (t - start) / 600);
          el.textContent = (to * (1 - Math.pow(1 - p, 3))).toFixed(dec);
          if (p < 1) requestAnimationFrame(step); else el.textContent = to.toFixed(dec);
        };
        requestAnimationFrame(step);
      })(els[i]);
    }
  }
  function redrawAll() {
    if (!lastData) return;
    renderResults(lastData, null);
    if ($('tab-sandbox') && $('tab-sandbox').className.indexOf('active') >= 0) sandboxRender();
    if ($('tab-screen') && $('tab-screen').className.indexOf('active') >= 0) renderScreen();
  }

  /* ================= V3.18 数据大屏 / AI 诊断 ================= */
  function renderScreen() {
    if (window.DSBoard) window.DSBoard.startClock();
    if (window.DSBoard && lastData && lastParams) window.DSBoard.render(lastData, lastParams);
  }
  function metricSnapshot() {
    if (!lastData || !lastParams) return '（尚未测算，请先在工作台执行一次测算）';
    const d = lastData, p = lastParams, L = [];
    L.push('数据产品（' + (d.names || []).length + ' 个）：' + (d.names || []).join('、'));
    L.push('经营成本 ' + d.cost.C_op + ' 万元；最高准许收入 ' + d.revenue.R_max + ' 万元（其中准许利润 ' + d.revenue.P_allow + '、税金 ' + d.revenue.T_tax + '）');
    L.push('上限价组合收入 ' + d.value.revenue_cap + ' 万元；合规校验：' + (d.value.ok ? '通过（未超最高准许收入）' : '未通过（已超最高准许收入）'));
    L.push('各产品上限价（元/条）：' + (d.value.p_up || []).map((v, i) => (d.names[i] || ('产品' + (i + 1))) + ' ' + v).join('；'));
    L.push('Shapley 成本分摊（万元）：' + (d.cost.alloc_shapley || []).join('、') + '；均分对照：' + (d.cost.alloc_equal || []).join('、'));
    L.push('收益分配（万元）：' + (d.distribution.parties || []).map((nm, i) => nm + ' ' + d.distribution.share[i]).join('、') + '（分配池 ' + d.distribution.profit_total + '）');
    L.push('关键参数：风险补偿 δ=' + p.delta + '，组合赋权 α=' + p.alpha + '，无风险利率 r_f=' + p.r_f + '，需求弹性 ' + p.elasticity + '，税率 ' + p.tax_rate);
    return L.join('\n');
  }
  const DIAG_TIPS = [
    '组合收入贴近但不超过最高准许收入，是否会被质疑“贴上限定价”？如何说明其合规性？',
    '成本回收率高于 110% 时，如何向监管部门解释成本与利润结构的合理性？',
    'Shapley 分摊与简单均分差异较大时，应如何论证分摊口径的公平性？',
    '敏感性最高的参数是哪一个？若该参数被质疑，应准备什么数据或政策依据支撑？',
    '数据资产入表金额对当期损益的影响是否可持续？是否存在被质疑“利润平滑”的风险？',
  ];
  function aiDiag() {
    const txt = '【数衡 DataScale 指标诊断请求】\n请以公共数据授权运营定价与政府定价监管专家的视角，审阅以下测算结果，指出最可能被评审或监管部门质疑的薄弱点，并给出可直接使用的说明口径与应对建议（不必重复罗列数字）。\n\n' + metricSnapshot();
    try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt); } catch (e) { }
    if ($('aiDiagMsg')) $('aiDiagMsg').innerHTML = '✅ 诊断请求已生成并复制到剪贴板（' + txt.length + ' 字）。粘贴给任意 AI 助手，即可获得薄弱点诊断与说明口径。';
    setStatus('AI 诊断请求已复制 ✓', 'ok');
  }
  function aiDiagTips() {
    if ($('aiDiagMsg')) $('aiDiagMsg').innerHTML = '💡 常见问题清单（可连同诊断请求一起追问 AI）：<br>' + DIAG_TIPS.join('<br>');
  }
  function renderSelChips() {
    const box = $('selChips'); if (!box) return;
    if (selected < 0 || !lastData) { box.innerHTML = '<span class="chip" style="cursor:default">未选中产品</span>'; return; }
    box.innerHTML = `<span class="chip active">已选中：${lastData.names[selected]}</span><button class="chip" id="clearSel">✕ 取消</button>`;
    if ($('clearSel')) $('clearSel').onclick = () => { selected = -1; redrawAll(); renderSelChips(); };
  }
  function renderResults(d, target) {
    lastData = d;
    const host = $(target || 'kpis');
    host.innerHTML = kpiHTML(d);
    animateNums(host);
    if (target) return;
    const p = lastParams || { products: [] };
    const varCost = (p.products || []).map(x => +x.var_cost || 0);
    const sharedAlloc = d.cost.alloc_shapley.map((v, i) => Math.max(0, v - (varCost[i] || 0)));

    drawBar($('chartCost'), d.names, [
      { label: '均分共用成本', data: d.cost.alloc_equal, color: '#93c5fd' },
      { label: 'Shapley 值分摊', data: d.cost.alloc_shapley, color: CC('s1') }], {
      highlight: true, bind: 'chartCost' });
    drawRadar($('chartRadar'), DIMS, d.names.map((nm, i) => ({ label: nm, data: d.cost.s_norm[i], color: SERIES[i % 5] })));
    drawLine($('chartTier'), d.tier.curve.map(x => x.x), d.tier.curve.map(x => x.y), CC('s4'), '使用量（万条）', '累计费用（万元）');
    if ($('twoPartMsg')) {
      const t2 = d.tier.twoPart || {}, sv = d.value.serviceCoef || {};
      const isTwo = (t2.fixed_fee || 0) > 0 || (t2.free_quota || 0) > 0;
      const svcOn = (sv.scen !== 1) || (sv.cplx !== 1);
      let h = isTwo
        ? '两部制：年固定费 <b>' + t2.fixed_fee + '</b> 万元（含免费额度 <b>' + t2.free_quota + '</b> 万条），超出后按阶梯计价。示例——使用 100 万条时：两部制 <b>' + t2.fee100 + '</b> 万元，纯阶梯 ' + t2.pure100 + ' 万元。'
        : '两部制未启用（固定费与免费额度均为 0），当前为纯阶梯累进计费。可在左侧「③ 阶梯计费」填写年固定费与免费额度以启用（对齐贵州“包月/包年”、广州“基础服务费+调用费”模式）。';
      if (svcOn) h += '　服务系数已启用：场景创新 ' + sv.scen + ' × 复杂度 ' + sv.cplx + ' = ' + (sv.scen * sv.cplx).toFixed(2) + '（对齐安徽模式）。';
      $('twoPartMsg').innerHTML = h;
    }
    drawPie($('chartPie'), d.distribution.parties, d.distribution.share);
    drawLine($('chartSens'), d.sens.map(s => (s.delta * 100).toFixed(0) + '%'), d.sens.map(s => s.R_max), CC('s1'), '风险补偿 δ', 'R_max（万元）');
    drawStack($('chartStack'), d.names, [
      { label: '变动成本', data: varCost, color: '#93c5fd' },
      { label: '分摊共用成本', data: sharedAlloc, color: CC('s5') }]);
    let rows = '';
    d.names.forEach((nm, i) => {
      const on = selected === i;
      rows += `<tr style="${on ? 'background:rgba(37,99,235,.10);font-weight:600' : ''}"><td>${nm}</td><td>${d.value.theta[i].toFixed(3)}</td><td>${d.value.p_up[i].toFixed(2)}</td></tr>`;
    });
    $('thetaTable').innerHTML = `<table><thead><tr><th>数据产品</th><th>价值系数 θ</th><th>上限价（元/条）</th></tr></thead><tbody>${rows}</tbody></table>`;
    renderDeviation(d);
    renderSelChips();
  }
  function renderDeviation(d) {          // 65号：实际收入对最高准许收入的偏离度监测
    const box = $('devBox'); if (!box || !d || !d.revenue || !d.revenue.R_max) return;
    const dev = (d.value.revenue_cap - d.revenue.R_max) / d.revenue.R_max * 100;
    const abs = Math.abs(dev), cls = abs <= 10 ? 'ok' : 'bad';
    let msg, act;
    if (abs <= 10) {
      msg = '偏离最高准许收入 ' + dev.toFixed(1) + '%（≤10%）';
      act = '处于容忍区间：可由运营机构自主调整具体收费标准（发改价格〔2025〕65号）';
    } else if (dev > 10) {
      msg = '高于最高准许收入 ' + dev.toFixed(1) + '%（>10%）';
      act = '须由授权主体调整上限收费标准；建议下调基准价、缩减阶梯档位或调低准许利润 δ';
    } else {
      msg = '低于最高准许收入 ' + dev.toFixed(1) + '%（>10%）';
      act = '收入覆盖不足：建议上调基准价或扩大可收费产品范围，保障“补偿成本、合理盈利”';
    }
    box.innerHTML = '<span class="badge ' + cls + '">收入偏离度监测</span> <b>' + msg + '</b><br><span class="hint">' + act + '</span>';
  }
  function renderDistStability() {
    const box = $('distBox'); if (!box) return;
    const rows = $('partyList') ? [...$('partyList').children] : [];
    const parties = rows.map(r => ({
      name: r.querySelector('.a-name').value,
      contrib: +r.querySelector('.a-contrib').value || 0,
      layer: r.querySelector('.a-layer') ? r.querySelector('.a-layer').value : '',
    }));
    if (!parties.length) { box.innerHTML = '<div class="empty">请先添加参与方</div>'; return; }
    const P = +$('profit_total').value || 0;
    if (P <= 0) { box.innerHTML = '<div class="empty">请填写可分配收益</div>'; return; }
    const d = PD.distAlloc(parties, P);
    if (!d) { box.innerHTML = '<div class="empty">分配计算失败</div>'; return; }
    const availIn = $('distAvail') ? +$('distAvail').value || 0 : 0;
    const avail = availIn > 0 ? availIn : P;
    const limited = avail < P - 1e-6;
    const cea = limited ? PD.ceaAlloc(d.layered, avail) : null;
    let tr = '';
    parties.forEach((p, i) => {
      tr += '<tr><td style="text-align:left">' + p.name + '</td><td>' + (d.layerOf[i] || '—') + '</td>' +
        '<td>' + d.layered[i].toFixed(1) + '</td><td>' + d.shapley[i].toFixed(1) + '</td><td>' + d.nucleolus[i].toFixed(1) + '</td>' +
        '<td>' + (limited ? cea[i].toFixed(1) : '—') + '</td></tr>';
    });
    const st = d.coreStable.layered;
    box.innerHTML = '<table><thead><tr><th>参与方</th><th>所属层</th><th>分层 Shapley</th><th>平铺 Shapley</th><th>核仁（迭代）</th><th>CEA（限额）</th></tr></thead><tbody>' + tr + '</tbody></table>' +
      '<p class="hint" style="margin-top:10px;line-height:1.9">' +
      '<span class="badge ' + (st ? 'ok' : 'bad') + '">分配稳定性</span> 主分配（分层 Shapley）最大超额 = <b>' + d.maxEx.layered.toFixed(3) + '</b> 万元，' +
      (st ? '≤ 0，<b>落在博弈核内（稳定）</b>；核仁与之一致，说明分配方案无需修正，具备稳定性保证。'
        : '> 0，未落在核内，建议参考核仁分配调整（核仁最大超额 ' + d.maxEx.nucleolus.toFixed(3) + ' 万元）。') +
      '</p>' +
      '<p class="hint" style="line-height:1.7">方法说明：层间先按“供给—加工—运营—平台”分配、层内再按 Shapley 分配（分层 Shapley，Owen 1977）；核仁采用迭代最小化最大超额逼近（Schmeidler 1969）；当实际可分配总额低于各方主张权益时（如超额收益上缴），自动按 CEA（破产博弈，Aumann-Maschler 1985）同比例分配——受限情形下 CEA 恒等于核仁。</p>';
  }
  /* ================= 数据资产入表测算（财会〔2023〕11号） ================= */
  /* ================= V3.18 数据资产价值评估（成本法 / 收益法 / 市场法） ================= */
  function renderValuation() {
    if (!$('valKpis')) return;
    const g = id => ($(id) ? +$(id).value : 0);
    const params = { valuation: {
      resetCost: g('v_rc'), newRate: g('v_rate') / 100, annualIncome: g('v_a'),
      discountRate: g('v_r') / 100, years: g('v_n'), growth: g('v_g') / 100,
      unitPrice: g('v_p'), quantity: g('v_q'), adjust: g('v_k'),
      wCost: g('v_w1'), wIncome: g('v_w2'), wMarket: g('v_w3')
    } };
    const r = PD.valueThreeMethods(params);
    lastValuation = r;
    $('valKpis').innerHTML =
      '<div class="kpi"><div class="k">成本法估值</div><div class="v">' + r.costVal.toFixed(1) + '<small> 万元</small></div></div>' +
      '<div class="kpi"><div class="k">收益法估值</div><div class="v">' + r.incVal.toFixed(1) + '<small> 万元</small></div></div>' +
      '<div class="kpi"><div class="k">市场法估值</div><div class="v">' + r.mktVal.toFixed(1) + '<small> 万元</small></div></div>' +
      '<div class="kpi"><div class="k">综合评估值</div><div class="v">' + r.combined.toFixed(1) + '<small> 万元</small></div></div>';
    if ($('chartVal')) drawBar($('chartVal'), ['成本法', '收益法', '市场法', '综合评估值'],
      [{ label: '估值(万元)', data: [r.costVal, r.incVal, r.mktVal, r.combined], color: CC('s1') }], {});
    if ($('valTable')) {
      let h = '<table><thead><tr><th>方法</th><th>参数与依据</th><th>估值(万元)</th></tr></thead><tbody>';
      h += '<tr><td>成本法</td><td>' + r.basis.cost + '</td><td>' + r.costVal.toFixed(2) + '</td></tr>';
      h += '<tr><td>收益法</td><td>' + r.basis.income + '</td><td>' + r.incVal.toFixed(2) + '</td></tr>';
      h += '<tr><td>市场法</td><td>' + r.basis.market + '</td><td>' + r.mktVal.toFixed(2) + '</td></tr>';
      h += '<tr><td>综合评估值</td><td>权重 成本 ' + r.weights[0] + ' / 收益 ' + r.weights[1] + ' / 市场 ' + r.weights[2] +
           '；三法区间 ' + r.range[0].toFixed(1) + '–' + r.range[1].toFixed(1) + ' 万元</td><td>' + r.combined.toFixed(2) + '</td></tr>';
      h += '</tbody></table>';
      $('valTable').innerHTML = h;
    }
    setStatus('已按三法完成数据资产价值评估 ✓', 'ok');
  }

  /* ================= V3.18 数据资产质押融资测算 ================= */
  function renderPledge() {
    if (!$('plKpis')) return;
    const g = id => ($(id) ? +$(id).value : 0);
    const params = { pledge: {
      value: g('pl_v'), pledgeRatio: g('pl_ratio') / 100, years: g('pl_years'),
      rate: g('pl_rate') / 100, covReq: g('pl_cov') / 100, warn: g('pl_warn') / 100,
      stress1: g('pl_s1') / 100, stress2: g('pl_s2') / 100
    } };
    const r = PD.pledgeFinance(params);
    lastPledge = r;
    $('plKpis').innerHTML =
      '<div class="kpi"><div class="k">评估价值</div><div class="v">' + r.value.toFixed(1) + '<small> 万元</small></div></div>' +
      '<div class="kpi"><div class="k">可质押价值</div><div class="v">' + r.pledgeable.toFixed(1) + '<small> 万元</small></div></div>' +
      '<div class="kpi"><div class="k">可融资金额</div><div class="v">' + r.loan.toFixed(1) + '<small> 万元</small></div></div>' +
      '<div class="kpi"><div class="k">当期覆盖率</div><div class="v">' + r.coverage.toFixed(2) + '<small> 倍</small></div></div>' +
      '<div class="kpi"><div class="k">预警触发价值</div><div class="v">' + r.warnValue.toFixed(1) + '<small> 万元</small></div></div>';
    if ($('chartPledge')) drawBar($('chartPledge'), ['评估价值', '可质押价值', '可融资额', '预警线价值'],
      [{ label: '金额(万元)', data: [r.value, r.pledgeable, r.loan, r.warnValue], color: CC('s1') }], {});
    if ($('plTable')) {
      let h = '<table><thead><tr><th>压力情景</th><th>资产价值(万元)</th><th>覆盖率(倍)</th><th>是否满足 ' + r.covReq + ' 倍要求</th><th>是否触及预警</th></tr></thead><tbody>';
      r.stress.forEach(function (x) {
        h += '<tr><td>' + (x.drop === 0 ? '基准情景' : '价值下跌 ' + x.drop + '%') + '</td><td>' + x.value.toFixed(1) +
             '</td><td>' + x.coverage.toFixed(2) + '</td><td>' + (x.pass ? '满足 ✓' : '不满足') +
             '</td><td>' + (x.breachWarn ? '已触及 ⚠' : '未触及') + '</td></tr>';
      });
      h += '</tbody></table>';
      $('plTable').innerHTML = h;
    }
    if ($('plMonitor')) {
      let h = '<table><thead><tr><th>监测指标</th><th>数值</th><th>口径说明</th></tr></thead><tbody>';
      h += '<tr><td>当期覆盖率</td><td>' + r.coverage.toFixed(2) + ' 倍</td><td>评估价值 ÷ 融资金额</td></tr>';
      h += '<tr><td>质押率约束可得</td><td>' + r.byRatio.toFixed(1) + ' 万元</td><td>评估价值 × 质押率</td></tr>';
      h += '<tr><td>覆盖率约束可得</td><td>' + r.byCoverage.toFixed(1) + ' 万元</td><td>评估价值 ÷ 最低覆盖率要求</td></tr>';
      h += '<tr><td>价值冗余</td><td>' + r.headroom.toFixed(1) + ' 万元</td><td>评估价值 − 融资额 × 覆盖率要求</td></tr>';
      h += '<tr><td>预警触发价值</td><td>' + r.warnValue.toFixed(1) + ' 万元</td><td>融资额 × 预警线，低于此值触发贷后预警</td></tr>';
      h += '<tr><td>融资利息</td><td>' + r.interest.toFixed(1) + ' 万元</td><td>融资金额 × 利率 × 期限</td></tr>';
      h += '</tbody></table>';
      $('plMonitor').innerHTML = h;
    }
    setStatus('已测算可质押价值与覆盖率 ✓', 'ok');
  }

  function renderAsset() {
    const gv = id => ($('ac_' + id) ? $('ac_' + id).value : '');
    let c0 = +gv('collect') || 0, s0 = +gv('store') || 0, g0 = +gv('govern') || 0, p0 = +gv('process') || 0;
    if (c0 + s0 + g0 + p0 === 0) {          // 未填写时按工作台成本结构自动带入
      const base = (lastParams && +lastParams.shared_cost) || 300;
      const vc = (lastParams && lastParams.products) ? lastParams.products.reduce((a, x) => a + (+x.var_cost || 0), 0) : 0;
      const tot = base + vc;
      c0 = +(tot * 0.20).toFixed(1); s0 = +(tot * 0.15).toFixed(1);
      g0 = +(tot * 0.35).toFixed(1); p0 = +(tot * 0.30).toFixed(1);
      if ($('ac_collect')) $('ac_collect').value = c0;
      if ($('ac_store')) $('ac_store').value = s0;
      if ($('ac_govern')) $('ac_govern').value = g0;
      if ($('ac_process')) $('ac_process').value = p0;
    }
    const conds = ['c1', 'c2', 'c3', 'c4', 'c5'].map(k => {
      const el = $('ac_' + k);
      return (el && el.checked !== undefined) ? !!el.checked : true;
    });
    const params = {
      assetCost: {
        collect: c0, store: s0,
        govern: g0, process: p0,
        researchShare: gv('rd') === '' ? 0.3 : +gv('rd'),
        years: +gv('years') || 3, asInventory: gv('type') === '1',
        method: gv('method') || 'sl',
        residualRate: gv('residual') === '' ? 0 : +gv('residual'),
        totalUnits: +gv('totalunits') || 0, firstUnits: +gv('firstunits') || 0,
        salePrice: +gv('sale') || 0,
        conditions: conds,
        impairTest: {
          fairValue: +gv('fv') || 0, disposalCost: +gv('dcost') || 0,
          cashflows: (gv('cfs') || '').split(/[,，]/).map(x => parseFloat(x)).filter(x => !isNaN(x)),
          rate: gv('rate') === '' ? 0.08 : +gv('rate'),
        },
      },
    };
    const r = PD.assetRecog(params);
    window.__dsAssetState = {params:params, result:r};
    if ($('acKpis')) {
      $('acKpis').innerHTML =
        '<div class="kpi"><div class="k">投入合计</div><div class="v">' + r.total.toFixed(1) + '<small> 万元</small></div></div>' +
        '<div class="kpi"><div class="k">可资本化金额</div><div class="v">' + r.capitalizable.toFixed(1) + '<small> 万元</small></div></div>' +
        '<div class="kpi"><div class="k">' + (r.asInventory ? '存货计量' : '年摊销额') + '</div><div class="v">' + (r.asInventory ? '—' : r.annual.toFixed(1) + '<small> 万元</small>') + '</div></div>' +
        '<div class="kpi ' + (r.saving > 0 ? 'ok' : '') + '"><div class="k">首年利润影响（较全额费用化）</div><div class="v">' + (r.saving >= 0 ? '+' : '') + r.saving.toFixed(1) + '<small> 万元</small></div></div>';
    }
    if ($('acConclusion')) {
      $('acConclusion').innerHTML = '<p style="line-height:1.9;margin:0">按 <span class="badge">财会〔2023〕11号</span> 口径：本批数据资源投入合计 <b>' + r.total.toFixed(1) + '</b> 万元，其中研究阶段／不满足资本化条件的 <b>' + r.expensed.toFixed(1) + '</b> 万元计入当期损益（费用化）；开发阶段满足资本化条件的 <b>' + r.capitalizable.toFixed(1) + '</b> 万元可确认为<b>' + r.caliber + '</b>，资本化比例 <b>' + (r.ratio * 100).toFixed(1) + '%</b>。</p>' +
        (r.asInventory
          ? '<p style="line-height:1.9;margin:8px 0 0">按存货核算时，期末按成本与可变现净值孰低计量；对外销售时结转相应成本。</p>'
          : '<p style="line-height:1.9;margin:8px 0 0">按无形资产核算时，自可供使用起按 <b>' + r.years + '</b> 年直线摊销，年摊销 <b>' + r.annual.toFixed(1) + '</b> 万元；相较全额费用化，首年减少计入损益 <b>' + r.saving.toFixed(1) + '</b> 万元（改善当期利润），同时增加资产总额 ' + r.capitalizable.toFixed(1) + ' 万元。</p>') +
        '<p class="hint" style="line-height:1.7;margin-top:8px">资本化须同时满足五个条件：①完成该无形资产以使其能使用或出售在技术上具有可行性；②具有完成并使用或出售的意图；③能证明其产生经济利益的方式（存在市场或有用性）；④有足够的技术、财务等资源支持完成开发；⑤开发阶段支出能够可靠计量。</p>';
    }
    if ($('acTable')) {
      if (r.asInventory) {
        $('acTable').innerHTML = '<div class="empty">存货口径下不进行摊销，期末按成本与可变现净值孰低计量。</div>';
      } else {
        let tr = '';
        r.schedule.forEach(s => {
          tr += '<tr><td>第 ' + s.year + ' 年</td><td>' + s.amort.toFixed(2) + '</td><td>' + s.accum.toFixed(2) + '</td><td>' + s.nbv.toFixed(2) + '</td></tr>';
        });
        $('acTable').innerHTML = '<table><thead><tr><th>年度</th><th>年摊销额(万元)</th><th>累计摊销(万元)</th><th>期末账面价值(万元)</th></tr></thead><tbody>' + tr + '</tbody></table>';
      }
    }
    if ($('acLedger')) {
      if (r.asInventory || !r.ledger || !r.ledger.length) {
        $('acLedger').innerHTML = '<div class="empty">存货口径下无摊销计划；选择“无形资产”后查看多期账务年表。</div>';
      } else {
        let tr3 = '';
        r.ledger.forEach(l => {
          tr3 += '<tr><td>第 ' + l.year + ' 年</td><td>' + l.beginBv.toFixed(2) + '</td><td>' + l.amort.toFixed(2) + '</td><td>' + (l.impair ? l.impair.toFixed(2) : '—') + '</td><td>' + l.endBv.toFixed(2) + '</td><td>' + l.accum.toFixed(2) + '</td><td>' + l.plImpact.toFixed(2) + '</td></tr>';
        });
        const mName = { sl: '直线法', ddb: '双倍余额递减法', uop: '工作量法' }[r.method] || '直线法';
        $('acLedger').innerHTML = '<table><thead><tr><th>年度</th><th>年初账面价值</th><th>本年摊销</th><th>本年减值</th><th>年末账面价值</th><th>累计摊销</th><th>对损益影响</th></tr></thead><tbody>' + tr3 + '</tbody></table>' +
          '<p class="hint" style="margin-top:8px">摊销方法：' + mName + (r.residual > 0 ? '；预计残值 ' + r.residual.toFixed(2) + ' 万元' : '') + '。发生减值的，其后按减值后账面价值在剩余年限内重新摊销。</p>';
      }
    }
    if ($('acImpair')) {
      const t2 = r.impairTest || {};
      const hasInput = (t2.fv > 0) || (t2.pv > 0);
      $('acImpair').innerHTML = hasInput
        ? '<table><thead><tr><th>步骤</th><th>项目</th><th>金额(万元)</th></tr></thead><tbody>' +
        '<tr><td>①</td><td style="text-align:left">公允价值减处置费用</td><td>' + t2.fvLessCost.toFixed(2) + '</td></tr>' +
        '<tr><td>②</td><td style="text-align:left">预计未来现金流量现值（折现率 ' + (t2.rate * 100).toFixed(1) + '%；现金流 ' + ((t2.cashflows || []).join('、') || '—') + '）</td><td>' + t2.pv.toFixed(2) + '</td></tr>' +
        '<tr><td>③</td><td style="text-align:left"><b>可收回金额（①与②孰高）</b></td><td><b>' + t2.recoverable.toFixed(2) + '</b></td></tr>' +
        '<tr><td>④</td><td style="text-align:left">账面价值</td><td>' + t2.bvBefore.toFixed(2) + '</td></tr>' +
        '<tr><td>⑤</td><td style="text-align:left"><b>应计提减值（④−③，不小于 0）</b></td><td><b>' + t2.impair.toFixed(2) + '</b></td></tr>' +
        '</tbody></table>' + (t2.impair > 0
          ? '<p class="hint" style="margin-top:8px">账面价值高于可收回金额，计提减值准备 ' + t2.impair.toFixed(2) + ' 万元（分录见上表）；减值后按新账面价值在剩余年限内摊销。</p>'
          : '<p class="hint" style="margin-top:8px">账面价值未超过可收回金额，无需计提减值。</p>')
        : '<div class="empty">未填写减值测试参数（公允价值／未来现金流），默认不计提减值。填写左侧“减值-*”参数即可自动测算。</div>';
    }
    if ($('acEntries')) {
      let tr2 = '';
      r.entries.forEach(e => {
        tr2 += '<tr><td style="text-align:left">' + e.d + '</td><td style="text-align:left">' + e.c + '</td><td>' + e.amt.toFixed(2) + '</td><td style="text-align:left">' + e.note + '</td></tr>';
      });
      $('acEntries').innerHTML = '<table><thead><tr><th>借</th><th>贷</th><th>金额(万元)</th><th>说明</th></tr></thead><tbody>' + tr2 + '</tbody></table>' +
        (r.allCond ? '<p class="hint" style="margin-top:8px">五项资本化条件全部满足：开发阶段支出予以资本化。</p>' : '<p class="hint" style="margin-top:8px">⚠ 存在未满足的资本化条件：按准则要求本批支出全部费用化，不确认资产。</p>');
    }
    if ($('acStatements')) {
      let dl = '';
      r.disclosures.forEach(x => { dl += '<li>' + x + '</li>'; });
      $('acStatements').innerHTML =
        '<div class="kpis" style="grid-template-columns:repeat(3,1fr);margin:0">' +
        '<div class="kpi"><div class="k">期末资产影响</div><div class="v">' + r.statements.assetEnd.toFixed(1) + '<small> 万元</small></div></div>' +
        '<div class="kpi ' + (r.statements.plImpact >= 0 ? 'ok' : '') + '"><div class="k">对当期损益影响</div><div class="v">' + (r.statements.plImpact >= 0 ? '+' : '') + r.statements.plImpact.toFixed(1) + '<small> 万元</small></div></div>' +
        '<div class="kpi"><div class="k">投入现金流量</div><div class="v">' + r.statements.cashflow.toFixed(1) + '<small> 万元</small></div></div></div>' +
        '<p class="hint" style="margin-top:10px;line-height:1.8">' + r.statements.note + '</p>' +
        '<p style="margin:10px 0 4px;font-weight:600">附注披露要点（财会〔2023〕11号）：</p><ol style="margin:0;padding-left:22px;line-height:1.9">' + dl + '</ol>';
    }
    const cv = $('chartAsset');
    if (cv && !r.asInventory && r.schedule.length) {
      drawBar(cv, r.schedule.map(s => '第' + s.year + '年'), [
        { label: '年摊销额(万元)', data: r.schedule.map(s => s.amort), color: CC('s1') },
        { label: '期末账面价值(万元)', data: r.schedule.map(s => s.nbv), color: '#a5b4fc' },
      ], {});
    }
    setStatus('入表测算完成 ✓（可资本化 ' + r.capitalizable.toFixed(1) + ' 万元）', 'ok');
  }
  /* ================= 行业场景包 ================= */
  const INDUSTRY_PACKS = {
    finance: { name: '金融（银行/保险/征信）', elasticity: -0.5, delta: 0.05, tax: 0.06, alpha: 0.5, years: 5, rd: 0.25,
      note: '数据刚需、弹性低、客单价高，合规风险补偿取高值',
      rules: [
        { kw: ['征信', '风控', '反欺诈', '授信', 'KYC'], sub: '数据资源——采集成本' },
        { kw: ['合规', '监管报送', '反洗钱', '牌照'], sub: '管理费用' },
      ],
      risk: ['个人金融信息保护（个保法）', '征信业务需持牌（征信业务管理办法）', '金融数据出域须安全评估'] },
    healthcare: { name: '医疗健康', elasticity: -0.4, delta: 0.045, tax: 0.06, alpha: 0.55, years: 8, rd: 0.35,
      note: '研发周期长、数据价值存续久，摊销年限可取 8 年',
      rules: [
        { kw: ['临床', '随访', '基因', '测序', '影像', '样本'], sub: '数据资源——采集成本' },
        { kw: ['脱敏', '匿名化', '去标识化'], sub: '数据资源——治理与加工成本' },
        { kw: ['伦理审查', '知情同意'], sub: '管理费用' },
      ],
      risk: ['人类遗传资源管理条例', '医疗数据分类分级管理', '去标识化后方可流通交易'] },
    transport: { name: '交通物流', elasticity: -1.2, delta: 0.035, tax: 0.06, alpha: 0.45, years: 3, rd: 0.2,
      note: '替代数据源多、时效性强，弹性高、摊销期短',
      rules: [
        { kw: ['轨迹', '车联网', 'GPS', '北斗', '定位', '信号'], sub: '数据资源——采集成本' },
        { kw: ['ETC', '通行', '货运'], sub: '管理费用' },
      ],
      risk: ['地理信息测绘资质要求', '车路数据出境须评估', '位置信息属敏感个人信息'] },
    government: { name: '政务公共数据', elasticity: -0.3, delta: 0.025, tax: 0.06, alpha: 0.6, years: 10, rd: 0.2,
      note: '公益属性强、准许利润受限，δ 取低值、公共价值赋权高',
      rules: [
        { kw: ['政务', '公共数据', '部门协同', '证照', '电子照证'], sub: '数据资源——采集成本' },
        { kw: ['等保', '密评', '安全测评'], sub: '管理费用' },
      ],
      risk: ['授权运营协议约束', '准许收入上限（65号文偏离10%规则）', '原始数据不出域、数据可用不可见'] },
    ecommerce: { name: '电商零售', elasticity: -1.5, delta: 0.04, tax: 0.06, alpha: 0.4, years: 3, rd: 0.3,
      note: '竞争充分、替代性强，弹性最高、数据时效短',
      rules: [
        { kw: ['画像', '埋点', '行为日志', '浏览'], sub: '数据资源——采集成本' },
        { kw: ['标签', '分群', '营销', '投放'], sub: '销售费用' },
      ],
      risk: ['算法推荐备案', '禁止大数据杀熟', '未成年人个人信息保护'] },
    energy: { name: '能源工业', elasticity: -0.7, delta: 0.04, tax: 0.06, alpha: 0.45, years: 6, rd: 0.25,
      note: 'B2B 长协为主，适合两部制；设备侧采集成本占比高',
      rules: [
        { kw: ['传感', '能耗', '抄表', '工况', '设备'], sub: '数据资源——采集成本' },
        { kw: ['检修', '运维', '预测性维护'], sub: '管理费用' },
      ],
      risk: ['关键信息基础设施数据本地化', '工控安全防护要求', '涉企数据出域审批'] },
    research: { name: '科研数据', elasticity: -0.6, delta: 0.03, tax: 0.06, alpha: 0.55, years: 10, rd: 0.5,
      note: '研究阶段占比高，费用化比例上限相应上调',
      rules: [
        { kw: ['实验', '观测', '文献', '样本库'], sub: '数据资源——采集成本' },
        { kw: ['数据库订购', '文献服务'], sub: '管理费用' },
      ],
      risk: ['科学数据汇交制度', '论文关联数据共享规范', '涉及人类受试者须伦理审查'] },
  };
  let indRules = [];
  /* ===== 情景识别：行业自动匹配词库 ===== */
  const INDUSTRY_WORDS = {
    finance: ['征信', '风控', '反欺诈', '授信', '银行', '保险', 'KYC', '反洗钱', '金融', '监管报送'],
    healthcare: ['临床', '医疗', '医院', '随访', '基因', '测序', '影像', '患者', '脱敏', '伦理', '健康'],
    transport: ['物流', '轨迹', '车联网', '货运', 'GPS', '北斗', '快递', '交通', 'ETC', '通行', '运输'],
    government: ['政务', '公共数据', '授权运营', '证照', '电子照证', '市政', '开放平台', '部门协同', '等保', '密评'],
    ecommerce: ['电商', '画像', '营销', '零售', '用户行为', '埋点', '投放', '分群', '购物', '广告'],
    energy: ['能源', '电力', '能耗', '工业', '传感', '电网', '抄表', '工况', '机组', '储能'],
    research: ['科研', '实验', '论文', '样本库', '观测', '学术', '文献', '实验室', '课题', '科学数据'],
  };
  function industryGuessText(txt) {
    const t = String(txt || '');
    let best = { id: '', score: 0, hits: [] };
    Object.keys(INDUSTRY_WORDS).forEach(id => {
      const hits = INDUSTRY_WORDS[id].filter(w => t.indexOf(w) >= 0);
      if (hits.length > best.score) best = { id, score: hits.length, hits };
    });
    return best;
  }
  function industryAuto() {
    const names = [];
    const box = $('productList');
    if (box && box.querySelectorAll) box.querySelectorAll('.p-name').forEach(i => { if (i.value) names.push(i.value); });
    vchItems.forEach(it => { if (it.text) names.push(it.text); });
    const g = industryGuessText(names.join('　'));
    if (!g.id || g.score < 1) { setStatus('未检测到明确的行业信号，请手动选择行业场景，或先录入产品名称／凭证票面文字', 'err'); return; }
    applyIndustry(g.id, '🎯 情景识别命中 <b>' + INDUSTRY_PACKS[g.id].name + '</b>（依据：' + g.hits.join('、') + '，共 ' + g.score + ' 个信号词）<br>');
  }
  function getSubjectRules() { return indRules.concat(SUBJECT_RULES); }
  function applyIndustry(id, autoNote) {
    const p = INDUSTRY_PACKS[id];
    const msg = $('indMsg');
    if (!p) {
      indRules = [];
      if (msg) msg.innerHTML = '已切换为<b>通用场景</b>：行业参数与科目词库已恢复默认。';
      return;
    }
    if ($('indSel')) $('indSel').value = id;
    if ($('elasticity')) $('elasticity').value = String(p.elasticity);
    if ($('delta')) $('delta').value = String(p.delta);
    if ($('tax_rate')) $('tax_rate').value = String(p.tax);
    if ($('alpha')) $('alpha').value = String(p.alpha);
    if ($('ac_years')) $('ac_years').value = String(p.years);
    if ($('ac_rd')) $('ac_rd').value = String(p.rd);
    indRules = p.rules.slice();
    if (msg) msg.innerHTML = (autoNote || '') + '<b>📦 ' + p.name + '</b>　' + p.note + '<br>' +
      '已填入默认参数：弹性 <b>' + p.elasticity + '</b>／风险补偿 δ <b>' + p.delta + '</b>／摊销年限 <b>' + p.years + ' 年</b>／研究阶段占比 <b>' + p.rd + '</b>（可手工调整）<br>' +
      '行业科目词库已启用：' + p.rules.map(r => r.kw.join('／') + ' → ' + r.sub).join('；') + '<br>' +
      '<b>合规要点</b>：' + p.risk.map(r => '☑ ' + r).join('　');
    run();
  }
  /* ================= 凭证照片导入与智能入账 ================= */
  const SUBJECT_RULES = [
    { kw: ['数据采集', '采集费', '采集成本', '采集'], sub: '数据资源——采集成本' },
    { kw: ['存储', '云服务', '服务器', '存算', '机房'], sub: '数据资源——存储成本' },
    { kw: ['治理', '清洗', '标注', '加工', '融合'], sub: '数据资源——治理与加工成本' },
    { kw: ['研发', '技术开发', '开发'], sub: '研发支出——资本化支出' },
    { kw: ['咨询', '审计', '法律', '会议', '办公'], sub: '管理费用' },
    { kw: ['差旅', '交通', '住宿', '机票', '车票'], sub: '管理费用——差旅费' },
    { kw: ['工资', '薪酬', '劳务', '人员'], sub: '应付职工薪酬' },
    { kw: ['手续费', '利息', '汇兑'], sub: '财务费用' },
    { kw: ['银行', '转账', '付款', '汇款'], sub: '银行存款' },
    { kw: ['现金'], sub: '库存现金' },
    { kw: ['应付'], sub: '应付账款' },
    { kw: ['收入', '服务费', '销售', '收费'], sub: '主营业务收入' },
    { kw: ['增值税', '税款', '税费', '税金'], sub: '应交税费' },
  ];
  let vchItems = [];
  function vchAddFiles(files) {
    if (typeof FileReader === 'undefined') return;
    const arr = Array.prototype.slice.call(files || []);
    arr.forEach(f => {
      if (!/^image\//.test(f.type || '')) return;
      const rd = new FileReader();
      rd.onload = () => {
        vchItems.push({ name: f.name, dataUrl: rd.result, text: '', entry: null });
        renderVchList();
      };
      rd.readAsDataURL(f);
    });
  }
  function renderVchList() {
    const box = $('vchList'); if (!box) return;
    if (!vchItems.length) { box.innerHTML = '<div class="empty">尚未添加凭证照片</div>'; return; }
    let h = '';
    vchItems.forEach((it, i) => {
      h += '<div style="display:flex;gap:8px;align-items:flex-start;border:1px solid var(--border,#e2e8f0);border-radius:8px;padding:8px">' +
        '<img src="' + it.dataUrl + '" alt="凭证" style="width:64px;height:64px;object-fit:cover;border-radius:6px;flex-shrink:0">' +
        '<input type="text" class="vch-text" data-i="' + i + '" placeholder="票面文字（如：数据采集服务费 30000元）" value="' + String(it.text || '').replace(/"/g, '&quot;') + '" style="flex:1">' +
        '<button class="chip" data-vdel="' + i + '">🗑</button></div>';
    });
    box.innerHTML = h;
    box.querySelectorAll('.vch-text').forEach(inp => {
      inp.oninput = () => { const i = +inp.getAttribute('data-i'); if (vchItems[i]) vchItems[i].text = inp.value; };
    });
    box.querySelectorAll('[data-vdel]').forEach(b => {
      b.onclick = () => { vchItems.splice(+b.getAttribute('data-vdel'), 1); renderVchList(); renderVchTable(); };
    });
  }
  function vchAmount(t) {
    // 多级优先提取金额，避免把发票号/日期/税号误当金额
    let s = String(t || '').replace(/[0-9]{4}[-./年][0-9]{1,2}[-./月][0-9]{1,2}日?/g, ' '); // 先剔除日期
    const conv = (v, u) => { v = parseFloat(String(v).replace(/[,，]/g, '')); if (!isFinite(v)) return 0; if (u === '万元' || u === '万') v *= 10000; return v; };
    const fix = v => Math.round(v * 100) / 100;
    let m;
    m = s.match(/(?:价税合计|合计|价款|小写|金额|费用|费)[:：为]?\s*[¥￥]?\s*([0-9][0-9,，]*(?:\.[0-9]{1,2})?)\s*(万元|万|元)?/);
    if (m) { const v = conv(m[1], m[2]); if (v >= 1) return fix(v); }        // 1) 显式金额标记
    m = s.match(/[¥￥]\s*([0-9][0-9,，]*(?:\.[0-9]{1,2})?)/);
    if (m) { const v = conv(m[1], ''); if (v >= 1) return fix(v); }          // 2) 货币符号紧邻
    m = s.match(/([0-9][0-9,，]*(?:\.[0-9]{1,2})?)\s*(万元|万|元)/);
    if (m) { const v = conv(m[1], m[2]); if (v >= 1) return fix(v); }        // 3) 带“元/万元”单位
    const cands = [];                                                          // 4) 兜底：剔除疑似发票号/税号（≥9位无小数点）后取最大
    const re = /([0-9][0-9,，]*(?:\.[0-9]{1,2})?)/g; let mm;
    while ((mm = re.exec(s)) !== null) {
      const raw = mm[1].replace(/[,，]/g, '');
      if (raw.indexOf('.') < 0 && raw.length >= 9) continue;
      const v = parseFloat(raw); if (isFinite(v) && v >= 1) cands.push(v);
    }
    if (!cands.length) return 0;
    const mx = Math.max.apply(null, cands);
    if (mx < 10 && s.length > 12) return 0; // 长文本中孤立小数字大概率是 OCR 噪声
    return fix(mx);
  }
  function parseVchText(text) {
    const t = String(text || '');
    if (!t.trim()) return null;
    const amt = vchAmount(t);
    let dr = '', note = '';
    for (const r of getSubjectRules()) {
      const hit = r.kw.find(k => t.indexOf(k) >= 0);
      if (hit) { dr = r.sub; note = hit; break; }
    }
    if (!dr) { dr = '管理费用'; note = '未匹配（默认）'; }
    let cr = '银行存款';
    if (dr === '银行存款' || dr === '库存现金') {
      cr = '主营业务收入';
      note = '收款（贷方计入收入）';
    } else if (dr === '主营业务收入') {
      cr = '主营业务收入'; dr = '银行存款'; note = '收入类';
    }
    if (!amt) note = '⚠ 金额未识别，请人工补录';
    return { dr, cr, amt: Math.round(amt * 100) / 100, note };
  }
  // ===== AI 照片识别（OCR 可选增强）：动态加载 Tesseract.js，失败自动回退手动输入，不破坏单文件离线特性 =====
  let vchOcrBusy = false;
  function loadTesseract() {
    if (typeof Tesseract !== 'undefined' && Tesseract.createWorker) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let done = false;
      const ok = () => { if (!done) { done = true; resolve(); } };
      const bad = (msg) => { if (!done) { done = true; reject(new Error(msg)); } };
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
      s.onload = ok;
      s.onerror = () => bad('OCR 引擎（Tesseract.js）加载失败');
      document.head.appendChild(s);
      setTimeout(() => bad('OCR 引擎加载超时（30 秒）'), 30000);
    });
  }
  function vchEstimateSkew(cv) {
    // 倾斜角估计（投影剖面方差法）：在 300px 缩小图上，对候选角度旋转后统计“每行暗像素数”的方差，
    // 文字行最水平（行投影分离最好）时方差最大，先 ±2° 粗搜再 0.5° 细搜
    const sw = 300, sh = Math.max(1, Math.round(cv.height * 300 / cv.width));
    const small = document.createElement('canvas'); small.width = sw; small.height = sh;
    small.getContext('2d').drawImage(cv, 0, 0, sw, sh);
    const tryAngle = deg => {
      const c2 = document.createElement('canvas'); c2.width = sw; c2.height = sh;
      const x2 = c2.getContext('2d');
      x2.fillStyle = '#ffffff'; x2.fillRect(0, 0, sw, sh);
      x2.save(); x2.translate(sw / 2, sh / 2); x2.rotate(deg * Math.PI / 180); x2.drawImage(small, -sw / 2, -sh / 2); x2.restore();
      const d = x2.getImageData(0, 0, sw, sh).data;
      const proj = new Array(sh).fill(0);
      for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
        const i = (y * sw + x) * 4;
        if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 128) proj[y]++;
      }
      let mean = 0; for (let y = 0; y < sh; y++) mean += proj[y]; mean /= sh;
      let va = 0; for (let y = 0; y < sh; y++) { const df = proj[y] - mean; va += df * df; }
      return va;
    };
    let best = 0, bestScore = -1;
    for (let deg = -8; deg <= 8; deg += 2) { const sc = tryAngle(deg); if (sc > bestScore) { bestScore = sc; best = deg; } }
    for (let deg = best - 2; deg <= best + 2; deg += 0.5) {
      const sc = tryAngle(deg); if (sc > bestScore) { bestScore = sc; best = deg; }
    }
    return best;
  }
  function vchRotate(cv, deg) {
    const rad = deg * Math.PI / 180, w = cv.width, h = cv.height;
    const nw = Math.round(Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad)));
    const nh = Math.round(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)));
    const c2 = document.createElement('canvas'); c2.width = nw; c2.height = nh;
    const x2 = c2.getContext('2d');
    x2.fillStyle = '#ffffff'; x2.fillRect(0, 0, nw, nh);
    x2.save(); x2.translate(nw / 2, nh / 2); x2.rotate(rad); x2.drawImage(cv, -w / 2, -h / 2); x2.restore();
    return c2;
  }
  function vchSauvola(cv, k) {
    // Sauvola 自适应二值化（积分图实现）：对光照不均/阴影场景远优于全局阈值
    const w = cv.width, h = cv.height, ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, w, h), px = d.data;
    const W1 = w + 1;
    const sum = new Float64Array(W1 * (h + 1)), sq = new Float64Array(W1 * (h + 1));
    for (let y = 0; y < h; y++) {
      let rs = 0, rq = 0;
      for (let x = 0; x < w; x++) {
        const v = px[(y * w + x) * 4];
        rs += v; rq += v * v;
        sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + rs;
        sq[(y + 1) * W1 + x + 1] = sq[y * W1 + x + 1] + rq;
      }
    }
    const K = k || 0.3, R = 128;
    const win = Math.max(15, Math.round(Math.min(w, h) / 24)) | 1, half = win >> 1;
    const out = ctx.createImageData(w, h), po = out.data;
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - half), y1 = Math.min(h - 1, y + half);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - half), x1 = Math.min(w - 1, x + half);
        const area = (y1 - y0 + 1) * (x1 - x0 + 1);
        const s = sum[(y1 + 1) * W1 + x1 + 1] - sum[y0 * W1 + x1 + 1] - sum[(y1 + 1) * W1 + x0] + sum[y0 * W1 + x0];
        const q = sq[(y1 + 1) * W1 + x1 + 1] - sq[y0 * W1 + x1 + 1] - sq[(y1 + 1) * W1 + x0] + sq[y0 * W1 + x0];
        const m = s / area;
        const sd = Math.sqrt(Math.max(0, q / area - m * m));
        const T = m * (1 + K * (sd / R - 1));
        const i = (y * w + x) * 4;
        const v = px[i] < T ? 0 : 255;
        po[i] = po[i + 1] = po[i + 2] = v; po[i + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
    return cv;
  }
  function vchClean(r) {
    // 识别文本清洗 + 常见混淆修正（金额数字段 O/o→0；¥ 常被误识为“半/羊”，删除不影响金额提取）
    let s = String((r.data && r.data.text) || '');
    s = s.replace(/([0-9])[Oo]([0-9])/g, '$10$2').replace(/[半羊](?=[0-9])/g, '');
    s = s.replace(/[ \t]/g, '').replace(/\n{2,}/g, '\n').trim();
    return s;
  }
  function vchPreprocess(img) {
    // 预处理：缩放到 OCR 友好宽度 + 倾斜自动矫正 + 灰度化 + 3×3 中值滤波 + 1%~99% 分位线性对比度拉伸
    const maxW = 1600;
    const scale = img.width > maxW ? maxW / img.width : (img.width < 800 ? Math.min(2, 1600 / img.width) : 1);
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    let cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0, w, h);
    // 倾斜自动矫正：先在缩小图上估计角度，再旋转主图
    try {
      const ang = vchEstimateSkew(cv);
      if (ang && Math.abs(ang) >= 0.5) cv = vchRotate(cv, ang);
    } catch (eSkew) { /* 矫正失败不影响主流程 */ }
    try {
      const d = ctx.getImageData(0, 0, w, h); const px = d.data;
      const gray = new Uint8Array(w * h);
      for (let idx = 0, i = 0; idx < w * h; idx++, i += 4) {
        const g = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
        gray[idx] = g;
      }
      // 3×3 中值滤波：去椒盐噪声/污点，实测可显著提升票据 OCR 稳定性
      const med = new Uint8Array(w * h);
      const nb = new Array(9);
      for (let y2 = 0; y2 < h; y2++) {
        const ya = Math.max(0, y2 - 1), yb = Math.min(h - 1, y2 + 1);
        for (let x2 = 0; x2 < w; x2++) {
          const xa = Math.max(0, x2 - 1), xb = Math.min(w - 1, x2 + 1);
          let n = 0;
          for (let yy = ya; yy <= yb; yy++) for (let xx = xa; xx <= xb; xx++) nb[n++] = gray[yy * w + xx];
          for (let a = 1; a < n; a++) { const key = nb[a]; let b = a - 1; while (b >= 0 && nb[b] > key) { nb[b + 1] = nb[b]; b--; } nb[b + 1] = key; }
          med[y2 * w + x2] = nb[n >> 1];
        }
      }
      const hist = new Array(256).fill(0);
      for (let idx = 0, i = 0; idx < w * h; idx++, i += 4) { px[i] = px[i + 1] = px[i + 2] = med[idx]; hist[med[idx]]++; }
      const total = w * h; let lo = 0, hi = 255, acc = 0;
      for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.01) { lo = v; break; } }
      acc = 0;
      for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.01) { hi = v; break; } }
      if (hi > lo + 10) {
        const k = 255 / (hi - lo);
        for (let i = 0; i < px.length; i += 4) {
          let g = Math.round((px[i] - lo) * k); g = g < 0 ? 0 : g > 255 ? 255 : g;
          px[i] = px[i + 1] = px[i + 2] = g;
        }
      }
      ctx.putImageData(d, 0, 0);
    } catch (e) { /* 本地图片一般无跨域问题；异常时直接用缩放原图 */ }
    return cv;
  }
  async function vchOcr() {
    if (vchOcrBusy) return;
    const items = vchItems.filter(x => x.dataUrl);
    if (!items.length) { setStatus('请先上传凭证照片，再点击“AI 识别照片（OCR）”', 'err'); return; }
    vchOcrBusy = true;
    try {
      setStatus('正在加载 OCR 引擎（首次使用需联网下载约 2–5 MB 中文语言包，之后走浏览器缓存）…');
      await loadTesseract();
    } catch (e) {
      vchOcrBusy = false;
      setStatus('❌ ' + e.message + '：当前处于离线/弱网环境，请在每张凭证下方直接输入票面文字，功能不受影响', 'err');
      return;
    }
    let worker = null;
    try {
      worker = await Tesseract.createWorker('chi_sim', 1, {
        logger: m => { if (m && m.status && m.progress != null) setStatus('AI 识别中：' + m.status + ' ' + Math.round(m.progress * 100) + '%'); }
      });
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        setStatus('AI 识别第 ' + (i + 1) + ' / ' + items.length + ' 张（' + (it.name || '凭证') + '）…');
        const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('图片解码失败')); im.src = it.dataUrl; });
        setStatus('AI 识别第 ' + (i + 1) + ' / ' + items.length + ' 张（' + (it.name || '凭证') + '）…');
        // 双变体识别择优：变体1=矫正+灰度+中值+拉伸；变体2=Sauvola 自适应二值化；按 OCR 置信度取优
        const cvMain = vchPreprocess(img);
        let cvBin = null;
        try {
          cvBin = document.createElement('canvas'); cvBin.width = cvMain.width; cvBin.height = cvMain.height;
          cvBin.getContext('2d').drawImage(cvMain, 0, 0);
          vchSauvola(cvBin);
        } catch (eBin) { cvBin = null; }
        const r1 = await worker.recognize(cvMain);
        const r2 = cvBin ? await worker.recognize(cvBin) : null;
        const t1 = vchClean(r1), t2 = r2 ? vchClean(r2) : '';
        const c1 = (r1.data && r1.data.confidence) || 0, c2 = r2 ? ((r2.data && r2.data.confidence) || 0) : 0;
        const txt = (c2 > c1 + 3 && t2) ? t2 : (t1 || t2);
        if (txt) it.text = txt;
      }
      renderVchList();
      industryAuto();
      setStatus('AI 识别完成：' + items.length + ' 张照片的票面文字已自动填入，请人工核对后点击“智能识别并生成分录”', 'ok');
      vchRun();
    } catch (e) {
      setStatus('❌ AI 识别失败：' + e.message + '。已保留照片，可手动输入票面文字', 'err');
    } finally {
      if (worker) { try { await worker.terminate(); } catch (e2) {} }
      vchOcrBusy = false;
    }
  }
  function vchRun() {
    if (!vchItems.length) { setStatus('请先添加凭证照片或输入票面文字', 'err'); return; }
    const hasText = vchItems.some(x => (x.text || '').trim());
    if (!hasText) { setStatus('请输入票面文字（每张凭证一行，如：数据采集服务费 30000元）', 'err'); return; }
    vchItems.forEach(it => { it.entry = parseVchText(it.text); });
    renderVchTable();
    const n = vchItems.filter(x => x.entry).length;
    setStatus('已识别 ' + n + ' 张凭证并生成记账凭证 ✓', 'ok');
  }
  function renderVchTable() {
    const box = $('vchTable'); if (!box) return;
    const items = vchItems.filter(x => x.entry);
    if (!items.length) { box.innerHTML = '<div class="empty">尚无识别结果：添加凭证照片并输入票面文字后点击“智能识别并生成分录”。</div>'; return; }
    let tr = '', drT = 0, crT = 0;
    items.forEach((it, i) => {
      const e = it.entry;
      drT += e.amt; crT += e.amt;
      tr += '<tr><td>' + (i + 1) + '</td><td style="text-align:left">' + (it.name || '凭证') + '</td>' +
        '<td style="text-align:left">' + e.dr + '</td><td style="text-align:left">' + e.cr + '</td>' +
        '<td>' + (e.amt ? e.amt.toFixed(2) : '<span class="badge bad">待补录</span>') + '</td><td style="text-align:left">' + e.note + '</td></tr>';
    });
    const balanced = Math.abs(drT - crT) < 0.005;
    box.innerHTML = '<table><thead><tr><th>#</th><th>凭证</th><th>借方科目</th><th>贷方科目</th><th>金额(元)</th><th>匹配依据</th></tr></thead><tbody>' + tr + '</tbody></table>' +
      '<p class="hint" style="margin-top:8px">借方合计 <b>' + drT.toFixed(2) + '</b> 元　｜　贷方合计 <b>' + crT.toFixed(2) + '</b> 元　' +
      '<span class="badge ' + (balanced ? 'ok' : 'bad') + '">' + (balanced ? '借贷平衡' : '不平衡') + '</span></p>' +
      '<p class="hint" style="line-height:1.7">识别方式：按科目关键词库匹配借方科目（数据资源／研发支出／管理费用／应付职工薪酬等；选择行业场景后优先匹配行业专属词库），贷方默认“银行存款”；金额取票面文字中的最大金额（支持“万元”换算）。点击“AI 识别照片”可自动识别票面文字（OCR，需联网加载引擎）。识别结果务必人工复核后使用。</p>';
  }
  function vchCsv() {
    const items = vchItems.filter(x => x.entry);
    if (!items.length) { setStatus('尚无识别结果可导出', 'err'); return; }
    let csv = '序号,凭证,借方科目,贷方科目,金额(元),匹配依据\n';
    items.forEach((it, i) => {
      const e = it.entry;
      csv += [(i + 1), (it.name || '凭证'), e.dr, e.cr, e.amt, e.note].join(',') + '\n';
    });
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '凭证台账.csv'; a.click();
    setStatus('凭证台账已导出 ✓', 'ok');
  }
  function vchCopy() {
    const items = vchItems.filter(x => x.entry);
    if (!items.length) { setStatus('尚无识别结果可复制', 'err'); return; }
    const txt = items.map((it, i) => (i + 1) + '. 借：' + it.entry.dr + '　贷：' + it.entry.cr + '　金额 ' + it.entry.amt.toFixed(2) + ' 元').join('\n');
    if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => setStatus('凭证台账已复制 ✓', 'ok'), () => setStatus('复制失败，请手动选择', 'err'));
    } else setStatus('已生成台账文本（受浏览器限制未能自动复制）', 'busy');
  }
  function vchClear() { vchItems = []; renderVchList(); renderVchTable(); setStatus('已清空凭证', 'ok'); }
  /* ================= 65 号文合规检查清单 ================= */
  function renderCompliance(d) {
    const box = $('complianceBox'); if (!box || !d) return;
    const p = lastParams || {};
    const rmax = d.revenue.R_max || 0;
    const dev = rmax > 0 ? (d.value.revenue_cap - rmax) / rmax : 0;
    const abs = Math.abs(dev);
    const rf = +(p.r_f || 0), delta = +(p.delta || 0);
    const items = [
      ['定价范围与管理权限', true, '公益类免费提供、产业类可收取公共数据运营服务费；实行政府指导价管理（须由授权主体按定价目录履行程序）'],
      ['最高准许收入口径', true, '按“经营成本＋准许利润＋税金”核定 = ' + rmax + ' 万元（C_op ' + d.cost.C_op + ' ＋ 准许利润 ' + d.revenue.P_allow + ' ＋ 税金 ' + d.revenue.T_tax + '）'],
      ['准许利润率 ≤ 国债收益率＋6 个百分点', delta <= 0.06 + 1e-9, 'r = r_f ' + (rf * 100).toFixed(2) + '% ＋ δ ' + (delta * 100).toFixed(2) + '% = ' + (d.revenue.r * 100).toFixed(2) + '%（δ 上限 6%）'],
      ['上限价组合收入 ≤ 最高准许收入', d.value.ok, '组合收入 ' + d.value.revenue_cap + ' 万元 vs R_max ' + rmax + ' 万元'],
      ['收入偏离度 ≤ 10%（调整规则）', abs <= 0.1, '当前偏离 ' + (dev * 100).toFixed(1) + '%；' + (abs <= 0.1 ? '在容忍区间，可由运营机构自主调整具体收费标准' : '超出 10%，须由授权主体调整上限收费标准')],
      ['运营机构单独核算', true, '制度要求，需对授权运营业务单独核算成本与收入（平台可导出成本与收入明细支撑）'],
      ['收费项目清单与标准公示', true, '制度要求，需公示收费项目清单与标准、建立异议处理机制'],
      ['评估调整周期原则上不超过 3 年', true, '可用“政策沙盘 → 多期收入预测”辅助年度评估'],
    ];
    let tr = '';
    items.forEach(it => {
      tr += '<tr><td style="text-align:center">' + (it[1] ? '<span class="badge ok">符合</span>' : '<span class="badge bad">需调整</span>') + '</td>' +
        '<td style="text-align:left"><b>' + it[0] + '</b></td><td style="text-align:left">' + it[2] + '</td></tr>';
    });
    box.innerHTML = '<table><thead><tr><th style="width:72px">状态</th><th>检查项</th><th>说明</th></tr></thead><tbody>' + tr + '</tbody></table>' +
      '<p class="hint" style="margin-top:8px">依据《关于建立公共数据资源授权运营价格形成机制的通知》（发改价格〔2025〕65号）逐条对照；“运营机构单独核算”“收费公示”为管理要求，需以制度文本与公示材料落实。</p>';
  }
  /* ================= 多期收入预测（3 年） ================= */
  function drawTornado(cv, items) {
    if (!cv) return;
    const { ctx, w, h } = setup(cv);
    const padL = 96, padR = 42, padT = 26, padB = 34;
    const pw = w - padL - padR, ph = h - padT - padB;
    let vmax = 1;
    items.forEach(it => { vmax = Math.max(vmax, Math.abs(it.low), Math.abs(it.high)); });
    vmax *= 1.25;
    const xOf = v => padL + pw * (v + vmax) / (2 * vmax);
    ctx.strokeStyle = CC('grid'); ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const v = -vmax + 2 * vmax * i / 4, x = xOf(v);
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      ctx.fillStyle = CC('axis'); ctx.font = '10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText((v > 0 ? '+' : '') + v.toFixed(0) + '%', x, padT + ph + 14);
    }
    const x0 = xOf(0);
    ctx.strokeStyle = CC('axis'); ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(x0, padT); ctx.lineTo(x0, padT + ph); ctx.stroke();
    const gh = ph / (items.length || 1);
    items.forEach((it, i) => {
      const y0 = padT + gh * i + gh * 0.24, bh = gh * 0.52;
      ctx.fillStyle = '#475569'; ctx.font = '10.5px sans-serif'; ctx.textAlign = 'right';
      ctx.fillText(it.nm.length > 8 ? it.nm.slice(0, 8) : it.nm, padL - 8, y0 + bh / 2 + 3.5);
      const xl = xOf(Math.min(0, it.low)), xr = xOf(Math.max(0, it.high));
      ctx.fillStyle = it.low < 0 || it.high < 0 ? CC('bad') : '#22c55e';
      ctx.globalAlpha = .82;
      ctx.fillRect(xl, y0, Math.max(xr - xl, 2), bh);
      ctx.globalAlpha = 1;
      cv.__hit.rects.push({ x: xl, y: y0, w: Math.max(xr - xl, 2), h: bh, tip: '<b>' + it.nm + ' ±20%</b><br>组合收入变化：' + it.low.toFixed(1) + '% ~ +' + it.high.toFixed(1) + '%' });
      ctx.fillStyle = '#0f172a'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText((it.low >= 0 ? '+' : '') + it.low.toFixed(1) + '%', xOf(it.low), y0 + bh / 2 + 3.5);
      ctx.fillText('+' + it.high.toFixed(1) + '%', xOf(it.high), y0 + bh / 2 + 3.5);
    });
    ctx.fillStyle = CC('mut'); ctx.font = '10.5px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('条越长 → 结果对该参数越敏感；按影响幅度降序排列', padL, h - 6);
  }
  function runTornado() {
    const cv = $('chartTornado'); if (!cv || !lastParams || !lastData) return;
    try {
      const base = lastData.value.revenue_cap || 0;
      if (base <= 0) return;
      const defs = [
        { nm: '共用固定成本', k: 'shared_cost' },
        { nm: '需求弹性', k: 'elasticity' },
        { nm: '风险补偿 δ', k: 'delta' },
        { nm: '赋权系数 α', k: 'alpha' },
      ];
      const items = defs.map(def => {
        const out = [];
        [-0.2, 0.2].forEach(f => {
          const p2 = JSON.parse(JSON.stringify(lastParams));
          p2[def.k] = (lastParams[def.k] || 0) * (1 + f);
          const r = PD.computeAll(p2);
          out.push((r.value.revenue_cap - base) / base * 100);
        });
        return { nm: def.nm, low: out[0], high: out[1] };
      });
      items.sort((a, b) => Math.max(Math.abs(b.low), Math.abs(b.high)) - Math.max(Math.abs(a.low), Math.abs(a.high)));
      drawTornado(cv, items);
    } catch (e) { /* 敏感性分析失败不影响主测算 */ }
  }
  function renderForecast() {
    const box = $('fcBox'); if (!box || !lastData) return;
    const base = { revenue_cap: lastData.value.revenue_cap, R_max: lastData.revenue.R_max, eps: lastData.adjust.eps };
    const gQ = ($('fc_q') && $('fc_q').value !== '') ? +$('fc_q').value / 100 : 0.15;
    const gP = ($('fc_p') && $('fc_p').value !== '') ? +$('fc_p').value / 100 : 0;
    const rows = PD.forecastRev({ forecast: { qGrowth: gQ, pGrowth: gP } }, base);
    let tr = '';
    rows.forEach(r => {
      tr += '<tr><td>第 ' + r.year + ' 年</td><td>' + r.rev.toFixed(1) + '</td><td>' + (r.dev * 100).toFixed(1) + '%</td><td>' +
        (r.trigger ? '<span class="badge bad">触发调整</span>' : '<span class="badge ok">正常</span>') + '</td></tr>';
    });
    box.innerHTML = '<table><thead><tr><th>年度</th><th>预测收入(万元)</th><th>对 R_max 偏离</th><th>调整提示</th></tr></thead><tbody>' + tr + '</tbody></table>' +
      '<p class="hint" style="margin-top:8px">预测口径：收入 = 当前组合收入 ×（1＋价格年调整）<sup>y</sup> ×（1＋用量年增长）<sup>y</sup> ×（1＋弹性×价格调整）<sup>y</sup>，R_max 按当前参数不变；用于 65 号文“定期评估调整”的前瞻判断。</p>';
    const cv = $('chartForecast');
    if (cv) {
      const labels = ['当前'].concat(rows.map(r => '第' + r.year + '年'));
      drawBar(cv, labels, [
        { label: '预测收入(万元)', data: [base.revenue_cap].concat(rows.map(r => r.rev)), color: CC('s1') },
        { label: '最高准许收入 R_max(万元)', data: labels.map(() => base.R_max), color: CC('grid2') },
      ], {});
    }
  }
  function run() {
    try {
      lastParams = collect();
      const warns = validate(lastParams);
      const data = PD.computeAll(lastParams);
      renderResults(data, null);
      renderDistStability();
      renderCompliance(data);
      renderForecast();
      runTornado();
      bindAll();
      saveParams();
      const st = warns.length ? ('⚠ ' + warns[0] + (warns.length > 1 ? '，共 ' + warns.length + ' 项' : '')) : '测算完成 ✓';
      setStatus(st, warns.length ? 'busy' : 'ok');
    } catch (e) { setStatus('出错：' + e.message, 'err'); }
  }
  let bound = false;
  function bindAll() {
    if (bound) return; bound = true;
    const map = {
      chartCost: () => drawBar($('chartCost'), lastData.names, [
        { label: '均分共用成本', data: lastData.cost.alloc_equal, color: '#93c5fd' },
        { label: 'Shapley 值分摊', data: lastData.cost.alloc_shapley, color: CC('s1') }], { highlight: true }),
      chartStack: () => { const vc = (lastParams.products || []).map(x => +x.var_cost || 0); const sa = lastData.cost.alloc_shapley.map((v, i) => Math.max(0, v - (vc[i] || 0))); drawStack($('chartStack'), lastData.names, [{ label: '变动成本', data: vc, color: '#93c5fd' }, { label: '分摊共用成本', data: sa, color: CC('s5') }]); },
      chartRadar: () => drawRadar($('chartRadar'), DIMS, lastData.names.map((nm, i) => ({ label: nm, data: lastData.cost.s_norm[i], color: SERIES[i % 5] }))),
      chartPie: () => drawPie($('chartPie'), lastData.distribution.parties, lastData.distribution.share),
    };
    if (document.getElementById('chartCost')) bindInteract($('chartCost'), redrawAll);
    if (document.getElementById('chartStack')) bindInteract($('chartStack'), redrawAll);
    if (document.getElementById('chartRadar')) bindInteract($('chartRadar'), redrawAll);
    if (document.getElementById('chartPie')) bindInteract($('chartPie'), redrawAll);
    const exs = document.getElementsByClassName ? document.getElementsByClassName('ex') : [];
    for (let i = 0; i < exs.length; i++) {
      exs[i].onclick = function () { openModal(this.getAttribute('data-cv'), this.getAttribute('data-title')); };
    }
  }
  function openModal(cvId, title) {
    if (!$('modal') || !$('modalCanvas') || !lastData) return;
    $('modalTitle').textContent = title || '图表';
    $('modal').className = 'modal show';
    setTimeout(() => {
      const fn = {
        chartCost: () => drawBar($('modalCanvas'), lastData.names, [{ label: '均分共用成本', data: lastData.cost.alloc_equal, color: '#93c5fd' }, { label: 'Shapley 值分摊', data: lastData.cost.alloc_shapley, color: CC('s1') }], { highlight: true }),
        chartRadar: () => drawRadar($('modalCanvas'), DIMS, lastData.names.map((nm, i) => ({ label: nm, data: lastData.cost.s_norm[i], color: SERIES[i % 5] }))),
        chartTier: () => drawLine($('modalCanvas'), lastData.tier.curve.map(x => x.x), lastData.tier.curve.map(x => x.y), CC('s4'), '使用量（万条）', '累计费用（万元）'),
        chartPie: () => drawPie($('modalCanvas'), lastData.distribution.parties, lastData.distribution.share),
        chartSens: () => drawLine($('modalCanvas'), lastData.sens.map(s => (s.delta * 100).toFixed(0) + '%'), lastData.sens.map(s => s.R_max), CC('s1'), '风险补偿 δ', 'R_max（万元）'),
        chartStack: () => { const vc = (lastParams.products || []).map(x => +x.var_cost || 0); const sa = lastData.cost.alloc_shapley.map((v, i) => Math.max(0, v - (vc[i] || 0))); drawStack($('modalCanvas'), lastData.names, [{ label: '变动成本', data: vc, color: '#93c5fd' }, { label: '分摊共用成本', data: sa, color: CC('s5') }]); },
        chartSand: () => lastData && drawLine($('modalCanvas'), lastData.sens.map(s => (s.delta * 100).toFixed(0) + '%'), lastData.sens.map(s => s.R_max), CC('s5'), 'δ', 'R_max'),
        chartSandBar: () => lastData && drawBar($('modalCanvas'), lastData.names, [{ label: '上限价（元/条）', data: lastData.value.p_up, color: CC('s3') }], { horizontal: true }),
      }[cvId];
      if (fn) fn();
    }, 30);
  }

  /* ================= 内置真实算例（依据各地公开定价机制整理）/ 沙盘 / 对比 ================= */
  function mkCase(o) { const p = PD.defaultParams(); Object.assign(p, o); return p; }
  function presets() {
    return {
      default: () => PD.defaultParams(),
      jiangxi: () => mkCase({
        products: [
          { name: "政务共享核验", var_cost: 100, score: [4, 3, 4, 5, 3], base_price: 0.6, q_expect: 300 },
          { name: "法人信息核验", var_cost: 90, score: [5, 4, 4, 5, 4], base_price: 0.8, q_expect: 260 },
          { name: "电子证照服务", var_cost: 70, score: [3, 3, 3, 5, 2], base_price: 0.5, q_expect: 340 },
          { name: "社保医保查询", var_cost: 80, score: [4, 4, 3, 4, 3], base_price: 0.7, q_expect: 220 },
          { name: "企业登记画像", var_cost: 60, score: [4, 3, 4, 4, 3], base_price: 0.6, q_expect: 210 },
        ],
        shared_cost: 350, synergy: 30, RAB: 2000, r_f: 0.025, delta: 0.06,
        parties: [{ name: "数据提供单位", contrib: 0.4 }, { name: "运营机构", contrib: 0.35 }, { name: "平台方", contrib: 0.25 }],
      }),
      fujian: () => mkCase({
        products: [
          { name: "金融服务核验", var_cost: 130, score: [5, 4, 5, 5, 4], base_price: 1.2, q_expect: 220 },
          { name: "海洋渔业监测", var_cost: 110, score: [4, 4, 4, 3, 4], base_price: 1.0, q_expect: 180 },
          { name: "台风气象预警", var_cost: 100, score: [4, 4, 3, 5, 3], base_price: 0.9, q_expect: 260 },
          { name: "跨境贸易核验", var_cost: 120, score: [5, 4, 4, 4, 4], base_price: 1.1, q_expect: 200 },
          { name: "生态环保监测", var_cost: 90, score: [3, 4, 4, 4, 3], base_price: 0.8, q_expect: 240 },
        ],
        shared_cost: 500, synergy: 50, RAB: 3000, r_f: 0.025, delta: 0.05,
        tiers: { edges: [5, 20, 1000], prices: [1.5, 1.1, 0.7] },
        parties: [{ name: "数据提供单位", contrib: 0.35 }, { name: "运营机构", contrib: 0.30 }, { name: "开发主体", contrib: 0.20 }, { name: "平台方", contrib: 0.15 }],
      }),
      shanghai: () => mkCase({
        products: [
          { name: "交通出行热力", var_cost: 80, score: [4, 3, 4, 5, 3], base_price: 0.5, q_expect: 420 },
          { name: "商圈客流分析", var_cost: 90, score: [4, 3, 4, 5, 3], base_price: 0.6, q_expect: 350 },
          { name: "公共信用报告", var_cost: 110, score: [5, 4, 4, 4, 3], base_price: 0.9, q_expect: 260 },
          { name: "医疗科研脱敏集", var_cost: 140, score: [5, 5, 4, 3, 4], base_price: 1.3, q_expect: 160 },
          { name: "环境质量数据", var_cost: 70, score: [3, 3, 3, 4, 2], base_price: 0.5, q_expect: 320 },
        ],
        shared_cost: 420, synergy: 40, RAB: 2400, r_f: 0.025, delta: 0.04,
        tiers: { edges: [10, 30, 60, 100, 1000], prices: [1.2, 1.0, 0.85, 0.7, 0.55] },
        parties: [{ name: "数据提供单位", contrib: 0.40 }, { name: "运营机构", contrib: 0.30 }, { name: "开发主体", contrib: 0.15 }, { name: "平台方", contrib: 0.15 }],
      }),
      hunan: () => mkCase({
        products: [
          { name: "农业产量估测", var_cost: 85, score: [4, 4, 3, 4, 3], base_price: 0.8, q_expect: 260 },
          { name: "制造业供应链", var_cost: 105, score: [4, 4, 5, 3, 4], base_price: 1.0, q_expect: 210 },
          { name: "民生保障服务", var_cost: 75, score: [3, 3, 3, 5, 2], base_price: 0.6, q_expect: 320 },
          { name: "能源双碳监测", var_cost: 95, score: [4, 4, 4, 4, 3], base_price: 0.9, q_expect: 230 },
          { name: "物流货运调度", var_cost: 80, score: [4, 3, 4, 5, 3], base_price: 0.7, q_expect: 270 },
        ],
        shared_cost: 400, synergy: 35, RAB: 2200, r_f: 0.025, delta: 0.045,
        parties: [{ name: "数据提供单位", contrib: 0.30 }, { name: "运营机构", contrib: 0.25 }, { name: "数据开发主体", contrib: 0.20 }, { name: "平台建设方", contrib: 0.15 }, { name: "公共数据发展基金", contrib: 0.10 }],
      }),
    };
  }
  const CASE_LABELS = { default: '通用演示', jiangxi: '江西模式（国债+6%）', fujian: '福建模式（分项收费）', shanghai: '上海模式（数元计量）', hunan: '湖南模式（收益分配）' };
  function loadTemplate(name) {
    const f = presets()[name]; if (!f) return;
    fillForms(f()); selected = -1; run();
    setStatus('已加载真实算例：' + (CASE_LABELS[name] || name) + ' ✓', 'ok');
  }

  function sandboxRender() {
    const base = collect();
    const delta = (+$('sbDelta').value) / 100, alpha = +$('sbAlpha').value,
      rf = (+$('sbRf').value) / 100, dp = (+$('sbDp').value) / 100;
    $('sbDeltaVal').textContent = (delta * 100).toFixed(1) + '%';
    $('sbAlphaVal').textContent = alpha.toFixed(2);
    $('sbRfVal').textContent = (rf * 100).toFixed(1) + '%';
    $('sbDpVal').textContent = (dp > 0 ? '+' : '') + (dp * 100).toFixed(0) + '%';
    const d = PD.computeAll(Object.assign({}, base, { delta, alpha, r_f: rf, price_change: dp }));
    renderResults(d, 'sbKpis');
    drawLine($('chartSand'), d.sens.map(s => (s.delta * 100).toFixed(0) + '%'), d.sens.map(s => s.R_max), CC('s5'), '风险补偿 δ', 'R_max（万元）');
    drawBar($('chartSandBar'), d.names, [{ label: '上限价（元/条）', data: d.value.p_up, color: CC('s3') }], { horizontal: true, highlight: true });
    if (document.getElementById('chartSand')) bindInteract($('chartSandBar'), sandboxRender);
    $('sbHint').innerHTML = `当前 R_max = <b>${d.revenue.R_max}</b> 万元，组合收入 = <b>${d.value.revenue_cap}</b> 万元，
      <span class="badge ${d.value.ok ? 'ok' : 'bad'}">${d.value.ok ? '合规通过' : '超出上限'}</span>；调价后收入 ${d.adjust.rev0} → ${d.adjust.rev1} 万元。`;
  }
  function applySandbox() {
    $('delta').value = ((+$('sbDelta').value) / 100).toFixed(2);
    $('alpha').value = (+$('sbAlpha').value).toFixed(2);
    $('r_f').value = ((+$('sbRf').value) / 100).toFixed(3);
    $('price_change').value = ((+$('sbDp').value) / 100).toFixed(2);
    run(); switchTab('workbench'); setStatus('已应用到工作台 ✓', 'ok');
  }
  function saveSnapshot() {
    const d = lastData || PD.computeAll(collect());
    const avg = d.value.theta.reduce((a, b) => a + b, 0) / (d.value.theta.length || 1);
    snapshots.push({ name: '方案 ' + String.fromCharCode(65 + snapshots.length), C_op: d.cost.C_op, R_max: d.revenue.R_max, rev: d.value.revenue_cap, ok: d.value.ok, theta: avg.toFixed(3), delta: (+$('delta').value).toFixed(2), alpha: (+$('alpha').value).toFixed(2) });
    if (snapshots.length > 4) snapshots.shift();
    saveSnapshots(); renderCompare(); setStatus('已保存对比方案', 'ok');
  }
  function renderCompare() {
    const box = $('cmpBox'); if (!box) return;
    if (!snapshots.length) { box.innerHTML = '<div class="empty">还没有保存方案。到「定价工作台」点击“保存为对比方案”试试。</div>'; return; }
    let head = '<tr><th>指标</th>' + snapshots.map(s => `<th>${s.name}</th>`).join('') + '</tr>';
    const row = (k, f) => `<tr><td style="text-align:left;color:var(--muted)">${k}</td>` + snapshots.map(f).join('') + '</tr>';
    let body = '';
    body += row('经营成本（万元）', s => `<td>${s.C_op}</td>`);
    body += row('最高准许收入（万元）', s => `<td>${s.R_max}</td>`);
    body += row('组合收入（万元）', s => `<td>${s.rev}</td>`);
    body += row('合规校验', s => `<td><span class="badge ${s.ok ? 'ok' : 'bad'}">${s.ok ? '通过' : '超限'}</span></td>`);
    body += row('平均价值系数 θ', s => `<td>${s.theta}</td>`);
    body += row('风险补偿 δ', s => `<td>${s.delta}</td>`);
    box.innerHTML = `<table id="snapshotTable"><thead>${head}</thead><tbody>${body}</tbody></table>`;
  }

  /* 内置模拟标准面板：Fama-MacBeth 检验方法示例数据（14 期 × 20 产品 = 280 观测，程序生成、种子固定、可复现，不作为实证结论） */
  const STANDARD_PANEL_CSV = `
period,name,price,数据质量,稀缺性,场景价值,使用频次,融合复杂度
2020Q1,金融风控核验-01,1.34,4.81,4.14,4.77,5.0,3.7
2020Q1,交通出行-01,0.79,3.7,3.86,4.22,4.4,3.23
2020Q1,医疗健康-01,1.74,4.31,4.4,3.9,2.6,3.48
2020Q1,企业信用-01,0.97,3.86,3.47,4.53,3.62,2.61
2020Q1,气象环境-01,0.8,3.82,3.71,3.63,3.3,3.17
2020Q1,金融风控核验-02,1.13,4.65,3.72,4.66,4.35,3.68
2020Q1,交通出行-02,0.2,3.55,3.98,3.89,4.16,3.35
2020Q1,医疗健康-02,1.37,3.99,4.69,2.98,2.84,4.28
2020Q1,企业信用-02,1.13,4.41,3.97,4.35,3.87,2.58
2020Q1,气象环境-02,0.2,2.9,3.61,4.04,4.04,2.66
2020Q1,金融风控核验-03,1.86,4.74,4.04,4.22,4.86,4.23
2020Q1,交通出行-03,0.44,4.19,2.85,3.77,4.74,3.41
2020Q1,医疗健康-03,1.29,4.3,4.52,3.34,2.9,4.54
2020Q1,企业信用-03,2.32,4.67,3.87,4.82,4.15,2.93
2020Q1,气象环境-03,0.2,3.35,4.45,3.58,4.56,2.3
2020Q1,金融风控核验-04,2.03,4.95,4.24,4.37,4.64,2.97
2020Q1,交通出行-04,0.5,3.71,3.35,4.52,4.38,2.66
2020Q1,医疗健康-04,1.67,4.29,4.98,3.94,3.18,4.42
2020Q1,企业信用-04,1.66,4.14,4.31,4.11,3.86,3.04
2020Q1,气象环境-04,0.2,2.59,3.92,3.71,3.9,3.3
2020Q2,金融风控核验-01,1.19,4.03,4.04,4.38,4.28,3.75
2020Q2,交通出行-01,1.13,3.99,4.01,3.99,4.73,2.99
2020Q2,医疗健康-01,0.7,3.71,4.61,3.85,4.45,4.14
2020Q2,企业信用-01,0.59,4.25,3.91,3.93,4.5,3.54
2020Q2,气象环境-01,0.2,3.55,3.44,4.21,3.33,3.67
2020Q2,金融风控核验-02,0.81,5.0,3.8,4.28,4.66,3.61
2020Q2,交通出行-02,0.29,3.17,3.25,3.47,4.82,2.63
2020Q2,医疗健康-02,1.18,5.0,4.29,3.68,3.76,3.7
2020Q2,企业信用-02,1.01,4.22,4.47,3.74,4.1,3.33
2020Q2,气象环境-02,0.2,3.55,3.3,3.07,4.14,3.54
2020Q2,金融风控核验-03,1.67,4.73,4.37,4.23,4.72,3.94
2020Q2,交通出行-03,0.81,3.52,4.0,4.12,4.12,3.3
2020Q2,医疗健康-03,1.9,4.11,4.95,4.31,3.08,4.62
2020Q2,企业信用-03,1.38,4.29,4.27,5.0,3.92,2.9
2020Q2,气象环境-03,0.2,2.85,3.48,3.59,4.06,3.54
2020Q2,金融风控核验-04,2.12,4.97,4.23,5.0,4.51,4.96
2020Q2,交通出行-04,0.2,4.08,2.86,3.47,4.82,2.93
2020Q2,医疗健康-04,2.37,4.82,4.82,3.79,3.06,3.58
2020Q2,企业信用-04,1.34,3.93,4.28,4.51,3.5,3.29
2020Q2,气象环境-04,0.24,3.38,3.45,3.68,3.94,2.94
2021Q1,金融风控核验-01,2.17,4.79,4.48,4.99,5.0,3.26
2021Q1,交通出行-01,0.59,3.45,3.46,4.16,4.86,4.66
2021Q1,医疗健康-01,2.07,4.78,5.0,4.24,3.71,4.11
2021Q1,企业信用-01,0.67,4.46,3.62,4.34,3.84,3.27
2021Q1,气象环境-01,0.69,4.21,3.06,3.93,3.26,3.24
2021Q1,金融风控核验-02,1.45,5.0,4.27,4.09,4.34,4.13
2021Q1,交通出行-02,0.2,3.53,3.33,3.96,4.37,3.94
2021Q1,医疗健康-02,1.56,4.81,3.79,3.92,3.16,4.6
2021Q1,企业信用-02,1.3,3.81,3.89,4.65,4.4,2.74
2021Q1,气象环境-02,0.2,3.1,3.64,3.37,4.68,3.61
2021Q1,金融风控核验-03,1.64,4.11,4.63,5.0,5.0,3.2
2021Q1,交通出行-03,0.83,3.64,3.77,3.64,4.83,3.37
2021Q1,医疗健康-03,0.78,4.15,4.61,2.48,3.01,4.13
2021Q1,企业信用-03,1.71,3.62,4.63,3.84,3.86,3.29
2021Q1,气象环境-03,0.6,3.85,3.24,4.13,3.94,3.03
2021Q1,金融风控核验-04,1.02,4.83,4.32,4.29,4.67,3.68
2021Q1,交通出行-04,1.03,3.89,3.52,4.61,4.12,3.94
2021Q1,医疗健康-04,1.13,3.72,4.58,4.09,3.56,3.98
2021Q1,企业信用-04,1.23,4.05,3.73,4.19,4.4,3.39
2021Q1,气象环境-04,0.31,2.95,4.22,3.77,4.28,3.7
2021Q2,金融风控核验-01,1.3,4.31,4.02,4.87,4.92,3.85
2021Q2,交通出行-01,0.2,3.91,3.8,3.71,4.89,2.98
2021Q2,医疗健康-01,1.7,4.47,5.0,4.21,3.8,4.81
2021Q2,企业信用-01,0.89,4.17,4.25,4.33,4.2,3.21
2021Q2,气象环境-01,0.2,3.3,4.11,3.32,4.84,3.04
2021Q2,金融风控核验-02,1.81,4.15,4.75,4.89,4.92,4.12
2021Q2,交通出行-02,0.73,3.85,2.88,3.99,4.38,3.47
2021Q2,医疗健康-02,1.4,4.5,4.31,3.73,3.63,4.02
2021Q2,企业信用-02,0.55,3.81,4.06,4.56,3.85,3.06
2021Q2,气象环境-02,0.2,3.36,3.25,3.07,3.66,3.37
2021Q2,金融风控核验-03,2.57,4.79,4.88,4.92,4.59,3.85
2021Q2,交通出行-03,0.2,3.44,3.25,3.84,4.8,2.71
2021Q2,医疗健康-03,1.79,4.78,5.0,3.81,3.63,4.55
2021Q2,企业信用-03,1.03,3.99,4.05,4.47,4.1,2.94
2021Q2,气象环境-03,0.2,3.27,4.07,4.27,4.36,4.36
2021Q2,金融风控核验-04,1.78,4.34,4.63,4.64,5.0,3.52
2021Q2,交通出行-04,0.2,3.51,3.01,3.07,4.44,2.74
2021Q2,医疗健康-04,2.1,4.62,4.8,4.65,3.86,4.02
2021Q2,企业信用-04,0.34,3.78,4.17,3.91,4.83,3.76
2021Q2,气象环境-04,0.2,3.06,3.14,4.23,3.91,3.98
2022Q1,金融风控核验-01,1.29,4.01,4.03,4.58,4.7,3.69
2022Q1,交通出行-01,0.2,4.14,2.83,3.92,4.73,3.3
2022Q1,医疗健康-01,1.85,4.88,4.21,3.24,4.02,4.42
2022Q1,企业信用-01,1.07,3.87,4.63,4.53,4.58,3.31
2022Q1,气象环境-01,1.1,4.15,4.62,3.58,4.39,3.75
2022Q1,金融风控核验-02,2.07,5.0,3.87,4.87,5.0,3.14
2022Q1,交通出行-02,0.2,3.38,2.42,3.87,4.98,3.71
2022Q1,医疗健康-02,0.96,4.61,5.0,3.3,2.76,4.26
2022Q1,企业信用-02,0.34,4.34,3.97,3.61,4.04,2.73
2022Q1,气象环境-02,0.69,3.56,4.03,3.29,3.76,3.04
2022Q1,金融风控核验-03,1.42,4.65,4.68,4.17,4.89,3.66
2022Q1,交通出行-03,0.79,3.55,3.24,3.55,4.45,2.58
2022Q1,医疗健康-03,1.55,5.0,4.69,3.59,3.57,4.23
2022Q1,企业信用-03,1.41,4.09,4.24,4.8,3.86,3.04
2022Q1,气象环境-03,0.2,3.16,2.91,3.04,4.55,4.17
2022Q1,金融风控核验-04,2.41,4.58,4.52,4.71,5.0,4.35
2022Q1,交通出行-04,0.51,3.83,2.88,3.31,4.77,2.76
2022Q1,医疗健康-04,1.2,3.98,4.41,3.43,4.19,4.65
2022Q1,企业信用-04,1.85,4.18,4.6,4.51,3.72,3.92
2022Q1,气象环境-04,0.27,3.51,3.44,3.6,3.61,2.9
2022Q2,金融风控核验-01,2.22,5.0,5.0,4.01,4.94,3.63
2022Q2,交通出行-01,0.2,3.7,3.05,3.64,4.72,2.75
2022Q2,医疗健康-01,1.38,4.71,4.68,3.8,3.12,4.06
2022Q2,企业信用-01,1.32,4.52,4.21,4.09,4.14,3.62
2022Q2,气象环境-01,0.2,2.6,4.13,3.42,4.24,3.18
2022Q2,金融风控核验-02,0.63,3.94,3.62,4.62,4.81,3.52
2022Q2,交通出行-02,0.47,4.17,2.6,3.97,4.19,2.83
2022Q2,医疗健康-02,1.67,4.62,4.34,3.74,3.92,4.06
2022Q2,企业信用-02,1.24,4.55,3.53,4.72,4.71,2.26
2022Q2,气象环境-02,0.5,2.97,4.14,3.61,4.16,3.25
2022Q2,金融风控核验-03,1.42,4.74,4.23,5.0,4.81,4.04
2022Q2,交通出行-03,0.2,3.73,3.1,3.82,4.87,2.92
2022Q2,医疗健康-03,1.76,4.72,5.0,4.27,3.36,4.8
2022Q2,企业信用-03,0.2,4.03,3.14,4.08,3.31,3.15
2022Q2,气象环境-03,0.55,3.31,4.6,3.84,3.91,3.85
2022Q2,金融风控核验-04,1.21,3.77,4.4,4.92,4.08,4.38
2022Q2,交通出行-04,0.98,4.04,3.13,4.27,5.0,3.18
2022Q2,医疗健康-04,1.62,4.7,4.51,3.54,3.85,3.94
2022Q2,企业信用-04,0.81,4.23,3.8,4.7,4.24,3.74
2022Q2,气象环境-04,0.45,3.09,3.79,3.29,3.81,3.66
2023Q1,金融风控核验-01,2.26,5.0,3.93,4.99,5.0,4.09
2023Q1,交通出行-01,0.84,4.71,3.0,3.5,3.97,3.75
2023Q1,医疗健康-01,1.85,4.89,4.7,4.04,3.05,5.0
2023Q1,企业信用-01,1.03,4.27,4.07,4.82,4.32,3.41
2023Q1,气象环境-01,0.21,2.99,4.12,4.51,4.59,4.19
2023Q1,金融风控核验-02,1.71,4.51,3.9,4.57,4.74,4.38
2023Q1,交通出行-02,0.83,3.21,3.96,3.95,4.54,2.69
2023Q1,医疗健康-02,1.88,3.92,5.0,3.95,2.98,3.78
2023Q1,企业信用-02,1.28,4.08,4.72,4.41,3.49,3.22
2023Q1,气象环境-02,0.2,3.21,2.79,3.7,3.92,3.81
2023Q1,金融风控核验-03,2.19,5.0,4.79,4.51,4.26,5.0
2023Q1,交通出行-03,0.2,3.94,3.33,4.01,4.8,3.06
2023Q1,医疗健康-03,1.48,4.38,4.49,3.91,3.29,4.02
2023Q1,企业信用-03,1.43,4.26,3.91,5.0,3.01,3.78
2023Q1,气象环境-03,0.2,3.84,3.05,3.58,3.86,2.93
2023Q1,金融风控核验-04,0.82,4.39,3.85,5.0,5.0,4.45
2023Q1,交通出行-04,0.42,4.22,2.85,3.8,4.93,2.61
2023Q1,医疗健康-04,1.53,4.92,4.62,3.76,3.82,4.51
2023Q1,企业信用-04,0.71,4.07,4.51,4.07,4.38,3.57
2023Q1,气象环境-04,0.2,3.19,4.06,3.19,4.41,3.44
2023Q2,金融风控核验-01,1.69,4.52,4.78,4.34,4.15,3.29
2023Q2,交通出行-01,1.35,4.19,2.8,4.78,3.87,3.85
2023Q2,医疗健康-01,2.18,4.73,4.7,3.71,3.71,4.32
2023Q2,企业信用-01,1.46,4.7,4.09,4.6,3.99,3.32
2023Q2,气象环境-01,0.2,3.47,3.22,3.17,4.35,3.61
2023Q2,金融风控核验-02,1.92,4.66,4.35,4.79,4.51,3.61
2023Q2,交通出行-02,0.2,4.02,2.93,4.21,4.02,3.57
2023Q2,医疗健康-02,2.09,4.84,4.85,4.35,4.24,4.77
2023Q2,企业信用-02,0.58,3.47,3.5,4.28,4.15,3.56
2023Q2,气象环境-02,0.35,3.04,4.02,3.42,3.78,2.95
2023Q2,金融风控核验-03,0.94,4.35,3.77,4.23,5.0,3.54
2023Q2,交通出行-03,1.26,5.0,3.55,4.12,4.38,3.43
2023Q2,医疗健康-03,1.67,4.4,4.79,5.0,3.5,4.82
2023Q2,企业信用-03,0.95,3.94,4.03,5.0,3.88,4.1
2023Q2,气象环境-03,0.32,3.64,3.7,4.01,4.45,3.8
2023Q2,金融风控核验-04,1.2,4.08,4.03,4.54,4.71,4.2
2023Q2,交通出行-04,0.56,4.01,2.78,4.2,5.0,3.38
2023Q2,医疗健康-04,1.84,5.0,5.0,4.13,3.51,3.64
2023Q2,企业信用-04,2.01,4.42,4.13,4.65,3.6,2.89
2023Q2,气象环境-04,0.55,3.78,3.92,4.03,4.05,3.55
2024Q1,金融风控核验-01,1.85,5.0,4.14,4.7,4.57,3.78
2024Q1,交通出行-01,0.2,3.83,3.45,3.86,5.0,2.78
2024Q1,医疗健康-01,0.96,4.58,4.58,4.57,3.64,4.79
2024Q1,企业信用-01,1.34,3.64,4.17,4.93,4.19,3.81
2024Q1,气象环境-01,1.06,3.14,4.55,4.73,3.91,3.37
2024Q1,金融风控核验-02,2.06,5.0,5.0,4.44,4.58,3.84
2024Q1,交通出行-02,0.2,3.4,2.97,3.64,4.44,3.15
2024Q1,医疗健康-02,1.85,4.76,5.0,3.54,3.97,4.27
2024Q1,企业信用-02,0.63,4.24,4.34,4.09,4.32,3.43
2024Q1,气象环境-02,0.72,3.57,4.08,4.79,3.79,3.34
2024Q1,金融风控核验-03,1.61,4.5,4.13,4.39,5.0,4.56
2024Q1,交通出行-03,0.2,3.72,3.01,4.26,4.53,3.43
2024Q1,医疗健康-03,1.76,4.75,4.12,4.61,4.31,4.1
2024Q1,企业信用-03,0.78,4.1,4.18,4.7,4.44,4.2
2024Q1,气象环境-03,0.2,3.29,3.62,3.18,3.75,3.55
2024Q1,金融风控核验-04,1.86,5.0,4.14,4.75,4.75,4.46
2024Q1,交通出行-04,0.4,5.0,3.14,3.85,5.0,3.45
2024Q1,医疗健康-04,2.39,5.0,5.0,3.81,3.81,4.83
2024Q1,企业信用-04,1.5,4.6,4.27,5.0,4.65,3.94
2024Q1,气象环境-04,0.2,3.63,3.89,3.82,4.57,3.22
2024Q2,金融风控核验-01,1.87,4.93,4.21,4.69,5.0,4.06
2024Q2,交通出行-01,0.74,4.0,2.81,4.39,5.0,4.09
2024Q2,医疗健康-01,1.31,4.55,4.87,4.08,4.24,4.34
2024Q2,企业信用-01,1.57,4.4,4.34,4.66,3.99,3.46
2024Q2,气象环境-01,0.6,3.83,3.55,3.84,3.79,4.08
2024Q2,金融风控核验-02,1.51,4.14,4.15,4.84,5.0,3.95
2024Q2,交通出行-02,0.58,3.75,4.17,3.47,3.86,3.36
2024Q2,医疗健康-02,1.36,4.47,4.35,4.28,3.68,4.14
2024Q2,企业信用-02,0.93,3.74,4.45,4.85,4.14,4.16
2024Q2,气象环境-02,0.2,2.93,3.34,3.49,4.06,3.68
2024Q2,金融风控核验-03,1.17,4.68,4.53,4.15,5.0,3.95
2024Q2,交通出行-03,0.2,4.45,3.52,4.27,5.0,3.37
2024Q2,医疗健康-03,2.19,4.95,5.0,4.06,3.88,4.34
2024Q2,企业信用-03,2.06,4.88,3.8,5.0,4.16,2.78
2024Q2,气象环境-03,0.2,3.43,3.69,4.13,3.81,3.39
2024Q2,金融风控核验-04,0.42,3.99,4.19,3.66,4.11,4.3
2024Q2,交通出行-04,0.84,4.31,3.56,3.67,4.76,3.18
2024Q2,医疗健康-04,2.38,4.19,5.0,4.35,3.49,4.39
2024Q2,企业信用-04,0.92,4.37,3.22,4.48,3.89,2.96
2024Q2,气象环境-04,0.45,3.26,4.74,4.05,3.84,3.82
2025Q1,金融风控核验-01,2.12,5.0,4.79,4.73,4.53,4.29
2025Q1,交通出行-01,1.37,4.17,3.78,4.37,5.0,2.98
2025Q1,医疗健康-01,2.19,5.0,4.88,4.87,3.31,5.0
2025Q1,企业信用-01,0.9,4.38,3.83,4.4,4.07,3.58
2025Q1,气象环境-01,0.2,3.62,3.76,3.79,5.0,4.33
2025Q1,金融风控核验-02,1.62,4.98,4.42,4.75,5.0,3.57
2025Q1,交通出行-02,0.2,3.89,2.7,4.27,5.0,3.0
2025Q1,医疗健康-02,2.04,5.0,4.29,3.38,3.69,4.84
2025Q1,企业信用-02,2.0,5.0,3.91,5.0,4.18,3.33
2025Q1,气象环境-02,0.3,3.77,4.27,3.14,4.72,4.18
2025Q1,金融风控核验-03,1.69,4.54,4.57,4.91,4.91,3.77
2025Q1,交通出行-03,0.2,3.72,3.39,4.59,5.0,3.04
2025Q1,医疗健康-03,1.97,5.0,3.6,4.48,2.87,4.25
2025Q1,企业信用-03,0.88,3.83,3.56,5.0,4.0,3.55
2025Q1,气象环境-03,0.4,3.38,4.2,3.83,3.56,4.02
2025Q1,金融风控核验-04,2.39,4.59,3.75,4.52,5.0,4.36
2025Q1,交通出行-04,0.36,3.85,3.25,3.96,5.0,3.36
2025Q1,医疗健康-04,1.78,4.88,5.0,4.1,3.49,4.32
2025Q1,企业信用-04,1.27,4.27,4.08,4.91,4.22,3.71
2025Q1,气象环境-04,0.33,3.37,4.03,2.96,4.48,3.75
2025Q2,金融风控核验-01,1.56,5.0,3.2,5.0,4.76,4.49
2025Q2,交通出行-01,0.2,3.58,3.68,3.68,4.56,4.02
2025Q2,医疗健康-01,2.24,4.64,4.91,4.39,3.83,4.48
2025Q2,企业信用-01,1.64,4.47,5.0,4.6,4.3,3.86
2025Q2,气象环境-01,1.74,3.88,4.52,4.09,3.64,4.31
2025Q2,金融风控核验-02,1.82,4.34,4.55,4.4,4.79,4.16
2025Q2,交通出行-02,0.82,4.15,3.6,4.8,5.0,3.12
2025Q2,医疗健康-02,2.29,5.0,5.0,3.5,3.87,4.71
2025Q2,企业信用-02,1.54,4.2,4.7,4.56,4.27,3.35
2025Q2,气象环境-02,0.2,3.43,3.56,3.22,4.79,3.26
2025Q2,金融风控核验-03,1.23,4.4,3.52,4.45,4.26,4.71
2025Q2,交通出行-03,0.75,4.44,3.13,5.0,5.0,3.08
2025Q2,医疗健康-03,0.74,3.67,5.0,3.44,2.93,4.85
2025Q2,企业信用-03,2.56,5.0,4.7,4.86,4.47,3.78
2025Q2,气象环境-03,0.53,3.74,4.14,3.86,4.09,3.3
2025Q2,金融风控核验-04,1.29,4.7,3.71,4.68,4.4,3.56
2025Q2,交通出行-04,0.75,4.1,4.0,4.51,4.16,2.8
2025Q2,医疗健康-04,1.87,5.0,4.41,3.93,3.85,4.01
2025Q2,企业信用-04,1.7,4.36,3.56,4.37,4.35,2.75
2025Q2,气象环境-04,0.2,3.6,4.01,4.05,4.21,4.19
2026Q1,金融风控核验-01,1.85,4.89,4.26,4.79,5.0,4.06
2026Q1,交通出行-01,0.88,4.06,3.15,3.86,4.25,3.97
2026Q1,医疗健康-01,1.12,4.22,4.55,3.74,4.02,4.32
2026Q1,企业信用-01,1.87,4.86,3.86,4.76,3.89,4.34
2026Q1,气象环境-01,0.2,2.94,4.17,4.11,4.31,3.56
2026Q1,金融风控核验-02,1.98,4.79,4.46,4.68,5.0,4.97
2026Q1,交通出行-02,0.2,3.81,2.86,4.1,5.0,2.9
2026Q1,医疗健康-02,2.32,5.0,5.0,3.81,3.88,5.0
2026Q1,企业信用-02,1.57,4.18,4.05,4.4,3.81,3.17
2026Q1,气象环境-02,0.77,2.93,4.05,3.52,4.24,2.99
2026Q1,金融风控核验-03,2.0,4.98,4.79,3.9,5.0,4.56
2026Q1,交通出行-03,0.76,3.53,4.14,4.32,4.54,3.22
2026Q1,医疗健康-03,2.2,4.97,4.87,4.27,3.25,4.51
2026Q1,企业信用-03,0.69,3.75,4.09,4.26,3.93,3.96
2026Q1,气象环境-03,0.77,3.9,4.3,3.38,4.01,4.15
2026Q1,金融风控核验-04,2.15,4.9,5.0,4.91,4.92,3.91
2026Q1,交通出行-04,0.74,4.1,3.38,4.44,5.0,2.91
2026Q1,医疗健康-04,1.63,4.18,4.07,4.25,3.18,3.54
2026Q1,企业信用-04,1.53,4.5,5.0,4.64,4.59,3.47
2026Q1,气象环境-04,0.87,3.4,4.43,3.72,4.25,3.78
2026Q2,金融风控核验-01,2.38,4.58,4.88,4.69,4.54,4.29
2026Q2,交通出行-01,0.28,3.68,3.47,4.16,5.0,3.46
2026Q2,医疗健康-01,1.4,4.75,5.0,4.64,3.89,4.46
2026Q2,企业信用-01,0.56,3.81,3.71,4.53,4.0,3.38
2026Q2,气象环境-01,0.95,3.48,4.28,3.83,4.36,3.69
2026Q2,金融风控核验-02,1.15,4.03,4.07,4.7,4.35,4.31
2026Q2,交通出行-02,0.9,4.7,3.97,4.07,5.0,3.32
2026Q2,医疗健康-02,1.42,4.62,4.6,3.93,3.5,4.53
2026Q2,企业信用-02,1.79,4.43,4.16,4.84,4.76,3.86
2026Q2,气象环境-02,0.2,2.84,2.99,4.25,3.59,3.57
2026Q2,金融风控核验-03,1.19,4.37,3.7,4.99,5.0,3.82
2026Q2,交通出行-03,0.2,2.97,3.23,4.32,4.24,3.34
2026Q2,医疗健康-03,1.85,4.75,5.0,4.11,3.25,4.96
2026Q2,企业信用-03,0.88,4.29,4.15,4.27,4.07,3.09
2026Q2,气象环境-03,1.1,3.39,4.78,3.28,3.48,4.28
2026Q2,金融风控核验-04,1.74,4.77,4.18,5.0,4.61,4.83
2026Q2,交通出行-04,1.5,4.34,3.26,5.0,4.61,3.57
2026Q2,医疗健康-04,2.81,4.89,5.0,4.72,3.67,4.14
2026Q2,企业信用-04,1.9,4.55,3.88,5.0,4.32,3.31
2026Q2,气象环境-04,0.2,3.54,3.49,3.45,4.66,3.38
`;

  /* ================= 模型检验（Fama-MacBeth 两阶段） ================= */
  let panelData = null, lastFm = null;
  function parsePanelText(text) {
    const lines = text.replace(/\r/g, '').split('\n').map(s => s.trim()).filter(s => s);
    if (!lines.length) return null;
    let rows = lines;
    if (!/^\d/.test(lines[0])) rows = lines.slice(1);          // 跳过表头
    const out = [];
    for (const ln of rows) {
      const c = ln.split(/[,\t;]/).map(s => s.trim());
      if (c.length < 8) continue;
      const price = +c[2], s = [+c[3], +c[4], +c[5], +c[6], +c[7]];
      if (!isFinite(price) || s.some(v => !isFinite(v))) continue;
      out.push({ period: c[0], name: c[1], price, s });
    }
    return out.length ? out : null;
  }
  function panelPeriods(p) { const o = []; p.forEach(r => { if (o.indexOf(r.period) < 0) o.push(r.period); }); return o; }
  function loadStdPanel() {
    const p = parsePanelText(STANDARD_PANEL_CSV);
    if (!p) { setStatus('内置面板解析失败', 'err'); return; }
    panelData = p;
    $('insN').value = p.length; $('insT').value = panelPeriods(p).length;
    setStatus('已载入模拟标准面板（' + p.length + ' 个观测 / ' + panelPeriods(p).length + ' 期）', 'ok');
    runInspect();
  }
  function importPanelFile(file) {
    if (!file) return;
    const rd = new FileReader();
    rd.onload = () => {
      const p = parsePanelText(rd.result);
      if (!p) { setStatus('面板解析失败：需包含 期, 产品, 价格, 五维打分（≥8 列）', 'err'); return; }
      panelData = p;
      $('insN').value = p.length; $('insT').value = panelPeriods(p).length;
      setStatus('面板导入成功（' + p.length + ' 个观测）✓', 'ok');
      runInspect();
    };
    rd.readAsText(file, 'utf-8');
  }
  function runInspect() {
    if (!panelData || !panelData.length) { setStatus('请先载入或导入面板数据', 'err'); return; }
    const fm = PD.fmTest(panelData);
    if (!fm) { setStatus('检验失败：数据不足或矩阵奇异', 'err'); return; }
    lastFm = fm;
    $('insN').value = fm.n; $('insT').value = fm.T;
    renderInsTable(fm); renderInsConclusion(fm); renderGrs(panelData);
    drawFmSeries($('chartFmSeries'), fm); drawFmBar($('chartFmBar'), fm);
    setStatus('检验完成：T = ' + fm.T + ' 期，观测 ' + fm.n + ' ✓', 'ok');
  }
  function renderGrs(panel) {
    const box = $('grsBox'); if (!box) return;
    const g = PD.grsTest(panel);
    if (!g) { box.innerHTML = '<div class="empty">数据不足以做联合检验（需 ≥2 个类别、≥5 期）</div>'; return; }
    const rej = g.p < 0.05;
    box.innerHTML = '<div class="kpis" style="grid-template-columns:repeat(4,1fr);margin:0">' +
      '<div class="kpi"><div class="k">GRS F 统计量</div><div class="v">' + g.F.toFixed(3) + '</div></div>' +
      '<div class="kpi"><div class="k">自由度 (d1, d2)</div><div class="v">' + g.N + ', ' + g.df2 + '</div></div>' +
      '<div class="kpi"><div class="k">近似 p 值</div><div class="v">' + g.p.toFixed(3) + '</div></div>' +
      '<div class="kpi ' + (rej ? 'bad' : 'ok') + '"><div class="k">联合检验 α = 0</div><div class="v">' + (rej ? '拒绝 ✗' : '不能拒绝 ✓') + '</div></div></div>' +
      '<p class="hint" style="margin-top:10px;line-height:1.9">检验资产：<b>' + g.cats.join('、') + '</b>（共 ' + g.N + ' 类）的价格增长率；因子：市场增长率（对数差分，共 ' + g.T + ' 期）。' +
      (rej ? '结论：拒绝 α 同时为零——存在共同市场因子未能解释的类别特异定价趋势，需检查该类别数据或定价参数。'
        : '结论：<b>不能拒绝 α 同时为零</b>——各类别的价格增长可由共同市场因子解释，模型在“无异常定价”意义上整体成立。') +
      '</p><p class="hint" style="line-height:1.7">说明：以等权市场因子回归时，残差协方差矩阵因加总约束而奇异（秩为 N−1），故采用收益率（对数增长率）视角规避该问题，符合资产定价文献的标准做法。</p>';
  }
  function renderInsTable(fm) {
    const box = $('insTable'); if (!box) return;
    let rows = '';
    fm.result.forEach((r, i) => {
      rows += `<tr${i === 0 ? ' style="color:#64748b"' : ''}><td>${r.name}</td><td>${r.mean.toFixed(4)}</td><td>${r.se.toFixed(4)}</td><td>${r.t.toFixed(3)}</td><td>${r.star || 'n.s.'}</td></tr>`;
    });
    box.innerHTML = `<table><thead><tr><th>变量</th><th>平均系数 γ̄</th><th>FM 标准误</th><th>t 值</th><th>显著性</th></tr></thead><tbody>${rows}</tbody></table>` +
      `<p class="hint" style="margin-top:8px">显著性：*** 1% ｜ ** 5% ｜ * 10%（t 临界值 3.012 / 2.160 / 1.771）；标准误 = 逐期系数时间序列标准差 ÷ √T（Fama-MacBeth 法）。</p>`;
  }
  function renderInsConclusion(fm) {
    const box = $('insConclusion'); if (!box) return;
    const ds = fm.result.slice(1);
    const sig = ds.filter(r => r.star && r.mean >= 0), neg = ds.filter(r => r.star && r.mean < 0), ins = ds.filter(r => !r.star);
    let h = `<p style="line-height:1.9;margin:0">基于 <b>${fm.T}</b> 期、<b>${fm.n}</b> 个观测，逐期截面回归 + 系数时序 t 检验：</p>`;
    h += `<p style="line-height:1.9;margin:8px 0 0">① <b>显著为正（定价有效）</b>：${sig.map(r => r.name).join('、') || '无'}。</p>`;
    if (neg.length) h += `<p style="line-height:1.9;margin:6px 0 0">② <b>显著为负</b>：${neg.map(r => r.name + '（' + r.mean.toFixed(3) + '）').join('、')}——方向符合“规模优惠”（用量越大单价越低），宜由阶梯机制承担而非线性加成。</p>`;
    if (ins.length) h += `<p style="line-height:1.9;margin:6px 0 0">③ <b>不显著</b>：${ins.map(r => r.name).join('、')}——统计上未表现出独立定价效应，建议下调权重或改由成本侧体现。</p>`;
    h += `<p style="line-height:1.9;margin:6px 0 0">④ <b>模型启示</b>：核心价值维度经数据检验成立；按显著性精简维度体系后，模型更简洁、更易解释、更可辩护。</p>`;
    box.innerHTML = h;
  }
  function drawFmSeries(cv, fm) {
    if (!cv) return;
    const { ctx, w, h } = setup(cv);
    const padL = 54, padR = 16, padT = 26, padB = 46;
    const pw = w - padL - padR, ph = h - padT - padB, D = fm.D, T = fm.series.length;
    let vmax = -1e9, vmin = 1e9;
    for (let d = 1; d <= D; d++) fm.series.forEach(r => { vmax = Math.max(vmax, r[d]); vmin = Math.min(vmin, r[d]); });
    const span = (vmax - vmin) || 1, top = vmax + span * 0.12, bot = vmin - span * 0.12;
    const yOf = v => padT + ph - ph * (v - bot) / (top - bot);
    ctx.strokeStyle = CC('grid'); ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const y = padT + ph * i / 4; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke(); }
    if (bot < 0 && top > 0) {
      ctx.strokeStyle = CC('axis'); if (ctx.setLineDash) ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(padL, yOf(0)); ctx.lineTo(padL + pw, yOf(0)); ctx.stroke();
      if (ctx.setLineDash) ctx.setLineDash([]);
    }
    const xOf = t => padL + (T > 1 ? pw * t / (T - 1) : pw / 2);
    for (let d = 1; d <= D; d++) {
      ctx.beginPath();
      for (let t = 0; t < T; t++) { const x = xOf(t), y = yOf(fm.series[t][d]); t === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
      ctx.strokeStyle = COLORS[(d - 1) % COLORS.length]; ctx.lineWidth = 2; ctx.stroke();
      for (let t = 0; t < T; t++) { ctx.beginPath(); ctx.arc(xOf(t), yOf(fm.series[t][d]), 2.3, 0, 7); ctx.fillStyle = COLORS[(d - 1) % COLORS.length]; ctx.fill(); }
    }
    const step = Math.max(1, Math.ceil(T / 7));
    ctx.fillStyle = CC('axis'); ctx.font = '10px sans-serif'; ctx.textAlign = 'center';
    for (let t = 0; t < T; t += step) ctx.fillText(fm.periods[t], xOf(t), h - padB + 15);
    addLegend(cv, DIMS.map((nm, i) => ({ label: nm, color: COLORS[i % COLORS.length] })), w, 12);
  }
  function drawFmBar(cv, fm) {
    if (!cv) return;
    const { ctx, w, h } = setup(cv);
    const padL = 54, padR = 16, padT = 30, padB = 42;
    const pw = w - padL - padR, ph = h - padT - padB, crit = 2.160;
    const items = fm.result.slice(1).map(r => ({ nm: r.name, mean: r.mean, se: r.se, star: r.star, sig: Math.abs(r.t) > crit }));
    let vmax = 0.05, vmin = -0.05;
    items.forEach(it => { vmax = Math.max(vmax, it.mean + crit * it.se); vmin = Math.min(vmin, it.mean - crit * it.se); });
    const span = (vmax - vmin) || 1, top = vmax + span * 0.15, bot = vmin - span * 0.15;
    const yOf = v => padT + ph - ph * (v - bot) / (top - bot);
    ctx.strokeStyle = CC('grid'); ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const y = padT + ph * i / 4; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke(); }
    const y0 = yOf(0);
    ctx.strokeStyle = CC('axis'); ctx.beginPath(); ctx.moveTo(padL, y0); ctx.lineTo(padL + pw, y0); ctx.stroke();
    const gw = pw / items.length;
    items.forEach((it, i) => {
      const cx = padL + gw * i + gw / 2, bw = Math.min(gw * 0.5, 34), y1 = yOf(it.mean);
      ctx.fillStyle = it.sig ? CC('s1') : CC('grid2');
      ctx.fillRect(cx - bw / 2, Math.min(y0, y1), bw, Math.max(Math.abs(y1 - y0), 1));
      const yt = yOf(it.mean + crit * it.se), yb = yOf(it.mean - crit * it.se);
      ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(cx, yt); ctx.lineTo(cx, yb); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - bw * 0.3, yt); ctx.lineTo(cx + bw * 0.3, yt); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - bw * 0.3, yb); ctx.lineTo(cx + bw * 0.3, yb); ctx.stroke();
      ctx.fillStyle = '#0f172a'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(it.star || 'n.s.', cx, (it.mean >= 0 ? yt : yb) + (it.mean >= 0 ? -6 : 14));
      ctx.fillStyle = CC('mut'); ctx.font = '10.5px sans-serif';
      ctx.fillText(it.nm.length > 5 ? it.nm.slice(0, 5) : it.nm, cx, h - padB + 16);
    });
    addLegend(cv, [{ label: '显著（5%）', color: CC('s1') }, { label: '不显著', color: CC('grid2') }], w, 12);
  }
  function buildInsReportHTML(bar) {
    const fm = lastFm; if (!fm) return '';
    const now = new Date().toLocaleString('zh-CN');
    let rows = '';
    fm.result.forEach((r, i) => { rows += `<tr${i === 0 ? ' style="color:#64748b"' : ''}><td>${r.name}</td><td>${r.mean.toFixed(4)}</td><td>${r.se.toFixed(4)}</td><td>${r.t.toFixed(3)}</td><td>${r.star || 'n.s.'}</td></tr>`; });
    const snap = (id, t) => { const c = $(id); return (c && c.toDataURL) ? '<h2>' + t + '</h2><img src="' + c.toDataURL('image/png') + '" style="width:100%;border:1px solid #e2e8f0;border-radius:8px">' : ''; };
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>数衡DataScale · 定价模型检验报告</title><style>' +
      'body{font-family:"Microsoft YaHei","Noto Sans SC",sans-serif;max-width:900px;margin:0 auto;padding:32px;color:#0f172a;line-height:1.7}' +
      'h1{font-size:22px;border-bottom:3px solid #2563eb;padding-bottom:10px}h2{font-size:16px;margin-top:26px;color:#1e3a8a}' +
      'table{width:100%;border-collapse:collapse;margin:10px 0;font-size:13px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:center}th{background:#f1f5f9}' +
      '.meta{color:#64748b;font-size:12.5px}.hint{color:#64748b;font-size:12.5px}' +
      '.noprint{position:sticky;top:0;background:#fff;border-bottom:1px solid #e2e8f0;padding:10px 0;margin-bottom:16px;text-align:center;z-index:9}' +
      '@media print{.noprint{display:none!important}}</style></head><body>' + (bar ? REPORT_BAR : '') +
      '<h1>定价模型检验报告（Fama-MacBeth 两阶段）</h1>' +
      '<p class="meta">生成时间：' + now + '　｜　发布：数衡 DataScale 数据资产价值评估与融资服务平台 V3.18</p>' +
      '<h2>一、数据与方法</h2><p>样本：<b>' + fm.T + '</b> 期、<b>' + fm.n + '</b> 个观测的面板数据（期 × 数据产品）。方法：第一阶段对每期做截面回归 price = γ₀ + Σγ_d·z_d（z 为标准化价值打分）；第二阶段对逐期系数做时间序列 t 检验，t = γ̄ / (s(γ)/√T)。</p>' +
      '<h2>二、检验结果</h2><table><thead><tr><th>变量</th><th>平均系数 γ̄</th><th>FM 标准误</th><th>t 值</th><th>显著性</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="hint">显著性：*** 1%、** 5%、* 10%（双侧）。</p>' +
      '<h2>三、结论</h2>' + ($('insConclusion') ? $('insConclusion').innerHTML : '') +
      snap('chartFmSeries', '图1 各维度系数的逐期估计（第一阶段）') +
      snap('chartFmBar', '图2 维度平均定价效应与显著性（95% 置信区间）') +
      '<h2>四、说明</h2><p>本报告由数衡 DataScale 平台自动生成。检验所用面板为模拟标准面板（程序生成、种子固定、可复现），结果用于方法可行性验证、不作为实证结论；接入运营机构真实数据后，方法与流程不变。</p>' +
      (bar ? REPORT_SCRIPT : '') + '</body></html>';
  }
  function genInsReport() {
    const html = buildInsReportHTML(true);
    if (!html) { setStatus('请先运行检验', 'err'); return; }
    try {
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const w = (typeof window !== 'undefined' && window.open) ? window.open(url, '_blank') : null;
      if (!w) { const a = document.createElement('a'); a.href = url; a.download = '数衡DataScale_检验报告.html'; a.click(); }
      setStatus('检验报告已生成 ✓（可打印/导出 PDF、Word）', 'ok');
    } catch (e) { setStatus('生成失败：' + e.message, 'err'); }
  }
  function genInsReportDoc() {
    const html = buildInsReportHTML(false);
    if (!html) { setStatus('请先运行检验', 'err'); return; }
    try {
      const doc = html.replace(/^<!DOCTYPE html><html[^>]*>/, '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">');
      const blob = new Blob(['\ufeff' + doc], { type: 'application/msword' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '数衡DataScale_检验报告.doc'; a.click();
      setStatus('检验报告 Word 已导出 ✓', 'ok');
    } catch (e) { setStatus('导出失败：' + e.message, 'err'); }
  }

  /* ================= 版本迭代管理 ================= */
  function loadVersions() { const a = LS.get('pd_versions', null); return Array.isArray(a) ? a : []; }
  let versions = loadVersions();
  function saveVersions() { LS.set('pd_versions', versions); }
  function saveVersion() {
    const d = lastData || PD.computeAll(collect());
    const note = (typeof prompt === 'function' && prompt !== null) ? (prompt('版本备注（记录这一版改了什么，可留空）：', '') || '') : '';
    const v = versions.length ? Math.max.apply(null, versions.map(x => x.v)) + 1 : 1;
    versions.unshift({
      v, t: new Date().toLocaleString('zh-CN'), note, params: collect(),
      kpi: { cop: d.cost.C_op, rmax: d.revenue.R_max, rev: d.value.revenue_cap, ok: d.value.ok, theta: +(d.value.theta.reduce((a, b) => a + b, 0) / (d.value.theta.length || 1)).toFixed(3) },
    });
    if (versions.length > 30) versions.pop();
    saveVersions(); renderVersions(); setStatus('已保存为版本 v' + v + ' ✓（在「方案对比」页查看迭代链）', 'ok');
  }
  function renderVersions() {
    const box = $('versionsBox'); if (!box) return;
    if (!versions.length) { box.innerHTML = '<div class="empty">还没有版本——在工作台点「💾 存为版本」，每次调参存一版，即可形成定价方案的迭代过程。</div>'; return; }
    let rows = '';
    versions.forEach((x, i) => {
      const prev = versions[i + 1];
      let delta = '';
      if (prev && prev.kpi && prev.kpi.rmax) {
        const p = (x.kpi.rmax - prev.kpi.rmax) / prev.kpi.rmax * 100;
        delta = `<span style="font-weight:700;color:${p >= 0 ? CC('s3') : CC('bad')}">${p >= 0 ? '▲' : '▼'} ${Math.abs(p).toFixed(1)}%</span>`;
      }
      rows += `<div style="display:flex;gap:10px;align-items:center;padding:9px 4px;border-bottom:1px dashed var(--border,#e2e8f0);flex-wrap:wrap">
        <span style="background:var(--primary,#2563eb);color:#fff;border-radius:6px;padding:2px 9px;font-size:12px;font-weight:700;flex-shrink:0">v${x.v}</span>
        <div style="flex:1;min-width:220px"><b>${x.note ? x.note : '第 ' + x.v + ' 版'}</b>
          <div class="hint">${x.t} ｜ R_max <b>${x.kpi.rmax}</b> 万 ｜ 组合收入 <b>${x.kpi.rev}</b> 万 ｜ ${delta ? '较上版 R_max ' + delta + ' ｜ ' : ''}<span class="badge ${x.kpi.ok ? 'ok' : 'bad'}">${x.kpi.ok ? '合规' : '超限'}</span> ｜ θ̄ ${x.kpi.theta}</div></div>
        <span style="display:flex;gap:6px;flex-shrink:0">
          <button class="chip" data-vload="${i}">⤵ 载入</button>
          <button class="chip" data-vcmp="${i}">📐 对比</button>
          <button class="chip" data-vdel="${i}">🗑</button>
        </span></div>`;
    });
    box.innerHTML = rows;
    box.querySelectorAll('[data-vload]').forEach(b => b.onclick = () => loadVersion(+b.getAttribute('data-vload')));
    box.querySelectorAll('[data-vcmp]').forEach(b => b.onclick = () => versionToCompare(+b.getAttribute('data-vcmp')));
    box.querySelectorAll('[data-vdel]').forEach(b => b.onclick = () => delVersion(+b.getAttribute('data-vdel')));
  }
  function loadVersion(i) {
    const x = versions[i]; if (!x || !x.params) return;
    fillForms(x.params); selected = -1; run(); switchTab('workbench');
    setStatus('已载入版本 v' + x.v + (x.note ? '（' + x.note + '）' : ''), 'ok');
  }
  function versionToCompare(i) {
    const x = versions[i]; if (!x) return;
    snapshots.push({ name: 'v' + x.v + (x.note ? '·' + x.note.slice(0, 6) : ''), C_op: x.kpi.cop, R_max: x.kpi.rmax, rev: x.kpi.rev, ok: x.kpi.ok, theta: String(x.kpi.theta), delta: '—', alpha: '—' });
    if (snapshots.length > 4) snapshots.shift();
    saveSnapshots(); renderCompare(); switchTab('compare');
    setStatus('版本 v' + x.v + ' 已加入方案对比 ✓', 'ok');
  }
  function delVersion(i) { versions.splice(i, 1); saveVersions(); renderVersions(); }

  /* ================= 标签页 / 主题 / 导出 ================= */
  function switchTab(name) {
    document.body.setAttribute('data-ds-mode',name==='due'?'project':'preview');
    if ($('importBtn')) $('importBtn').disabled = name === 'due';
    if ($('exportBtn')) $('exportBtn').title = name === 'due' ? '导出所选项目分析批次' : '导出浏览器探索结果';
    if ($('printBtn')) $('printBtn').textContent = name === 'due' ? '🖨 当前图表' : '🖨 报告';
    if ($('dsSourceContext')) $('dsSourceContext').textContent = name === 'due'
      ? '项目工作台 · 请在项目分析中心查看当前批次及历史标记'
      : '浏览器探索预览 · 使用本机参数；项目结果见「融资尽调项目」';
    const tabs = document.getElementsByClassName ? document.getElementsByClassName('tab') : [];
    for (let i = 0; i < tabs.length; i++) tabs[i].className = 'tab' + (tabs[i].getAttribute('data-tab') === name ? ' active' : '');
    const panels = document.getElementsByClassName ? document.getElementsByClassName('tab-panel') : [];
    for (let i = 0; i < panels.length; i++) panels[i].className = 'tab-panel' + (panels[i].id === 'tab-' + name ? ' active' : '');
    setTimeout(() => {
      if (name === 'screen') renderScreen();
      if (name === 'sandbox') sandboxRender();
      if (name === 'compare') renderCompare();
      if (name === 'bench') drawBench();
      if (name === 'scan' && scanResult) { drawHeat($('chartScan'), scanResult.grid); renderScanBest(); }
      if (name === 'workbench') run();
      if (name === 'val') renderValuation();
      if (name === 'pledge') renderPledge();
    }, 20);
  }
  function toggleTheme() {
    prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
    savePrefs(); applyPrefs();
    if ($('prefTheme')) $('prefTheme').value = prefs.theme;
    redrawAll();
  }
  function exportJSON() {
    if ($('tab-due')?.classList.contains('active') && window.DSProjectAnalysis) {
      window.DSProjectAnalysis.exportCurrent(); return;
    }
    try {
      const d = lastData || PD.computeAll(collect());
      const blob = new Blob([JSON.stringify({ params: collect(), results: d }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = '公共数据定价测算结果.json'; a.click();
      setStatus('已导出 JSON ✓', 'ok');
    } catch (e) { setStatus('导出失败：' + e.message, 'err'); }
  }

  /* ================= 一键导入 ================= */
  const num = (v, def) => (v !== undefined && v !== '' && !isNaN(+v)) ? +v : def;
  function toCSV(p) {
    const L = [];
    L.push('类型,名称,变动成本,基准价,预期用量,数据质量,稀缺性,场景价值,使用频次,融合复杂度');
    (p.products || []).forEach(x => L.push(['产品', x.name, x.var_cost, x.base_price, x.q_expect, ...(x.score || [3, 3, 3, 3, 3])].join(',')));
    L.push('');
    const P = [['shared_cost', p.shared_cost], ['synergy', p.synergy], ['RAB', p.RAB], ['r_f', p.r_f],
      ['delta', p.delta], ['tax_rate', p.tax_rate], ['alpha', p.alpha],
      ['tier_edges', (p.tiers.edges || []).join(';')], ['tier_prices', (p.tiers.prices || []).join(';')],
      ['elasticity', p.elasticity], ['price_change', p.price_change], ['profit_total', p.profit_total]];
    P.forEach(([k, v]) => L.push(['参数', k, v].join(',')));
    L.push('');
    L.push('类型,名称,贡献份额');
    (p.parties || []).forEach(x => L.push(['参与方', x.name, x.contrib].join(',')));
    return L.join('\n');
  }
  function downloadCSV(text, name) {
    const blob = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
  }
  function parseImport(text) {
    text = (text || '').trim();
    if (!text) throw new Error('内容为空');
    const base = PD.defaultParams();
    if (text[0] === '{' || text[0] === '[') {                 // JSON
      const j = JSON.parse(text);
      const p = j.params || j.data || j;
      if (!p || !p.products) throw new Error('JSON 中未找到 products 字段');
      return Object.assign({}, base, p, { tiers: Object.assign({}, base.tiers, p.tiers || {}) });
    }
    const lines = text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
    if (!lines.length) throw new Error('无有效数据行');
    const delim = lines[0].indexOf('\t') >= 0 ? '\t' : (lines[0].indexOf(',') >= 0 ? ',' : /\s+/);
    const products = [], parties = [], params = {};
    lines.forEach((line, li) => {
      const cells = line.split(delim).map(s => s.trim().replace(/^"|"$/g, ''));
      const tag = (cells[0] || '').toLowerCase();
      const isHeader = li === 0 && /名称|成本|产品|name|cost/i.test(line) && isNaN(+(cells[2] || 'x'));
      if (isHeader && cells[0] !== '产品') return;
      if (tag === '产品' || tag === 'product') {
        products.push({ name: cells[1], var_cost: +cells[2] || 0, base_price: +cells[3] || 0, q_expect: +cells[4] || 0, score: cells.slice(5, 10).map(v => +v || 3) });
      } else if (tag === '参数' || tag === 'param') {
        params[cells[1]] = cells[2];
      } else if (tag === '参与方' || tag === 'party') {
        parties.push({ name: cells[1], contrib: +cells[2] || 0 });
      } else if (cells.length >= 5 && cells[0] && !isNaN(+cells[1])) {
        products.push({ name: cells[0], var_cost: +cells[1] || 0, base_price: +cells[2] || 0, q_expect: +cells[3] || 0, score: cells.slice(4, 9).map(v => +v || 3) });
      }
    });
    if (!products.length) throw new Error('未解析到产品数据（请检查列格式）');
    const sp = (k) => (params[k] || '').toString().split(/[;|、]/).map(Number).filter(x => !isNaN(x));
    return {
      products,
      shared_cost: num(params.shared_cost, base.shared_cost), synergy: num(params.synergy, base.synergy),
      RAB: num(params.RAB, base.RAB), r_f: num(params.r_f, base.r_f), delta: num(params.delta, base.delta),
      tax_rate: num(params.tax_rate, base.tax_rate), alpha: num(params.alpha, base.alpha),
      tiers: {
        edges: sp('tier_edges').length ? sp('tier_edges') : base.tiers.edges,
        prices: sp('tier_prices').length ? sp('tier_prices') : base.tiers.prices,
      },
      elasticity: num(params.elasticity, base.elasticity), price_change: num(params.price_change, base.price_change),
      parties: parties.length ? parties : base.parties, profit_total: num(params.profit_total, base.profit_total),
    };
  }
  function doImport(text) {
    const p = parseImport(text);
    fillForms(p); selected = -1; run();
    setStatus('导入成功 ✓（' + p.products.length + ' 个产品）', 'ok');
    return p.products.length;
  }
  function openImport() { if ($('importModal')) { $('importModal').className = 'modal show'; if ($('importMsg')) $('importMsg').textContent = ''; } }

  /* ================= 行业基准库（公开信息整理，可随时变更） ================= */
  const BENCH_DEFAULT = [
    { name: '金融风控核验', price: 1.20, score: [5, 4, 5, 5, 4], note: '信贷风控/反欺诈类数据产品' },
    { name: '交通出行', price: 0.70, score: [4, 3, 4, 5, 3], note: '交通位置与出行类' },
    { name: '医疗健康', price: 1.50, score: [5, 5, 4, 3, 4], note: '医疗健康类' },
    { name: '企业征信', price: 0.80, score: [4, 4, 5, 4, 3], note: '企业信用类' },
    { name: '文旅消费', price: 0.45, score: [3, 3, 3, 4, 2], note: '文化旅游消费类' },
    { name: '社保就业', price: 0.35, score: [4, 4, 3, 3, 3], note: '社保与就业类' },
    { name: '市场监管', price: 0.60, score: [4, 3, 4, 3, 3], note: '市场监管类' },
    { name: '气象环境', price: 0.50, score: [3, 4, 4, 3, 4], note: '气象环境类' },
  ];
  function cloneBench() { return BENCH_DEFAULT.map(x => ({ name: x.name, price: x.price, score: x.score.slice(), note: x.note || '' })); }
  function loadBench() { try { if (typeof localStorage !== 'undefined') { const s = localStorage.getItem('pd_bench'); if (s) { const a = JSON.parse(s); if (Array.isArray(a) && a.length) return a; } } } catch (e) { } return null; }
  function saveBench() { try { if (typeof localStorage !== 'undefined') localStorage.setItem('pd_bench', JSON.stringify(bench)); } catch (e) { } }
  let bench = loadBench() || cloneBench();
  let benchSelIdx = 0;

  function benchFor(name) { const m = bench.find(b => b.name === name); return (m || bench[benchSelIdx] || { price: 0 }).price; }
  function renderBenchEdit() {
    const box = $('benchEdit'); if (!box) return;
    box.innerHTML = '';
    bench.forEach((b, i) => {
      const row = document.createElement('div');
      row.className = 'prod-row';
      row.innerHTML = `<input type="text" class="b-name" value="${b.name}">
        <input type="number" class="b-price" step="0.05" value="${b.price}">
        <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:3px">${b.score.map(s => `<input type="number" class="b-score" min="1" max="5" value="${s}">`).join('')}</div>
        <div class="del" title="删除">✕</div>`;
      row.querySelector('.del').onclick = () => { bench.splice(i, 1); if (benchSelIdx >= bench.length) benchSelIdx = Math.max(0, bench.length - 1); renderBench(); saveBench(); };
      row.querySelector('.b-name').oninput = (e) => { b.name = e.target.value; fillBenchSel(); drawBench(); };
      row.querySelector('.b-price').oninput = (e) => { b.price = +e.target.value || 0; drawBench(); saveBench(); };
      const scs = row.querySelectorAll('.b-score');
      for (let k = 0; k < scs.length; k++) scs[k].oninput = (e) => { b.score[k] = +e.target.value || 3; drawBench(); saveBench(); };
      box.appendChild(row);
    });
  }
  function fillBenchSel() {
    const sel = $('benchSel'); if (!sel) return;
    sel.innerHTML = '';
    bench.forEach((b, i) => { const o = document.createElement('option'); o.value = i; o.textContent = b.name; sel.appendChild(o); });
    sel.value = String(benchSelIdx);
  }
  /* ================= 实测价格参照（全国 316 条公共数据运营采购项目 · 2026-09-28 采集） ================= */
  const BENCH_REAL = {
    total: 316, withAmount: 279, sumYi: 35.13, provinces: 31, firstHand: 73,
    byLevel: [
      { k: '省级', n: 101, p25: 140, p50: 468, p75: 1945, lo: 8.9, hi: 14700 },
      { k: '市级', n: 119, p25: 157, p50: 333, p75: 1580, lo: 5.6, hi: 12320 },
      { k: '区县级', n: 59, p25: 105, p50: 256, p75: 482, lo: 6.9, hi: 9931 },
    ],
    byType: [
      { k: '平台建设', n: 117, p25: 261, p50: 727, p75: 2507, lo: 8.9, hi: 12320 },
      { k: '运营服务', n: 67, p25: 177, p50: 328, p75: 1170, lo: 36.8, hi: 14700 },
      { k: '数据治理', n: 59, p25: 97, p50: 201, p75: 487, lo: 10.0, hi: 2826 },
      { k: '综合', n: 36, p25: 26, p50: 65, p75: 137, lo: 5.6, hi: 4868 },
    ],
    cross: [
      { k: '省级·平台建设', n: 44, p50: 951 }, { k: '市级·平台建设', n: 59, p50: 550 },
      { k: '省级·运营服务', n: 21, p50: 528 }, { k: '市级·运营服务', n: 19, p50: 300 },
      { k: '区县级·运营服务', n: 27, p50: 319 }, { k: '省级·数据治理', n: 18, p50: 528 },
      { k: '市级·数据治理', n: 25, p50: 175 }, { k: '区县级·数据治理', n: 16, p50: 132 },
      { k: '区县级·平台建设', n: 14, p50: 328 }, { k: '市级·综合', n: 16, p50: 278 },
    ],
  };
  function renderBenchReal() {
    if (!$('benchReal')) return;
    const R = BENCH_REAL;
    let h = '<p class="hint" style="margin-bottom:8px">共 <b>' + R.total + '</b> 条项目记录，覆盖 <b>' + R.provinces + '</b> 个省级行政区，其中 <b>'
      + R.withAmount + '</b> 条披露金额，合计约 <b>' + R.sumYi + ' 亿元</b>，一手公告占 <b>' + R.firstHand + '%</b>（金额单位：万元）。</p>';
    const tb = (title, rows) => {
      let t = '<div class="prod-head" style="margin:8px 0 4px">' + title + '</div><table><thead><tr><th>分类</th><th>样本数</th><th>P25</th><th>中位数</th><th>P75</th><th>金额区间</th></tr></thead><tbody>';
      rows.forEach(r => {
        t += '<tr><td>' + r.k + '</td><td>' + r.n + '</td><td>' + r.p25 + '</td><td><b>' + r.p50 + '</b></td><td>' + r.p75 + '</td><td>' + r.lo + ' – ' + r.hi + '</td></tr>';
      });
      return t + '</tbody></table>';
    };
    h += tb('① 按政府层级', R.byLevel);
    h += tb('② 按采购内容类型', R.byType);
    h += '<div class="prod-head" style="margin:10px 0 4px">③ 层级 × 类型 交叉（中位价，万元）</div><table><thead><tr><th>组合</th><th>样本数</th><th>中位价</th></tr></thead><tbody>';
    R.cross.forEach(r => { h += '<tr><td>' + r.k + '</td><td>' + r.n + '</td><td><b>' + r.p50 + '</b></td></tr>'; });
    h += '</tbody></table>';
    h += '<p class="hint" style="margin-top:8px;line-height:1.8">用法：① 平台“成本归集”可参照同层级、同类型项目的中位价与四分位区间校验成本规模是否合理；'
      + '② 测算结果若远超同层级项目价格带，应检查成本假设或拆分是否恰当。'
      + '<br>局限：政府采购成交价为项目承包价，与《发改价格〔2025〕65号》规定的公共数据运营服务费（按项/条/次计价）口径不同；'
      + '样本存在地区与类型的选择性偏差（西部、东北公开度较低，机构遴选类项目多数不披露金额）。</p>';
    $('benchReal').innerHTML = h;
  }
  function renderBench() { renderBenchEdit(); fillBenchSel(); drawBench(); renderBenchReal(); }
  function drawBench() {
    const cv = $('chartBench'); if (!cv || !cv.getContext) return;
    const ps = (lastParams && lastParams.products) || collect().products || [];
    const names = ps.map(p => p.name), cur = ps.map(p => +p.base_price || 0), ref = ps.map(p => benchFor(p.name));
    drawBar(cv, names, [{ label: '当前基准价', data: cur, color: CC('s1') }, { label: '行业基准', data: ref, color: CC('s4') }], { horizontal: true });
    let rows = '';
    names.forEach((n, i) => {
      const dev = ref[i] ? (cur[i] - ref[i]) / ref[i] * 100 : 0;
      const cls = Math.abs(dev) <= 15 ? 'ok' : 'bad';
      rows += `<tr><td>${n}</td><td>${cur[i].toFixed(2)}</td><td>${ref[i].toFixed(2)}</td><td><span class="badge ${cls}">${dev >= 0 ? '+' : ''}${dev.toFixed(1)}%</span></td></tr>`;
    });
    if ($('benchTable')) $('benchTable').innerHTML = `<table id="snapshotTable"><thead><tr><th>数据产品</th><th>当前价(元/条)</th><th>行业基准(元/条)</th><th>偏离度</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  function benchApply() {
    const rows = [...$('productList').children]; let n = 0;
    rows.forEach(r => {
      const nm = r.querySelector('.p-name').value;
      const b = bench.find(x => x.name === nm);
      if (b) { r.querySelector('.p-base').value = b.price; const scs = r.querySelectorAll('.p-score'); b.score.forEach((s, k) => { if (scs[k]) scs[k].value = s; }); n++; }
    });
    if (!n && rows.length && bench[benchSelIdx]) {
      const b = bench[benchSelIdx];
      rows[0].querySelector('.p-name').value = b.name;
      rows[0].querySelector('.p-base').value = b.price;
      const scs = rows[0].querySelectorAll('.p-score'); b.score.forEach((s, k) => { if (scs[k]) scs[k].value = s; });
      n = 1;
    }
    selected = -1; run(); setStatus('已套用行业基准（' + n + ' 个产品）', 'ok');
  }
  function benchToCSV() {
    const L = ['行业,基准价,数据质量,稀缺性,场景价值,使用频次,融合复杂度'];
    bench.forEach(b => L.push(['行业', b.name, b.price, ...b.score].join(',')));
    return L.join('\n');
  }
  function benchParse(text) {
    text = (text || '').trim(); if (!text) throw new Error('内容为空');
    if (text[0] === '[' || text[0] === '{') {
      const j = JSON.parse(text); const arr = j.bench || j;
      if (!Array.isArray(arr)) throw new Error('JSON 应为数组');
      return arr.map(b => ({ name: b.name, price: +b.price || 0, score: (b.score || [3, 3, 3, 3, 3]).map(Number) }));
    }
    const lines = text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
    const delim = lines[0].indexOf('\t') >= 0 ? '\t' : ',';
    const out = [];
    lines.forEach((l, i) => {
      const c = l.split(delim).map(s => s.trim());
      let nm, price, score;
      if (/^(行业|bench)$/i.test(c[0])) { nm = c[1]; price = +c[2]; score = c.slice(3, 8); }
      else { if (i === 0 && /name|名称|行业/i.test(l) && isNaN(+c[1])) return; nm = c[0]; price = +c[1]; score = c.slice(2, 7); }
      if (!nm || isNaN(price)) return;
      out.push({ name: nm, price, score: score.map(v => +v || 3) });
    });
    if (!out.length) throw new Error('未解析到行业基准（需 6 列或带“行业”标签）');
    return out;
  }

  /* ================= 地方定价模式库（近 20 年政策实践整理） ================= */
  const LOCAL_MODELS = [
    { region: '国家', year: '2025-01', doc: '发改价格〔2025〕65号', model: '最高准许收入 → 上限收费标准 → 具体收费标准', rate: '准许利润率 = 10年期国债收益率 + ≤6个百分点', note: '评估周期≤3年；实际收入偏离准许收入 >10% 调上限价、≤10% 由运营机构自调具体价' },
    { region: '福建', year: '2025-03', doc: '福建省公共数据运营服务费收费标准（试行）', model: '技术服务费 + 存算设施使用费', rate: '0.10 / 0.08 / 0.06 元·项/条/次', tiers: [300, 3000, 100000], tierPrices: [0.10, 0.08, 0.06], note: '全国首份省级标准；数据使用量 = 数据项个数 × 记录条数 × 模型调用次数；公益免技术服务费，每场景赠 2vCPU+6G+10G' },
    { region: '广州', year: '2025-08', doc: '广州市公共数据运营服务费收费标准（试行）', model: '基础技术服务费 + 调用费（运商分离）', rate: '再开发 9,800元/年；使用 50,000元/年含400万调用；调用 ≤0.3/0.24/0.18', tiers: [400, 2000, 6000, 100000], tierPrices: [0.30, 0.24, 0.18, 0.12], note: '全国首份城市级标准；数据调用量 = 核心字段项 × 成功调用次数；产品经营权 100% 归数据商' },
    { region: '贵州', year: '2025-12', doc: '贵州省公共数据运营服务费收费标准（试行）', model: '标准化（按次/订阅/定量）+ 定制化“一事一议”', rate: '运算 0.10元/次、核验 0.08元/次；包月 4万、包年 40万、定量 40万=100万次', tiers: [200, 2000, 100000], tierPrices: [0.10, 0.08, 0.05], note: '阶梯优惠：≤200万原价、200–2000万 8折、>2000万 5折；定制化按“收益共享、成本共担”协商' },
    { region: '安徽', year: '2025', doc: '安徽省公共数据运营服务收费标准', model: '基础价 × 服务系数', rate: '服务系数 0.8 – 2.0', note: '场景创新系数 ≥0.8（产业扶持折扣）、复杂度系数 ≤2.0（复杂性溢价）——最接近“智能调价”的制度化设计' },
    { region: '湖南', year: '2026-08', doc: '湖南省公共数据授权运营收益分配管理暂行办法', model: '收益分配办法（多方分润）', rate: '——', note: '原则“谁投入、谁贡献、谁受益”；分润主体：实施机构 + 运营机构 + 数据提供单位；评估周期≤1年；超额收益上缴；按比例反哺数据治理' },
    { region: '江西', year: '2026-10', doc: '江西省公共数据资源授权运营价格管理办法（试行）', model: '最高准许收入 + 上限价 + 自主定价（分级管理）', rate: '利润率 = 10年期国债收益率 + ≤6个百分点', note: '省级 + 设区市两级定价权限；试行期≤2年；须公示收费清单并建立异议处理机制' },
  ];
  function renderLocalModels() {
    const box = $('localBox'); if (!box) return;
    let rows = '';
    LOCAL_MODELS.forEach((m, i) => {
      rows += '<tr>' +
        '<td style="text-align:left"><b>' + m.region + '</b><br><span class="hint">' + m.year + '</span></td>' +
        '<td style="text-align:left"><span class="hint">' + m.doc + '</span></td>' +
        '<td style="text-align:left">' + m.model + '</td>' +
        '<td style="text-align:left">' + m.rate + '</td>' +
        '<td style="text-align:left"><span class="hint">' + m.note + '</span></td>' +
        '<td>' + (m.tierPrices ? '<button class="chip" data-lm="' + i + '">套用阶梯</button>' : '—') + '</td>' +
        '</tr>';
    });
    box.innerHTML = '<table><thead><tr><th>地区/时间</th><th>文件</th><th>定价模式</th><th>费率/系数</th><th>要点</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="hint" style="margin-top:8px">依据各地已公开的政策文件与收费标准整理（截至 2026 年），数值以官方发布为准；“套用阶梯”可将该地区阶梯档位与单价一键填入工作台。</p>';
    box.querySelectorAll('[data-lm]').forEach(b => b.onclick = () => applyLocalModel(+b.getAttribute('data-lm')));
  }
  function applyLocalModel(i) {
    const m = LOCAL_MODELS[i];
    if (!m || !m.tierPrices) return;
    $('tier_edges').value = m.tiers.join(',');
    $('tier_prices').value = m.tierPrices.join(',');
    run(); switchTab('workbench');
    setStatus('已套用「' + m.region + '」阶梯参数到工作台 ✓', 'ok');
  }

  /* ================= 价值维度权重（AHP） ================= */
  const DEFAULT_W = [0.30, 0.20, 0.25, 0.15, 0.10];
  function renderWeights() {
    const box = $('wBox'); if (!box) return;
    const cur = (lastParams && lastParams.w_ahp) ? lastParams.w_ahp : DEFAULT_W;
    box.innerHTML = '';
    DIMS.forEach((d, i) => {
      const l = document.createElement('label');
      l.innerHTML = d + '<input type="number" class="w-in" step="0.05" min="0" value="' + (Number(cur[i] || 0)).toFixed(2) + '">';
      l.querySelector('.w-in').oninput = updateWeights;
      box.appendChild(l);
    });
    updateWeights();
  }
  function readWeights() {
    const box = $('wBox'); if (!box) return null;
    const ins = box.querySelectorAll ? box.querySelectorAll('.w-in') : [];
    if (!ins.length) return null;
    const vals = [];
    for (let i = 0; i < ins.length; i++) vals.push(+ins[i].value || 0);
    const s = vals.reduce((a, b) => a + b, 0) || 1;
    return vals.map(v => v / s);
  }
  function updateWeights() {
    const w = readWeights(); if (!w || !$('wMsg')) return;
    $('wMsg').innerHTML = '归一化权重：' + w.map((x, i) => DIMS[i] + ' ' + (x * 100).toFixed(0) + '%').join(' ｜ ') + '（合计 100%）';
  }

  /* ================= 数据质量校验 ================= */
  function validate(p) {
    const w = [];
    if (!p) return ['参数为空'];
    if (p.RAB <= 0) w.push('受监管资产基础 RAB 应大于 0');
    if (p.shared_cost < 0) w.push('共用固定成本不应为负');
    (p.products || []).forEach(x => {
      if (x.var_cost < 0) w.push('产品「' + x.name + '」变动成本为负');
      if (x.base_price <= 0) w.push('产品「' + x.name + '」基准价应大于 0');
      if ((x.score || []).some(s => s < 1 || s > 5)) w.push('产品「' + x.name + '」价值打分应在 1–5 之间');
    });
    if (p.tiers && p.tiers.edges && p.tiers.prices && p.tiers.edges.length !== p.tiers.prices.length)
      w.push('阶梯上界与单价的个数不一致');
    return w;
  }

  /* ================= 情景扫描（自动寻优） ================= */
  let scanResult = null;
  function scanRun() {
    const base = collect();
    const d0 = +$('scD0').value, d1 = +$('scD1').value, a0 = +$('scA0').value, a1 = +$('scA1').value;
    const N = Math.max(5, Math.min(60, +$('scN').value || 25));
    const target = $('scTarget') ? $('scTarget').value : 'rev';
    const grid = [], flat = [];
    for (let yi = 0; yi < N; yi++) {
      const row = [], dv = d0 + (d1 - d0) * yi / (N - 1);
      for (let xi = 0; xi < N; xi++) {
        const av = a0 + (a1 - a0) * xi / (N - 1);
        const r = PD.computeAll(Object.assign({}, base, { delta: dv, alpha: av }));
        const ok = r.value.ok;
        const val = ok ? (target === 'ratio' ? r.value.revenue_cap / r.revenue.R_max : r.value.revenue_cap) : NaN;
        const cell = { v: val, ok, delta: dv, alpha: av, rmax: r.revenue.R_max, rev: r.value.revenue_cap };
        row.push(cell); if (ok) flat.push(cell);
      }
      grid.push(row);
    }
    flat.sort((a, b) => b.v - a.v);
    scanResult = { grid, best: flat[0] || null, top: flat.slice(0, 8), N, target };
    drawHeat($('chartScan'), grid);
    renderScanBest();
    if ($('scMsg')) $('scMsg').textContent = '扫描完成：' + (N * N) + ' 组，合规 ' + flat.length + ' 组。';
    setStatus('情景扫描完成 ✓', 'ok');
  }
  function renderScanBest() {
    const box = $('scBest'); if (!box) return;
    const b = scanResult && scanResult.best;
    if (!b) { box.innerHTML = '未找到合规方案——请放宽 δ 上限或检查参数。'; return; }
    box.innerHTML = '<div class="kpis" style="grid-template-columns:1fr 1fr;margin:0 0 8px">' +
      '<div class="kpi"><div class="k">最优 δ</div><div class="v">' + (b.delta * 100).toFixed(1) + '<small>%</small></div></div>' +
      '<div class="kpi"><div class="k">最优 α</div><div class="v">' + b.alpha.toFixed(2) + '</div></div>' +
      '<div class="kpi"><div class="k">最高准许收入</div><div class="v">' + b.rmax + '<small> 万元</small></div></div>' +
      '<div class="kpi ok"><div class="k">组合收入</div><div class="v">' + b.rev + '<small> 万元</small></div></div></div>';
    let rows = '';
    scanResult.top.forEach((t, i) => {
      rows += '<tr><td>' + (i + 1) + '</td><td>' + (t.delta * 100).toFixed(1) + '%</td><td>' + t.alpha.toFixed(2) + '</td><td>' + t.rev + '</td><td>' + t.rmax + '</td><td><span class="badge ok">通过</span></td></tr>';
    });
    if ($('scTable')) $('scTable').innerHTML = '<table id="snapshotTable"><thead><tr><th>#</th><th>δ</th><th>α</th><th>组合收入</th><th>R_max</th><th>合规</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  function scanApply() {
    const b = scanResult && scanResult.best;
    if (!b) { setStatus('请先执行扫描', 'err'); return; }
    $('delta').value = b.delta.toFixed(3); $('alpha').value = b.alpha.toFixed(2);
    run(); switchTab('workbench');
    setStatus('已套用最优参数：δ=' + (b.delta * 100).toFixed(1) + '%, α=' + b.alpha.toFixed(2), 'ok');
  }
  function heatColor(t) {
    const stops = [[37, 99, 235], [14, 165, 233], [250, 204, 21], [239, 68, 68]];
    const seg = Math.min(2.999, t * 3), i = Math.floor(seg), f = seg - i;
    const a = stops[i], b = stops[i + 1];
    return 'rgb(' + Math.round(a[0] + (b[0] - a[0]) * f) + ',' + Math.round(a[1] + (b[1] - a[1]) * f) + ',' + Math.round(a[2] + (b[2] - a[2]) * f) + ')';
  }
  function drawHeat(cv, grid) {
    if (!cv || !cv.getContext) return;
    const { ctx, w, h } = setup(cv);
    const padL = 46, padR = 16, padT = 22, padB = 34;
    const pw = w - padL - padR, ph = h - padT - padB;
    const N = grid.length;
    let mx = 0, mn = Infinity;
    grid.forEach(r => r.forEach(c => { if (c.ok) { mx = Math.max(mx, c.v); mn = Math.min(mn, c.v); } }));
    if (!isFinite(mn)) mn = 0;
    const cw = pw / N, ch = ph / N;
    for (let yi = 0; yi < N; yi++) {
      for (let xi = 0; xi < N; xi++) {
        const c = grid[yi][xi];
        const x = padL + xi * cw, y = padT + (N - 1 - yi) * ch;
        const col = c.ok ? heatColor(mx > mn ? (c.v - mn) / (mx - mn) : 0.5) : CC('grid');
        ctx.fillStyle = col; ctx.fillRect(x, y, cw + 0.6, ch + 0.6);
        cv.__hit.rects.push({ x, y, w: cw, h: ch, tip: '<b>δ=' + (c.delta * 100).toFixed(1) + '% , α=' + c.alpha.toFixed(2) + '</b><br>R_max：' + c.rmax + '<br>组合收入：' + c.rev + '<br>' + (c.ok ? '合规 ✓' : '超限 ✗') });
      }
    }
    ctx.strokeStyle = CC('axis'); ctx.fillStyle = CC('axis'); ctx.font = '10.5px sans-serif';
    ctx.textAlign = 'right'; ctx.fillText('δ', padL - 12, padT + 4);
    ctx.textAlign = 'center'; ctx.fillText('α →', padL + pw / 2, h - 8);
    ctx.fillText((grid[0][0].delta * 100).toFixed(0) + '%', padL + 8, padT + ph + 14);
    ctx.fillText((grid[N - 1][0].delta * 100).toFixed(0) + '%', padL + 10, padT + 14);
    ctx.textAlign = 'left';
    ctx.fillText((grid[0][0].alpha).toFixed(2), padL, padT + ph + 14);
    ctx.textAlign = 'right';
    ctx.fillText((grid[0][N - 1].alpha).toFixed(2), padL + pw, padT + ph + 14);
  }

  /* ================= 报告与结果导出 ================= */
  function thetaRows() {
    const d = lastData; if (!d) return '';
    return d.names.map((n, i) => '<tr><td>' + n + '</td><td>' + d.value.theta[i].toFixed(3) + '</td><td>' + d.value.p_up[i].toFixed(2) + '</td></tr>').join('');
  }
  function exportThetaCSV() {
    const d = lastData; if (!d) { setStatus('请先测算', 'err'); return; }
    const L = ['数据产品,价值系数θ,上限价(元/条)'];
    d.names.forEach((n, i) => L.push([n, d.value.theta[i].toFixed(3), d.value.p_up[i].toFixed(2)].join(',')));
    downloadCSV(L.join('\n'), '价值系数与上限价.csv');
    setStatus('结果表已导出 CSV ✓', 'ok');
  }
  function copyTheta() {
    const d = lastData; if (!d) { setStatus('请先测算', 'err'); return; }
    const txt = d.names.map((n, i) => n + '\t' + d.value.theta[i].toFixed(3) + '\t' + d.value.p_up[i].toFixed(2)).join('\n');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function () { setStatus('已复制到剪贴板，可直接粘贴到 Word/Excel ✓', 'ok'); }, function () { setStatus('复制失败，请改用导出 CSV', 'err'); });
      } else setStatus('当前环境不支持剪贴板，请改用导出 CSV', 'err');
    } catch (e) { setStatus('复制失败：' + e.message, 'err'); }
  }
  function snapCanvas(id) {
    try { const cv = $(id); if (cv && cv.toDataURL) return cv.toDataURL('image/png'); } catch (e) { }
    return '';
  }
  function buildReportHTML(bar) {
    const d = lastData, p = lastParams; if (!d || !p) return '';
    const now = new Date().toLocaleString('zh-CN');
    const figs = [['chartCost', '图1 成本分摊对比'], ['chartRadar', '图2 价值维度雷达图'], ['chartTier', '图3 阶梯累进计费曲线'], ['chartPie', '图4 Shapley 收益分配'], ['chartSens', '图5 敏感性分析'], ['chartStack', '图8 成本结构'], ['chartTornado', '图14 关键参数敏感性（龙卷风图 · ±20%）']]
      .map(function (x) { const src = snapCanvas(x[0]); return src ? '<figure><img src="' + src + '" alt=""><figcaption>' + x[1] + '</figcaption></figure>' : ''; }).join('');
    const params = [
      ['数据产品数', (p.products || []).length], ['共用固定成本', p.shared_cost + ' 万元'], ['受监管资产基础 RAB', p.RAB + ' 万元'],
      ['风险补偿 δ', (p.delta * 100).toFixed(1) + '%'], ['赋权系数 α', p.alpha], ['综合税率', (p.tax_rate * 100).toFixed(0) + '%'],
    ].map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>'; }).join('');
    const ok = d.value.ok;
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>数衡DataScale · 公共数据定价测算报告</title><style>' +
      'body{font-family:"Microsoft YaHei","Noto Sans SC",sans-serif;max-width:900px;margin:0 auto;padding:32px;color:#0f172a;line-height:1.7}' +
      'h1{font-size:24px;text-align:center;color:#1e3a8a;border-bottom:3px solid #2563eb;padding-bottom:14px}' +
      'h2{font-size:17px;color:#1e3a8a;margin-top:28px;border-left:4px solid #2563eb;padding-left:10px}' +
      '.meta{text-align:center;color:#64748b;font-size:13px}table{width:100%;border-collapse:collapse;margin:12px 0;font-size:13.5px}' +
      'th,td{border:1px solid #cbd5e1;padding:8px 10px;text-align:center}th{background:#eff6ff;color:#1e3a8a}' +
      '.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:14px 0}' +
      '.kpi{border:1px solid #cbd5e1;border-radius:10px;padding:14px}.kpi .k{font-size:12px;color:#64748b}.kpi .v{font-size:22px;font-weight:800;color:#2563eb}' +
      '.badge{display:inline-block;padding:3px 12px;border-radius:14px;font-weight:600}.ok{background:#dcfce7;color:#16a34a}.bad{background:#fee2e2;color:#dc2626}' +
      'figure{margin:16px 0;text-align:center}img{max-width:100%;border:1px solid #e2e8f0;border-radius:10px}figcaption{font-size:12.5px;color:#64748b;margin-top:6px}' +
      '@media print{body{padding:0}}' +
      '</style></head><body>' + (bar ? REPORT_BAR : '') +
      '<h1>公共数据资源授权运营定价测算报告</h1>' +
      '<p class="meta">生成时间：' + now + '　｜　发布：数衡 DataScale 数据资产价值评估与融资服务平台 V3.18</p>' +
      '<h2>一、参数摘要</h2><table>' + params + '</table>' +
      '<h2>二、核心结果</h2><div class="kpis">' +
      '<div class="kpi"><div class="k">经营成本 C_op</div><div class="v">' + d.cost.C_op + ' 万元</div></div>' +
      '<div class="kpi"><div class="k">最高准许收入 R_max</div><div class="v">' + d.revenue.R_max + ' 万元</div></div>' +
      '<div class="kpi"><div class="k">上限价组合收入</div><div class="v">' + d.value.revenue_cap + ' 万元</div></div>' +
      '<div class="kpi"><div class="k">合规校验</div><div class="v"><span class="badge ' + (ok ? 'ok' : 'bad') + '">' + (ok ? '通过 ✓' : '超限 ✗') + '</span></div></div></div>' +
      '<h2>三、价值系数与上限价</h2><table><thead><tr><th>数据产品</th><th>价值系数 θ</th><th>上限价（元/条）</th></tr></thead><tbody>' + thetaRows() + '</tbody></table>' +
      '<h2>四、图表</h2>' + figs +
      '<h2>五、结论</h2><p>在“成本基准＋价值调整”混合定价框架下，本次测算核定最高准许收入 <b>' + d.revenue.R_max + ' 万元</b>，各类数据产品按上限价测算的组合收入为 <b>' + d.value.revenue_cap + ' 万元</b>，' + (ok ? '满足 Σp·q ≤ R_max 的合规约束' : '超出最高准许收入，需下调价格参数') + '。价值系数体现了数据质量、稀缺性、场景价值等维度差异，实现“成本覆盖、价值定价”。</p>' +
      '<h2>六、说明</h2><p>本报告由数衡 DataScale（公共数据资源授权运营智能定价平台）自动生成，模型与《关于建立公共数据资源授权运营价格形成机制的通知》（发改价格〔2025〕65号）机制一致。所用数据为演示/输入参数，实际应用请以主管部门发布的标准与真实业务数据为准。</p>' +
      (bar ? REPORT_SCRIPT : '') +
      '</body></html>';
  }
  const RB_BTN = 'font-family:inherit;font-size:13px;padding:8px 16px;margin:0 6px;border:1px solid #2563eb;border-radius:8px;cursor:pointer';
  const REPORT_BAR = '<div class="noprint" style="position:sticky;top:0;background:#fff;border-bottom:1px solid #e2e8f0;padding:10px 0;margin-bottom:16px;text-align:center;z-index:9">' +
    '<span style="font-size:13px;color:#64748b;margin-right:8px">报告导出：</span>' +
    '<button onclick="window.print()" style="' + RB_BTN + ';background:#2563eb;color:#fff">🖨 打印 / 存为 PDF</button>' +
    '<button onclick="dlReport(\'doc\')" style="' + RB_BTN + ';background:#fff;color:#2563eb">⬇ 下载 Word (.doc)</button>' +
    '<button onclick="dlReport(\'html\')" style="' + RB_BTN + ';background:#fff;color:#2563eb">⬇ 下载 HTML</button>' +
    '</div><style>@media print{.noprint{display:none!important}}</style>';
  const REPORT_SCRIPT = "<script>function dlReport(kind){var c=document.body.cloneNode(true);var nb=c.querySelector('.noprint');if(nb)nb.parentNode.removeChild(nb);var inner=c.innerHTML;var isDoc=(kind==='doc');var head=isDoc?'<html xmlns:o=\"urn:schemas-microsoft-com:office:office\" xmlns:w=\"urn:schemas-microsoft-com:office:word\"><head><meta charset=\"utf-8\"></head><body>':'<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"></head><body>';var html=head+inner+'</body></html>';var blob=new Blob([html],{type:isDoc?'application/msword':'text/html;charset=utf-8'});var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='数衡DataScale_测算报告.'+(isDoc?'doc':'html');a.click();}<\/script>";
  function genReport() {
    const html = buildReportHTML(true);
    if (!html) { setStatus('请先测算', 'err'); return; }
    try {
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const w = (typeof window !== 'undefined' && window.open) ? window.open(url, '_blank') : null;
      if (!w) { const a = document.createElement('a'); a.href = url; a.download = '数衡DataScale_测算报告.html'; a.click(); }
      setStatus('报告已生成 ✓（窗口内可打印/导出 PDF、Word）', 'ok');
    } catch (e) { setStatus('生成失败：' + e.message, 'err'); }
  }
  function genReportDoc() {
    const html = buildReportHTML(false);
    if (!html) { setStatus('请先测算', 'err'); return; }
    try {
      const doc = html.replace(/^<!DOCTYPE html><html[^>]*>/, '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">');
      const blob = new Blob(['\ufeff' + doc], { type: 'application/msword' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '数衡DataScale_测算报告.doc'; a.click();
      setStatus('Word 报告已导出 ✓', 'ok');
    } catch (e) { setStatus('导出失败：' + e.message, 'err'); }
  }

  /* ================= 启动封面 ================= */
  (function initSplash() {
    const sp = $('splash'); if (!sp) return;
    let done = false;
    const enter = () => {
      if (done) return; done = true;
      sp.className = 'splash hide';
      setTimeout(() => { try { if (sp.parentNode) sp.parentNode.removeChild(sp); } catch (e) {} }, 720);
    };
    const btn = $('splashEnter'); if (btn) btn.onclick = enter;
    sp.onclick = enter;
    setTimeout(enter, 3400);
  })();

  /* ================= 事件 ================= */
  $('addProduct').onclick = () => $('productList').appendChild(productRow({ name: '新产品', var_cost: 50, base_price: 1.0, q_expect: 100, score: [3, 3, 3, 3, 3] }));
  if ($('valRun')) $('valRun').onclick = renderValuation;
  if ($('plRun')) $('plRun').onclick = renderPledge;
  $('runBtn').onclick = () => { run(); addHistory(); };
  $('resetBtn').onclick = () => { selected = -1; const b = PD.defaultParams(); b.delta = prefs.defaults.delta; b.alpha = prefs.defaults.alpha; b.r_f = prefs.defaults.r_f; fillForms(b); run(); };
  $('snapshotBtn').onclick = saveSnapshot;
  $('snapNow').onclick = saveSnapshot;
  $('cmpClear').onclick = () => { snapshots = []; saveSnapshots(); renderCompare(); };
  if ($('settingsBtn')) $('settingsBtn').onclick = () => { initPrefsUI(); renderHistory(); if ($('settingsModal')) $('settingsModal').className = 'modal show'; if ($('settingsMsg')) $('settingsMsg').textContent = ''; };
  if ($('settingsClose')) $('settingsClose').onclick = () => { $('settingsModal').className = 'modal'; };
  if ($('settingsModal')) $('settingsModal').onclick = function (e) { if (e.target === this) this.className = 'modal'; };
  if ($('prefSave')) $('prefSave').onclick = () => { readPrefsUI(); if ($('settingsMsg')) $('settingsMsg').textContent = '偏好已保存 ✓'; setStatus('偏好已保存 ✓', 'ok'); };
  if ($('backupExport')) $('backupExport').onclick = exportAll;
  if ($('backupImportBtn')) $('backupImportBtn').onclick = () => { if ($('backupImport')) $('backupImport').click(); };
  if ($('backupImport')) $('backupImport').onchange = function (e) { const f = e.target.files && e.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => importAll(rd.result); rd.readAsText(f, 'utf-8'); };
  if ($('memClear')) $('memClear').onclick = () => { clearAll(); if ($('settingsMsg')) $('settingsMsg').textContent = '已清除全部记忆（含偏好、参数、历史、基准库）'; setStatus('已清除全部记忆', 'ok'); };
  $('templateSel').onchange = (e) => loadTemplate(e.target.value);
  if ($('versionBtn')) $('versionBtn').onclick = saveVersion;
  renderVersions();
  if ($('localBox')) renderLocalModels();
  $('themeBtn').onclick = toggleTheme;
  $('exportBtn').onclick = exportJSON;
  if ($('importBtn')) $('importBtn').onclick = openImport;
  if ($('quickImport')) $('quickImport').onclick = openImport;
  if ($('importClose')) $('importClose').onclick = () => { $('importModal').className = 'modal'; };
  if ($('importModal')) $('importModal').onclick = function (e) { if (e.target === this) this.className = 'modal'; };
  if ($('importFile')) $('importFile').onchange = function (e) {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { $('importText').value = rd.result; $('importMsg').textContent = '已读取：' + f.name + '，点「解析并导入」完成'; };
    rd.readAsText(f, 'utf-8');
  };
  if ($('doImport')) $('doImport').onclick = () => {
    try { doImport($('importText').value); $('importModal').className = 'modal'; }
    catch (err) { $('importMsg').textContent = '导入失败：' + err.message; }
  };
  if ($('dlTemplate')) $('dlTemplate').onclick = () => downloadCSV(toCSV(PD.defaultParams()), '公共数据定价_导入模板.csv');
  if ($('dlCurrent')) $('dlCurrent').onclick = () => downloadCSV(toCSV(collect()), '公共数据定价_当前数据.csv');
  if ($('benchSel')) $('benchSel').onchange = (e) => { benchSelIdx = +e.target.value; drawBench(); };
  if ($('benchAdd')) $('benchAdd').onclick = () => { bench.push({ name: '新行业', price: 0.5, score: [3, 3, 3, 3, 3] }); renderBench(); saveBench(); };
  if ($('aiDiag')) $('aiDiag').onclick = aiDiag;
  if ($('aiDiagTips')) $('aiDiagTips').onclick = aiDiagTips;
  if ($('benchApply')) $('benchApply').onclick = benchApply;
  if ($('benchExport')) $('benchExport').onclick = () => downloadCSV(benchToCSV(), '行业基准库.csv');
  if ($('benchReset')) $('benchReset').onclick = () => { bench = cloneBench(); benchSelIdx = 0; renderBench(); saveBench(); setStatus('基准库已重置', 'ok'); };
  if ($('benchFile')) $('benchFile').onchange = function (e) {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { try { bench = benchParse(rd.result); benchSelIdx = 0; renderBench(); saveBench(); if ($('benchMsg')) $('benchMsg').textContent = '导入成功：' + bench.length + ' 个行业'; } catch (err) { if ($('benchMsg')) $('benchMsg').textContent = '导入失败：' + err.message; } };
    rd.readAsText(f, 'utf-8');
  };
  if ($('scRun')) $('scRun').onclick = scanRun;
  if ($('scApply')) $('scApply').onclick = scanApply;
  if ($('copyTheta')) $('copyTheta').onclick = copyTheta;
  if ($('csvTheta')) $('csvTheta').onclick = exportThetaCSV;
  if ($('genReport')) $('genReport').onclick = genReport;
  if ($('genReportDoc')) $('genReportDoc').onclick = genReportDoc;
  if ($('insLoadStd')) $('insLoadStd').onclick = loadStdPanel;
  if ($('insImportBtn')) $('insImportBtn').onclick = () => { if ($('insFile')) $('insFile').click(); };
  if ($('insFile')) $('insFile').onchange = (e) => importPanelFile(e.target.files && e.target.files[0]);
  if ($('insRun')) $('insRun').onclick = runInspect;
  if ($('insReport')) $('insReport').onclick = genInsReport;
  if ($('insReportDoc')) $('insReportDoc').onclick = genInsReportDoc;
  if ($('insLoadStd')) loadStdPanel();   // 启动即载入模拟标准面板并出检验结果
  if ($('acRun')) $('acRun').onclick = renderAsset;
  if ($('fc_q')) $('fc_q').oninput = renderForecast;
  if ($('fc_p')) $('fc_p').oninput = renderForecast;
  if ($('indSel')) $('indSel').onchange = (e) => applyIndustry(e.target.value);
  if ($('indAuto')) $('indAuto').onclick = industryAuto;
  if ($('vchFile')) $('vchFile').onchange = (e) => { vchAddFiles(e.target.files); e.target.value = ''; };
  if ($('vchOcr')) $('vchOcr').onclick = vchOcr;
  if ($('vchRun')) $('vchRun').onclick = vchRun;
  if ($('vchCsv')) $('vchCsv').onclick = vchCsv;
  if ($('vchCopy')) $('vchCopy').onclick = vchCopy;
  if ($('vchClear')) $('vchClear').onclick = vchClear;
  document.onkeydown = function (e) {
    if (e.ctrlKey && e.key === 'Enter') { run(); addHistory(); if (e.preventDefault) e.preventDefault(); return; }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    const map = { '1': 'workbench', '2': 'sandbox', '3': 'bench', '4': 'scan', '5': 'compare', '6': 'inspect', '7': 'asset', '8': 'about', '9': 'screen' };
    if (map[e.key]) { switchTab(map[e.key]); if (e.preventDefault) e.preventDefault(); }
  };
  renderBench();
  $('printBtn').onclick = () => { if (window.print) window.print(); };
  $('sbDelta').oninput = sandboxRender;
  $('sbAlpha').oninput = sandboxRender;
  $('sbRf').oninput = sandboxRender;
  $('sbDp').oninput = sandboxRender;
  $('sbApply').onclick = applySandbox;
  if ($('modalClose')) $('modalClose').onclick = () => { $('modal').className = 'modal'; };
  if ($('modal')) $('modal').onclick = function (e) { if (e.target === this) this.className = 'modal'; };
  (function () {
    const tabs = document.getElementsByClassName ? document.getElementsByClassName('tab') : [];
    for (let i = 0; i < tabs.length; i++) tabs[i].onclick = function () { switchTab(this.getAttribute('data-tab')); };
  })();

  /* ================= 启动 ================= */
  applyPrefs();
  initPrefsUI();
  const __base = PD.defaultParams();
  __base.delta = prefs.defaults.delta; __base.alpha = prefs.defaults.alpha; __base.r_f = prefs.defaults.r_f;
  const __saved = loadParams();
  fillForms(__saved && __saved.products && __saved.products.length ? __saved : __base);
  snapshots = loadSnapshots();
  run();
  renderWeights();
  sandboxRender();
  renderCompare();
  renderHistory();
  switchTab(prefs.defaultTab || 'workbench');
  if (window.DSBoard) window.DSBoard.startClock();     // 实时时钟（全站顶栏 + 大屏）
  window.__dsRenderScreen = renderScreen;              // 供大屏窗口尺寸变化时重绘
  /* V3.18：向外暴露「当前参数与上次结果」，供后端桥接层以完全相同的参数调用 /api/compute 做独立回算 */
  window.__dsCollect = collect;
  window.__dsState = function () { return { params: lastParams, data: lastData }; };
  window.__dsRun = run;
  window.__dsCollectAnalysis = function () {
    const params=collect();
    const rows=[...$('partyList').children];
    params.parties=params.parties.map((p,i)=>Object.assign({},p,{layer:rows[i].querySelector('.a-layer')?.value || PD.guessLayer(p.name)}));
    params.distributionAvailable=+$('distAvail').value || 0;
    return params;
  };
  window.__dsExportBundle = function () {
    return {schema:'datascale-legacy-export-v2',app:'数衡 DataScale V3.18',legacy_origin:location.origin,
      exported_at:new Date().toISOString(),prefs,params:lastParams,snapshots:LS.get('pd_snapshots',[]),
      bench:LS.get('pd_bench',null),history:LS.get('pd_history',[]),versions,
      runtime:{panelData,lastFm,scanResult,asset:window.__dsAssetState || null,distribution:window.__dsCollectAnalysis(),
        sandbox:{delta:+$('sbDelta').value/100,alpha:+$('sbAlpha').value,r_f:+$('sbRf').value/100,price_change:+$('sbDp').value/100},
        forecast:{qGrowth:+$('fc_q').value/100,pGrowth:+$('fc_p').value/100},lastData,
        result_kind:'browser_preview',algorithm_version:'legacy-version-unverified'}};
  };
  // Original renderers accept published series; they never compute project amounts.
  window.DSCharts = {draw:function (cv, artifact) {
    const safe = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const labels=(artifact.labels || []).map(safe);
    const datasets=(artifact.series || []).map((s,i)=>({label:safe(s.label),data:s.data,color:SERIES[i%SERIES.length]}));
    switch(artifact.type) {
      case 'bar': drawBar(cv,labels,datasets,{});break;
      case 'stack': drawStack(cv,labels,datasets,{});break;
      case 'line': if(datasets[0]?.data.length>1) drawLine(cv,labels,datasets[0].data,CC('s1'),'期次 / 参数',artifact.unit);break;
      case 'radar': drawRadar(cv,labels,datasets);break;
      case 'pie': drawPie(cv,labels,datasets[0].data);break;
      case 'heat': drawHeat(cv,artifact.payload);break;
      case 'tornado': drawTornado(cv,artifact.payload);break;
      case 'fm_series': drawFmSeries(cv,artifact.payload);break;
      case 'fm_bar': drawFmBar(cv,artifact.payload);break;
    }
    bindInteract(cv,()=>window.DSCharts.draw(cv,artifact));
  }};
  if (window.addEventListener) window.addEventListener('resize', function () {
    if (window.__dsResizeT) clearTimeout(window.__dsResizeT);
    window.__dsResizeT = setTimeout(function () {
      if ($('tab-screen') && $('tab-screen').className.indexOf('active') >= 0) renderScreen();
    }, 260);
  });
})();
