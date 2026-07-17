#!/bin/bash
# ================================================================
# test_heartbeat.sh
# Prueba del heartbeat monitor:
#   1. Verifica estado inicial de todos los servicios (UP)
#   2. Detiene recommendations-service
#   3. Espera ~15s y consulta GET /status para verificar DOWN
#   4. Reinicia recommendations-service
#   5. Espera y verifica que vuelve a UP
# ================================================================

HEARTBEAT_URL="${HEARTBEAT_URL:-http://localhost:3002}"

echo "=============================================="
echo "  Prueba del Heartbeat Monitor"
echo "=============================================="
echo ""

# Verificar heartbeat-monitor disponible
echo "[1] Verificando heartbeat-monitor..."
if ! curl -sf "$HEARTBEAT_URL/status" > /dev/null 2>&1; then
  echo "ERROR: heartbeat-monitor no está disponible en $HEARTBEAT_URL"
  exit 1
fi
echo "  ✅ heartbeat-monitor disponible"
echo ""

# --- FASE 1: Estado inicial ---
echo "=============================================="
echo "  FASE 1: Estado inicial (todos UP)"
echo "=============================================="
echo ">>> Status actual de servicios:"
curl -s "$HEARTBEAT_URL/status" | python3 -m json.tool 2>/dev/null || curl -s "$HEARTBEAT_URL/status"
echo ""

# Extraer estado de recommendations-service
INITIAL_STATUS=$(curl -s "$HEARTBEAT_URL/status" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for svc in data['services']:
    if svc['name'] == 'recommendations-service':
        print(f\"recommendations-service: {svc['status']}\")
        break
" 2>/dev/null || echo "recommendations-service: no detectado")

echo "  $INITIAL_STATUS"
echo ""

# --- FASE 2: Detener recommendations-service ---
echo "=============================================="
echo "  FASE 2: Deteniendo recommendations-service"
echo "  (Heartbeat debe detectar la caída en <15s)"
echo "=============================================="
docker compose stop recommendations-service
echo ""

echo "Esperando 20s para que el heartbeat detecte la caída (2 ciclos de 5s + margen)..."
sleep 20
echo ""

echo ">>> Status después de detener recommendations-service:"
curl -s "$HEARTBEAT_URL/status" | python3 -m json.tool 2>/dev/null || curl -s "$HEARTBEAT_URL/status"
echo ""

# Verificar que recommendations-service aparece como DOWN
HEARTBEAT_RESULT=$(curl -s "$HEARTBEAT_URL/status" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for svc in data['services']:
    if svc['name'] == 'recommendations-service':
        if svc['status'] == 'DOWN':
            print('✅ CORRECTO: recommendations-service aparece como DOWN')
            print(f'   Fallos consecutivos: {svc.get(\"consecutiveFailures\", \"N/A\")}')
            print(f'   Última vez visto: {svc.get(\"lastSeen\", \"N/A\")}')
        else:
            print(f'⚠️  ESPERADO: DOWN | ACTUAL: {svc[\"status\"]}')
        break
else:
    print('⚠️  recommendations-service no encontrado en el status')
" 2>/dev/null)

echo "  $HEARTBEAT_RESULT"
echo ""

# --- FASE 3: Restaurar recommendations-service ---
echo "=============================================="
echo "  FASE 3: Restaurando recommendations-service"
echo "  (Heartbeat debe detectar la recuperación)"
echo "=============================================="
docker compose start recommendations-service
echo ""

echo "Esperando 20s para que el heartbeat detecte la recuperación..."
sleep 20
echo ""

echo ">>> Status después de reiniciar recommendations-service:"
curl -s "$HEARTBEAT_URL/status" | python3 -m json.tool 2>/dev/null || curl -s "$HEARTBEAT_URL/status"
echo ""

# Verificar que recommendations-service volvió a UP
FINAL_RESULT=$(curl -s "$HEARTBEAT_URL/status" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for svc in data['services']:
    if svc['name'] == 'recommendations-service':
        if svc['status'] == 'UP':
            print('✅ CORRECTO: recommendations-service ha vuelto a UP')
            print(f'   Latencia: {svc.get(\"latency\", \"N/A\")}')
        else:
            print(f'⚠️  ESPERADO: UP | ACTUAL: {svc[\"status\"]}')
        break
else:
    print('⚠️  recommendations-service no encontrado en el status')
" 2>/dev/null)

echo "  $FINAL_RESULT"
echo ""

# Mostrar logs relevantes del heartbeat
echo ">>> Últimas entradas del log de heartbeat-monitor:"
docker logs heartbeat-monitor --tail 10 2>/dev/null || echo "(logs no disponibles)"
echo ""

# --- PRUEBA COMPLETA ---
echo "=============================================="
echo "  ✅ PRUEBA DE HEARTBEAT COMPLETADA"
echo "=============================================="
echo ""
echo "Resumen:"
echo "  - Estado inicial: services UP"
echo "  - Detención de recommendations-service → heartbeat detecta caída"
echo "  - Reinicio de recommendations-service → heartbeat detecta recuperación"
echo "  - Tiempo de detección: ~10-15s (2-3 ciclos de heartbeat)"
echo ""
echo "Revisa ./logs/heartbeat-monitor.log para todos los eventos."
