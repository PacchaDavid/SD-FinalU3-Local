// index.js — Dashboard centralizado
// Agrega datos de todos los servicios y sirve un panel de control visual.
// Endpoints:
//   GET /           — Panel de control HTML
//   GET /api/status — Datos agregados de todos los servicios (JSON)
//   GET /health     — Healthcheck

const express = require('express');
const http = require('http');

const app = express();
app.use(express.json());

const PORT = process.env.DASHBOARD_PORT || 3004;
const POLL_INTERVAL = 3000; // 3 segundos

// ==============================
// URLs de los servicios
// ==============================
const SERVICES = {
  'main-app':               { host: 'main-app',               port: 3000, healthPath: '/health' },
  'recommendations-service':{ host: 'recommendations-service',port: 3001, healthPath: '/health' },
  'heartbeat-monitor':      { host: 'heartbeat-monitor',       port: 3002, statusPath: '/status' },
  'log-viewer':             { host: 'log-viewer',              port: 3003, healthPath: '/health' },
  'mariadb-node-1':         { host: 'mariadb-node-1',          port: 3306, type: 'tcp' },
  'mariadb-node-2':         { host: 'mariadb-node-2',          port: 3306, type: 'tcp' },
  'mariadb-node-3':         { host: 'mariadb-node-3',          port: 3306, type: 'tcp' },
};

// ==============================
// Estado en caché
// ==============================
const cache = {
  services: {},
  mainAppHealth: null,
  recoHealth: null,
  heartbeatStatus: null,
  logs: [],
  lastUpdated: 0,
  circuitBreaker: null
};

// Inicializar servicios en caché
Object.keys(SERVICES).forEach(name => {
  cache.services[name] = { name, status: 'UNKNOWN', latency: 0, lastSeen: null };
});

// ==============================
// Helper: HTTP GET
// ==============================
function httpGet(host, port, path) {
  return new Promise((resolve) => {
    const start = Date.now();
    const req = http.get(`http://${host}:${port}${path}`, { timeout: 3000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const latency = Date.now() - start;
        try { resolve({ ok: true, data: JSON.parse(data), latency }); }
        catch { resolve({ ok: true, data, latency }); }
      });
    });
    req.on('error', () => resolve({ ok: false, data: null, latency: Date.now() - start }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, data: null, latency: Date.now() - start }); });
  });
}

// ==============================
// Helper: TCP ping
// ==============================
function tcpPing(host, port) {
  return new Promise((resolve) => {
    const start = Date.now();
    const net = require('net');
    const socket = new net.Socket();
    socket.setTimeout(3000);
    socket.on('connect', () => { socket.destroy(); resolve({ ok: true, latency: Date.now() - start }); });
    socket.on('error', () => { socket.destroy(); resolve({ ok: false, latency: Date.now() - start }); });
    socket.on('timeout', () => { socket.destroy(); resolve({ ok: false, latency: Date.now() - start }); });
    socket.connect(port, host);
  });
}

// ==============================
// Polling de servicios
// ==============================
async function pollAllServices() {
  const promises = Object.entries(SERVICES).map(async ([name, svc]) => {
    if (svc.type === 'tcp') {
      const result = await tcpPing(svc.host, svc.port);
      cache.services[name] = {
        ...cache.services[name],
        status: result.ok ? 'UP' : 'DOWN',
        latency: result.latency,
        lastSeen: result.ok ? new Date().toISOString() : cache.services[name].lastSeen
      };
    } else {
      const healthPath = svc.healthPath || svc.statusPath || '/health';
      const result = await httpGet(svc.host, svc.port, healthPath);
      cache.services[name] = {
        ...cache.services[name],
        status: result.ok ? 'UP' : 'DOWN',
        latency: result.latency,
        lastSeen: result.ok ? new Date().toISOString() : cache.services[name].lastSeen,
        data: result.data
      };
    }
  });

  // También obtener datos específicos
  await Promise.all([
    pollMainAppHealth(),
    pollRecommendationsHealth(),
    pollHeartbeatStatus(),
    pollLogs()
  ]);

  await Promise.all(promises);
  cache.lastUpdated = Date.now();
}

async function pollMainAppHealth() {
  const result = await httpGet('main-app', 3000, '/health');
  cache.mainAppHealth = result.ok ? result.data : null;
  if (result.ok && result.data) {
    cache.circuitBreaker = result.data.circuitBreaker;
  }
}

