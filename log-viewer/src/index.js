// index.js — Visor centralizado de logs
// Lee los archivos JSON del volumen compartido /app/logs/ y los expone via HTTP
// Endpoints:
//   GET /logs          — Últimos N logs combinados de todos los servicios
//   GET /logs/:service — Logs de un servicio específico
//   GET /              — Página HTML simple con los logs en tiempo real (auto-refresh)

const express = require('express');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { createLogger } = require('./logger.js');

const app = express();
const logger = createLogger('log-viewer');

const PORT = process.env.LOG_VIEWER_PORT || 3003;
const LOGS_DIR = '/app/logs';
const MAX_LINES = 100; // Máximo de líneas a devolver por servicio

// Servicios que generan logs
const LOG_SERVICES = [
  'main-app',
  'recommendations-service',
  'heartbeat-monitor',
  'log-viewer'
];

/**
 * Lee las últimas N líneas de un archivo de logs.
 * @param {string} filePath — Ruta al archivo de logs
 * @param {number} maxLines — Máximo de líneas a leer
 * @returns {Promise<Array<Object>>} — Array de objetos JSON parseados
 */
function readLogFile(filePath, maxLines = MAX_LINES) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(filePath)) {
      return resolve([]);
    }

    const entries = [];

    const rl = readline.createInterface({
      input: fs.createReadStream(filePath),
      crlfDelay: Infinity
    });

    rl.on('line', (line) => {
      try {
        const parsed = JSON.parse(line);
        entries.push(parsed);
      } catch (err) {
        // Línea no es JSON válido, ignorar
      }
    });

    rl.on('close', () => {
      // Devolver las últimas N entradas
      resolve(entries.slice(-maxLines));
    });

    rl.on('error', (err) => {
      reject(err);
    });
  });
}

/**
 * Agrupa logs por servicio y los ordena por timestamp descendente.
 * @param {number} linesPerService — Líneas por servicio
 * @returns {Promise<Object>} — { combined: Array, byService: Object }
 */
async function getAllLogs(linesPerService = MAX_LINES) {
  const byService = {};

  for (const svc of LOG_SERVICES) {
    const filePath = path.join(LOGS_DIR, `${svc}.log`);
    try {
      byService[svc] = await readLogFile(filePath, linesPerService);
    } catch (err) {
      byService[svc] = [];
      logger.error(`Error leyendo logs de ${svc}`, { error: err.message });
    }
  }

  // Combinar todos los logs ordenados por timestamp (más recientes primero)
  const combined = [];
  for (const svc of LOG_SERVICES) {
    for (const entry of byService[svc]) {
      combined.push(entry);
    }
  }

  combined.sort((a, b) => {
    const ta = a.timestamp || '';
    const tb = b.timestamp || '';
    return tb.localeCompare(ta); // Más recientes primero
  });

  return { combined: combined.slice(0, linesPerService * 2), byService };
}

// ==============================
// Endpoints
// ==============================

