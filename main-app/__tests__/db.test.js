/**
 * Tests para db.js — Conexión a MariaDB Galera Cluster con failover
 *
 * NOTA: Las variables de entorno para NODES y DB_CONFIG se leen
 * al cargar el módulo (require). Por eso no probamos cambios
 * de env vars después del import.
 */
const mysql = require('mysql2/promise');

// Mock completo de mysql2/promise
jest.mock('mysql2/promise', () => ({
  createPool: jest.fn()
}));

const db = require('../src/db');

describe('db.js — MariaDB Galera Cluster', () => {
  const mockLogger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  };

  /** Crea un pool mock con getConnection y query configurables */
  function createMockPool(connConfig = {}) {
    const mockConn = {
      ping: jest.fn().mockResolvedValue(),
      release: jest.fn(),
      ...connConfig.extraConnProps
    };

    return {
      getConnection: connConfig.connectionError
        ? jest.fn().mockRejectedValue(connConfig.connectionError)
        : jest.fn().mockResolvedValue(mockConn),
      query: connConfig.queryError
        ? jest.fn().mockRejectedValue(connConfig.queryError)
        : jest.fn().mockResolvedValue([[{ id: 1, name: 'test' }]]),
      end: jest.fn().mockResolvedValue()
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    // Resetear estado interno del módulo db
    db.closePool();

    // Por defecto, el nodo 1 funciona
    mysql.createPool.mockReturnValue(createMockPool());
  });

  afterEach(async () => {
    await db.closePool();
  });

  // ==========================================
  // getPool
  // ==========================================
  describe('getPool', () => {
    test('debe crear un pool y conectar al nodo 1 cuando está disponible', async () => {
      const pool = await db.getPool(mockLogger);

      expect(pool).toBeDefined();
      expect(mysql.createPool).toHaveBeenCalledTimes(1);
      expect(mysql.createPool).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'mariadb-node-1',
          port: 3306
        })
      );

      expect(mockLogger.info).toHaveBeenCalledWith(
        'Conectado a MariaDB',
        expect.objectContaining({ node: 'mariadb-node-1:3306' })
      );
    });

    test('debe retornar el mismo pool si ya está conectado', async () => {
      const pool1 = await db.getPool(mockLogger);
      const pool2 = await db.getPool(mockLogger);

      // createPool solo debe llamarse una vez (en la primera conexión)
      expect(mysql.createPool).toHaveBeenCalledTimes(1);
      expect(pool1).toBe(pool2);
    });

    test('debe hacer failover al nodo 2 si el nodo 1 falla', async () => {
      // Nodo 1 falla
      mysql.createPool
        .mockReturnValueOnce(createMockPool({
          connectionError: new Error('Connection refused')
        }))
        // Nodo 2 funciona
        .mockReturnValueOnce(createMockPool());

      const pool = await db.getPool(mockLogger);

      expect(pool).toBeDefined();
      expect(mysql.createPool).toHaveBeenCalledTimes(2);

      // Verificar que intentó nodo 1 y luego nodo 2
      expect(mysql.createPool).toHaveBeenNthCalledWith(1,
        expect.objectContaining({ host: 'mariadb-node-1' })
      );
      expect(mysql.createPool).toHaveBeenNthCalledWith(2,
        expect.objectContaining({ host: 'mariadb-node-2' })
      );

      expect(mockLogger.warn).toHaveBeenCalledWith(
        'No se pudo conectar al nodo MariaDB',
        expect.objectContaining({ node: 'mariadb-node-1:3306' })
      );
      expect(mockLogger.info).toHaveBeenCalledWith(
        'Conectado a MariaDB',
        expect.objectContaining({ node: 'mariadb-node-2:3306' })
      );
    });

    test('debe hacer failover hasta el nodo 3 si nodos 1 y 2 fallan', async () => {
      // Nodo 1 falla
      mysql.createPool
        .mockReturnValueOnce(createMockPool({
          connectionError: new Error('Node 1 down')
        }))
        // Nodo 2 falla
        .mockReturnValueOnce(createMockPool({
          connectionError: new Error('Node 2 down')
        }))
        // Nodo 3 funciona
        .mockReturnValueOnce(createMockPool());

      const pool = await db.getPool(mockLogger);

      expect(pool).toBeDefined();
      expect(mysql.createPool).toHaveBeenCalledTimes(3);
      expect(mysql.createPool).toHaveBeenNthCalledWith(3,
        expect.objectContaining({ host: 'mariadb-node-3' })
      );
      expect(mockLogger.info).toHaveBeenCalledWith(
        'Conectado a MariaDB',
        expect.objectContaining({ node: 'mariadb-node-3:3306' })
      );
    });

    test('debe lanzar error si todos los nodos fallan', async () => {
      mysql.createPool.mockReturnValue(createMockPool({
        connectionError: new Error('Connection refused')
      }));

      await expect(db.getPool(mockLogger)).rejects.toThrow(
        'No se pudo conectar a ningún nodo MariaDB'
      );

      // createPool se llamó 3 veces (1 por cada nodo)
      expect(mysql.createPool).toHaveBeenCalledTimes(3);
      expect(mockLogger.warn).toHaveBeenCalledTimes(3);
    });
  });

  // ==========================================
  // query
  // ==========================================
  describe('query', () => {
    test('debe ejecutar una consulta SQL exitosamente', async () => {
      await db.getPool(mockLogger); // Establecer pool primero
      const pool = mysql.createPool.mock.results[0].value;

      const rows = await db.query('SELECT * FROM test', [], mockLogger);

      expect(rows).toEqual([{ id: 1, name: 'test' }]);
      expect(pool.query).toHaveBeenCalledWith('SELECT * FROM test', []);
    });

    test('debe pasar parámetros a la consulta', async () => {
      await db.getPool(mockLogger);
      const pool = mysql.createPool.mock.results[0].value;

      await db.query('SELECT * FROM test WHERE id = ?', [1], mockLogger);

      expect(pool.query).toHaveBeenCalledWith('SELECT * FROM test WHERE id = ?', [1]);
    });

    test('debe propagar errores de consulta normales', async () => {
      await db.getPool(mockLogger);

      // Configurar query para que falle con error de sintaxis
      const queryError = new Error('Syntax error');
      queryError.code = 'ER_PARSE_ERROR';
      const pool = mysql.createPool.mock.results[0].value;
      pool.query.mockRejectedValue(queryError);

      await expect(db.query('INVALID SQL', [], mockLogger)).rejects.toThrow('Syntax error');

      // No debe cerrar el pool para errores de sintaxis
      expect(pool.end).not.toHaveBeenCalled();
    });

    test('debe cerrar el pool en error ECONNRESET y relanzar el error', async () => {
      await db.getPool(mockLogger);

      const connError = new Error('Connection lost');
      connError.code = 'ECONNRESET';
      const pool = mysql.createPool.mock.results[0].value;
      pool.query.mockRejectedValue(connError);

      await expect(db.query('SELECT 1', [], mockLogger)).rejects.toThrow('Connection lost');

      // Debe avisar y cerrar el pool
      expect(mockLogger.warn).toHaveBeenCalledWith(
        'Conexión MariaDB perdida, reiniciando pool',
        expect.objectContaining({ error: 'Connection lost' })
      );
      expect(pool.end).toHaveBeenCalled();
    });

    test('debe cerrar el pool en error PROTOCOL_CONNECTION_LOST', async () => {
      await db.getPool(mockLogger);

      const connError = new Error('Protocol lost');
      connError.code = 'PROTOCOL_CONNECTION_LOST';
      const pool = mysql.createPool.mock.results[0].value;
      pool.query.mockRejectedValue(connError);

      await expect(db.query('SELECT 1', [], mockLogger)).rejects.toThrow('Protocol lost');

      expect(mockLogger.warn).toHaveBeenCalledWith(
        'Conexión MariaDB perdida, reiniciando pool',
        expect.objectContaining({ error: 'Protocol lost' })
      );
      expect(pool.end).toHaveBeenCalled();
    });
  });

  // ==========================================
  // getStatus
  // ==========================================
  describe('getStatus', () => {
    test('debe retornar connected:true cuando el pool funciona', async () => {
      const status = await db.getStatus(mockLogger);

      expect(status).toEqual({
        connected: true,
        node: 'mariadb-node-1:3306'
      });
    });

    test('debe retornar connected:false cuando no hay conexión', async () => {
      // Forzar error en todos los nodos
      mysql.createPool.mockReturnValue(createMockPool({
        connectionError: new Error('No connection')
      }));

      const status = await db.getStatus(mockLogger);

      expect(status).toEqual({
        connected: false,
        node: null,
        error: 'No se pudo conectar a ningún nodo MariaDB'
      });
    });
  });

  // ==========================================
  // closePool
  // ==========================================
  describe('closePool', () => {
    test('debe cerrar el pool y resetear el estado', async () => {
      await db.getPool(mockLogger);
      const pool = mysql.createPool.mock.results[0].value;
      expect(pool.end).not.toHaveBeenCalled();

      await db.closePool();

      expect(pool.end).toHaveBeenCalledTimes(1);

      // Llamar de nuevo a getPool debe crear un pool nuevo
      mysql.createPool.mockClear();
      await db.getPool(mockLogger);
      expect(mysql.createPool).toHaveBeenCalledTimes(1);
    });

    test('no debe fallar si no hay pool activo', async () => {
      await expect(db.closePool()).resolves.toBeUndefined();
    });
  });

  // ==========================================
  // Configuración por defecto
  // ==========================================
  describe('configuración por defecto', () => {
    test('db debe tener las funciones exportadas correctas', () => {
      expect(db).toHaveProperty('getPool');
      expect(db).toHaveProperty('query');
      expect(db).toHaveProperty('getStatus');
      expect(db).toHaveProperty('closePool');
      expect(typeof db.getPool).toBe('function');
      expect(typeof db.query).toBe('function');
      expect(typeof db.getStatus).toBe('function');
      expect(typeof db.closePool).toBe('function');
    });
  });
});
