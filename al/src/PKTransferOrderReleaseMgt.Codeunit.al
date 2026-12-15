// Releases a transfer order for the API (PC-2962): refused unless the order's sales order number is
// filled in. Same codeunit the Release button runs; its own refusals reach the caller. Calling it on
// an already Released order does nothing. Only the API action enforces the sales order number rule.
codeunit 60238 "PK Transfer Order Release Mgt"
{
    Permissions = tabledata "Transfer Header" = RM,
                  tabledata "Transfer Line" = R;

    procedure Release(var TransferHeader: Record "Transfer Header")
    var
        OptField: Codeunit "PK Optional Field";
        ReleaseTransferDoc: Codeunit "Release Transfer Document";
        RecRef: RecordRef;
        SalesOrderNo: Text;
    begin
        if TransferHeader.Status = TransferHeader.Status::Released then
            exit;
        // Another extension's field (PK_BC18_TAB): by number + name, no compile dependency.
        RecRef.GetTable(TransferHeader);
        if not OptField.TryGetCode(RecRef, 50250, 'PK_SalesOrderNo', SalesOrderNo) then
            Error('Cannot release transfer order %1: the sales order number field (PK_SalesOrderNo) was not found.', TransferHeader."No.");
        if SalesOrderNo = '' then
            Error('Cannot release transfer order %1: it has no sales order number.', TransferHeader."No.");
        ReleaseTransferDoc.Run(TransferHeader);
    end;
}
