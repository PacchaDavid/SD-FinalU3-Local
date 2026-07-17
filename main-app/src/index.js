// index.js — API principal con Circuit Breaker + conexión MariaDB + Health endpoint
// Endpoints:
//   GET /home     — obtiene recomendaciones a través del Circuit Breaker
//   GET /health   — reporta estado del CB, MariaDB y uptime

const express = require('express');
const { createLogger } = require('./logger.js');
const { createRecommendationsBreaker } = require('./circuitBreaker.js');
const { fetchRecommendations } = require('./recommendationsClient.js');
const db = require('./db.js');
const { NODES, DB_CONFIG } = require('./db.js');
const getConnectedNode = db.getConnectedNode;

const app = express();
app.use(express.json());

const logger = createLogger('main-app');

// ==============================
// Configuración
// ==============================
const PORT = process.env.MAIN_APP_PORT || 3000;
const startTime = Date.now();

// ==============================
// Circuit Breaker
// ==============================
const breaker = createRecommendationsBreaker(fetchRecommendations, logger);

// Helper para obtener el estado del CB (con fallback a 'closed' si está recién inicializado)
const getCircuitState = () => breaker.status.worstCircuitState || 'closed';

// --- Fallback del Circuit Breaker ---
// Cuando el circuito está abierto o la llamada falla, se devuelve este fallback.
const fallbackRecommendations = [
  'Top 10 General 1 — Lo más visto del mes',
  'Top 10 General 2 — Series recomendadas',
  'Top 10 General 3 — Estrenos exclusivos',
  'Top 10 General 4 — Más populares hoy',
  'Top 10 General 5 — Tendencias semanales',
  'Top 10 General 6 — Clásicos imperdibles',
  'Top 10 General 7 — Favoritos de la comunidad',
  'Top 10 General 8 — Nuevos lanzamientos',
  'Top 10 General 9 — Contenido original',
  'Top 10 General 10 — Recomendados para ti'
];

breaker.fallback(() => {
  logger.info('Devolviendo fallback — Top 10 General');
  return { data: { source: 'fallback', recommendations: [] }, elapsed: 0 };
});

// ==============================
// Endpoints
// ==============================

// GET /home — Obtiene recomendaciones a través del Circuit Breaker
app.get('/home', async (req, res) => {
  const requestStart = Date.now();

  try {
    const result = await breaker.fire();

    logger.info('Respuesta exitosa', {
      source: result.data.source,
      elapsed: result.elapsed,
      totalTime: Date.now() - requestStart
    });

    // Si es fallback, devolvemos la estructura fija
    if (result.data.source === 'fallback') {
      return res.json({
        source: 'fallback',
        circuitState: getCircuitState(),
        recommendations: fallbackRecommendations,
        responseTimeMs: Date.now() - requestStart
      });
    }

    // Respuesta normal del recommendations-service
    return res.json({
      source: 'recommendations-service',
      circuitState: getCircuitState(),
      recommendations: result.data.recommendations,
      responseTimeMs: Date.now() - requestStart
    });
  } catch (err) {
    // Si todo falla (incluyendo fallback), responder con datos locales
    logger.error('Error crítico en Circuit Breaker', { error: err.message });

    return res.json({
      source: 'fallback',
      circuitState: getCircuitState(),
      recommendations: fallbackRecommendations,
      responseTimeMs: Date.now() - requestStart
    });
  }
});

// GET /health — Estado completo del sistema
app.get('/health', async (req, res) => {
  const cbState = getCircuitState();
  const dbStatus = await db.getStatus(logger);
  const uptimeSeconds = Math.floor((Date.now() - startTime) / 1000);

  const health = {
    status: dbStatus.connected ? 'UP' : 'DEGRADED',
    service: 'main-app',
    timestamp: new Date().toISOString(),
    uptime: `${uptimeSeconds}s`,
    circuitBreaker: {
      state: cbState,
      stats: breaker.stats
    },
    database: dbStatus
  };

  logger.info('Healthcheck consultado', {
    circuitState: cbState,
    dbConnected: dbStatus.connected
  });

  res.json(health);
});

// POST /admin/cb/reset — Reinicia manualmente el Circuit Breaker (para testing)
app.post('/admin/cb/reset', (req, res) => {
  breaker.close();
  logger.info('Circuit Breaker reiniciado manualmente');
  res.json({ message: 'Circuit Breaker reseteado a estado cerrado' });
});

// ==============================
// POST /admin/replication-test — Evidencia la replicación Galera
// Escribe una fila en el nodo conectado y la lee directamente de los 3 nodos
// para demostrar que el dato se replicó de forma síncrona (multi-maestro).
// ==============================
app.post('/admin/replication-test', async (req, res) => {
  const mysql = require('mysql2/promise');
  const marker = `repl-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const title = (req.body && req.body.title) || `Replicación Test ${marker}`;

  const nodeConfigs = NODES.map(n => ({ ...DB_CONFIG, host: n.host, port: n.port }));

  async function readFromNode(cfg) {
    const pool = mysql.createPool(cfg);
    try {
      const [rows] = await pool.query(
        'SELECT id, title, created_at FROM recommendations_cache WHERE title = ? ORDER BY id DESC LIMIT 1',
        [title]
      );
      return rows.length ? { found: true, row: rows[0] } : { found: false };
    } finally {
      await pool.end();
    }
  }

  try {
    // 1. Escribir en el nodo conectado vía pool del clúster
    await db.query(
      'INSERT INTO recommendations_cache (title, genre, rating) VALUES (?, ?, ?)',
      [title, 'Replicación', 9.9],
      logger
    );
    logger.info('Registro de prueba insertado para evidencia de replicación', { title, marker });

    // 2. Leer directamente de cada nodo
    const perNode = [];
    for (let i = 0; i < nodeConfigs.length; i++) {
      try {
        const r = await readFromNode(nodeConfigs[i]);
        perNode.push({
          node: `${NODES[i].host}:${NODES[i].port}`,
          reachable: true,
          found: r.found,
          id: r.row ? r.row.id : null
        });
      } catch (e) {
        perNode.push({
          node: `${NODES[i].host}:${NODES[i].port}`,
          reachable: false,
          found: false,
          error: e.message
        });
      }
    }

    const allFound = perNode.every(n => n.found);
    res.json({
      message: allFound
        ? 'Replicación exitosa: el registro aparece en los 3 nodos'
        : 'Replicación parcial o nodo no alcanzable',
      marker,
      title,
      writtenVia: getConnectedNode(),
      replicatedTo: perNode,
      success: allFound
    });
  } catch (err) {
    logger.error('Error en prueba de replicación', { error: err.message });
    res.status(500).json({ error: 'Replication test failed', message: err.message });
  }
});

// ==============================
// Inicio del servidor (solo si no estamos en modo test)
// ==============================
if (require.main === module) {
  app.listen(PORT, () => {
    logger.info('Main-app iniciado', {
      port: PORT,
      cbTimeout: process.env.CB_TIMEOUT || 3000,
      cbResetTimeout: process.env.CB_RESET_TIMEOUT || 15000
    });
  });
}

module.exports = { app, breaker, fallbackRecommendations, logger, startTime };
