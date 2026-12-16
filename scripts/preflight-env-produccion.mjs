#!/usr/bin/env node
/**
 * Preflight de variables para el corte a producción (docs/PLAN_CORTE_PRODUCCION.md).
 *
 * Comprueba qué variables del corte existen ya en Vercel y cuáles faltan, **por
 * nombre**: nunca lee ni imprime valores. La CLI las muestra como `Hidden` o como
 * un texto cifrado; aquí sólo se mira la primera columna y el resto de la línea se
 * descarta.
 *
 * Uso:
 *   node scripts/preflight-env-produccion.mjs
 *   node scripts/preflight-env-produccion.mjs --environment preview
 *
 * Opciones:
 *   --environment <production|preview|development>   (por defecto production)
 *   --scope <equipo>                                 pasa --scope a la CLI
 *
 * Código de salida: 0 con todas las requeridas presentes · 1 si falta alguna ·
 * 2 si no se pudo consultar Vercel (CLI ausente o sin sesión).
 *
 * Límite conocido: comprueba presencia, no corrección. Una variable puede existir
 * con el valor de certificación en lugar del de producción, y eso no se distingue
 * desde fuera; el valor real se revisa en el panel de Vercel, nunca aquí.
 */

import { execSync } from 'node:child_process';

/** Variables sin las que el corte no arranca. */
const REQUERIDAS = [
  ['DATABASE_URL', 'conexión de la app (con pool)'],
  ['DIRECT_URL', 'migraciones y scripts (sin pool)'],
  ['PII_KEY', 'cifrado de documentos y correos'],
  ['ADMIN_PASSWORD', 'entrada al panel de administración'],
  ['ADMIN_SECRET', 'firma de la sesión de administrador'],
  ['CRON_SECRET', 'bearer de las tres tareas programadas (fail closed)'],
  ['P2P_ENV', 'entorno de PlacetoPay (sandbox o producción)'],
  ['P2P_LOGIN', 'login del comercio en PlacetoPay'],
  ['P2P_TRAN_KEY', 'llave de transacción de PlacetoPay'],
  ['P2P_RETURN_URL', 'retorno del checkout a la web'],
  ['P2P_NOTIFICATION_URL', 'webhook de notificaciones de PlacetoPay']
];

/** Útiles pero no bloqueantes: si faltan, se avisa y se sigue. */
const RECOMENDADAS = [
  ['DESKTOP_SYNC_TOKEN', 'token del sync de escritorio'],
  ['P2P_PAYMENT_METHODS', 'métodos de pago ofrecidos (tiene valor por defecto)'],
  ['RESEND_API_KEY', 'envío del aviso de la purga por Resend (clave re_…)'],
  ['AVISO_PURGA_FROM', 'remitente verificado del aviso de la purga'],
  ['AVISO_PURGA_EMAIL', 'destinatarios del aviso de la purga, separados por coma']
];

const ENTORNOS = ['production', 'preview', 'development'];

const args = parseArgs(process.argv.slice(2));
const ENTORNO = String(args.environment || 'production');
const SCOPE = args.scope ? String(args.scope) : '';

// Van dentro de una línea de comandos: se aceptan sólo formas conocidas.
if (!ENTORNOS.includes(ENTORNO)) {
  console.error(`Entorno no válido: ${ENTORNO}. Usa ${ENTORNOS.join(', ')}.`);
  process.exit(2);
}
if (SCOPE && !/^[A-Za-z0-9_-]+$/.test(SCOPE)) {
  console.error('El scope sólo admite letras, números, guiones y guiones bajos.');
  process.exit(2);
}

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const marca = (ok) => (ok ? pintar('OK ', '32') : pintar('FALTA', '31'));
const pintar = (texto, codigo) => (COLOR ? `\u001b[${codigo}m${texto}\u001b[0m` : texto);

function parseArgs(argv) {
  const salida = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const clave = arg.slice(2);
    const siguiente = argv[i + 1];
    if (siguiente && !siguiente.startsWith('--')) {
      salida[clave] = siguiente;
      i++;
    } else {
      salida[clave] = true;
    }
  }
  return salida;
}

/**
 * Nombres de las variables del entorno pedido. Sólo la primera columna: el valor
 * (o su texto cifrado) no se usa ni se imprime.
 */
function nombresEnVercel(entorno) {
  const opciones = {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
  };
  const comando = `env ls --environment ${entorno}${SCOPE ? ` --scope ${SCOPE}` : ''}`;

  let salida;
  try {
    salida = execSync(`vercel ${comando}`, opciones);
  } catch {
    // Sin `vercel` en el PATH: se usa el que descargue npx (misma sesión y
    // mismo proyecto enlazado en .vercel/).
    salida = execSync(`npx --yes vercel ${comando}`, opciones);
  }

  const nombres = new Set();
  for (const linea of salida.split('\n')) {
    // Fila de la tabla: ` NOMBRE   <valor>   Tipo   Entornos   …`
    const fila = /^\s*([A-Z][A-Z0-9_]*)\s{2,}/.exec(linea);
    if (fila) nombres.add(fila[1]);
  }
  return nombres;
}

let presentes;
try {
  presentes = nombresEnVercel(ENTORNO);
} catch (err) {
  const motivo = err instanceof Error ? err.message.split('\n')[0] : String(err);
  console.error(`No se pudo consultar Vercel (entorno ${ENTORNO}): ${motivo}`);
  console.error('Comprueba que la CLI esté instalada y con sesión: npx vercel whoami');
  process.exit(2);
}

console.log(`Variables del corte en Vercel · entorno ${ENTORNO}`);
console.log('(sólo nombres: ningún valor se lee ni se imprime)\n');

const faltanRequeridas = [];
for (const [nombre, para] of REQUERIDAS) {
  const ok = presentes.has(nombre);
  if (!ok) faltanRequeridas.push(nombre);
  console.log(`  ${marca(ok).padEnd(6)} ${nombre.padEnd(22)} ${para}`);
}

const faltanRecomendadas = [];
for (const [nombre, para] of RECOMENDADAS) {
  const ok = presentes.has(nombre);
  if (!ok) faltanRecomendadas.push(nombre);
  console.log(`  ${marca(ok).padEnd(6)} ${nombre.padEnd(22)} ${para} (recomendada)`);
}

console.log(
  `\n${REQUERIDAS.length - faltanRequeridas.length}/${REQUERIDAS.length} requeridas presentes · ` +
    `${RECOMENDADAS.length - faltanRecomendadas.length}/${RECOMENDADAS.length} recomendadas presentes`
);

if (faltanRecomendadas.length) {
  console.warn(`\n[aviso] Recomendadas sin definir: ${faltanRecomendadas.join(', ')}`);
}

if (faltanRequeridas.length) {
  console.error(`\nFalta lo bloqueante: ${faltanRequeridas.join(', ')}`);
  console.error('Sin eso el corte no se puede completar; el resto del plan sigue en docs/PLAN_CORTE_PRODUCCION.md.');
  process.exit(1);
}

console.log('\nTodas las requeridas están definidas. Recuerda que esto es presencia:');
console.log('que el valor sea el de producción (no el de certificación) se revisa en el panel.');
