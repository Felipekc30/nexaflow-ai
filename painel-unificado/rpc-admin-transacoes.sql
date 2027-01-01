-- Painel unificado: aprovar/desaprovar pedidos de gemas (2026-12-13)
-- Segurança: RPCs SECURITY DEFINER que exigem private.is_admin()
-- (profiles.role='admin'). service_role NUNCA vai ao navegador.
-- Aprovar chama trex_world_confirm_order (idempotente: aprovar 2x não
-- credita 2x). Desaprovar usa trex_world_mark_order_refund 'cancelado'
-- (só cancela pedido pendente, sem creditar nada).
-- Decisões ficam registradas em admin_order_decisions (quem/quando).

create table if not exists public.admin_order_decisions (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.trex_world_orders(id),
  decision text not null check (decision in ('aprovado', 'desaprovado')),
  decided_by uuid not null,
  decided_at timestamptz not null default now(),
  unique (order_id, decision)
);
alter table public.admin_order_decisions enable row level security;

drop policy if exists admin_order_decisions_select_admin on public.admin_order_decisions;
create policy admin_order_decisions_select_admin
  on public.admin_order_decisions
  for select to authenticated
  using ((select private.is_admin()));
-- Sem política de INSERT/UPDATE/DELETE: só as RPCs abaixo escrevem.

create or replace function public.admin_approve_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_result jsonb;
begin
  if not (select private.is_admin()) then
    raise exception 'not_admin';
  end if;
  select status into v_status from public.trex_world_orders
   where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_status = 'pago' then
    return jsonb_build_object('order_id', p_order_id, 'status', 'pago',
                              'duplicate', true);
  end if;
  if v_status <> 'pendente' then
    raise exception 'order_not_payable:%', v_status;
  end if;
  v_result := public.trex_world_confirm_order(
    p_order_id, 'manual-admin:' || p_order_id::text, 'painel-admin');
  insert into public.admin_order_decisions (order_id, decision, decided_by)
  values (p_order_id, 'aprovado', (select auth.uid()))
  on conflict (order_id, decision) do nothing;
  return v_result;
end;
$function$;

create or replace function public.admin_reject_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_result jsonb;
begin
  if not (select private.is_admin()) then
    raise exception 'not_admin';
  end if;
  select status into v_status from public.trex_world_orders
   where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_status = 'cancelado' then
    return jsonb_build_object('order_id', p_order_id, 'status', 'cancelado',
                              'duplicate', true);
  end if;
  if v_status <> 'pendente' then
    raise exception 'order_not_rejectable:%', v_status;
  end if;
  v_result := public.trex_world_mark_order_refund(
    p_order_id, 'manual-admin:' || p_order_id::text, 'painel-admin',
    'cancelado');
  insert into public.admin_order_decisions (order_id, decision, decided_by)
  values (p_order_id, 'desaprovado', (select auth.uid()))
  on conflict (order_id, decision) do nothing;
  return v_result;
end;
$function$;

revoke all on function public.admin_approve_order(uuid) from public, anon;
revoke all on function public.admin_reject_order(uuid) from public, anon;
grant execute on function public.admin_approve_order(uuid) to authenticated;
grant execute on function public.admin_reject_order(uuid) to authenticated;
