/**
 * Tests de integración para los endpoints de recommendations-service
 * Valida todos los modos de fallo (normal, slow, down)
 */
const request = require('supertest');

describe('Recommendations Service API', () => {
  let app;
  let setCurrentMode;

  beforeAll(() => {
    const reco = require('../src/index');
    app = reco.app;
    setCurrentMode = reco.setCurrentMode;
    // Resetear modo a normal antes de cada suite
    setCurrentMode('normal');
  });

  beforeEach(() => {
    setCurrentMode('normal');
  });

  // ==========================================
  // GET /health
  // ==========================================
  describe('GET /health', () => {
    test('debe responder con 200 y estado UP en modo normal', async () => {
      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'UP',
        service: 'recommendations-service',
        mode: 'normal'
      });
      expect(res.body.timestamp).toBeDefined();
    });

    test('debe reflejar el modo actual en el healthcheck', async () => {
      setCurrentMode('slow');
      const resSlow = await request(app).get('/health');
      expect(resSlow.body.mode).toBe('slow');

      setCurrentMode('down');
      const resDown = await request(app).get('/health');
      expect(resDown.body.mode).toBe('down');
    });
  });

  // ==========================================
  // GET /recommendations
  // ==========================================
  describe('GET /recommendations', () => {
    test('debe retornar 10 recomendaciones en modo normal', async () => {
      const res = await request(app).get('/recommendations');

      expect(res.status).toBe(200);
      expect(res.body.source).toBe('recommendations-service');
      expect(res.body.mode).toBe('normal');
      expect(res.body.recommendations).toHaveLength(10);
      expect(res.body.recommendations[0]).toMatchObject({
        id: expect.any(Number),
        title: expect.any(String),
        genre: expect.any(String),
        rating: expect.any(Number)
      });
    });

    test('debe retornar 10 recomendaciones en modo slow (con delay)', async () => {
      setCurrentMode('slow');

      const startTime = Date.now();
      const res = await request(app).get('/recommendations');
      const elapsed = Date.now() - startTime;

      expect(res.status).toBe(200);
      expect(res.body.source).toBe('recommendations-service');
      expect(res.body.mode).toBe('slow');
      expect(res.body.recommendations).toHaveLength(10);
      // Debe tardar al menos 14.5s (el delay es de 15s)
      expect(elapsed).toBeGreaterThanOrEqual(14500);
    }, 20000); // Timeout de 20s para este test

    test('debe retornar error 500 en modo down', async () => {
      setCurrentMode('down');

      const res = await request(app).get('/recommendations');

      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Service unavailable');
      expect(res.body.mode).toBe('down');
    });

    test('debe retornar siempre las mismas recomendaciones en orden consistente', async () => {
      const res1 = await request(app).get('/recommendations');
      const res2 = await request(app).get('/recommendations');

      expect(res1.body.recommendations).toEqual(res2.body.recommendations);
      expect(res1.body.recommendations[0].title).toBe('Serie A — Temporada 1');
      expect(res1.body.recommendations[9].title).toBe('Miniserie: Hechos Reales');
    });

    test('cada recomendación debe tener id, title, genre y rating', async () => {
      const res = await request(app).get('/recommendations');

      res.body.recommendations.forEach(item => {
        expect(item).toHaveProperty('id');
        expect(item).toHaveProperty('title');
        expect(item).toHaveProperty('genre');
        expect(item).toHaveProperty('rating');
      });
    });
  });

  // ==========================================
  // POST /admin/mode
  // ==========================================
  describe('POST /admin/mode', () => {
    test('debe cambiar al modo normal exitosamente', async () => {
      setCurrentMode('slow'); // Cambiar primero a slow

      const res = await request(app)
        .post('/admin/mode')
        .send({ mode: 'normal' });

      expect(res.status).toBe(200);
      expect(res.body.currentMode).toBe('normal');
      expect(res.body.previousMode).toBe('slow');
      expect(res.body.message).toContain('slow');
      expect(res.body.message).toContain('normal');
    });

    test('debe cambiar al modo slow exitosamente', async () => {
      const res = await request(app)
        .post('/admin/mode')
        .send({ mode: 'slow' });

      expect(res.status).toBe(200);
      expect(res.body.currentMode).toBe('slow');
      expect(res.body.previousMode).toBe('normal');
    });

    test('debe cambiar al modo down exitosamente', async () => {
      const res = await request(app)
        .post('/admin/mode')
        .send({ mode: 'down' });

      expect(res.status).toBe(200);
      expect(res.body.currentMode).toBe('down');
      expect(res.body.previousMode).toBe('normal');
    });

    test('debe rechazar modos inválidos con 400', async () => {
      const res = await request(app)
        .post('/admin/mode')
        .send({ mode: 'invalid' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid mode');
      expect(res.body.validModes).toEqual(['normal', 'slow', 'down']);
    });

    test('debe rechazar cuerpos vacíos con 400', async () => {
      const res = await request(app)
        .post('/admin/mode')
        .send({});

      expect(res.status).toBe(400);
    });

    test('el cambio de modo debe persistir para requests subsiguientes', async () => {
      // Cambiar a down
      await request(app)
        .post('/admin/mode')
        .send({ mode: 'down' });

      // Verificar que el modo persiste
      const recoRes = await request(app).get('/recommendations');
      expect(recoRes.status).toBe(500);
      expect(recoRes.body.mode).toBe('down');

      // Cambiar a normal
      await request(app)
        .post('/admin/mode')
        .send({ mode: 'normal' });

      // Verificar que el modo cambió
      const recoRes2 = await request(app).get('/recommendations');
      expect(recoRes2.status).toBe(200);
      expect(recoRes2.body.mode).toBe('normal');
    });
  });

  // ==========================================
  // 404 handling
  // ==========================================
  describe('404 handling', () => {
    test('debe responder 404 para rutas desconocidas', async () => {
      const res = await request(app).get('/nonexistent');
      expect(res.status).toBe(404);
    });
  });
});
