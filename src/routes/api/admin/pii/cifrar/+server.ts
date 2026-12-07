import type { Prisma } from "#generated/client.js";
import type { RequestHandler } from "./$types";
import { dbSinPii } from "#lib/server/db.js";
import { isUserAdmin } from "#lib/server/adminAuth.js";
import {
  CAMPOS_IMAGENES_RESERVA,
  CAMPOS_PII_CLIENTE,
  CAMPOS_PII_RESERVA,
  PREFIJO_CIFRADO,
  datosClienteCifrados,
  datosReservaCifrados,
  selectDeCampos,
} from "#lib/server/pii.js";

/**
 * POST /api/admin/pii/cifrar?lote=100&dryRun=true
 *
 * Migración de los datos personales que ya estaban en claro. Recorre `customers`
 * y `reservations` por lotes, cifra los campos personales y rellena sus índices
 * ciegos. Es idempotente: una fila está pendiente mientras alguna de sus
 * columnas personales tenga texto en claro, así que se puede llamar tantas
 * veces como haga falta hasta que `restantes` llegue a 0. Un choque de
 * `docNumberHash` —dos filas con el mismo documento, una ya cifrada: el
 * duplicado que deja la ventana entre el despliegue y este barrido— no se
 * resuelve aquí; hay que fusionar los clientes a mano. Se cuenta en
 * `conflictos`, no se reintenta y no suma a `restantes`, para que el bucle del
 * runbook termine aunque queden filas sin migrar.
 *
 * Usa `dbSinPii` a propósito: el cliente normal descifraría al leer y no habría
 * forma de distinguir lo migrado de lo que falta.
 *
 * Solo administrador: la respuesta cuenta filas, nunca devuelve datos.
 */
const LOTE_POR_DEFECTO = 100;
const LOTE_MAXIMO = 500;

/**
 * Las fotos del expediente van en su propio lote, mucho más pequeño.
 *
 * Son data URLs de hasta 2 MB y cada reserva trae tres: un lote de 100 las
 * cargaría todas en memoria a la vez (~600 MB) y en Vercel eso es un OOM. Con
 * cinco por llamada el barrido avanza sin riesgo y el bucle del runbook sigue
 * terminando, porque `restantes` baja con cada pasada.
 */
const LOTE_IMAGENES = 5;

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
 * `not: ""` es imprescindible: sin él las filas cuyo documento está vacío
 * entraban en el lote en cada llamada (`cifrarCampos` no toca las cadenas
 * vacías, no hay nada que cifrar), la fila volvía a salir en la siguiente y
 * `restantes` se quedaba clavado sin llegar nunca a 0.
 *
 * El NULL no necesita un `not: null` aparte: en SQL una comparación con NULL da
 * NULL, así que no casa ni con `not: ""` ni con `NOT startsWith`. Y Prisma
 * rechaza `not: null` en sus filtros (`Argument \`not\` is missing.`), lo que
 * hacía fallar la primera consulta del barrido contra la base real.
 */
