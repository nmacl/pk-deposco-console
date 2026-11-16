/**
 * Long-running sync worker — deploy to Railway as a worker process.
 *
 * Every SYNC_INTERVAL_MS:
 *   1. Lists BC Open WSP POs with number > PO_THRESHOLD
 *   2. For each PO:
 *      - Push BC → Deposco: POST /orders/purchaseOrders (creates Deposco PO)
 *      - Pull Deposco → BC: aggregate /receipts, diff vs BC receivedQuantity,
 *        post receive-only via bmiPurchaseReceipts (AL: PK Purch Receive Mgt) —
 *        one POST per pull, tagged RCPT-{poNo}-{epoch} on the posted receipt
 *
 * Env:
 *   SYNC_INTERVAL_MS  (default 60000)   — sleep between ticks
 *   PO_THRESHOLD      (default WSP32151) — only POs with number > this
 *   BC_*              BC auth + environment + company
 *   DEPOSCO_*         Deposco auth + env + company
 */
import 'dotenv/config';
import { type AxiosError } from 'axios';
import { getBcToken } from '../auth.js';
import { getDeposcoToken, type DeposcoConfig } from '../deposco.js';
import { loadBcConfig, loadDeposcoConfig, type SyncBcConfig } from '../sync/config.js';
import { bcApiBase, bcOdataBase, bmiApiBase, getCompanyId, authReq } from '../sync/bc-client.js';
import { postDeposcoOrder, lookupDeposcoOrderId, reopenDeposcoOrder, fetchDeposcoReceipts, latestReceiptDate, todayLocal, type PostResult } from '../sync/orders.js';
import { ensureTradingPartner, partnerRef } from '../sync/partners.js';
import { startRun, finishRun, logEvent, closeDb, dailyDedupe } from '../sync/db-log.js';

// local alias kept so existing signatures below read unchanged
type BcConfig = SyncBcConfig;

const INTERVAL_MS = parseInt(process.env.SYNC_INTERVAL_MS ?? '60000', 10);
const PO_THRESHOLD = process.env.PO_THRESHOLD ?? 'WSP32236';
// Deposco rejects a purchaseOrders request with >100 order lines
// ("Line count for order X is N which exceeds the limit of 100"). Split into
// chunks of this size, same header, distinct lineNumbers. ASSUMES Deposco appends
// lines across requests (upsert by lineNumber) rather than capping the order total.
const MAX_PO_LINES = parseInt(process.env.MAX_PO_LINES ?? '100', 10);
// Order Source stamped on our Deposco POs. Distinct from the legacy `socket`
// integration's "BusinessCentral". Override via env once we confirm Deposco
// accepts a custom value (it may be a validated set).
const ORDER_SOURCE = process.env.DEPOSCO_ORDER_SOURCE ?? 'BusinessCentralOnline';
// Vendor name → Deposco "Consignee Partner" on the PO (Tech x Ops 2026-09-22, Nicholas). The field
// is a trading-partner reference, so the partner is find-or-created by vendor name first.
const CONSIGNEE_PARTNER_ENABLED = (process.env.PO_CONSIGNEE_PARTNER_ENABLED ?? 'true').toLowerCase() === 'true';
// Receipt posting date (and Document Date): 'today' = the day the receipt posts in BC, local time
// (Jack, 2026-10-14: "set it equal to the system created at"); 'received' = the Deposco receipt's
// createdDate, newest across the lines being posted; 'header' = the pre-2.18 behaviour (the order
// header's Posting Date, i.e. the order date — a September receipt in the ledger as August 1st).
const RECEIPT_POSTING_DATE = (process.env.PO_RECEIPT_POSTING_DATE ?? 'today').toLowerCase();
// Only push PO lines stocked at a WMS-tracked warehouse (default WMS only). Non-WMS
// lines (PK / dropship / decoration / on-demand) are skipped — Deposco doesn't fulfill
// them. Mirrors co/sync-co.ts SO_WMS_LOCATIONS. Fail-closed: a line whose location can't
// be resolved to a WMS code is dropped (and logged), same as the CO worker.
const WMS_LOCATIONS = new Set((process.env.PO_WMS_LOCATIONS ?? 'WESTERLY').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));

// ────────────────────────────────────────────────────────────────────────────
// BC helpers — config + bcApiBase/bcOdataBase/bmiApiBase/getCompanyId now live in ../sync/*.
// ────────────────────────────────────────────────────────────────────────────

interface BcPurchaseOrder {
  id: string;
  number: string;
  orderDate: string;
  vendorNumber: string;
  vendorName: string;
}

