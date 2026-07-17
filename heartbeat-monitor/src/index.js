// index.js — Monitor de heartbeat
// Cada 5 segundos verifica el estado de: main-app, recommendations-service, y nodos MariaDB.
// Expone GET /status con el estado de todos los servicios monitoreados.

const express = require('express');
const http = require('http');
const { createLogger } = require('./logger.js');

const app = express();
app.use(express.json());

const logger = createLogger('heartbeat-monitor');

// ==============================
// Configuración
// ==============================
const PORT = process.env.HEARTBEAT_PORT || 3002;
const HEARTBEAT_INTERVAL = parseInt(process.env.HEARTBEAT_INTERVAL) || 5000; // 5 segundos
const MAX_FAILURES = 2; // 2 fallos consecutivos = DOWN

// ==============================
// Servicios monitoreados
// ==============================

// Cada entrada tiene: name, host, port, healthPath, type
const MONITORED_SERVICES = [
  {
    name: 'main-app',
    host: process.env.MAIN_APP_HOST || 'main-app',
    port: parseInt(process.env.MAIN_APP_PORT) || 3000,
    healthPath: '/health',
    type: 'http'
  },
  {
    name: 'recommendations-service',
    host: process.env.RECOMMENDATIONS_HOST || 'recommendations-service',
    port: parseInt(process.env.RECOMMENDATIONS_PORT) || 3001,
    healthPath: '/health',
    type: 'http'
  },
  {
    name: 'mariadb-node-1',
    host: process.env.MARIADB_NODE1_HOST || 'mariadb-node-1',
    port: 3306,
    healthPath: '',
    type: 'tcp'
  },
  {
    name: 'mariadb-node-2',
    host: process.env.MARIADB_NODE2_HOST || 'mariadb-node-2',
    port: 3306,
    healthPath: '',
    type: 'tcp'
  },
  {
    name: 'mariadb-node-3',
    host: process.env.MARIADB_NODE3_HOST || 'mariadb-node-3',
    port: 3306,
    healthPath: '',
    type: 'tcp'
  }
];

// ==============================
// Estado de los servicios
// ==============================

/**
 * @typedef {Object} ServiceStatus
 * @property {string} name — Nombre del servicio
 * @property {string} status — 'UP' | 'DOWN'
 * @property {number} lastSeen — Timestamp de última vez que respondió
 * @property {number} latency — Última latencia conocida en ms
 * @property {number} consecutiveFailures — Fallos consecutivos actuales
 * @property {number} uptime — Tiempo desde que está UP (ms)
 * @property {boolean} wasDownBefore — Si había estado DOWN anteriormente
 */

/** @type {Object<string, ServiceStatus>} */
const serviceStatuses = {};

for (const svc of MONITORED_SERVICES) {
  serviceStatuses[svc.name] = {
    name: svc.name,
    status: 'UNKNOWN',
    lastSeen: 0,
    latency: 0,
    consecutiveFailures: 0,
    lastDowntimeStart: 0,
    wasDownBefore: false
  };
}

// ==============================
// Funciones de verificación
// ==============================

/**
 * Verifica un servicio HTTP mediante GET a su health endpoint.
 * @param {Object} service — Configuración del servicio
 * @returns {Promise<{alive: boolean, latency: number}>}
 */
function checkHTTPService(service) {
  return new Promise((resolve) => {
    const startTime = Date.now();

    const req = http.get(
      `http://${service.host}:${service.port}${service.healthPath}`,
      { timeout: 3000 },
      (res) => {
        const latency = Date.now() - startTime;
        // Consumir la respuesta para liberar memoria
        res.resume();
        resolve({ alive: res.statusCode >= 200 && res.statusCode < 500, latency });
      }
    );

    req.on('error', () => {
      resolve({ alive: false, latency: Date.now() - startTime });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ alive: false, latency: Date.now() - startTime });
    });
  });
}

/**
 * Verifica un servicio TCP (MariaDB) mediante conexión de socket.
 * @param {Object} service — Configuración del servicio
 * @returns {Promise<{alive: boolean, latency: number}>}
 */
