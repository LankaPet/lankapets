// ============================================================================
// Edge Function: enviar-correo-reserva
// LankaPets v2.0
// Envia correos de confirmacion inmediata y recordatorio del dia (09:00 Chile)
// mediante SMTP (Gmail). Autenticada con secreto interno x-webhook-secret.
// ============================================================================

import { createClient } from '@supabase/supabase-js';
import nodemailer from 'npm:nodemailer@6.9.16';

const TZ = 'America/Santiago';

interface ReservaRow {
  id: string;
  inicio: string;
  fin: string;
  estado: string;
  motivo: string | null;
  cancelada_motivo: string | null;
  recordatorio_enviado_at: string | null;
  clientes: {
    nombres: string;
    apellidos: string;
    email: string | null;
  } | null;
  profesionales: {
    nombre: string;
    especialidad: string | null;
    area: string;
  } | null;
  mascotas: {
    nombre: string;
    especie: string;
  } | null;
}

interface EncargoRow {
  id: string;
  perfil_id: string;
  cantidad: number;
  estado: string;
  notas: string | null;
  fecha_entrega: string | null;
  productos: {
    nombre: string;
  } | null;
  perfiles: {
    nombre_completo: string;
  } | null;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function secretoValido(recibido: string | null, esperado: string | undefined): boolean {
  if (!recibido || !esperado || recibido.length !== esperado.length) return false;
  let diff = 0;
  for (let i = 0; i < esperado.length; i++) {
    diff |= recibido.charCodeAt(i) ^ esperado.charCodeAt(i);
  }
  return diff === 0;
}

function escaparHtml(texto: string): string {
  const amp = '\u0026';
  return texto
    .replaceAll('&', `${amp}amp;`)
    .replaceAll('<', `${amp}lt;`)
    .replaceAll('>', `${amp}gt;`)
    .replaceAll('"', `${amp}quot;`)
    .replaceAll("'", `${amp}#39;`);
}

function formatearFechaLarga(iso: string): string {
  return new Intl.DateTimeFormat('es-CL', {
    timeZone: TZ,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(iso));
}

function formatearHora(iso: string): string {
  return new Intl.DateTimeFormat('es-CL', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

function etiquetaArea(area: string, especialidad: string | null): string {
  if (especialidad && especialidad.trim()) return especialidad.trim();
  const mapa: Record<string, string> = {
    veterinaria: 'Veterinaria',
    peluqueria: 'Peluqueria',
    estetica: 'Estetica',
    otro: 'Atencion',
  };
  return mapa[area] ?? area;
}

function rangoHoyChileUtc(): { desde: string; hasta: string } {
  // Fecha YYYY-MM-DD actual en America/Santiago
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = Number(partes.find((p) => p.type === 'year')!.value);
  const m = Number(partes.find((p) => p.type === 'month')!.value);
  const d = Number(partes.find((p) => p.type === 'day')!.value);

  function inicioDiaUtc(anio: number, mes: number, dia: number): Date {
    const guess = new Date(Date.UTC(anio, mes - 1, dia, 4, 0, 0));
    const localStr = new Intl.DateTimeFormat('en-US', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(guess);
    const [mdy, hms] = localStr.split(', ');
    const [mm, dd, yyyy] = mdy.split('/').map(Number);
    const [hh, mi, ss] = hms.split(':').map(Number);
    const asUtc = Date.UTC(yyyy, mm - 1, dd, hh === 24 ? 0 : hh, mi, ss);
    const offset = asUtc - guess.getTime();
    return new Date(Date.UTC(anio, mes - 1, dia, 0, 0, 0) - offset);
  }

  const desde = inicioDiaUtc(y, m, d);
  const manana = new Date(Date.UTC(y, m - 1, d + 1));
  const hasta = inicioDiaUtc(
    manana.getUTCFullYear(),
    manana.getUTCMonth() + 1,
    manana.getUTCDate(),
  );
  return { desde: desde.toISOString(), hasta: hasta.toISOString() };
}

function crearTransporter() {
  const host = Deno.env.get('SMTP_HOST') ?? 'smtp.gmail.com';
  const port = Number(Deno.env.get('SMTP_PORT') ?? '465');
  const user = Deno.env.get('SMTP_USER');
  const pass = Deno.env.get('SMTP_PASS');

  if (!user || !pass) {
    throw new Error('SMTP_USER o SMTP_PASS no configurados');
  }

  return {
    fromName: Deno.env.get('SMTP_FROM_NAME') ?? 'Lanka Pet Care',
    user,
    transporter: nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    }),
  };
}

function construirCorreo(
  tipo: 'confirmacion' | 'recordatorio' | 'cancelacion',
  reserva: ReservaRow,
  appUrl: string,
): { subject: string; text: string; html: string } {
  const cliente = reserva.clientes!;
  const profesional = reserva.profesionales!;
  const nombreCliente = `${cliente.nombres} ${cliente.apellidos}`.trim();
  const fechaLarga = formatearFechaLarga(reserva.inicio);
  const horaInicio = formatearHora(reserva.inicio);
  const horaFin = formatearHora(reserva.fin);
  const servicio = etiquetaArea(profesional.area, profesional.especialidad);
  const mascotaTxt = reserva.mascotas
    ? `${reserva.mascotas.nombre} (${reserva.mascotas.especie})`
    : null;
  const enlaceAgenda = `${appUrl.replace(/\/$/, '')}/#/agenda`;

  const esRecordatorio = tipo === 'recordatorio';
  const esCancelacion = tipo === 'cancelacion';

  const colorHeader = esCancelacion ? '#C93B4B' : '#177E89';
  const titulo = esCancelacion
    ? 'Tu hora ha sido cancelada'
    : esRecordatorio
      ? 'Recordatorio de tu hora para hoy'
      : 'Confirmacion de reserva de hora';
  const subject = esCancelacion
    ? `Hora cancelada: ${fechaLarga} a las ${horaInicio} - Lanka Pet Care`
    : esRecordatorio
      ? `Recordatorio: Hoy tienes tu hora a las ${horaInicio} - Lanka Pet Care`
      : `Reserva confirmada: ${fechaLarga} a las ${horaInicio} - Lanka Pet Care`;

  const intro = esCancelacion
    ? 'Te informamos que la siguiente reserva de hora en Lanka Pet Care ha sido cancelada:'
    : esRecordatorio
      ? 'Te recordamos que hoy tienes agendada una atencion en Lanka Pet Care.'
      : 'Tu reserva de hora en Lanka Pet Care ha quedado confirmada con los siguientes detalles:';

  const avisoPie = esCancelacion
    ? 'Si deseas reagendar, puedes elegir un nuevo horario disponible desde la seccion Agenda de nuestra aplicacion.'
    : esRecordatorio
      ? 'Si no puedes asistir, por favor cancela tu hora con anticipacion para liberar el espacio para otro paciente.'
      : 'Si necesitas cancelar o revisar tu reserva, puedes hacerlo desde la seccion Agenda de nuestra aplicacion.';

  const textoBoton = esCancelacion ? 'Agendar una nueva hora' : 'Ver o cancelar mi hora';

  const filasDetalle = [
    ['Fecha', fechaLarga],
    ['Horario', `${horaInicio} - ${horaFin}`],
    ['Servicio', servicio],
    ['Profesional', profesional.nombre],
    ...(mascotaTxt ? [['Mascota', mascotaTxt]] : []),
    ...(reserva.motivo ? [['Motivo', reserva.motivo]] : []),
    ...(esCancelacion && reserva.cancelada_motivo
      ? [['Motivo cancelacion', reserva.cancelada_motivo]]
      : []),
  ];

  const text = [
    `Hola ${nombreCliente},`,
    '',
    intro,
    '',
    ...filasDetalle.map(([k, v]) => `- ${k}: ${v}`),
    '',
    avisoPie,
    `${textoBoton}: ${enlaceAgenda}`,
    '',
    'Lanka Pet Care',
  ].join('\n');

  const filasHtml = filasDetalle
    .map(
      ([k, v]) => `
        <tr>
          <td style="padding:8px 12px;color:#566D73;font-size:14px;border-bottom:1px solid #DCE7EA;width:140px;">${escaparHtml(k)}</td>
          <td style="padding:8px 12px;color:#12262A;font-size:14px;font-weight:600;border-bottom:1px solid #DCE7EA;">${escaparHtml(v)}</td>
        </tr>`,
    )
    .join('');

  const bloqueAlerta = esRecordatorio
    ? `<div style="margin:20px 0;padding:14px 16px;background:#FFF7ED;border-left:4px solid #D9822B;border-radius:6px;color:#7C2D12;font-size:14px;line-height:1.5;">
         <strong>¿No puedes asistir?</strong> Por favor cancela tu hora desde la aplicacion para liberar el espacio a otro paciente.
       </div>`
    : esCancelacion
      ? `<div style="margin:20px 0;padding:14px 16px;background:#FEF2F2;border-left:4px solid #C93B4B;border-radius:6px;color:#7F1D1D;font-size:14px;line-height:1.5;">
           ${escaparHtml(avisoPie)}
         </div>`
      : `<p style="margin:18px 0 0;color:#566D73;font-size:13px;line-height:1.5;">
           ${escaparHtml(avisoPie)}
         </p>`;

  const html = `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:0;background:#F4F8F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #DCE7EA;">
            <tr>
              <td style="background:${colorHeader};padding:22px 24px;color:#FFFFFF;">
                <div style="font-size:13px;opacity:0.9;letter-spacing:0.4px;">LANKA PET CARE</div>
                <h1 style="margin:6px 0 0;font-size:20px;font-weight:700;">${escaparHtml(titulo)}</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;">
                <p style="margin:0 0 12px;color:#12262A;font-size:15px;">Hola <strong>${escaparHtml(nombreCliente)}</strong>,</p>
                <p style="margin:0 0 18px;color:#334E54;font-size:14px;line-height:1.5;">${escaparHtml(intro)}</p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;background:#F9FCFC;border:1px solid #DCE7EA;border-radius:8px;">
                  ${filasHtml}
                </table>
                ${bloqueAlerta}
                <div style="margin-top:22px;text-align:center;">
                  <a href="${escaparHtml(enlaceAgenda)}" style="display:inline-block;background:#177E89;color:#FFFFFF;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:14px;font-weight:600;">
                    ${escaparHtml(textoBoton)}
                  </a>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:14px 24px;background:#F4F8F9;color:#566D73;font-size:12px;text-align:center;">
                Correo enviado automaticamente por Lanka Pet Care.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}

function formatearFechaSoloDia(fechaYmd: string): string {
  // Usar mediodia UTC evita desplazamientos de dia en America/Santiago
  const iso = fechaYmd.includes('T') ? fechaYmd : `${fechaYmd}T12:00:00Z`;
  return formatearFechaLarga(iso);
}

function construirCorreoEncargo(
  encargo: EncargoRow,
  appUrl: string,
): { subject: string; text: string; html: string } {
  const nombreCliente = encargo.perfiles?.nombre_completo?.trim() || 'cliente';
  const producto = encargo.productos?.nombre ?? 'Producto encargado';
  const fechaLarga = formatearFechaSoloDia(encargo.fecha_entrega!);
  const enlaceInicio = `${appUrl.replace(/\/$/, '')}/#/`;

  const subject = `Tu encargo estara disponible el ${fechaLarga} - Lanka Pet Care`;
  const intro = `Te informamos que el producto que encargaste en Lanka Pet Care estara disponible en la fecha definida a continuacion:`;

  const filasDetalle = [
    ['Producto', producto],
    ['Cantidad', String(encargo.cantidad)],
    ['Fecha disponible', fechaLarga],
    ...(encargo.notas ? [['Notas', encargo.notas]] : []),
  ];

  const text = [
    `Hola ${nombreCliente},`,
    '',
    intro,
    '',
    ...filasDetalle.map(([k, v]) => `- ${k}: ${v}`),
    '',
    `Puedes revisar el estado de tu encargo en nuestra aplicacion: ${enlaceInicio}`,
    '',
    'Lanka Pet Care',
  ].join('\n');

  const filasHtml = filasDetalle
    .map(
      ([k, v]) => `
        <tr>
          <td style="padding:8px 12px;color:#566D73;font-size:14px;border-bottom:1px solid #DCE7EA;width:140px;">${escaparHtml(k)}</td>
          <td style="padding:8px 12px;color:#12262A;font-size:14px;font-weight:600;border-bottom:1px solid #DCE7EA;">${escaparHtml(v)}</td>
        </tr>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:0;background:#F4F8F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #DCE7EA;">
            <tr>
              <td style="background:#177E89;padding:22px 24px;color:#FFFFFF;">
                <div style="font-size:13px;opacity:0.9;letter-spacing:0.4px;">LANKA PET CARE</div>
                <h1 style="margin:6px 0 0;font-size:20px;font-weight:700;">Tu producto encargado ya tiene fecha</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;">
                <p style="margin:0 0 12px;color:#12262A;font-size:15px;">Hola <strong>${escaparHtml(nombreCliente)}</strong>,</p>
                <p style="margin:0 0 18px;color:#334E54;font-size:14px;line-height:1.5;">${escaparHtml(intro)}</p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;background:#F9FCFC;border:1px solid #DCE7EA;border-radius:8px;">
                  ${filasHtml}
                </table>
                <div style="margin:20px 0;padding:14px 16px;background:#ECFDF5;border-left:4px solid #1E8E6A;border-radius:6px;color:#065F46;font-size:14px;line-height:1.5;">
                  Tu producto estara disponible a partir del <strong>${escaparHtml(fechaLarga)}</strong>.
                </div>
                <div style="margin-top:22px;text-align:center;">
                  <a href="${escaparHtml(enlaceInicio)}" style="display:inline-block;background:#177E89;color:#FFFFFF;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:14px;font-weight:600;">
                    Ver mis encargos
                  </a>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:14px 24px;background:#F4F8F9;color:#566D73;font-size:12px;text-align:center;">
                Correo enviado automaticamente por Lanka Pet Care.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}

const SELECT_RESERVA =
  'id, inicio, fin, estado, motivo, cancelada_motivo, recordatorio_enviado_at, clientes(nombres, apellidos, email), profesionales(nombre, especialidad, area), mascotas(nombre, especie)';

const SELECT_ENCARGO =
  'id, perfil_id, cantidad, estado, notas, fecha_entrega, productos(nombre), perfiles(nombre_completo)';

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return json({ error: 'Metodo no permitido' }, 405);
  }

  const webhookSecret = Deno.env.get('CORREO_WEBHOOK_SECRET');
  if (!secretoValido(req.headers.get('x-webhook-secret'), webhookSecret)) {
    return json({ error: 'No autorizado' }, 401);
  }

  let body: { tipo?: string; reserva_id?: string; encargo_id?: string; email?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'JSON invalido' }, 400);
  }

  const tipo = body.tipo;
  if (
    !tipo ||
    ![
      'confirmacion',
      'recordatorio',
      'cancelacion',
      'recordatorio_diario',
      'encargo_fecha',
      'prueba',
    ].includes(tipo)
  ) {
    return json({ error: 'Tipo invalido' }, 400);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const appUrl = Deno.env.get('APP_URL') ?? 'https://lankapet.github.io/lankapets/';

  let smtp;
  try {
    smtp = crearTransporter();
  } catch (err) {
    return json({ error: (err as Error).message }, 500);
  }

  const from = `"${smtp.fromName}" <${smtp.user}>`;

  try {
    if (tipo === 'prueba') {
      const destino = body.email?.trim();
      if (!destino) return json({ error: 'email requerido para prueba' }, 400);
      await smtp.transporter.sendMail({
        from,
        to: destino,
        subject: 'Prueba de notificaciones de agenda - Lanka Pet Care',
        text: 'El sistema de correos de reservas y recordatorios de Lanka Pet Care esta operativo.',
        html: '<p>El sistema de correos de reservas y recordatorios de <strong>Lanka Pet Care</strong> esta operativo.</p>',
      });
      return json({ ok: true, enviado_a: destino });
    }

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    if (tipo === 'confirmacion' || tipo === 'recordatorio' || tipo === 'cancelacion') {
      if (!body.reserva_id) return json({ error: 'reserva_id requerido' }, 400);

      const { data, error } = await admin
        .from('reservas')
        .select(SELECT_RESERVA)
        .eq('id', body.reserva_id)
        .single();

      if (error || !data) {
        return json({ error: 'Reserva no encontrada', detalle: error?.message }, 404);
      }

      const reserva = data as unknown as ReservaRow;
      const estadoEsperado = tipo === 'cancelacion' ? 'cancelada' : 'confirmada';
      if (reserva.estado !== estadoEsperado) {
        return json({ ok: true, omitido: `estado_no_${estadoEsperado}` });
      }
      const destino = reserva.clientes?.email?.trim();
      if (!destino) {
        return json({ ok: true, omitido: 'cliente_sin_email' });
      }
      if (!reserva.profesionales) {
        return json({ ok: true, omitido: 'sin_profesional' });
      }

      const correo = construirCorreo(tipo, reserva, appUrl);
      await smtp.transporter.sendMail({
        from,
        to: destino,
        subject: correo.subject,
        text: correo.text,
        html: correo.html,
      });

      if (tipo === 'recordatorio') {
        await admin
          .from('reservas')
          .update({ recordatorio_enviado_at: new Date().toISOString() })
          .eq('id', reserva.id);
      }

      return json({ ok: true, tipo, reserva_id: reserva.id, enviado_a: destino });
    }

    if (tipo === 'encargo_fecha') {
      if (!body.encargo_id) return json({ error: 'encargo_id requerido' }, 400);

      const { data, error } = await admin
        .from('encargos_productos')
        .select(SELECT_ENCARGO)
        .eq('id', body.encargo_id)
        .single();

      if (error || !data) {
        return json({ error: 'Encargo no encontrado', detalle: error?.message }, 404);
      }

      const encargo = data as unknown as EncargoRow;
      if (encargo.estado !== 'pendiente' || !encargo.fecha_entrega) {
        return json({ ok: true, omitido: 'sin_fecha_o_no_pendiente' });
      }

      const { data: userData, error: userErr } = await admin.auth.admin.getUserById(
        encargo.perfil_id,
      );
      if (userErr) {
        return json({ error: 'Error leyendo correo del cliente', detalle: userErr.message }, 500);
      }

      const destino = userData.user?.email?.trim();
      if (!destino) {
        return json({ ok: true, omitido: 'cliente_sin_email' });
      }

      const correo = construirCorreoEncargo(encargo, appUrl);
      await smtp.transporter.sendMail({
        from,
        to: destino,
        subject: correo.subject,
        text: correo.text,
        html: correo.html,
      });

      return json({ ok: true, tipo, encargo_id: encargo.id, enviado_a: destino });
    }

    // tipo === 'recordatorio_diario'
    const { desde, hasta } = rangoHoyChileUtc();
    const { data, error } = await admin
      .from('reservas')
      .select(SELECT_RESERVA)
      .eq('estado', 'confirmada')
      .is('recordatorio_enviado_at', null)
      .gte('inicio', desde)
      .lt('inicio', hasta)
      .order('inicio', { ascending: true });

    if (error) {
      return json({ error: 'Error consultando reservas del dia', detalle: error.message }, 500);
    }

    const reservas = (data ?? []) as unknown as ReservaRow[];
    let enviados = 0;
    let omitidos = 0;
    const errores: Array<{ reserva_id: string; error: string }> = [];

    for (const reserva of reservas) {
      const destino = reserva.clientes?.email?.trim();
      if (!destino || !reserva.profesionales) {
        omitidos++;
        continue;
      }
      try {
        const correo = construirCorreo('recordatorio', reserva, appUrl);
        await smtp.transporter.sendMail({
          from,
          to: destino,
          subject: correo.subject,
          text: correo.text,
          html: correo.html,
        });
        await admin
          .from('reservas')
          .update({ recordatorio_enviado_at: new Date().toISOString() })
          .eq('id', reserva.id);
        enviados++;
      } catch (err) {
        errores.push({ reserva_id: reserva.id, error: (err as Error).message });
      }
    }

    return json({ ok: true, total: reservas.length, enviados, omitidos, errores });
  } catch (err) {
    return json({ error: (err as Error).message }, 500);
  }
});
