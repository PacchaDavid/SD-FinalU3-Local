# Proyecto SD — Circuit Breaker + Replicación MariaDB (Quórum) + Heartbeat + Logs

**Contexto académico:** Sistemas Distribuidos — FEIRNNR  
**Escenario:** Servicio de streaming de video que experimenta saturación en su servicio de recomendaciones. Se implementan patrones de tolerancia a fallos (Circuit Breaker), replicación de base de datos con quórum (MariaDB Galera), monitoreo heartbeat y logging centralizado.

---

## 📐 Diagrama de Arquitectura

```mermaid
graph TD
    Client[Cliente / Postman] --> MainApp[main-app]
    MainApp -->|Circuit Breaker| Reco[recommendations-service]
    MainApp --> DB1[(mariadb-node-1)]
    DB1 <--> DB2[(mariadb-node-2)]
    DB2 <--> DB3[(mariadb-node-3)]
    DB1 <--> DB3
    HB[heartbeat-monitor] -.ping.-> MainApp
    HB -.ping.-> Reco
    HB -.ping.-> DB1
    HB -.ping.-> DB2
    HB -.ping.-> DB3
    HB --> Logs[(Volumen de logs compartido)]
    MainApp --> Logs
    Reco --> Logs
    LogViewer[log-viewer] --> Logs
```

---

## 📋 Requisitos Previos

- **Docker** (≥ 24.0)
- **Docker Compose** (≥ 2.20, incluye `docker compose` — el nuevo formato)
- **Git** (opcional, para clonar el repo desde tu máquina)
- **curl** y **python3** (para ejecutar los scripts de prueba)

---

## 🚀 Instrucciones de Ejecución

### 1. Clonar / Descargar el repositorio

```bash
cd /ruta/del/proyecto
```

### 2. Configurar variables de entorno (opcional)

```bash
cp .env.example .env
# Editar .env si se desean puertos o credenciales distintas
```

Los valores por defecto son suficientes para la demo.

### 3. Construir y levantar todos los servicios

```bash
docker compose up --build
```

Este comando levanta **7 servicios**:
| # | Servicio | Puerto | Descripción |
|---|----------|--------|-------------|
| 1 | `mariadb-node-1` | 3306 | Nodo primario del clúster Galera (bootstrap) |
| 2 | `mariadb-node-2` | 3307 | Segundo nodo del clúster Galera |
| 3 | `mariadb-node-3` | 3308 | Tercer nodo del clúster Galera |
| 4 | `main-app` | 3000 | API principal con Circuit Breaker + conexión BD |
| 5 | `recommendations-service` | 3001 | Servicio simulado de recomendaciones (fallable) |
| 6 | `heartbeat-monitor` | 3002 | Monitor heartbeat cada 5s |
| 7 | `log-viewer` | 3003 | Visor centralizado de logs |

Para levantar en segundo plano:

```bash
docker compose up --build -d
```

### 4. Verificar que todo está funcionando

```bash
# Healthcheck general
curl http://localhost:3000/health | python3 -m json.tool

# Ver todos los servicios monitoreados
curl http://localhost:3002/status | python3 -m json.tool

# Ver logs en tiempo real (navegador)
open http://localhost:3003
```

---

## 📡 Endpoints Principales

### main-app (puerto 3000)

| Método | Ruta | Descripción | Ejemplo |
|--------|------|-------------|---------|
| `GET` | `/home` | Obtiene recomendaciones (usa Circuit Breaker) | `curl localhost:3000/home` |
| `GET` | `/health` | Estado del sistema (CB, BD, uptime) | `curl localhost:3000/health` |
| `POST` | `/admin/cb/reset` | Reinicia manualmente el Circuit Breaker | `curl -X POST localhost:3000/admin/cb/reset` |

### recommendations-service (puerto 3001)

| Método | Ruta | Descripción | Ejemplo |
|--------|------|-------------|---------|
| `GET` | `/recommendations` | Obtiene lista de recomendaciones simuladas | `curl localhost:3001/recommendations` |
| `GET` | `/health` | Healthcheck del servicio con modo actual | `curl localhost:3001/health` |
| `POST` | `/admin/mode` | Cambia modo de fallo en caliente | `curl -X POST -H "Content-Type: application/json" -d '{"mode":"slow"}' localhost:3001/admin/mode` |

