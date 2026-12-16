import type { RequestHandler } from './$types';
import { db } from '#lib/server/db.js';
import {
  genReservationCode,
  genBlockCode,
  daysBetween,
  INSURANCE_CONFIG,
  calcExtrasAmount,
  calcBlockingAmount,
  type ExtrasSelection,
} from '#lib/server/helpers.js';
import type { InsurancePlan } from '#generated/client.js';

import { isUserAdmin } from '#lib/server/adminAuth.js';
import { currentTermsConsent } from '#lib/server/termsConsent.js';
import { PICKUP_LOCATIONS, normalizePickupLocation } from '#lib/data/fleet.js';
import { validateDocumentNumber, normalizeDocType } from '#lib/utils/documentValidation.js';
import { checkRateLimit } from '#lib/server/rateLimit.js';
import { validarImagenDataUrl } from '#lib/server/imageData.js';
import { hashDocumento } from '#lib/server/pii.js';
import {
  PUBLIC_RESERVATION_SELECT,
  PUBLIC_LOOKUP_RATE_LIMIT,
} from '#lib/server/reservationView.js';
import { calcTaxes } from '#lib/utils/taxes.js';
import { rentalWindow } from '#lib/utils/rentalDays.js';
import {
  CAMPOS_OCUPANTE,
  contarSolapes,
  whereOcupantes,
  ymdDe,
} from '#lib/server/disponibilidad.js';

