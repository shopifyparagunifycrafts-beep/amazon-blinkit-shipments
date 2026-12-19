/**
 * Carton size maths of the Blinkit "Took a SS" / ItemDataBase sheets. Pure, so the server, the screens and the tests all use the same formulas.
 *   VM (volume)      per unit = L × B × H × 6 ÷ (1728 × pieces per carton)        (L, B, H in inches)
 *   DM (dead weight) per unit = carton weight ÷ pieces per carton                  (kg)
 *   Boxes                     = quantity ÷ pieces per carton, rounded up
 */
export const hasSize = (l: number | null | undefined, b: number | null | undefined, h: number | null | undefined) => !!l && !!b && !!h && l > 0 && b > 0 && h > 0;

export function vmPerUnit(l: number | null | undefined, b: number | null | undefined, h: number | null | undefined, boxQty: number): number | null {
  return hasSize(l, b, h) && boxQty > 0 ? (l! * b! * h! * 6) / (1728 * boxQty) : null;
}
export function dmPerUnit(w: number | null | undefined, boxQty: number): number | null {
  return w != null && w > 0 && boxQty > 0 ? w / boxQty : null;
}
export const boxesFor = (qty: number, boxQty: number) => (boxQty > 0 ? Math.ceil(qty / boxQty) : 0);

export interface DimInput { sku: string; l: number | null; b: number | null; h: number | null; w: number | null; boxQty: number }
/** Checks a carton size entered by hand. Returns the cleaned numbers or throws a message a person can act on. */
export function checkDimensions(i: { l: unknown; b: unknown; h: unknown; w: unknown; boxQty: unknown }): Omit<DimInput, 'sku'> {
  const num = (v: unknown, label: string, max: number): number | null => {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${label} must be a number above zero`);
    if (n > max) throw new Error(`${label} is too large (maximum ${max})`);
    return Math.round(n * 1000) / 1000;
  };
  const l = num(i.l, 'Length', 1000), b = num(i.b, 'Breadth', 1000), h = num(i.h, 'Height', 1000), w = num(i.w, 'Weight', 10000);
  const set = [l, b, h].filter(x => x !== null).length;
  if (set > 0 && set < 3) throw new Error('Enter length, breadth and height together (or leave all three empty)');
  if (set === 0 && w === null) throw new Error('Enter the carton size and/or weight');
  const bq = i.boxQty === null || i.boxQty === undefined || String(i.boxQty).trim() === '' ? 1 : Number(i.boxQty);
  if (!Number.isInteger(bq) || bq < 1 || bq > 100000) throw new Error('Pieces per carton must be a whole number, 1 or more');
  return { l, b, h, w, boxQty: bq };
}
