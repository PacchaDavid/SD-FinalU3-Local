// circuitBreaker.js — configuración del Circuit Breaker usando opossum
// Timeout: 3000ms — si recommendations-service no responde en 3s, se cuenta como fallo
// VolumeThreshold: 3 — con 3 fallos consecutivos se abre el circuito
// ErrorThresholdPercentage: 100 — 100% de errores en la ventana para abrir
// ResetTimeout: 15000ms — tiempo en "Open" antes de pasar a "Half-Open"
const CircuitBreaker = require('opossum');

/**
 * Crea y configura una instancia de Circuit Breaker para llamar al recommendations-service.
 * @param {Function} asyncFn — Función asíncrona que llama al recommendations-service
 * @param {Object} logger — Instancia de logger de winston
 * @returns {CircuitBreaker}
 */
function createRecommendationsBreaker(asyncFn, logger) {
  const options = {
    // Tiempo máximo de espera para la función
    timeout: parseInt(process.env.CB_TIMEOUT) || 3000,
    // Número mínimo de fallos en la ventana de tiempo para abrir el circuito
    volumeThreshold: parseInt(process.env.CB_VOLUME_THRESHOLD) || 3,
    // Porcentaje de fallos necesario para abrir el circuito (100% = todos deben fallar)
    errorThresholdPercentage: parseInt(process.env.CB_ERROR_THRESHOLD) || 100,
    // Tiempo que el circuito permanece abierto antes de probar de nuevo (Half-Open)
    resetTimeout: parseInt(process.env.CB_RESET_TIMEOUT) || 15000,
    // Ventana de tiempo para el rolling count
    rollingCountTimeout: 10000, // 10 segundos
    // Si el circuito falla, lanzamos el error para que el llamador maneje el fallback
    errorFilter: () => false, // No filtrar errores — todos cuentan
    // Habilitar cache
    cache: false
  };

  const breaker = new CircuitBreaker(asyncFn, options);

  // --- Eventos del Circuit Breaker (logging de transiciones) ---

  breaker.on('open', () => {
    logger.warn('🔴 Circuit Breaker ABRIÓ — servicio de recomendaciones no disponible', {
      state: 'open',
      timestamp: new Date().toISOString()
    });
  });

  breaker.on('halfOpen', () => {
    logger.info('🟡 Circuit Breaker en HALF-OPEN — probando servicio nuevamente', {
      state: 'halfOpen',
      timestamp: new Date().toISOString()
    });
  });

  breaker.on('close', () => {
    logger.info('🟢 Circuit Breaker CERRÓ — servicio de recomendaciones restaurado', {
      state: 'closed',
      timestamp: new Date().toISOString()
    });
  });

  breaker.on('fallback', () => {
    logger.warn('⚡ Usando FALLBACK del Circuit Breaker', {
      state: breaker.status.worstCircuitState,
      timestamp: new Date().toISOString()
    });
  });

  breaker.on('success', () => {
    logger.debug('✅ Llamada exitosa al servicio de recomendaciones');
  });

  breaker.on('failure', (err) => {
    logger.error('❌ Llamada fallida al servicio de recomendaciones', {
      error: err.message,
      state: breaker.status.worstCircuitState
    });
  });

  breaker.on('reject', () => {
    logger.warn('🚫 Llamada RECHAZADA — circuito abierto', {
      state: 'open',
      timestamp: new Date().toISOString()
    });
  });

  logger.info('Circuit Breaker inicializado', {
    timeout: options.timeout,
    volumeThreshold: options.volumeThreshold,
    errorThresholdPercentage: options.errorThresholdPercentage,
    resetTimeout: options.resetTimeout,
    rollingCountTimeout: options.rollingCountTimeout
  });

  return breaker;
}

module.exports = { createRecommendationsBreaker };
