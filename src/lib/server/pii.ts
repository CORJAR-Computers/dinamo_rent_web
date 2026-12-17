import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/**
 * Cifrado en reposo de los datos personales que guarda la web (PostgreSQL/Neon).
 *
 * Qué protege y qué no:
 *  - Los campos de `Customer` y el snapshot del conductor en `Reservation` se
 *    guardan cifrados con AES-256-GCM. Quien lea la base (un backup filtrado,
 *    una consola de Neon, un `pg_dump`) ve texto cifrado, no cédulas ni correos.
 *  - No protege contra una aplicación comprometida: la clave vive en el mismo
 *    proceso que descifra. Para eso haría falta un KMS y cifrado por campo con
 *    permisos separados.
 *  - Las imágenes del documento, la licencia y la firma (`docPhotoUrl`,
 *    `licensePhotoUrl`, `signatureDataUrl`) SÍ se cifran al escribir, con la
 *    misma clave: son data URLs de hasta 1,2 millones de caracteres y un `pg_dump` o un backup
 *    filtrado las dejaba en claro, que es justo lo que la ley de datos
 *    personales no perdona. Van en `CAMPOS_PII_RESERVA` como el resto del
 *    snapshot, así que el backfill las cubre por el mismo camino.
 *  - Se descifran cuando la consulta las trae. La extensión solo toca las claves
 *    presentes en la fila, de modo que un `select` que no las pida no paga nada;
 *    los listados que leen la fila entera sin mostrarlas las omiten (`omit`) y
 *    la única ruta que las sirve al ERP (`/api/sync?code=`) las pide a
 *    propósito. El feed incremental y `?pending=true` no las traen.
 *  - Su sitio definitivo sigue siendo un almacén de objetos con cifrado en
 *    reposo propio: ahí no habría que descifrar nada para servirlas.
 *
 * Búsquedas: el cifrado es aleatorio (IV por valor), así que el mismo documento
 * produce ciphertexts distintos y no se puede consultar por igualdad. Para eso
 * están los índices ciegos (`docNumberHash`, `emailHash`, …): un HMAC-SHA256 con
 * una clave derivada aparte, estable y sin relación con la de cifrado.
 *
 * Compatibilidad: un valor que no empieza por `enc:v1:` se devuelve tal cual.
 * Así el código nuevo convive con filas antiguas sin cifrar mientras corre la
 * migración de datos (`POST /api/admin/pii/cifrar`).
 */

/** Marca de versión del formato. Permite rotar el esquema sin adivinar. */
export const PREFIJO_CIFRADO = "enc:v1:";

const AAD = Buffer.from("dinamo-rent-pii-v1");

/** Datos personales del cliente maestro. */
export const CAMPOS_PII_CLIENTE = [
  "docNumber",
  "names",
  "lastnames",
  "fullName",
  "email",
  "phone",
  "phone2",
  "address",
  "license",
  "licenseExp",
] as const;

/**
 * Imágenes del expediente del conductor.
 *
 * Es un subconjunto de `CAMPOS_PII_RESERVA`: se cifran y descifran igual que el
 * resto del snapshot, y se nombran aparte porque el barrido de datos las mueve
 * en lotes más pequeños (son hasta 1,2 millones de caracteres cada una).
 */
export const CAMPOS_IMAGENES_RESERVA = [
  "docPhotoUrl",
  "licensePhotoUrl",
  "signatureDataUrl",
] as const;

/**
 * `omit` de Prisma para las consultas que traen la fila entera pero no sirven el
 * expediente (listados del panel, operaciones de pago, `?pending=true` y el
 * feed incremental). Sin él la extensión descifraría hasta 3,6 MB por reserva
 * (6 MB con fotos heredadas de 2 MB) para nada.
 */
export const SIN_FOTOS_EXPEDIENTE = {
  docPhotoUrl: true,
  licensePhotoUrl: true,
  signatureDataUrl: true,
} as const;

/**
 * Snapshot del conductor guardado en cada reserva, con el expediente completo.
 *
 * Todo lo que esté aquí se cifra al escribir y se descifra al leer **si la
 * consulta trae la columna**: `descifrarCampos` ignora las claves ausentes, así
 * que un `select` parcial no paga las imágenes. Por eso quien lea la fila entera
 * sin mostrarlas (el listado del panel) las omite con `omit`.
 */
