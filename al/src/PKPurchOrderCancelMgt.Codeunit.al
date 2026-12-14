// Cancels (deletes) an Open Purchase Order that the warehouse system never saw. Elevated Delete
// lives here so the read-only API page (and the assignable permission set) never grant it.
// Triggers ON so other extensions' OnDelete subscribers run.
codeunit 60236 "PK Purch Order Cancel Mgt"
{
    Permissions = tabledata "Purchase Header" = RD,
                  tabledata "Purchase Line" = RD;

    procedure Cancel(var PurchaseHeader: Record "Purchase Header")
    var
        PurchaseLine: Record "Purchase Line";
    begin
        if PurchaseHeader.Status <> PurchaseHeader.Status::Open then
            Error('Cannot cancel purchase order %1: Status must be Open (it is %2).', PurchaseHeader."No.", PurchaseHeader.Status);
        if PurchaseHeader."PK Deposco Status" <> '' then
            Error('Cannot cancel purchase order %1: PK Deposco Status must be blank (it is %2).', PurchaseHeader."No.", PurchaseHeader."PK Deposco Status");
        PurchaseLine.SetRange("Document Type", PurchaseHeader."Document Type");
        PurchaseLine.SetRange("Document No.", PurchaseHeader."No.");
        PurchaseLine.SetFilter("Quantity Received", '<>0');
        if not PurchaseLine.IsEmpty() then
            Error('Cannot cancel purchase order %1: a line has a received quantity.', PurchaseHeader."No.");
        PurchaseHeader.Delete(true);
    end;
}
