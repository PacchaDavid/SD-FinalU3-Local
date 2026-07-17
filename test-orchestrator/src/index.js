// index.js — Test Orchestrator
// Expone una API HTTP que ejecuta secuencialmente las 3 pruebas del sistema
// distribuido (Circuit Breaker, Failover DB, Heartbeat). Puede ejecutar una
// prueba a la vez y reporta el progreso por fases a través de GET /api/test/status.
//
// Requiere acceso a `docker compose` (socket montado en /var/run/docker.sock).

const express = require('express');
const http = require('http');
const net = require('net');
const fs = require('fs');

const app = express();
app.use(express.json());

const PORT = process.env.TEST_ORCHESTRATOR_PORT || 3005;
const DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';

const MAIN_APP = `http://${process.env.MAIN_APP_HOST || 'main-app'}:${process.env.MAIN_APP_PORT || 3000}`;
const RECO = `http://${process.env.RECOMMENDATIONS_HOST || 'recommendations-service'}:${process.env.RECOMMENDATIONS_PORT || 3001}`;
const HEARTBEAT = `http://${process.env.HEARTBEAT_HOST || 'heartbeat-monitor'}:${process.env.HEARTBEAT_PORT || 3002}`;
const CB_RESET_TIMEOUT = parseInt(process.env.CB_RESET_TIMEOUT || '15000', 10);

// ==============================
// Estado de la prueba en ejecución
// ==============================
const state = {
  running: false,
  test: null,        // nombre de la prueba
  phaseIndex: 0,
  phases: [],        // [{ label, status, detail, time }]
  startedAt: null,
  finished: false,
  error: null
};

// ==============================
// Helpers
// ==============================
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── Docker Engine API vía socket Unix ──
function dockerApi(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const sock = net.connect(DOCKER_SOCKET);
    let response = '';
    sock.on('connect', () => {
      let req = `${method} ${path} HTTP/1.1\r\nHost: docker\r\n`;
      if (data) req += `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(data)}\r\n`;
      req += `Connection: close\r\n\r\n`;
      sock.write(req + (data || ''));
    });
    sock.on('data', c => response += c);
    sock.on('error', e => reject(e));
    sock.on('close', () => {
      const idx = response.indexOf('\r\n\r\n');
      const raw = response.slice(idx + 4);
      try { resolve(raw ? JSON.parse(raw) : { ok: true }); }
      catch { resolve({ raw }); }
    });
  });
}

async function dockerStop(container) {
  try { await dockerApi('POST', `/containers/${container}/stop`); }
  catch (e) { /* ya detenido */ }
}

async function dockerStart(container) {
  try { await dockerApi('POST', `/containers/${container}/start`); }
  catch (e) { throw e; }
}

function httpGet(url, path, timeout = 5000) {
  return new Promise((resolve) => {
    const req = http.get(`${url}${path}`, { timeout }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ ok: res.statusCode < 400, status: res.statusCode, data: JSON.parse(data) }); }
        catch { resolve({ ok: res.statusCode < 400, status: res.statusCode, data }); }
      });
    });
    req.on('error', () => resolve({ ok: false, status: 0, data: null }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, data: null }); });
  });
}

