# Painel unificado Nexaflow + Trex (2026-12-13)

Publicado em https://seu-projeto.vercel.app/app.html
(deploy dpl_BFWFrEDiej3QEcUHkB5s8jKm9UK1, produção, READY).
Login: conta admin (profiles.role='admin'); sem login vai para login.html,
usuário comum vai para cliente.html.

## Abas
- Visão geral: cards Nexaflow (leads com contato, conversas, perfis) e
  Trex (jogadores, gemas/moedas em circulação, pedidos, valor pago, denúncias).
- Nexaflow: leads com contato (vazios ocultos com contador, opção de mostrar),
  busca, exportar CSV, mudar status; conversas recentes; estado das automações
  (texto honesto datado, não é leitura ao vivo).
- Trex Crypton: jogadores/ranking com moedas e gemas (só leitura), denúncias.
- Transações: pedidos de gemas com filtro pendentes/pagas/desaprovadas/todas,
  busca, botões Aprovar/Desaprovar nos pendentes com modal de confirmação;
  movimentações da carteira; seção de cobranças Nexaflow vazia e honesta
  (Efí ainda não ativada, sem tabela de pagamentos).

## Aprovar / desaprovar (segurança)
- RPCs `admin_approve_order` / `admin_reject_order` (SECURITY DEFINER,
  exigem private.is_admin(); execute só para authenticated).
- Aprovar chama `trex_world_confirm_order` (idempotente — 2 cliques creditam 1x).
- Desaprovar chama `trex_world_mark_order_refund` 'cancelado' (só pendente,
  sem creditar). service_role nunca vai ao navegador.
- Decisão registrada em `admin_order_decisions` (quem/quando), visível na lista.
- SQL: `rpc-admin-transacoes.sql`; políticas de leitura admin do Trex:
  `politicas-admin-leitura-trex.sql`; backup anterior: `politicas-antes.json`.
- Backup do painel antigo: `../site/backup-painel-2026-12-13/`
  (inclui sb-part1..4.js recuperados da produção — não estavam no src local;
  agora estão em `../site/src/` para o deploy não quebrar o login).

## Teste feito (2026-12-13)
Usuário/jogador de teste descartável + 2 pedidos de teste, via
`teste-transacoes.sql`: aprovar 2x creditou 100 gemas uma vez só;
desaprovar cancelou sem creditar; RPC de admin recusou chamada sem admin
('not_admin'); limpeza total depois (resíduo 0, pedidos reais intactos: 17).
JS do painel validado com node --check; páginas ao vivo conferidas (200,
app.html idêntico ao local). Falta FELIPE confirmar logado como admin a
leitura dos dados e um aprovar/desaprovar real pela tela.
