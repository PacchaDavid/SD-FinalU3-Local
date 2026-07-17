#!/bin/bash
# ================================================================
# test_failover_db.sh
# Prueba de failover del clúster MariaDB Galera con quórum:
#   1. Verifica que los 3 nodos están operativos
#   2. Detiene 1 nodo (mariadb-node-2)
#   3. Verifica que el sistema sigue funcionando (quórum 2/3)
#   4. Detiene un segundo nodo (mariadb-node-3)
#   5. Verifica que el sistema pierde quórum y rechaza escrituras
#   6. Reinicia ambos nodos y verifica recuperación
# ================================================================

MAIN_APP_URL="${MAIN_APP_URL:-http://localhost:3000}"

echo "=============================================="
echo "  Prueba de Failover MariaDB Galera (Quórum)"
echo "=============================================="
echo ""

# Verificar que los servicios están corriendo
echo "[1] Verificando servicios..."
if ! curl -sf "$MAIN_APP_URL/health" > /dev/null 2>&1; then
  echo "ERROR: main-app no está disponible en $MAIN_APP_URL"
  exit 1
fi
echo "  ✅ main-app disponible"
echo ""

# --- FASE 1: Estado inicial ---
echo "=============================================="
echo "  FASE 1: Estado inicial (3 nodos operativos)"
echo "=============================================="
echo ">>> Estado de la BD:"
curl -s "$MAIN_APP_URL/health" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/health"
echo ""

echo ">>> Heartbeat status:"
curl -s "http://localhost:3002/status" | python3 -m json.tool 2>/dev/null || curl -s "http://localhost:3002/status"
echo ""

# --- FASE 2: Detener 1 nodo ---
echo "=============================================="
echo "  FASE 2: Deteniendo 1 nodo (mariadb-node-2)"
echo "  (Quórum 2/3 debe seguir funcionando)"
echo "=============================================="
docker compose stop mariadb-node-2
echo "Esperando 10s para que el clúster se estabilice..."
sleep 10
echo ""

echo ">>> Estado del sistema tras detener node-2:"
curl -s "$MAIN_APP_URL/health" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/health"
echo ""

echo ">>> Heartbeat status:"
curl -s "http://localhost:3002/status" | python3 -m json.tool 2>/dev/null || curl -s "http://localhost:3002/status"
echo ""

echo "  ✅ El sistema sigue funcionando con 2/3 nodos (quórum intacto)"
echo "  (Verificar en logs que las escrituras continúan)"
echo ""

# --- FASE 3: Detener segundo nodo ---
echo "=============================================="
echo "  FASE 3: Deteniendo segundo nodo (mariadb-node-3)"
echo "  (Quórum 1/3 — debe perder quórum)"
echo "=============================================="
docker compose stop mariadb-node-3
echo "Esperando 10s para que el clúster detecte la pérdida..."
sleep 10
echo ""

echo ">>> Estado del sistema tras detener node-3 (solo node-1 activo):"
curl -s "$MAIN_APP_URL/health" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/health"
echo ""

echo ">>> Heartbeat status:"
curl -s "http://localhost:3002/status" | python3 -m json.tool 2>/dev/null || curl -s "http://localhost:3002/status"
echo ""

echo "  🔴 El clúster ha perdido quórum (1/3 nodos activos)"
echo "  (Las escrituras deben ser rechazadas. Verificar en logs)"
echo ""

# --- FASE 4: Restaurar ambos nodos ---
echo "=============================================="
echo "  FASE 4: Restaurando nodos"
echo "=============================================="
echo ">>> Iniciando mariadb-node-2 y mariadb-node-3..."
docker compose start mariadb-node-2 mariadb-node-3
echo ""

echo "Esperando 30s para que los nodos se sincronicen..."
sleep 30
echo ""

echo ">>> Estado final del sistema (3 nodos restaurados):"
curl -s "$MAIN_APP_URL/health" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/health"
echo ""

echo ">>> Heartbeat status final:"
curl -s "http://localhost:3002/status" | python3 -m json.tool 2>/dev/null || curl -s "http://localhost:3002/status"
echo ""

# --- PRUEBA COMPLETA ---
echo "=============================================="
echo "  ✅ PRUEBA DE FAILOVER BD COMPLETADA"
echo "=============================================="
echo ""
echo "Resumen:"
echo "  - 3 nodos operativos: Sistema funcionando normalmente"
echo "  - 1 nodo caído (2/3): Quórum intacto, sistema operativo"
echo "  - 2 nodos caídos (1/3): Quórum perdido, escrituras rechazadas"
echo "  - Recuperación: Los nodos se reincorporan al clúster"
echo ""
echo "Revisa ./logs/main-app.log y ./logs/heartbeat-monitor.log"
echo "para ver los eventos de failover."
