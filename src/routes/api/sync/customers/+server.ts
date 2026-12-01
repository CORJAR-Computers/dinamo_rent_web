import type { RequestHandler } from './$types';
import { db, dbSinPii } from '#lib/server/db.js';
import { verifySyncToken, isUserAdmin } from '#lib/server/adminAuth.js';
import { adoptarHeredadoSinHash, hashDocumento } from '#lib/server/pii.js';

/**
 * GET /api/sync/customers
 * Permite al software de escritorio consultar clientes registrados en la Web
 */
export const GET: RequestHandler = async ({ url, request, cookies }) => {
  if (!verifySyncToken(request) && !isUserAdmin(cookies)) {
    return Response.json(
      { ok: false, error: 'No autorizado. Se requiere token de sincronización o sesión administrativa.' },
      { status: 401 }
    );
  }

  try {
    const unsyncedOnly = url.searchParams.get('unsynced') === 'true';
    const where: Record<string, unknown> = {};
    if (unsyncedOnly) where.syncedWithDesktop = false;

    const customers = await db.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return Response.json({ ok: true, count: customers.length, customers });
  } catch (e) {
    console.error('[sync/customers error]:', e);
    return Response.json({ ok: false, error: "Error interno del servidor. Intenta de nuevo." }, { status: 500 });
  }
};

/**
 * POST /api/sync/customers
 * Permite al software de escritorio sincronizar su padrón de clientes hacia la Web (Neon)
 * Garantiza deduplicación estricta por documento (docNumber)
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
  if (!verifySyncToken(request) && !isUserAdmin(cookies)) {
    return Response.json(
      { ok: false, error: 'No autorizado. Se requiere token de sincronización o sesión administrativa.' },
      { status: 401 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const { customers = [] } = body;

    if (!Array.isArray(customers) || customers.length === 0) {
      return Response.json({ ok: false, error: 'Se requiere una lista de clientes en el campo "customers"' }, { status: 400 });
    }

    let created = 0;
    let updated = 0;

    for (const c of customers) {
      const cleanDoc = String(c.noDoc || c.docNumber || '').trim();
      if (!cleanDoc) continue;

      const names = String(c.nombres || c.names || '').trim();
      const lastnames = String(c.apellidos || c.lastnames || '').trim();
      const fullName = (c.nombreCompleto || `${names} ${lastnames}`).trim();
      const email = String(c.email || '').trim().toLowerCase();
      const phone = String(c.celular || c.phone || '').trim();
      const desktopId = c.id ? Number(c.id) : (c.desktopId ? Number(c.desktopId) : undefined);

      // El documento se guarda cifrado: la búsqueda va por el índice ciego.
      //
      // Un cliente heredado (creado antes del cifrado) guarda el documento en
      // claro y `docNumberHash` en NULL, así que buscarlo solo por el hash no lo
      // encontraba y esta ruta creaba un duplicado en cada sincronización, con
      // el padrón del ERP partido en dos. Se le rellena el índice ciego antes,
      // igual que en `POST /api/reservations`.
      const heredadosAdoptados = await adoptarHeredadoSinHash(dbSinPii, cleanDoc);

      const existing = await db.customer.findUnique({
        where: { docNumberHash: hashDocumento(cleanDoc) },
      });

      if (existing) {
        await db.customer.update({
          where: { id: existing.id },
          data: {
            // Al adoptar un heredado su documento sigue en claro: se reenvía
            // para que la extensión lo cifre en esta misma escritura. En un
            // cliente ya cifrado no se toca (el hash ya lo encontró).
            ...(heredadosAdoptados > 0 ? { docNumber: cleanDoc } : {}),
            names: names || existing.names,
            lastnames: lastnames || existing.lastnames,
            fullName: fullName || existing.fullName,
            email: email || existing.email,
            phone: phone || existing.phone,
            license: c.noLicencia || c.license || existing.license,
            hotel: c.hotel || existing.hotel,
            desktopId: desktopId || existing.desktopId,
            syncedWithDesktop: true,
          },
        });
        updated++;
      } else {
        await db.customer.create({
          data: {
            docType: c.tipoDoc || c.docType || 'CC',
            docNumber: cleanDoc,
            names,
            lastnames,
            fullName,
            email,
            phone,
            license: c.noLicencia || c.license || null,
            hotel: c.hotel || null,
            desktopId: desktopId || null,
            syncedWithDesktop: true,
          },
        });
        created++;
      }
    }

    return Response.json({
      ok: true,
      message: `Sincronización de clientes completada: ${created} creados, ${updated} actualizados`,
      created,
      updated,
      totalProcessed: customers.length,
    });
  } catch (e) {
    console.error('[sync/customers error]:', e);
    return Response.json({ ok: false, error: "Error interno del servidor. Intenta de nuevo." }, { status: 500 });
  }
};
