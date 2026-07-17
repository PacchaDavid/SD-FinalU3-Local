/**
 * Tests para log-viewer — Visor centralizado de logs
 *
 * El log-viewer lee archivos JSON del volumen compartido /app/logs/
 * y los expone via HTTP.
 *
 * NOTA: Los tests mockean fs y readline para no depender de archivos reales.
 * Cada llamada a readline.createInterface debe devolver un EventEmitter FRESCO
 * porque getAllLogs llama a readLogFile para 4 servicios distintos.
 */

const fs = require('fs');
const EventEmitter = require('events');
const readline = require('readline');

// Mockear readline antes de importar el módulo
jest.mock('readline', () => ({
  createInterface: jest.fn()
}));

describe('Log Viewer API', () => {
  let app;
  let readLogFile;
  let getAllLogs;

  beforeAll(() => {
    process.env.LOG_DIR = '/tmp';
    process.env.LOG_VIEWER_PORT = '3099';

    const logViewer = require('../src/index');
    app = logViewer.app;
    readLogFile = logViewer.readLogFile;
    getAllLogs = logViewer.getAllLogs;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    readline.createInterface.mockReset();
  });

  // Helper: crea un EventEmitter que emite líneas JSON y luego close
  function createMockReadline(lines = [], delayClose = true) {
    const emitter = new EventEmitter();
    // Emitir close en el próximo tick (para permitir que readLogFile registre listeners)
    process.nextTick(() => {
      for (const line of lines) {
        emitter.emit('line', typeof line === 'string' ? line : JSON.stringify(line));
      }
      if (delayClose) {
        emitter.emit('close');
      }
    });
    return emitter;
  }

  // ==========================================
  // readLogFile (función interna)
  // ==========================================
  describe('readLogFile (función interna)', () => {
    test('debe retornar array vacío si el archivo no existe', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(false);

      const result = await readLogFile('/nonexistent/log.json');
      expect(result).toEqual([]);
    });

    test('debe parsear líneas JSON correctamente', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      const logLines = [
        '{"timestamp":"2024-01-01","level":"info","message":"test1","service":"main-app"}',
        '{"timestamp":"2024-01-02","level":"error","message":"test2","service":"main-app"}'
      ];

      readline.createInterface.mockReturnValue(createMockReadline(logLines));

      const result = await readLogFile('/some/log.json', 100);

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        timestamp: '2024-01-01',
        level: 'info',
        message: 'test1',
        service: 'main-app'
      });
      expect(result[1]).toEqual({
        timestamp: '2024-01-02',
        level: 'error',
        message: 'test2',
        service: 'main-app'
      });
    });

    test('debe ignorar líneas que no son JSON válido', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      readline.createInterface.mockReturnValue(createMockReadline(['not json', 'also not json']));

      const result = await readLogFile('/some/log.json', 100);
      expect(result).toEqual([]);
    });

    test('debe retornar solo las últimas N líneas', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      const lines = [];
      for (let i = 0; i < 5; i++) {
        lines.push({ id: i, timestamp: `2024-01-0${i + 1}` });
      }
      readline.createInterface.mockReturnValue(createMockReadline(lines));

      const result = await readLogFile('/some/log.json', 2);

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe(3);
      expect(result[1].id).toBe(4);
    });

    test('debe rechazar si hay error de lectura', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      const emitter = new EventEmitter();
      readline.createInterface.mockReturnValue(emitter);

      const resultPromise = readLogFile('/some/log.json', 100);
      process.nextTick(() => emitter.emit('error', new Error('File read error')));

      await expect(resultPromise).rejects.toThrow('File read error');
    });
  });

  // ==========================================
  // getAllLogs
  // ==========================================
  describe('getAllLogs', () => {
    test('debe combinar logs de todos los servicios y ordenarlos por timestamp descendente', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      // Cada servicio recibe un EventEmitter fresco con sus propios datos
      const serviceLogs = {
        'main-app': [{ timestamp: '2024-01-03', service: 'main-app', level: 'info', message: 'third' }],
        'recommendations-service': [{ timestamp: '2024-01-01', service: 'recommendations-service', level: 'info', message: 'first' }],
        'heartbeat-monitor': [{ timestamp: '2024-01-02', service: 'heartbeat-monitor', level: 'info', message: 'second' }],
        'log-viewer': []
      };

      readline.createInterface.mockImplementation(() => {
        // Determinar qué servicio está pidiendo según cuántas veces se llamó
        const callIndex = readline.createInterface.mock.calls.length - 1;
        const services = Object.keys(serviceLogs);
        const svc = services[callIndex] || services[0];
        return createMockReadline(serviceLogs[svc] || []);
      });

      const result = await getAllLogs(100);

      expect(result).toHaveProperty('combined');
      expect(result).toHaveProperty('byService');

      // Verificar orden descendente por timestamp
      expect(result.combined[0].timestamp).toBe('2024-01-03');
      expect(result.combined[1].timestamp).toBe('2024-01-02');
      expect(result.combined[2].timestamp).toBe('2024-01-01');

      // Verificar que byService contiene los servicios correctos
      expect(result.byService).toHaveProperty('main-app');
      expect(result.byService).toHaveProperty('recommendations-service');
      expect(result.byService).toHaveProperty('heartbeat-monitor');
      expect(result.byService).toHaveProperty('log-viewer');
    });

    test('debe manejar errores de lectura por servicio individualmente', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      // Primera llamada (main-app) → error, resto → ok
      readline.createInterface
        .mockImplementationOnce(() => {
          const emitter = new EventEmitter();
          process.nextTick(() => emitter.emit('error', new Error('Read error for main-app')));
          return emitter;
        })
        .mockImplementation(() => createMockReadline([{ timestamp: '2024-01-01', message: 'ok' }]));

      const result = await getAllLogs(100);

      // main-app debe estar vacío (error capturado)
      expect(result.byService['main-app']).toEqual([]);
      // Otros servicios deben tener datos
      expect(result.byService['recommendations-service'].length).toBeGreaterThan(0);
      expect(result.byService['heartbeat-monitor'].length).toBeGreaterThan(0);
      expect(result.byService['log-viewer'].length).toBeGreaterThan(0);
    });
  });

  // ==========================================
  // GET /api/logs
  // ==========================================
  describe('GET /api/logs', () => {
    test('debe responder con logs combinados', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      // Cada servicio recibe un EventEmitter fresco
      readline.createInterface.mockImplementation(() => createMockReadline([
        { timestamp: '2024-01-01', service: 'main-app', level: 'info', message: 'test log' }
      ]));

      const request = require('supertest');
      const res = await request(app).get('/api/logs');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('combined');
      expect(res.body).toHaveProperty('byService');
      expect(Array.isArray(res.body.combined)).toBe(true);
    });

    test('debe aceptar el parámetro lines', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      readline.createInterface.mockImplementation(() => createMockReadline([]));

      const request = require('supertest');
      const res = await request(app).get('/api/logs?lines=5');

      expect(res.status).toBe(200);
    });

    test('debe retornar datos vacíos si falla la lectura (getAllLogs captura errores internamente)', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      readline.createInterface.mockImplementation(() => {
        const emitter = new EventEmitter();
        process.nextTick(() => emitter.emit('error', new Error('Disk error')));
        return emitter;
      });

      const request = require('supertest');
      const res = await request(app).get('/api/logs');

      // getAllLogs captura errores internamente y retorna arrays vacíos
      expect(res.status).toBe(200);
      expect(res.body.combined).toEqual([]);
      expect(res.body.byService['main-app']).toEqual([]);
      expect(res.body.byService['recommendations-service']).toEqual([]);
    });
  });

  // ==========================================
  // GET /api/logs/:service
  // ==========================================
  describe('GET /api/logs/:service', () => {
    test('debe responder con logs de un servicio específico', async () => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'createReadStream').mockReturnValue({});

      // Usar mockImplementation para que el EventEmitter se cree EN el momento
      // en que readLogFile llama a readline.createInterface
      readline.createInterface.mockImplementation(() => createMockReadline([
        { timestamp: '2024-01-01', service: 'main-app', level: 'info', message: 'test' }
      ]));

      const request = require('supertest');
      const res = await request(app).get('/api/logs/main-app');

      expect(res.status).toBe(200);
      expect(res.body.service).toBe('main-app');
      expect(res.body.entries).toHaveLength(1);
    });

    test('debe responder 404 para servicios desconocidos', async () => {
      const request = require('supertest');
      const res = await request(app).get('/api/logs/unknown-service');

      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Servicio no encontrado');
      expect(res.body.validServices).toEqual([
        'main-app',
        'recommendations-service',
        'heartbeat-monitor',
        'log-viewer'
      ]);
    });
  });

  // ==========================================
  // GET /health
  // ==========================================
  describe('GET /health', () => {
    test('debe responder con 200 y estado UP', async () => {
      const request = require('supertest');
      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'UP',
        service: 'log-viewer'
      });
      expect(res.body.timestamp).toBeDefined();
    });
  });

  // ==========================================
  // GET / (HTML)
  // ==========================================
  describe('GET /', () => {
    test('debe responder con HTML', async () => {
      const request = require('supertest');
      const res = await request(app).get('/');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain('Log Viewer');
    });
  });

  // ==========================================
  // 404 handling
  // ==========================================
  describe('404 handling', () => {
    test('debe responder 404 para rutas desconocidas', async () => {
      const request = require('supertest');
      const res = await request(app).get('/nonexistent');
      expect(res.status).toBe(404);
    });
  });
});