interface BcPurchaseOrderLine {
  id: string;
  sequence: number;
  lineObjectNumber: string;
  description: string;
  description2: string;
  quantity: number;
  receivedQuantity: number;
  directUnitCost: number;
  expectedReceiptDate: string;
  itemVariantId: string;
}

// Mirror Deposco's order status — or the pollinator's last error — onto the PO card ("PK Deposco
// Status" / "Status At", AL 2.24), written through the setDeposcoStatus bound action on
// bmiPurchaseHeaders. Best-effort: a stamp failure never blocks the push or the receipt post.
// ponytail: per-process memo so an unchanged status costs no call; AL's Apply also no-ops on equal.
const stamped = new Map<string, string>();
async function stampPoStatus(bcCfg: BcConfig, companyId: string, po: BcPurchaseOrder, status: string): Promise<void> {
  const s = status.replace(/\s+/g, ' ').trim().slice(0, 50);
  if (!s || stamped.get(po.number) === s) return;
  try {
    await authReq('post', `${bmiApiBase(bcCfg)}/companies(${companyId})/bmiPurchaseHeaders(${po.id})/Microsoft.NAV.setDeposcoStatus`,
      await getBcToken(bcCfg), { data: { status: s } });
    stamped.set(po.number, s);
    console.log(`[po] ${po.number}: Deposco status → "${s}"`);
  } catch (err) {
    const e = err as AxiosError;
    console.warn(`[po] ${po.number}: could not stamp Deposco status "${s}" (HTTP ${e.response?.status ?? '?'}) — AL 2.24 not published?`);
  }
}

// The human-readable part of a BC/Deposco error body, for the status field.
const shortErr = (body: string): string => /"(?:message|errorMessage)":"([^"]+)/.exec(body)?.[1]?.replace(/\s*CorrelationId:.*$/, '') ?? body;

async function listReleasedWspPosAbove(
  base: string,
  token: string,
  companyId: string,
  threshold: string,
  odata: string,
): Promise<BcPurchaseOrder[]> {
  // The v2.0 purchaseOrders API is where we get the id needed for line ops, but its status
  // enum (Draft/In Review/Open) does NOT expose the classic Open/Released — that lives on the
  // ODataV4 Purchase_Order.Status field. So: list candidates from v2.0, then keep only those
  // whose ODataV4 Status = 'Released' (matches the sales-order rule — Open = still editing).
  const filter = encodeURIComponent(
    `startswith(number,'WSP') and number gt '${threshold}'`,
  );
  const select = encodeURIComponent('id,number,orderDate,vendorNumber,vendorName');
  const body = await authReq<{ value: BcPurchaseOrder[] }>('get',
    `${base}/companies(${companyId})/purchaseOrders?$filter=${filter}&$select=${select}`, token);

  const relFilter = encodeURIComponent(
    `startswith(No,'WSP') and No gt '${threshold}' and Status eq 'Released'`,
  );
  const rel = await authReq<{ value: Array<{ No: string }> }>('get',
    `${odata}/Purchase_Order?$filter=${relFilter}&$select=No`, token);
  const released = new Set((rel.value ?? []).map((r) => r.No));
  return body.value.filter((po) => released.has(po.number));
}

async function getPoByNumber(
  base: string,
  token: string,
  companyId: string,
  poNumber: string,
): Promise<BcPurchaseOrder | null> {
  const filter = encodeURIComponent(`number eq '${poNumber}'`);
  const body = await authReq<{ value: BcPurchaseOrder[] }>('get',
    `${base}/companies(${companyId})/purchaseOrders?$filter=${filter}`, token);
  return body.value[0] ?? null;
}

async function isReleasedPurchaseOrder(odata: string, token: string, poNumber: string): Promise<boolean> {
  const filter = encodeURIComponent(`No eq '${poNumber}' and Status eq 'Released'`);
  const body = await authReq<{ value: Array<{ No: string }> }>('get',
    `${odata}/Purchase_Order?$filter=${filter}&$select=No`, token);
  return (body.value ?? []).length > 0;
}

async function getLines(
  base: string,
  token: string,
  companyId: string,
  poId: string,
): Promise<BcPurchaseOrderLine[]> {
  const body = await authReq<{ value: BcPurchaseOrderLine[] }>('get',
    `${base}/companies(${companyId})/purchaseOrders(${poId})/purchaseOrderLines`, token);
  return body.value;
}

