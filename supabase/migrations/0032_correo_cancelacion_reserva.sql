-- ============================================================================
-- 0032_correo_cancelacion_reserva.sql
-- LankaPets v2.0
-- Envia correo automatico al cliente cada vez que una reserva pasa a estado
-- 'cancelada' (cancelada por el cliente, vendedor o maestro).
-- ============================================================================

create or replace function private.notificar_reserva_cancelada()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_email text;
begin
  if new.estado <> 'cancelada' or old.estado = 'cancelada' then
    return new;
  end if;

  select edge_function_url, webhook_secret
    into v_url, v_secret
  from private.notificaciones_config
  where id = true;

  if nullif(trim(v_url), '') is null or nullif(trim(v_secret), '') is null then
    return new;
  end if;

  select nullif(trim(c.email::text), '')
    into v_email
  from public.clientes c
  where c.id = new.cliente_id;

  if v_email is null then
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
        'tipo', 'cancelacion',
        'reserva_id', new.id
      ),
      timeout_milliseconds := 10000
    );
  exception
    when others then
      -- Nunca abortar una cancelacion por fallo de red en la notificacion
      null;
  end;

  return new;
end;
$$;

revoke all on function private.notificar_reserva_cancelada() from public, anon, authenticated;

drop trigger if exists trg_reservas_correo_cancelacion on public.reservas;
create trigger trg_reservas_correo_cancelacion
  after update of estado on public.reservas
  for each row
  when (old.estado is distinct from 'cancelada' and new.estado = 'cancelada')
  execute function private.notificar_reserva_cancelada();
