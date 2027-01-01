#!/bin/bash
# Garante o n8n rodando como serviço systemd supervisionado.
# Idempotente: pode rodar a cada checagem da vigia. Se a máquina foi
# trocada e o /etc/systemd sumiu, reinstala a unidade a partir da
# cópia persistente neste diretório e sobe o serviço.
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
UNIT_SRC="$DIR/nexaflow-n8n.service"
UNIT_DST="/etc/systemd/system/nexaflow-n8n.service"
mkdir -p "$HOME/.n8n"
if ! cmp -s "$UNIT_SRC" "$UNIT_DST" 2>/dev/null; then
  cp "$UNIT_SRC" "$UNIT_DST"
  systemctl daemon-reload
fi
systemctl enable nexaflow-n8n.service >/dev/null 2>&1 || true
if systemctl is-active --quiet nexaflow-n8n.service; then
  echo "nexaflow-n8n ja ativo"
else
  # Se houver um n8n solto (nohup) ocupando a porta, encerra para o
  # servico assumir a supervisao.
  if curl -sf --max-time 3 http://localhost:5678/healthz >/dev/null 2>&1; then
    pkill -f "n8n start" || true
    for i in $(seq 1 15); do
      curl -sf --max-time 2 http://localhost:5678/healthz >/dev/null 2>&1 || break
      sleep 1
    done
  fi
  systemctl start nexaflow-n8n.service
  echo "nexaflow-n8n iniciado via systemd"
fi
