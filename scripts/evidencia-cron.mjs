#!/usr/bin/env node
/**
 * Evidencia para Evertec: la programación del cron y el registro de peticiones
 * de una corrida de `/api/cron/p2p-check-pending`
 * (ver `docs/HANDOFF_CERTIFICACION_Y_ESTADO.md` §6.4).
 *
 * Dos consultas con la CLI de Vercel ya autenticada (`vercel login` o
 * `VERCEL_TOKEN` en el entorno), y nada más:
 *
 *   1. `vercel crons list --json` — la programación registrada en el proyecto:
 *      `{crons: [{path, schedule}], enabled, modified, undeployed}`.
 *   2. `vercel logs requests --json` — los registros de petición de la ruta: una
 *      línea JSON por registro y una `summary` final con el rango real y la
 *      paginación. Es el «log de ejecución»: el endpoint no imprime nada cuando
 *      termina bien, así que el registro de petición (hora, método, estado) es
 *      la prueba de la corrida. Si una corrida falla, el registro trae el 500 y
 *      el detalle se pide aparte con `vercel logs runtime`.
 *
 * Una invocación del programador se reconoce por `clientUserAgent:
 * vercel-cron/1.0`; una prueba manual con bearer no lleva ese agente.
 *
 * La ventana por defecto son las últimas 24 h, pero nunca empieza antes del
 * 1-dic-2026 15:45 UTC: el último barrido de la recurrencia de 10 minutos fue a
 * las 15:40:49 de ese día, y contarlo hace salir INCOMPLETA una corrida diaria
 * correcta. Para acotarla a mano, `--since` acepta ISO 8601 o relativo.
 *
 * Uso:
 *   node scripts/evidencia-cron.mjs --dry-run
 *   node scripts/evidencia-cron.mjs
 *   node scripts/evidencia-cron.mjs --since 48h --out docs/evidencias/prueba.txt
 *
 * Opciones:
 *   --since <tiempo>  Ventana de los registros: ISO 8601 o relativa (24 h; nunca antes
 *                     del corte del 1-dic-2026 15:45 UTC).
 *   --out <ruta>      Salida (docs/evidencias/EVIDENCIA_CRON_<hoy>.txt).
 *   --dry-run         Imprime los comandos sin ejecutar ni escribir nada.
 *
 * Código de salida: 0 si la programación es la del repositorio y hay una única
 * ejecución del cron con HTTP 200 en la ventana; 1 en cualquier otro caso. El
 * .txt se escribe igual, para que la captura quede aunque falte algo.
 */

import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const ROUTE = '/api/cron/p2p-check-pending';
const ENVIRONMENT = 'production';
/** Registros por consulta; la CLI no deja pasar de 10 000 y por defecto da 100. */
const RECORDS = '100';
/**
 * Corte de la programación diaria: el último barrido de la recurrencia de 10
 * minutos (cron cada 10 min) fue el 1-dic-2026 a las 15:40:49 UTC, antes de que el
 * `0 8 * * *` tomara el relevo. La ventana no arranca antes de esa hora: si lo
 * hiciera, contaría las ejecuciones de la programación vieja y el informe
 * saldría INCOMPLETA con una corrida diaria correcta.
 */
const SINCE_FLOOR = Date.parse('2026-12-01T15:45:00Z');
/** Ventana por defecto de la consulta de registros. */
const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  printHelp();
  process.exit(0);
}

const now = Date.now();
const since = String(args.since || defaultSince(now));
const floored = !args.since && now - DEFAULT_WINDOW_MS < SINCE_FLOOR;
const dryRun = Boolean(args['dry-run']);
const out = resolve(String(args.out || `docs/evidencias/EVIDENCIA_CRON_${new Date().toISOString().slice(0, 10)}.txt`));

const commands = {
  crons: ['crons', 'list', '--json'],
  requests: [
    'logs',
    'requests',
    '--query',
    `requestPath:${ROUTE}`,
    '--since',
    since,
    '--environment',
    ENVIRONMENT,
    '--limit',
    RECORDS,
    '--json'
  ]
};

if (dryRun) {
  console.log('Comandos que se ejecutarían (sin ejecutar nada):\n');
  for (const argv of Object.values(commands)) console.log(`$ ${cmdLine(argv)}`);
  console.log(`\nEscribiría: ${display(out)}`);
} else {
  main();
}

