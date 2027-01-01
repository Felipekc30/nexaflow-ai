# Site — Nexaflow AI

Fonte local das 5 páginas do site publicado em
`https://seu-projeto.vercel.app/`, em `src/`.

## Estrutura

| Arquivo | Página | O que faz |
|---|---|---|
| `src/index.html` | Página inicial | Conversão: hero, CTAs e os 3 cartões (cliente, CRM, segurança). Não usa Supabase. |
| `src/cadastro.html` | Criar conta | Cadastro público (nome, e-mail, senha mín. 8). Cria perfil de cliente; o CRM não é liberado automaticamente. |
| `src/login.html` | Entrar | Login e redirecionamento por papel: admin → `app.html`, cliente → `cliente.html`. |
| `src/app.html` | Painel administrativo | Guarda de admin, estatísticas, lista de leads com mudança de status e exportação CSV. |
| `src/cliente.html` | Área do cliente | Perfil, leads vinculados à conta e **chat com os agentes** (vendas e suporte), com busca na memória das conversas. |

O design é o mesmo do site publicado: escuro/glass (fundo escuro, cartões
translúcidos com blur, gradiente violeta → ciano), CSS e JS embutidos em cada
página, como na versão publicada.

## De onde veio o conteúdo

O repositório original do site não está disponível no Muse (a seleção de
repositórios do GitHub está pendente), e a leitura das páginas publicadas
devolve texto, não o HTML original. Por isso estes arquivos são
**reconstruções fiéis**: todos os textos, títulos, rótulos e fluxos foram
copiados exatamente do conteúdo verificado das páginas publicadas em
08/12/2026, e os comportamentos (guarda de sessão, redirecionamento por
papel, "Verificando permissões…" e "Carregando…") seguem o diagnóstico da
auditoria. Se o código original for recuperado (via Vercel ou GitHub), ele
deve substituir estes arquivos.

## O chat da área do cliente

`cliente.html` liga o chat às Edge Functions do Supabase:

- **Agente de vendas** (`ai-sales-agent`) e **agente de suporte**
  (`ai-support-agent`): `POST {conversation_id, message}` com o JWT do
  usuário logado no header `Authorization: Bearer <token>`. A resposta é
  `{reply}`. Os dois agentes compartilham a mesma conversa do cliente (a
  tabela `conversations` não separa por agente).
- A conversa é criada ou reutilizada automaticamente: o lead do cliente
  (criado no cadastro) vira uma conversa de canal `web` com status `open`.
  O histórico é carregado da tabela `messages`.
- **Busca na memória** (`agent-memory`): `GET ?q=termo` com o JWT, devolve
  trechos das conversas anteriores do usuário.
- Se a função responder `ai_not_configured` (sem chave de IA no Supabase),
  o chat mostra: "O agente ainda está sendo ativado. Assim que a chave de IA
  for configurada no Supabase, ele responde por aqui."
- Se a função ainda não estiver implantada (404), o chat avisa que a
  implantação está pendente. Sem sessão (401), volta ao login.

Nenhuma chave, token ou `service_role` está no código. A função grava as
mensagens no banco; o frontend só chama a função e mostra a resposta.

## Antes de testar: a chave pública

As páginas usam a chave **pública** (publishable/anon) do Supabase, que é
feita para ficar no frontend. A chave já foi preenchida em `cadastro.html`,
`login.html`, `app.html` e `cliente.html` em 2026-12-09, retirada do código
do site publicado (formato novo do Supabase, `sb_publishable_...`). Nunca
coloque a `service_role` nem chaves de IA nesses arquivos.

## Como testar localmente

```bash
cd site/src
python3 -m http.server 8000
# abrir http://localhost:8000/index.html
```

O site precisa de HTTP (não funciona abrindo o arquivo direto, por causa do
`fetch` e do CDN). Para testar o chat é preciso:

1. As 8 Edge Functions implantadas no Supabase (hoje nenhuma está: o deploy
   pelo MCP retorna 403 porque o escopo `edge_functions:write` nunca vem no
   link de autorização).
2. A chave de IA (`AI_API_KEY`) configurada nos secrets do Supabase.
3. Uma conta criada em `cadastro.html` (ou a conta existente) para entrar.

Sem a função implantada ou sem a chave, o chat mostra a mensagem de
"agente em ativação" — isso é o comportamento esperado, não um erro do site.

## O que falta para publicar (Vercel)

1. Implantar as 8 Edge Functions e configurar os secrets.
2. Testar de ponta a ponta com sessão: cadastro, login, login de admin
   (vai ao painel), login de cliente (vai à área do cliente), envio de
   mensagem no chat e resposta do agente.
4. Publicar no Vercel: subir o conteúdo de `src/` como a raiz do projeto
   `nexaflow-ai` (os 5 arquivos, sem renomear), mantendo os domínios atuais.
   Não há variáveis de ambiente no Vercel hoje; a configuração do Supabase
   continua embutida nas páginas.
5. Depois de publicar, conferir as 5 rotas em produção e repetir o teste
   de login admin/cliente.