function checkTCPService(service) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const net = require('net');

    const socket = new net.Socket();
    socket.setTimeout(3000);

    socket.on('connect', () => {
      const latency = Date.now() - startTime;
      socket.destroy();
      resolve({ alive: true, latency });
    });

    socket.on('error', () => {
      socket.destroy();
      resolve({ alive: false, latency: Date.now() - startTime });
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve({ alive: false, latency: Date.now() - startTime });
    });

    socket.connect(service.port, service.host);
  });
}

/**
 * Verifica todos los servicios y actualiza el estado.
 */
async function checkAllServices() {
  logger.info('Iniciando ronda de verificación de servicios');

  for (const svc of MONITORED_SERVICES) {
    try {
      const checkFn = svc.type === 'tcp' ? checkTCPService : checkHTTPService;
      const result = await checkFn(svc);
      const status = serviceStatuses[svc.name];

      status.latency = result.latency;

      if (result.alive) {
        if (status.consecutiveFailures >= MAX_FAILURES) {
          // Estaba DOWN, ahora UP
          logger.info(`Servicio ${svc.name} ha RECUPERADO`, {
            service: svc.name,
            previousStatus: 'DOWN',
            newStatus: 'UP',
            latency: result.latency,
            downtimeDuration: status.lastSeen > 0 ? Date.now() - status.lastSeen : 0
          });
        }

        status.status = 'UP';
        status.lastSeen = Date.now();
        status.consecutiveFailures = 0;
        status.wasDownBefore = false;
      } else {
        status.consecutiveFailures++;

        if (status.consecutiveFailures >= MAX_FAILURES) {
          // Solo marcar DOWN si alcanzó el umbral
          if (status.status !== 'DOWN') {
            logger.warn(`Servicio ${svc.name} marcado como DOWN`, {
              service: svc.name,
              consecutiveFailures: status.consecutiveFailures,
              maxFailures: MAX_FAILURES
            });
            status.lastDowntimeStart = Date.now();
            status.wasDownBefore = true;
          }
          status.status = 'DOWN';
        } else {
          // Fallo aún no crítico
          logger.warn(`Servicio ${svc.name} no respondió (intento ${status.consecutiveFailures}/${MAX_FAILURES})`, {
            service: svc.name,
            attempt: status.consecutiveFailures,
            maxFailures: MAX_FAILURES
          });
        }
      }
    } catch (err) {
      logger.error(`Error verificando servicio ${svc.name}`, {
        service: svc.name,
        error: err.message
      });
    }
  }

  logger.info('Ronda de verificación completada', {
    services: MONITORED_SERVICES.map(s => ({
      name: s.name,
      status: serviceStatuses[s.name].status,
      latency: serviceStatuses[s.name].latency
    }))
  });
}

// ==============================
// Endpoints
// ==============================

// GET /status — Estado actual de todos los servicios monitoreados
app.get('/status', (req, res) => {
  const now = Date.now();
  const statusReport = MONITORED_SERVICES.map(svc => {
    const st = serviceStatuses[svc.name];
    return {
      name: svc.name,
      type: svc.type,
      status: st.status,
      lastSeen: st.lastSeen > 0 ? new Date(st.lastSeen).toISOString() : null,
      lastSeenAgo: st.lastSeen > 0 ? `${Math.round((now - st.lastSeen) / 1000)}s ago` : 'N/A',
      latency: st.latency > 0 ? `${st.latency}ms` : 'N/A',
      consecutiveFailures: st.consecutiveFailures
    };
  });

  res.json({
    timestamp: new Date().toISOString(),
    services: statusReport
  });
});

// GET /health — Healthcheck del propio heartbeat-monitor
app.get('/health', (req, res) => {
  res.json({
    status: 'UP',
    service: 'heartbeat-monitor',
    interval: `${HEARTBEAT_INTERVAL}ms`,
    monitoredServices: MONITORED_SERVICES.length,
    timestamp: new Date().toISOString()
  });
});

// ==============================
// Inicio del heartbeat
// ==============================

// Ejecutar primera verificación inmediatamente
setTimeout(() => {
  checkAllServices();
}, 1000);

// Verificar cada HEARTBEAT_INTERVAL milisegundos
setInterval(checkAllServices, HEARTBEAT_INTERVAL);

// Iniciar servidor
app.listen(PORT, () => {
  logger.info('Heartbeat monitor iniciado', {
    port: PORT,
    interval: `${HEARTBEAT_INTERVAL}ms`,
    monitoredServices: MONITORED_SERVICES.map(s => s.name)
  });
});
