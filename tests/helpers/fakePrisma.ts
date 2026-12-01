import { extensionPii } from "../../src/lib/server/pii.js";

/**
 * Prisma de mentira con un almacén en memoria, para probar la app sin PostgreSQL.
 *
 * Vive aquí y no dentro de cada test porque lo usan dos: `pii.flow.test.ts`
 * (feed del ERP y creación de reservas) y `pii.backfill.test.ts` (migración de
 * datos).
 *
 * Expone **dos vistas del mismo almacén**, como `db.ts`:
 *  - `fake`: el cliente extendido (`db`), que cifra al escribir, traduce el
 *    `where` a índices ciegos y descifra al leer, usando la extensión real;
 *  - `crudo`: el cliente sin extensión (`dbSinPii`), que ve el ciphertext tal
 *    cual. Sin esta distinción la migración de datos no se puede probar: al
 *    pasar sus escrituras por la extensión, un documento ya cifrado se
 *    rehashearía y el índice ciego dejaría de coincidir.
 *
 * Solo emula las operaciones y los operadores que usan esos dos tests; lo demás
 * falla con un error explícito en vez de dar un resultado inventado. El filtro
 * se evalúa con lógica de tres valores: `NULL` no es comparable y una condición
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

/** Operadores que emiten la extensión de PII y el backfill, y solo esos. */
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
    } else if (op === "gt") {
      const d = distancia(valor, argumento);
      parte = d === null ? null : d > 0;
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

/** Un solo campo: es lo único que piden el backfill y el feed. */
function ordenar(filas: Fila[], orderBy: unknown): Fila[] {
  if (!orderBy) return filas;
  const criterio = orderBy as Fila;
  const entradas = Object.entries(criterio);
  if (entradas.length !== 1) {
    throw new Error("[fake prisma] orderBy de un único campo");
  }

  const [campo, direccion] = entradas[0];
  return [...filas].sort((a, b) => {
    const d = distancia(a[campo], b[campo]) ?? 0;
    return direccion === "desc" ? -d : d;
  });
}

type Operacion = (a: Fila) => Promise<unknown>;
type Modelo = Record<string, Operacion>;

export function crearPrismaFalso() {
  const store = { customers: [] as Fila[], reservations: [] as Fila[] };
  /** Escrituras por modelo: sirve para probar que `dryRun` no toca nada. */
  const escrituras = { customer: 0, reservation: 0 };

  function elegir(filas: Fila[], a: Fila): Fila[] {
    const elegidas = filas.filter((fila) => evaluar(fila, a.where as Where) === true);
    const ordenadas = ordenar(elegidas, a.orderBy);
    return typeof a.take === "number" ? ordenadas.slice(0, a.take) : ordenadas;
  }

  function listar(filas: Fila[], a: Fila): Fila[] {
    return elegir(filas, a).map((fila) =>
      proyectar(fila, a.select as Fila | undefined),
    );
  }

  /**
   * Impone la única clave única que importa al backfill:
   * `customers_docNumberHash_key`. Si otra fila ya tiene ese hash, el update
   * falla como en Postgres, con un `P2002` de Prisma. Es lo que hace visible el
   * duplicado que deja la ventana entre el despliegue y el barrido.
   */
  function exigirDocumentoUnico(filas: Fila[], fila: Fila, cambios: Fila): void {
    const hash = cambios.docNumberHash;
    if (hash === undefined || hash === null) return;
    const repetido = filas.find(
      (otra) => otra !== fila && otra.docNumberHash === hash,
    );
    if (!repetido) return;
    const error = new Error(
      "[fake prisma] Unique constraint failed on the fields: (`docNumberHash`)",
    ) as Error & { code: string };
    error.code = "P2002";
    throw error;
  }

  function actualizar(filas: Fila[], a: Fila): Fila {
    const { id } = a.where as { id?: string };
    const fila = filas.find((f) => f.id === id);
    if (!fila) throw new Error(`[fake prisma] no existe ${id}`);
    const cambios = a.data as Fila;
    exigirDocumentoUnico(filas, fila, cambios);
    Object.assign(fila, cambios);
    return { ...fila };
  }

  const operaciones: { customer: Modelo; reservation: Modelo } = {
    customer: {
      findMany: async (a) => listar(store.customers, a),
      // Lo usa `POST /api/sync/customers` para buscar por `docNumberHash`.
      findUnique: async (a) => {
        const fila = store.customers.find(
          (c) => evaluar(c, a.where as Where) === true,
        );
        return fila ? proyectar(fila, a.select as Fila | undefined) : null;
      },
      count: async (a) =>
        store.customers.filter((c) => evaluar(c, a.where as Where) === true)
          .length,
      update: async (a) => {
        escrituras.customer += 1;
        return actualizar(store.customers, a);
      },
      // Lo usa `POST /api/sync/customers` cuando el documento no está en el padrón.
      create: async (a) => {
        escrituras.customer += 1;
        const fila = {
          id: `cli_${store.customers.length + 1}`,
          ...(a.data as Fila),
        };
        store.customers.push(fila);
        return { ...fila };
      },
      upsert: async (a) => {
        const existente = store.customers.find(
          (c) => evaluar(c, a.where as Where) === true,
        );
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
        store.reservations.filter((r) => evaluar(r, a.where as Where) === true)
          .length,
      update: async (a) => {
        escrituras.reservation += 1;
        return actualizar(store.reservations, a);
      },
    },
  };

  /**
   * `$executeRaw` de mentira: la adopción del heredado (`adoptarHeredadoSinHash`)
   * es la única consulta cruda de la app y es un `UPDATE "customers"` con dos
   * parámetros, el hash y el documento en claro. Se emula ese caso concreto en
   * vez de interpretar SQL, y se impone la clave única como haría Postgres.
   */
  async function ejecutarCrudo(
    consulta: TemplateStringsArray,
    ...valores: unknown[]
  ): Promise<number> {
    if (!consulta.join("?").includes('UPDATE "customers"')) {
      throw new Error("[fake prisma] $executeRaw no soportado");
    }
    const [hash, documento] = valores as [string, string];
    const filas = store.customers.filter(
      (c) =>
        (c.docNumberHash === null || c.docNumberHash === undefined) &&
        c.docNumber === documento,
    );
    for (const fila of filas) {
      exigirDocumentoUnico(store.customers, fila, { docNumberHash: hash });
    }
    for (const fila of filas) fila.docNumberHash = hash;
    escrituras.customer += filas.length;
    return filas.length;
  }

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
  };

  const fake = {
    customer: extender("Customer", operaciones.customer),
    reservation: extender("Reservation", operaciones.reservation),
    $executeRaw: ejecutarCrudo,
  };

  /** Deja el almacén como recién creado (para el `beforeEach`). */
  function limpiar(): void {
    store.customers.length = 0;
    store.reservations.length = 0;
    escrituras.customer = 0;
    escrituras.reservation = 0;
  }

  return { fake, crudo, store, escrituras, limpiar };
}
