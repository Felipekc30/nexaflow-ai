#!/bin/bash
# Executa o n8n em primeiro plano (para o systemd supervisionar).
set -e
source "$(dirname "$0")/n8n-env.sh"
export HOME=/home/usuario
exec ~/workspace/n8n-app/node_modules/.bin/n8n start
