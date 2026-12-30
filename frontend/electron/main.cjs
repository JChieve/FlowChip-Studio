const { app, BrowserWindow, ipcMain, dialog, Notification, shell, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

function resolvePort(raw) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return 18765;
}

const DEFAULT_PORT = resolvePort(process.env.FLOWCHIP_PORT);
const BACKEND_URL = `http://127.0.0.1:${DEFAULT_PORT}`;
const DEV_URL = app.isPackaged ? '' : (process.env.ELECTRON_DEV_URL || '').trim();
const smoke = process.argv.includes('--desktop-smoke');
let hasSingleInstanceLock = true;
if (!smoke) {
  hasSingleInstanceLock = app.requestSingleInstanceLock();
  if (!hasSingleInstanceLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      if (win) {
        if (win.isMinimized()) win.restore();
        win.focus();
      }
    });
  }
}
if (smoke) {
  const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'flowchip-smoke-'));
  app.setPath('userData', dir);
  process.env.FLOWCHIP_DATA = path.join(dir, 'data');
  setTimeout(() => app.exit(2), 110000).unref();
}
const IPC = process.env.FLOWCHIP_DESKTOP_TRANSPORT !== 'http';
const { net, protocol } = require('electron');
const { pathToFileURL } = require('node:url');
const { connect } = require('./pipe.cjs');
let pipe;

function trusted(url) {
  try {
    const u = new URL(url);
    return DEV_URL ? u.origin === new URL(DEV_URL).origin && ['localhost','127.0.0.1'].includes(u.hostname)
      : u.origin === BACKEND_URL && ['/', '/index.html'].includes(u.pathname);
  } catch { return false; }
}

function assertTrustedIpc(event) {
  if (
    event.sender !== mainWindow?.webContents ||
    event.senderFrame !== event.sender.mainFrame ||
    !trusted(event.senderFrame.url)
  ) {
    throw Error('Unauthorized desktop request');
  }
}

// Keep the original storage origin, but resolve it exclusively against bundled files.
function staticAssets() {
  const root = path.resolve(__dirname, '..', 'dist');
  protocol.handle('http', request => {
    const url = new URL(request.url);
    if (url.origin !== BACKEND_URL) return net.fetch(request, { bypassCustomProtocolHandlers: true });
    let name;
    try {
      name = decodeURIComponent(url.pathname.slice(1)) || 'index.html';
    } catch {
      return new Response(null, { status: 400 });
    }
    const file = path.resolve(root, name);
    if (request.method !== 'GET' || !file.startsWith(root + path.sep) ||
        !/^(index\.html|[\w./-]+\.(?:js|css|png|ico|svg|webp|woff2?|jpg|wasm|json))$/.test(name))
      return new Response(null, {status:404});
    return net.fetch(pathToFileURL(file).href);
  });
}

ipcMain.handle('fc:local', async (event, frame) => {
  if (!IPC) throw Error('Unauthorized desktop request');
  assertTrustedIpc(event);
  if (!pipe || (typeof pipe.isClosed === 'function' && pipe.isClosed())) {
    if (frame?.op !== 'start') {
      // Never silently return {done:true} on a new pipe for an in-flight stream's pull frame.
      throw Error('Local service disconnected');
    }
    const recovered = await ensureLocalBackend();
    if (!recovered || !pipe) {
      throw Error('Service unavailable');
    }
  }
  return pipe.request(frame);
});

const MAX_STDERR_BYTES = 4096;

let mainWindow = null;
let backendProcess = null;
let backendBootPromise = null;
let backendState = {
  status: 'idle', // 'idle' | 'starting' | 'ready' | 'failed'
  url: BACKEND_URL,
  error: null,
  stderrTail: '',
};

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* http://localhost:* https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

const DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

