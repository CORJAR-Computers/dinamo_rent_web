import { extensionPii } from "../../src/lib/server/pii.js";

/**
 * Prisma de mentira con un almacén en memoria, para probar la app sin PostgreSQL.
 *
 * Vive aquí y no dentro de cada test porque lo usan dos: `pii.flow.test.ts`
 * (feed del ERP y creación de reservas) y `pii.backfill.test.ts` (migración de
 * datos). Antes cada archivo tenía el suyo y el segundo hubiera necesitado un
 * tercero.
 *
 * Expone **dos vistas del mismo almacén**, como `db.ts`:
 *  - `fake`: el cliente extendido (`db`), que cifra al escribir, traduce el
 *    `where` a índices ciegos y descifra al leer, usando la extensión real;
 *  - `crudo`: el cliente sin extensión (`dbSinPii`), que ve el ciphertext tal
 *    cual. Sin esta distinción la migración de datos no se puede probar: al
 *    pasar sus escrituras por la extensión, un documento ya cifrado se
 *    rehashearía y el índice ciego dejaría de coincidir.
 *
 * Lo único emulado es el motor y su `where`/`select`/`orderBy`. El filtro se
 * evalúa con lógica de tres valores: `NULL` no es comparable y una condición
 * sobre él no casa (como en Postgres), que es lo que hace visible un `where`
 * mal escrito.
 */

export type Fila = Record<string, unknown>;
type Where = Record<string, unknown>;

function y(a: boolean | null, b: boolean | null): boolean | null {
  if (a === false || b === false) return false;
  if (a === null || b === null) return null;
  return true;
}

function o(lista: (boolean | null)[]): boolean | null {
  if (lista.some((v) => v === true)) return true;
  if (lista.some((v) => v === null)) return null;
  return false;
}

/** Diferencia numérica entre dos valores, o `null` si alguno no es comparable. */
function distancia(valor: unknown, otro: unknown): number | null {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date || otro instanceof Date) {
    const a = valor instanceof Date ? valor.getTime() : Number(valor);
    const b = otro instanceof Date ? otro.getTime() : Number(otro);
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    return a - b;
  }
  const a = Number(valor);
  const b = Number(otro);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return a - b;
}

function comparar(valor: unknown, filtro: unknown): boolean | null {
  if (filtro === null) return valor === null || valor === undefined;
  if (filtro instanceof Date) {
    return valor instanceof Date && valor.getTime() === filtro.getTime();
  }
  if (typeof filtro !== "object") {
    if (valor === null || valor === undefined) return null;
    return valor === filtro;
  }

  let resultado: boolean | null = true;
  for (const [op, argumento] of Object.entries(filtro as Fila)) {
    let parte: boolean | null;
    if (op === "not") {
      const interno = comparar(valor, argumento);
      parte = interno === null ? null : !interno;
    } else if (op === "equals") {
      parte = comparar(valor, argumento);
    } else if (op === "startsWith") {
      parte =
        valor === null || valor === undefined
          ? null
          : typeof valor === "string" && valor.startsWith(String(argumento));
    } else if (op === "in") {
      parte =
        valor === null || valor === undefined
          ? null
          : (argumento as unknown[]).includes(valor);
    } else if (op === "notIn") {
      parte =
        valor === null || valor === undefined
          ? null
          : !(argumento as unknown[]).includes(valor);
    } else if (op === "gt" || op === "gte" || op === "lt" || op === "lte") {
      const d = distancia(valor, argumento);
      parte =
        d === null
          ? null
          : op === "gt"
            ? d > 0
            : op === "gte"
              ? d >= 0
              : op === "lt"
                ? d < 0
                : d <= 0;
    } else {
      throw new Error(`[fake prisma] operador no soportado: ${op}`);
    }
    resultado = y(resultado, parte);
  }
  return resultado;
}

/** `null` = desconocido, como en SQL; una fila solo cumple si da `true`. */
function evaluar(fila: Fila, where: Where | null | undefined): boolean | null {
  if (where === null || where === undefined) return true;

  let resultado: boolean | null = true;
  for (const [clave, condicion] of Object.entries(where)) {
    if (clave === "AND" || clave === "OR" || clave === "NOT") {
      const lista = Array.isArray(condicion) ? condicion : [condicion];
      const dentro = lista.reduce<boolean | null>(
        (acc, w) => y(acc, evaluar(fila, w as Where)),
        true,
      );
      const parte =
        clave === "AND"
          ? dentro
          : clave === "OR"
            ? o(lista.map((w) => evaluar(fila, w as Where)))
            : dentro === null
              ? null
              : !dentro;
      resultado = y(resultado, parte);
      continue;
    }
    resultado = y(resultado, comparar(fila[clave], condicion));
  }
  return resultado;
}

/** ¿La fila cumple el `where`? (una fila que deja `NULL` no cumple). */
export function coincide(fila: Fila, where: unknown): boolean {
  return evaluar(fila, where as Where | undefined) === true;
}

/** Proyecta una fila según el `select` de Prisma (como haría la base). */
function proyectar(fila: Fila, select: Fila | undefined): Fila {
  if (!select) return { ...fila };
  const salida: Fila = {};
  for (const [clave, incluido] of Object.entries(select)) {
    if (incluido !== true || !(clave in fila)) continue;
    salida[clave] = fila[clave];
  }
  return salida;
}