export const CAMPOS_PII_RESERVA = [
  "customerName",
  "customerLastname",
  "customerEmail",
  "customerPhone",
  "customerIdNumber",
  "customerLicense",
  "customerLicenseExp",
  "customerHotel",
  ...CAMPOS_IMAGENES_RESERVA,
] as const;

/**
 * `select` de Prisma que pide exactamente estas columnas, más el `id`.
 *
 * El barrido de datos (`/api/admin/pii/cifrar`) lo usa para que el `where` y el
 * `select` salgan de la misma lista: si un campo personal nuevo entra en
 * `CAMPOS_PII_CLIENTE` o `CAMPOS_PII_RESERVA` y el `select` no lo trae, la fila
 * se cuenta como pendiente y nunca se llega a cifrar, así que `restantes` no
 * baja de 0 jamás y el bucle del runbook no termina. Derivándolo no hay dos
 * listas que mantener.
 */
export function selectDeCampos<const C extends readonly string[]>(
  campos: C,
): { id: true } & { [K in C[number]]: true } {
  // El tipo se declara exacto a propósito: con `Object.fromEntries` el resultado
  // sería `Record<string, boolean>` y Prisma resolvería el `select` como la fila
  // entera (con sus relaciones), no como las columnas pedidas.
  return {
    id: true as const,
    ...Object.fromEntries(campos.map((campo) => [campo, true as const])),
  } as { id: true } & { [K in C[number]]: true };
}

/**
 * Campos del snapshot que no son imágenes: `CAMPOS_PII_RESERVA` sin el
 * expediente, que se mueve en lotes más pequeños por su tamaño.
 */
export const CAMPOS_PII_RESERVA_TEXTO = CAMPOS_PII_RESERVA.filter(
  (campo) => !(CAMPOS_IMAGENES_RESERVA as readonly string[]).includes(campo),
);

/**
 * `select` de Prisma de cada lote del barrido, derivado de las listas de arriba.
 *
 * Viven aquí y no en la ruta porque un `+server.ts` solo puede exportar
 * handlers y `config`: la ruta los importa y los usa tal cual, así que añadir un
 * campo a `CAMPOS_PII_CLIENTE` o `CAMPOS_PII_RESERVA` lo mete en el `where` y en
 * el `select` a la vez. Con una copia a mano, el campo nuevo marcaba la fila
 * como pendiente pero no se pedía, así que nunca se cifraba y `restantes` no
 * bajaba de 0: el bucle del runbook no terminaba.
 */
export const SELECT_PII_CLIENTE = selectDeCampos(CAMPOS_PII_CLIENTE);
export const SELECT_PII_RESERVA = selectDeCampos(CAMPOS_PII_RESERVA_TEXTO);
export const SELECT_PII_IMAGENES = selectDeCampos(CAMPOS_IMAGENES_RESERVA);

type Claves = { cifrado: Buffer; indice: Buffer };

let clavesCache: Claves | null = null;

/**
 * Deriva las dos claves (cifrado e índice) de `PII_KEY`, que debe ser de 32
 * bytes en base64 o hex. Se derivan por separado para que un índice ciego
 * filtrado no permita descifrar nada.
 *
 * Fail closed en producción: sin `PII_KEY` preferimos un 500 a guardar cédulas
 * en claro. En desarrollo se usa una clave fija conocida (está en el
 * repositorio) para no obligar a configurar nada al arrancar.
 */
function claves(): Claves {
  if (clavesCache) return clavesCache;

  const bruto = process.env.PII_KEY?.trim();
  if (!bruto) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "PII_KEY no configurada: los datos personales no se pueden cifrar ni descifrar.",
      );
    }
    clavesCache = derivar(
      Buffer.from("clave-de-desarrollo-dinamo-rent-no-usar-en-produccion"),
    );
    return clavesCache;
  }

  const material = decodificarClave(bruto);
  clavesCache = derivar(material);
  return clavesCache;
}

