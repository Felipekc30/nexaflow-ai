do $$
declare
  v_player uuid := '00000000-0000-4000-8000-0000000000aa';
  v_o1 uuid; v_o2 uuid; v_r jsonb; v_gems bigint; v_status text;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  values (v_player, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'contato@exemplo.com', '', now(), now(), now())
  on conflict (id) do nothing;
  insert into public.trex_players (id, username, referral_code) values (v_player, '__teste_painel__', 'TESTEPAINEL')
  on conflict (id) do nothing;
  insert into public.trex_world_wallets (player_id, coins, gems) values (v_player, 0, 0)
  on conflict (player_id) do update set gems = 0;
  insert into public.trex_world_orders (player_id, product_id, gems_amount, price_cents, status, idempotency_key)
  values (v_player, 'teste-painel', 100, 490, 'pendente', 'teste-painel-1') returning id into v_o1;
  insert into public.trex_world_orders (player_id, product_id, gems_amount, price_cents, status, idempotency_key)
  values (v_player, 'teste-painel', 100, 490, 'pendente', 'teste-painel-2') returning id into v_o2;
  -- aprovar (mesmo caminho interno da RPC de admin) 2x: idempotente
  v_r := public.trex_world_confirm_order(v_o1, 'manual-admin:' || v_o1::text, 'painel-admin');
  v_r := public.trex_world_confirm_order(v_o1, 'manual-admin:' || v_o1::text, 'painel-admin');
  select gems into v_gems from public.trex_world_wallets where player_id = v_player;
  if v_gems <> 100 then raise exception 'teste falhou: gemas=% (esperado 100)', v_gems; end if;
  -- desaprovar pedido pendente: cancela sem creditar
  v_r := public.trex_world_mark_order_refund(v_o2, 'manual-admin:' || v_o2::text, 'painel-admin', 'cancelado');
  select status into v_status from public.trex_world_orders where id = v_o2;
  select gems into v_gems from public.trex_world_wallets where player_id = v_player;
  if v_status <> 'cancelado' or v_gems <> 100 then
    raise exception 'teste falhou: status=% gemas=%', v_status, v_gems;
  end if;
  -- RPC de admin sem login admin tem que recusar
  begin
    perform public.admin_approve_order(v_o1);
    raise exception 'teste falhou: admin_approve_order aceitou sem admin';
  exception when others then
    if sqlerrm <> 'not_admin' then raise; end if;
  end;
  -- limpeza total do teste
  delete from public.admin_order_decisions where order_id in (v_o1, v_o2);
  delete from public.trex_world_transactions where player_id = v_player;
  delete from public.trex_world_ledger where player_id = v_player;
  delete from public.trex_world_orders where player_id = v_player;
  delete from public.trex_world_wallets where player_id = v_player;
  delete from public.trex_players where id = v_player;
  delete from public.profiles where id = v_player;
  delete from public.leads where created_by = v_player;
  delete from auth.users where id = v_player;
  raise notice 'TESTE OK: aprovar idempotente (100 gemas), desaprovar cancela sem creditar, RPC recusa nao-admin, limpeza feita';
end $$;
