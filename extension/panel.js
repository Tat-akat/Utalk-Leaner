// Utalk 口语自动作答 —— 播放器页悬浮面板（MV3 content script）
// 依赖本地控制台：node server.mjs（默认 http://127.0.0.1:8787）
(() => {
  const API = 'http://127.0.0.1:8787';
  if (window.__utalkPanel) return;
  window.__utalkPanel = true;

  const css = `
  #utalk-panel{position:fixed;right:16px;bottom:16px;width:330px;z-index:2147483000;
    font:12px/1.5 system-ui,"Microsoft YaHei",sans-serif;background:#12151c;color:#e6e8ee;
    border:1px solid #2a2f3b;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.45);overflow:hidden}
  #utalk-panel .hd{display:flex;align-items:center;gap:8px;padding:8px 10px;background:#171b23;cursor:move;user-select:none}
  #utalk-panel .hd b{font-size:12px;font-weight:600;flex:1}
  #utalk-panel .dot{width:8px;height:8px;border-radius:50%;background:#4a4f5c}
  #utalk-panel .dot.on{background:#39d98a}#utalk-panel .dot.run{background:#ffb020}
  #utalk-panel .bd{padding:10px}
  #utalk-panel .row{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap}
  #utalk-panel button{flex:1;min-width:88px;background:#20242e;color:#e6e8ee;border:1px solid #2c313d;
    border-radius:7px;padding:5px 8px;cursor:pointer;font-size:12px}
  #utalk-panel button:hover{background:#2a2f3b}
  #utalk-panel button.p{background:#2f6feb;border-color:#2f6feb}
  #utalk-panel button:disabled{opacity:.45;cursor:default}
  #utalk-panel .meta{color:#8b93a7;font-size:11px;margin-bottom:6px;min-height:16px}
  #utalk-panel pre{margin:0;max-height:132px;overflow:auto;background:#0c0f14;border:1px solid #23262f;
    border-radius:7px;padding:6px;font:11px/1.45 ui-monospace,Consolas,monospace;color:#a9b2c4;white-space:pre-wrap}
  #utalk-panel .mini{flex:0 0 auto;min-width:0;padding:5px 7px}
  `;
  const style = document.createElement('style');
  style.textContent = css;
  document.documentElement.appendChild(style);

  const el = document.createElement('div');
  el.id = 'utalk-panel';
  el.innerHTML = `
    <div class="hd"><span class="dot"></span><b>Utalk 自动作答</b>
      <button class="mini" data-act="min">—</button></div>
    <div class="bd">
      <div class="meta" data-k="meta">检测本地控制台…</div>
      <div class="row">
        <button class="p" data-act="this">跑当前组</button>
        <button data-act="unit">跑当前章</button>
      </div>
      <div class="row">
        <button data-act="all">全部未完成</button>
        <button data-act="stop">停止</button>
      </div>
      <div class="row" style="justify-content:space-between;align-items:center">
        <span data-k="ai" style="color:#8b93a7;font-size:11px">AI —</span>
        <a href="http://127.0.0.1:8787" target="_blank" style="color:#5b8def;font-size:11px;text-decoration:none">配置 AI / 历史 ›</a>
      </div>
      <pre data-k="log">（等待输出）</pre>
    </div>`;
  document.documentElement.appendChild(el);

  const $ = s => el.querySelector(s);
  const meta = $('[data-k="meta"]'), logEl = $('[data-k="log"]'), dot = el.querySelector('.dot');
  let lines = 0, timer = null, autoReload = false;

  function setDot(cls) { dot.className = 'dot ' + cls; }
  function cur() {
    const m = location.hash.match(/courseware\/([^/]+)\/([^/]+)\/([^/]+)/);
    const c = location.hash.match(/^#\/(course-v1:[^/]+)/);
    const q = (location.search || '').match(/[?&]cid=(\d+)/);
    return m ? { unit: m[1], node: m[2], gid: m[3], courseId: c ? c[1] : null, classId: q ? q[1] : null } : {};
  }
  async function j(p, opt) {
    const r = await fetch(API + p, Object.assign({ cache: 'no-store' }, opt || {}));
    const t = await r.text();
    try { return JSON.parse(t); } catch { return { raw: t }; }
  }
  function append(text) {
    logEl.textContent = text;
    logEl.scrollTop = logEl.scrollHeight;
  }
  let aiTag = 'AI —';
  async function aiPoll() {
    try {
      const a = await j('/api/ai');
      aiTag = a.hasKey && a.base && a.model ? 'AI ✓ ' + (a.model || '') : 'AI —';
      const s = $('[data-k="ai"]');
      if (s) { s.textContent = aiTag; s.style.color = a.hasKey && a.base && a.model ? '#39d98a' : '#8b93a7'; s.title = (a.base || '未配置') + (a.hasKey ? ' · ' + a.keyMask : ''); }
    } catch {}
  }
  async function poll() {
    let st;
    try { st = await j('/api/run/status'); }
    catch { setDot(''); meta.textContent = '本地控制台未启动：先运行 utalk/server.mjs'; return; }
    const ls = st.lines || [];
    if (ls.length) append(ls.slice(-60).join('\n'));
    if (st.running) {
      setDot('run');
      meta.textContent = `运行中：${st.target || ''}`;
      timer = setTimeout(poll, 1500);
    } else {
      setDot('on');
      meta.textContent = `${aiTag} · 空闲 · ${cur().gid || '未在课时页'}`;
      if (timer) { clearTimeout(timer); timer = null; }
      if (autoReload) { autoReload = false; setTimeout(() => location.reload(), 800); }
    }
  }
  async function post(body) {
    try {
      const d = await j('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (d.error) { meta.textContent = d.error; return; }
      autoReload = !!body.groups && !!body.reload;
      meta.textContent = '已启动…';
      poll();
    } catch { meta.textContent = '调用失败：控制台没在跑？'; }
  }

  el.addEventListener('click', e => {
    const act = e.target && e.target.dataset && e.target.dataset.act;
    if (!act) return;
    const c = cur();
    if (act === 'min') { const b = el.querySelector('.bd'); b.style.display = b.style.display === 'none' ? '' : 'none'; return; }
    if (act === 'this') {
      if (!c.gid) { meta.textContent = '请先打开某个课时（URL 里要有 courseware/…）'; return; }
      post({ groups: [c.gid], force: true, reload: true, courseId: c.courseId, classId: c.classId });
    }
    if (act === 'unit') {
      if (!c.unit) { meta.textContent = '拿不到当前章（URL 里要有 courseware/…）'; return; }
      post({ unit: c.unit, courseId: c.courseId, classId: c.classId });
    }
    if (act === 'all') post({ all: true, courseId: c.courseId, classId: c.classId });
    if (act === 'stop') j('/api/stop', { method: 'POST' }).then(() => { meta.textContent = '已请求停止'; poll(); });
  });

  // 拖动
  (() => {
    const hd = el.querySelector('.hd');
    let sx = 0, sy = 0, ox = 0, oy = 0, drag = false;
    hd.addEventListener('mousedown', e => {
      drag = true; sx = e.clientX; sy = e.clientY;
      const r = el.getBoundingClientRect(); ox = r.left; oy = r.top;
      el.style.right = 'auto'; el.style.bottom = 'auto'; el.style.left = ox + 'px'; el.style.top = oy + 'px';
      e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
      if (!drag) return;
      el.style.left = Math.max(0, ox + e.clientX - sx) + 'px';
      el.style.top = Math.max(0, oy + e.clientY - sy) + 'px';
    });
    window.addEventListener('mouseup', () => { drag = false; });
  })();

  poll();
  aiPoll();
  setInterval(aiPoll, 15000);
  // 单页路由切换时同步当前组
  window.addEventListener('hashchange', () => { meta.textContent = `空闲 · ${cur().gid || '未在课时页'}`; });
})();
