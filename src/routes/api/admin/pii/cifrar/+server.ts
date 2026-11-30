import type { Prisma } from "#generated/client.js";
import type { RequestHandler } from "./$types";
import { dbSinPii } from "#lib/server/db.js";
import { isUserAdmin } from "#lib/server/adminAuth.js";
import {
  CAMPOS_PII_CLIENTE,
  CAMPOS_PII_RESERVA,
  PREFIJO_CIFRADO,
  datosClienteCifrados,
  datosReservaCifrados,
} from "#lib/server/pii.js";

/**
 * POST /api/admin/pii/cifrar?lote=100&dryRun=true
 *
 * Migración de los datos personales que ya estaban en claro. Recorre `customers`
 * y `reservations` por lotes, cifra los campos personales y rellena sus índices
 * ciegos. Es idempotente: una fila está pendiente mientras alguna de sus
 * columnas personales tenga texto en claro, así que se puede llamar tantas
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

/**
 * Condición de "columna todavía en claro": tiene texto y no es ciphertext.
 *
 * Se piden `not: null` y `not: ""` explícitamente. En Postgres una comparación
 * con NULL da NULL, así que solo con `NOT startsWith` las filas cuyo documento
 * está vacío entraban en el lote en cada llamada: `cifrarCampos` no toca las
 * cadenas vacías (no hay nada que cifrar), la fila volvía a salir en la
 * siguiente y `restantes` se quedaba clavado sin llegar nunca a 0.
 */
function columnasEnClaro<T>(campos: readonly string[]): T[] {
  return campos.map(
    (campo) =>
      ({
        AND: [
          { [campo]: { not: null } },
          { [campo]: { not: "" } },
          { NOT: { [campo]: { startsWith: PREFIJO_CIFRADO } } },
        ],
      }) as T,
  );
}

/**
 * Pendiente = alguna columna personal en claro, no solo el documento. Así las
 * filas sin documento pero con nombre o correo en claro (las de mostrador con
 * cédula opcional) también se migran, y las que ya solo tienen columnas vacías
 * o cifradas salen de pendientes y el contador converge.
 */
const PENDIENTE_CLIENTE: Prisma.CustomerWhereInput = {
  OR: columnasEnClaro<Prisma.CustomerWhereInput>(CAMPOS_PII_CLIENTE),
};
const PENDIENTE_RESERVA: Prisma.ReservationWhereInput = {
  OR: columnasEnClaro<Prisma.ReservationWhereInput>(CAMPOS_PII_RESERVA),
};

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
  const pendiente = PENDIENTE_CLIENTE;
  const pendienteReserva = PENDIENTE_RESERVA;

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
    // Es exacto porque cada fila del lote se cifra entera y sale de pendientes.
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
