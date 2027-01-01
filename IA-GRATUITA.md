# IA gratuita para o Nexaflow — sem sair do orçamento R$ 0,00

Escrito em 09/12/2026. Resolve o bloqueio nº 2 da lista de
"o que falta para os agentes funcionarem": a chave de IA.
As funções já aceitam qualquer provedor compatível com a API da
OpenAI — basta trocar 3 secrets. Nenhuma mudança de código é
necessária.

## Recomendação: Groq (plano gratuito)

Por que esta é a primeira opção:

- **Sem cartão de crédito** para criar a chave.
- Endpoint compatível com OpenAI, ou seja, funciona direto com o
  código atual das funções `ai-sales-agent` e `ai-support-agent`.
- Uso comercial permitido no plano gratuito.
- Limite no modelo recomendado: **1.000 requisições/dia,
  30/minuto, 200 mil tokens/dia** no `openai/gpt-oss-20b`
  (números da documentação de limites da Groq, conferidos em
  09/12/2026; reconfira em `console.groq.com/docs/rate-limits`
  antes de lançar, porque limites gratuitos mudam).
- Atenção: os modelos Llama antigos (`llama-3.1-8b-instant`,
  `llama-3.3-70b-versatile`) foram descontinuados para contas
  gratuitas em agosto/2026. Os substitutos da Groq são
  `openai/gpt-oss-20b` (menor e mais rápido, recomendado aqui) e
  `openai/gpt-oss-120b` (maior, mesmo limite gratuito).
  Para o agente vendedor, que responde em frases curtas, o modelo
  20B é suficiente para começar.

## Os 3 secrets para configurar no Supabase

Em Edge Functions → Secrets (mesma tela onde se configuram os
secrets do deploy, ver `DEPLOY.md`):

| Secret | Valor |
|---|---|
| `AI_API_KEY` | a chave criada no console da Groq |
| `AI_API_URL` | `https://api.groq.com/openai/v1/chat/completions` |
| `AI_MODEL` | `openai/gpt-oss-20b` |

## Como criar a chave (5 minutos)

1. Abra `console.groq.com` e crie a conta (login com Google ou
   GitHub; não pede cartão).
2. Em **API Keys**, crie uma chave e copie — ela só aparece uma vez.
3. Cole os 3 secrets acima no Supabase (Edge Functions → Secrets).
4. Depois do deploy das funções, teste com uma mensagem no chat da
   área do cliente. Se passar do limite diário, a API devolve
   HTTP 429 e a função responde `ai_error` — é limite, não bug.

## Alternativa: Google Gemini (AI Studio, também gratuito)

- Chave gratuita em `aistudio.google.com`, também sem cartão.
- Endpoint compatível com OpenAI:
  `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`
- Modelos Flash e Flash-Lite têm entrada e saída gratuitas no
  free tier, com limites por modelo mostrados no próprio AI Studio.
- **Atenção:** confira o nome exato do modelo no AI Studio na hora
  de preencher `AI_MODEL` (os nomes mudam entre versões) e saiba
  que, no free tier, o Google pode usar os prompts para melhorar
  os produtos. Não envie dados confidenciais de clientes por ele.
- Por isso a Groq fica como primeira opção: nome de modelo estável
  e sem essa cláusula de uso de dados.

## Opção só para testes: NVIDIA NIM (build.nvidia.com)

A NVIDIA é a empresa das placas de vídeo (GPUs) que rodam a maior
parte da IA no mundo. Ela mantém um catálogo com mais de 100 modelos
hospedados — os próprios Nemotron, além de Llama, DeepSeek, GLM,
gpt-oss e outros — com API compatível com OpenAI, sem cartão e sem
precisar de GPU própria.

- Conta gratuita no NVIDIA Developer Program (pode pedir verificação
  de telefone por SMS).
- Chave `nvapi-` criada em `build.nvidia.com`.
- Endpoint: `https://integrate.api.nvidia.com/v1/chat/completions`
- Modelo de teste sugerido: `nvidia/nemotron-3.5-lightning-30b-a3b`
  (confira o ID exato no catálogo na hora, a lista gira e modelos
  antigos somem).
- Limite prático: cerca de 40 requisições/minuto e 10.000/dia
  (a NVIDIA não publica um limite oficial; varia por modelo).
- **Não substitui a Groq para o Nexaflow em produção:** o gratuito
  da NVIDIA é só para testes e avaliação — os termos dizem que
  produção exige licença NVIDIA AI Enterprise — e os dados enviados
  podem ser usados para melhorar os produtos deles. Use para
  comparar respostas de modelos, não para atender clientes reais.

## O que isto NÃO resolve

- **Deploy das funções** (bloqueio nº 1): as 8 funções ainda
  precisam ser implantadas pelo painel ou pela CLI — ver
  `DEPLOY.md`. Os secrets acima só passam a valer depois disso.
- **Volume alto:** o gratuito cobre teste e começo de operação
  (até 1.000 mensagens/dia no agente).
  Se o Nexaflow passar disso, aí sim será preciso pagar por uso
  — decisão futura, com números reais de uso na mão, não agora.

## Fontes conferidas em 09/12/2026

- Documentação de rate limits da Groq (`console.groq.com/docs/rate-limits`)
  via guias atualizados em dezembro/2026.
- Documentação de compatibilidade OpenAI da Gemini API
  (`generativelanguage.googleapis.com/v1beta/openai/`).
