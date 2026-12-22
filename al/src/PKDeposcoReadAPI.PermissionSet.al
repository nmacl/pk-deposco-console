permissionset 60200 "PK Deposco Read API"
{
    Assignable = true;
    Caption = 'PK Deposco Read API';
    // Read-only: the API caller (Entra app) only needs to read the pages and their
    // source tables. No posting, no writes.
    Permissions =
        page "PK Transfer Order Line API" = X,
        page "PK Purchase Order Line API" = X,
        page "PK Sales Order Line API" = X,
        page "PK Inv Adjustment API" = X,
        page "PK Item Ledger Entry API" = X,
        page "PK Item Variant API" = X,
        page "PK Transfer Order Header API" = X,
        page "PK Posted Sales Shipment API" = X,
        page "PK Sales Shipment Read API" = X,
        page "PK Sales Order API" = X,
        page "PK Sales Return Order API" = X,
        page "PK Sales Return Line API" = X,
        // 2.18: transfer-shipment tracking (twin of the sales tracking objects) + salesperson lookup.
        page "PK Transfer Ship Tracking API" = X,
        page "PK Transfer Shipment Read API" = X,
        page "PK Salesperson API" = X,
        codeunit "PK Transfer Ship Tracking Mgt" = X,
        codeunit "PK Transfer Deposco Status Mgt" = X,
        // 2.24: Deposco status on purchase orders (bound action on the new header API page).
        page "PK Purchase Order Header API" = X,
        codeunit "PK Purch Deposco Status Mgt" = X,
        // 2.28: transfer order header create (bmiTransferOrderCreates). The elevated Insert on
        // Transfer Header is granted on the codeunit itself.
        page "PK Transfer Order Create API" = X,
        codeunit "PK Transfer Order Create Mgt" = X,
        // 2.29: cancel bound actions (PC-2961); the elevated Delete is in each codeunit's own Permissions.
        codeunit "PK Transfer Order Cancel Mgt" = X,
        codeunit "PK Purch Order Cancel Mgt" = X,
        // 2.32: release bound action on the transfer and purchase header pages (2.33: and the sales order page).
        codeunit "PK Transfer Order Release Mgt" = X,
        codeunit "PK Purch Order Release Mgt" = X,
        codeunit "PK Sales Order Release Mgt" = X,
        // 2.34: reduce bound action on the transfer line page; elevated writes are in the codeunit's Permissions.
        codeunit "PK Transfer Line Reduce Mgt" = X,
        tabledata "PK Transfer Order Create" = RIMD,
        // 2.30: transfer order line create (bmiTransferOrderLineCreates); elevated writes are in the codeunit's Permissions.
        page "PK Transfer Line Create API" = X,
        codeunit "PK Transfer Line Create Mgt" = X,
        tabledata "PK Transfer Line Create" = RIMD,
        // 2.35: sales line create (bmiSalesLineCreates), bypasses the page 46 web service.
        page "PK Sales Line Create API" = X,
        tabledata "PK Transfer Ship Tracking" = RIMD,
        tabledata "Transfer Shipment Header" = RM,
        tabledata "Salesperson/Purchaser" = R,
        // 2.19: production orders (read-only) + transfer carrier/derived-line fields.
        page "PK Production Order API" = X,
        page "PK Production Order Line API" = X,
        page "PK Prod. Order Component API" = X,
        tabledata "Production Order" = R,
        tabledata "Prod. Order Line" = R,
        tabledata "Prod. Order Component" = R,
        // 2.20: purchase return orders (PROD…, return to vendor), read-only for now.
        page "PK Purchase Return Order API" = X,
        page "PK Purchase Return Line API" = X,
        codeunit "PK Purch Return Ship Mgt" = X,
        tabledata "Purchase Header" = RM,
        tabledata "Return Shipment Header" = R,
        codeunit "PK Inv Adjustment Mgt" = X,
        codeunit "PK Ship Tracking Mgt" = X,
        codeunit "PK Optional Field" = X,
        codeunit "PK Sales Ship Mgt" = X,
        codeunit "PK Sales Return Rcpt Mgt" = X,
        // One-off iPayment fix surface (LIST/DELETE on iSolutions table 70437044 rides on the
        // API user's own permission sets — RecordRef, not declarable here without a dependency).
        page "PK IPayment Fix API" = X,
        codeunit "PK IPayment Fix Mgt" = X,
        tabledata "PK IPayment Fix" = RIMD,
        // Receive-only purchase posting (replaces the receiveAndInvoice + Vendor-Invoice-No.
        // workaround). Header/line writes are elevated inside "PK Purch Receive Mgt".
        page "PK Purch Receipt API" = X,
        codeunit "PK Purch Receive Mgt" = X,
        tabledata "PK Purch Receipt" = RIMD,
        tabledata "Purch. Rcpt. Header" = R,
        tabledata "Transfer Line" = R,
        // RM: the pro worker PATCHes "Return Qty. to Ship" through bmiPurchaseReturnLines.
        tabledata "Purchase Line" = RM,
        // Ship-only posting stages nothing itself, but Sales-Post reads/updates both the header
        // and the lines it posts, so R alone is not enough here. The elevated writes that posting
        // needs beyond this (shipment header/line, SKU auto-create) live on "PK Sales Ship Mgt".
        // 2.35: bmiSalesLineCreates inserts sales lines directly (RIM; was RM).
        tabledata "Sales Line" = RIM,
        tabledata "Sales Header" = RM,
        // Inventory-adjustment WRITE path: our buffer/log table + the item journal it posts through.
        tabledata "PK Inv Adjustment" = RIMD,
        tabledata "Item Journal Template" = RIM,
        tabledata "Item Journal Batch" = RIM,
        tabledata "Item Journal Line" = RIMD,
        tabledata "Item Ledger Entry" = R,
        tabledata "Item" = R,
        tabledata "Item Variant" = R,
        tabledata "Location" = R,
        // RM: the Deposco status stamp (setDeposcoStatus → "PK Transfer Deposco Status Mgt").
        tabledata "Transfer Header" = RM,
        // Tracking write-back: buffer/audit table + annotate an already-posted sales
        // shipment (no insert/delete). The elevated Modify runs in "PK Ship Tracking Mgt".
        tabledata "PK Ship Tracking" = RIMD,
        tabledata "Sales Shipment Header" = RM,
        // Kept from the rolled-back shipping-cost button (2.12): harmless reads, and removing
        // grants is what breaks callers. The codeunit/pageext sources are parked in al-hold/.
        tabledata "Purch. Inv. Header" = R,
        tabledata "Purch. Inv. Line" = R,
        tabledata "Purchases & Payables Setup" = R,
        tabledata "Sales & Receivables Setup" = R;
}
