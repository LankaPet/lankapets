-- ============================================================================
-- 0030_correos_reservas.sql
-- LankaPets v2.0
-- Envio automatico de correos de confirmacion al crear una reserva y
-- recordatorio diario a las 09:00 AM (America/Santiago) via pg_net + pg_cron.
-- ============================================================================

-- Extensiones necesarias para llamadas HTTP asincronas y tareas programadas
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Columna para registrar cuando se envio el recordatorio del dia
alter table public.reservas
  add column if not exists recordatorio_enviado_at timestamptz;

create index if not exists reservas_recordatorio_pendiente_idx
  on public.reservas (inicio)
  where estado = 'confirmada' and recordatorio_enviado_at is null;

-- Configuracion interna (esquema private: inaccesible via PostgREST / clientes)
create table if not exists private.notificaciones_config (
  id boolean primary key default true check (id),
  edge_function_url text not null default '',
  webhook_secret text not null default '',
  updated_at timestamptz not null default now()
);

insert into private.notificaciones_config (id)
values (true)
on conflict do nothing;

revoke all on table private.notificaciones_config from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Trigger: al insertar una reserva confirmada, notifica a la Edge Function
-- ---------------------------------------------------------------------------
create or replace function private.notificar_reserva_confirmada()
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
  if new.estado <> 'confirmada' then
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
        'tipo', 'confirmacion',
        'reserva_id', new.id
      ),
      timeout_milliseconds := 10000
    );
  exception
    when others then
      -- Nunca abortar la creacion de una reserva por fallo en la notificacion
      null;
  end;

  return new;
end;
$$;

revoke all on function private.notificar_reserva_confirmada() from public, anon, authenticated;

drop trigger if exists trg_reservas_correo_confirmacion on public.reservas;
create trigger trg_reservas_correo_confirmacion
  after insert on public.reservas
  for each row
  execute function private.notificar_reserva_confirmada();

-- ---------------------------------------------------------------------------
-- Funcion diaria: envia recordatorio a las 09:00 AM (America/Santiago)
-- ---------------------------------------------------------------------------
create or replace function private.disparar_recordatorios_reservas(
  p_forzar boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_hora_chile int;
  v_hay_pendientes boolean;
begin
  v_hora_chile := extract(hour from (now() at time zone 'America/Santiago'))::int;
  if not p_forzar and v_hora_chile <> 9 then
    return;
  end if;

  select edge_function_url, webhook_secret
    into v_url, v_secret
  from private.notificaciones_config
  where id = true;

  if nullif(trim(v_url), '') is null or nullif(trim(v_secret), '') is null then
    return;
  end if;

  select exists (
    select 1
    from public.reservas r
    join public.clientes c on c.id = r.cliente_id
    where r.estado = 'confirmada'
      and r.recordatorio_enviado_at is null
      and nullif(trim(c.email::text), '') is not null
      and (r.inicio at time zone 'America/Santiago')::date = (now() at time zone 'America/Santiago')::date
  ) into v_hay_pendientes;

  if not v_hay_pendientes then
    return;
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', v_secret
    ),
    body := jsonb_build_object('tipo', 'recordatorio_diario'),
    timeout_milliseconds := 15000
  );
end;
$$;

revoke all on function private.disparar_recordatorios_reservas(boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Programacion pg_cron: corre a las 12:00 y 13:00 UTC todos los dias.
-- La funcion filtra exactamente las 09:00 AM en America/Santiago (cubre verano UTC-3 e invierno UTC-4).
-- ---------------------------------------------------------------------------
do $$
declare
  v_jobid bigint;
begin
  for v_jobid in
    select jobid from cron.job where jobname = 'lankapets_recordatorios_reservas_09h'
  loop
    perform cron.unschedule(v_jobid);
  end loop;
end;
$$;

select cron.schedule(
  'lankapets_recordatorios_reservas_09h',
  '0 12,13 * * *',
  $$select private.disparar_recordatorios_reservas(false);$$
);
