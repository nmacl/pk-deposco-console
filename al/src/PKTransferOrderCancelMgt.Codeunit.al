// Cancels (deletes) a transfer order (Open or Released) that the warehouse system never saw, and
// reopens a Released one (2.34). BC has no cancel status for a transfer order, so cancelled = deleted.
// "Safe to change" = PK Deposco Status blank and no line shipped; a Released order is reopened first.
// Elevated Delete lives here so the read-only API page (and the assignable permission set) never
// grant it. Triggers ON so other extensions' OnDelete subscribers run (Redefine clears AWSTransferOrderNo on the sales lines).
codeunit 60235 "PK Transfer Order Cancel Mgt"
{
    Permissions = tabledata "Transfer Header" = RMD,
                  tabledata "Transfer Line" = RMD,
                  tabledata "Sales Line" = RM;

    procedure Cancel(var TransferHeader: Record "Transfer Header")
    begin
        CheckSafeToChange(TransferHeader, 'cancel');
        Reopen(TransferHeader);
        ClearSalesLineLinks(TransferHeader."No.", 0, 50380, 'AWSTransferOrderNo', 50390, 'AWSTransferOrderLineNo', 50400, 'AWSTransferQuantity');
        ClearSalesLineLinks(TransferHeader."No.", 0, 50385, 'CustTransferOrderNo', 50386, 'CustTransferOrderLineNo', 50387, 'CustTransferQuantity');
        TransferHeader.Delete(true);
    end;

    // 2.34: reopen a Released order so lines can change (cancel, reduce, add). Open: nothing to do.
    procedure Reopen(var TransferHeader: Record "Transfer Header")
    var
        ReleaseTransferDoc: Codeunit "Release Transfer Document";
    begin
        if TransferHeader.Status = TransferHeader.Status::Released then
            ReleaseTransferDoc.Reopen(TransferHeader);
    end;

    // The warehouse system never saw the order and nothing shipped. Verb is 'cancel' or 'reopen'.
    procedure CheckSafeToChange(TransferHeader: Record "Transfer Header"; Verb: Text)
    var
        TransferLine: Record "Transfer Line";
    begin
        if TransferHeader."PK Deposco Status" <> '' then
            Error('Cannot %1 transfer order %2: PK Deposco Status must be blank (it is %3).', Verb, TransferHeader."No.", TransferHeader."PK Deposco Status");
        TransferLine.SetRange("Document No.", TransferHeader."No.");
        TransferLine.SetFilter("Quantity Shipped", '<>0');
        if not TransferLine.IsEmpty() then
            Error('Cannot %1 transfer order %2: a line has a shipped quantity.', Verb, TransferHeader."No.");
    end;

    // The vendor's page subscriber that clears these on delete does not fire for a delete from code, so
    // clear them here (another extension's fields: by number + name, RecordRef, no Validate; skip if absent).
    // LineNo <> 0 restricts it to the sales lines linked to that transfer line (2.34).
    procedure ClearSalesLineLinks(TransferNo: Code[20]; LineNo: Integer; NoFld: Integer; NoName: Text; LineFld: Integer; LineName: Text; QtyFld: Integer; QtyName: Text)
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
        if LineNo <> 0 then
            RecRef.Field(LineFld).SetRange(LineNo);
        if RecRef.FindSet() then
            repeat
                RecRef.Field(QtyFld).Value := 0;
                RecRef.Field(NoFld).Value := '';
                RecRef.Field(LineFld).Value := 0;
                RecRef.Modify();
            until RecRef.Next() = 0;
    end;

    procedure FieldOk(RecRef: RecordRef; FieldNo: Integer; ExpectedName: Text): Boolean
    begin
        exit(RecRef.FieldExist(FieldNo) and (RecRef.Field(FieldNo).Name = ExpectedName));
    end;
}
