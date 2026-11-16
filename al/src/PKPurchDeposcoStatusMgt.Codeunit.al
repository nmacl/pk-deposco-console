// Stamps the Deposco status onto a Purchase Header. Twin of "PK Transfer Deposco Status Mgt":
// elevated Modify lives here so the read-only API page never grants UI-level write.
codeunit 60233 "PK Purch Deposco Status Mgt"
{
    Permissions = tabledata "Purchase Header" = RM;

    procedure Apply(var PurchaseHeader: Record "Purchase Header"; NewStatus: Text)
    begin
        if PurchaseHeader."PK Deposco Status" = CopyStr(NewStatus, 1, MaxStrLen(PurchaseHeader."PK Deposco Status")) then
            exit;
        PurchaseHeader."PK Deposco Status" := CopyStr(NewStatus, 1, MaxStrLen(PurchaseHeader."PK Deposco Status"));
        PurchaseHeader."PK Deposco Status At" := CurrentDateTime();
        PurchaseHeader.Modify(false);
    end;
}
