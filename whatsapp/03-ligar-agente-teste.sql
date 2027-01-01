-- 2026-12-13: FELIPE colocou a chave real em WHATSAPP_APP_SECRET e o webhook
-- da Meta foi cadastrado/verificado (messages assinado).
-- Liga SOMENTE o agente do cliente de teste da Meta, copiando a config
-- coerente da Nexaflow (oferta R$ 0,00 + R$ 0,00/mês, instalação remota,
-- sem promessa garantida). O seed do número real fica intacto.
update public.whatsapp_clients
set agent_enabled = true,
    status = 'conectado',
    agent_config = (
      select agent_config from public.whatsapp_clients
      where whatsapp_number = '0000000000000'
    ),
    updated_at = now()
where whatsapp_number = '15551392873'
  and phone_number_id = '0000000000000'
returning business_name, whatsapp_number, phone_number_id, status, agent_enabled;