// A flattened purchase-order line from our sibling extension's bmiPurchaseOrderLines
// read page (api/bmi/pk/v1.0). One GET returns location + webshopVariantCode + qty +
// cost + expected date per line — replacing the old getLines + getLineLocations +
// resolveWebshopVariantCode (2N+ BC round-trips per PO).
interface BmiPoLine {
  lineNo: number;
  type: string;
  itemNo: string;
  webshopVariantCode: string;
  locationCode: string;
  quantity: number;
  directUnitCost: number;
  expectedReceiptDate: string;
}

async function getBmiPurchaseOrderLines(cfg: BcConfig, companyId: string, poNumber: string): Promise<BmiPoLine[]> {
  const token = await getBcToken(cfg);
  const filter = encodeURIComponent(`documentNo eq '${poNumber.replace(/'/g, "''")}'`);
  const url = `${bmiApiBase(cfg)}/companies(${companyId})/bmiPurchaseOrderLines?$filter=${filter}`;
  const body = await authReq<{ value: BmiPoLine[] }>('get', url, token, { timeout: 60_000 });
  return body.value ?? [];
}

// ────────────────────────────────────────────────────────────────────────────
// Push: BC PO → Deposco  (Deposco order reads live in ../sync/orders.ts)
// ────────────────────────────────────────────────────────────────────────────

interface DeposcoLine {
  lineNumber: string;
  item: { businessKey: { number: string; 'businessUnit.code': string } };
  pack: { businessKey: { 'item.number': string; quantity: number; 'item.businessUnit.code': string } };
  orderPackQuantity: number;
  unitCost: number;
}

interface DeposcoPurchaseOrderPayload {
  businessUnit: { businessKey: { code: string } };
  number: string;
  orderDate: string;
  plannedArrivalDate: string;
  placedDate: string;
  shipToFacility: { businessKey: { number: string } };
  orderStatus?: string;
  orderSource?: string;
  // Trading-partner EntityRef (NOT free text) — see src/sync/partners.ts.
  consigneePartner?: { businessKey: { code: string; 'businessUnit.code': string } };
  orderLines: { data: DeposcoLine[] };
}

const toDate = (iso: string): string => iso.slice(0, 10);
const toDateTime = (iso: string): string => `${iso.slice(0, 10)}T00:00:00Z`;

function buildDeposcoPayload(
  po: BcPurchaseOrder,
  lines: BmiPoLine[],
  includeStatus: boolean,
  consigneePartnerCode: string | null = null,
): DeposcoPurchaseOrderPayload {
  const earliestExpected = lines
    .map((l) => l.expectedReceiptDate)
    .filter((d) => d && d !== '0001-01-01')
    .sort()[0] ?? po.orderDate;

  return {
    businessUnit: { businessKey: { code: 'HIVE' } },
    number: po.number,
    orderDate: toDate(po.orderDate),
    plannedArrivalDate: toDateTime(earliestExpected),
    placedDate: toDateTime(po.orderDate),
    shipToFacility: { businessKey: { number: 'HIVE' } },
    ...(includeStatus ? { orderStatus: 'New' } : {}),
    orderSource: ORDER_SOURCE,
    ...(consigneePartnerCode ? { consigneePartner: partnerRef(consigneePartnerCode, 'HIVE') } : {}),
    orderLines: {
      data: lines.map((l) => ({
        lineNumber: `${po.number}-${l.lineNo}`,
        item: { businessKey: { number: l.webshopVariantCode, 'businessUnit.code': 'HIVE' } },
        pack: { businessKey: { 'item.number': l.webshopVariantCode, quantity: 1, 'item.businessUnit.code': 'HIVE' } },
        orderPackQuantity: l.quantity,
        unitCost: l.directUnitCost,
      })),
    },
  };
}

// Lazy item creation (buildDeposcoItem/parseMissingItemNumbers/createMissingItem) now
// lives in ../sync/items.ts, shared with co/to. Reactive — driven by Deposco's 404
// "Item with business key number = [X] ... does not exist"; only adds missing items.

// POST one PO chunk via the shared lazy-create-retry poster.
async function postPoChunk(
  bcCfg: BcConfig,
  deposcoCfg: DeposcoConfig,
  po: BcPurchaseOrder,
  payload: DeposcoPurchaseOrderPayload,
  label: string,
): Promise<PostResult> {
  return postDeposcoOrder(bcCfg, deposcoCfg, '/orders/purchaseOrders', payload, po.number, label, { worker: 'po' });
}