async function pollRecommendationsHealth() {
  const result = await httpGet('recommendations-service', 3001, '/health');
  cache.recoHealth = result.ok ? result.data : null;
}

async function pollHeartbeatStatus() {
  const result = await httpGet('heartbeat-monitor', 3002, '/status');
  cache.heartbeatStatus = result.ok ? result.data : null;
}

async function pollLogs() {
  const result = await httpGet('log-viewer', 3003, '/api/logs?lines=20');
  cache.logs = result.ok ? (result.data.combined || []) : [];
}

// Iniciar polling inmediatamente y luego cada intervalo
pollAllServices();
setInterval(pollAllServices, POLL_INTERVAL);

// ==============================
// API: GET /api/status
// ==============================
app.get('/api/status', (req, res) => {
  res.json({
    timestamp: new Date().toISOString(),
    lastUpdated: new Date(cache.lastUpdated).toISOString(),
    services: Object.values(cache.services),
    circuitBreaker: cache.circuitBreaker,
    mainAppHealth: cache.mainAppHealth,
    recoHealth: cache.recoHealth,
    heartbeatStatus: cache.heartbeatStatus,
    logs: cache.logs.slice(0, 30)
  });
});

// ==============================
// GET /health
// ==============================
app.get('/health', (req, res) => {
  res.json({ status: 'UP', service: 'dashboard', port: PORT, timestamp: new Date().toISOString() });
});

// ==============================
// GET / — Dashboard HTML
// ==============================
const ORCH_HOST = process.env.TEST_ORCHESTRATOR_HOST || 'test-orchestrator';
const ORCH_PORT = process.env.TEST_ORCHESTRATOR_PORT || 3005;

app.get('/', (req, res) => {
  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Panel de Control — Sistema Distribuido</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
:root {
  --bg: oklch(8% 0.02 265);
  --surface: oklch(12% 0.02 265);
  --surface-up: oklch(16% 0.02 265);
  --fg: oklch(96% 0.01 95);
  --fg-muted: oklch(65% 0.01 265);
  --fg-dim: oklch(45% 0.01 265);
  --primary: oklch(72% 0.21 285);
  --primary-glow: oklch(72% 0.21 285 / 0.3);
  --ok: oklch(62% 0.18 155);
  --ok-bg: oklch(62% 0.18 155 / 0.1);
  --warn: oklch(78% 0.19 65);
  --warn-bg: oklch(78% 0.19 65 / 0.1);
  --err: oklch(62% 0.22 25);
  --err-bg: oklch(62% 0.22 25 / 0.1);
  --border: oklch(22% 0.02 265);
  --font: 'Inter',system-ui,-apple-system,sans-serif;
  --font-mono: 'JetBrains Mono','Geist Mono',monospace;
  --r: 0.75rem;
  --r-lg: 1rem;
  --ease-out: cubic-bezier(0.22,1,0.36,1);
}
* { margin:0; padding:0; box-sizing:border-box; }
body { font-family:var(--font); background:var(--bg); color:var(--fg); min-height:100vh; }

/* ── Layout ── */
.app-container { display:flex; min-height:100vh; }

/* ── Sidebar ── */
.sidebar {
  width:240px; background:var(--surface); border-right:1px solid var(--border);
  padding:24px 16px; display:flex; flex-direction:column; flex-shrink:0;
}
.sidebar-logo { font-size:18px; font-weight:700; margin-bottom:32px; display:flex; align-items:center; gap:10px; }
.sidebar-logo .dot { width:10px; height:10px; border-radius:50%; background:var(--ok); animation:pulse 2s infinite; }
@keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.4} }
.sidebar-nav { display:flex; flex-direction:column; gap:4px; flex:1; }
.sidebar-nav a {
  padding:10px 12px; border-radius:var(--r); color:var(--fg-muted); text-decoration:none;
  font-size:14px; font-weight:500; display:flex; align-items:center; gap:10px; transition:all .2s var(--ease-out);
}
.sidebar-nav a:hover,.sidebar-nav a.active { background:var(--surface-up); color:var(--fg); }
.sidebar-nav a .icon { font-size:18px; width:24px; text-align:center; }
.sidebar-footer { font-size:11px; color:var(--fg-dim); text-align:center; padding-top:16px; border-top:1px solid var(--border); }

