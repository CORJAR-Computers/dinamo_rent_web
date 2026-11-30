import type { RequestHandler } from "./$types";
import { dbSinPii } from "#lib/server/db.js";
import { isUserAdmin } from "#lib/server/adminAuth.js";
import {
  PREFIJO_CIFRADO,
  datosClienteCifrados,
  datosReservaCifrados,
} from "#lib/server/pii.js";

/**
 * POST /api/admin/pii/cifrar?lote=100&dryRun=true
 *
 * Migración de los datos personales que ya estaban en claro. Recorre `customers`
 * y `reservations` por lotes, cifra los campos personales y rellena sus índices
 * ciegos. Es idempotente: las filas cuyo `docNumber`/`customerIdNumber` ya
 * empieza por `enc:v1:` no se vuelven a tocar, así que se puede llamar tantas
 * veces como haga falta hasta que `restantes` llegue a 0.
 *
 * Usa `dbSinPii` a propósito: el cliente normal descifraría al leer y no habría
 * forma de distinguir lo migrado de lo que falta.
 *
 * Solo administrador: la respuesta cuenta filas, nunca devuelve datos.
 */
const LOTE_POR_DEFECTO = 100;
const LOTE_MAXIMO = 500;

function leerLote(raw: string | null): number {
  if (raw === null || raw.trim() === "") return LOTE_POR_DEFECTO;
  const valor = Number(raw);
  if (!Number.isInteger(valor) || valor < 1) return LOTE_POR_DEFECTO;
  return Math.min(valor, LOTE_MAXIMO);
}

const CAMPOS_CLIENTE = {
  id: true,
  docNumber: true,
  names: true,
  lastnames: true,
  fullName: true,
  email: true,
  phone: true,
  phone2: true,
  address: true,
  license: true,
  licenseExp: true,
} as const;

const CAMPOS_RESERVA = {
  id: true,
  customerName: true,
  customerLastname: true,
  customerEmail: true,
  customerPhone: true,
  customerIdNumber: true,
  customerLicense: true,
  customerLicenseExp: true,
  customerHotel: true,
} as const;

export const POST: RequestHandler = async ({ url, cookies }) => {
  if (!isUserAdmin(cookies)) {
    return Response.json(
      { ok: false, error: "No autorizado." },
      { status: 401 },
    );
  }

  const dryRun = url.searchParams.get("dryRun") === "true";
  const lote = leerLote(url.searchParams.get("lote"));
  const pendiente = { NOT: { docNumber: { startsWith: PREFIJO_CIFRADO } } };
  const pendienteReserva = {
    NOT: { customerIdNumber: { startsWith: PREFIJO_CIFRADO } },
  };

  try {
    const [clientes, clientesPendientes, reservas, reservasPendientes] =
      await Promise.all([
        dbSinPii.customer.findMany({
          where: pendiente,
          select: CAMPOS_CLIENTE,
          orderBy: { createdAt: "asc" },
          take: lote,
        }),
        dbSinPii.customer.count({ where: pendiente }),
        dbSinPii.reservation.findMany({
          where: pendienteReserva,
          select: CAMPOS_RESERVA,
          orderBy: { createdAt: "asc" },
          take: lote,
        }),
        dbSinPii.reservation.count({ where: pendienteReserva }),
      ]);

    if (!dryRun) {
      for (const { id, ...resto } of clientes) {
        await dbSinPii.customer.update({
          where: { id },
          data: datosClienteCifrados({ ...resto }),
        });
      }
      for (const { id, ...resto } of reservas) {
        await dbSinPii.reservation.update({
          where: { id },
          data: datosReservaCifrados({ ...resto }),
        });
      }
    }

    // `restantes` es lo que quedará tras esta llamada, no lo que había antes.
    const procesados = dryRun ? 0 : clientes.length;
    const procesadas = dryRun ? 0 : reservas.length;

    return Response.json({
      ok: true,
      dryRun,
      clientes: {
        procesados: clientes.length,
        pendientesAntes: clientesPendientes,
        restantes: Math.max(0, clientesPendientes - procesados),
      },
      reservas: {
        procesadas: reservas.length,
        pendientesAntes: reservasPendientes,
        restantes: Math.max(0, reservasPendientes - procesadas),
      },
    });
  } catch (e) {
    console.error("[admin/pii/cifrar] error:", e);
    return Response.json(
      {
        ok: false,
        error:
          "Error cifrando los datos personales. Revisa los logs del servidor.",
      },
      { status: 500 },
    );
  }
};
