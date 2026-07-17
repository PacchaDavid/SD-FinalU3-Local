#!/bin/bash
# ================================================================
# test_circuit_breaker.sh
# Prueba del Circuit Breaker:
#   1. Cambia recommendations-service a modo 'slow' (15s de latencia)
#   2. Hace 5 requests consecutivos a GET /home
#   3. Muestra cómo los primeros 3 fallan por timeout (~3s c/u)
#   4. A partir del 4to request, responde con fallback inmediato (<200ms)
#   5. Restaura el servicio a modo 'normal' y verifica recuperación
# ================================================================

MAIN_APP_URL="${MAIN_APP_URL:-http://localhost:3000}"
RECOMMENDATIONS_URL="${RECOMMENDATIONS_URL:-http://localhost:3001}"

echo "=============================================="
echo "  Prueba del Circuit Breaker"
echo "=============================================="
echo ""

# Verificar que los servicios están corriendo
echo "[1] Verificando servicios..."
if ! curl -sf "$MAIN_APP_URL/health" > /dev/null 2>&1; then
  echo "ERROR: main-app no está disponible en $MAIN_APP_URL"
  echo "Ejecuta 'docker compose up --build' primero."
  exit 1
fi
echo "  ✅ main-app disponible"
echo ""

# Mostrar estado inicial del Circuit Breaker
echo "[2] Estado inicial del Circuit Breaker:"
curl -s "$MAIN_APP_URL/health" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/health"
echo ""

# --- FASE 1: Servicio en modo normal ---
echo "=============================================="
echo "  FASE 1: Servicio en modo NORMAL"
echo "=============================================="
echo ">>> Request a /home (debería ser rápido):"
time curl -s "$MAIN_APP_URL/home" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/home"
echo ""

# --- FASE 2: Cambiar a modo slow ---
echo "=============================================="
echo "  FASE 2: Cambiando a modo SLOW (15s de latencia)"
echo "=============================================="
echo ">>> Cambiando modo..."
curl -s -X POST "$RECOMMENDATIONS_URL/admin/mode" \
  -H "Content-Type: application/json" \
  -d '{"mode":"slow"}' | python3 -m json.tool 2>/dev/null || curl -s -X POST "$RECOMMENDATIONS_URL/admin/mode" -H "Content-Type: application/json" -d '{"mode":"slow"}'
echo ""

# --- FASE 3: Requests que abren el circuito ---
echo "=============================================="
echo "  FASE 3: Haciendo requests para ABRIR el circuito"
echo "  (timeout de 3s por request, 3 fallos para abrir)"
echo "=============================================="
echo ""

for i in 1 2 3 4 5; do
  echo "--- Request #$i ---"
  START_TIME=$(date +%s%N)
  RESPONSE=$(curl -s "$MAIN_APP_URL/home")
  END_TIME=$(date +%s%N)
  DURATION_MS=$(( (END_TIME - START_TIME) / 1000000 ))

  echo "  Tiempo de respuesta: ${DURATION_MS}ms"
  echo "  Respuesta:"
  echo "$RESPONSE" | python3 -m json.tool 2>/dev/null || echo "$RESPONSE"
  echo ""

  # Si el response time es < 500ms y tiene fallback, el circuito se abrió
  if [ "$DURATION_MS" -lt 500 ] && echo "$RESPONSE" | grep -q "fallback"; then
    echo "  ✅ CIRCUITO ABIERTO — Fallback activado (request #$i)"
    echo ""
    break
  fi
done

# Mostrar estado del Circuit Breaker
echo ">>> Estado del Circuit Breaker después de los fallos:"
curl -s "$MAIN_APP_URL/health" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/health"
echo ""

# --- FASE 4: Restaurar servicio y verificar recuperación ---
echo "=============================================="
echo "  FASE 4: Restaurando servicio a modo NORMAL"
echo "=============================================="
echo ">>> Cambiando modo a normal..."
curl -s -X POST "$RECOMMENDATIONS_URL/admin/mode" \
  -H "Content-Type: application/json" \
  -d '{"mode":"normal"}' | python3 -m json.tool 2>/dev/null || curl -s -X POST "$RECOMMENDATIONS_URL/admin/mode" -H "Content-Type: application/json" -d '{"mode":"normal"}'
echo ""

echo ">>> Esperando $((CB_RESET_TIMEOUT / 1000 || 15))s para que el circuito pase a Half-Open..."
sleep $((CB_RESET_TIMEOUT / 1000 || 15))

echo ">>> Verificando recuperación (half-open → closed):"
curl -s "$MAIN_APP_URL/health" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/health"
echo ""

echo ">>> Request final (debería responder rápido con datos reales):"
time curl -s "$MAIN_APP_URL/home" | python3 -m json.tool 2>/dev/null || curl -s "$MAIN_APP_URL/home"
echo ""

# --- PRUEBA COMPLETA ---
echo "=============================================="
echo "  ✅ PRUEBA DE CIRCUIT BREAKER COMPLETADA"
echo "=============================================="
echo ""
echo "Resumen:"
echo "  - Modo normal: respuesta rápida con datos reales"
echo "  - Modo slow: timeout de 3s por request (CB configurado)"
echo "  - 3 fallos consecutivos → circuito ABIERTO"
echo "  - Circuito abierto → fallback inmediato (Top 10 General)"
echo "  - ResetTimeout → Half-Open → Closed (recuperación automática)"
echo ""
echo "Revisa los logs en ./logs/main-app.log para ver las transiciones del CB."
echo "Revisa ./logs/heartbeat-monitor.log para ver la detección de cambios."