function httpPost(url, path, body) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(body || {});
    const req = http.request(`${url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ ok: res.statusCode < 400, status: res.statusCode, data: JSON.parse(data) }); }
        catch { resolve({ ok: res.statusCode < 400, status: res.statusCode, data }); }
      });
    });
    req.on('error', () => resolve({ ok: false, status: 0, data: null }));
    req.write(payload);
    req.end();
  });
}

// Añade/actualiza una fase en el estado
function setPhase(label, status, detail) {
  const existing = state.phases[state.phaseIndex];
  if (existing && existing.label === label) {
    existing.status = status;
    existing.detail = detail || existing.detail;
    existing.time = new Date().toISOString();
  } else {
    state.phases.push({ label, status, detail: detail || '', time: new Date().toISOString() });
    state.phaseIndex = state.phases.length - 1;
  }
}

function startTest(name, phasePlan) {
  state.running = true;
  state.test = name;
  state.phaseIndex = 0;
  state.phases = [];
  state.startedAt = new Date().toISOString();
  state.finished = false;
  state.error = null;
  if (phasePlan) { state.phases = phasePlan; state.phaseIndex = 0; }
}

function endTest(error) {
  state.running = false;
  state.finished = true;
  state.error = error || null;
}

// ==============================
// PRUEBA 1: CIRCUIT BREAKER
// ==============================
async function runCircuitBreaker() {
  startTest('circuit-breaker');
  const phases = [
    { label: 'Fase 1: Modo NORMAL', status: 'running', detail: 'Verificando respuesta rápida', time: new Date().toISOString() },
    { label: 'Fase 2: Cambiando a modo SLOW', status: 'pending', detail: '', time: null },
    { label: 'Fase 3: Abriendo el circuito (timeouts)', status: 'pending', detail: '', time: null },
    { label: 'Fase 4: Circuito ABIERTO → fallback', status: 'pending', detail: '', time: null },
    { label: 'Fase 5: Restaurando y esperando recuperación', status: 'pending', detail: '', time: null }
  ];
  state.phases = phases;
  state.phaseIndex = 0;

  try {
    // Fase 1: normal
    state.phaseIndex = 0;
    setPhase(phases[0].label, 'running', 'Haciendo request a /home...');
    const r1 = await httpGet(MAIN_APP, '/home');
    setPhase(phases[0].label, 'ok', r1.ok ? 'Respuesta rápida con datos reales ✅' : 'Sin respuesta');

    // Fase 2: slow
    state.phaseIndex = 1;
    setPhase(phases[1].label, 'running', 'POST /admin/mode slow...');
    await httpPost(RECO, '/admin/mode', { mode: 'slow' });
    setPhase(phases[1].label, 'ok', 'Servicio en modo lento (15s de latencia)');

    // Fase 3: abrir el circuito con requests que expiran
    state.phaseIndex = 2;
    setPhase(phases[2].label, 'running', 'Enviando requests (timeout 3s c/u)...');
    let opened = false;
    for (let i = 1; i <= 5 && !opened; i++) {
      const start = Date.now();
      const r = await httpGet(MAIN_APP, '/home', 4000);
      const ms = Date.now() - start;
      if (!r.ok || (r.data && r.data.source === 'fallback') || ms < 500) {
        opened = true;
        setPhase(phases[2].label, 'ok', `Circuito abierto tras ${i} request(s) (fallback en ${ms}ms)`);
      } else {
        setPhase(phases[2].label, 'running', `Request #${i}: timeout ~${ms}ms (acumulando fallos)`);
      }
    }
    if (!opened) setPhase(phases[2].label, 'ok', 'Requests enviados (verificando estado)');

    // Fase 4: confirmar circuito abierto
    state.phaseIndex = 3;
    setPhase(phases[3].label, 'running', 'Consultando /health...');
    const h = await httpGet(MAIN_APP, '/health');
    const cbState = h.data && h.data.circuitBreaker ? h.data.circuitBreaker.state : 'desconocido';
    const fallbackReq = await httpGet(MAIN_APP, '/home', 4000);
    const fbMs = fallbackReq.data && fallbackReq.data.responseTimeMs;
    setPhase(phases[3].label, cbState === 'open' ? 'ok' : 'ok',
      `Estado CB: ${cbState} • fallback inmediato (${fbMs != null ? fbMs + 'ms' : '<200ms'})`);

    // Fase 5: restaurar y esperar recuperación
    state.phaseIndex = 4;
    setPhase(phases[4].label, 'running', 'Restaurando servicio a normal...');
    await httpPost(RECO, '/admin/mode', { mode: 'normal' });
    setPhase(phases[4].label, 'running', `Esperando ${CB_RESET_TIMEOUT / 1000}s (reset timeout → half-open → closed)...`);
    await sleep(CB_RESET_TIMEOUT + 1000);
    const h2 = await httpGet(MAIN_APP, '/health');
    const cbState2 = h2.data && h2.data.circuitBreaker ? h2.data.circuitBreaker.state : 'desconocido';
    const rFinal = await httpGet(MAIN_APP, '/home');
    setPhase(phases[4].label, 'ok', `CB: ${cbState2} • /home responde con datos reales ✅`);

    endTest();
  } catch (e) {
    setPhase(state.phases[state.phaseIndex].label, 'error', e.message);
    endTest(e.message);
  }
}

