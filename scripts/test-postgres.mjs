#!/usr/bin/env node
/**
 * Postgres temporal + suites de base de datos, en un solo comando.
 *
 * Los tres ficheros que necesitan un motor real (`pii.corte.migraciones`,
 * `pii.fotos.postgres` y `purga.fotos.postgres`) se omiten sin
 * `PII_CORTE_DATABASE_URL`. Montar ese motor a mano —descargar binarios,
 * `initdb`, arrancar, exportar la variable, parar y borrar— era lo caro de
 * repetir la comprobación; este script lo hace entero:
 *
 *   1. Si `PII_CORTE_DATABASE_URL` ya está definida, corre las suites contra esa
 *      base y no arranca nada (es lo que hace CI con su servicio).
 *   2. Si no, busca binarios en este orden: `PG_BIN` (carpeta con `initdb` y
 *      `postgres`), `initdb` en el PATH y, por último, los binarios portátiles
 *      de Zonky en Maven Central, que quedan cacheados en la carpeta temporal.
 *   3. `initdb` en una carpeta temporal (`UTF8`, `--locale=C`, `trust`) y el
 *      servidor escuchando solo en `127.0.0.1`, en el primer puerto libre desde
 *      el 55432.
 *   4. Corre las suites con `PII_CORTE_DATABASE_URL` apuntando a ese servidor.
 *      Cada fichero crea y borra su propia base, así que no hay que migrar nada
 *      a mano (el `DATABASE_URL` del `.env` no se toca).
 *   5. Apaga el servidor y borra la carpeta temporal, salvo con `--keep`.
 *
 * Uso:
 *   npm run test:postgres
 *   npm run test:postgres -- --keep
 *   npm run test:postgres -- --port 55500 tests/purga.fotos.postgres.test.ts
 *
 * Opciones:
 *   --port <n>    Puerto del servidor (por defecto, el primero libre desde 55432).
 *   --keep        No borra la carpeta de datos al terminar; imprime la ruta y la URL.
 *   --sin-cache   Vuelve a descargar los binarios portátiles aunque estén cacheados.
 *   --ayuda, -h   Esta ayuda.
 *
 * Código de salida: el de Vitest; 1 si el servidor no arranca.
 *
 * Notas de Windows: los binarios de Postgres se lanzan a través de `cmd.exe`
 * porque, arrancados desde el entorno de Git Bash, mueren con 0xC0000142
 * (DLL_INIT_FAILED: chocan las DLL del propio Postgres con las de MSYS).
 */

import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const VITEST = path.join(RAIZ, 'node_modules', 'vitest', 'vitest.mjs');

/** Suites que solo valen contra un motor real. */
const SUITES = [
  'tests/pii.corte.migraciones.test.ts',
  'tests/pii.fotos.postgres.test.ts',
  'tests/purga.fotos.postgres.test.ts',
];

const VERSION_PG = '16.2.0';
const PUERTO_BASE = 55432;
const ESPERA_ARRANQUE_MS = 60_000;
const ESPERA_PARADA_MS = 30_000;

const USUARIO = 'postgres';
const URL_MAVEN = 'https://repo1.maven.org/maven2/io/zonky/test/postgres';

/** Artefacto de Maven Central por plataforma (`null` = sin binarios portátiles). */
const ARTEFACTOS = {
  'win32-x64': 'windows-amd64',
  'linux-x64': 'linux-amd64',
  'linux-arm64': 'linux-arm64v8',
  'darwin-x64': 'darwin-amd64',
  'darwin-arm64': 'darwin-arm64v8',
};

// ————————————————————————————— argumentos —————————————————————————————

const argv = process.argv.slice(2);
const opciones = { puerto: undefined, keep: false, sinCache: false };
const suites = [];

for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--ayuda' || arg === '-h' || arg === '--help') {
    ayuda();
    process.exit(0);
  } else if (arg === '--keep') {
    opciones.keep = true;
  } else if (arg === '--sin-cache') {
    opciones.sinCache = true;
  } else if (arg === '--port') {
    const valor = argv[i + 1];
    i += 1;
    if (!valor || !/^\d+$/.test(valor)) errorDeUso('--port necesita un número.');
    opciones.puerto = Number(valor);
  } else if (arg.startsWith('--port=')) {
    const valor = arg.slice('--port='.length);
    if (!/^\d+$/.test(valor)) errorDeUso('--port necesita un número.');
    opciones.puerto = Number(valor);
  } else if (arg.startsWith('-')) {
    errorDeUso(`opción desconocida: ${arg}`);
  } else {
    suites.push(arg);
  }
}