function ordenar(filas: Fila[], orderBy: unknown): Fila[] {
  const orden = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  if (orden.length === 0) return filas;

  return [...filas].sort((a, b) => {
    for (const criterio of orden) {
      for (const [campo, direccion] of Object.entries(criterio as Fila)) {
        const d = distancia(a[campo], b[campo]) ?? 0;
        if (d !== 0) return direccion === "desc" ? -d : d;
      }
    }
    return 0;
  });
}

type Operacion = (a: Fila) => Promise<unknown>;
type Modelo = Record<string, Operacion>;

export function crearPrismaFalso() {
  const store = { customers: [] as Fila[], reservations: [] as Fila[] };
  /** Escrituras por modelo: sirve para probar que `dryRun` no toca nada. */
  const escrituras = { customer: 0, reservation: 0 };
  const syncLogs: Fila[] = [];

  function elegir(filas: Fila[], a: Fila): Fila[] {
    const elegidas = filas.filter((fila) => coincide(fila, a.where));
    const ordenadas = ordenar(elegidas, a.orderBy);
    return typeof a.take === "number" ? ordenadas.slice(0, a.take) : ordenadas;
  }

  function listar(filas: Fila[], a: Fila): Fila[] {
    return elegir(filas, a).map((fila) =>
      proyectar(fila, a.select as Fila | undefined),
    );
  }

  const operaciones: { customer: Modelo; reservation: Modelo } = {
    customer: {
      findUnique: async (a) => {
        const fila = store.customers.find((c) => coincide(c, a.where));
        return fila ? { ...fila } : null;
      },
      findMany: async (a) => listar(store.customers, a),
      count: async (a) =>
        store.customers.filter((c) => coincide(c, a.where)).length,
      update: async (a) => {
        const { id } = a.where as { id?: string };
        const fila = store.customers.find((c) => c.id === id);
        if (!fila) throw new Error(`[fake prisma] no existe ${id}`);
        escrituras.customer += 1;
        Object.assign(fila, a.data as Fila);
        return { ...fila };
      },
      upsert: async (a) => {
        const existente = store.customers.find((c) => coincide(c, a.where));
        if (existente) {
          Object.assign(existente, a.update as Fila);
          return { ...existente };
        }
        const fila = {
          id: `cli_${store.customers.length + 1}`,
          ...(a.create as Fila),
        };
        store.customers.push(fila);
        return { ...fila };
      },
    },
    reservation: {
      create: async (a) => {
        const fila = {
          id: `res_${store.reservations.length + 1}`,
          ...(a.data as Fila),
        };
        store.reservations.push(fila);
        return { ...fila };
      },
      findMany: async (a) => {
        const select = a.select as Fila | undefined;
        const rel = select?.customer as { select?: Fila } | undefined;
        return elegir(store.reservations, a).map((fila) => {
          const proyectada = proyectar(fila, select);
          if (!rel) return proyectada;
          // `select.customer` es una relación: se resuelve contra el almacén.
          const cliente = store.customers.find((c) => c.id === fila.customerId);
          return cliente
            ? { ...proyectada, customer: proyectar(cliente, rel.select) }
            : proyectada;
        });
      },
      count: async (a) =>
        store.reservations.filter((r) => coincide(r, a.where)).length,
      update: async (a) => {
        const { id } = a.where as { id?: string };
        const fila = store.reservations.find((r) => r.id === id);
        if (!fila) throw new Error(`[fake prisma] no existe ${id}`);
        escrituras.reservation += 1;
        Object.assign(fila, a.data as Fila);
        return { ...fila };
      },
    },
  };

  /** Envuelve cada operación con la extensión real de cifrado. */
  function extender(modelo: "Customer" | "Reservation", ops: Modelo): Modelo {
    return Object.fromEntries(
      Object.entries(ops).map(([nombre, ejecutar]) => [
        nombre,
        (args: Fila) =>
          extensionPii.query.$allModels.$allOperations({
            model: modelo,
            args,
            query: (recibidos: Fila) => ejecutar(recibidos),
          }),
      ]),
    );
  }

  const crudo = {
    customer: operaciones.customer,
    reservation: operaciones.reservation,
    syncLog: {
      findFirst: async () => null,
      create: async (args: Fila) => {
        syncLogs.push(args.data as Fila);
        return args;
      },
    },
    async $transaction(fn: (tx: unknown) => Promise<unknown>) {
      return fn(crudo);
    },
  };

  const fake = {
    customer: extender("Customer", operaciones.customer),
    reservation: extender("Reservation", operaciones.reservation),
    syncLog: crudo.syncLog,
    async $transaction(fn: (tx: unknown) => Promise<unknown>) {
      return fn(fake);
    },
  };

  /** Deja el almacén como recién creado (para el `beforeEach`). */
  function limpiar(): void {
    store.customers.length = 0;
    store.reservations.length = 0;
    syncLogs.length = 0;
    escrituras.customer = 0;
    escrituras.reservation = 0;
  }

  return { fake, crudo, store, escrituras, syncLogs, limpiar };
}
