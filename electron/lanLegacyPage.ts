// Batch I-3: legacy LAN phone page, only used when mobile/dist has not been built.
export const LAN_LEGACY_MOBILE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<title>AI 管家 · 手机遥控</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  color: #eaf4ff;
  background:
    radial-gradient(circle at 15% 0%, rgba(59,155,250,.38), transparent 42%),
    radial-gradient(circle at 90% 100%, rgba(142,212,255,.24), transparent 46%),
    linear-gradient(160deg, #102033, #0b1524 60%, #08111d);
  min-height: 100vh;
  padding: max(16px, env(safe-area-inset-top)) 14px max(20px, env(safe-area-inset-bottom));
}
.app { max-width: 640px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; min-height: calc(100vh - 36px); }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 2px; }
h1 { font-size: 18px; margin: 0; letter-spacing: .04em; }
header p { margin: 3px 0 0; font-size: 11px; color: #9db4cc; }
.status { font-size: 11px; padding: 5px 9px; border-radius: 999px; border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.08); color: #b9cbe0; white-space: nowrap; }
.status.online { color: #7ef0c0; border-color: rgba(126,240,192,.45); background: rgba(57,190,132,.12); }
.status.offline { color: #ffb4c0; border-color: rgba(255,120,140,.4); background: rgba(210,70,90,.12); }
.chat { flex: 1; min-height: 220px; overflow-y: auto; padding: 10px 2px; display: flex; flex-direction: column; gap: 8px; }
.msg { display: flex; }
.msg.user { justify-content: flex-end; }
.msg > div { max-width: 84%; padding: 9px 12px; border-radius: 14px; font-size: 14px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.msg.user > div { background: linear-gradient(135deg, #2f8ff0, #1e6fd0); color: #fff; border-bottom-right-radius: 5px; }
.msg.assistant > div { background: rgba(255,255,255,.11); border: 1px solid rgba(255,255,255,.13); border-bottom-left-radius: 5px; }
.msg.system { justify-content: center; }
.msg.system > div { max-width: 92%; background: rgba(255,255,255,.06); color: #a9bfd6; font-size: 11px; padding: 5px 10px; border-radius: 999px; }
.composer { display: flex; gap: 8px; }
.composer input { flex: 1; min-width: 0; border: 1px solid rgba(255,255,255,.2); background: rgba(255,255,255,.09); color: #eaf4ff; border-radius: 13px; padding: 12px 13px; font-size: 15px; outline: none; }
.composer input::placeholder { color: #7f96ad; }
.composer input:focus { border-color: rgba(96,182,255,.7); box-shadow: 0 0 0 3px rgba(96,182,255,.16); }
button { border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.1); color: #eaf4ff; border-radius: 12px; padding: 11px 14px; font-size: 13px; font-weight: 600; cursor: pointer; transition: transform .12s, background .12s; }
button:active { transform: scale(.96); background: rgba(255,255,255,.18); }
.composer button { background: linear-gradient(135deg, #3b9bfa, #1f7be8); border: 0; padding-left: 18px; padding-right: 18px; }
.panel { border: 1px solid rgba(255,255,255,.13); background: rgba(255,255,255,.055); border-radius: 16px; padding: 11px; }
.label { font-size: 10px; letter-spacing: .16em; color: #8fa6bd; margin-bottom: 8px; }
.row { display: flex; gap: 8px; }
.row button { flex: 1; }
.row button.primary { background: rgba(96,182,255,.2); border-color: rgba(96,182,255,.5); color: #bfe2ff; }
.hint { margin: 2px 0 0; text-align: center; color: #70869c; font-size: 10px; line-height: 1.6; }
</style>
</head>
<body>
<div class="app">
  <header>
    <div>
      <h1>AI 管家</h1>
      <p>局域网遥控 · 只在你自己的 Wi-Fi 内使用</p>
    </div>
    <span id="status" class="status">连接中…</span>
  </header>
  <main id="chat" class="chat"></main>
  <form id="form" class="composer">
    <input id="input" maxlength="2000" autocomplete="off" placeholder="和管家说点什么…" />
    <button type="submit">发送</button>
  </form>
  <section class="panel">
    <div class="label">媒体控制</div>
    <div class="row">
      <button type="button" data-media="previous">⏮ 上一首</button>
      <button type="button" class="primary" data-media="toggle">⏯ 播放 / 暂停</button>
      <button type="button" data-media="next">下一首 ⏭</button>
    </div>
  </section>
  <section class="panel">
    <div class="label">角色动作</div>
    <div class="row">
      <button type="button" data-motion="Happy">开心</button>
      <button type="button" data-motion="Sad">难过</button>
      <button type="button" data-motion="Surprised">惊讶</button>
    </div>
  </section>
  <p class="hint">Token 已包含在二维码中 · 关闭手机页面即可断开</p>
</div>
<script>
(function () {
  var token = new URLSearchParams(location.search).get('token') || '';
  var statusEl = document.getElementById('status');
  var chatEl = document.getElementById('chat');
  var socket = null;
  var retry = 0;
  var stopped = false;

  function append(role, text) {
    var row = document.createElement('div');
    row.className = 'msg ' + role;
    var bubble = document.createElement('div');
    bubble.textContent = text;
    row.appendChild(bubble);
    chatEl.appendChild(row);
    chatEl.scrollTop = chatEl.scrollHeight;
  }

  if (!token) {
    statusEl.textContent = '缺少 Token';
    statusEl.className = 'status offline';
    append('system', '请重新扫描电脑上的二维码。');
    return;
  }

  function send(message) {
    if (socket === null || socket.readyState !== WebSocket.OPEN) {
      append('system', '尚未连接，请稍候…');
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
  }

  function connect() {
    if (stopped) return;
    var protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(protocol + '//' + location.host + '/ws?token=' + encodeURIComponent(token));
    socket.onopen = function () {
      retry = 0;
      statusEl.textContent = '已连接';
      statusEl.className = 'status online';
    };
    socket.onmessage = function (event) {
      var data;
      try { data = JSON.parse(event.data); } catch (error) { return; }
      if (data.type === 'ai_reply') append('assistant', data.text);
      else if (data.type === 'info') append('system', data.message);
      else if (data.type === 'error') append('system', data.message);
    };
    socket.onclose = function () {
      if (stopped) return;
      statusEl.textContent = '已断开';
      statusEl.className = 'status offline';
      if (retry < 3) {
        retry += 1;
        setTimeout(connect, Math.min(5000, retry * 1200));
      } else {
        stopped = true;
        append('system', '连接被拒绝或服务器已关闭。请确认 Token 与电脑端服务器状态。');
      }
    };
    socket.onerror = function () {};
  }

  document.getElementById('form').addEventListener('submit', function (event) {
    event.preventDefault();
    var input = document.getElementById('input');
    var text = input.value.trim();
    if (!text) return;
    if (send({ type: 'chat', text: text })) {
      append('user', text);
      input.value = '';
      input.focus();
    }
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-media]'), function (button) {
    button.addEventListener('click', function () {
      send({ type: 'media', action: button.getAttribute('data-media') });
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-motion]'), function (button) {
    button.addEventListener('click', function () {
      send({ type: 'motion', action: button.getAttribute('data-motion') });
    });
  });

  connect();
})();
</script>
</body>
</html>`