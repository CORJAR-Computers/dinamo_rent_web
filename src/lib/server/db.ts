import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/client.js";
import { extensionPii } from "#lib/server/pii.js";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  prismaSinPii: PrismaClient | undefined;
};

/**
 * Prisma 7 exige un driver adapter. `pg` no trae timeout de conexión (0 por
 * defecto) mientras que el engine de Prisma 6 cortaba a los 5 s, así que se fija
 * uno explícito para no dejar peticiones colgadas contra Neon.
 */
function createClient() {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 10_000,
    }),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

/**
 * Cliente sin la extensión de cifrado: escribe y lee tal cual está en la base.
 * Se usa en dos sitios, y solo en esos:
 *  - la migración de datos (`/api/admin/pii/cifrar`), que necesita ver el
 *    ciphertext para saber qué filas ya están convertidas;
 *  - la adopción del cliente heredado (`adoptarHeredadoSinHash`), la única vista
 *    que todavía puede comparar un `docNumber` en claro, en `POST
 *    /api/reservations` y `POST /api/sync/customers`. Solo escribe el índice
 *    ciego, que no se cifra.
 */
const clienteBase = globalForPrisma.prismaSinPii ?? createClient();

/**
 * `db` cifra los datos personales al escribir y los descifra al leer
 * (`src/lib/server/pii.ts`), así que el resto de la aplicación sigue trabajando
 * con valores en claro. El tipo se declara como `PrismaClient` para no arrastrar
 * la firma extendida por todas las rutas; en tiempo de ejecución sí aplica.
 *
 * `$extends` reutiliza el motor y el adaptador del cliente base, así que `db` y
 * `dbSinPii` comparten un único `pg.Pool`: extender no abre conexiones nuevas.
 */
export const db =
  globalForPrisma.prisma ??
  (clienteBase.$extends(extensionPii) as unknown as PrismaClient);

export const prisma = db;

export const dbSinPii = clienteBase;

/**
 * Un cliente por proceso, también en producción. La caché no es solo para HMR:
 * si el módulo se evalúa dos veces en el mismo proceso (dos copias del bundle,
 * por ejemplo), sin ella cada evaluación llamaría a `createClient()` y abriría
 * otro `PrismaClient` con su adaptador y su pool.
 */
globalForPrisma.prisma = db;
globalForPrisma.prismaSinPii = clienteBase;
