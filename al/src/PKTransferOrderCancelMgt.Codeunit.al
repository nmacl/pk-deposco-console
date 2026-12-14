// Cancels (deletes) an Open Transfer Order that the warehouse system never saw. BC has no cancel
// status for a transfer order, so cancelled = deleted. Elevated Delete lives here so the read-only
// API page (and the assignable permission set) never grant it. Triggers ON so other extensions'
// OnDelete subscribers run (Redefine clears AWSTransferOrderNo on the sales lines).
codeunit 60235 "PK Transfer Order Cancel Mgt"
{
    Permissions = tabledata "Transfer Header" = RD,
                  tabledata "Transfer Line" = RD;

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
        TransferHeader.Delete(true);
    end;
}
