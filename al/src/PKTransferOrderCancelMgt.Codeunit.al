// Cancels (deletes) an Open Transfer Order that the warehouse system never saw. BC has no cancel
// status for a transfer order, so cancelled = deleted. Elevated Delete lives here so the read-only
// API page (and the assignable permission set) never grant it. Triggers ON so other extensions'
// OnDelete subscribers run (Redefine clears AWSTransferOrderNo on the sales lines).
codeunit 60235 "PK Transfer Order Cancel Mgt"
{
    Permissions = tabledata "Transfer Header" = RD,
                  tabledata "Transfer Line" = RD,
                  tabledata "Sales Line" = RM;

    procedure Cancel(var TransferHeader: Record "Transfer Header")
    var
        TransferLine: Record "Transfer Line";
    begin
        if TransferHeader.Status <> TransferHeader.Status::Open then
            Error('Cannot cancel transfer order %1: Status must be Open (it is %2).', TransferHeader."No.", TransferHeader.Status);
        if TransferHeader."PK Deposco Status" <> '' then
            Error('Cannot cancel transfer order %1: PK Deposco Status must be blank (it is %2).', TransferHeader."No.", TransferHeader."PK Deposco Status");
        TransferLine.SetRange("Document No.", TransferHeader."No.");
        TransferLine.SetFilter("Quantity Shipped", '<>0');
        if not TransferLine.IsEmpty() then
            Error('Cannot cancel transfer order %1: a line has a shipped quantity.', TransferHeader."No.");
        ClearSalesLineLinks(TransferHeader."No.", 50380, 'AWSTransferOrderNo', 50390, 'AWSTransferOrderLineNo', 50400, 'AWSTransferQuantity');
        ClearSalesLineLinks(TransferHeader."No.", 50385, 'CustTransferOrderNo', 50386, 'CustTransferOrderLineNo', 50387, 'CustTransferQuantity');
        TransferHeader.Delete(true);
    end;

    // The vendor's page subscriber that clears these on delete does not fire for a delete from code, so
    // clear them here (another extension's fields: by number + name, RecordRef, no Validate; skip if absent).
    local procedure ClearSalesLineLinks(TransferNo: Code[20]; NoFld: Integer; NoName: Text; LineFld: Integer; LineName: Text; QtyFld: Integer; QtyName: Text)
    var
        SalesLine: Record "Sales Line";
        RecRef: RecordRef;
        FldRef: FieldRef;
    begin
        RecRef.Open(Database::"Sales Line");
        if not (FieldOk(RecRef, NoFld, NoName) and FieldOk(RecRef, LineFld, LineName) and FieldOk(RecRef, QtyFld, QtyName)) then
            exit;
        RecRef.Field(1).SetRange(SalesLine."Document Type"::Order);
        FldRef := RecRef.Field(NoFld);
        FldRef.SetRange(TransferNo);
        if RecRef.FindSet() then
            repeat
                RecRef.Field(QtyFld).Value := 0;
                RecRef.Field(NoFld).Value := '';
                RecRef.Field(LineFld).Value := 0;
                RecRef.Modify();
            until RecRef.Next() = 0;
    end;

    local procedure FieldOk(RecRef: RecordRef; FieldNo: Integer; ExpectedName: Text): Boolean
    begin
        exit(RecRef.FieldExist(FieldNo) and (RecRef.Field(FieldNo).Name = ExpectedName));
    end;
}
