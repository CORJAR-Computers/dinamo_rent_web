/**
 * Patrones de la regla 10 de la guardia de contacto.
 *
 * Se separan del script para poder probarlos sin ejecutar la guardia completa.
 * Los cubre `tests/contactPatterns.test.ts`.
 */

// Enlace `tel:` literal. `(?<![\w-])` evita confundir «hotel:» o «data-tel:» con un enlace.
export const TEL_LITERAL = /(?<![\w-])tel:/gi;

// Fijo con indicativo: +57 605 123 4567, (605) 123-4567, 6012345678, etc.
// El indicativo es 60[1-8] (o el antiguo 1) y el abonado tiene 7 dígitos que no
// empiezan por 0 (`[1-9]`, no `[2-9]`: el ejemplo 605 123 4567 empieza por 1).
// `(?<!\d)` impide que el indicativo 1 se cuele en la cola de un móvil
// (`301 234 5678` tiene `1 234 5678` al final).
export const LANDLINE_LITERAL =
  /(?<!\d)(?:\(?\+?57\)?[\s.()-]*)?(?:\(?60[1-8]\)?|\(?1\)?)[\s.-]*[1-9]\d{2}[\s.-]*\d{4}\b/g;
