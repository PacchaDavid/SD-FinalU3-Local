// logger.js — Logging centralizado con winston (JSON a stdout + archivo)
// Cada servicio importa este módulo con su nombre para logs identificables.
// El directorio de logs se configura via LOG_DIR (default: /app/logs).
const winston = require('winston');
const path = require('path');
const fs = require('fs');

const LOG_DIR = process.env.LOG_DIR || '/app/logs';

// Crear directorio de logs si no existe (silent fail si no hay permisos, para tests)
try {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
} catch (err) {
  // En entornos de test puede no haber permisos, ignorar
  console.warn(`[logger] No se pudo crear el directorio de logs: ${LOG_DIR} — ${err.message}`);
}

/**
 * Crea un logger configurado para el servicio dado.
 * @param {string} serviceName — Nombre del servicio (ej: 'main-app', 'recommendations-service')
 * @returns {winston.Logger}
 */
function createLogger(serviceName) {
  // Configurar transports base (siempre console)
  const transports = [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, service, ...meta }) => {
          const metaStr = Object.keys(meta).length ? JSON.stringify(meta) : '';
          return `${timestamp} [${service}] ${level}: ${message} ${metaStr}`;
        })
      )
    })
  ];

  // Agregar file transport solo si el directorio es accesible
  try {
    if (fs.existsSync(LOG_DIR)) {
      transports.push(
        new winston.transports.File({
          filename: path.join(LOG_DIR, `${serviceName}.log`),
          format: winston.format.json()
        })
      );
    }
  } catch (err) {
    console.warn(`[logger] No se pudo crear file transport: ${err.message}`);
  }

  return winston.createLogger({
    level: 'info',
    format: winston.format.combine(
      winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
      winston.format.errors({ stack: true }),
      winston.format.json()
    ),
    defaultMeta: { service: serviceName },
    transports
  });
}

module.exports = { createLogger };
