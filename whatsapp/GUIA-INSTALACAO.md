# Nexaflow AI — Guia de instalação do funcionário de WhatsApp

Escrito em 2026-12-13. Linguagem simples, uma tela/ação por vez.
**Regra de ouro: nenhum segredo vai no chat.** Token e chave só entram nos
painéis oficiais (Meta e Supabase), colados por você mesmo.

## O que já está pronto (não precisa fazer nada)

- Banco multi-cliente no Supabase: clientes, conversas, mensagens e
  agendamentos, com segurança por dono/admin (ninguém de fora lê).
- A Nexaflow já está cadastrada como cliente nº 1, número **00 00000-0000**,
  status "aguardando conexão", com a configuração do agente pronta
  (preço R$ 0,00 + R$ 0,00/mês, FAQ, tom).
- Função que recebe as mensagens do WhatsApp, responde com a IA e grava tudo:
  `https://seu-projeto.supabase.co/functions/v1/whatsapp-webhook`
  Testada de ponta a ponta em modo simulação (respondeu certo, não duplicou
  mensagem repetida, recusou assinatura falsa, registrou agendamento e
  pausou quando "o dono" respondeu pelo celular).
- Aba **WhatsApp** no painel unificado
  (https://seu-projeto.vercel.app/app.html): clientes, conversas,
  conversas precisando de humano e agendamentos.

**O que ainda NÃO funciona:** atender no WhatsApp de verdade. Isso só liga
depois dos passos da Meta abaixo, porque a Meta exige que o dono da empresa
crie o aplicativo e autorize o número. Ninguém pode fazer isso por você.

---

## Parte A — O que você faz UMA ÚNICA VEZ no painel da Meta

Você vai precisar de: seu Facebook logado no computador, o celular com o
WhatsApp Business do número 00 00000-0000 atualizado, e uns 30 minutos.

### Passo 1 — Criar o aplicativo na Meta ✅ FEITO em 2026-12-13
App **Nexaflow AI** criado por FELIPE no Meta for Developers, caso de uso
"Conectar-se com clientes pelo WhatsApp", portfólio empresarial Nexaflow AI
(empresa ainda não verificada).

### Passo 2 — Adicionar o WhatsApp e pegar o número de teste ✅ FEITO em 2026-12-13
IDs públicos registrados (não são segredo):
- **Número de teste da Meta:** +1 (555) 139-2873
- **Phone Number ID:** `000000000000000`
- **Conta de mensagens / WABA ID:** `000000000000000`
- Token temporário gerado e colado por FELIPE no Supabase como secret
  `WHATSAPP_ACCESS_TOKEN` (confirmado por nome em 2026-12-13; valor nunca
  lido nem registrado aqui). Token temporário expira — gerar o definitivo
  no Passo 6.
- No banco, esses IDs estão num cliente de **teste separado**
  ("Nexaflow AI (número de teste Meta)", agente desligado), sem misturar
  com o seed do número real 00 00000-0000.

### Passo 3 — Cadastrar o webhook ✅ FEITO em 2026-12-13 (~18h38)
Webhook cadastrado e verificado por FELIPE; a Meta assinou **messages**
automaticamente. **smb_message_echoes** ainda não confirmado — assinar
antes da coexistência (é o que pausa o agente quando o dono responde
pelo celular).
1. Ainda no app: **WhatsApp → Configuração** (Configuration).
2. Em **Webhook**, clique em **Editar** e preencha:
   - **URL de retorno de chamada (Callback URL):**
     `https://seu-projeto.supabase.co/functions/v1/whatsapp-webhook`
   - **Token de verificação (Verify token):** `nexaflow-3804fa9584ede64fddf0c7b5`
     (já está gravado no Supabase; é só colar igualzinho)
3. Clique em **Verificar e salvar**. Se der erro, me chama com um print —
   a função já está no ar respondendo a verificação.
4. Depois de salvar, em **Campos do webhook**, assine (Subscribe) estes:
   **messages** e **smb_message_echoes** (esse segundo é o que avisa quando
   você responde pelo celular, para o agente pausar naquela conversa).

### Passo 4 — Guardar os segredos no Supabase (nunca no chat) ⏳ EM ANDAMENTO em 2026-12-13
Token temporário já colado como `WHATSAPP_ACCESS_TOKEN` (expira ~18h23 de
14/12/2026). Falta substituir o `WHATSAPP_APP_SECRET` provisório pela
Chave Secreta real do app — FELIPE estava nessa tela às 18h42 de 13/12.
⚠️ Antes da mensagem de teste: o cliente de teste está com o agente
**desligado** no banco (`agent_enabled=false`); ligar só ele, senão o
webhook só registra a mensagem e não responde.
1. Abra o painel do Supabase → projeto **nexaflow-ai-sao-paulo** →
   **Edge Functions → Secrets** (ou Project Settings → Edge Functions).
2. Confira que já existem: `WHATSAPP_VERIFY_TOKEN` e `WHATSAPP_APP_SECRET`.
   ⚠️ O `WHATSAPP_APP_SECRET` atual é **provisório** (gerado só para o teste
   de segurança). Você vai **substituir** pelo real:
   - No app da Meta: **Configurações do app → Básico → Chave secreta do
     aplicativo** (App Secret). Clique em Mostrar, copie e cole no Supabase
     por cima do `WHATSAPP_APP_SECRET`. Não mande no chat.
3. Crie um secret novo: `WHATSAPP_ACCESS_TOKEN` = o token da tela
   **WhatsApp → Configuração da API** (o temporário de 24h serve pro teste;
   o definitivo vem no Passo 6).
4. Me avise "segredos colocados" que eu testo a mensagem de verdade com o
   número de teste da Meta.

### Passo 5 — Conectar o SEU número (00 00000-0000) — coexistência
É aqui que o seu número passa a funcionar no celular **e** no agente ao
mesmo tempo, sem trocar de número e sem perder as conversas.
Pré-requisitos: WhatsApp **Business** (não o comum) atualizado no celular
(versão 2.24.17 ou mais nova) e o app aberto pelo menos a cada ~14 dias
para a conexão não cair.
- Se o seu app da Meta já tiver a opção de conectar número existente
  (Embedded Signup/coexistência), o fluxo é: escolher "conectar conta do
  WhatsApp Business existente" → digitar o número → chega uma mensagem no
  seu WhatsApp Business → tocar em **Conectar** → confirmar.
- Se essa opção **não** aparecer para o seu app (é comum no começo: conectar
  número de cliente exige virar Tech Provider ou usar um provedor parceiro —
  ver Parte B), não force nada: me manda um print da tela que eu te digo o
  caminho. **Nunca** use ferramenta de QR Code não oficial: pode banir o
  número.

### Passo 6 — Token definitivo (para não parar em 24h)
O token temporário expira. O definitivo é um **token de usuário do sistema**
(System User) no Gerenciador de Negócios, com permissão sobre a conta do
WhatsApp. Quando chegar aqui, eu te guio tela a tela; o token vai direto
para o secret `WHATSAPP_ACCESS_TOKEN` no Supabase, substituindo o temporário.

### Custos da Meta (tabela Brasil, desde 01/10/2026)
- Respostas de atendimento: **1.000 grátis por mês em cada número**;
  depois, **R$ 0,00** por mensagem.
- Mensagem de utilidade (confirmação/lembrete): R$ 0,00.
- Mensagem de marketing (promoção): **R$ 0,00** — usar com moderação.
- Mensagem que o cliente manda para o negócio: grátis.
- O que você responde pelo aplicativo no celular: grátis, como sempre.
Ou seja: um negócio pequeno fica dentro das 1.000 grátis ou paga poucos
reais — cabe folgado nos R$ 0,00/mês. Quem paga a Meta é o dono do número
(cartão cadastrado na conta dele), salvo se usarmos um provedor que fatura
tudo junto (Parte B).

---

## Parte B — Decisão: provedor parceiro (BSP) ou virar Tech Provider?

Para conectar o número **dos clientes** (não só o seu), a Meta exige um
desses dois caminhos:

### Opção 1 — Provedor parceiro pronto (BSP / Tech Provider de terceiro)
Você contrata uma empresa já aprovada pela Meta; ela fornece a tela de
conexão (Embedded Signup com coexistência) e a gente liga nosso agente
nela. Exemplos de mercado com plano de entrada publicado: a partir de
~R$ 0,00–390/mês por operação/número, alguns cobram margem por mensagem.
- ✅ Começa rápido, sem passar por revisão da Meta.
- ✅ Suporte do provedor quando a Meta muda algo.
- ❌ Custo mensal por cliente come a margem dos R$ 0,00 (precisa repassar
  ou embutir no preço).
- ❌ Depende de terceiro; migrar depois dá trabalho.

### Opção 2 — Virar Tech Provider com o app da própria Nexaflow
- ✅ Sem custo de provedor: só a tarifa da Meta (quase sempre dentro das
  1.000 grátis). Margem cheia dos R$ 0,00.
- ✅ A tela de conexão fica no nosso site, com a nossa marca.
- ❌ Exige: **verificação da empresa** na Meta (nome, endereço, telefone,
  e-mail e site batendo com documento — pode pedir CNPJ/documentos),
  **App Review** (gravar 2 vídeos: enviar uma mensagem pelo app e criar um
  modelo de mensagem; análise média ~24h depois de enviar, mas preparar
  tudo leva dias) e configurar o Embedded Signup no site (eu construo).
- ❌ Limite inicial: até **10 clientes novos por semana**; depois da
  verificação completa sobe para 200/semana. Para o começo, 10/semana
  sobra.
- ❌ Cada cliente cadastra o próprio cartão na Meta para as tarifas
  (Tech Provider não tem linha de crédito).

**Recomendação:** começar pela **Opção 2** se você tiver CNPJ/documentos da
empresa para a verificação — é o modelo que sustenta os R$ 0,00/mês com
margem. Se a verificação travar ou você quiser vender já na primeira
semana, usar a **Opção 1** só nos primeiros clientes e migrar depois.
Essa decisão é sua; nenhum serviço pago é contratado sem seu ok.

---

## Parte C — Roteiro de instalação de um cliente novo (~15 min, remoto)

Serve para cliente de qualquer lugar do Brasil. Você faz por chamada de
vídeo/áudio com o dono do negócio.

**Antes da ligação (você, 5 min):**
1. Receber a instalação (Pix) e os dados do negócio (checklist da Parte D).
2. Cadastrar o cliente no banco/painel com a configuração do agente
   (me peça que eu cadastro, ou cadastre quando a tela existir).
3. Confirmar: o número dele está no **WhatsApp Business** atualizado?
   Se estiver no WhatsApp comum, ele precisa migrar para o Business antes
   (o número continua o mesmo).

**Na ligação (15 min):**
1. Mandar o **link de conexão** para o dono (página da Nexaflow com o botão
   de conectar, ou link do provedor, conforme a Parte B).
2. Ele entra com o Facebook do negócio e escolhe **conectar o número do
   WhatsApp Business existente** (coexistência).
3. Chega uma mensagem no WhatsApp Business dele: tocar em **Conectar** e
   confirmar. Se pedir código, ele digita o código que chegou no celular.
4. Ele autoriza compartilhar histórico/contatos (opcional, mas ajuda o
   agente a conhecer os clientes) e cadastra o cartão para as tarifas da
   Meta (quase sempre fica nas 1.000 grátis).
5. **Teste ao vivo:** você manda uma mensagem de outro número para o
   WhatsApp do negócio ("oi, quanto custa X?") e os dois veem o agente
   responder em segundos, com o preço certo.
6. Mostrar no painel: a conversa apareceu na aba WhatsApp. Ensinar a regra
   de ouro: **"se você responder pelo celular, o agente pausa naquela
   conversa por 12h; se ele não souber algo, ele te chama"** (conversa
   aparece em "precisando de humano").