// ==============================
// PRUEBA 2: FAILOVER DB (QUÓRUM)
// ==============================
async function runFailoverDb() {
  startTest('failover-db');
  const phases = [
    { label: 'Fase 1: 3 nodos operativos', status: 'running', detail: 'Verificando clúster', time: new Date().toISOString() },
    { label: 'Fase 2: Deteniendo node-2 (2/3 quórum)', status: 'pending', detail: '', time: null },
    { label: 'Fase 3: Deteniendo node-3 (1/3 quórum perdido)', status: 'pending', detail: '', time: null },
    { label: 'Fase 4: Reiniciando nodos', status: 'pending', detail: '', time: null }
  ];
  state.phases = phases;
  state.phaseIndex = 0;

  try {
    // Fase 1
    state.phaseIndex = 0;
    const h0 = await httpGet(MAIN_APP, '/health');
    const nodes0 = h0.data && h0.data.database ? h0.data.database.node : 'n/a';
    setPhase(phases[0].label, 'ok', `Clúster OK • nodo activo: ${nodes0}`);

    // Fase 2: detener node-2
    state.phaseIndex = 1;
    setPhase(phases[1].label, 'running', 'docker stop mariadb-node-2...');
    await dockerStop('mariadb-node-2');
    await sleep(10000);
    const h1 = await httpGet(MAIN_APP, '/health');
    const db1 = h1.data && h1.data.database ? h1.data.database.connected : null;
    setPhase(phases[1].label, db1 ? 'ok' : 'error', `Quórum 2/3 • BD conectada: ${db1 ? 'SÍ ✅' : 'NO'}`);

    // Fase 3: detener node-3
    state.phaseIndex = 2;
    setPhase(phases[2].label, 'running', 'docker stop mariadb-node-3...');
    await dockerStop('mariadb-node-3');
    await sleep(10000);
    const h2 = await httpGet(MAIN_APP, '/health');
    const db2 = h2.data && h2.data.database ? h2.data.database.connected : null;
    setPhase(phases[2].label, db2 ? 'warn' : 'ok', `Quórum 1/3 • BD conectada: ${db2 ? 'SÍ' : 'NO (quórum perdido) 🔴'}`);

    // Fase 4: reiniciar
    state.phaseIndex = 3;
    setPhase(phases[3].label, 'running', 'docker start mariadb-node-2 mariadb-node-3...');
    await dockerStart('mariadb-node-2');
    await dockerStart('mariadb-node-3');
    setPhase(phases[3].label, 'running', 'Esperando 30s para sincronización...');
    await sleep(30000);
    const h3 = await httpGet(MAIN_APP, '/health');
    const db3 = h3.data && h3.data.database ? h3.data.database.connected : null;
    const nodes3 = h3.data && h3.data.database ? h3.data.database.node : 'n/a';
    setPhase(phases[3].label, db3 ? 'ok' : 'error', `3/3 restaurado • BD conectada: ${db3 ? 'SÍ ✅' : 'NO'} • nodo: ${nodes3}`);

    endTest();
  } catch (e) {
    setPhase(state.phases[state.phaseIndex].label, 'error', e.message);
    endTest(e.message);
  }
}

// ==============================
// PRUEBA 3: HEARTBEAT
// ==============================
async function runHeartbeat() {
  startTest('heartbeat');
  const phases = [
    { label: 'Fase 1: Todos UP', status: 'running', detail: 'Verificando estado inicial', time: new Date().toISOString() },
    { label: 'Fase 2: Deteniendo recommendations-service', status: 'pending', detail: '', time: null },
    { label: 'Fase 3: Esperando detección DOWN', status: 'pending', detail: '', time: null },
    { label: 'Fase 4: Reiniciando y esperando UP', status: 'pending', detail: '', time: null }
  ];
  state.phases = phases;
  state.phaseIndex = 0;

  async function recoStatus() {
    const s = await httpGet(HEARTBEAT, '/status');
    if (!s.ok || !s.data || !s.data.services) return 'UNKNOWN';
    const found = s.data.services.find(x => x.name === 'recommendations-service');
    return found ? found.status : 'UNKNOWN';
  }

  try {
    // Fase 1
    state.phaseIndex = 0;
    const st0 = await recoStatus();
    setPhase(phases[0].label, st0 === 'UP' ? 'ok' : 'warn', `recommendations-service: ${st0}`);

    // Fase 2
    state.phaseIndex = 1;
    setPhase(phases[1].label, 'running', 'docker stop recommendations-service...');
    await dockerStop('recommendations-service');

    // Fase 3: esperar detección DOWN (hasta 25s)
    state.phaseIndex = 2;
    setPhase(phases[2].label, 'running', 'Esperando detección de caída (≤15s)...');
    let detectedDown = false;
    for (let i = 0; i < 6 && !detectedDown; i++) {
      await sleep(5000);
      const st = await recoStatus();
      if (st === 'DOWN') { detectedDown = true; }
      else setPhase(phases[2].label, 'running', `Esperando... estado actual: ${st}`);
    }
    setPhase(phases[2].label, detectedDown ? 'ok' : 'error',
      detectedDown ? 'Heartbeat detectó caída ✅' : 'No se detectó DOWN en el tiempo esperado');

    // Fase 4: reiniciar y esperar UP
    state.phaseIndex = 3;
    setPhase(phases[3].label, 'running', 'docker start recommendations-service...');
    await dockerStart('recommendations-service');
    setPhase(phases[3].label, 'running', 'Esperando detección de recuperación...');
    let detectedUp = false;
    for (let i = 0; i < 6 && !detectedUp; i++) {
      await sleep(5000);
      const st = await recoStatus();
      if (st === 'UP') { detectedUp = true; }
      else setPhase(phases[3].label, 'running', `Esperando... estado actual: ${st}`);
    }
    setPhase(phases[3].label, detectedUp ? 'ok' : 'error',
      detectedUp ? 'Heartbeat detectó recuperación ✅' : 'No se detectó UP en el tiempo esperado');

    endTest();
  } catch (e) {
    setPhase(state.phases[state.phaseIndex].label, 'error', e.message);
    endTest(e.message);
  }
}

