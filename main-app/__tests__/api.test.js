/**
 * Tests de integración para los endpoints de main-app
 */
const request = require('supertest');
const CircuitBreaker = require('opossum');

// Mocks
jest.mock('../src/db', () => ({
  getStatus: jest.fn(),
  closePool: jest.fn()
}));

const db = require('../src/db');

// Mock del recommendations client
jest.mock('../src/recommendationsClient', () => ({
  fetchRecommendations: jest.fn()
}));

const { fetchRecommendations } = require('../src/recommendationsClient');

describe('Main App API', () => {
  let app;

  beforeAll(async () => {
    // Configurar mock de DB antes de importar la app
    db.getStatus.mockResolvedValue({ connected: true, node: 'mariadb-node-1:3306' });
    db.closePool.mockResolvedValue();

    // Configurar fetchRecommendations mock
    fetchRecommendations.mockResolvedValue({
      data: {
        source: 'recommendations-service',
        recommendations: [{ id: 1, title: 'Test' }]
      },
      elapsed: 50
    });

    // Importar la app (después de los mocks)
    const mainApp = require('../src/index');
    app = mainApp.app;
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('GET /health', () => {
    test('debe responder con 200 y estado UP', async () => {
      db.getStatus.mockResolvedValue({ connected: true, node: 'mariadb-node-1:3306' });

      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'UP',
        service: 'main-app',
        circuitBreaker: expect.objectContaining({
          state: expect.any(String)
        }),
        database: expect.objectContaining({
          connected: true,
          node: 'mariadb-node-1:3306'
        })
      });
      expect(res.body.uptime).toBeDefined();
      expect(res.body.timestamp).toBeDefined();
    });

    test('debe reportar DEGRADED cuando la BD no está conectada', async () => {
      db.getStatus.mockResolvedValue({ connected: false, node: null, error: 'Connection refused' });

      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('DEGRADED');
      expect(res.body.database.connected).toBe(false);
    });

    test('debe incluir el estado del Circuit Breaker', async () => {
      db.getStatus.mockResolvedValue({ connected: true, node: 'mariadb-node-1:3306' });

      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('circuitBreaker.state');
      expect(res.body).toHaveProperty('circuitBreaker.stats');
    });
  });

  describe('GET /home', () => {
    test('debe retornar recomendaciones cuando el servicio responde', async () => {
      fetchRecommendations.mockResolvedValue({
        data: {
          source: 'recommendations-service',
          recommendations: [{ id: 1, title: 'Serie Test' }]
        },
        elapsed: 50
      });

      const res = await request(app).get('/home');

      expect(res.status).toBe(200);
      expect(res.body.source).toBe('recommendations-service');
      expect(res.body.recommendations).toEqual([{ id: 1, title: 'Serie Test' }]);
      expect(res.body.responseTimeMs).toBeDefined();
      expect(res.body.circuitState).toBeDefined();
    });

    test('debe retornar fallback cuando el servicio falla', async () => {
      // Hacer que el CB falle varias veces para abrir el circuito
      fetchRecommendations.mockRejectedValue(new Error('Service unavailable'));

      // Hacer varios requests hasta que el circuito se abra
      for (let i = 0; i < 5; i++) {
        await request(app).get('/home');
      }

      // Ahora el circuito debería estar abierto, el fallback debe responder
      const res = await request(app).get('/home');

      expect(res.status).toBe(200);
      expect(res.body.source).toBe('fallback');
      expect(res.body.recommendations.length).toBe(10);
      expect(res.body.recommendations[0]).toContain('Top 10 General');
      expect(res.body.responseTimeMs).toBeDefined();
    });
  });

  describe('POST /admin/cb/reset', () => {
    test('debe reiniciar el Circuit Breaker', async () => {
      const res = await request(app).post('/admin/cb/reset');

      expect(res.status).toBe(200);
      expect(res.body.message).toContain('reseteado');

      // Verificar que el CB está cerrado de nuevo
      const healthRes = await request(app).get('/health');
      expect(healthRes.body.circuitBreaker.state).toBe('closed');
    });
  });

  describe('404 handling', () => {
    test('debe responder 404 para rutas desconocidas', async () => {
      const res = await request(app).get('/nonexistent');
      expect(res.status).toBe(404);
    });
  });
});