function main() {
  const crons = run(commands.crons);
  const requests = run(commands.requests);

  const expected = repoSchedule();
  const registered = cronsOf(crons.stdout);
  const log = parseLog(requests.stdout);
  const runs = cronRuns(log.records);

  const scheduleOk =
    expected !== null && registered.schedules.length === 1 && registered.schedules[0] === expected;
  const enabled = registered.enabled === true;
  const singleRun = runs.length === 1;
  const last = runs.at(-1);
  const lastOk = Boolean(last) && Number(last.status) === 200;
  const truncated = Boolean(log.summary?.pagination?.hasMore);
  const runCount = truncated ? `al menos ${runs.length}` : String(runs.length);
  const complete = crons.ok && requests.ok && scheduleOk && enabled && singleRun && lastOk;

  const lines = [
    'Evidencia — Cron P2P (/api/cron/p2p-check-pending) en Vercel',
    '============================================================================',
    '',
    `Captura        : ${new Date().toISOString()}`,
    `Proyecto       : ${projectName()}`,
    `Entorno        : ${ENVIRONMENT}`,
    `Ruta           : ${ROUTE}`,
    `Ventana        : --since ${since}${floored ? ' (acotada al corte del 1-dic-2026)' : ''}`,
    ...(log.summary?.timeRange
      ? [`Rango real     : ${log.summary.timeRange.start} → ${log.summary.timeRange.end}`]
      : []),
    'Autorización   : sesión de `vercel login` o VERCEL_TOKEN (valor no incluido)',
    '',
    '--- 1) Programación registrada en Vercel ---',
    `$ ${cmdLine(commands.crons)}`,
    '',
    crons.ok ? crlf(crons.stdout) : `ERROR: ${crons.stderr.trim()}`,
    '',
    `Programación en vercel.json (repo) : ${expected ?? 'la ruta no aparece en vercel.json'}`,
    `Programación en Vercel             : ${registered.schedules.join(', ') || 'la ruta no aparece en el listado'}`,
    `Coinciden                          : ${scheduleOk ? 'sí' : 'no'}`,
    `Crons habilitados en el proyecto   : ${registered.enabled === null ? 'no se pudo leer' : enabled ? 'sí' : 'no'}`,
    '',
    '--- 2) Invocaciones del cron en la ventana (log de ejecución) ---',
    `$ ${cmdLine(commands.requests)}`,
    '',
    requests.ok ? crlf(requests.stdout) || '(sin registros)' : `ERROR: ${requests.stderr.trim()}`,
    '',
    `Ejecuciones del programador : ${runCount}`,
    ...(last ? [`Última ejecución            : ${last.at} (HTTP ${last.status})`] : []),
    ...(truncated
      ? [`La ventana tiene más registros de los ${RECORDS} que trae la consulta: acortar --since para ver el resto.`]
      : []),
    ''
  ];

  const reading = [];
  if (scheduleOk) {
    reading.push(
      `- El programador tiene ${ROUTE} en «${registered.schedules[0]}», igual que vercel.json: un único barrido cada 24 h.`
    );
  } else if (registered.schedules.length && expected) {
    reading.push(
      `- La programación registrada (${registered.schedules.join(', ')}) no es la del repositorio (${expected}): falta desplegar el vercel.json actual.`
    );
  } else {
    reading.push('- No se pudo confirmar la programación: revisar la salida del punto 1.');
  }
  if (!enabled && registered.enabled !== null) {
    reading.push('- Los crons del proyecto están deshabilitados: no se ejecutará ningún barrido.');
  }
  if (floored) {
    reading.push(
      '- La ventana arranca el 1-dic-2026 a las 15:45 UTC, justo después del último barrido de la recurrencia de 10 minutos (15:40:49): antes de esa hora la cuenta incluiría ejecuciones de la programación vieja.'
    );
  }

  if (runs.length === 0) {
    reading.push(
      '- Ninguna petición de la ruta con agente vercel-cron/1.0: o el barrido diario no está desplegado, o aún no ha corrido, o la ventana no lo cubre (--since).'
    );
  } else {
    reading.push(
      `- ${runCount} ejecución(es) del cron en la ventana; la última ${last.at} con HTTP ${last.status}.` +
        (singleRun ? '' : ' Se esperaba una sola cada 24 h: el programador sigue repitiendo.')
    );
    if (!lastOk) reading.push('- La última ejecución no terminó con HTTP 200: revisar `vercel logs runtime`.');
  }

  const reasons = [];
  if (!crons.ok) reasons.push('la consulta de crons falló');
  if (!requests.ok) reasons.push('la consulta de registros falló');
  if (!scheduleOk) reasons.push('la programación registrada no coincide con la del repositorio');
  if (!enabled && registered.enabled !== null) reasons.push('los crons están deshabilitados');
  if (runs.length !== 1) reasons.push(`se esperaba 1 ejecución del cron y hay ${runCount}`);
  if (runs.length === 1 && !lastOk) reasons.push('la ejecución no terminó con HTTP 200');
  const verdict = complete ? 'COMPLETA: programación y ejecución documentadas.' : `INCOMPLETA: ${reasons.join('; ')}.`;

  lines.push('--- Lectura del resultado ---', ...reading, '', `Estado: ${verdict}`, '');

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, lines.join('\r\n'), 'utf8');

  console.log(reading.join('\n'));
  console.log(`\nEstado: ${verdict}`);
  console.log(`\nEvidencia escrita en ${display(out)}`);

  process.exitCode = complete ? 0 : 1;
}

