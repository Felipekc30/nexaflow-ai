-- Painel unificado Nexaflow + Trex (2026-12-13)
-- Leitura SOMENTE para admin (private.is_admin(), role='admin' em profiles).
-- Não abre leitura pública nem para usuário comum; não altera economia/RPCs.
-- Backup das políticas anteriores: politicas-antes.json (mesma pasta).

create policy trex_world_wallets_select_admin
  on public.trex_world_wallets
  for select to authenticated
  using ((select private.is_admin()));

create policy trex_world_orders_select_admin
  on public.trex_world_orders
  for select to authenticated
  using ((select private.is_admin()));

create policy trex_world_transactions_select_admin
  on public.trex_world_transactions
  for select to authenticated
  using ((select private.is_admin()));

create policy trex_world_reports_select_admin
  on public.trex_world_reports
  for select to authenticated
  using ((select private.is_admin()));
