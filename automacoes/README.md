# Automações — Nexaflow AI

Tudo o que o Nexaflow usa para automatizar sem depender de ninguém ficar
olhando: o fluxo do n8n, o ambiente local do n8n e os testes do site.
Base: `n8n-io/n8n` (automação visual) e `microsoft/playwright` (testes de
navegador), do pacote `custom-skills/claude-departments/`.

## Arquivos

| Arquivo | O que é |
|---|---|
| `n8n-lead-followup.json` | Workflow do n8n: lead novo → registra no banco → avisa no Telegram e no Slack → espera 24h → e-mail de follow-up |
| `docker-compose.yml` | Sobe o n8n local (imagem `n8nio/n8n`, volume persistente, porta 5678) |
| `.env.example` | Modelo das variáveis do workflow. Copie para `.env` e preencha |
| `tests/site.spec.js` | Testes Playwright das 5 rotas publicadas |
| `playwright.config.js` | Configuração dos testes |
| `package.json` | Dependência de teste (`@playwright/test`) e scripts |

## O workflow, passo a passo

1. **Webhook — Novo lead**: recebe `POST /webhook/nexaflow-lead` com
   `{ "name", "email", "phone", "company", "interest" }`. Quem chama pode ser
   o formulário do site ou um Database Webhook do Supabase.
2. **Normalizar lead**: organiza os campos do lead.
3. **Registrar lead no Nexaflow**: chama a Edge Function `automation-webhook`
   com o evento `lead.created`. Ela grava o lead na tabela `leads`.
4. **Lead registrado?**: se a função respondeu `{ "ok": true }`, segue para os
   avisos. Se falhou, avisa o erro no Slack e para.
5. **Preparar avisos** → **Avisar no Telegram** → **Avisar no Slack**:
   chamam `notify-telegram` e `notify-slack` com o nome, e-mail, empresa e
   interesse do lead.
6. **Tem e-mail?**: só continua se o lead informou e-mail.
7. **Aguardar 24h**: o nó Wait pausa a execução por 1 dia.
8. **Enviar e-mail de follow-up**: chama `send-email` com o agradecimento e
   o link da área do cliente.

## Variáveis (sem elas o workflow falha)

Configure no n8n em **Settings → Variables** ou no arquivo `.env` do Compose:

| Variável | O que é | Onde conseguir |
|---|---|---|
| `AUTOMATION_SECRET` | Segredo compartilhado entre o n8n e o Supabase | Precisa ser igual ao secret `AUTOMATION_SECRET` do Supabase |
| `ADMIN_JWT` | JWT de um usuário admin do Nexaflow | Faça login como admin e copie o `access_token` da sessão |

Atenção: o JWT expira (padrão 1 hora no Supabase Auth). Quando as chamadas
começarem a retornar `401`, faça um novo login de admin, atualize a variável
e reinicie o container (`docker compose up -d`). Nunca use `service_role`
aqui: as funções validam o JWT e as políticas RLS fazem o resto.

## Como importar o workflow no n8n

1. Suba o n8n (abaixo) e abra http://localhost:5678.
2. Na primeira vez, crie a conta de dono (owner).
3. Em **Workflows → … → Import from File**, escolha
   `n8n-lead-followup.json`.
4. Configure as variáveis `AUTOMATION_SECRET` e `ADMIN_JWT`.
5. Clique em **Execute Workflow** e teste com um lead de exemplo:
   ```bash
   curl -X POST http://localhost:5678/webhook/nexaflow-lead \
     -H "Content-Type: application/json" \
     -d '{"name": "Teste Lead", "email": "teste@exemplo.com", "company": "Teste LTDA", "interest": "agente de vendas"}'
   ```
6. Quando estiver certo, ative o workflow com o botão **Active**.

## Como subir o n8n local

```bash
cd automacoes
cp .env.example .env   # e preencha os valores no .env
docker compose up -d
docker compose logs -f n8n   # acompanhar os logs
docker compose down          # parar (mantém os dados)
docker compose down -v       # parar e APAGAR os dados (workflows inclusos)
```

O n8n fica em http://localhost:5678. Os dados (workflows, credenciais,
histórico) ficam no volume `nexaflow-n8n-data`.

## Como rodar os testes do site

```bash
cd automacoes
npm install
npx playwright install chromium
npm test
```

Os testes verificam: home retorna 200, `/cadastro.html` e `/login.html`
retornam 200, e `/app.html` e `/cliente.html` sem sessão redirecionam para
`/login.html`. Para testar outro endereço:

```bash
BASE_URL=https://outro-dominio npm test
```

## Pré-requisitos (o que precisa estar pronto antes)

- As 8 Edge Functions implantadas no projeto `nexaflow-ai-sao-paulo`
  (hoje nenhuma está implantada — o deploy pelo MCP retorna 403 porque o
  link de autorização nunca inclui o escopo `edge_functions:write`).
- Secrets configurados no Supabase: `AUTOMATION_SECRET`, `AI_API_KEY`,
  `SLACK_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
  `SENDGRID_API_KEY`, `EMAIL_FROM`.
- Contas criadas nos serviços que for usar (Telegram, Slack, SendGrid).

Sem as funções implantadas, os nós HTTP retornam erro e o workflow para no
passo 4, com o aviso de erro no Slack (que também vai falhar, porque
`notify-slack` também não estará implantada). Ou seja: primeiro o deploy,
depois o workflow.

## Segurança

- Nenhum segredo, senha ou chave real nestes arquivos — só placeholders
  (`troque-este-valor`, `cole-aqui-o-jwt-do-admin`) e referências a variáveis
  de ambiente (`$env.AUTOMATION_SECRET`, `$env.ADMIN_JWT`).
- O arquivo `.env` nunca deve ser commitado nem compartilhado.
- O JWT do admin dá acesso de administrador: trate como senha e troque
  quando expirar.