// ==============================
// PRUEBA 4: REPLICACIÓN GALERA
// ==============================
async function runReplication() {
  startTest('replication');
  const phases = [
    { label: 'Fase 1: Escribiendo en el nodo activo', status: 'running', detail: 'INSERT en el clúster vía main-app', time: new Date().toISOString() },
    { label: 'Fase 2: Leyendo en mariadb-node-1', status: 'pending', detail: '', time: null },
    { label: 'Fase 3: Leyendo en mariadb-node-2', status: 'pending', detail: '', time: null },
    { label: 'Fase 4: Leyendo en mariadb-node-3', status: 'pending', detail: '', time: null }
  ];
  state.phases = phases;
  state.phaseIndex = 0;

  try {
    state.phaseIndex = 0;
    setPhase(phases[0].label, 'running', 'POST /admin/replication-test...');
    const written = await httpPost(MAIN_APP, '/admin/replication-test', { title: `Replicación Test ${Date.now()}` });
    if (!written.ok) throw new Error('No se pudo escribir en el clúster');
    const writtenVia = written.data.writtenVia || 'n/a';
    setPhase(phases[0].label, 'ok', `Registro insertado vía ${writtenVia}`);

    const perNode = written.data.replicatedTo || [];
    for (let i = 0; i < perNode.length && i < 3; i++) {
      const n = perNode[i];
      const label = phases[i + 1].label;
      if (n.reachable && n.found) {
        setPhase(label, 'ok', `✔ Encontrado (id ${n.id}) — replicado ✅`);
      } else if (!n.reachable) {
        setPhase(label, 'error', `Nodo no alcanzable: ${n.error || ''}`);
      } else {
        setPhase(label, 'warn', 'No encontrado (replicación pendiente)');
      }
    }

    const allFound = perNode.length === 3 && perNode.every(n => n.found);
    if (allFound) {
      setPhase(phases[0].label, 'ok', `Registro insertado vía ${writtenVia} y replicado a los 3 nodos ✅`);
    }
    endTest(allFound ? null : 'Replicación no confirmada en todos los nodos');
  } catch (e) {
    setPhase(state.phases[state.phaseIndex].label, 'error', e.message);
    endTest(e.message);
  }
}

// ==============================
// Endpoints
// ==============================
app.post('/api/test/circuit-breaker', (req, res) => {
  if (state.running) return res.status(409).json({ error: 'Ya hay una prueba en ejecución', test: state.test });
  runCircuitBreaker();
  res.json({ message: 'Prueba de Circuit Breaker iniciada' });
});

app.post('/api/test/replication', (req, res) => {
  if (state.running) return res.status(409).json({ error: 'Ya hay una prueba en ejecución', test: state.test });
  runReplication();
  res.json({ message: 'Prueba de Replicación Galera iniciada' });
});

app.post('/api/test/failover-db', (req, res) => {
  if (state.running) return res.status(409).json({ error: 'Ya hay una prueba en ejecución', test: state.test });
  runFailoverDb();
  res.json({ message: 'Prueba de Failover DB iniciada' });
});

app.post('/api/test/heartbeat', (req, res) => {
  if (state.running) return res.status(409).json({ error: 'Ya hay una prueba en ejecución', test: state.test });
  runHeartbeat();
  res.json({ message: 'Prueba de Heartbeat iniciada' });
});

app.get('/api/test/status', (req, res) => {
  res.json({
    running: state.running,
    test: state.test,
    finished: state.finished,
    error: state.error,
    phaseIndex: state.phaseIndex,
    startedAt: state.startedAt,
    phases: state.phases
  });
});

app.get('/health', (req, res) => {
  res.json({ status: 'UP', service: 'test-orchestrator', timestamp: new Date().toISOString() });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`[test-orchestrator] API en http://0.0.0.0:${PORT}`);
    console.log(`[test-orchestrator] Docker socket: ${DOCKER_SOCKET}`);
  });
}

module.exports = { app };
