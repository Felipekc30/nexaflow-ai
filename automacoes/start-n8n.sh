#!/bin/bash
# Sobe o n8n local da Nexaflow (porta 5678). Uso: bash start-n8n.sh
# Se ja estiver no ar, nao sobe outro. Dados em ~/.n8n (persistem).
# Binario: instalacao local em ~/workspace/n8n-app (sobrevive a troca de VM;
# o npm global em /usr/lib nao persistiu e falhou com EPERM em 2026-12-09).
N8N_BIN="$HOME/workspace/n8n-app/node_modules/.bin/n8n"
if [ ! -x "$N8N_BIN" ]; then
  if command -v n8n >/dev/null 2>&1; then
    N8N_BIN="n8n"
  else
    echo "n8n nao encontrado: reinstale com: cd ~/workspace/n8n-app && npm install n8n@2.50.8"
    exit 1
  fi
fi
if curl -sf --max-time 3 http://localhost:5678/healthz >/dev/null 2>&1; then
  echo "n8n ja esta no ar: http://localhost:5678/healthz"
  exit 0
fi
source "$(dirname "$0")/n8n-env.sh"
nohup "$N8N_BIN" start > ~/.n8n/n8n.log 2>&1 &
echo $! > ~/.n8n/n8n.pid
echo "n8n subindo (PID $(cat ~/.n8n/n8n.pid)). Aguarde ~20s e cheque: curl http://localhost:5678/healthz"
