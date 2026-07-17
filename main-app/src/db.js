// db.js — Conexión a MariaDB Galera Cluster usando mysql2
// Conecta a los nodos del clúster con failover básico.
// Estrategia: intenta conectar al nodo 1, si falla prueba con el 2, luego con el 3.

const mysql = require('mysql2/promise');

const DB_CONFIG = {
  user: process.env.MARIADB_USER || 'sd_user',
  password: process.env.MARIADB_PASSWORD || 'sd_password',
  database: process.env.MARIADB_DATABASE || 'sd_streaming',
  // Timeout de conexión
  connectTimeout: 5000,
  // Timeout de query
  timeout: 10000
};

const NODES = [
  { host: process.env.MARIADB_NODE1_HOST || 'mariadb-node-1', port: 3306 },
  { host: process.env.MARIADB_NODE2_HOST || 'mariadb-node-2', port: 3306 },
  { host: process.env.MARIADB_NODE3_HOST || 'mariadb-node-3', port: 3306 }
];

let currentPool = null;
let connectedNode = null;

/**
 * Obtiene un pool de conexiones activo.
 * Intenta conectar al primer nodo disponible en orden.
 */
async function getPool(logger) {
  if (currentPool) return currentPool;

  for (const node of NODES) {
    try {
      const config = { ...DB_CONFIG, host: node.host, port: node.port };
      const pool = mysql.createPool(config);

      // Verificar conectividad
      const conn = await pool.getConnection();
      await conn.ping();
      conn.release();

      currentPool = pool;
      connectedNode = `${node.host}:${node.port}`;
      logger.info('Conectado a MariaDB', { node: connectedNode });
      return currentPool;
    } catch (err) {
      logger.warn('No se pudo conectar al nodo MariaDB', {
        node: `${node.host}:${node.port}`,
        error: err.message
      });
    }
  }

  throw new Error('No se pudo conectar a ningún nodo MariaDB');
}

/**
 * Ejecuta una consulta SQL en el clúster.
 * @param {string} sql — Consulta SQL
 * @param {Array} params — Parámetros de la consulta
 * @returns {Promise<Array>} — Filas resultantes
 */
async function query(sql, params = [], logger) {
  const pool = await getPool(logger);
  try {
    const [rows] = await pool.query(sql, params);
    return rows;
  } catch (err) {
    // Si la conexión falla, reiniciamos el pool para el próximo intento
    if (err.code === 'ECONNRESET' || err.code === 'PROTOCOL_CONNECTION_LOST') {
      logger.warn('Conexión MariaDB perdida, reiniciando pool', { error: err.message });
      await closePool();
    }
    throw err;
  }
}

/**
 * Obtiene el estado de la conexión a MariaDB.
 * @returns {Promise<Object>} — Estado actual
 */
async function getStatus(logger) {
  try {
    const pool = await getPool(logger);
    const conn = await pool.getConnection();
    await conn.ping();
    conn.release();
    return { connected: true, node: connectedNode };
  } catch (err) {
    return { connected: false, node: null, error: err.message };
  }
}

/**
 * Cierra el pool de conexiones actual.
 */
async function closePool() {
  if (currentPool) {
    await currentPool.end();
    currentPool = null;
    connectedNode = null;
  }
}

module.exports = { query, getStatus, closePool, getPool, NODES, DB_CONFIG, getConnectedNode: () => connectedNode };