**Modos de fallo:**
- `normal`: Responde en <100ms con datos normales
- `slow`: Responde después de **15 segundos** (simula saturación)
- `down`: Responde con HTTP 500 inmediatamente

### heartbeat-monitor (puerto 3002)

| Método | Ruta | Descripción | Ejemplo |
|--------|------|-------------|---------|
| `GET` | `/status` | Estado de todos los servicios monitoreados | `curl localhost:3002/status` |
| `GET` | `/health` | Healthcheck del monitor | `curl localhost:3002/health` |

### log-viewer (puerto 3003)

| Método | Ruta | Descripción | Ejemplo |
|--------|------|-------------|---------|
| `GET` | `/` | Interfaz HTML con auto-refresh (5s) | Abrir `http://localhost:3003` en navegador |
| `GET` | `/api/logs` | Logs combinados en JSON | `curl localhost:3003/api/logs` |
| `GET` | `/api/logs/:service` | Logs de un servicio específico | `curl localhost:3003/api/logs/main-app` |

---

## 📊 Scripts de Prueba

Los scripts están en `/scripts` y deben ejecutarse **desde la raíz del proyecto** con todos los servicios funcionando.

### 1. `scripts/test_circuit_breaker.sh`

**Qué hace:** Prueba el Circuit Breaker cambiando el recommendations-service a modo `slow` (15s de latencia), haciendo requests que expiran por timeout (3s), abriendo el circuito y verificando que el fallback responde inmediatamente.

```bash
./scripts/test_circuit_breaker.sh
```

**Resultado esperado:**
1. Requests 1-3: Timeout de ~3s cada uno (abren el circuito)
2. Request 4 en adelante: Respuesta inmediata con `{ "source": "fallback", "recommendations": ["Top 10 General 1", ...] }`
3. Después de 15s, el circuito se cierra automáticamente y vuelve a responder con datos reales

### 2. `scripts/test_failover_db.sh`

**Qué hace:** Prueba el quórum del clúster Galera deteniendo nodos de MariaDB.

```bash
./scripts/test_failover_db.sh
```

**Resultado esperado:**
1. 3 nodos: Sistema funcionando normalmente
2. Detener 1 nodo (2/3): Quórum intacto, sistema sigue funcionando
3. Detener 2 nodos (1/3): Quórum perdido, escrituras rechazadas
4. Reiniciar nodos: Recuperación automática

### 3. `scripts/test_heartbeat.sh`

**Qué hace:** Prueba que el heartbeat-monitor detecta servicios caídos y su recuperación.

```bash
./scripts/test_heartbeat.sh
```

**Resultado esperado:**
1. Estado inicial: Todos UP
2. Detener recommendations-service → heartbeat lo marca como DOWN en ≤15s
3. Reiniciar recommendations-service → heartbeat lo marca como UP nuevamente

---

## ✅ Cómo se cumple cada requisito académico

### 1. Circuit Breaker
- **Archivo:** `main-app/src/circuitBreaker.js`
- **Configuración:** `opossum` con timeout 3s, volumeThreshold 3, errorThresholdPercentage 100, resetTimeout 15s
- **Transiciones:** Cada cambio de estado (`open`, `halfOpen`, `close`) se loguea con timestamp
- **Fallback:** Cuando el circuito está abierto, `main-app` responde con un JSON fijo de "Top 10 General" en <200ms
- **Evidencia:** Ejecutar `scripts/test_circuit_breaker.sh`

### 2. Replicación MariaDB con quórum (Galera)
- **Archivos:** `docker-compose.yml` (servicios `mariadb-node-1/2/3`), `db-init/init.sql`
- **Tecnología:** Galera Cluster con `bitnami/mariadb-galera` — replicación multi-maestro síncrona
- **Quórum:** Si se cae 1 nodo (2/3), el clúster sigue operando. Si se caen 2 (1/3), el nodo restante entra en estado no primario y rechaza escrituras
- **Evidencia:** Ejecutar `scripts/test_failover_db.sh`

