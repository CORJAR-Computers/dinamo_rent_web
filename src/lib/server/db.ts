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
 * Solo debe usarse en la migración de datos (`/api/admin/pii/cifrar`), que
 * necesita ver el ciphertext para saber qué filas ya están convertidas.
 */
const clienteBase = globalForPrisma.prismaSinPii ?? createClient();

/**
 * `db` cifra los datos personales al escribir y los descifra al leer
 * (`src/lib/server/pii.ts`), así que el resto de la aplicación sigue trabajando
 * con valores en claro. El tipo se declara como `PrismaClient` para no arrastrar
 * la firma extendida por todas las rutas; en tiempo de ejecución sí aplica.
 */
export const db =
  globalForPrisma.prisma ??
  (clienteBase.$extends(extensionPii) as unknown as PrismaClient);

export const prisma = db;

export const dbSinPii = clienteBase;

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = db;
  globalForPrisma.prismaSinPii = clienteBase;
}
