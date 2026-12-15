# PK Deposco Read/Write API — Business Central AL extension

The BC-side half of the PK↔Deposco middleware. A **standalone** extension (no dependency on
any vendor extension) that exposes custom `api/bmi/pk/v1.0` API pages the Node workers read/write,
plus the inventory-adjustment write path (item-journal post).

- **Object range:** 60200–60249  •  **Namespace:** `bmi/pk`  •  **Version:** see [app.json](app.json)
- **Standalone:** `dependencies: []`. Other extensions' fields are read by field *number* at runtime
  (`PKOptionalField.AsCode`) so a vendor uploading/removing their app can't cascade-uninstall us.

## What's inside (`src/`)

| Object | Type | Purpose |
|--------|------|---------|
| `PKInvAdjustment.Table` (60210) | Table | Staging/log buffer for inventory adjustments. Has `InherentPermissions = RIMDX` (required — the S2S user 403s on IndirectInsert without it). |
| `PKInvAdjustmentMgt.Codeunit` (60220) | Codeunit | Posts a Positive/Negative item-journal adjustment via a dedicated template/batch; floor-at-zero; idempotency by external id; reads ILE back by document no. |
| `PKInvAdjustmentAPI.Page` (60203) | API page | `bmiInventoryAdjustments` — post-on-insert. |
| `PKItemLedgerEntryAPI.Page` (60204) | API page | `bmiItemLedgerEntries` — read ILE. |
| `PKItemVariantAPI.Page` (60205) | API page | `bmiItemVariants` — reads WebshopVariantCode (field 50001) via FieldRef. |
| `PKPurchaseOrderLineAPI.Page` / `PKSalesOrderLineAPI.Page` | API pages | PO / SO line reads (WebshopVariantCode by field no.). |
| `PKTransferOrderHeaderAPI.Page` (60206) / `PKTransferOrderLineAPI.Page` | API pages | `bmiTransferHeaders` / lines — decouples TO sync from the fragile OData feed. |
| `PKOptionalField.Codeunit` (60221) | Codeunit | `AsCode(RecRef, FieldNo)` — read another extension's field by number, no dependency. `TrySetText` is the write counterpart. |
| `PKSalesShipmentExt.TableExt` (60230) | TableExt | Deposco tracking payload on `Sales Shipment Header` (fields 60200-60211): tracking no./URL, carrier, ship via, container LPN, synced-at. |
| `PKPostedSalesShipmentPageExt.PageExt` (60231) | PageExt | Surfaces those fields in a **Deposco** group on the Posted Sales Shipment card. |
| `PKShipTracking.Table` (60211) | Table | Buffer/audit table for the tracking write-back. `InherentPermissions = RIMDX` (same reason as 60210). |
| `PKShipTrackingMgt.Codeunit` (60222) | Codeunit | Applies a buffer row onto the posted shipment. Holds `Permissions = tabledata "Sales Shipment Header" = RM` — a page modifying it directly runs under the CALLER's rights and 403s on the S2S license. Also mirrors the carrier into UPG's `PackageCarrier` (50130) and handles `clearTracking`. |
| `PKPostedSalesShipmentAPI.Page` (60207) | API page | `bmiShipmentTrackings` — POST tracking, applied-on-insert. Match by `shipmentNo` or `externalDocumentNo` (the `SHIP-{soNo}-{epoch}` ref sync-co.ts stamps before posting). |
| `PKIPaymentFix.Table` (60214) / `PKIPaymentFixAPI.Page` (60214) / `PKIPaymentFixMgt.Codeunit` (60226) | Table / API page / Codeunit | **One-off ops tool** (`bmiIPaymentFixes`, execute-on-insert): LIST/DELETE rows of iSolutions' iPayments Customer Setup table 70437044 via RecordRef (no dependency) + guarded customer RENAME. Added for the "customer S → CTDI003931" fix (Aug 2026); remove once obsolete. |
| `PKTransferShipmentExt.TableExt` (60237) / `PKPostedTransferShipmentPageExt.PageExt` (60237) / `PKPostedTransferShipmentsListPageExt.PageExt` (60238) | Table ext / Page exts | **2.18** Deposco tracking fields (60400–60411) on Transfer Shipment Header + the same "Deposco" group Posted Sales Shipment has, plus Tracking No./Carrier columns on the list. |
| `PKTransferShipTracking.Table` (60217) / `PKTransferShipTrackingMgt.Codeunit` (60230) / `PKTransferShipTrackingAPI.Page` (60217) | Table / Codeunit / API page | **2.18** `bmiTransferShipmentTrackings` — twin of the sales tracking write path for posted TRANSFER shipments (elevated Modify on Transfer Shipment Header). Match by `shipmentNo` or `transferOrderNo`. |
| `PKTransferShipmentRead.Page` (60218) | API page | **2.18** `bmiTransferShipments` — read posted transfer shipments incl. the Deposco fields (the TO worker's "untracked?" check + backfill source). |
| `PKSalespersonAPI.Page` (60219) | API page | **2.18** `bmiSalespersons` — Salesperson/Purchaser code → name (CO push → Deposco customAttribute5). |
| `PKTransferOrderCreate.Table` (60218, temporary) / `PKTransferOrderCreateMgt.Codeunit` (60234) / `PKTransferOrderCreateAPI.Page` (60226) | Table / Codeunit / API page | **2.28** `bmiTransferOrderCreates` (insert only) — creates a transfer order header without the OData `TransferOrders` service. Repeated `externalId` returns the first order (`created=false`, `DUPLICATE: …`). Optional `salesOrderNo` (written into `PK_SalesOrderNo`, field 50250, by name at runtime), `noSeriesCode` and `transferTo*` address overrides. |
| `PKTransferOrderLineCreate.Table` (60219, temporary) / `PKTransferOrderLineCreateMgt.Codeunit` (60237) / `PKTransferOrderLineCreateAPI.Page` (60227) | Table / Codeunit / API page | **2.30** `bmiTransferOrderLineCreates` (insert only, PC-2960) — adds a line to an Open transfer order (`documentNo`, `itemNo`, `variantCode`, `quantity`), optionally stamps `salesOrderNo`/`salesLineNo` into the Transfer Line `SourceNo` (50010) / `SourceLineNo` (50020) by name at runtime, copies the sales line's shipment date, then auto-reserves like the vendor's AutoReserve2. Returns `lineNo`, `reservedQuantity`, `result` (`OK`, or `OK: …` for what was skipped). **2.31:** also writes the link on the sales line (`AWSTransferOrderNo` 50380 / `AWSTransferOrderLineNo` 50390 / `AWSTransferQuantity` 50400, by name, plain Modify) so the transfer order card shows "Source No."; skipped reasons `sales line not found`, `sales line link not written`. |
| `PKTransferOrderCancelMgt.Codeunit` (60235) / `PKPurchOrderCancelMgt.Codeunit` (60236) | Codeunit | **2.29** bound action `cancel` on `bmiTransferHeaders` and `bmiPurchaseHeaders` (PC-2961) — deletes the document with its lines (triggers on). Refused unless Status is Open, `PK Deposco Status` is blank and no line has a shipped/received quantity. Elevated Delete lives in the codeunits. **2.30:** a Released purchase order is reopened (`Release Purchase Document`) and then deleted; other non-Open statuses are still refused. A Released transfer order stays refused. **2.31:** before the delete, the cancel clears the sales-line links to the transfer order (`AWSTransferOrderNo`/`LineNo`/`Quantity` 50380/50390/50400 and `CustTransferOrderNo`/`LineNo`/`Quantity` 50385/50386/50387, by name; the vendor's page subscriber does not fire for a delete from code). |
| `PKTransferOrderReleaseMgt.Codeunit` (60238) / `PKPurchOrderReleaseMgt.Codeunit` (60239) | Codeunit | **2.32** bound action `release` on `bmiTransferHeaders` and `bmiPurchaseHeaders` (PC-2962) — releases the order with the standard release codeunit. Refused when the sales order number is blank (Transfer Header `PK_SalesOrderNo` 50250, Purchase Header `Sales Order No` 50010, by name at runtime; refused too if the field is not found). Purchase: Order only, Open or Released. Calling it twice is safe (already Released = no-op). The standard Release button is not blocked. |
| `PKSalesOrderReleaseMgt.Codeunit` (60240) | Codeunit | **2.33** bound action `release` on `bmiSalesOrders` (PC-2962) — releases the sales order with the standard release codeunit (`PerformManualRelease`). Order only, Open or Released; other statuses refused. Calling it twice is safe. Other extensions' release refusals reach the caller unchanged. |
| `PKDeposcoReadAPI.PermissionSet` | PermissionSet | Grants all pages/codeunits/tabledata. |

**2.18 also changed:** `bmiPurchaseReceipts` accepts an optional `postingDate` (receipt posts on the
Deposco received date; `PK Purch Receive Mgt` validates it onto the header with dialogs hidden), and
`bmiSalesReturnOrders` gained `Microsoft.NAV.postReceiptOn { postingDate }` next to `postReceipt`.

**2.28:** `PK Transfer Header Ext` (60239) gains `PK External Id` (60502, Text[50], keyed), exposed read-only as
`externalId` on `bmiTransferHeaders`; set by `bmiTransferOrderCreates` (PC-2960).

**2.25:** `bmiSalesOrders` gained `Microsoft.NAV.postShipmentOn { postingDate }` — the order's Posting Date
(only that date) is set to the Deposco ship date before the ship-only post (Stephanie, 2026-11-20).

**2.26 (PO overage spec, agreed 2026-11-18):** `PKPurchLineExt` (60242) / `PKPurchRcptLineExt` (60243)
add `PK Deposco Overage`, `PK Deposco Added Item`, `PK Overage Of Line No.` on purchase lines and
(same field numbers, copied by TransferFields) posted receipt lines; `PK Deposco Overage Qty` /
`PK Deposco Added Qty` FlowFields on the PO header, card and list; columns on the PO subform,
Purchase Lines, Get Receipt Lines and the posted receipt subform (60242–60245). `bmiPurchaseReceipts`
accepts `overageLines` ("origLineNo:qty") and `addedLines` ("itemNo|variantCode|locationCode:qty"):
`PK Purch Receive Mgt` grows or creates the flagged line and receives it in the same Purch.-Post run.
The rep's line is never grown. `bmiPurchaseOrderLines` exposes the three flags.

## Build (headless, macOS)

Symbols live in `.alpackages/` (gitignored — pull them from BC once, then reuse):

```bash
# 1. one-time: download symbols from your BC environment into .alpackages/
#    (VS Code "AL: Download Symbols", or the /dev/packages endpoint)

# 2. compile with the bundled AL compiler (path tracks the installed AL extension version)
# AL extension v18+ ships alc as a .NET 10 assembly (no native darwin/alc any more) — run it with a
# .NET 10 runtime (~/.dotnet via `curl -sSL https://dot.net/v1/dotnet-install.sh | bash -s -- --runtime dotnet --channel 10.0 --install-dir ~/.dotnet`)
ALC_DLL=$(ls -d ~/.vscode/extensions/ms-dynamics-smb.al-*/bin/alc.dll | tail -1)
~/.dotnet/dotnet "$ALC_DLL" /project:"$(pwd)" /packagecachepath:"$(pwd)/.alpackages" /out:"$(pwd)/PK_Deposco_ReadAPI.app"
```

Produces `PK_Deposco_ReadAPI.app` (committed here as the last-known-good artifact).

## Publish to BC

Uses the BC Automation API. Needs the same `.env` the console uses (BC_TENANT_ID, BC_ENVIRONMENT,
BC_CLIENT_ID, BC_CLIENT_SECRET) and a built `../dist/auth.js` (run `npm run build` in the console first):

```bash
cd ..            # console root
npm run build    # produces dist/auth.js that publish.mjs imports
node al/publish.mjs            # publishes al/PK_Deposco_ReadAPI.app
node al/publish.mjs some.app   # or an explicit .app path
```

## ⚠️ Every prod/PILOT refresh wipes this extension

A BC environment refresh removes non-AppSource extensions. After any refresh, **rebuild + republish**
(and re-check the DEPOSCO/PKDEP item-journal template/batch + the location's Adjustment Bin Code exist).
This committed `.app` + source is the backup that makes that a 2-minute recovery instead of a rewrite.
