/**
 * Which sales-return lines go to Deposco, and whether BC has to move the line to the warehouse
 * location before it can receive it.
 *
 *   'wms'   the line already sits on a WMS location (WESTERLY) — pushed and received as-is.
 *   'flip'  a STOCKED variant (Item Variant "Stock Item") on a non-warehouse holding location
 *           (RETURN / DROPSHIP, where a return order mirrors the sales order it came from).
 *           Pushed to Deposco; when Deposco receives it the line's Location Code is changed to
 *           the warehouse location and received there. Until then it stays where it was, so the
 *           planning worksheet does not count an unscheduled customer return as inbound stock.
 *   null    everything else — never sent, never touched.
 *
 * Decided with Jack Marovelli 2026-12-02: removes the manual "flip the location, then import"
 * step ops did for every stocked return. `from` is the first return order number the stocked
 * rule applies to; blank = rule off (old behaviour: WMS lines only).
 */
export interface ReturnRule { wms: Set<string>; holding: Set<string>; from: string }
export interface ReturnLineLike { type: string; locationCode?: string; webshopVariantCode?: string; quantity: number; stockItem?: boolean }

export function returnLineTarget(orderNo: string, l: ReturnLineLike, rule: ReturnRule): 'wms' | 'flip' | null {
  if (l.type !== 'Item' || !l.webshopVariantCode || !(l.quantity > 0)) return null;
  const loc = (l.locationCode ?? '').toUpperCase();
  if (rule.wms.has(loc)) return 'wms';
  if (rule.from && orderNo >= rule.from && l.stockItem === true && rule.holding.has(loc)) return 'flip';
  return null;
}