/* ------------------------------- captura ------------------------------- */

function run(argv) {
  try {
    const stdout = execSync(cmdLine(argv), {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024
    });
    return { ok: true, stdout, stderr: '' };
  } catch (err) {
    return { ok: false, stdout: String(err.stdout || ''), stderr: String(err.stderr || err.message || '') };
  }
}

/** Ventana por defecto: 24 h hacia atrás, sin cruzar el corte del 1-dic-2026. */
function defaultSince(now) {
  return new Date(Math.max(now - DEFAULT_WINDOW_MS, SINCE_FLOOR)).toISOString();
}

/** Programación esperada según el `vercel.json` del repositorio. */
function repoSchedule() {
  try {
    const config = JSON.parse(readFileSync(resolve('vercel.json'), 'utf8'));
    return (config.crons || []).find((cron) => cron.path === ROUTE)?.schedule ?? null;
  } catch {
    return null;
  }
}

/** `{crons: [{path, schedule}], enabled}` tal como lo devuelve la CLI. */
function cronsOf(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    const ours = (parsed?.crons || []).filter((cron) => cron?.path === ROUTE);
    return {
      schedules: [...new Set(ours.map((cron) => String(cron.schedule)))],
      enabled: typeof parsed?.enabled === 'boolean' ? parsed.enabled : null
    };
  } catch {
    return { schedules: [], enabled: null };
  }
}

/** Registros de `vercel logs --json`: una línea por registro y una `summary`. */
function parseLog(stdout) {
  const records = [];
  let summary = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry?.type === 'summary') summary = entry;
      else records.push(entry);
    } catch {
      /* línea de texto: queda en crudo en el informe */
    }
  }
  return { records, summary };
}

/** Peticiones hechas por el programador de Vercel (`vercel-cron/1.0`). */
function cronRuns(records) {
  return records
    .filter((record) => String(record?.data?.clientUserAgent || '').includes('vercel-cron'))
    .map((record) => ({ at: record.data.timestamp, status: record.data.httpStatus }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

function projectName() {
  try {
    const linked = JSON.parse(readFileSync(resolve('.vercel/project.json'), 'utf8'));
    return `${linked.projectName} (${linked.orgId})`;
  } catch {
    return 'proyecto enlazado (no se pudo leer .vercel/project.json)';
  }
}

/* ------------------------------- helpers ------------------------------ */

/** Normaliza a CRLF lo que se pega en el .txt (la CLI mezcla saltos). */
function crlf(text) {
  return String(text).trim().replace(/\r?\n/g, '\r\n');
}

/** Línea de comando para el informe; nunca lleva credenciales. */
function cmdLine(argv) {
  return ['vercel', ...argv.map((arg) => (/[\s"]/.test(arg) ? `"${arg}"` : arg))].join(' ');
}

function display(path) {
  const base = process.cwd();
  return path.startsWith(base) ? relative(base, path) : path;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function printHelp() {
  console.log(
    [
      'Uso: node scripts/evidencia-cron.mjs [--since <tiempo>] [--out <ruta>] [--dry-run]',
      '',
      'Captura la programación del cron y el registro de peticiones de',
      `${ROUTE} con la CLI de Vercel ya autenticada.`,
      '',
      '  --since <tiempo>  Ventana de los registros (24 h por defecto, sin empezar antes',
      '                    del 1-dic-2026 15:45 UTC, cuando aún corría la recurrencia vieja).',
      '  --out <ruta>      Archivo de salida.',
      '  --dry-run         Imprime los comandos sin ejecutar nada.',
      '  --help            Esto.'
    ].join('\n')
  );
}
