-- ============================================================================
-- 0035_dashboard_stock_bajo_excluye_agotados.sql
-- LankaPets v2.0
-- Ajusta dashboard_resumen para que stock_bajo cuente productos con stock
-- entre 1 y 3 (sin incluir los agotados con stock = 0), coincidiendo 1 a 1
-- con las etiquetas 'bajo' y 'agotado' de la pestana Inventario.
-- ============================================================================

create or replace function public.dashboard_resumen(
  p_desde timestamptz,
  p_hasta timestamptz
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with ventas as (
    select
      coalesce(sum(case when ven.tipo = 'venta' then vi.total_linea else -vi.total_linea end), 0)::bigint as total,
      coalesce(sum(case when ven.tipo = 'venta' then vi.precio_unitario_neto * vi.cantidad else -vi.precio_unitario_neto * vi.cantidad end), 0)::bigint as neto,
      coalesce(sum(case when ven.tipo = 'venta' then vi.iva_unitario * vi.cantidad else -vi.iva_unitario * vi.cantidad end), 0)::bigint as iva,
      coalesce(sum(case when ven.tipo = 'venta' then vi.cantidad else -vi.cantidad end), 0)::bigint as unidades
    from public.venta_items vi
    join public.ventas ven on ven.id = vi.venta_id
    where ven.estado = 'completada'
      and ven.created_at >= p_desde
      and ven.created_at < p_hasta
  ),
  documentos as (
    select
      count(*) filter (where tipo = 'venta')::bigint as ventas,
      count(*) filter (where tipo = 'devolucion')::bigint as devoluciones
    from public.ventas
    where estado = 'completada'
      and created_at >= p_desde
      and created_at < p_hasta
  ),
  reservas as (
    select
      count(*)::bigint as total,
      count(*) filter (where estado = 'confirmada')::bigint as confirmadas,
      count(*) filter (where estado = 'completada')::bigint as completadas
    from public.reservas
    where inicio >= p_desde
      and inicio < p_hasta
  ),
  inventario as (
    select
      count(*)::bigint as productos,
      coalesce(sum(stock), 0)::bigint as stock_total,
      count(*) filter (where stock > 0 and stock <= 3)::bigint as stock_bajo,
      count(*) filter (where stock = 0)::bigint as agotados
    from public.productos
    where activo
  )
  select jsonb_build_object(
    'ventas', (select to_jsonb(ventas) from ventas),
    'documentos', (select to_jsonb(documentos) from documentos),
    'reservas', (select to_jsonb(reservas) from reservas),
    'inventario', (select to_jsonb(inventario) from inventario)
  );
$$;

revoke all on function public.dashboard_resumen(timestamptz, timestamptz) from public;
revoke execute on function public.dashboard_resumen(timestamptz, timestamptz) from anon;
grant execute on function public.dashboard_resumen(timestamptz, timestamptz) to authenticated;
