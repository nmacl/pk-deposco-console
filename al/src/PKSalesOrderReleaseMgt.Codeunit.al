// Releases a sales order for the API (PC-2962): once, when Salesforce asks. Same manual release
// the Release button runs; other extensions' refusals (missing Brand, Buyer Name, ...) reach the
// caller unchanged. Calling it on an already Released order does nothing.
codeunit 60240 "PK Sales Order Release Mgt"
{
    Permissions = tabledata "Sales Header" = RM,
                  tabledata "Sales Line" = R;

    procedure Release(var SalesHeader: Record "Sales Header")
    var
        ReleaseSalesDoc: Codeunit "Release Sales Document";
    begin
        if SalesHeader."Document Type" <> SalesHeader."Document Type"::Order then
            Error('Cannot release sales document %1: it is not an order.', SalesHeader."No.");
        if SalesHeader.Status = SalesHeader.Status::Released then
            exit;
        if SalesHeader.Status <> SalesHeader.Status::Open then
            Error('Cannot release sales order %1: Status must be Open or Released (it is %2).', SalesHeader."No.", SalesHeader.Status);
        ReleaseSalesDoc.PerformManualRelease(SalesHeader);
    end;
}
