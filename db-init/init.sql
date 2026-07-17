-- init.sql — Script de inicialización de la base de datos MariaDB
-- Se ejecuta automáticamente la primera vez que se levanta el clúster Galera.
-- Crea la base de datos (si no existe) y la tabla de caché de recomendaciones.

CREATE DATABASE IF NOT EXISTS sd_streaming;
USE sd_streaming;

-- Tabla para cachear recomendaciones (replicada entre los 3 nodos Galera)
CREATE TABLE IF NOT EXISTS recommendations_cache (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  genre VARCHAR(100),
  rating DECIMAL(3,1),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Insertar algunos datos de ejemplo
INSERT INTO recommendations_cache (title, genre, rating) VALUES
  ('Serie A — Temporada 1', 'Drama', 8.5),
  ('Película X — Edición Extendida', 'Acción', 7.9),
  ('Documental: El Universo', 'Documental', 9.1),
  ('Serie B — Capítulo Final', 'Suspenso', 8.8),
  ('Comedia en Vivo 2024', 'Comedia', 7.5),
  ('Animación: Aventuras Mágicas', 'Infantil', 8.2),
  ('Thriller Psicológico: La Grieta', 'Thriller', 8.0),
  ('Serie C — Nueva Temporada', 'Ciencia Ficción', 8.9),
  ('Película Y: El Regreso', 'Aventura', 7.8),
  ('Miniserie: Hechos Reales', 'Crimen', 9.3);

-- Tabla para historial de visualización (replicada)
CREATE TABLE IF NOT EXISTS viewing_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  content_id INT NOT NULL,
  watched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  progress_seconds INT DEFAULT 0,
  FOREIGN KEY (content_id) REFERENCES recommendations_cache(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Insertar algunos datos de ejemplo en viewing_history
INSERT INTO viewing_history (user_id, content_id, progress_seconds) VALUES
  (1, 1, 3600),
  (1, 3, 1800),
  (2, 5, 7200),
  (3, 8, 5400);