/* ── Main ── */
.main { flex:1; padding:32px; overflow-y:auto; }
.header { display:flex; justify-content:space-between; align-items:center; margin-bottom:32px; }
.header h1 { font-size:28px; font-weight:700; letter-spacing:-0.03em; }
.header .status-badge {
  display:flex; align-items:center; gap:8px; font-size:13px; padding:8px 16px;
  border-radius:var(--r-lg); background:var(--surface); border:1px solid var(--border);
}
.header .status-dot { width:8px; height:8px; border-radius:50%; display:inline-block; }
.header .status-dot.online { background:var(--ok); box-shadow:0 0 8px var(--ok); }
.header .status-dot.offline { background:var(--err); box-shadow:0 0 8px var(--err); }

/* ── Grid ── */
.grid-2 { display:grid; grid-template-columns:1fr 1fr; gap:20px; margin-bottom:24px; }
.grid-3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:16px; margin-bottom:24px; }
.grid-4 { display:grid; grid-template-columns:repeat(4,1fr); gap:16px; margin-bottom:24px; }

/* ── Cards ── */
.card {
  background:linear-gradient(135deg,oklch(100% 0 0 / 0.06),oklch(100% 0 0 / 0.02));
  backdrop-filter:blur(20px) saturate(180%); -webkit-backdrop-filter:blur(20px) saturate(180%);
  border:1px solid var(--border); border-radius:var(--r-lg); padding:20px;
  box-shadow:inset 0 1px 0 oklch(100% 0 0 / 0.08), 0 8px 32px oklch(0% 0 0 / 0.25);
  transition:all .3s var(--ease-out);
}
.card:hover { border-color:oklch(100% 0 0 / 0.15); transform:translateY(-1px); }
.card-title { font-size:13px; font-weight:600; color:var(--fg-muted); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:12px; display:flex; align-items:center; gap:8px; }
.card-value { font-size:32px; font-weight:700; letter-spacing:-0.03em; line-height:1; margin-bottom:4px; }
.card-value.small { font-size:18px; }
.card-label { font-size:12px; color:var(--fg-dim); }

/* ── Service Card ── */
.service-card { padding:16px; }
.service-card .row { display:flex; justify-content:space-between; align-items:center; }
.service-card .name { font-size:14px; font-weight:600; }
.service-card .latency { font-size:12px; color:var(--fg-muted); font-family:var(--font-mono); }
.service-card .last-seen { font-size:11px; color:var(--fg-dim); margin-top:4px; }
.status-indicator { display:inline-flex; align-items:center; gap:6px; padding:4px 12px; border-radius:20px; font-size:12px; font-weight:600; }
.status-indicator.up { background:var(--ok-bg); color:var(--ok); }
.status-indicator.down { background:var(--err-bg); color:var(--err); }
.status-indicator.degraded { background:var(--warn-bg); color:var(--warn); }
.status-indicator.unknown { background:var(--surface-up); color:var(--fg-dim); }
.dot-indicator { width:8px; height:8px; border-radius:50%; display:inline-block; }
.dot-indicator.up { background:var(--ok); box-shadow:0 0 6px var(--ok); }
.dot-indicator.down { background:var(--err); }
.dot-indicator.degraded { background:var(--warn); }
.dot-indicator.unknown { background:var(--fg-dim); }

/* ── CB Panel ── */
.cb-state { display:flex; align-items:center; gap:12px; margin-bottom:16px; }
.cb-badge { padding:8px 20px; border-radius:var(--r); font-weight:700; font-size:16px; text-transform:uppercase; letter-spacing:0.05em; }
.cb-badge.closed { background:var(--ok-bg); color:var(--ok); }
.cb-badge.open { background:var(--err-bg); color:var(--err); }
.cb-badge.halfopen { background:var(--warn-bg); color:var(--warn); }
.cb-stats { display:grid; grid-template-columns:1fr 1fr 1fr; gap:12px; }
.cb-stat { text-align:center; padding:8px; border-radius:var(--r); background:var(--surface); }
.cb-stat .num { font-size:20px; font-weight:700; font-family:var(--font-mono); }
.cb-stat .lbl { font-size:11px; color:var(--fg-dim); text-transform:uppercase; letter-spacing:0.04em; margin-top:4px; }

