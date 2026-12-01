-- ============================================================================
-- 0034_permisos_admin_usuarios_service_role.sql
-- LankaPets v2.0
-- Otorga a service_role los permisos necesarios para que la Edge Function
-- admin-usuarios pueda gestionar perfiles y limpiar fichas de cliente creadas
-- por el trigger de alta en auth.users.
-- ============================================================================

grant select, insert, update, delete on public.perfiles to service_role;
grant select, delete on public.clientes to service_role;