function decodificarClave(bruto: string): Buffer {
  const hex = /^[0-9a-fA-F]{64}$/.test(bruto);
  const material = Buffer.from(bruto, hex ? "hex" : "base64");
  if (material.length !== 32) {
    throw new Error(
      "PII_KEY inválida: se esperan 32 bytes en base64 o 64 caracteres hex.",
    );
  }
  return material;
}

function derivar(material: Buffer): Claves {
  return {
    cifrado: Buffer.from(
      hkdfSync("sha256", material, "", "dinamo-pii-cifrado", 32),
    ),
    indice: Buffer.from(
      hkdfSync("sha256", material, "", "dinamo-pii-indice", 32),
    ),
  };
}

/** Solo para tests: olvida la clave derivada (p. ej. al cambiar `PII_KEY`). */
export function olvidarClaves(): void {
  clavesCache = null;
}

export function esCifrado(valor: unknown): valor is string {
  return typeof valor === "string" && valor.startsWith(PREFIJO_CIFRADO);
}

/**
 * Cifra un valor con AES-256-GCM. Formato: `enc:v1:` + base64(IV 12 B | tag 16
 * B | ciphertext). El token de autenticación (GCM) detecta manipulación: un
 * valor alterado en la base falla al descifrar en vez de devolver basura.
 */
