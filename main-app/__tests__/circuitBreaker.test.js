/**
 * Tests para circuitBreaker.js
 * Valida la configuración y eventos del Circuit Breaker (opossum)
 */
const CircuitBreaker = require('opossum');
const { createRecommendationsBreaker } = require('../src/circuitBreaker');

// Mock del logger
const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn()
};

// Mock de la función asíncrona que envuelve el CB
const mockAsyncFn = jest.fn().mockResolvedValue({ data: 'test' });

describe('createRecommendationsBreaker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Resetear variables de entorno
    delete process.env.CB_TIMEOUT;
    delete process.env.CB_VOLUME_THRESHOLD;
    delete process.env.CB_ERROR_THRESHOLD;
    delete process.env.CB_RESET_TIMEOUT;
  });

  test('debe crear una instancia de CircuitBreaker', () => {
    const breaker = createRecommendationsBreaker(mockAsyncFn, mockLogger);
    expect(breaker).toBeInstanceOf(CircuitBreaker);
  });

  test('debe usar valores por defecto cuando no hay variables de entorno', () => {
    const breaker = createRecommendationsBreaker(mockAsyncFn, mockLogger);
    const options = breaker.options;

    expect(options.timeout).toBe(3000);
    expect(options.volumeThreshold).toBe(3);
    expect(options.errorThresholdPercentage).toBe(100);
    expect(options.resetTimeout).toBe(15000);
    expect(options.rollingCountTimeout).toBe(10000);
    expect(options.cache).toBe(false);
  });

  test('debe usar variables de entorno cuando están definidas', () => {
    process.env.CB_TIMEOUT = '5000';
    process.env.CB_VOLUME_THRESHOLD = '5';
    process.env.CB_ERROR_THRESHOLD = '50';
    process.env.CB_RESET_TIMEOUT = '30000';

    const breaker = createRecommendationsBreaker(mockAsyncFn, mockLogger);
    const options = breaker.options;

    expect(options.timeout).toBe(5000);
    expect(options.volumeThreshold).toBe(5);
    expect(options.errorThresholdPercentage).toBe(50);
    expect(options.resetTimeout).toBe(30000);
  });

  test('debe loggear la inicialización con la configuración', () => {
    createRecommendationsBreaker(mockAsyncFn, mockLogger);

    expect(mockLogger.info).toHaveBeenCalledWith(
      'Circuit Breaker inicializado',
      expect.objectContaining({
        timeout: 3000,
        volumeThreshold: 3,
        errorThresholdPercentage: 100,
        resetTimeout: 15000
      })
    );
  });

  test('debe registrar eventos open, halfOpen, close, fallback, success, failure, reject', () => {
    const breaker = createRecommendationsBreaker(mockAsyncFn, mockLogger);

    // Verificar que los eventos están registrados llamándolos manualmente
    breaker.emit('open');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('ABRIÓ'),
      expect.objectContaining({ state: 'open' })
    );

    breaker.emit('halfOpen');
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.stringContaining('HALF-OPEN'),
      expect.objectContaining({ state: 'halfOpen' })
    );

    breaker.emit('close');
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.stringContaining('CERRÓ'),
      expect.objectContaining({ state: 'closed' })
    );

    breaker.emit('fallback');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('FALLBACK'),
      expect.any(Object)
    );

    breaker.emit('success');
    expect(mockLogger.debug).toHaveBeenCalledWith(
      expect.stringContaining('exitosa')
    );

    breaker.emit('failure', new Error('test error'));
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('fallida'),
      expect.objectContaining({ error: 'test error' })
    );

    breaker.emit('reject');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('RECHAZADA'),
      expect.objectContaining({ state: 'open' })
    );
  });

  test('el errorFilter debe retornar false para que todos los errores cuenten', () => {
    const breaker = createRecommendationsBreaker(mockAsyncFn, mockLogger);
    const options = breaker.options;

    // errorFilter debe ser una función que retorna false
    expect(typeof options.errorFilter).toBe('function');
    expect(options.errorFilter(new Error('test'))).toBe(false);
  });

  test('debe ejecutar la función async cuando el circuito está cerrado', async () => {
    const breaker = createRecommendationsBreaker(mockAsyncFn, mockLogger);

    // Mock de la función para que resuelva exitosamente
    mockAsyncFn.mockResolvedValueOnce({ data: 'success' });

    const result = await breaker.fire();
    expect(result).toEqual({ data: 'success' });
    expect(mockAsyncFn).toHaveBeenCalledTimes(1);
  });

  test('debe rechazar cuando la función async falla', async () => {
    const breaker = createRecommendationsBreaker(mockAsyncFn, mockLogger);

    mockAsyncFn.mockRejectedValueOnce(new Error('Service error'));

    await expect(breaker.fire()).rejects.toThrow('Service error');
  });
});