/* ── Logs ── */
.logs-container { max-height:300px; overflow-y:auto; font-family:var(--font-mono); font-size:11px; line-height:1.6; }
.log-entry { padding:4px 8px; border-radius:4px; margin-bottom:2px; }
.log-entry:hover { background:var(--surface); }
.log-entry .ts { color:var(--fg-dim); margin-right:8px; }
.log-entry .svc { display:inline-block; padding:1px 6px; border-radius:3px; font-size:10px; font-weight:600; margin-right:6px; }
.log-entry .svc.main-app { background:oklch(72% 0.18 175 / 0.2); color:oklch(72% 0.18 175); }
.log-entry .svc.recommendations-service { background:oklch(78% 0.19 65 / 0.2); color:oklch(78% 0.19 65); }
.log-entry .svc.heartbeat-monitor { background:oklch(65% 0.15 245 / 0.2); color:oklch(65% 0.15 245); }
.log-entry .svc.log-viewer { background:oklch(65% 0 0 / 0.2); color:var(--fg-muted); }
.log-entry .lvl { font-weight:600; margin-right:6px; }
.log-entry .lvl.INFO { color:var(--ok); }
.log-entry .lvl.WARN { color:var(--warn); }
.log-entry .lvl.ERROR { color:var(--err); }

/* ── Controls ── */
.controls { display:flex; gap:8px; flex-wrap:wrap; }
.btn {
  padding:8px 16px; border-radius:var(--r); border:1px solid var(--border);
  font-size:13px; font-weight:600; cursor:pointer; transition:all .2s var(--ease-out);
  font-family:var(--font);
}
.btn:hover { transform:translateY(-1px); }
.btn-primary { background:var(--primary); color:#fff; border-color:var(--primary); }
.btn-primary:hover { box-shadow:0 0 20px var(--primary-glow); }
.btn-ghost { background:transparent; color:var(--fg-muted); }
.btn-ghost:hover { background:var(--surface-up); color:var(--fg); }
.btn-ok { background:var(--ok); color:#021; border-color:var(--ok); }
.btn-ok:hover { box-shadow:0 0 16px oklch(62% 0.18 155 / 0.4); }
.btn-warn { background:var(--warn); color:#021; border-color:var(--warn); }
.btn-err { background:var(--err); color:#fff; border-color:var(--err); }
.btn:disabled { opacity:0.4; cursor:not-allowed; transform:none !important; }

/* ── Galera ── */
.galera-nodes { display:grid; grid-template-columns:1fr 1fr 1fr; gap:12px; margin-top:12px; }
.galera-node { padding:12px; border-radius:var(--r); background:var(--surface); text-align:center; }
.galera-node .node-name { font-size:13px; font-weight:600; margin-bottom:4px; }
.galera-node .node-status { font-size:12px; }

/* ── Responsive ── */
@media (max-width:1024px) { .grid-4 { grid-template-columns:1fr 1fr; } }
@media (max-width:768px) {
  .sidebar { display:none; }
  .main { padding:16px; }
  .grid-2,.grid-3,.grid-4 { grid-template-columns:1fr; }
  .header { flex-direction:column; align-items:flex-start; gap:12px; }
  .cb-stats { grid-template-columns:1fr 1fr; }
  .galera-nodes { grid-template-columns:1fr; }
}

/* ── Scrollbar ── */
::-webkit-scrollbar { width:6px; }
::-webkit-scrollbar-track { background:transparent; }
::-webkit-scrollbar-thumb { background:var(--border); border-radius:3px; }
::-webkit-scrollbar-thumb:hover { background:var(--surface-up); }
</style>
</head>
<body>
<script>
  // Variables del orquestador inyectadas desde el servidor
  const ORCH_HOST = "ORCH_HOST_VALUE";
  const ORCH_PORT = "ORCH_PORT_VALUE";
</script>
<div class="app-container">
  <nav class="sidebar">
    <div class="sidebar-logo"><span class="dot"></span> SD Monitor</div>
    <div class="sidebar-nav">
      <a href="#" class="active" data-section="overview"><span class="icon">📊</span> Vista General</a>
      <a href="#" data-section="services"><span class="icon">🔌</span> Servicios</a>
      <a href="#" data-section="circuit-breaker"><span class="icon">⚡</span> Circuit Breaker</a>
      <a href="#" data-section="galera"><span class="icon">🗄️</span> Clúster Galera</a>
      <a href="#" data-section="logs"><span class="icon">📋</span> Logs</a>
      <a href="#" data-section="controls"><span class="icon">🎮</span> Controles</a>
    </div>
    <div class="sidebar-footer">Sist. Distribuidos • FEIRNNR</div>
  </nav>
  <main class="main">
    <div class="header">
      <h1>Panel de Control</h1>
      <div class="status-badge"><span class="status-dot online" id="globalDot"></span><span id="globalStatus">Sistema Operativo</span><span style="font-size:11px;color:var(--fg-dim)" id="updateTime"></span></div>
    </div>

    <!-- Overview -->
    <section id="section-overview">
      <div class="grid-4" id="overviewCards"></div>
    </section>

    <!-- Services -->
    <section id="section-services" style="display:none">
      <h2 style="font-size:20px;font-weight:600;margin-bottom:16px">🔌 Estado de Servicios</h2>
      <div class="grid-2" id="serviceCards"></div>
    </section>

    <!-- Circuit Breaker -->
    <section id="section-circuit-breaker" style="display:none">
      <h2 style="font-size:20px;font-weight:600;margin-bottom:16px">⚡ Circuit Breaker</h2>
      <div class="card" id="cbPanel"><div class="card-title">Estado del Circuit Breaker</div><div id="cbContent"><p style="color:var(--fg-dim)">Cargando...</p></div></div>
    </section>

    <!-- Galera -->
    <section id="section-galera" style="display:none">
      <h2 style="font-size:20px;font-weight:600;margin-bottom:16px">🗄️ Clúster MariaDB Galera</h2>
      <div class="grid-3">
        <div class="card"><div class="card-title">Nodos del Clúster</div><div id="galeraInfo"><p style="color:var(--fg-dim)">Cargando...</p></div></div>
        <div class="card"><div class="card-title">Heartbeat</div><div id="heartbeatInfo"><p style="color:var(--fg-dim)">Cargando...</p></div></div>
        <div class="card"><div class="card-title">Base de Datos</div><div id="dbInfo"><p style="color:var(--fg-dim)">Cargando...</p></div></div>
      </div>
    </section>

    <!-- Logs -->
    <section id="section-logs" style="display:none">
      <h2 style="font-size:20px;font-weight:600;margin-bottom:16px">📋 Logs en Tiempo Real</h2>
      <div class="card"><div class="card-title">Últimos logs del sistema</div><div class="logs-container" id="logFeed"><p style="color:var(--fg-dim)">Cargando...</p></div></div>
    </section>

    <!-- Controls -->
    <section id="section-controls" style="display:none">
      <h2 style="font-size:20px;font-weight:600;margin-bottom:16px">🎮 Pruebas Automatizadas</h2>
      <div class="grid-3">
        <div class="card">
          <div class="card-title">⚡ Circuit Breaker</div>
          <p style="font-size:13px;color:var(--fg-muted);margin-bottom:12px">Ejecuta la prueba completa: normal → slow → apertura del circuito → fallback → recuperación.</p>
          <div class="controls">
            <button class="btn btn-primary" id="btnCb" onclick="runTest('circuit-breaker','btnCb')">▶ Ejecutar prueba</button>
          </div>
        </div>
        <div class="card">
          <div class="card-title">🗄️ Failover DB (Quórum)</div>
          <p style="font-size:13px;color:var(--fg-muted);margin-bottom:12px">Detiene 1 y luego 2 nodos Galera para demostrar pérdida de quórum y su recuperación.</p>
          <div class="controls">
            <button class="btn btn-primary" id="btnDb" onclick="runTest('failover-db','btnDb')">▶ Ejecutar prueba</button>
          </div>
        </div>
        <div class="card">
          <div class="card-title">💓 Heartbeat</div>
          <p style="font-size:13px;color:var(--fg-muted);margin-bottom:12px">Detiene el servicio de recomendaciones y verifica la detección de caída y recuperación.</p>
          <div class="controls">
            <button class="btn btn-primary" id="btnHb" onclick="runTest('heartbeat','btnHb')">▶ Ejecutar prueba</button>
          </div>
        </div>
      </div>

      <div class="grid-3" style="margin-top:16px">
        <div class="card">
          <div class="card-title">🔁 Replicación Galera</div>
          <p style="font-size:13px;color:var(--fg-muted);margin-bottom:12px">Inserta un registro y verifica que se replica a los 3 nodos (evidencia multi-maestro síncrona).</p>
          <div class="controls">
            <button class="btn btn-primary" id="btnRep" onclick="runTest('replication','btnRep')">▶ Ejecutar prueba</button>
          </div>
        </div>
      </div>

      <div class="card" style="margin-bottom:24px">
        <div class="card-title">📊 Progreso de la Prueba</div>
        <div class="controls" style="margin-bottom:12px">
          <span id="testRunningBadge" style="font-size:12px;padding:4px 12px;border-radius:20px;background:var(--surface-up);color:var(--fg-dim)">Inactivo</span>
          <span id="testName" style="font-size:13px;color:var(--fg-muted)"></span>
        </div>
        <div id="testProgress"><p style="color:var(--fg-dim)">Selecciona una prueba para ver su progreso paso a paso.</p></div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-title">Recommendations Service</div>
          <p style="font-size:13px;color:var(--fg-muted);margin-bottom:12px">Cambia el modo de fallo del servicio de recomendaciones en caliente.</p>
          <div class="controls">
            <button class="btn btn-ok" onclick="setRecoMode('normal')">Normal</button>
            <button class="btn btn-warn" onclick="setRecoMode('slow')">Slow</button>
            <button class="btn btn-err" onclick="setRecoMode('down')">Down</button>
          </div>
          <p style="margin-top:8px;font-size:12px;color:var(--fg-dim)">Modo actual: <span id="currentRecoMode">—</span></p>
        </div>
        <div class="card">
          <div class="card-title">Circuit Breaker</div>
          <p style="font-size:13px;color:var(--fg-muted);margin-bottom:12px">Reinicia manualmente el Circuit Breaker para forzar el cierre.</p>
          <div class="controls">
            <button class="btn btn-primary" onclick="resetCB()">🔄 Resetear CB</button>
          </div>
        </div>
      </div>
    </section>
  </main>
</div>

<script>
// ── Navegación ──
document.querySelectorAll('.sidebar-nav a').forEach(link => {
  link.addEventListener('click', e => {
    e.preventDefault();
    document.querySelectorAll('.sidebar-nav a').forEach(a => a.classList.remove('active'));
    link.classList.add('active');
    document.querySelectorAll('.main section[id^="section-"]').forEach(s => s.style.display = 'none');
    const section = link.dataset.section;
    document.getElementById('section-' + section).style.display = '';
    if (section === 'overview') document.getElementById('section-services').style.display = 'none';
  });
});

// ── API ──
async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch { return null; }
}

// ── Orquestador de pruebas ──
// ORCH_HOST y ORCH_PORT se inyectan desde el servidor (ver res.send)
const orchBase = 'http://' + ORCH_HOST + ':' + ORCH_PORT;
let orchPollTimer = null;

const phaseBadge = {
  running: { cls:'background:var(--warn-bg);color:var(--warn)', icon:'⏳' },
  ok:      { cls:'background:var(--ok-bg);color:var(--ok)', icon:'✅' },
  warn:    { cls:'background:var(--warn-bg);color:var(--warn)', icon:'⚠️' },
  error:   { cls:'background:var(--err-bg);color:var(--err)', icon:'🔴' },
  pending: { cls:'background:var(--surface-up);color:var(--fg-dim)', icon:'○' }
};

async function runTest(test, btnId) {
  if (orchPollTimer) return; // ya hay una prueba en seguimiento
  try {
    const res = await fetch(orchBase + '/api/test/' + test, { method:'POST' });
    if (res.status === 409) {
      alert('Ya hay una prueba en ejecución. Espera a que termine.');
      return;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
  } catch (e) {
    alert('No se pudo iniciar la prueba: ' + e.message);
    return;
  }
  document.getElementById(btnId).disabled = true;
  startOrchPolling();
}

function renderTestProgress(data) {
  const badge = document.getElementById('testRunningBadge');
  const name = document.getElementById('testName');
  const prog = document.getElementById('testProgress');

  if (!data) {
    badge.textContent = 'Inactivo';
    badge.style.cssText = 'font-size:12px;padding:4px 12px;border-radius:20px;background:var(--surface-up);color:var(--fg-dim)';
    name.textContent = '';
    return;
  }

  if (data.running) {
    badge.textContent = '⏳ En ejecución';
    badge.style.cssText = 'font-size:12px;padding:4px 12px;border-radius:20px;background:var(--warn-bg);color:var(--warn)';
  } else if (data.finished) {
    badge.textContent = data.error ? '🔴 Finalizada con error' : '✅ Finalizada';
    badge.style.cssText = data.error
      ? 'font-size:12px;padding:4px 12px;border-radius:20px;background:var(--err-bg);color:var(--err)'
      : 'font-size:12px;padding:4px 12px;border-radius:20px;background:var(--ok-bg);color:var(--ok)';
  } else {
    badge.textContent = 'Inactivo';
    badge.style.cssText = 'font-size:12px;padding:4px 12px;border-radius:20px;background:var(--surface-up);color:var(--fg-dim)';
  }

  const labels = { 'circuit-breaker':'Circuit Breaker', 'failover-db':'Failover DB (Quórum)', 'heartbeat':'Heartbeat', 'replication':'Replicación Galera' };
  name.textContent = data.test ? (labels[data.test] || data.test) : '';

  if (!data.phases || !data.phases.length) {
    prog.innerHTML = '<p style="color:var(--fg-dim)">Iniciando...</p>';
    return;
  }

  prog.innerHTML = data.phases.map(p => {
    const b = phaseBadge[p.status] || phaseBadge.pending;
    return '<div style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--border)">'
      + '<span style="' + b.cls + ';border-radius:6px;padding:2px 8px;font-size:13px;white-space:nowrap">' + b.icon + '</span>'
      + '<div><div style="font-size:13px;font-weight:600">' + p.label + '</div>'
      + (p.detail ? '<div style="font-size:12px;color:var(--fg-muted)">' + p.detail + '</div>' : '')
      + '</div></div>';
  }).join('');
}

function startOrchPolling() {
  if (orchPollTimer) clearInterval(orchPollTimer);
  orchPollTimer = setInterval(async () => {
    try {
      const res = await fetch(orchBase + '/api/test/status');
      if (!res.ok) return;
      const data = await res.json();
      renderTestProgress(data);
      if (!data.running && data.finished) {
        clearInterval(orchPollTimer);
        orchPollTimer = null;
        ['btnCb','btnDb','btnHb','btnRep'].forEach(id => document.getElementById(id).disabled = false);
      }
    } catch {}
  }, 2000);
}

async function setRecoMode(mode) {
  try {
    await fetch('http://localhost:3001/admin/mode', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({mode}) });
  } catch {}
}

async function resetCB() {
  try {
    await fetch('http://localhost:3000/admin/cb/reset', { method:'POST' });
  } catch {}
}

// ── Render ──
function render(data) {
  if (!data) return;
  const services = data.services || [];
  const cb = data.circuitBreaker || {};
  const heartbeat = data.heartbeatStatus || {};
  const logs = data.logs || [];
  const reco = data.recoHealth || {};
  const appHealth = data.mainAppHealth || {};

  const allUp = services.every(s => s.status === 'UP');
  document.getElementById('globalDot').className = 'status-dot ' + (allUp ? 'online' : 'offline');
  document.getElementById('globalStatus').textContent = allUp ? 'Sistema Operativo' : 'Servicios Degradados';
  document.getElementById('updateTime').textContent = ' • ' + (data.lastUpdated ? new Date(data.lastUpdated).toLocaleTimeString() : '');

  // Overview cards
  const total = services.length;
  const up = services.filter(s => s.status === 'UP').length;
  const down = services.filter(s => s.status === 'DOWN').length;
  document.getElementById('overviewCards').innerHTML = [
    { value: total, label: 'Servicios Totales' },
    { value: up, label: 'Servicios Activos', cls: 'color:var(--ok)' },
    { value: down, label: 'Servicios Caídos', cls: down > 0 ? 'color:var(--err)' : '' },
    { value: cb.state || '—', label: 'Circuit Breaker' }
  ].map(c => '<div class="card"><div class="card-value small" style="' + (c.cls||'') + '">' + c.value + '</div><div class="card-label">' + c.label + '</div></div>').join('');

  // Service cards
  document.getElementById('serviceCards').innerHTML = services.map(s => {
    const st = (s.status || 'UNKNOWN').toLowerCase();
    const dbInfo = s.data ? (s.data.node ? ' • ' + s.data.node : '') : '';
    return '<div class="card service-card"><div class="row"><span class="name">' + s.name + '</span><span class="status-indicator ' + st + '"><span class="dot-indicator ' + st + '"></span>' + s.status + '</span></div><div class="row" style="margin-top:6px"><span class="latency">' + (s.latency ? s.latency + 'ms' : '—') + dbInfo + '</span><span class="last-seen">' + (s.lastSeen ? new Date(s.lastSeen).toLocaleTimeString() : 'Nunca') + '</span></div></div>';
  }).join('');

  // Circuit Breaker
  const cbState = (cb.state || 'closed').toLowerCase().replace(/\\s/g,'');
  const stats = cb.stats || {};
  document.getElementById('cbContent').innerHTML = '<div class="cb-state"><span class="cb-badge ' + cbState + '">' + (cb.state || 'Closed') + '</span></div><div class="cb-stats"><div class="cb-stat"><div class="num" style="color:var(--ok)">' + (stats.successes||0) + '</div><div class="lbl">Éxitos</div></div><div class="cb-stat"><div class="num" style="color:var(--err)">' + (stats.failures||0) + '</div><div class="lbl">Fallos</div></div><div class="cb-stat"><div class="num" style="color:var(--warn)">' + (stats.rejects||0) + '</div><div class="lbl">Rechazos</div></div></div><div style="margin-top:12px;display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;color:var(--fg-muted)"><span>Timeouts: ' + (stats.timeouts||0) + '</span><span>Fallbacks: ' + (stats.fallbacks||0) + '</span><span>Fires: ' + (stats.fires||0) + '</span><span>Latencia media: ' + (stats.latencyMean ? (stats.latencyMean).toFixed(0) + 'ms' : '—') + '</span></div>';

  // Galera / Heartbeat / DB
  const mariadbNodes = services.filter(s => s.name.startsWith('mariadb-'));
  document.getElementById('galeraInfo').innerHTML = '<div class="galera-nodes">' + mariadbNodes.map(n => {
    const st = (n.status||'UNKNOWN').toLowerCase();
    return '<div class="galera-node"><div class="node-name">' + n.name + '</div><div class="node-status"><span class="dot-indicator ' + st + '" style="display:inline-block;margin-right:6px"></span>' + n.status + '</div><div style="font-size:11px;color:var(--fg-dim);margin-top:4px">' + (n.latency ? n.latency + 'ms' : '—') + '</div></div>';
  }).join('') + '</div><p style="margin-top:12px;font-size:13px;color:var(--fg-muted)">Tamaño del clúster: ' + mariadbNodes.filter(n=>n.status==='UP').length + '/3 nodos activos</p>';

  document.getElementById('heartbeatInfo').innerHTML = heartbeat.services && heartbeat.services.length ? '<div style="font-size:13px">' + heartbeat.services.map(s => '<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)"><span>' + s.name + '</span><span><span class="dot-indicator ' + (s.status||'unknown').toLowerCase() + '" style="display:inline-block;margin-right:6px"></span>' + s.status + ' • ' + (s.latency||'—') + '</span></div>').join('') + '</div>' : '<p style="color:var(--fg-dim)">Esperando datos...</p>';

  const dbConnected = appHealth.database ? appHealth.database.connected : null;
  document.getElementById('dbInfo').innerHTML = '<div style="font-size:14px;margin-bottom:8px">Conexión: <strong style="color:' + (dbConnected ? 'var(--ok)' : 'var(--err)') + '">' + (dbConnected ? 'Conectado' : 'Desconectado') + '</strong></div>' + (appHealth.database && appHealth.database.node ? '<div style="font-size:12px;color:var(--fg-muted)">Nodo: ' + appHealth.database.node + '</div>' : '') + '<div style="font-size:12px;color:var(--fg-dim);margin-top:8px">Uptime: ' + (appHealth.uptime || '—') + '</div>';

  // Logs
  document.getElementById('logFeed').innerHTML = logs.length ? logs.map(e => {
    const level = (e.level||'info').toUpperCase();
    const svc = (e.service||'unknown').replace(/[^a-z0-9-]/g,'');
    return '<div class="log-entry"><span class="ts">' + (e.timestamp ? e.timestamp.split('.')[0] : '') + '</span><span class="svc ' + svc + '">' + (e.service||'?') + '</span><span class="lvl ' + level + '">[' + level + ']</span><span>' + (e.message||'') + '</span></div>';
  }).join('') : '<p style="color:var(--fg-dim)">No hay logs disponibles</p>';

  // Reco mode
  if (reco.mode) document.getElementById('currentRecoMode').textContent = reco.mode;
}

// ── Polling ──
async function update() {
  const data = await fetchStatus();
  if (data) render(data);
}
update();
setInterval(update, 3000);
</script>
</body>
</html>`;
  res.send(html
    .replace('ORCH_HOST_VALUE', ORCH_HOST)
    .replace('ORCH_PORT_VALUE', ORCH_PORT));
});

// ==============================
// Inicio
// ==============================
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`[dashboard] Panel de control disponible en http://0.0.0.0:${PORT}`);
  });
}

module.exports = { app };
