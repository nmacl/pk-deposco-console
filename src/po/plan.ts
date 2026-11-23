/**
 * Pure receipt planner for the PO pull (Deposco PO Overage Spec, agreed 2026-11-18).
 *
 * Input: the BC purchase-order lines (bmiPurchaseOrderLines, flags included) and Deposco's
 * receipt events. Output: what to receive on which line, split three ways —
 *   lines     original (rep-entered) lines, never beyond their ordered quantity
 *   overages  extra units of an item already on the PO, keyed by the ORIGINAL line; BC grows
 *             or creates that line's single Deposco Overage line
 *   added     items Deposco received that are not on the PO (no line, or received against a
 *             line of a different item); BC grows or creates one Deposco Added Item line each
 * No I/O, so it is unit-tested in test/po-plan.test.mjs.
 */

export interface PlanLine {
  lineNo: number;
  type: string;
  itemNo: string;
  variantCode: string;
  webshopVariantCode: string;
  locationCode: string;
  quantity: number;
  quantityReceived: number;
  deposcoOverage: boolean;
  deposcoAddedItem: boolean;
  overageOfLineNo: number;
}

export interface PlanReceipt {
  /** Deposco orderLine lineNumber, e.g. "WSP29859-20000" — the suffix is the BC Line No. */
  lineNumber: string;
  /** Deposco item number == BC WebshopVariantCode. */
  item: string;
  quantity: number;
}

export interface ReceiptPlan {
  lines: Array<{ lineNo: number; quantity: number }>;
  overages: Array<{ lineNo: number; quantity: number; item: string; ordered: number; deposco: number }>;
  added: Array<{ item: string; quantity: number; existing: PlanLine | null; why: string }>;
  /** BC line numbers whose receipts contributed (for the posting-date pick). */
  receiptSeqs: Set<number>;
  stats: { inSync: number; bcAhead: number; noDeposco: number; unparseable: number };
  log: string[];
}

const seqOf = (lineNumber: string): number => parseInt(lineNumber.split('-').pop() ?? '', 10);
const same = (a: string, b: string): boolean => a.trim().toUpperCase() === b.trim().toUpperCase();

export function planReceipt(bcLines: PlanLine[], receipts: PlanReceipt[]): ReceiptPlan {
  const plan: ReceiptPlan = { lines: [], overages: [], added: [], receiptSeqs: new Set(), stats: { inSync: 0, bcAhead: 0, noDeposco: 0, unparseable: 0 }, log: [] };
  const orig = new Map(bcLines.filter((l) => l.type === 'Item' && !l.deposcoOverage && !l.deposcoAddedItem).map((l) => [l.lineNo, l]));
  const overOf = new Map(bcLines.filter((l) => l.deposcoOverage).map((l) => [l.overageOfLineNo, l]));
  const addedBy = new Map(bcLines.filter((l) => l.deposcoAddedItem).map((l) => [l.webshopVariantCode.toUpperCase(), l]));

  // Aggregate Deposco: per original line when the item matches, else per item (added bucket).
  const depBySeq = new Map<number, number>();
  const depAdded = new Map<string, { item: string; qty: number; why: Set<string> }>();
  for (const r of receipts) {
    const seq = seqOf(r.lineNumber);
    if (!Number.isFinite(seq)) { plan.stats.unparseable++; plan.log.push(`⚠ unparseable receipt lineNumber "${r.lineNumber}" — skipped`); continue; }
    plan.receiptSeqs.add(seq);
    const line = orig.get(seq);
    // A line whose WebshopVariantCode went blank after the push still matches by line number —
    // it was pushed with one, so Deposco's item on that line IS this line's item.
    if (line && (!line.webshopVariantCode || same(line.webshopVariantCode, r.item))) { depBySeq.set(seq, (depBySeq.get(seq) ?? 0) + r.quantity); continue; }
    const key = r.item.toUpperCase();
    const a = depAdded.get(key) ?? { item: r.item, qty: 0, why: new Set<string>() };
    a.qty += r.quantity;
    a.why.add(line ? `received against line ${seq} (${line.webshopVariantCode})` : `no BC line ${seq}`);
    depAdded.set(key, a);
  }

  for (const [seq, line] of [...orig].sort((a, b) => a[0] - b[0])) {
    if (!depBySeq.has(seq)) { plan.stats.noDeposco++; continue; }
    const dep = depBySeq.get(seq)!;
    const over = overOf.get(seq);
    const bc = line.quantityReceived + (over?.quantityReceived ?? 0);
    const delta = dep - bc;
    if (delta === 0) { plan.stats.inSync++; continue; }
    if (delta < 0) { plan.stats.bcAhead++; plan.log.push(`line ${seq} ${line.webshopVariantCode}: deposco=${dep} bc=${bc} BC ahead, SKIP`); continue; }
    // ponytail: ordered minus received is the room on the rep's line; anything past it is overage.
    const toLine = Math.min(delta, Math.max(0, line.quantity - line.quantityReceived));
    const toOver = delta - toLine;
    if (toLine > 0) plan.lines.push({ lineNo: seq, quantity: toLine });
    if (toOver > 0) plan.overages.push({ lineNo: seq, quantity: toOver, item: line.webshopVariantCode, ordered: line.quantity, deposco: dep });
    plan.log.push(`line ${seq} ${line.webshopVariantCode}: deposco=${dep} bc=${bc} → line +${toLine}${toOver ? ` overage +${toOver}${over ? ' (grow)' : ' (new line)'}` : ''}`);
  }

  for (const a of depAdded.values()) {
    const existing = addedBy.get(a.item.toUpperCase()) ?? null;
    const bc = existing?.quantityReceived ?? 0;
    const delta = a.qty - bc;
    const why = [...a.why].join('; ');
    if (delta === 0) { plan.stats.inSync++; continue; }
    if (delta < 0) { plan.stats.bcAhead++; plan.log.push(`added ${a.item}: deposco=${a.qty} bc=${bc} BC ahead, SKIP`); continue; }
    plan.added.push({ item: a.item, quantity: delta, existing, why });
    plan.log.push(`added ${a.item}: deposco=${a.qty} bc=${bc} → +${delta} ${existing ? '(grow)' : '(new line)'} [${why}]`);
  }
  return plan;
}
