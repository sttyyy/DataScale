/* 数衡 DataScale · V3.17 后端桥接层（仅 Flask 版加载）
   职责：
     ① 探针 /api/health —— 在顶栏显示后端计算服务的连接状态
     ② 每次点「测算」后，用与前端完全相同的参数（window.__dsCollect）调用后端
        /api/compute 做一次独立回算，把后端结果回填到顶栏徽标
   说明：单文件离线版不加载本脚本，纯本地计算能力不受任何影响。
*/
(function () {
  'use strict';
  var badge = null, busy = false;
  var CSS = {
    ok:   'font-size:12px;padding:5px 12px;border-radius:20px;white-space:nowrap;border:1px solid rgba(229,184,75,.55);color:#F0D08A;background:rgba(229,184,75,.10)',
    gray: 'font-size:12px;padding:5px 12px;border-radius:20px;white-space:nowrap;border:1px solid rgba(148,178,210,.35);color:#9FB4C9;background:rgba(148,178,210,.08)',
    warn: 'font-size:12px;padding:5px 12px;border-radius:20px;white-space:nowrap;border:1px solid rgba(248,113,113,.5);color:#F87171;background:rgba(248,113,113,.10)'
  };

  function mkBadge() {
    if (badge) return badge;
    var bar = document.querySelector('.topbar-actions') || document.querySelector('.topbar');
    if (!bar) return null;
    badge = document.createElement('span');
    badge.id = 'dsBackendBadge';
    badge.title = '后端计算服务（Flask + pricing_engine）';
    badge.style.cssText = CSS.gray;
    badge.textContent = '○ 后端探测中…';
    bar.insertBefore(badge, bar.firstChild);
    return badge;
  }
  function set(text, kind) {
    var b = mkBadge(); if (!b) return;
    b.textContent = text;
    b.style.cssText = CSS[kind] || CSS.gray;
  }
  function probe() {
    if (!window.fetch || location.protocol === 'file:') { set('○ 离线本地计算', 'gray'); return; }
    fetch('/api/health', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      set(j && j.status === 'ok' ? '● 后端引擎已连接' : '○ 离线本地计算', j && j.status === 'ok' ? 'ok' : 'gray');
    }).catch(function () { set('○ 离线本地计算（后端不可达）', 'gray'); });
  }
  function recompute() {
    if (busy || !window.__dsCollect) return;
    busy = true;
    var params;
    try { params = window.__dsCollect(); } catch (e) { busy = false; return; }
    fetch('/api/compute', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params)
    }).then(function (r) { return r.json(); }).then(function (out) {
      busy = false;
      if (out && out.revenue && out.revenue.R_max != null) {
        set('✓ 后端独立回算 · 准许收入 ' + Number(out.revenue.R_max).toFixed(1) + ' 万元', 'ok');
      } else if (out && out.error) {
        set('△ 后端返回：' + out.error, 'warn');
      } else {
        set('● 后端引擎已连接', 'ok');
      }
    }).catch(function () { busy = false; set('△ 后端调用失败（本地计算不受影响）', 'warn'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', probe); else probe();

  document.addEventListener('click', function (ev) {
    var el = ev.target;
    while (el && el !== document) {
      if (el.id === 'runBtn') { setTimeout(recompute, 150); return; }
      el = el.parentNode;
    }
  }, true);
})();
