#!/bin/bash
# node1-entrypoint.sh — Entrypoint wrapper para mariadb-node-1
# Detecta si es el primer arranque (sin datos) y agrega --wsrep-new-cluster
# para bootstrapear el clúster Galera.
# En arranques subsiguientes, inicia normalmente sin --wsrep-new-cluster.

set -e

if [ ! -f /var/lib/mysql/grastate.dat ]; then
    echo "🔵 [node1-entrypoint] No se encontró grastate.dat — bootstrapeando nuevo clúster Galera"
    echo "🔵 [node1-entrypoint] Ejecutando: docker-entrypoint.sh mysqld --wsrep-new-cluster $@"
    exec docker-entrypoint.sh mysqld --wsrep-new-cluster "$@"
elif grep -q "safe_to_bootstrap: 1" /var/lib/mysql/grastate.dat 2>/dev/null; then
    echo "🟡 [node1-entrypoint] grastate.dat indica safe_to_bootstrap=1 — bootstrapeando clúster (recuperación)"
    echo "🟡 [node1-entrypoint] Ejecutando: docker-entrypoint.sh mysqld --wsrep-new-cluster $@"
    exec docker-entrypoint.sh mysqld --wsrep-new-cluster "$@"
else
    echo "🟢 [node1-entrypoint] grastate.dat encontrado (safe_to_bootstrap=0) — iniciando nodo normalmente"
    echo "🟢 [node1-entrypoint] Ejecutando: docker-entrypoint.sh mysqld $@"
    exec docker-entrypoint.sh mysqld "$@"
fi
