# Edge Functions — Nexaflow AI

Funções prontas para o projeto `nexaflow-ai-sao-paulo` (ref `uvzzqwvpvwxklmisphnq`).
Nenhuma está implantada ainda. Código em `functions/<nome>/index.ts`.

## Funções

| Função | Faz | Secrets necessários |
|---|---|---|
| `ai-sales-agent` | Agente vendedor: responde leads, qualifica, grava histórico | `AI_API_KEY` (+ `AI_API_URL`, `AI_MODEL` opcionais) |
| `ai-support-agent` | Agente de suporte: ajuda com cadastro, login, área do cliente, transfere para humano | `AI_API_KEY` (+ `AI_API_URL`, `AI_MODEL` opcionais) |
| `agent-memory` | Busca termos nas mensagens das conversas do usuário (memória entre sessões) | nenhum (só login) |
| `notify-slack` | Aviso no Slack via Incoming Webhook | `SLACK_WEBHOOK_URL`, `AUTOMATION_SECRET` |
| `notify-discord` | Aviso no Discord via Webhook do canal | `DISCORD_WEBHOOK_URL`, `AUTOMATION_SECRET` |
| `notify-telegram` | Mensagem no Telegram via Bot API | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `AUTOMATION_SECRET` |
| `send-email` | E-mail transacional via SendGrid v3 (só admin) | `SENDGRID_API_KEY`, `EMAIL_FROM` |
| `automation-webhook` | Entrada para o n8n: cria lead ou abre conversa (segredo + JWT de admin) | `AUTOMATION_SECRET` |

`SUPABASE_URL` e `SUPABASE_ANON_KEY` o Supabase injeta sozinho em cada função.
Nenhuma função usa `service_role`. Todas as leituras e escritas passam pelas
políticas RLS, com o token do usuário.

## Como implantar

Pré-requisitos: Supabase CLI instalado e logado, e o escopo
`edge_functions:write` liberado na conexão do Muse (hoje só há leitura).

```bash
cd supabase
supabase link --project-ref uvzzqwvpvwxklmisphnq
supabase secrets set AI_API_KEY=... AUTOMATION_SECRET=... --project-ref uvzzqwvpvwxklmisphnq
supabase functions deploy ai-sales-agent ai-support-agent agent-memory \
  notify-slack notify-discord notify-telegram send-email automation-webhook \
  --project-ref uvzzqwvpvwxklmisphnq
```

## Como testar (depois de implantar)

```bash
# agente vendedor (com o JWT de um usuário logado)
curl -X POST https://seu-projeto.supabase.co/functions/v1/ai-sales-agent \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"conversation_id": "<uuid>", "message": "Quero um agente de vendas"}'

# memória
curl "https://seu-projeto.supabase.co/functions/v1/agent-memory?q=preço" \
  -H "Authorization: Bearer <JWT>"

# aviso no Telegram (com o segredo de automação)
curl -X POST https://seu-projeto.supabase.co/functions/v1/notify-telegram \
  -H "X-Automation-Secret: <segredo>" -H "Content-Type: application/json" \
  -d '{"text": "Novo lead no Nexaflow"}'
```

## De onde veio cada função (carrossel igao.ia)

- `ai-sales-agent`: documento de continuidade + `anthropics/skills` (método) + guia de prompt engineering da OpenAI (dept. 04).
- `ai-support-agent`: dept. 05, Customer Support (`lobehub/lobe-chat`).
- `agent-memory`: dept. 01, Claude-Mem (`thedotmack/claude-mem`).
- `notify-slack`: dept. 06, Slack Automation (`slackapi/python-slack-sdk`) — webhook no lugar do SDK Python.
- `notify-discord`: dept. 06, Discord Bots (`discordjs/discord.js`) — webhook no lugar do bot com gateway.
- `notify-telegram`: dept. 06, Telegram Bots (`python-telegram-bot`) — Bot API no lugar da biblioteca Python.
- `send-email`: dept. 04, Email Sequences (`sendgrid/sendgrid-python`) — API v3 no lugar da biblioteca Python.
- `automation-webhook`: dept. 05 e 06, n8n (`n8n-io/n8n`) — o n8n chama este webhook; ele não roda dentro do Supabase.

O restante das 42 entradas está mapeado em `../skills-no-supabase.md`, com o
motivo de cada uma não virar função.