const aCorrer = suites.length > 0 ? suites : SUITES;

// ————————————————————————————— utilidades —————————————————————————————

function ayuda() {
  const texto = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const bloque = texto.slice(texto.indexOf('/**') + 3, texto.indexOf('*/'));
  console.log(
    bloque
      .split('\n')
      .map((linea) => linea.replace(/^\s*\* ?/, ''))
      .join('\n')
      .trim()
  );
}

function errorDeUso(mensaje) {
  console.error(`[postgres] ${mensaje}`);
  console.error('[postgres] Usa `--ayuda` para ver las opciones.');
  process.exit(1);
}

/** true si el ejecutable responde; no imprime nada. */
function existe(comando, args) {
  try {
    execFileSync(comando, args, { stdio: 'pipe', timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

function ejecutar(comando, args, que) {
  try {
    return execFileSync(comando, args, {
      stdio: 'pipe',
      encoding: 'utf8',
      timeout: 180_000,
    });
  } catch (error) {
    const detalle = [error.stdout, error.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${que} falló.${detalle ? `\n${detalle}` : ''}`, { cause: error });
  }
}

function dormir(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** true si algo acepta conexiones en 127.0.0.1:puerto. */
function abierto(puerto) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port: puerto });
    const fin = (valor) => {
      socket.destroy();
      resolve(valor);
    };
    socket.once('connect', () => fin(true));
    socket.once('error', () => fin(false));
    socket.setTimeout(500, () => fin(false));
  });
}

/** Primer puerto que se puede escuchar desde `desde`; lo libera al devolverlo. */
function puertoLibre(desde, fijo) {
  return new Promise((resolve, reject) => {
    let intento = desde;
    const probar = () => {
      const servidor = createServer();
      servidor.once('error', () => {
        if (fijo) {
          reject(new Error(`El puerto ${fijo} está ocupado.`));
          return;
        }
        if (intento >= desde + 50) {
          reject(new Error(`Sin puerto libre entre ${desde} y ${desde + 50}.`));
          return;
        }
        intento += 1;
        probar();
      });
      servidor.once('listening', () => {
        const puerto = servidor.address().port;
        servidor.close(() => resolve(puerto));
      });
      servidor.listen(intento, '127.0.0.1');
    };
    probar();
  });
}

// ————————————————————————————— binarios —————————————————————————————

/** `initdb`, `postgres` y `pg_ctl` de una carpeta concreta. */
function binariosEn(carpeta) {
  const buscar = (nombre) =>
    [path.join(carpeta, nombre), path.join(carpeta, `${nombre}.exe`)].find((ruta) =>
      existsSync(ruta)
    );

  const initdb = buscar('initdb');
  const postgres = buscar('postgres');
  if (!initdb || !postgres) return undefined;
  return { initdb, postgres, pgCtl: buscar('pg_ctl') };
}

/** Binarios del sistema: `PG_BIN` o los que ya estén en el PATH. */
function binariosLocales() {
  const carpeta = process.env.PG_BIN?.trim();
  if (carpeta) {
    const bin = binariosEn(path.resolve(carpeta));
    if (!bin) {
      throw new Error(`PG_BIN=${carpeta} no tiene initdb y postgres.`);
    }
    return bin;
  }
  if (existe('initdb', ['--version']) && existe('postgres', ['--version'])) {
    return {
      initdb: 'initdb',
      postgres: 'postgres',
      pgCtl: existe('pg_ctl', ['--version']) ? 'pg_ctl' : undefined,
    };
  }
  return undefined;
}

/** Busca `initdb` y `postgres` en el árbol extraído. */
function binariosExtraidos(raiz) {
  const archivos = readdirSync(raiz, { recursive: true }).map(String);
  const relativo = archivos.find((ruta) => /(^|[\\/])initdb(\.exe)?$/.test(ruta));
  if (!relativo) return undefined;
  return binariosEn(path.dirname(path.join(raiz, relativo)));
}

async function descargar(url, destino) {
  console.log(`[postgres] descargando binarios portátiles ${VERSION_PG}…`);
  const respuesta = await fetch(url);
  if (!respuesta.ok) {
    throw new Error(`No pude descargar ${url}: HTTP ${respuesta.status}.`);
  }
  writeFileSync(destino, Buffer.from(await respuesta.arrayBuffer()));
}

/** Descomprime el jar de Maven (zip con un `.txz` dentro) en `destino`. */
function extraerJar(jar, destino) {
  ejecutar(
    existe('unzip', ['-v']) ? 'unzip' : 'tar',
    existe('unzip', ['-v'])
      ? ['-o', '-q', jar, '-d', destino]
      : ['-xf', jar, '-C', destino],
    'descomprimir el jar de binarios'
  );
  const txz = readdirSync(destino).find((nombre) => nombre.endsWith('.txz'));
  if (!txz) {
    throw new Error('El jar de binarios no trae ningún .txz: formato inesperado.');
  }
  // En Windows, `tar` es el GNU de MSYS: con `C:\…` cree que el archivo está en
  // otro host («Cannot connect to C: resolve failed») y, con `--force-local`,
  // toma las barras invertidas por escapes. Con `--force-local` y barras
  // normales abre el archivo y descomprime.
  const local = process.platform === 'win32' ? ['--force-local'] : [];
  const paraTar = (ruta) => (process.platform === 'win32' ? ruta.replaceAll('\\', '/') : ruta);
  ejecutar(
    'tar',
    [...local, '-xJf', paraTar(path.join(destino, txz)), '-C', paraTar(destino)],
    'extraer el tar.xz'
  );
}

/** Binarios portátiles de Zonky, cacheados en la carpeta temporal. */
async function binariosPortatiles() {
  const artefacto = ARTEFACTOS[`${process.platform}-${process.arch}`];
  if (!artefacto) {
    throw new Error(
      `Sin binarios portátiles para ${process.platform}-${process.arch}. ` +
        'Define PG_BIN con una instalación de Postgres 16.'
    );
  }

  const cache = path.join(tmpdir(), 'dinamo-rent-postgres');
  const carpeta = path.join(cache, `${VERSION_PG}-${artefacto}`);
  const marca = path.join(carpeta, '.completo');

  if (!opciones.sinCache && existsSync(marca)) {
    const bin = binariosExtraidos(carpeta);
    if (bin) return bin;
  }

  mkdirSync(cache, { recursive: true });
  const jar = path.join(cache, `${artefacto}-${VERSION_PG}.jar`);
  if (opciones.sinCache || !existsSync(jar)) {
    await descargar(
      `${URL_MAVEN}/embedded-postgres-binaries-${artefacto}/${VERSION_PG}/` +
        `embedded-postgres-binaries-${artefacto}-${VERSION_PG}.jar`,
      jar
    );
  }

  const temporal = `${carpeta}.tmp-${process.pid}`;
  rmSync(temporal, { recursive: true, force: true });
  mkdirSync(temporal, { recursive: true });
  console.log('[postgres] descomprimiendo binarios…');
  extraerJar(jar, temporal);

  const bin = binariosExtraidos(temporal);
  if (!bin) throw new Error('Los binarios descargados no traen initdb y postgres.');

  writeFileSync(path.join(temporal, '.completo'), 'ok\n');
  rmSync(carpeta, { recursive: true, force: true });
  renameSync(temporal, carpeta);

  return binariosExtraidos(carpeta) ?? bin;
}

// ————————————————————————————— servidor —————————————————————————————

/** Arranca `postgres` con la salida en `log`; devuelve el proceso hijo. */
function arrancarPostgres(bin, datos, puerto, log) {
  const salida = openSync(log, 'a');
  const comunes = ['-D', datos, '-p', String(puerto), '-c', 'listen_addresses=127.0.0.1'];
  const opcionesProceso = {
    stdio: ['ignore', salida, salida],
    env: process.env,
    cwd: tmpdir(),
  };

  if (process.platform !== 'win32') {
    return spawn(bin.postgres, comunes, opcionesProceso);
  }

  // `cmd.exe /s /c "…"`: sin él, postgres.exe muere con 0xC0000142 al heredar
  // las DLL de MSYS (ver la nota de cabecera).
  const linea = [bin.postgres, ...comunes].map((parte) => `"${parte}"`).join(' ');
  return spawn('cmd.exe', ['/d', '/s', '/c', `"${linea}"`], {
    ...opcionesProceso,
    windowsVerbatimArguments: true,
  });
}

async function esperarArranque(hijo, puerto) {
  const limite = Date.now() + ESPERA_ARRANQUE_MS;
  while (Date.now() < limite) {
    if (hijo.exitCode !== null) {
      throw new Error(`postgres terminó con código ${hijo.exitCode} antes de escuchar.`);
    }
    if (await abierto(puerto)) return;
    await dormir(150);
  }
  throw new Error(`postgres no abrió el puerto ${puerto} en ${ESPERA_ARRANQUE_MS / 1000} s.`);
}

async function pararPostgres(hijo, puerto) {
  if (hijo.exitCode !== null || !hijo.pid) return;

  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(hijo.pid), '/T', '/F'], { stdio: 'pipe' });
    } catch {
      // Ya no estaba: el servidor se apagó solo.
    }
  } else {
    hijo.kill('SIGTERM');
  }

  const limite = Date.now() + ESPERA_PARADA_MS;
  while (Date.now() < limite) {
    if (!(await abierto(puerto))) return;
    await dormir(200);
  }
}

/** `rmSync` con reintentos: en Windows un fichero puede seguir bloqueado. */
function borrarCarpeta(carpeta) {
  for (let intento = 0; intento < 10; intento += 1) {
    try {
      rmSync(carpeta, { recursive: true, force: true });
      return;
    } catch {
      esperaBloqueante(200);
    }
  }
}

/** Pausa sin `await`; solo para los reintentos de `borrarCarpeta`. */
function esperaBloqueante(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function colaLog(log, lineas = 20) {
  if (!existsSync(log)) return '';
  return readFileSync(log, 'utf8').trimEnd().split('\n').slice(-lineas).join('\n');
}

// ————————————————————————————— ejecución —————————————————————————————

async function principal() {
  // CI y quien ya tenga una base: nada que arrancar.
  const externa = process.env.PII_CORTE_DATABASE_URL?.trim();
  if (externa) {
    console.log('[postgres] uso el PII_CORTE_DATABASE_URL ya definido; no arranco nada.');
    return correrSuites(externa);
  }

  const bin = binariosLocales() ?? (await binariosPortatiles());
  const puerto = await puertoLibre(opciones.puerto ?? PUERTO_BASE, opciones.puerto);

  const trabajo = mkdtempSync(path.join(tmpdir(), 'dinamo-pg-'));
  const datos = path.join(trabajo, 'data');
  const log = path.join(trabajo, 'postgres.log');
  const url = `postgresql://${USUARIO}@127.0.0.1:${puerto}/postgres`;

  ejecutar(
    bin.initdb,
    ['-D', datos, '-U', USUARIO, '-A', 'trust', '-E', 'UTF8', '--locale=C'],
    'initdb'
  );
  console.log(`[postgres] 127.0.0.1:${puerto} (datos en ${datos})`);

  const hijo = arrancarPostgres(bin, datos, puerto, log);

  // Ctrl+C: se apaga el servidor antes de salir, para no dejar el puerto tomado.
  process.once('SIGINT', () => {
    pararPostgres(hijo, puerto).finally(() => process.exit(130));
  });

  let codigo = 1;
  try {
    await esperarArranque(hijo, puerto);
    codigo = await correrSuites(url);
  } catch (error) {
    const detalle = colaLog(log);
    console.error(`[postgres] ${error instanceof Error ? error.message : error}`);
    if (detalle) console.error(`[postgres] cola de ${log}:\n${detalle}`);
  } finally {
    await pararPostgres(hijo, puerto);
    if (opciones.keep) {
      console.log(`[postgres] servidor parado; los datos siguen en ${datos}`);
      console.log(
        `[postgres] para levantarlo otra vez: "${bin.postgres}" -D "${datos}" -p ${puerto}`
      );
    } else {
      borrarCarpeta(trabajo);
    }
  }

  return codigo;
}

function correrSuites(url) {
  console.log(`[postgres] suites: ${aCorrer.join(' ')}`);
  const resultado = spawn(process.execPath, [VITEST, 'run', ...aCorrer], {
    cwd: RAIZ,
    stdio: 'inherit',
    env: { ...process.env, PII_CORTE_DATABASE_URL: url },
  });

  return new Promise((resolve) => {
    resultado.once('exit', (codigo, senal) => {
      if (senal) {
        console.error(`[postgres] Vitest terminó por la señal ${senal}.`);
        resolve(1);
        return;
      }
      console.log(`[postgres] Vitest terminó con código ${codigo ?? 1}.`);
      resolve(codigo ?? 1);
    });
  });
}

principal()
  .then((codigo) => process.exit(codigo))
  .catch((error) => {
    console.error(`[postgres] ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
