// Releases a vendor purchase order for the API (PC-2962): refused unless the order's sales order
// number is filled in. Same manual release the Release button runs; its own refusals reach the
// caller. Calling it on an already Released order does nothing. Only the API action enforces the rule.
codeunit 60239 "PK Purch Order Release Mgt"
{
    Permissions = tabledata "Purchase Header" = RM,
                  tabledata "Purchase Line" = R;

    procedure Release(var PurchaseHeader: Record "Purchase Header")
    var
        OptField: Codeunit "PK Optional Field";
        ReleasePurchDoc: Codeunit "Release Purchase Document";
        RecRef: RecordRef;
        SalesOrderNo: Text;
    begin
        if PurchaseHeader."Document Type" <> PurchaseHeader."Document Type"::Order then
            Error('Cannot release purchase document %1: it is not an order.', PurchaseHeader."No.");
        if PurchaseHeader.Status = PurchaseHeader.Status::Released then
            exit;
        if PurchaseHeader.Status <> PurchaseHeader.Status::Open then
            Error('Cannot release purchase order %1: Status must be Open or Released (it is %2).', PurchaseHeader."No.", PurchaseHeader.Status);
        // Another extension's field (PK_BC18_TAB): by number + name, no compile dependency.
        RecRef.GetTable(PurchaseHeader);
        if not OptField.TryGetCode(RecRef, 50010, 'Sales Order No', SalesOrderNo) then
            Error('Cannot release purchase order %1: the sales order number field (Sales Order No) was not found.', PurchaseHeader."No.");
        if SalesOrderNo = '' then
            Error('Cannot release purchase order %1: it has no sales order number.', PurchaseHeader."No.");
        ReleasePurchDoc.PerformManualRelease(PurchaseHeader);
    end;
}
