# Onde cada item da foto realmente roda no Nexaflow

Data: 08/12/2026. Fonte: pacote `custom-skills/claude-departments/` (7 departamentos, 42 entradas do carrossel igao.ia). A leitura dos READMEs brutos no GitHub falhou no navegador (raw.githubusercontent não retornou), então este mapa usa o pacote verificado, que já registra o tipo e o uso de cada entrada.

## Virou Edge Function (8)

Todas em `supabase/functions/<nome>/index.ts`, Deno/TypeScript, com sessão validada e RLS. Detalhes de deploy em `supabase/functions/README.md`.

| Entrada | Função |
|---|---|
| `ai-sales-agent` (documento de continuidade) + `anthropics/skills` + guia de prompt engineering da OpenAI | `ai-sales-agent` |
| Dept. 05 Customer Support — `lobehub/lobe-chat` | `ai-support-agent` |
| Dept. 01 Claude-Mem — `thedotmack/claude-mem` | `agent-memory` |
| Dept. 06 Slack Automation — `slackapi/python-slack-sdk` | `notify-slack` (webhook, no lugar do SDK Python) |
| Dept. 06 Discord Bots — `discordjs/discord.js` | `notify-discord` (webhook, no lugar do bot com gateway) |
| Dept. 06 Telegram Bots — `python-telegram-bot` | `notify-telegram` (Bot API, no lugar da biblioteca Python) |
| Dept. 04 Email Sequences — `sendgrid/sendgrid-python` | `send-email` (API v3, no lugar da biblioteca Python) |
| Dept. 05 e 06 n8n — `n8n-io/n8n` (aparece 2 vezes) | `automation-webhook` (o n8n chama este webhook) |

## Não virou função — e por quê

**Método e formato, não código (entra no jeito de construir, não no deploy):**
- `obra/superpowers`, `anthropics/skills` (skill-templates, artifacts, agents), `automazeio/ccpm`, `microsoft/skills`, `microsoft/cat-agent-skills`, `microsoft/power-platform-skills` (SEO), `coreyhaines31/marketingskills` (CRO e ad-creative), `teles/awesome-seo` — são skills e playbooks. Usados como método nas funções acima.

**Ferramenta de desenvolvimento (roda na máquina de quem desenvolve, não no servidor):**
- `upstash/context7` — consulta docs atualizadas enquanto se escreve código.
- `microsoft/playwright` — testes de navegador, local ou CI.
- `anthropics/claude-code` — codificação no terminal.
- `ohmyzsh/ohmyzsh` — configuração de terminal.
- `docker/awesome-compose` — exemplos de ambiente local com Docker.

**Frontend (roda nas páginas do site, no Vercel, não no Supabase):**
- `shadcn-ui/ui`, `emilkowalski/vaul`, `excalidraw/excalidraw`, `lobehub/lobe-chat` (o chat em si é frontend; o agente de suporte é a função).

**Listas de referência (servem para escolher ferramentas e APIs):**
- `vinta/awesome-python`, `public-apis/public-apis`.

**Plataformas separadas (têm servidor próprio e falam com o Supabase por API):**
- `n8n-io/n8n` — automação (usa o `automation-webhook`).
- `glaspai/glasp` — app web de notas (não tem repositório).

**Não dá para usar como está:**
- `openai/glide-text2im` — pesquisa de 2021/2022, sem manutenção; não é gerador para produção.
- `airweave-ai/airweave` — arquivado em junho de 2026.
- `runwayml/research` — portal de pesquisa, não repositório.
- `yt-dlp/yt-dlp` — baixa vídeo por linha de comando; precisa de binário, não roda em Edge Function. Respeitar direitos autorais.
- `evidentlyai/evidently` — observabilidade de ML em Python; monitora modelos, não é função do backend.
- `obsidianmd/obsidian-skills` — skills para o app Obsidian, no computador do usuário.

**Nomes não confirmados no GitHub (não usar sem confirmar):**
- Dept. 03 inteiro: `microsoft/seo-toolkit`, `swyx/seo-awesome`, `conversionml/cro-playbook`, `replicate/ad-creative`, `growth-hub/psychology` — nenhum existe com esse nome.
- `figma/craft`, `mendableai/ops-toolkit`, `microsoft/financial-models`, `jasonk/claude-pm`, `microsoft/awesome-devtools`, `mzbac/claude-memory` (o correto é `thedotmack/claude-mem`), `modelcontextprotocol/mcp` (o correto é a especificação `modelcontextprotocol/modelcontextprotocol`).

## O que falta para tudo rodar

1. Liberar o escopo `edge_functions:write` no Supabase e implantar as 8 funções.
2. Configurar os secrets (`AI_API_KEY`, `AUTOMATION_SECRET`, webhooks, `SENDGRID_API_KEY`, token do Telegram). A IA é paga por uso — custo a apresentar antes.
3. Ligar o chat da área do cliente (`cliente.html`, no Vercel) para chamar `ai-sales-agent` e `ai-support-agent`.
4. n8n, bots e e-mail só funcionam depois dos passos 1 e 2, com as contas e chaves de cada serviço.