// GET / — Interfaz HTML simple con auto-refresh
app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Log Viewer — Sistema Distribuido</title>
      <meta charset="utf-8">
      <meta http-equiv="refresh" content="5">
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
          font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
          background: #1a1a2e;
          color: #e0e0e0;
          padding: 20px;
        }
        h1 {
          color: #00d4aa;
          font-size: 24px;
          margin-bottom: 20px;
          border-bottom: 2px solid #00d4aa;
          padding-bottom: 10px;
        }
        .filters { margin-bottom: 20px; }
        .filters button {
          background: #16213e;
          color: #e0e0e0;
          border: 1px solid #0f3460;
          padding: 6px 14px;
          margin-right: 6px;
          cursor: pointer;
          border-radius: 4px;
          font-family: inherit;
          font-size: 12px;
        }
        .filters button.active { background: #00d4aa; color: #1a1a2e; border-color: #00d4aa; }
        .filters button:hover { background: #0f3460; }
        .log-entry {
          padding: 8px 12px;
          margin-bottom: 4px;
          border-radius: 4px;
          font-size: 12px;
          line-height: 1.5;
          word-break: break-all;
        }
        .log-entry:hover { background: rgba(255,255,255,0.05); }
        .log-error { background: rgba(255, 0, 0, 0.1); border-left: 3px solid #ff4444; }
        .log-warn { background: rgba(255, 165, 0, 0.1); border-left: 3px solid #ffa500; }
        .log-info { background: rgba(0, 212, 170, 0.05); border-left: 3px solid #00d4aa; }
        .log-debug { background: rgba(100, 149, 237, 0.05); border-left: 3px solid #6495ed; }
        .service-tag {
          display: inline-block;
          padding: 2px 8px;
          border-radius: 3px;
          font-size: 10px;
          font-weight: bold;
          margin-right: 8px;
        }
        .service-main-app { background: #00d4aa; color: #1a1a2e; }
        .service-recommendations-service { background: #ffa500; color: #1a1a2e; }
        .service-heartbeat-monitor { background: #6495ed; color: #1a1a2e; }
        .service-log-viewer { background: #888; color: #1a1a2e; }
        .timestamp { color: #888; margin-right: 10px; }
        .level { font-weight: bold; margin-right: 10px; }
        .level-ERROR { color: #ff4444; }
        .level-WARN { color: #ffa500; }
        .level-INFO { color: #00d4aa; }
        .level-DEBUG { color: #6495ed; }
        .meta { color: #666; font-style: italic; margin-left: 10px; }
        .footer { margin-top: 20px; color: #666; font-size: 11px; text-align: center; }
      </style>
    </head>
    <body>
      <h1>📋 Log Viewer — Sistema Distribuido</h1>
      <p style="margin-bottom: 20px; color: #888; font-size: 13px;">
        Auto-refresh cada 5 segundos &middot;
        <span id="timestamp"></span>
      </p>
      <div id="logs">Cargando logs...</div>
      <div class="footer">
        Logs centralizados del proyecto Circuit Breaker + MariaDB Galera + Heartbeat
      </div>
      <script>
        async function fetchLogs() {
          try {
            const res = await fetch('/api/logs?lines=50');
            const data = await res.json();
            const container = document.getElementById('logs');
            const ts = document.getElementById('timestamp');
            ts.textContent = 'Última actualización: ' + new Date().toLocaleTimeString();

            let html = '';
            for (const entry of data.combined) {
              const level = (entry.level || 'INFO').toUpperCase();
              const service = entry.service || 'unknown';
              const message = entry.message || '';
              const timestamp = entry.timestamp || '';

              html += '<div class="log-entry log-' + level.toLowerCase() + '">';
              html += '<span class="service-tag service-' + service + '">' + service + '</span>';
              html += '<span class="timestamp">' + timestamp + '</span>';
              html += '<span class="level level-' + level + '">[' + level + ']</span>';
              html += '<span class="message">' + escapeHtml(message) + '</span>';

              // Mostrar metadata relevante                const metaKeys = Object.keys(entry).filter(k => !['level','service','message','timestamp','stack'].includes(k));
              if (metaKeys.length > 0) {
                const meta = {};
                for (const k of metaKeys) meta[k] = entry[k];
                html += '<span class="meta">' + escapeHtml(JSON.stringify(meta)) + '</span>';
              }

              if (entry.stack) {
                html += '<br><span style="color:#ff4444;font-size:11px;">' + escapeHtml(entry.stack) + '</span>';
              }

              html += '</div>';
            }
            container.innerHTML = html;
          } catch (err) {
            document.getElementById('logs').innerHTML = '<div class="log-entry log-error">Error cargando logs: ' + err.message + '</div>';
          }
        }

        function escapeHtml(text) {
          const div = document.createElement('div');
          div.textContent = text;
          return div.innerHTML;
        }

        fetchLogs();
        setInterval(fetchLogs, 5000);
      </script>
    </body>
    </html>
  `);
});

// GET /api/logs — Logs combinados (JSON)
app.get('/api/logs', async (req, res) => {
  const lines = parseInt(req.query.lines) || MAX_LINES;
  try {
    const logs = await getAllLogs(lines);
    res.json(logs);
  } catch (err) {
    logger.error('Error obteniendo logs', { error: err.message });
    res.status(500).json({ error: 'Error reading logs', message: err.message });
  }
});

// GET /api/logs/:service — Logs de un servicio específico
app.get('/api/logs/:service', async (req, res) => {
  const { service } = req.params;

  if (!LOG_SERVICES.includes(service)) {
    return res.status(404).json({
      error: 'Servicio no encontrado',
      validServices: LOG_SERVICES
    });
  }

  const lines = parseInt(req.query.lines) || MAX_LINES;
  const filePath = path.join(LOGS_DIR, `${service}.log`);

  try {
    const entries = await readLogFile(filePath, lines);
    res.json({ service, entries });
  } catch (err) {
    res.status(500).json({ error: 'Error reading log file', message: err.message });
  }
});

// GET /health — Healthcheck
app.get('/health', (req, res) => {
  res.json({
    status: 'UP',
    service: 'log-viewer',
    timestamp: new Date().toISOString()
  });
});

// ==============================
// Inicio del servidor (solo si no estamos en modo test)
// ==============================
if (require.main === module) {
  app.listen(PORT, () => {
    logger.info('Log-viewer iniciado', {
      port: PORT,
      logsDirectory: LOGS_DIR,
      monitoredServices: LOG_SERVICES
    });
  });
}

module.exports = { app, readLogFile, getAllLogs, LOG_SERVICES, LOGS_DIR, MAX_LINES };
