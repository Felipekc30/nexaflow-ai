-- Nexaflow AI — integração WhatsApp (2026-12-13)
-- Modelo: "funcionário que atende e vende no WhatsApp do negócio, 24h"
-- (instalação R$ 0,00 + R$ 0,00/mês; instalação remota via coexistência oficial da Meta).
--
-- Backup anterior: backup-antes-whatsapp-2026-12-13.json (tabelas, políticas e RLS).
-- Revisão de RLS: nenhuma leitura pública. Admin (private.is_admin()) lê tudo;
-- o cliente (owner_id) lê só os dados do próprio negócio. Escrita pelo navegador:
-- nenhuma (só admin pode inserir/atualizar/excluir). A Edge Function whatsapp-webhook
-- escreve com service_role no servidor (nunca exposto ao navegador).

create table if not exists public.whatsapp_clients (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references public.profiles(id) on delete set null,
  business_name text not null,
  niche text,
  whatsapp_number text not null unique,          -- só dígitos, com DDI (ex.: 0000000000000)
  phone_number_id text unique,                   -- ID do número na Cloud API da Meta
  waba_id text,                                  -- WhatsApp Business Account ID
  status text not null default 'aguardando_conexao'
    check (status in ('aguardando_conexao','conectado','pausado','desconectado')),
  agent_enabled boolean not null default true,
  agent_config jsonb not null default '{}'::jsonb,
    -- agent_config: { tom, saudacao, servicos:[{nome,preco}], horarios, faq:[{pergunta,resposta}],
    --                 endereco, formas_pagamento, instrucoes_extra }
  installation_fee_cents integer not null default 49700,
  monthly_fee_cents integer not null default 19700,
  plan_status text not null default 'pendente'
    check (plan_status in ('pendente','ativo','inadimplente','cancelado')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.whatsapp_conversations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.whatsapp_clients(id) on delete cascade,
  contact_wa_id text not null,                   -- número do cliente final (só dígitos, com DDI)
  contact_name text,
  status text not null default 'aberta'
    check (status in ('aberta','precisa_humano','pausada_dono','fechada')),
  agent_paused_until timestamptz,                -- dono respondeu pelo celular -> agente pausa
  last_message_at timestamptz,
  last_inbound_at timestamptz,                   -- abre a janela de 24h da Meta
  unread_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, contact_wa_id)
);

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.whatsapp_clients(id) on delete cascade,
  conversation_id uuid not null references public.whatsapp_conversations(id) on delete cascade,
  wa_message_id text unique,                     -- idempotência (wamid.* da Meta)
  direction text not null check (direction in ('inbound','outbound')),
  sender text not null check (sender in ('cliente','agente','dono','sistema')),
  message_type text not null default 'text',
  content text,
  status text not null default 'recebido'
    check (status in ('recebido','enviado','entregue','lido','falhou','simulada')),
  raw jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.whatsapp_appointments (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.whatsapp_clients(id) on delete cascade,
  conversation_id uuid references public.whatsapp_conversations(id) on delete set null,
  contact_wa_id text not null,
  contact_name text,
  service text,
  requested_for timestamptz,
  requested_text text,                           -- o que o cliente pediu, nas palavras dele
  status text not null default 'solicitado'
    check (status in ('solicitado','confirmado','cancelado','concluido')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists whatsapp_conversations_client_idx
  on public.whatsapp_conversations (client_id, last_message_at desc);
create index if not exists whatsapp_conversations_status_idx
  on public.whatsapp_conversations (status, last_message_at desc);
create index if not exists whatsapp_messages_conversation_idx
  on public.whatsapp_messages (conversation_id, created_at);
create index if not exists whatsapp_appointments_client_idx
  on public.whatsapp_appointments (client_id, status, created_at desc);

-- ---------- RLS ----------
alter table public.whatsapp_clients enable row level security;
alter table public.whatsapp_conversations enable row level security;
alter table public.whatsapp_messages enable row level security;
alter table public.whatsapp_appointments enable row level security;

drop policy if exists whatsapp_clients_select on public.whatsapp_clients;
create policy whatsapp_clients_select on public.whatsapp_clients
  for select to authenticated
  using (owner_id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists whatsapp_clients_write_admin on public.whatsapp_clients;
create policy whatsapp_clients_write_admin on public.whatsapp_clients
  for all to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

drop policy if exists whatsapp_conversations_select on public.whatsapp_conversations;
create policy whatsapp_conversations_select on public.whatsapp_conversations
  for select to authenticated
  using ((select private.is_admin()) or exists (
    select 1 from public.whatsapp_clients c
    where c.id = whatsapp_conversations.client_id and c.owner_id = (select auth.uid())));

drop policy if exists whatsapp_conversations_write_admin on public.whatsapp_conversations;
create policy whatsapp_conversations_write_admin on public.whatsapp_conversations
  for all to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

drop policy if exists whatsapp_messages_select on public.whatsapp_messages;
create policy whatsapp_messages_select on public.whatsapp_messages
  for select to authenticated
  using ((select private.is_admin()) or exists (
    select 1 from public.whatsapp_clients c
    where c.id = whatsapp_messages.client_id and c.owner_id = (select auth.uid())));

drop policy if exists whatsapp_messages_write_admin on public.whatsapp_messages;
create policy whatsapp_messages_write_admin on public.whatsapp_messages
  for all to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

drop policy if exists whatsapp_appointments_select on public.whatsapp_appointments;
create policy whatsapp_appointments_select on public.whatsapp_appointments
  for select to authenticated
  using ((select private.is_admin()) or exists (
    select 1 from public.whatsapp_clients c
    where c.id = whatsapp_appointments.client_id and c.owner_id = (select auth.uid())));

drop policy if exists whatsapp_appointments_write_admin on public.whatsapp_appointments;
create policy whatsapp_appointments_write_admin on public.whatsapp_appointments
  for all to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

-- ---------- Seed: cliente nº 1 = a própria Nexaflow ----------
insert into public.whatsapp_clients
  (owner_id, business_name, niche, whatsapp_number, status, plan_status, agent_config, notes)
values (
  (select id from public.profiles where role = 'admin' order by created_at limit 1),
  'Nexaflow AI',
  'tecnologia',
  '0000000000000',
  'aguardando_conexao',
  'ativo',
  jsonb_build_object(
    'tom', 'direto, simpático e profissional; frases curtas, como conversa de WhatsApp',
    'saudacao', 'Olá! Aqui é o atendimento da Nexaflow AI. Como posso te ajudar?',
    'servicos', jsonb_build_array(jsonb_build_object(
      'nome', 'Funcionário de IA no WhatsApp do seu negócio (atende e vende 24h)',
      'preco', 'instalação R$ 0,00 (única) + R$ 0,00/mês')),
    'horarios', 'Atendimento pelo WhatsApp 24 horas, todos os dias.',
    'faq', jsonb_build_array(
      jsonb_build_object('pergunta', 'Como funciona?',
        'resposta', 'Instalamos um agente de IA no WhatsApp do seu negócio, configurado com seus serviços, preços e horários. Ele responde na hora, tira dúvidas, agenda e chama você quando precisa de uma pessoa.'),
      jsonb_build_object('pergunta', 'Preciso trocar de número?',
        'resposta', 'Não. O agente trabalha no mesmo número que você já usa no WhatsApp Business, e você continua vendo e podendo responder as conversas pelo celular.'),
      jsonb_build_object('pergunta', 'Como instalo se estou em outra cidade?',
        'resposta', 'A instalação é remota: você recebe um link de conexão, confirma um código no celular e em cerca de 15 minutos está funcionando.')),
    'formas_pagamento', 'Pix',
    'instrucoes_extra', 'Objetivo: qualificar o interessado (qual o negócio, cidade e maior dor no atendimento) e convidar para uma demonstração. Não prometa resultado garantido de vendas.'
  ),
  'Cliente nº 1 (teste): número comercial do FELIPE. Aguardando conexão oficial na Meta.'
)
on conflict (whatsapp_number) do nothing;