function getLiveWindow() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function appendStderrTail(chunk) {
  const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
  if (!text) return;
  const combined = backendState.stderrTail + text;
  backendState.stderrTail =
    combined.length > MAX_STDERR_BYTES
      ? combined.slice(combined.length - MAX_STDERR_BYTES)
      : combined;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function probeHealth(url = BACKEND_URL) {
  return new Promise((resolve) => {
    const req = http.get(`${url}/healthz`, { timeout: 1200 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function probeRootHtml(url = BACKEND_URL) {
  return new Promise((resolve) => {
    const req = http.get(`${url}/`, { timeout: 1200 }, (res) => {
      const ct = String(res.headers['content-type'] || '');
      res.resume();
      resolve(res.statusCode === 200 && ct.includes('text/html'));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function findBundledBackendExecutable(repoRoot) {
  const exeName = process.platform === 'win32' ? 'FlowChipStudio.exe' : 'FlowChipStudio';
  const candidates = [];
  if (process.resourcesPath) {
    // Support both PyInstaller --onedir (fast cold start) and --onefile layouts
    candidates.push(path.join(process.resourcesPath, 'backend', 'FlowChipStudio', exeName));
    candidates.push(path.join(process.resourcesPath, 'backend', exeName));
  }
  if (!app.isPackaged) {
    candidates.push(path.join(repoRoot, 'dist', 'FlowChipStudio', exeName));
    candidates.push(path.join(repoRoot, 'dist', exeName));
  }
  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

function findPythonExecutable(repoRoot) {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(repoRoot, '.venv', 'Scripts', 'python.exe'),
          'python.exe',
          'python',
        ]
      : [
          path.join(repoRoot, '.venv', 'bin', 'python'),
          'python3',
          'python',
        ];
  for (const cand of candidates) {
    if (!cand.includes(path.sep) || fs.existsSync(cand)) {
      return cand;
    }
  }
  return 'python';
}

function broadcastBackendState() {
  const win = getLiveWindow();
  if (win) {
    win.webContents.send('fc:backend-status', { ...backendState });
  }
}

async function ensureLocalBackend() {
  if (IPC && backendProcess && backendState.status === 'ready') return true;
  if (backendBootPromise) {
    return backendBootPromise;
  }

  backendBootPromise = (async () => {
    backendState = {
      status: 'starting',
      url: BACKEND_URL,
      error: null,
      stderrTail: '',
    };
    broadcastBackendState();

    if (!IPC && await probeHealth()) {
      backendState.status = 'ready';
      broadcastBackendState();
      return true;
    }

    const repoRoot = path.resolve(__dirname, '..', '..');
    const bundledBackend = findBundledBackendExecutable(repoRoot);
    const useBundledExe = Boolean(bundledBackend && (app.isPackaged || !fs.existsSync(path.join(repoRoot, 'backend', 'local_launcher.py'))));
    const launchBin = useBundledExe ? bundledBackend : findPythonExecutable(repoRoot);
    const launchArgs = useBundledExe
      ? ['--port', String(DEFAULT_PORT), '--no-browser']
      : ['-m', 'backend.local_launcher', '--port', String(DEFAULT_PORT), '--no-browser'];
    if (IPC) launchArgs.push('--stdio');
    const launchCwd = useBundledExe ? path.dirname(bundledBackend) : repoRoot;
    const resolvedDataDir = resolveDataDir();
    try {
      fs.mkdirSync(resolvedDataDir, { recursive: true });
    } catch {
      // fallback to backend creation
    }
    const launchEnv = {
      ...process.env,
      FLOWCHIP_LOCAL_MODE: '1',
      FLOWCHIP_DATA: resolvedDataDir,
    };

    if (app.isPackaged && !useBundledExe) {
      backendState.status = 'failed';
      backendState.error = '未在应用安装目录找到内置后端引擎 (resources/backend/FlowChipStudio.exe)，请重新下载完整安装包。';
      broadcastBackendState();
      return false;
    }

    let exited = false;
    let spawnErrorMsg = null;

    try {
      const child = spawn(launchBin, launchArgs, {
        cwd: launchCwd,
        stdio: IPC ? ['pipe','pipe','pipe'] : ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        env: launchEnv,
      });
      backendProcess = child;
      if (IPC) {
        child.stderr.on('data', appendStderrTail);
        pipe = connect(child, message => {
          if (backendProcess !== child) return;
          backendState.status = 'failed';
          backendState.error = message;
          stopOwnedBackend();
          broadcastBackendState();
        });
        const ok = await pipe.handshake;
        if (ok) backendState.status = 'ready';
        broadcastBackendState();
        return ok;
      }

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          appendStderrTail(chunk);
        });
      }

      child.on('error', (err) => {
        exited = true;
        spawnErrorMsg = `无法启动本地引擎进程 (${launchBin}): ${err.message || err.code || 'spawn error'}`;
        appendStderrTail(`${spawnErrorMsg}\n`);
        if (backendProcess === child) {
          backendProcess = null;
        }
      });

      child.on('exit', (code, signal) => {
        exited = true;
        if (!spawnErrorMsg && backendState.status !== 'ready') {
          spawnErrorMsg = `本地后端进程已提前退出 (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
        }
        if (backendProcess === child) {
          backendProcess = null;
        }
      });
    } catch (err) {
      backendState.status = 'failed';
      backendState.error = `启动本地后端异常: ${err instanceof Error ? err.message : String(err)}`;
      broadcastBackendState();
      return false;
    }

    // Bundled PyInstaller onefile executables need extra time on cold start to unpack.
    const maxPolls = useBundledExe ? 120 : 40;
    const pollMs = useBundledExe ? 500 : 350;
    for (let i = 0; i < maxPolls; i += 1) {
      if (!IPC && await probeHealth()) {
        backendState.status = 'ready';
        backendState.error = null;
        broadcastBackendState();
        return true;
      }
      if (exited) {
        break;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }

    // One final check in case backend became ready right as loop exited
    if (!IPC && await probeHealth()) {
      backendState.status = 'ready';
      backendState.error = null;
      broadcastBackendState();
      return true;
    }

    backendState.status = 'failed';
    backendState.error =
      spawnErrorMsg ||
      (useBundledExe
        ? `等待内置后端引擎 (${BACKEND_URL}) 就绪超时，请检查杀毒软件拦截或端口占用后重试。`
        : `等待本地引擎 (${BACKEND_URL}) 就绪超时，请检查 Python 环境或端口占用。`);
    broadcastBackendState();
    return false;
  })().finally(() => {
    backendBootPromise = null;
  });

  return backendBootPromise;
}

function stopOwnedBackend({ sync = false } = {}) {
  if (!backendProcess || backendProcess.killed) {
    backendProcess = null;
    return;
  }
  const proc = backendProcess;
  backendProcess = null;
  try {
    if (process.platform === 'win32' && proc.pid) {
      if (sync) {
        const res = require('child_process').spawnSync('taskkill', ['/pid', String(proc.pid), '/t', '/f'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 5000,
        });
        if (res.error) {
          try { proc.kill(); } catch { /* ignore */ }
        }
      } else {
        const killer = spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', () => {
          try {
            proc.kill();
          } catch {
            // ignore
          }
        });
      }
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    // ignore cleanup error
  }
}

function buildLoadingHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<title>FlowChip Studio</title>
<style>
  html{margin:0;width:100%;height:100%;background:#04070f}
  body{margin:0;width:100%;height:100%;background:#04070f;color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI",sans-serif;display:flex;align-items:center;justify-content:center;-webkit-app-region:drag;user-select:none;overflow:hidden}
  #stars{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:0}
  .box{position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;text-align:center}
  .emblem{width:clamp(56px,6.4vmin,84px);height:clamp(56px,6.4vmin,84px);margin-bottom:clamp(18px,2.2vmin,28px);display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 0 18px rgba(224,242,254,.28))}
  .emblem svg{width:100%;height:100%}
  .flow{stroke-dasharray:8 16;animation:flow 2.2s linear infinite}
  .name{font-family:"SF Pro Display","Segoe UI Variable Display","Segoe UI","Microsoft YaHei UI",sans-serif;font-size:clamp(34px,4.0vmin,54px);font-weight:500;line-height:1.18;letter-spacing:.04em;background:linear-gradient(180deg,#ffffff 20%,#dbeafe 100%);-webkit-background-clip:text;background-clip:text;color:transparent;filter:drop-shadow(0 2px 18px rgba(0,0,0,.78))}
  .sub{margin-top:clamp(8px,1.1vmin,14px);font-family:"PingFang SC","Microsoft YaHei UI","Segoe UI",sans-serif;font-size:clamp(14px,1.6vmin,21px);font-weight:400;letter-spacing:.02em;color:rgba(226,232,240,.72);text-shadow:0 1px 12px rgba(0,0,0,.85)}
  .loader{margin-top:clamp(34px,4.4vmin,56px);display:flex;flex-direction:column;align-items:center;gap:clamp(10px,1.2vmin,15px)}
  .bar{position:relative;width:clamp(160px,16vw,240px);height:1.5px;background:rgba(226,232,240,.16);overflow:hidden;border-radius:2px}
  .bar::after{content:"";position:absolute;inset:0 auto 0 -45%;width:45%;background:linear-gradient(90deg,transparent,rgba(248,250,252,.9),transparent);animation:sweep 1.8s cubic-bezier(.4,0,.2,1) infinite}
  .hint{font-family:"PingFang SC","Microsoft YaHei UI","Segoe UI",sans-serif;font-size:clamp(12.5px,1.35vmin,16px);font-weight:400;letter-spacing:.02em;color:rgba(148,163,184,.76);animation:pulse 2.4s ease-in-out infinite}
  @keyframes flow{from{stroke-dashoffset:24}to{stroke-dashoffset:0}}
  @keyframes sweep{0%{transform:translateX(0)}100%{transform:translateX(330%)}}
  @keyframes pulse{0%,100%{opacity:.55}50%{opacity:1}}
</style>
</head>
<body>
  <canvas id="stars" aria-hidden="true"></canvas>
  <div class="box">
    <div class="emblem">
      <svg width="42" height="42" viewBox="0 0 28 28" fill="none" stroke="rgba(248,250,252,0.86)" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
        <rect x="4" y="4" width="20" height="20" rx="4.5" stroke-opacity="0.38" />
        <path d="M8.5 14h11" stroke-opacity="0.28" />
        <path d="M14 8.5v11" stroke-opacity="0.28" />
        <path d="M8.5 14h11" class="flow" stroke="#ffffff" stroke-width="1.4" />
        <path d="M14 8.5v11" class="flow" stroke="#ffffff" stroke-width="1.4" />
        <circle cx="8.5" cy="14" r="1.35" fill="#ffffff" stroke="none" opacity="0.9" />
        <circle cx="19.5" cy="14" r="1.35" fill="#ffffff" stroke="none" opacity="0.9" />
        <circle cx="14" cy="8.5" r="1.35" fill="#ffffff" stroke="none" opacity="0.9" />
        <circle cx="14" cy="19.5" r="1.35" fill="#ffffff" stroke="none" opacity="0.9" />
      </svg>
    </div>
    <div class="name">FlowChip Studio</div>
    <div class="sub">微流控芯片 CAD 与层流仿真工作台</div>
    <div class="loader">
      <div class="bar"></div>
      <div class="hint">正在初始化微流控引擎</div>
    </div>
  </div>
<script>
(function(){
  var c = document.getElementById('stars');
  if (!c) return;
  var ctx = c.getContext('2d');
  var dpr = Math.min(window.devicePixelRatio || 1, 2);
  var w = 0, h = 0;
  var bgCanvas = document.createElement('canvas');
  var bgCtx = bgCanvas.getContext('2d');
  var twinklers = [];
  var meteors = [];
  // Realistic stellar color temperatures (white, ice-blue, pale-gold, soft-amber)
  var palette = [[255,255,255],[235,244,255],[214,230,255],[255,248,231],[254,240,210]];
  function gauss(){
    var u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }
  function buildSky(){
    w = window.innerWidth || 960;
    h = window.innerHeight || 640;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bgCanvas.width = c.width;
    bgCanvas.height = c.height;
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Base real astronomical sky gradient
    var sky = bgCtx.createLinearGradient(0, 0, w, h);
    sky.addColorStop(0, '#04070e');
    sky.addColorStop(0.48, '#0a1122');
    sky.addColorStop(1, '#050812');
    bgCtx.fillStyle = sky;
    bgCtx.fillRect(0, 0, w, h);

    // Subtle photographic Milky Way dust band (bottom-left -> top-right)
    bgCtx.save();
    bgCtx.translate(w * 0.52, h * 0.52);
    bgCtx.rotate(-0.56);
    var band = bgCtx.createLinearGradient(0, -h * 0.42, 0, h * 0.42);
    band.addColorStop(0, 'rgba(148,175,220,0)');
    band.addColorStop(0.35, 'rgba(130,158,208,0.045)');
    band.addColorStop(0.5, 'rgba(176,198,236,0.075)');
    band.addColorStop(0.65, 'rgba(130,158,208,0.045)');
    band.addColorStop(1, 'rgba(148,175,220,0)');
    bgCtx.fillStyle = band;
    bgCtx.fillRect(-w, -h * 0.42, w * 2, h * 0.84);
    bgCtx.restore();

    // Dense pinpoint background stardust (~1100 fine stars, clustered along Milky Way)
    var dustCount = Math.max(700, Math.min(1400, Math.round((w * h) / 480)));
    for (var i = 0; i < dustCount; i++) {
      var inBand = Math.random() < 0.62;
      var x, y;
      if (inBand) {
        var t = Math.random();
        var bx = t * w;
        var by = h * (0.95 - t * 0.78);
        var spread = gauss() * Math.min(w, h) * 0.17;
        x = bx + spread * 0.55;
        y = by + spread * 0.85;
      } else {
        x = Math.random() * w;
        y = Math.random() * h;
      }
      if (x < 0 || x > w || y < 0 || y > h) continue;
      var r = Math.random() < 0.82 ? (0.35 + Math.random() * 0.45) : (0.75 + Math.random() * 0.55);
      var a = 0.18 + Math.random() * (inBand ? 0.58 : 0.45);
      var rgb = palette[Math.floor(Math.random() * palette.length)];
      bgCtx.fillStyle = 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + a.toFixed(3) + ')';
      bgCtx.beginPath();
      bgCtx.arc(x, y, r, 0, Math.PI * 2);
      bgCtx.fill();
    }

    // Animated twinkling pinpoint stars
    twinklers = [];
    var twCount = Math.max(120, Math.min(220, Math.round((w * h) / 2800)));
    for (var k = 0; k < twCount; k++) {
      var tBand = Math.random() < 0.55;
      var tx, ty;
      if (tBand) {
        var tt = Math.random();
        var s2 = gauss() * Math.min(w, h) * 0.18;
        tx = tt * w + s2 * 0.55;
        ty = h * (0.95 - tt * 0.78) + s2 * 0.85;
      } else {
        tx = Math.random() * w;
        ty = Math.random() * h;
      }
      twinklers.push({
        x: (tx + w) % w,
        y: (ty + h) % h,
        r: Math.random() < 0.78 ? (0.55 + Math.random() * 0.55) : (1.1 + Math.random() * 0.55),
        baseA: 0.35 + Math.random() * 0.55,
        phase: Math.random() * Math.PI * 2,
        speed: 0.02 + Math.random() * 0.055,
        rgb: palette[Math.floor(Math.random() * palette.length)]
      });
    }
  }
  function spawnMeteor(){
    // Delicate realistic hairline shooting star / satellite streak
    var steep = Math.random() < 0.45;
    var ang = steep ? (1.32 + Math.random() * 0.36) : (2.62 + Math.random() * 0.38);
    var spd = 4.2 + Math.random() * 3.8;
    meteors.push({
      x: w * (0.18 + Math.random() * 0.68),
      y: h * (0.08 + Math.random() * 0.38),
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      len: 75 + Math.random() * 85,
      life: 0,
      maxLife: 38 + Math.random() * 24
    });
  }
  buildSky();
  window.addEventListener('resize', buildSky);
  var tick = 0;
  function frame(){
    tick++;
    ctx.drawImage(bgCanvas, 0, 0, w, h);
    for (var i = 0; i < twinklers.length; i++) {
      var s = twinklers[i];
      s.phase += s.speed;
      var a = Math.max(0.06, Math.min(1, s.baseA + Math.sin(s.phase) * 0.42));
      ctx.fillStyle = 'rgba(' + s.rgb[0] + ',' + s.rgb[1] + ',' + s.rgb[2] + ',' + a.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (tick % 110 === 30 && meteors.length < 2) spawnMeteor();
    for (var j = meteors.length - 1; j >= 0; j--) {
      var m = meteors[j];
      m.x += m.vx;
      m.y += m.vy;
      m.life++;
      var p = m.life / m.maxLife;
      if (p >= 1) { meteors.splice(j, 1); continue; }
      var alpha = Math.sin(p * Math.PI) * 0.72;
      var spd = Math.hypot(m.vx, m.vy) || 1;
      var tx = m.x - (m.vx / spd) * m.len;
      var ty = m.y - (m.vy / spd) * m.len;
      var grad = ctx.createLinearGradient(m.x, m.y, tx, ty);
      grad.addColorStop(0, 'rgba(255,255,255,' + alpha.toFixed(3) + ')');
      grad.addColorStop(0.45, 'rgba(214,230,255,' + (alpha * 0.42).toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(214,230,255,0)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 0.9;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
</script>
</body>
</html>`;
}

function buildDiagnosticHtml(title, message, stderrTail) {
  const logBlock = stderrTail
    ? `<pre class="log">${escapeHtml(stderrTail)}</pre>`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<title>FlowChip Studio — 引擎诊断</title>
<style>
  html,body{margin:0;height:100%;background:#0e1014;color:#eceef2;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI",sans-serif;display:flex;align-items:center;justify-content:center}
  .card{width:min(560px,90vw);background:#16181f;border:1px solid rgba(255,255,255,.14);border-radius:12px;padding:24px;box-shadow:0 16px 48px rgba(0,0,0,.5)}
  h1{margin:0 0 8px;font-size:16px;color:#f87171}
  p{margin:0 0 14px;font-size:13px;line-height:1.6;color:#a0a6b5;word-break:break-word}
  .log{margin:0 0 16px;padding:10px 12px;max-height:220px;overflow:auto;border-radius:8px;background:#0a0b0e;border:1px solid rgba(255,255,255,.08);font-family:Consolas,monospace;font-size:11.5px;line-height:1.5;color:#cbd5e1;white-space:pre-wrap;word-break:break-all}
  .actions{display:flex;gap:10px;justify-content:flex-end}
  button{height:32px;padding:0 14px;border-radius:6px;border:1px solid rgba(255,255,255,.16);background:#232733;color:#eceef2;font-size:12.5px;cursor:pointer}
  button.primary{background:#4c8dff;border-color:transparent;color:#fff;font-weight:500}
  button:disabled{opacity:.5;cursor:not-allowed}
</style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    ${logBlock}
    <div class="actions">
      <button type="button" id="closeBtn">关闭窗口</button>
      <button type="button" class="primary" id="retryBtn">重试启动引擎</button>
    </div>
  </div>
  <script>
    const retryBtn = document.getElementById('retryBtn');
    const closeBtn = document.getElementById('closeBtn');
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      retryBtn.textContent = '正在重试…';
      if (window.flowchipDesktop && window.flowchipDesktop.retryBackend) {
        await window.flowchipDesktop.retryBackend();
      } else {
        location.reload();
      }
    });
    closeBtn.addEventListener('click', () => {
      if (window.flowchipDesktop && window.flowchipDesktop.windowClose) {
        window.flowchipDesktop.windowClose();
      } else {
        window.close();
      }
    });
  </script>
</body>
</html>`;
}

function isAllowedNavigation(targetUrl) {
  if (!targetUrl) return false;
  if (IPC) return trusted(targetUrl);
  if (targetUrl.startsWith('data:text/html')) return true;
  if (DEV_URL && targetUrl.startsWith(DEV_URL)) return true;
  if (targetUrl.startsWith(BACKEND_URL)) return true;
  if (targetUrl.startsWith('file://')) return true;
  return false;
}

function installCspHeaders() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const url = details.url || '';
    const isAppOrigin =
      url.startsWith(BACKEND_URL) ||
      (DEV_URL && url.startsWith(DEV_URL)) ||
      url.startsWith('file://');

    if (!isAppOrigin) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }

    const headers = { ...(details.responseHeaders || {}) };
    const hasCsp = Object.keys(headers).some((k) => k.toLowerCase() === 'content-security-policy');
    if (!hasCsp) {
      headers['Content-Security-Policy'] = [DEV_URL ? DEV_CSP : PROD_CSP];
    }
    callback({ responseHeaders: headers });
  });
}

async function loadAppIntoWindow(win) {
  if (!win || win.isDestroyed()) return;

  if (IPC) {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildLoadingHtml()));
    const ok = await ensureLocalBackend();
    if (win.isDestroyed()) return;
    if (ok) {
      await win.loadURL(DEV_URL || BACKEND_URL + '/index.html');
      if (smoke) {
        await new Promise(resolve => setTimeout(resolve, 2500));
        const passed = await win.webContents.executeJavaScript(`(async () => {
          const call = window.flowchipDesktop.local;
          const head = await call({op:'start',path:'/healthz',method:'GET'});
          const data = await call({op:'pull',id:head.id});
          await call({op:'cancel',id:head.id});
          return head.status===200 && JSON.parse(new TextDecoder().decode(data.chunk)).local_mode &&
            document.querySelector('#root').innerText.length > 10 && !document.body.innerText.includes('界面发生异常');
        })()`).catch(() => false);
        console.log('Desktop smoke:', passed);
        stopOwnedBackend();
        app.exit(passed ? 0 : 1);
      }
      return;
    }
    if (smoke) { console.error(backendState.error, backendState.stderrTail); app.exit(3); return; }
    return win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      buildDiagnosticHtml('启动失败',backendState.error || '本地服务未就绪',backendState.stderrTail)));
  }
  if (DEV_URL) {
    void ensureLocalBackend();
    try {
      await win.loadURL(DEV_URL);
    } catch (err) {
      if (!win.isDestroyed()) {
        await win.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(
            buildDiagnosticHtml(
              '无法连接开发服务器',
              `加载 ${DEV_URL} 失败：${err instanceof Error ? err.message : String(err)}`,
              ''
            )
          )}`
        );
      }
    }
    return;
  }

  // Show lightweight loading screen only if backend isn't already up
  const alreadyUp = await probeHealth();
  if (!alreadyUp) {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildLoadingHtml())}`);
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
  }

  const ok = alreadyUp ? true : await ensureLocalBackend();
  if (!win || win.isDestroyed()) return;

  if (ok) {
    backendState.status = 'ready';
    backendState.error = null;
    const servesHtml = await probeRootHtml(BACKEND_URL);
    if (servesHtml) {
      await session.defaultSession.clearCache().catch(() => {});
      await win.loadURL(BACKEND_URL);
      return;
    }
    const indexHtml = path.join(__dirname, '..', 'dist', 'index.html');
    if (!fs.existsSync(indexHtml)) {
      await win.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(
          buildDiagnosticHtml(
            '未找到前端构建产物',
            `本地引擎 (${BACKEND_URL}) 已启动，但未检测到 frontend/dist/index.html。请先在 frontend 目录执行 npm run build 后重试。`,
            ''
          )
        )}`
      );
      return;
    }
    await win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        buildDiagnosticHtml(
          '本地引擎未托管静态前端',
          `本地引擎 (${BACKEND_URL}) 正在运行但未托管桌面工作台页面，请重启应用或联系技术支持。`,
          backendState.stderrTail
        )
      )}`
    );
    return;
  }

  await win.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(
      buildDiagnosticHtml(
        '本地引擎启动失败',
        backendState.error || `无法连接 ${BACKEND_URL}，请检查 Python 虚拟环境与端口占用。`,
        backendState.stderrTail
      )
    )}`
  );
  if (!win.isDestroyed() && !win.isVisible()) {
    win.show();
  }
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1020,
    minHeight: 660,
    icon: path.join(__dirname, 'icon.ico'),
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0e1014',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: IPC ? ['--flowchip-ipc'] : [],
    },
  });
  mainWindow = win;
  win.webContents.on('did-start-navigation', (_e, _url, inPlace, main) => {
    if (main && !inPlace) pipe?.cancelAll();
  });

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.on('maximize', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('fc:window-maximized', true);
    }
  });

  win.on('unmaximize', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('fc:window-maximized', false);
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (isAllowedNavigation(targetUrl)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || win.isDestroyed()) return; // -3 = ERR_ABORTED
    if (validatedURL && validatedURL.startsWith('data:text/html')) return;
    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        buildDiagnosticHtml(
          '页面加载失败',
          `加载 ${validatedURL || BACKEND_URL} 失败（${errorDescription}，错误码 ${errorCode}）。`,
          backendState.stderrTail
        )
      )}`
    );
    if (!win.isVisible()) {
      win.show();
    }
  });

  void loadAppIntoWindow(win);
}

ipcMain.handle('fc:window-minimize', () => {
  getLiveWindow()?.minimize();
});

ipcMain.handle('fc:window-toggle-maximize', () => {
  const win = getLiveWindow();
  if (!win) return false;
  if (win.isMaximized()) {
    win.unmaximize();
    return false;
  }
  win.maximize();
  return true;
});

ipcMain.handle('fc:window-is-maximized', () => {
  return Boolean(getLiveWindow()?.isMaximized());
});

ipcMain.handle('fc:window-close', () => {
  getLiveWindow()?.close();
});

ipcMain.handle('fc:notify', (_ev, payload) => {
  const { title, body } = payload || {};
  if (Notification.isSupported()) {
    new Notification({ title: String(title || 'FlowChip Studio'), body: String(body || '') }).show();
  }
});

ipcMain.handle('fc:save-file', async (event, payload) => {
  assertTrustedIpc(event);
  const win = getLiveWindow();
  if (!win) {
    return { ok: false, saved: false, canceled: false, error: 'Window unavailable' };
  }
  const { defaultName, bytes } = payload || {};
  try {
    const result = await dialog.showSaveDialog(win, {
      defaultPath: typeof defaultName === 'string' && defaultName.trim() ? defaultName.trim() : 'geometry.dxf',
    });
    if (result.canceled || !result.filePath) {
      return { ok: false, saved: false, canceled: true };
    }
    let buf;
    if (ArrayBuffer.isView(bytes)) {
      buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    } else if (bytes instanceof ArrayBuffer) {
      buf = Buffer.from(bytes);
    } else if (Array.isArray(bytes)) {
      buf = Buffer.from(bytes);
    } else {
      return { ok: false, saved: false, canceled: false, error: '无效的文件字节数据' };
    }
    await fs.promises.writeFile(result.filePath, buf);
    return { ok: true, saved: true, canceled: false, path: result.filePath, filePath: result.filePath };
  } catch (err) {
    return {
      ok: false,
      saved: false,
      canceled: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('fc:open-external', async (event, url) => {
  assertTrustedIpc(event);
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
});

ipcMain.handle('fc:get-backend-url', () => BACKEND_URL);

ipcMain.handle('fc:get-backend-status', () => ({ ...backendState }));

ipcMain.handle('fc:retry-backend', async () => {
  const win = getLiveWindow();
  if (!win) return false;
  await loadAppIntoWindow(win);
  return backendState.status === 'ready';
});

function getDesktopPrefsPath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function resolveDataDir() {
  try {
    const prefsPath = getDesktopPrefsPath();
    if (fs.existsSync(prefsPath)) {
      const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      if (parsed && typeof parsed.dataDir === 'string' && parsed.dataDir.trim()) {
        return parsed.dataDir.trim();
      }
    }
  } catch {
    // ignore malformed prefs
  }
  if (process.env.FLOWCHIP_DATA && process.env.FLOWCHIP_DATA.trim()) {
    return process.env.FLOWCHIP_DATA.trim();
  }
  return path.join(app.getPath('home'), '.flowchip-studio');
}

function saveDataDirPref(nextDir) {
  const prefsPath = getDesktopPrefsPath();
  let current = {};
  try {
    if (fs.existsSync(prefsPath)) {
      current = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) || {};
    }
  } catch {
    current = {};
  }
  current.dataDir = nextDir;
  fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
  fs.writeFileSync(prefsPath, JSON.stringify(current, null, 2), 'utf8');
}

ipcMain.handle('fc:get-data-dir', (event) => {
  assertTrustedIpc(event);
  return resolveDataDir();
});

ipcMain.handle('fc:open-data-dir', async (event) => {
  assertTrustedIpc(event);
  const dir = resolveDataDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    return { ok: !err, path: dir, error: err || undefined };
  } catch (err) {
    return { ok: false, path: dir, error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('fc:choose-data-dir', async (event) => {
  assertTrustedIpc(event);
  const win = getLiveWindow();
  if (!win) return { ok: false, canceled: false, error: 'Window unavailable' };
  const oldDir = resolveDataDir();
  const result = await dialog.showOpenDialog(win, {
    title: '选择 FlowChip Studio 本地数据与模型存储目录',
    defaultPath: oldDir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { ok: false, canceled: true, path: oldDir };
  }
  const nextDir = path.resolve(result.filePaths[0]);
  const resolvedOld = path.resolve(oldDir);
  if (resolvedOld.toLowerCase() === nextDir.toLowerCase()) {
    return { ok: true, canceled: false, path: nextDir, unchanged: true };
  }
  const relToOld = path.relative(resolvedOld, nextDir);
  if (relToOld && !relToOld.startsWith('..') && !path.isAbsolute(relToOld)) {
    return {
      ok: false,
      canceled: false,
      path: oldDir,
      error: '目标目录不能位于当前数据目录内部，请选择同级或其他独立目录。',
    };
  }
  try {
    fs.mkdirSync(nextDir, { recursive: true });
    // Cancel active IPC streams and stop current backend cleanly before migrating DB/key
    pipe?.cancelAll();
    const owned = backendProcess;
    if (owned && owned.exitCode === null && !owned.killed) {
      const stopped = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('等待后端退出超时')), 15000);
        owned.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      stopOwnedBackend();
      await stopped;
    } else if (owned) {
      stopOwnedBackend();
    }
    // Preserve saved encrypted API keys
    const keySrc = path.join(oldDir, 'llm.key');
    const keyDst = path.join(nextDir, 'llm.key');
    if (fs.existsSync(keySrc) && !fs.existsSync(keyDst)) {
      try {
        fs.copyFileSync(keySrc, keyDst);
      } catch (copyErr) {
        throw Error(`迁移关键文件 llm.key 失败: ${copyErr instanceof Error ? copyErr.message : String(copyErr)}`);
      }
    }
    // Copy SQLite DB + WAL/SHM atomically as a single unit only when target has no existing DB
    const dbSrc = path.join(oldDir, 'flowchip.sqlite3');
    const dbDst = path.join(nextDir, 'flowchip.sqlite3');
    if (fs.existsSync(dbSrc) && !fs.existsSync(dbDst)) {
      for (const fname of ['flowchip.sqlite3', 'flowchip.sqlite3-wal', 'flowchip.sqlite3-shm']) {
        const src = path.join(oldDir, fname);
        const dst = path.join(nextDir, fname);
        if (fs.existsSync(src)) {
          try {
            fs.copyFileSync(src, dst);
          } catch (copyErr) {
            if (fname === 'flowchip.sqlite3' || fname === 'flowchip.sqlite3-wal') {
              throw Error(`迁移关键文件 ${fname} 失败: ${copyErr instanceof Error ? copyErr.message : String(copyErr)}`);
            }
          }
        }
      }
    }
    for (const dname of ['jobs', 'flywheel']) {
      const src = path.join(oldDir, dname);
      const dst = path.join(nextDir, dname);
      if (fs.existsSync(src)) {
        try {
          fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false });
        } catch {
          // ignore non-fatal directory copy error
        }
      }
    }
    saveDataDirPref(nextDir);
    const restarted = await ensureLocalBackend();
    return { ok: restarted, canceled: false, path: nextDir, restarted };
  } catch (err) {
    // Ensure backend is brought back up on oldDir if migration copy failed after stopping it
    void ensureLocalBackend().catch(() => {});
    return {
      ok: false,
      canceled: false,
      path: oldDir,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

if (hasSingleInstanceLock) {
  app.whenReady().then(() => {
    if (IPC && !DEV_URL) staticAssets();
    installCspHeaders();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      } else if (!DEV_URL) {
        void ensureLocalBackend();
      }
    });
  });
}

app.on('before-quit', () => {
  stopOwnedBackend({ sync: true });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    stopOwnedBackend({ sync: true });
    app.quit();
  }
});