function columnasEnClaro<T>(campos: readonly string[]): T[] {
  return campos.map(
    (campo) =>
      ({
        AND: [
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
 *
 * Las fotos se apartan del lote de texto y se cuentan en el suyo: el barrido
 * sale de `CAMPOS_PII_RESERVA` (que las incluye), pero cargarlas junto al resto
 * sería hasta 6 MB por fila en un lote de 100. La partición se deriva de los dos
 * arrays, no de una lista copiada a mano, así que un campo personal nuevo entra
 * solo.
 */
const CAMPOS_RESERVA_TEXTO = CAMPOS_PII_RESERVA.filter(
  (campo) => !(CAMPOS_IMAGENES_RESERVA as readonly string[]).includes(campo),
);

const PENDIENTE_CLIENTE: Prisma.CustomerWhereInput = {
  OR: columnasEnClaro<Prisma.CustomerWhereInput>(CAMPOS_PII_CLIENTE),
};
const PENDIENTE_RESERVA: Prisma.ReservationWhereInput = {
  OR: columnasEnClaro<Prisma.ReservationWhereInput>(CAMPOS_RESERVA_TEXTO),
};
const PENDIENTE_IMAGENES: Prisma.ReservationWhereInput = {
  OR: columnasEnClaro<Prisma.ReservationWhereInput>(CAMPOS_IMAGENES_RESERVA),
};

/**
 * `select` de cada lote, derivado de la misma lista que su `where`.
 *
 * No son listas copiadas a mano: si un campo personal nuevo entra en
 * `CAMPOS_PII_RESERVA`, el `where` lo marca pendiente y el `select` lo trae, así
 * que se cifra sin tocar este fichero. Una lista fija que se quedara corta dejaría
 * la fila pendiente para siempre (`restantes` nunca a 0) porque el `update` no
 * recibiría esa columna.
 */
export const SELECT_RESERVA = selectDeCampos(CAMPOS_RESERVA_TEXTO) as Prisma.ReservationSelect;
export const SELECT_IMAGENES =
  selectDeCampos(CAMPOS_IMAGENES_RESERVA) as Prisma.ReservationSelect;

/** Contadores de un lote: lo que se escribió y lo que chocó con el índice. */
type CuentaLote = { escritos: number; conflictos: number };

/**
 * `P2002` es la violación de un índice único. En este barrido solo puede venir
 * de `customers_docNumberHash_key`: otra fila ya tiene el hash del documento.
 */
function esConflictoDeHash(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    (e as { code?: string }).code === "P2002"
  );
}

/**
 * Cifra una fila y actualiza los contadores. Un choque de índice único se cuenta
 * y se sigue con la siguiente; cualquier otro error (base caída, timeout) se
 * propaga, porque devolver 200 con `restantes` mayor de 0 ocultaría que no se
 * migró nada.
 */
async function cifrarFila(
  cuenta: CuentaLote,
  escribir: () => Promise<unknown>,
): Promise<void> {
  try {
    await escribir();
    cuenta.escritos += 1;
  } catch (e) {
    if (!esConflictoDeHash(e)) throw e;
    cuenta.conflictos += 1;
  }
}

/**
 * Cifra un lote de reservas. Sirve para las dos pasadas —texto y fotos— porque
 * `datosReservaCifrados` solo toca las columnas que trae la fila y deja tal cual
 * lo que ya está cifrado.
 */
async function cifrarReservas(
  filas: readonly { id: string }[],
  cuenta: CuentaLote,
): Promise<void> {
  for (const { id, ...resto } of filas) {
    await cifrarFila(cuenta, () =>
      dbSinPii.reservation.update({
        where: { id },
        data: datosReservaCifrados({ ...resto }),
      }),
    );
  }
}

export const POST: RequestHandler = async ({ url, cookies }) => {
  if (!isUserAdmin(cookies)) {
    return Response.json(
      { ok: false, error: "No autorizado." },
      { status: 401 },
    );
  }

  const dryRun = url.searchParams.get("dryRun") === "true";
  const lote = leerLote(url.searchParams.get("lote"));

  try {
    const [
      clientes,
      clientesPendientes,
      reservas,
      reservasPendientes,
      imagenes,
      imagenesPendientes,
    ] = await Promise.all([
        dbSinPii.customer.findMany({
          where: PENDIENTE_CLIENTE,
          select: CAMPOS_CLIENTE,
          orderBy: { createdAt: "asc" },
          take: lote,
        }),
        dbSinPii.customer.count({ where: PENDIENTE_CLIENTE }),
        dbSinPii.reservation.findMany({
          where: PENDIENTE_RESERVA,
          select: SELECT_RESERVA,
          orderBy: { createdAt: "asc" },
          take: lote,
        }),
        dbSinPii.reservation.count({ where: PENDIENTE_RESERVA }),
        dbSinPii.reservation.findMany({
          where: PENDIENTE_IMAGENES,
          select: SELECT_IMAGENES,
          orderBy: { createdAt: "asc" },
          take: Math.min(lote, LOTE_IMAGENES),
        }),
        dbSinPii.reservation.count({ where: PENDIENTE_IMAGENES }),
      ]);

    const cuentaClientes: CuentaLote = { escritos: 0, conflictos: 0 };
    const cuentaReservas: CuentaLote = { escritos: 0, conflictos: 0 };
    const cuentaImagenes: CuentaLote = { escritos: 0, conflictos: 0 };

    if (!dryRun) {
      for (const { id, ...resto } of clientes) {
        await cifrarFila(cuentaClientes, () =>
          dbSinPii.customer.update({
            where: { id },
            data: datosClienteCifrados({ ...resto }),
          }),
        );
      }
      await cifrarReservas(reservas, cuentaReservas);
      await cifrarReservas(imagenes, cuentaImagenes);
    }

    // `restantes` son las filas que una llamada posterior todavía puede migrar:
    // pendientes menos las escritas y menos los conflictos. Se calcula sobre
    // escrituras reales (no sobre el tamaño del lote) y los conflictos quedan
    // fuera a propósito: no se resuelven solos y, si contaran, el bucle del
    // runbook no terminaría nunca. La respuesta los publica en `conflictos`.
    // En `dryRun` no se escribió nada, así que los contadores ya valen 0.
    const pendientesRestantes = (pendientes: number, cuenta: CuentaLote) =>
      Math.max(0, pendientes - cuenta.escritos - cuenta.conflictos);

    return Response.json({
      ok: true,
      dryRun,
      clientes: {
        procesados: clientes.length,
        escritos: cuentaClientes.escritos,
        conflictos: cuentaClientes.conflictos,
        pendientesAntes: clientesPendientes,
        restantes: pendientesRestantes(clientesPendientes, cuentaClientes),
      },
      reservas: {
        procesadas: reservas.length,
        escritas: cuentaReservas.escritos,
        conflictos: cuentaReservas.conflictos,
        pendientesAntes: reservasPendientes,
        restantes: pendientesRestantes(reservasPendientes, cuentaReservas),
      },
      imagenes: {
        procesadas: imagenes.length,
        escritas: cuentaImagenes.escritos,
        conflictos: cuentaImagenes.conflictos,
        pendientesAntes: imagenesPendientes,
        restantes: pendientesRestantes(imagenesPendientes, cuentaImagenes),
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
