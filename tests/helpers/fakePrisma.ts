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

/**
 * Aplica el `omit` de Prisma: quita las columnas que la consulta excluye
 * (el listado del panel omite las fotos del expediente, de hasta 2 MB cada una).
 */
function omitir(fila: Fila, omit: Fila | undefined): Fila {
  if (!omit) return fila;
  const salida = { ...fila };
  for (const [clave, quitar] of Object.entries(omit)) {
    if (quitar === true) delete salida[clave];
  }
  return salida;
}

/**
 * Ordena por uno o varios campos, como Prisma (objeto o lista de objetos), con
 * la forma corta (`"asc"`) o larga (`{ sort, nulls }`). El respaldo
 * `?pending=true` desempata por `id` además de `createdAt`.
 *
 * Los nulos siguen la regla de Postgres cuando no se pide otra: último al
 * ascendente y primero al descendente.
 */
function ordenar(filas: Fila[], orderBy: unknown): Fila[] {
  if (!orderBy) return filas;
  const criterios = Array.isArray(orderBy) ? orderBy : [orderBy];
  const entradas: Array<[
    string,
    "asc" | "desc",
    "first" | "last" | undefined,
  ]> = [];
  for (const criterio of criterios) {
    for (const [campo, valor] of Object.entries(criterio as Fila)) {
      if (typeof valor === "string") {
        entradas.push([campo, valor === "desc" ? "desc" : "asc", undefined]);
        continue;
      }
      const opciones = (valor ?? {}) as { sort?: string; nulls?: string };
      entradas.push([
        campo,
        opciones.sort === "desc" ? "desc" : "asc",
        opciones.nulls === "first" ? "first" : opciones.nulls === "last" ? "last" : undefined,
      ]);
    }
  }
  if (entradas.length === 0) {
    throw new Error("[fake prisma] orderBy vacío");
  }

  return [...filas].sort((a, b) => {
    for (const [campo, direccion, nulos] of entradas) {
      const vacioA = a[campo] === null || a[campo] === undefined;
      const vacioB = b[campo] === null || b[campo] === undefined;
      if (vacioA || vacioB) {
        if (vacioA && vacioB) continue;
        const alFinal = nulos ? nulos === "last" : direccion === "asc";
        return vacioA === alFinal ? 1 : -1;
      }
      const d = distancia(a[campo], b[campo]) ?? 0;
      if (d !== 0) return direccion === "desc" ? -d : d;
    }
    return 0;
  });
}

type Operacion = (a: Fila) => Promise<unknown>;
type Modelo = Record<string, Operacion>;

export function crearPrismaFalso() {
  const store = {
    customers: [] as Fila[],
    reservations: [] as Fila[],
    cronEjecuciones: [] as Fila[],
  };
  /** Escrituras por modelo: sirve para probar que `dryRun` no toca nada. */
  const escrituras = { customer: 0, reservation: 0 };

  function elegir(filas: Fila[], a: Fila): Fila[] {
    const elegidas = filas.filter((fila) => evaluar(fila, a.where as Where) === true);
    const ordenadas = ordenar(elegidas, a.orderBy);
    return typeof a.take === "number" ? ordenadas.slice(0, a.take) : ordenadas;
  }

  function listar(filas: Fila[], a: Fila): Fila[] {
    return elegir(filas, a).map((fila) =>
      omitir(proyectar(fila, a.select as Fila | undefined), a.omit as Fila | undefined),
    );
  }

  /**
   * Reservas con su relación `customer` resuelta (la piden el feed y la ruta de
   * documentos), aplicando `select` y `omit` como el motor.
   */
  function listarReservas(a: Fila): Fila[] {
    const select = a.select as Fila | undefined;
    const rel = select?.customer as { select?: Fila } | undefined;
    const omit = a.omit as Fila | undefined;
    return elegir(store.reservations, a).map((fila) => {
      const proyectada = omitir(proyectar(fila, select), omit);
      if (!rel) return proyectada;
      // `select.customer` es una relación: se resuelve contra el almacén.
      const cliente = store.customers.find((c) => c.id === fila.customerId);
      return cliente
        ? { ...proyectada, customer: proyectar(cliente, rel.select) }
        : proyectada;
    });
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

  const operaciones: { customer: Modelo; reservation: Modelo; cronEjecucion: Modelo } = {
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
      findMany: async (a) => listarReservas(a),
      // Lo usa `/api/sync?code=` para servir el expediente de una reserva.
      findFirst: async (a) => listarReservas({ ...a, take: 1 })[0] ?? null,
      count: async (a) =>
        store.reservations.filter((r) => evaluar(r, a.where as Where) === true)
          .length,
      update: async (a) => {
        escrituras.reservation += 1;
        return actualizar(store.reservations, a);
      },
      // Lo usa la purga de fotos: una sola escritura por lote. Devuelve el
      // número de filas que cumplían el `where`, como Prisma.
      updateMany: async (a) => {
        escrituras.reservation += 1;
        const filas = store.reservations.filter(
          (fila) => evaluar(fila, a.where as Where) === true,
        );
        const cambios = a.data as Fila;
        for (const fila of filas) Object.assign(fila, cambios);
        return { count: filas.length };
      },
    },
    cronEjecucion: {
      // La escribe cada tarea programada al terminar (`cronEjecuciones.ts`).
      upsert: async (a) => {
        const { tarea } = a.where as { tarea: string };
        const existente = store.cronEjecuciones.find((fila) => fila.tarea === tarea);
        if (existente) {
          Object.assign(existente, a.update as Fila);
          return { ...existente };
        }
        const fila = { ...(a.create as Fila) };
        store.cronEjecuciones.push(fila);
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
    cronEjecucion: operaciones.cronEjecucion,
  };

  const fake = {
    customer: extender("Customer", operaciones.customer),
    reservation: extender("Reservation", operaciones.reservation),
    // Sin datos personales: no pasa por la extensión de cifrado.
    cronEjecucion: operaciones.cronEjecucion,
  };

  /** Deja el almacén como recién creado (para el `beforeEach`). */
  function limpiar(): void {
    store.customers.length = 0;
    store.reservations.length = 0;
    store.cronEjecuciones.length = 0;
    escrituras.customer = 0;
    escrituras.reservation = 0;
  }

  return { fake, crudo, store, escrituras, limpiar };
}
