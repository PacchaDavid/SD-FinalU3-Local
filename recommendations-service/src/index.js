// index.js — Servicio simulado de recomendaciones con modos de fallo (normal/slow/down)
// Endpoints:
//   GET /recommendations  — devuelve recomendaciones según el modo actual
//   POST /admin/mode      — cambia el modo en caliente { "mode": "slow" }

const express = require('express');
const { createLogger } = require('./logger');

const app = express();
app.use(express.json());

const logger = createLogger('recommendations-service');

// ==============================
// Configuración
// ==============================
const PORT = process.env.RECOMMENDATIONS_PORT || 3001;

// Modo de fallo actual: 'normal' | 'slow' | 'down'
let currentMode = process.env.FAILURE_MODE || 'normal';

// Lista fija de recomendaciones simuladas
const recommendations = [
  { id: 1, title: 'Serie A — Temporada 1', genre: 'Drama', rating: 8.5 },
  { id: 2, title: 'Película X — Edición Extendida', genre: 'Acción', rating: 7.9 },
  { id: 3, title: 'Documental: El Universo', genre: 'Documental', rating: 9.1 },
  { id: 4, title: 'Serie B — Capítulo Final', genre: 'Suspenso', rating: 8.8 },
  { id: 5, title: 'Comedia en Vivo 2024', genre: 'Comedia', rating: 7.5 },
  { id: 6, title: 'Animación: Aventuras Mágicas', genre: 'Infantil', rating: 8.2 },
  { id: 7, title: 'Thriller Psicológico: La Grieta', genre: 'Thriller', rating: 8.0 },
  { id: 8, title: 'Serie C — Nueva Temporada', genre: 'Ciencia Ficción', rating: 8.9 },
  { id: 9, title: 'Película Y: El Regreso', genre: 'Aventura', rating: 7.8 },
  { id: 10, title: 'Miniserie: Hechos Reales', genre: 'Crimen', rating: 9.3 }
];

// ==============================
// Endpoints
// ==============================

// GET /recommendations — devuelve recomendaciones según el modo actual
app.get('/recommendations', async (req, res) => {
  const startTime = Date.now();

  logger.info('Request recibido', { mode: currentMode, path: req.path });

  switch (currentMode) {
    case 'normal':
      // Respuesta rápida (< 100ms)
      logger.info('Respondiendo en modo normal', { latency: Date.now() - startTime });
      return res.json({
        source: 'recommendations-service',
        mode: 'normal',
        recommendations
      });

    case 'slow':
      // Simula latencia alta (15 segundos) — saturación del servicio
      logger.warn('Modo lento activado — esperando 15s antes de responder');
      await new Promise(resolve => setTimeout(resolve, 15000));
      logger.info('Respondiendo después de latencia', { latency: Date.now() - startTime });
      return res.json({
        source: 'recommendations-service',
        mode: 'slow',
        recommendations
      });

    case 'down':
      // Simula servicio caído
      logger.error('Modo down — respondiendo con error 500');
      return res.status(500).json({
        error: 'Service unavailable',
        message: 'El servicio de recomendaciones está caído (modo down)',
        mode: 'down'
      });

    default:
      logger.error('Modo desconocido', { mode: currentMode });
      return res.status(500).json({ error: 'Unknown mode', mode: currentMode });
  }
});

// GET /health — healthcheck del servicio
app.get('/health', (req, res) => {
  res.json({
    status: 'UP',
    service: 'recommendations-service',
    mode: currentMode,
    timestamp: new Date().toISOString()
  });
});

// POST /admin/mode — cambia el modo de fallo en caliente (sin reiniciar)
app.post('/admin/mode', (req, res) => {
  const { mode } = req.body;

  if (!['normal', 'slow', 'down'].includes(mode)) {
    logger.warn('Intento de cambio a modo inválido', { requestedMode: mode });
    return res.status(400).json({
      error: 'Invalid mode',
      validModes: ['normal', 'slow', 'down']
    });
  }

  const previousMode = currentMode;
  currentMode = mode;

  logger.info('Modo cambiado exitosamente', {
    previousMode,
    newMode: mode
  });

  return res.json({
    message: `Modo cambiado de '${previousMode}' a '${mode}'`,
    previousMode,
    currentMode: mode
  });
});

// ==============================
// Inicio del servidor (solo si no estamos en modo test)
// ==============================
if (require.main === module) {
  app.listen(PORT, () => {
    logger.info('Servicio de recomendaciones iniciado', {
      port: PORT,
      mode: currentMode
    });
  });
}

module.exports = { app, recommendations, logger, getCurrentMode: () => currentMode, setCurrentMode: (mode) => { currentMode = mode; } };
