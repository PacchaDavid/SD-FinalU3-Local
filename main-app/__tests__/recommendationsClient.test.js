/**
 * Tests para recommendationsClient.js
 * Valida las llamadas HTTP al recommendations-service
 */
const http = require('http');

// Mockear http antes de importar el módulo
jest.mock('http');

const { fetchRecommendations } = require('../src/recommendationsClient');

describe('fetchRecommendations', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.RECOMMENDATIONS_HOST = 'recommendations-service';
    process.env.RECOMMENDATIONS_PORT = '3001';
  });

  test('debe hacer una petición GET a /recommendations', () => {
    // Mock de la respuesta HTTP
    const mockResponse = {
      on: jest.fn((event, handler) => {
        if (event === 'data') handler(JSON.stringify({ source: 'test', recommendations: [] }));
        if (event === 'end') handler();
      }),
      statusCode: 200
    };

    const mockRequest = {
      on: jest.fn()
    };

    http.get.mockImplementation((url, opts, callback) => {
      if (typeof opts === 'function') {
        callback = opts;
      }
      callback(mockResponse);
      return mockRequest;
    });

    fetchRecommendations();

    expect(http.get).toHaveBeenCalledWith(
      expect.stringContaining('/recommendations'),
      expect.any(Object),
      expect.any(Function)
    );
    expect(http.get).toHaveBeenCalledWith(
      expect.stringContaining('recommendations-service:3001'),
      expect.any(Object),
      expect.any(Function)
    );
  });

  test('debe resolver con datos parseados cuando la respuesta es 200', async () => {
    const testData = { source: 'test', recommendations: [{ id: 1, title: 'Test' }] };

    const mockResponse = {
      on: jest.fn((event, handler) => {
        if (event === 'data') handler(JSON.stringify(testData));
        if (event === 'end') handler();
      }),
      statusCode: 200,
      statusMessage: 'OK'
    };

    const mockRequest = {
      on: jest.fn()
    };

    http.get.mockImplementation((url, opts, callback) => {
      if (typeof opts === 'function') callback = opts;
      else callback(mockResponse);
      return mockRequest;
    });

    const result = await fetchRecommendations();
    expect(result.data).toEqual(testData);
    expect(result.elapsed).toBeDefined();
    expect(typeof result.elapsed).toBe('number');
  });

  test('debe rechazar cuando la respuesta HTTP no es exitosa', async () => {
    const mockResponse = {
      on: jest.fn((event, handler) => {
        if (event === 'data') handler('Error interno');
        if (event === 'end') handler();
      }),
      statusCode: 500,
      statusMessage: 'Internal Server Error'
    };

    const mockRequest = {
      on: jest.fn()
    };

    http.get.mockImplementation((url, opts, callback) => {
      if (typeof opts === 'function') callback = opts;
      else callback(mockResponse);
      return mockRequest;
    });

    await expect(fetchRecommendations()).rejects.toThrow('HTTP 500');
  });

  test('debe rechazar con error de red cuando hay un error en la petición', async () => {
    const mockRequest = {
      on: jest.fn((event, handler) => {
        if (event === 'error') handler(new Error('ECONNREFUSED'));
      })
    };

    http.get.mockImplementation(() => mockRequest);

    await expect(fetchRecommendations()).rejects.toThrow('Network error');
  });

  test('debe rechazar con timeout cuando la petición excede el límite', async () => {
    const mockRequest = {
      on: jest.fn(),
      destroy: jest.fn()
    };

    http.get.mockImplementation((url, opts, callback) => {
      // Llamar al manejador de timeout después de registrar los eventos
      process.nextTick(() => {
        if (mockRequest.on.mock.calls.some(call => call[0] === 'timeout')) {
          const timeoutHandler = mockRequest.on.mock.calls.find(call => call[0] === 'timeout');
          if (timeoutHandler) timeoutHandler[1]();
        }
      });
      return mockRequest;
    });

    await expect(fetchRecommendations()).rejects.toThrow('Request timeout');
  });

  test('debe usar valores por defecto cuando no hay variables de entorno', () => {
    delete process.env.RECOMMENDATIONS_HOST;
    delete process.env.RECOMMENDATIONS_PORT;

    const mockResponse = {
      on: jest.fn((event, handler) => {
        if (event === 'data') handler('{}');
        if (event === 'end') handler();
      }),
      statusCode: 200
    };

    const mockRequest = { on: jest.fn() };
    http.get.mockImplementation((url, opts, callback) => {
      callback(mockResponse);
      return mockRequest;
    });

    fetchRecommendations();

    expect(http.get).toHaveBeenCalledWith(
      expect.stringContaining('recommendations-service:3001'),
      expect.any(Object),
      expect.any(Function)
    );
  });
});
