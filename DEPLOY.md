# Deploy — Nexaflow AI

Guia para colocar as 8 Edge Functions no ar no projeto
`nexaflow-ai-sao-paulo` (ref `uvzzqwvpvwxklmisphnq`).
Escrito em 08/12/2026, depois que o deploy pelo Muse falhou duas vezes
com 403: o link de autorização do Supabase nunca inclui o escopo
`edge_functions:write`, mesmo pedindo explicitamente e mesmo após
remover e reconectar. Não tente de novo pelo mesmo fluxo — vai falhar
da mesma forma. Use um dos dois caminhos abaixo.

Código das funções: `supabase/functions/<nome>/index.ts` (8 funções,
sintaxe conferida, nenhuma implantada ainda).

## Antes de começar — o que ter em mãos

| Item | Obrigatório? | Onde conseguir |
|---|---|---|
| Conta Supabase com acesso ao projeto `nexaflow-ai-sao-paulo` | Sim | login no dashboard |
| `AI_API_KEY` (OpenAI ou compatível) | Sim, para os agentes responderem | provedor de IA — **paga por uso, precisa de autorização antes, orçamento inicial é R$ 0,00** — ver `IA-GRATUITA.md`: dá para começar grátis com a Groq, sem cartão |
| Chave pública (publishable/anon) do projeto | Sim, para o site funcionar | Dashboard → Settings → API → Publishable key |
| `AUTOMATION_SECRET` | Sim, para webhook e avisos | invente uma senha longa agora; guarde fora do código |
| `SLACK_WEBHOOK_URL`, `DISCORD_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, `SENDGRID_API_KEY` + `EMAIL_FROM` | Não — só se quiser esses avisos | Slack/Discord/Telegram/SendGrid, quando for ligar cada um |

Sem a `AI_API_KEY`, as funções implantam normalmente e o chat da área
do cliente mostra "agente ainda está sendo ativado" — comportamento
esperado, não erro. Nenhuma função usa `service_role`; tudo passa
pelas políticas RLS com o token do usuário.

## Caminho A — pelo painel do Supabase (recomendado)

1. Abra https://supabase.com/dashboard/project/uvzzqwvpvwxklmisphnq/functions
   e entre com a sua conta.
2. Clique em **Create a new function** (ou **Deploy a new function**).
3. Nome exatamente como abaixo, cole o conteúdo do `index.ts`
   correspondente e confirme o deploy. Repita para as 8, nesta ordem:
   1. `ai-sales-agent` — agente vendedor
   2. `ai-support-agent` — agente de suporte
   3. `agent-memory` — busca na memória das conversas
   4. `notify-telegram` — aviso de novo lead no Telegram
   5. `notify-slack` — aviso no Slack
   6. `notify-discord` — aviso no Discord
   7. `send-email` — e-mail transacional via SendGrid
   8. `automation-webhook` — entrada para o n8n
4. Confira que as 8 aparecem listadas como implantadas no painel.
5. Configure os secrets em Edge Functions → **Secrets** (ou
   Settings → Edge Functions → Secrets):
   - `AI_API_KEY` = sua chave de IA
   - `AUTOMATION_SECRET` = o segredo que você criou
   - Opcionais, só os que for usar: `AI_MODEL` (padrão `gpt-4o-mini`),
     `AI_API_URL`, `SLACK_WEBHOOK_URL`, `DISCORD_WEBHOOK_URL`,
     `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SENDGRID_API_KEY`,
     `EMAIL_FROM`.
   - `SUPABASE_URL` e `SUPABASE_ANON_KEY` o Supabase injeta sozinho.
   Nunca coloque secrets no código, no site nem no repositório.
6. Preencha a chave pública no site: substitua
   `COLE_AQUI_A_CHAVE_ANON_PUBLISHABLE` em `site/src/cadastro.html`,
   `login.html`, `app.html` e `cliente.html` pelo valor de
   Settings → API → Publishable key. Nunca use a `service_role` aí.

## Caminho B — com a CLI e um token pessoal

1. No dashboard: avatar → **Access Tokens** → **Generate new token**,
   com nome `nexaflow-deploy`. Copie o token — ele só aparece uma vez.
2. Instale a CLI (`npm i -g supabase` ou o instalador do sistema) e:
   ```bash
   export SUPABASE_ACCESS_TOKEN=<seu_token>
   cd nexaflow-projeto/supabase
   supabase link --project-ref uvzzqwvpvwxklmisphnq
   supabase secrets set AI_API_KEY=<sua_chave> AUTOMATION_SECRET=<seu_segredo>
   supabase functions deploy ai-sales-agent ai-support-agent agent-memory \
     notify-slack notify-discord notify-telegram send-email automation-webhook \
     --project-ref uvzzqwvpvwxklmisphnq
   supabase functions list --project-ref uvzzqwvpvwxklmisphnq
   ```
3. Preencha a chave pública no site como no passo 6 do caminho A.

## Como testar depois de implantar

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
  -H "X-Automation-Secret: <seu_segredo>" -H "Content-Type: application/json" \
  -d '{"text": "Novo lead no Nexaflow"}'
```

Depois: teste de ponta a ponta com sessão — cadastro, login de admin
(vai ao painel), login de cliente (vai à área do cliente), mensagem no
chat e resposta do agente. Só então publique o site no Vercel subindo o
conteúdo de `site/src/` como raiz do projeto `nexaflow-ai`, mantendo
os domínios atuais. Detalhes em `site/README.md`.
