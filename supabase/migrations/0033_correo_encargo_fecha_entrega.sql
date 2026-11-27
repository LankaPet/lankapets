-- ============================================================================
-- 0033_correo_encargo_fecha_entrega.sql
-- LankaPets v2.0
-- Envia correo automatico al cliente cuando se define (o actualiza) la fecha
-- de entrega/disponibilidad de un encargo pendiente.
-- ============================================================================

-- Permisos minimos de lectura para service_role en la Edge Function
grant select on public.encargos_productos, public.productos, public.perfiles to service_role;

create or replace function private.notificar_encargo_fecha_entrega()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if new.fecha_entrega is null
     or new.fecha_entrega is not distinct from old.fecha_entrega
     or new.estado <> 'pendiente' then
    return new;
  end if;

  select edge_function_url, webhook_secret
    into v_url, v_secret
  from private.notificaciones_config
  where id = true;

  if nullif(trim(v_url), '') is null or nullif(trim(v_secret), '') is null then
    return new;
  end if;

  begin
    perform net.http_post(
      url := v_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-webhook-secret', v_secret
      ),
      body := jsonb_build_object(
        'tipo', 'encargo_fecha',
        'encargo_id', new.id
      ),
      timeout_milliseconds := 10000
    );
  exception
    when others then
      -- Nunca abortar la programacion de entrega por fallo de red
      null;
  end;

  return new;
end;
$$;

revoke all on function private.notificar_encargo_fecha_entrega() from public, anon, authenticated;

drop trigger if exists trg_encargos_correo_fecha_entrega on public.encargos_productos;
create trigger trg_encargos_correo_fecha_entrega
  after update of fecha_entrega on public.encargos_productos
  for each row
  when (
    new.fecha_entrega is not null
    and new.fecha_entrega is distinct from old.fecha_entrega
    and new.estado = 'pendiente'
  )
  execute function private.notificar_encargo_fecha_entrega();
