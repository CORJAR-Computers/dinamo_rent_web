/**
 * Piezas del código de reserva que necesitan el servidor y el formulario.
 *
 * El generador autoritativo es `genReservationCode()` de `server/helpers.ts`
 * (`node:crypto`). Aquí solo viven el alfabeto y la forma del código, para que el
 * valor provisional del formulario no vuelva al formato antiguo de 4 dígitos.
 */

/**
 * Alfabeto de los códigos: base32 de Crockford sin `I`, `L`, `O` ni `U`, que son
 * los que se confunden al dictar por teléfono o al copiar a mano.
 */
export const ALFABETO_CODIGO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Longitud de la parte aleatoria del código. Ocho caracteres dan 32^8 ≈ 1,1·10¹²
 * combinaciones por año (frente a las 9.000 del formato antiguo) y el código
 * completo mide 17.
 */
export const LARGO_CODIGO = 8;

/**
 * Código provisional que el formulario muestra hasta que el servidor asigna el
 * real. Usa el mismo formato (`DIN-AAAA-XXXXXXXX`) y el mismo alfabeto, y azar
 * del navegador: un valor previsible aquí no protege nada, pero tampoco debe
 * parecer el formato retirado.
 *
 * 256 es múltiplo de 32, así que el módulo reparte los 256 valores del byte por
 * igual entre las 32 letras.
 */
export function codigoReservaProvisional(year = new Date().getFullYear()): string {
  const bytes = new Uint8Array(LARGO_CODIGO);
  globalThis.crypto.getRandomValues(bytes);
  let azar = '';
  for (const byte of bytes) azar += ALFABETO_CODIGO[byte % ALFABETO_CODIGO.length];
  return `DIN-${year}-${azar}`;
}