export function cifrar(texto: string): string {
  const { cifrado } = claves();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cifrado, iv);
  cipher.setAAD(AAD);
  const cuerpo = Buffer.concat([cipher.update(texto, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIJO_CIFRADO + Buffer.concat([iv, tag, cuerpo]).toString("base64");
}

/**
 * Descifra un valor. Los valores sin prefijo se devuelven tal cual (filas
 * anteriores a la migración). Un valor cifrado que no descifra lanza: suele
 * significar que `PII_KEY` cambió o que alguien editó la fila a mano.
 */
export function descifrar(valor: string): string {
  if (!esCifrado(valor)) return valor;

  const { cifrado } = claves();
  const crudo = Buffer.from(valor.slice(PREFIJO_CIFRADO.length), "base64");
  if (crudo.length < 28) throw new Error("Valor cifrado con formato inválido.");

  const iv = crudo.subarray(0, 12);
  const tag = crudo.subarray(12, 28);
  const cuerpo = crudo.subarray(28);

  try {
    const decipher = createDecipheriv("aes-256-gcm", cifrado, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(cuerpo), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new Error("No se pudo descifrar un dato personal: revisa PII_KEY.");
  }
}

/** Índice ciego de un documento: se compara recortado, sin distinguir mayúsculas. */
export function hashDocumento(documento: string): string {
  return indice("documento", documento.trim().toUpperCase());
}

/** Índice ciego de un correo: normalizado como se guarda (`trim` + minúsculas). */
export function hashEmail(email: string): string {
  return indice("email", email.trim().toLowerCase());
}

/**
 * HMAC con separación de dominio: el mismo valor en dos campos distintos da
 * índices distintos, así que un hash de documento nunca coincide con uno de
 * correo ni sirve para correlacionar campos.
 */
function indice(dominio: string, valor: string): string {
  return createHmac("sha256", claves().indice)
    .update(`${dominio}\u0000${valor}`, "utf8")
    .digest("hex");
}

type Fila = Record<string, unknown>;

function cifrarCampos<T extends Fila>(fila: T, campos: readonly string[]): T {
  const salida: Fila = { ...fila };
  for (const campo of campos) {
    const valor = salida[campo];
    if (typeof valor === "string" && valor !== "" && !esCifrado(valor)) {
      salida[campo] = cifrar(valor);
    }
  }
  return salida as T;
}

function descifrarCampos<T extends Fila>(
  fila: T,
  campos: readonly string[],
): T {
  const salida: Fila = { ...fila };
  for (const campo of campos) {
    const valor = salida[campo];
    if (esCifrado(valor)) salida[campo] = descifrar(valor);
  }
  return salida as T;
}

/**
 * Datos de escritura de `Customer`: cifra los campos personales y rellena los
 * índices ciegos que usa el `where` (documento y correo).
 *
 * Los índices solo se calculan sobre texto en claro. Si el valor ya viene
 * cifrado (`enc:v1:`) no se rehashea: el backfill lee filas a medio migrar del
 * cliente crudo, y hashear un ciphertext dejaba el índice apuntando a la nada
 * —el documento real ya no se encontraba y el cliente se duplicaba—. En ese
 * caso no se toca la columna del hash, que conserva el valor bueno.
 */
export function datosClienteCifrados<T extends Fila>(
  data: T
): T & { docNumberHash?: string; emailHash?: string } {
  const salida = cifrarCampos(data, CAMPOS_PII_CLIENTE) as Fila;
  if (
    typeof data.docNumber === "string" &&
    data.docNumber !== "" &&
    !esCifrado(data.docNumber)
  ) {
    salida.docNumberHash = hashDocumento(data.docNumber);
  }
  if (
    typeof data.email === "string" &&
    data.email !== "" &&
    !esCifrado(data.email)
  ) {
    salida.emailHash = hashEmail(data.email);
  }
  return salida as T & { docNumberHash?: string; emailHash?: string };
}

/**
 * Datos de escritura de `Reservation`: cifra el snapshot del conductor y las
 * fotos del expediente (`CAMPOS_PII_RESERVA`, que ya las incluye).
 *
 * Igual que en el cliente, los índices ciegos solo se recalculan sobre texto en
 * claro: un documento ya cifrado no se rehashea y conserva su hash.
 */
export function datosReservaCifrados<T extends Fila>(
  data: T
): T & { customerEmailHash?: string; customerIdNumberHash?: string } {
  const salida = cifrarCampos(data, CAMPOS_PII_RESERVA) as Fila;
  if (
    typeof data.customerEmail === "string" &&
    data.customerEmail !== "" &&
    !esCifrado(data.customerEmail)
  ) {
    salida.customerEmailHash = hashEmail(data.customerEmail);
  }
  if (
    typeof data.customerIdNumber === "string" &&
    data.customerIdNumber !== "" &&
    !esCifrado(data.customerIdNumber)
  ) {
    salida.customerIdNumberHash = hashDocumento(data.customerIdNumber);
  }
  return salida as T & { customerEmailHash?: string; customerIdNumberHash?: string };
}

/** Fila de `Customer` leída de la base, con sus datos personales en claro. */
export function clienteDescifrado<T extends Fila>(fila: T): T {
  return descifrarCampos(fila, CAMPOS_PII_CLIENTE);
}

/**
 * Fila de `Reservation` leída de la base, con el snapshot del conductor y el
 * cliente maestro (si vino en un `include`) en claro.
 */
export function reservaDescifrada<T extends Fila>(fila: T): T {
  const salida = descifrarCampos(fila, CAMPOS_PII_RESERVA);
  const cliente = salida.customer;
  if (cliente && typeof cliente === "object" && !Array.isArray(cliente)) {
    (salida as Fila).customer = clienteDescifrado(cliente as Fila);
  }
  return salida;
}

type Where = Record<string, unknown>;

/**
 * Traduce un `where` que filtra por un campo cifrado a su índice ciego. Sin
 * esto, buscar por documento o correo devolvería siempre vacío (el cifrado es
 * aleatorio), y `upsert({ where: { docNumber } })` crearía duplicados.
 */
export function whereConIndices(where: Where): Where {
  const salida: Where = { ...where };

  const mapa: Record<string, { campo: string; hash: (v: string) => string }> = {
    docNumber: { campo: "docNumberHash", hash: hashDocumento },
    email: { campo: "emailHash", hash: hashEmail },
    customerEmail: { campo: "customerEmailHash", hash: hashEmail },
    customerIdNumber: { campo: "customerIdNumberHash", hash: hashDocumento },
  };

  for (const [original, { campo, hash }] of Object.entries(mapa)) {
    const valor = salida[original];
    if (valor === undefined) continue;
    delete salida[original];
    if (typeof valor === "string") {
      salida[campo] = hash(valor);
    } else if (
      valor &&
      typeof valor === "object" &&
      "equals" in (valor as Where)
    ) {
      salida[campo] = {
        ...(valor as Where),
        equals: hash(String((valor as Where).equals)),
      };
    }
  }

  // Claves compuestas (`docNumber_id`) no se tocan: no hay ninguna en el esquema.
  for (const operador of ["AND", "OR", "NOT"]) {
    const valor = salida[operador];
    if (Array.isArray(valor))
      salida[operador] = valor.map((v) => whereConIndices(v as Where));
    else if (valor && typeof valor === "object")
      salida[operador] = whereConIndices(valor as Where);
  }

  return salida;
}

const MODELOS_PII = new Set(["Customer", "Reservation"]);

/**
 * Extensión de Prisma que cifra al escribir y descifra al leer, para que las
 * rutas sigan trabajando con valores en claro. Se registra una sola vez en
 * `db.ts`; vive aquí para poder probarla sin base de datos.
 */
export const extensionPii = {
  query: {
    $allModels: {
      async $allOperations({
        model,
        args,
        query,
      }: {
        model: string;
        args: Record<string, unknown>;
        query: (args: Record<string, unknown>) => Promise<unknown>;
      }) {
        if (!MODELOS_PII.has(model)) return query(args);

        const argsCifrados: Record<string, unknown> = { ...args };

        if (argsCifrados.where && typeof argsCifrados.where === "object") {
          argsCifrados.where = whereConIndices(argsCifrados.where as Where);
        }
        for (const clave of ["data", "create"]) {
          argsCifrados[clave] = transformarEscritura(
            model,
            argsCifrados[clave],
          );
        }
        if (argsCifrados.update && typeof argsCifrados.update === "object") {
          argsCifrados.update = transformarEscritura(
            model,
            argsCifrados.update,
          );
        }

        const resultado = await query(argsCifrados);
        return transformarLectura(model, resultado);
      },
    },
  },
};

/** Cifra los campos personales del bloque de escritura que corresponda. */
function transformarEscritura(modelo: string, bloque: unknown): unknown {
  if (bloque === undefined || bloque === null) return bloque;
  const cifrar =
    modelo === "Customer" ? datosClienteCifrados : datosReservaCifrados;

  if (Array.isArray(bloque)) {
    return bloque.map((fila) =>
      fila && typeof fila === "object" ? cifrar(fila as Fila) : fila,
    );
  }
  if (typeof bloque !== "object") return bloque;

  // `createMany` lleva su propio `data` dentro.
  const objeto = bloque as Where;
  if (objeto.data && Array.isArray(objeto.data)) {
    return {
      ...objeto,
      data: (objeto.data as Fila[]).map((fila) => cifrar(fila)),
    };
  }
  return cifrar(objeto);
}

/**
 * `count()` devuelve un número y `aggregate`/`groupBy` devuelven objetos cuyas
 * claves son todas operadores (`_count`, `_sum`, …). No llevan campos
 * personales, así que no hay nada que descifrar en ellos.
 */
function esAgregado(objeto: Fila): boolean {
  const claves = Object.keys(objeto);
  return (
    claves.length > 0 &&
    claves.every((clave) => clave === "count" || clave.startsWith("_"))
  );
}

/**
 * Descifra los campos personales **que vengan en la fila**, sin adivinar si el
 * objeto es una fila mirando qué columnas trae. Antes se exigía `id`, `docNumber`
 * o `customerEmail` para considerarlo fila, así que un `select` que solo pidiera
 * `names` (o `customerPhone`) devolvía el ciphertext tal cual, sin error.
 * `descifrarCampos` ignora las claves que no son PII, de modo que aplicarlo a
 * cualquier objeto es inocuo; solo se dejan pasar los tipos sueltos y los
 * agregados.
 */
function transformarLectura(modelo: string, resultado: unknown): unknown {
  if (resultado === null || typeof resultado !== "object") return resultado;

  const descifrarFila =
    modelo === "Customer" ? clienteDescifrado : reservaDescifrada;

  if (Array.isArray(resultado)) {
    return resultado.map((fila) =>
      fila && typeof fila === "object" ? descifrarFila(fila as Fila) : fila,
    );
  }
  if (esAgregado(resultado as Fila)) return resultado;
  return descifrarFila(resultado as Fila);
}