async function pushPo(
  bcCfg: BcConfig,
  deposcoCfg: DeposcoConfig,
  companyId: string,
  po: BcPurchaseOrder,
): Promise<void> {
  // The scheduled list is Released-only, but the manual --order path fetches a PO directly from
  // the v2.0 API, whose status does not distinguish Open from Released. Recheck against OData at
  // the push boundary so Open POs cannot reach Deposco through the console.
  const released = await isReleasedPurchaseOrder(bcOdataBase(bcCfg), await getBcToken(bcCfg), po.number);
  if (!released) {
    console.log(`[push] ${po.number}: not Released, skipping (only Released purchase orders push)`);
    return;
  }
  // Branch on whether Deposco already has this PO: create vs update.
  // Create gets orderStatus='New'; update omits orderStatus (Deposco rejects downgrades).
  // Both paths POST to the same upsert endpoint.
  const deposcoToken = await getDeposcoToken(deposcoCfg);
  // liveOnly: a PO whose only Deposco copy is Canceled must count as absent, so the re-push sends
  // orderStatus 'New' and reopens it. Without it the update path is taken and Deposco 400s with
  // "cannot be updated while in the status of Canceled" forever (WSP35045, 2026-10-16).
  let existing = await lookupDeposcoOrderId(deposcoCfg, deposcoToken, '/orders/purchaseOrders', { number: po.number }, { liveOnly: true });
  if (existing === null) {
    // Deposco keys POs on number, so a Canceled copy blocks a fresh create (the order POST refuses
    // the Canceled→New status change). Reopen it through /status, then UPDATE it like any live PO.
    // Mirrors the sales-order remediation path ops already use: cancel in Deposco, fix in BC, re-push.
    const cancelled = await lookupDeposcoOrderId(deposcoCfg, deposcoToken, '/orders/purchaseOrders', { number: po.number });
    if (cancelled !== null) {
      console.log(`[push] ${po.number}: Deposco copy id=${cancelled} is Canceled — reopening via /status so the re-push can update it`);
      if (await reopenDeposcoOrder(deposcoCfg, deposcoToken, '/orders/purchaseOrders', cancelled, po.number)) existing = cancelled;
      else console.error(`[push] ${po.number}: ❌ could not reopen the Canceled Deposco PO — un-cancel it in the Deposco UI, then re-push`);
    }
  }
  const isCreate = existing === null;

  // ONE GET: lines already flattened with location + webshopVariantCode + qty + cost + date.
  // (Replaces the old getLines + getLineLocations + 2-calls-per-line resolveWebshopVariantCode.)
  const allLines = await getBmiPurchaseOrderLines(bcCfg, companyId, po.number);

  // Only WMS-tracked item lines: Deposco doesn't fulfill dropship/decoration (non-WMS) or
  // non-item (G/L) lines. Fail-closed — anything else is dropped and logged.
  const isPushable = (l: BmiPoLine): boolean =>
    l.type === 'Item' && WMS_LOCATIONS.has((l.locationCode ?? '').toUpperCase()) && !!l.webshopVariantCode;
  const wmsLines = allLines.filter(isPushable);
  if (wmsLines.length < allLines.length) {
    const dropped = allLines.filter((l) => !isPushable(l))
      .map((l) => `${l.lineNo}:${l.type}/${l.locationCode || '(none)'}${l.webshopVariantCode ? '' : '/noWVC'}`);
    console.log(`[push] ${po.number}: dropped ${dropped.length} non-WMS/non-item line(s): ${dropped.join(', ')}`);
  }
  if (wmsLines.length === 0) {
    console.log(`[push] ${po.number}: 0 WMS line(s) — skipping`);
    return;
  }

  // Split into ≤MAX_PO_LINES chunks (Deposco caps lines per request). Same header
  // (number) on every chunk; lineNumbers are unique (PO line no.), so Deposco
  // upserts/appends them. Only the FIRST chunk of a brand-new PO carries orderStatus.
  const chunks: BmiPoLine[][] = [];
  for (let i = 0; i < wmsLines.length; i += MAX_PO_LINES) {
    chunks.push(wmsLines.slice(i, i + MAX_PO_LINES));
  }
  const multi = chunks.length > 1;

  // Vendor → consignee partner. Best-effort: a partner-creation failure must never block the PO
  // from reaching the warehouse, so on error the PO pushes without it (and says so).
  let consignee: string | null = null;
  if (CONSIGNEE_PARTNER_ENABLED && po.vendorName?.trim()) {
    try {
      consignee = await ensureTradingPartner(deposcoCfg, deposcoToken, po.vendorName);
      if (consignee) console.log(`[push] ${po.number}: consigneePartner = "${consignee}"`);
    } catch (err) {
      const e = err as AxiosError;
      console.warn(`[push] ${po.number}: ⚠ could not ensure trading partner for vendor "${po.vendorName}" (HTTP ${e.response?.status ?? '?'}: ${JSON.stringify(e.response?.data ?? e.message).slice(0, 200)}) — pushing without consigneePartner`);
    }
  }

  for (let ci = 0; ci < chunks.length; ci++) {
    const payload = buildDeposcoPayload(po, chunks[ci], isCreate && ci === 0, consignee);
    const verb = isCreate && ci === 0 ? 'created' : 'updated';
    const label = multi
      ? `chunk ${ci + 1}/${chunks.length} (${chunks[ci].length} lines, ${verb})`
      : `${wmsLines.length} lines, ${verb}`;
    // postPoChunk lazy-creates any missing items (404) and retries; returns 'skip'
    // when the PO is locked (Partial Receipt) — stop processing further chunks.
    const result = await postPoChunk(bcCfg, deposcoCfg, po, payload, label);
    if (result === 'skip') return;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Pull: Deposco receipts → BC (delta-based, idempotent)
// ────────────────────────────────────────────────────────────────────────────

interface ReceiveLine {
  lineNo: number; // BC "Line No." (the api page's `sequence`)
  label: string;
  quantity: number;
}

interface BmiPurchaseReceiptRow {
  postedReceiptNo?: string;
  linesReceived?: number;
  alreadyPosted?: boolean;
}

// One POST to bmiPurchaseReceipts posts a receive-only purchase receipt in a single BC
// transaction (AL: PK Purch Receive Mgt). Replaces the old flow — Vendor-Invoice-No. stamp +
// 2 PATCHes per line + Microsoft.NAV.receiveAndInvoice — which existed only because the
// standard action refuses to post with an empty Vendor Invoice No. even at invoiceQty=0. The
// RCPT-… ref now lands in the dedicated "PK Deposco Receipt Ref" (PO card + every posted
// receipt it creates), and Vendor Invoice No. stays free for AP's real vendor invoice number.
async function postReceiveOnly(
  bcCfg: BcConfig,
  companyId: string,
  po: BcPurchaseOrder,
  lines: ReceiveLine[],
  postingDate: string | null = null,
): Promise<void> {
  const receiptRef = `RCPT-${po.number}-${Date.now()}`;
  const linesSpec = lines.map((l) => `${l.lineNo}:${l.quantity}`).join(',');
  console.log(`[pull] ${po.number}: POST bmiPurchaseReceipts ref=${receiptRef} lines=${linesSpec}${postingDate ? ` postingDate=${postingDate}` : ''}`);

  const token = await getBcToken(bcCfg);
  const post = (date: string | null) => authReq<BmiPurchaseReceiptRow>('post',
    `${bmiApiBase(bcCfg)}/companies(${companyId})/bmiPurchaseReceipts`, token, {
      data: { orderNo: po.number, deposcoReceiptRef: receiptRef, lines: linesSpec, ...(date ? { postingDate: date } : {}) },
      timeout: 120_000,
    });
  let row: BmiPurchaseReceiptRow;
  try {
    row = await post(postingDate);
  } catch (err) {
    const e = err as AxiosError & { httpStatus?: number };
    const body = JSON.stringify(e.response?.data ?? e.message);
    // Two reasons a dated post can fail that a dateless one won't: the received date falls in a
    // period accounting has closed ("Posting Date is not within your range of allowed posting
    // dates"), or the AL on this environment predates 2.18 and doesn't know the field. Neither
    // should hold up the receipt — fall back to the header date and make the fallback visible.
    const closedPeriod = /allowed posting dates|not within your range/i.test(body);
    const unknownField = /postingDate/i.test(body) && /does not exist|not found|Unknown|Could not find a property/i.test(body);
    if (!postingDate || !(closedPeriod || unknownField)) throw err;
    const why = closedPeriod ? `posting date ${postingDate} is outside BC's allowed posting range` : 'BC extension does not accept postingDate yet (AL < 2.18)';
    console.warn(`[pull] ${po.number}: ⚠ ${why} — re-posting with the order header's Posting Date`);
    await logEvent({ worker: 'po', direction: 'deposco->bc', entityType: 'order', entityId: po.number, action: 'post', status: 'desync', side: 'bc',
      message: `receipt posted WITHOUT the received date (${postingDate}): ${why}`, detail: body.slice(0, 2000), dedupeKey: dailyDedupe('po-postdate', po.number, why) });
    row = await post(null);
  }

  if (row.alreadyPosted) {
    console.log(`[pull] ${po.number}: ref ${receiptRef} was already posted as ${row.postedReceiptNo} — no-op`);
    return;
  }
  console.log(`[pull] ${po.number}: ✓ posted receipt ${row.postedReceiptNo ?? '?'} (receive-only, ${row.linesReceived ?? lines.length} line(s), ref=${receiptRef})`);
}

async function pullReceiptsForPo(
  bcCfg: BcConfig,
  deposcoCfg: DeposcoConfig,
  companyId: string,
  po: BcPurchaseOrder,
  runId: number | null = null,
): Promise<string | null> {
  const base = bcApiBase(bcCfg);
  let bcToken = await getBcToken(bcCfg);
  const bcLines = await getLines(base, bcToken, companyId, po.id);
  const bcLineBySequence = new Map(bcLines.map((l) => [l.sequence, l]));

  const deposcoToken = await getDeposcoToken(deposcoCfg);
  const deposcoOrderId = await lookupDeposcoOrderId(deposcoCfg, deposcoToken, '/orders/purchaseOrders', { number: po.number });
  if (deposcoOrderId === null) {
    console.log(`[pull] ${po.number}: not in Deposco yet, skipping receipt pull`);
    return null;
  }
  // Deposco's own status (New / Receiving / Received …) is what the PO card shows when nothing is wrong.
  const depStatus = await authReq<{ orderStatus?: string; purchaseOrder?: { orderStatus?: string } }>('get',
    `${deposcoCfg.apiBase}/orders/purchaseOrders/${deposcoOrderId}`, deposcoToken)
    .then((d) => d.orderStatus ?? d.purchaseOrder?.orderStatus ?? null).catch(() => null);
  const receipts = await fetchDeposcoReceipts(deposcoCfg, deposcoToken, deposcoOrderId);
  console.log(`[pull] ${po.number}: Deposco PO ${deposcoOrderId} | bc_lines=${bcLines.length} receipt_events=${receipts.length}`);
  if (bcLines.length === 0) {
    console.warn(`[pull] ${po.number}: ⚠ BC PO has 0 lines — nothing to receive against. Skipping.`);
    return depStatus;
  }

  const deposcoQtyBySequence = new Map<number, { item: string; qty: number; rawLineNumbers: Set<string> }>();
  let unparseable = 0;
  for (const r of receipts) {
    const ln = r.orderLine?.businessKey?.lineNumber ?? '';
    const seqStr = ln.split('-').pop();
    const seq = seqStr ? parseInt(seqStr, 10) : NaN;
    if (!Number.isFinite(seq)) {
      console.warn(`  ⚠ unparseable receipt lineNumber: "${ln}" — skipping`);
      unparseable++;
      continue;
    }
    const item = r.receivedItem?.businessKey?.number ?? '?';
    const prev = deposcoQtyBySequence.get(seq);
    const rawLineNumbers = prev?.rawLineNumbers ?? new Set<string>();
    rawLineNumbers.add(ln);
    deposcoQtyBySequence.set(seq, { item, qty: (prev?.qty ?? 0) + r.receivedPackQuantity, rawLineNumbers });
  }

  const bcSeqs = [...bcLineBySequence.keys()].sort((a, b) => a - b);
  const depSeqs = [...deposcoQtyBySequence.keys()].sort((a, b) => a - b);
  console.log(`  bc_sequences=[${bcSeqs.join(',')}]`);
  console.log(`  deposco_mapped_sequences=[${depSeqs.join(',') || '(none)'}]`);

  // Per-line plan: union of (Deposco receipts) and (BC lines).
  const allSequences = new Set<number>([...depSeqs, ...bcSeqs]);
  const toReceive: ReceiveLine[] = [];
  let inSync = 0, bcAhead = 0, noDeposco = 0, orphan = 0;
  for (const seq of [...allSequences].sort((a, b) => a - b)) {
    const dep = deposcoQtyBySequence.get(seq);
    const bcLine = bcLineBySequence.get(seq);
    const depQty = dep?.qty ?? 0;
    const bcQty = bcLine?.receivedQuantity ?? 0;
    const item = dep?.item ?? bcLine?.lineObjectNumber ?? '?';
    if (!bcLine) {
      console.log(`  seq=${seq} item=${item} deposco=${depQty} bc=- ⚠ ORPHAN Deposco receipt (no matching BC line). Raw lineNumbers: ${[...(dep?.rawLineNumbers ?? [])].join(', ')}`);
      orphan++;
      continue;
    }
    if (!dep) {
      console.log(`  seq=${seq} item=${item} deposco=0 bc=${bcQty} — no Deposco receipts on this line`);
      noDeposco++;
      continue;
    }
    const delta = depQty - bcQty;
    const flag = delta > 0 ? '→ POST' : delta === 0 ? '✓ in sync' : 'BC ahead, SKIP';
    console.log(`  seq=${seq} item=${item} deposco=${depQty} bc=${bcQty} delta=${delta} ${flag}`);
    if (delta > 0) {
      toReceive.push({ lineNo: seq, label: `seq${seq}/${bcLine.lineObjectNumber}`, quantity: delta });
      // Over-receipt: Deposco took more than BC ordered. BC accepts it only with an Over-Receipt
      // Code on the line (else "You cannot receive more than N units" and the whole receipt fails);
      // either way purchasing needs to see it, because the PO quantity will no longer match the vendor.
      const over = depQty - bcLine.quantity;
      if (over > 0) {
        const omsg = `overage: seq ${seq} item ${item} Deposco received ${depQty} vs ${bcLine.quantity} ordered (+${over})`;
        console.warn(`  ⚠ ${omsg}`);
        await logEvent({ runId, worker: 'po', direction: 'deposco->bc', entityType: 'order', entityId: po.number, action: 'post', status: 'desync', side: 'bc',
          message: omsg, detail: { seq, item, ordered: bcLine.quantity, bcReceived: bcQty, deposco: depQty, over }, dedupeKey: dailyDedupe('po-over', po.number, `${seq}:${depQty}`) });
      }
    } else if (delta === 0) {
      inSync++;
    } else {
      bcAhead++;
    }
  }

  console.log(`  summary: to_post=${toReceive.length} in_sync=${inSync} bc_ahead=${bcAhead} no_deposco_yet=${noDeposco} orphan=${orphan} unparseable=${unparseable}`);

  if (toReceive.length === 0) {
    const parts: string[] = [];
    if (receipts.length === 0) {
      parts.push('Deposco has no receipt events for this PO yet');
    } else {
      if (inSync > 0) parts.push(`${inSync} line(s) already in sync`);
      if (bcAhead > 0) parts.push(`${bcAhead} line(s) BC-ahead (would need Deposco void to resolve)`);
      if (noDeposco > 0) parts.push(`${noDeposco} BC line(s) have no Deposco receipts yet`);
      if (orphan > 0) parts.push(`⚠ ${orphan} ORPHAN Deposco receipt(s) — line(s) in Deposco that no longer exist in BC (likely renumbered/deleted in BC after receipt posted). Inventory mismatch.`);
      if (unparseable > 0) parts.push(`${unparseable} unparseable receipt lineNumber(s)`);
    }
    console.log(`[pull] ${po.number}: nothing to post — ${parts.join('; ') || 'no actionable state'}`);
    bcToken; // silence unused
    return depStatus;
  }
  const total = toReceive.reduce((s, l) => s + l.quantity, 0);
  // Posting date = the newest Deposco receipt date among the lines being posted (one BC receipt
  // covers this whole delta, so it can only carry one date; newest is the honest choice when a
  // delta spans two warehouse days).
  const postingDate = RECEIPT_POSTING_DATE === 'today' ? todayLocal()
    : RECEIPT_POSTING_DATE === 'received' ? latestReceiptDate(receipts, new Set(toReceive.map((l) => l.lineNo)))
    : null;
  console.log(`[pull] ${po.number}: posting ${total} units across ${toReceive.length} line(s)${postingDate ? ` on ${postingDate} (${RECEIPT_POSTING_DATE})` : ''}`);
  await postReceiveOnly(bcCfg, companyId, po, toReceive, postingDate);
  return depStatus;
}

// ────────────────────────────────────────────────────────────────────────────
// Tick + main loop
// ────────────────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function tick(bcCfg: BcConfig, deposcoCfg: DeposcoConfig): Promise<void> {
  const base = bcApiBase(bcCfg);
  const bcToken = await getBcToken(bcCfg);
  const companyId = await getCompanyId(bcCfg, bcToken);

  const pos = await listReleasedWspPosAbove(base, bcToken, companyId, PO_THRESHOLD, bcOdataBase(bcCfg));
  console.log(`[tick] ${pos.length} Released candidate PO(s) > ${PO_THRESHOLD}: ${pos.map((p) => p.number).join(', ') || '(none)'}`);

  // PO push is an upsert (runs every tick), so log FAILURES only — logging every re-push would
  // flood sync_events. The run row carries the processed/failed counts.
  const runId = await startRun('po', process.env.SYNC_TRIGGER || 'manual');
  let processed = 0, failed = 0;

  for (const po of pos) {
    processed++;
    try {
      await pushPo(bcCfg, deposcoCfg, companyId, po);
      await logEvent({ runId, worker: 'po', direction: 'bc->deposco', entityType: 'order', entityId: po.number, action: 'push', status: 'ok', message: 'pushed/upserted to Deposco', dedupeKey: dailyDedupe('po', po.number, 'ok') });
    } catch (err) {
      const e = err as AxiosError;
      const body = JSON.stringify(e.response?.data ?? e.message).slice(0, 300);
      // 429 bodies are empty, so the text match alone mislabelled rate limits as a BC fault.
      const side = e.response?.status === 429 || /EOM|not subscribed|deposco/i.test(body) ? 'deposco' : 'bc';
      console.error(`[push] ${po.number} FAILED HTTP ${e.response?.status}: ${body.slice(0, 500)}`);
      failed++;
      const msg = `HTTP ${e.response?.status}: ${body.slice(0, 180)}`;
      await logEvent({ runId, worker: 'po', direction: 'bc->deposco', entityType: 'order', entityId: po.number, action: 'push', status: 'fail', side, message: msg, dedupeKey: dailyDedupe('po', po.number, msg) });
      await stampPoStatus(bcCfg, companyId, po, `Push error: ${shortErr(body)}`);
    }
    try {
      const fresh = await getPoByNumber(base, await getBcToken(bcCfg), companyId, po.number);
      if (fresh) {
        const status = await pullReceiptsForPo(bcCfg, deposcoCfg, companyId, fresh, runId);
        if (status) await stampPoStatus(bcCfg, companyId, fresh, status);
      }
    } catch (err) {
      const e = err as AxiosError;
      const body = JSON.stringify(e.response?.data ?? e.message).slice(0, 300);
      console.error(`[pull] ${po.number} FAILED HTTP ${e.response?.status}: ${body.slice(0, 500)}`);
      failed++;
      const pmsg = `receipt pull: ${body.slice(0, 170)}`;
      await logEvent({ runId, worker: 'po', direction: 'deposco->bc', entityType: 'order', entityId: po.number, action: 'pull', status: 'fail', side: 'bc', message: pmsg, dedupeKey: dailyDedupe('po-pull', po.number, pmsg) });
      await stampPoStatus(bcCfg, companyId, po, `Receipt error: ${shortErr(body)}`);
    }
  }

  await finishRun(runId, failed > 0 ? 'partial' : 'ok', { posted: processed - failed, failed });
}

async function main(): Promise<void> {
  const bcCfg = loadBcConfig();
  const deposcoCfg = loadDeposcoConfig();

  // Single-order mode (web-UI button backend): sync one PO by number.
  // --push-only = BC→Deposco push; --post-only = Deposco→BC receive; default = both.
  const orderIdx = process.argv.indexOf('--order');
  const orderArg = orderIdx >= 0 ? process.argv[orderIdx + 1] : null;
  if (orderArg) {
    const pushOnly = process.argv.includes('--push-only');
    const postOnly = process.argv.includes('--post-only');
    const base = bcApiBase(bcCfg);
    const token = await getBcToken(bcCfg);
    const companyId = await getCompanyId(bcCfg, token);
    const po = await getPoByNumber(base, token, companyId, orderArg);
    if (!po) { console.error(`[sync] ${orderArg}: not found in BC purchaseOrders`); process.exit(1); }
    console.log(`[po] ${orderArg}: ${postOnly ? '' : 'push'}${!pushOnly && !postOnly ? '+' : ''}${pushOnly ? '' : 'receive'}`);
    if (!postOnly) await pushPo(bcCfg, deposcoCfg, companyId, po);
    if (!pushOnly) {
      const status = await pullReceiptsForPo(bcCfg, deposcoCfg, companyId, po);
      if (status) await stampPoStatus(bcCfg, companyId, po, status);
    }
    return;
  }

  // --once: single tick then exit (the scheduler / cron entry point).
  if (process.argv.includes('--once')) { await tick(bcCfg, deposcoCfg); await closeDb(); return; }

  console.log(`[sync] starting — interval=${INTERVAL_MS}ms threshold=${PO_THRESHOLD}`);

  while (true) {
    const t0 = Date.now();
    console.log(`\n[tick] ${new Date().toISOString()} start`);
    try {
      await tick(bcCfg, deposcoCfg);
    } catch (err) {
      console.error('[tick] FAILED:', err instanceof Error ? err.message : err);
    }
    const elapsed = Date.now() - t0;
    console.log(`[tick] done in ${elapsed}ms, sleeping ${Math.max(0, INTERVAL_MS - elapsed)}ms`);
    await sleep(Math.max(0, INTERVAL_MS - elapsed));
  }
}

main().catch((err) => {
  console.error('FATAL:', err instanceof Error ? err.message : err);
  process.exit(1);
});
