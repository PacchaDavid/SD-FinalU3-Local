// recommendationsClient.js — Cliente HTTP para llamar al recommendations-service
// Se usa con el Circuit Breaker para manejar fallos.

const http = require('http');

const RECOMMENDATIONS_HOST = process.env.RECOMMENDATIONS_HOST || 'recommendations-service';
const RECOMMENDATIONS_PORT = process.env.RECOMMENDATIONS_PORT || 3001;

/**
 * Llama al endpoint GET /recommendations del servicio de recomendaciones.
 * Devuelve una promesa que resuelve con los datos JSON o rechaza con error.
 */
function fetchRecommendations() {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();

    const req = http.get(
      `http://${RECOMMENDATIONS_HOST}:${RECOMMENDATIONS_PORT}/recommendations`,
      { timeout: 4000 }, // Timeout ligeramente mayor al del CB para que CB maneje primero
      (res) => {
        let data = '';

        res.on('data', (chunk) => {
          data += chunk;
        });

        res.on('end', () => {
          const elapsed = Date.now() - startTime;

          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              const parsed = JSON.parse(data);
              resolve({ data: parsed, elapsed });
            } catch (err) {
              reject(new Error(`Error parsing response: ${err.message}`));
            }
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data}`));
          }
        });
      }
    );

    req.on('error', (err) => {
      reject(new Error(`Network error: ${err.message}`));
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

module.exports = { fetchRecommendations };