7. Avisar os limites honestos: listas de transmissão do app param de
   funcionar na coexistência; abrir o app pelo menos a cada ~14 dias;
   fora da janela de 24h desde a última mensagem do cliente, só dá para
   iniciar conversa com modelo aprovado (utilidade/marketing, tarifado).

**Depois:** mensalidade R$ 0,00 no Pix/boleto; acompanhar no painel
conversas precisando de humano e agendamentos pedidos.

---

## Parte D — Checklist de configuração do agente por nicho

Coletar do dono antes de ligar o agente. Sem isso, o agente não inventa —
ele chama o dono (e isso em excesso irrita o cliente final).

**Para todos os nichos:**
- [ ] Nome do negócio, cidade/bairro e endereço (se atende no local)
- [ ] Horários de funcionamento (inclusive almoço, sábado/domingo)
- [ ] Serviços/produtos com preço (lista fechada; preço "a partir de" ok)
- [ ] Formas de pagamento (Pix, cartão, dinheiro) e se parcela
- [ ] Tom de voz (formal, descontraído) e nome de quem o agente chama
      quando precisa de humano
- [ ] Perguntas que os clientes mais fazem (5–10) com a resposta certa
- [ ] O que o agente **nunca** deve prometer/responder

**Barbearia:** serviços e preços (corte, barba, combo), duração média,
dias/horários de pico, se aceita encaixe, política de falta/atraso.
**Clínica/dentista:** especialidades, convênios aceitos, valor da consulta/
avaliação, urgência (o que fazer fora do horário), documentos para levar.
**Pet shop:** banho/tosa por porte e preço, rações/marcas em estoque,
entrega (bairros, taxa, prazo) ou só retirada, horário de entrega.
**Loja de roupa:** categorias, tamanhos, troca/devolução, reserva de peça,
entrega/envio (prazo e custo), formas de pagamento e parcelamento.
**Oficina:** serviços que faz e que **não** faz, orçamento (grátis ou pago),
prazo médio, guincho/socorro, garantia do serviço.
**Delivery:** cardápio com preços, bairros e taxa de entrega, tempo médio,
pedido mínimo, horário da cozinha.

---

## Resumo do que depende de você (nesta ordem)

1. Criar o app na Meta com o caso de uso WhatsApp (Parte A, Passo 1–2) e
   me passar o **Phone number ID** e o **WABA ID** (não são segredos).
2. Cadastrar o webhook com a URL e o token de verificação acima e assinar
   **messages** + **smb_message_echoes** (Passo 3).
3. No Supabase, substituir `WHATSAPP_APP_SECRET` pelo App Secret real e
   criar `WHATSAPP_ACCESS_TOKEN` com o token da Meta (Passo 4) — sem colar
   nada no chat. Me avisar "segredos colocados".
4. Decidir a Parte B (Tech Provider próprio x provedor parceiro) — e, se
   for Tech Provider, preparar os documentos da empresa para a verificação.
5. Confirmar os preços finais (R$ 0,00 + R$ 0,00/mês) e como receber o Pix
   no fechamento enquanto a Efí não libera.
