-- Teste ponta a ponta (2026-12-13) com payloads no formato oficial da Meta,
-- assinados com o WHATSAPP_APP_SECRET provisório. Resultados:
--  GET verificação: 200 com challenge; token errado: 403.
--  POST mensagem de "cliente final" p/ 0000000000000: gravou conversa,
--    IA respondeu com preço/instalação da config (R$ 0,00 + R$ 0,00/mês),
--    resposta registrada como "simulada" (sem token da Meta, nada enviado).
--  POST repetido (mesmo wamid): {"duplicate": ...}, sem duplicar.
--  POST assinatura inválida: 401 invalid_signature.
--  POST pedido de agendamento: resposta + whatsapp_appointments 'solicitado'.
--  POST smb_message_echoes (dono respondeu): conversa 'pausada_dono' por 12h.
-- Limpeza dos dados de teste (contatos 0000000000000/0002):
delete from public.whatsapp_conversations
where contact_wa_id in ('0000000000000','0000000000000');
-- mensagens e agendamentos de teste somem junto (cascade / conversa removida).
delete from public.whatsapp_appointments where contact_wa_id in ('0000000000000','0000000000000');