export const GET: RequestHandler = async ({ url, cookies, getClientAddress }) => {
  try {
    const isAdmin = isUserAdmin(cookies);

    // === ADMINISTRACIÓN: puede filtrar por cualquier campo y ver la fila completa ===
    if (isAdmin) {
      const email = url.searchParams.get('email');
      const code = url.searchParams.get('code');
      const docNumber = url.searchParams.get('docNumber');
      const requestId = url.searchParams.get('requestId');

      const where: Record<string, unknown> = {};
      if (email) where.customerEmail = email.trim().toLowerCase();
      if (code) where.code = code.trim().toUpperCase();
      if (docNumber) where.customerIdNumber = docNumber.trim();
      if (requestId) where.payment = { p2pRequestId: requestId.trim() };

      const reservations = await db.reservation.findMany({
        where,
        include: { vehicle: true, payment: true, customer: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });

      return Response.json({ ok: true, reservations, count: reservations.length });
    }

    // === CONSULTA PÚBLICA ===
    // Solo por código de reserva o referencia de pago. Se descarta el filtro
    // por correo o documento: cualquiera podría cosechar reservas de terceros.
    // La respuesta usa una vista reducida (sin token, sin ids de la pasarela y
    // sin datos de contacto o documento del cliente).
    const code = url.searchParams.get('code')?.trim();
    const requestId = url.searchParams.get('requestId')?.trim();

    if (!code && !requestId) {
      return Response.json(
        {
          ok: false,
          error: 'Para consultar una reserva necesitas su código o la referencia de pago.',
        },
        { status: 400 }
      );
    }

    // El código `DIN-AAAA-XXXXXXXX` es la credencial del comprobante: aunque el
    // azar nuevo ofrece ~1,1·10¹² combinaciones al año, se limita el intento por
    // IP para que no se pueda enumerar.
    let clientIp = '127.0.0.1';
    try {
      clientIp = getClientAddress();
    } catch {
      clientIp = '127.0.0.1';
    }
    const rateLimit = await checkRateLimit(clientIp, PUBLIC_LOOKUP_RATE_LIMIT);
    if (!rateLimit.allowed) {
      return Response.json(
        {
          ok: false,
          error: `Demasiadas consultas de reservas. Espera ${rateLimit.retryAfterSeconds} segundos.`,
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) },
        }
      );
    }

    const reservation = await db.reservation.findFirst({
      where: code
        ? { code: code.toUpperCase() }
        : { payment: { p2pRequestId: requestId ?? '' } },
      select: PUBLIC_RESERVATION_SELECT,
      orderBy: { createdAt: 'desc' },
    });

    const reservations = reservation ? [reservation] : [];
    return Response.json(
      { ok: true, reservations, count: reservations.length },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (e) {
    console.error('[api/reservations GET] error:', e);
    return Response.json({ ok: false, error: "Error interno del servidor. Intenta de nuevo." }, { status: 500 });
  }
};

type ReservaBody = {
  vehicleId?: string;
  pickupDate?: string;
  returnDate?: string;
  pickupTime?: string;
  returnTime?: string;
  pickupLocation?: string;
  returnLocation?: string;
  customerName?: string;
  customerLastname?: string;
  customerEmail?: string;
  customerPhone?: string;
  customerIdType?: string;
  customerIdNumber?: string;
  customerLicense?: string;
  customerLicenseExp?: string;
  docPhotoUrl?: unknown;
  licensePhotoUrl?: unknown;
  signatureDataUrl?: unknown;
  insurancePlan?: string;
  extras?: unknown;
  termsAccepted?: boolean;
  notes?: string;
};

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  try {
    // Control de tasa anti-spam / anti-bot: máximo 15 solicitudes de reserva cada 10 min por IP
    let clientIp = '127.0.0.1';
    try {
      clientIp = getClientAddress();
    } catch {
      clientIp = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';
    }

    const rateLimit = await checkRateLimit(clientIp, {
      endpointKey: 'create-reservation',
      windowMs: 10 * 60 * 1000,
      maxRequests: 15,
    });

    if (!rateLimit.allowed) {
      return Response.json(
        {
          ok: false,
          error: `Has enviado demasiadas solicitudes de reserva en poco tiempo. Por favor espera ${rateLimit.retryAfterSeconds} segundos.`,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }
    let b: ReservaBody;
    try {
      b = (await request.json()) as ReservaBody;
    } catch {
      return Response.json(
        { ok: false, error: 'El cuerpo de la solicitud debe ser JSON válido' },
        { status: 400 }
      );
    }
    if (!b || typeof b !== 'object') b = {};
    const {
      vehicleId,
      pickupDate,
      returnDate,
      pickupTime = '10:00',
      returnTime = '10:00',
      pickupLocation = 'Oficina Principal — Crespo',
      returnLocation = 'Oficina Principal — Crespo',
      customerName,
      customerLastname = '',
      customerEmail,
      customerPhone,
      customerIdType = 'CC',
      customerIdNumber,
      customerLicense,
      customerLicenseExp,
      docPhotoUrl,
      licensePhotoUrl,
      insurancePlan = 'TOTAL',
      extras = {},
      signatureDataUrl,
      termsAccepted,
      notes,
    } = b;

    if (!vehicleId || !pickupDate || !returnDate || !customerName || !customerEmail || !customerPhone || !customerIdNumber) {
      return Response.json({ ok: false, error: 'Faltan campos obligatorios para la reserva' }, { status: 400 });
    }

    // Sin aceptación no hay consentimiento que guardar: la reserva no se crea.
    // La versión y el hash los pone el servidor desde el documento vigente; el
    // cliente solo declara que lo aceptó, nunca qué texto aceptó.
    if (termsAccepted !== true) {
      return Response.json(
        {
          ok: false,
          code: 'TERMS_NOT_ACCEPTED',
          error: 'Debes aceptar los Términos y Condiciones del servicio para completar la reserva.',
        },
        { status: 400 }
      );
    }

    // Cédula, licencia y firma llegan como data URL del navegador: se acota el
    // tipo y el tamaño antes de tocar la base (ver `imageData.ts`).
    const imagenes = {
      docPhotoUrl: validarImagenDataUrl(docPhotoUrl, 'docPhotoUrl'),
      licensePhotoUrl: validarImagenDataUrl(licensePhotoUrl, 'licensePhotoUrl'),
      signatureDataUrl: validarImagenDataUrl(signatureDataUrl, 'signatureDataUrl'),
    };
    for (const [campo, imagen] of Object.entries(imagenes)) {
      if (imagen.error) {
        return Response.json({ ok: false, error: imagen.error, field: campo }, { status: 400 });
      }
    }

    const termsConsent = currentTermsConsent();
    const termsAcceptedAt = new Date();

    // Horas de entrega y devolución: formato HH:MM. Un valor inválido cae al
    // horario por defecto en lugar de guardarse tal cual en la base.
    const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
    const cleanPickupTime = TIME_PATTERN.test(String(pickupTime)) ? String(pickupTime) : '10:00';
    const cleanReturnTime = TIME_PATTERN.test(String(returnTime)) ? String(returnTime) : '10:00';

    // === VALIDACIÓN ESTRICTA DE DOCUMENTO SEGÚN PLACETOPAY ===
    const cleanDocType = normalizeDocType(customerIdType);
    const docValidation = validateDocumentNumber(cleanDocType, String(customerIdNumber));
    if (!docValidation.valid) {
      return Response.json({ ok: false, error: docValidation.error }, { status: 400 });
    }

    // === UBICACIONES: solo valores conocidos (PICKUP_LOCATIONS) ===
    // Se normaliza (mayúsculas/acentos/espacios/guiones) y lo que no exista en
    // la lista se rechaza con 400. Vacío o ausente -> valor por defecto.
    const rawPickup = typeof pickupLocation === 'string' ? pickupLocation.trim() : '';
    const rawReturn = typeof returnLocation === 'string' ? returnLocation.trim() : '';
    const resolvedPickup = rawPickup ? normalizePickupLocation(rawPickup) : PICKUP_LOCATIONS[0];
    const resolvedReturn = rawReturn ? normalizePickupLocation(rawReturn) : PICKUP_LOCATIONS[0];
    if (!resolvedPickup || !resolvedReturn) {
      const invalid = !resolvedPickup ? `pickupLocation="${rawPickup}"` : `returnLocation="${rawReturn}"`;
      return Response.json(
        {
          ok: false,
          error: `Ubicación desconocida (${invalid}). Valores permitidos: ${PICKUP_LOCATIONS.join(' | ')}`,
          allowed: PICKUP_LOCATIONS,
        },
        { status: 400 }
      );
    }

    let vehicle = await db.vehicle.findUnique({ where: { id: vehicleId } });
    if (!vehicle) {
      vehicle = await db.vehicle.findFirst({ where: { id: vehicleId } });
      if (!vehicle) {
        return Response.json({ ok: false, error: 'Vehículo no encontrado en el sistema' }, { status: 404 });
      }
    }
    if (!vehicle.available) {
      return Response.json({ ok: false, error: 'El vehículo seleccionado no está disponible temporalmente' }, { status: 400 });
    }

    const pickupYmd = ymdDe(pickupDate);
    const returnYmd = ymdDe(returnDate);
    if (!pickupYmd || !returnYmd) {
      return Response.json({ ok: false, error: 'Las fechas de entrega y devolución no son válidas' }, { status: 400 });
    }
    const start = new Date(`${pickupYmd}T00:00:00.000Z`);
    const end = new Date(`${returnYmd}T00:00:00.000Z`);

    // La devolución debe ser posterior a la entrega considerando las horas:
    // un mismo día es válido si se devuelve más tarde de lo que se recogió.
    const ventana = rentalWindow(pickupYmd, cleanPickupTime, returnYmd, cleanReturnTime);
    if (!ventana) {
      return Response.json(
        { ok: false, error: 'La fecha y hora de devolución deben ser posteriores a las de entrega' },
        { status: 400 }
      );
    }

    const unitsAvailable = vehicle.units || 1;

    // === GESTIÓN DE CLIENTE (CERO DUPLICADOS) ===
    const cleanDoc = String(customerIdNumber).trim();
    const cleanEmail = String(customerEmail).trim().toLowerCase();
    const cleanPhone = String(customerPhone).trim();
    const fullName = `${customerName.trim()} ${(customerLastname || '').trim()}`.trim();

    const days = Math.max(
      1,
      daysBetween(start, end, cleanPickupTime, cleanReturnTime)
    );
    const baseAmount = vehicle.pricePerDay * days;
    const plan: InsurancePlan = insurancePlan === 'BASICO' ? 'BASICO' : 'TOTAL';
    const insCfg = INSURANCE_CONFIG[plan];
    const insuranceAmount = insCfg.perDay * days;
    const extrasAmount = calcExtrasAmount(extras as ExtrasSelection, days);
    // Las tarifas publicadas no incluyen IVA: se calcula el 19% y se suma al total.
    const subtotalAmount = baseAmount + insuranceAmount + extrasAmount;
    const taxes = calcTaxes(subtotalAmount);
    const totalAmount = taxes.total;
    const blockingAmount = calcBlockingAmount(baseAmount, extrasAmount, insuranceAmount);

    // Código único: los intentos están acotados para que un año sin combinaciones
    // libres (o una base con el índice desincronizado) no deje el endpoint en un
    // bucle infinito. El azar nuevo ofrece ~1,1·10¹² combinaciones al año, así que
    // dos choques seguidos son improbables; el tope sigue siendo 20.
    let code = genReservationCode();
    let codeTaken = true;
    for (let attempt = 0; attempt < 20 && codeTaken; attempt++) {
      const existing = await db.reservation.findUnique({
        where: { code },
        select: { id: true },
      });
      codeTaken = Boolean(existing);
      if (codeTaken) code = genReservationCode();
    }
    if (codeTaken) {
      return Response.json(
        { ok: false, error: 'No fue posible asignar un código único de reserva. Intenta de nuevo.' },
        { status: 409 }
      );
    }

    const blockCode = genBlockCode();

    const result = await db.$transaction(async (txn) => {
      // Bloqueo por vehículo dentro de la transacción: dos altas simultáneas no
      // pueden leer la misma disponibilidad y llevarse la última unidad.
      await txn.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${vehicle.id}))`;

      // Disponibilidad por ventana real (fecha y hora). Solo ocupan las reservas
      // activas cuyas horas se pisan de verdad con las pedidas.
      const candidatas = await txn.reservation.findMany({
        where: whereOcupantes(vehicle.id, pickupYmd, returnYmd),
        select: CAMPOS_OCUPANTE,
      });
      if (contarSolapes(candidatas, ventana) >= unitsAvailable) {
        return null;
      }

      // El documento se guarda cifrado (IV aleatorio), así que la identidad del
      // cliente se resuelve por su índice ciego, que es la clave única real.
      const customer = await txn.customer.upsert({
        where: { docNumberHash: hashDocumento(cleanDoc) },
        create: {
          docType: cleanDocType,
          docNumber: cleanDoc,
          names: customerName.trim(),
          lastnames: (customerLastname || '').trim(),
          fullName,
          email: cleanEmail,
          phone: cleanPhone,
          license: customerLicense?.trim() || null,
          licenseExp: customerLicenseExp?.trim() || null,
        },
        update: {
          docType: cleanDocType,
          names: customerName.trim(),
          lastnames: (customerLastname || '').trim(),
          fullName,
          email: cleanEmail,
          phone: cleanPhone,
          license: customerLicense?.trim() || undefined,
          licenseExp: customerLicenseExp?.trim() || undefined,
        },
      });

      const reservation = await txn.reservation.create({
        data: {
          code,
          vehicleId: vehicle.id,
          customerId: customer.id,
          customerName: customer.names,
          customerLastname: customer.lastnames,
          customerEmail: customer.email,
          customerPhone: customer.phone,
          customerIdType: customer.docType,
          customerIdNumber: customer.docNumber,
          customerLicense: customer.license,
          customerLicenseExp: customer.licenseExp,
          pickupDate: start,
          returnDate: end,
          pickupTime: cleanPickupTime,
          returnTime: cleanReturnTime,
          pickupLocation: resolvedPickup,
          returnLocation: resolvedReturn,
          days,
          baseAmount,
          extrasAmount,
          insuranceAmount,
          blockingAmount,
          totalAmount,
          status: 'PENDIENTE',
          insurancePlan: plan,
          extras: extras || {},
          signatureDataUrl: imagenes.signatureDataUrl.valor,
          docPhotoUrl: imagenes.docPhotoUrl.valor,
          licensePhotoUrl: imagenes.licensePhotoUrl.valor,
          notes: notes || null,
          termsVersion: termsConsent.version,
          termsHash: termsConsent.hash,
          termsAcceptedAt,
          termsAcceptedIp: clientIp,
        },
        include: {
          vehicle: true,
          customer: true,
        },
      });

      await txn.insuranceBlock.create({
        data: {
          reservationId: reservation.id,
          code: blockCode,
          type: plan,
          description: `Bloqueo de garantía: ${insCfg.name} para reserva ${code}`,
          amount: Math.round(vehicle.deposit * insCfg.depositFactor),
          status: 'ACTIVO',
        },
      });

      await txn.syncLog.create({
        data: {
          entity: 'RESERVATION',
          entityId: reservation.id,
          action: 'CREATE',
          status: 'PENDING',
          // `sync_logs` se guarda en texto plano: el cliente se nombra por su id
          // interno y la reserva por su código. El documento y el nombre viajan
          // en la reserva y en el feed, no en el log, que anularía el cifrado.
          message: `Reserva web ${code} creada para el cliente ${customer.id}`,
          payload: {
            code,
            customerId: customer.id,
            vehicle: vehicle.name,
            totalAmount,
            pickupDate: start.toISOString(),
            returnDate: end.toISOString(),
          },
        },
      });

      return reservation;
    });

    if (!result) {
      return Response.json(
        {
          ok: false,
          error: 'El vehículo no está disponible para las fechas seleccionadas. Por favor elige otro vehículo o fechas.',
        },
        { status: 409 }
      );
    }

    return Response.json({
      ok: true,
      reservation: {
        id: result.id,
        code: result.code,
        status: result.status,
        subtotalAmount,
        taxAmount: taxes.iva,
        totalAmount: result.totalAmount,
        blockingAmount: result.blockingAmount,
        days: result.days,
        synced: result.synced,
        desktopRef: result.desktopRef,
        customer: {
          id: result.customer?.id,
          docNumber: result.customer?.docNumber,
          fullName: result.customer?.fullName,
          email: result.customer?.email,
          phone: result.customer?.phone,
          desktopId: result.customer?.desktopId,
        },
        vehicle: {
          id: result.vehicle.id,
          name: result.vehicle.name,
          plate: result.vehicle.plate,
          image: result.vehicle.image,
        },
      },
    });
  } catch (e) {
    console.error('[api/reservations POST] error:', e);
    return Response.json({ ok: false, error: "Error interno del servidor. Intenta de nuevo." }, { status: 500 });
  }
};
