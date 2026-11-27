-- ============================================================================
-- 0031_permisos_correos_service_role.sql
-- LankaPets v2.0
-- Otorga a service_role los permisos minimos para que la Edge Function
-- enviar-correo-reserva pueda leer los datos de la reserva y marcar el
-- recordatorio diario como enviado.
-- ============================================================================

grant usage on schema public to service_role;
grant select on public.reservas, public.clientes, public.profesionales, public.mascotas to service_role;
grant update (recordatorio_enviado_at) on public.reservas to service_role;