### 3. Heartbeat
- **Archivo:** `heartbeat-monitor/src/index.js`
- **Frecuencia:** Cada 5 segundos verifica todos los servicios vía HTTP/TCP
- **Detección:** 2 fallos consecutivos = DOWN. Recuperación automática detectada
- **Endpoint:** `GET /status` devuelve JSON con estado de todos los nodos
- **Evidencia:** Ejecutar `scripts/test_heartbeat.sh`

### 4. Logging centralizado
- **Archivo de logging:** `logger.js` en cada servicio (usa `winston` con formato JSON)
- **Salida:** stdout (Docker logs) + archivo en volumen compartido `./logs/`
- **Formato:** JSON estructurado: `{ timestamp, service, level, message, ...metadata }`
- **Visor:** `log-viewer` (puerto 3003) muestra logs combinados en HTML o JSON
- **Evidencia:** Abrir `http://localhost:3003` en el navegador

---

## 📁 Estructura del Repositorio

```
/proyecto-sd-streaming
├── docker-compose.yml          # Orquestación de los 7 servicios
├── .env.example                # Ejemplo de variables de entorno
├── README.md                   # Este archivo
├── main-app/                   # API principal + Circuit Breaker
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── index.js            # Endpoints /home, /health
│       ├── circuitBreaker.js   # Configuración de opossum
│       ├── recommendationsClient.js  # Cliente HTTP al reco service
│       ├── db.js               # Conexión a MariaDB con failover
│       └── logger.js           # Logging con winston
├── recommendations-service/    # Servicio simulado a fallar
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── index.js            # Endpoints /recommendations, /admin/mode
│       └── logger.js
├── heartbeat-monitor/          # Monitor heartbeat
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── index.js            # Heartbeat cada 5s + /status
│       └── logger.js
├── log-viewer/                 # Visor centralizado de logs
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── index.js            # Interfaz HTML + API JSON
│       └── logger.js
├── db-init/
│   └── init.sql                # Inicialización de BD (tablas + datos)
├── logs/                       # Volumen compartido de logs
└── scripts/
    ├── test_circuit_breaker.sh # Prueba del Circuit Breaker
    ├── test_failover_db.sh     # Prueba de quórum Galera
    └── test_heartbeat.sh       # Prueba del heartbeat
```

---

## 🛠️ Comandos Útiles

```bash
# Ver logs de un servicio específico
docker compose logs -f main-app
docker compose logs -f recommendations-service
docker compose logs -f heartbeat-monitor
docker compose logs -f log-viewer

# Ver estado de los contenedores
docker compose ps

# Detener un servicio específico
docker compose stop mariadb-node-2

# Reiniciar un servicio
docker compose start mariadb-node-2

# Detener todo
docker compose down

# Detener todo y borrar volúmenes (reinicio limpio)
docker compose down -v

# Reconstruir un servicio específico
docker compose build main-app
```

---

## 🔮 Próximos Pasos (Migración Futura)

1. **Migrar a clúster físico**: Reemplazar contenedores MariaDB por servidores físicos con router/switch dedicado
2. **Balanceo de carga**: Agregar HAProxy o Nginx frente a `main-app` para distribuir tráfico
3. **Grafana Loki**: Sustituir `log-viewer` por Grafana Loki + Promtail + Grafana dashboards
4. **Autenticación**: Agregar JWT o sesiones a la API
5. **Frontend**: Panel web con dashboards de estado en tiempo real (React/Vue)
6. **Pruebas de estrés**: Usar `autocannon` o `k6` para pruebas de carga controladas
7. **Docker Swarm / Kubernetes**: Orquestación multi-máquina para alta disponibilidad

---

## 📝 Notas

- Todos los servicios escriben logs JSON en `./logs/` — estos archivos se generan en tiempo real
- El `log-viewer` se refresca automáticamente cada 5 segundos
- Si algún nodo MariaDB no arranca, verificar que no haya datos previos corruptos: `docker compose down -v` y volver a levantar
- Para la demo, mantener los valores por defecto en `.env` a menos que haya conflictos de puertos

---

## 📄 Licencia

Proyecto académico — Sistemas Distribuidos FEIRNNR
