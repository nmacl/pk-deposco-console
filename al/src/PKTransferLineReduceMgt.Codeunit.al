// Lowers (or removes, at 0) the quantity of an unshipped line on an Open transfer order (2.34). The
// caller reopens the order first. Releases the reservation that would block the lower quantity, and
// lowers the sales line link quantities the same amount (the links are another extension's fields:
// by number + name, RecordRef, no Validate). Elevated writes live here so the read-only line API page
// never grants them.
codeunit 60241 "PK Transfer Line Reduce Mgt"
{
    Permissions = tabledata "Transfer Header" = R,
                  tabledata "Transfer Line" = RMD,
                  tabledata "Sales Line" = RM,
                  tabledata "Reservation Entry" = RMD,
                  tabledata "Item Ledger Entry" = R,
                  tabledata "Item Journal Line" = R,
                  tabledata "Sales Header" = R,
                  tabledata "Purchase Line" = R,
                  tabledata "Prod. Order Line" = R,
                  tabledata "Prod. Order Component" = R,
                  tabledata "Planning Component" = R,
                  tabledata "Assembly Header" = R,
                  tabledata "Assembly Line" = R,
                  tabledata "Service Line" = R,
                  tabledata "Job Planning Line" = R,
                  tabledata "Requisition Line" = R,
                  tabledata "Item Tracking Code" = R,
                  tabledata "Stockkeeping Unit" = R,
                  tabledata Item = R,
                  tabledata Location = R;

    procedure Reduce(var TransferLine: Record "Transfer Line"; ReduceBy: Decimal)
    var
        TransferHeader: Record "Transfer Header";
        CancelMgt: Codeunit "PK Transfer Order Cancel Mgt";
        ReservMgt: Codeunit "Reservation Management";
        NewQty: Decimal;
        NewQtyBase: Decimal;
    begin
        TransferHeader.Get(TransferLine."Document No.");
        TransferHeader.TestField(Status, TransferHeader.Status::Open);
        if ReduceBy <= 0 then
            Error('Quantity must be greater than 0 (it is %1).', ReduceBy);
        if ReduceBy > TransferLine.Quantity then
            Error('Cannot reduce line %1 of transfer order %2 by %3: the line quantity is %4.', TransferLine."Line No.", TransferLine."Document No.", ReduceBy, TransferLine.Quantity);
        if TransferLine."Quantity Shipped" <> 0 then
            Error('Cannot reduce line %1 of transfer order %2: it has a shipped quantity.', TransferLine."Line No.", TransferLine."Document No.");

        NewQty := TransferLine.Quantity - ReduceBy;
        if NewQty = 0 then begin
            // The line's own OnDelete removes its reservation entries.
            CancelMgt.ClearSalesLineLinks(TransferLine."Document No.", TransferLine."Line No.", 50380, 'AWSTransferOrderNo', 50390, 'AWSTransferOrderLineNo', 50400, 'AWSTransferQuantity');
            CancelMgt.ClearSalesLineLinks(TransferLine."Document No.", TransferLine."Line No.", 50385, 'CustTransferOrderNo', 50386, 'CustTransferOrderLineNo', 50387, 'CustTransferQuantity');
            TransferLine.Delete(true);
            exit;
        end;

        // Release the reservation above the new quantity first, or BC refuses the lower quantity.
        NewQtyBase := Round(NewQty * TransferLine."Qty. per Unit of Measure", 0.00001);
        TransferLine.CalcFields("Reserved Qty. Outbnd. (Base)");
        if TransferLine."Reserved Qty. Outbnd. (Base)" > NewQtyBase then begin
            ReservMgt.SetReservSource(TransferLine);
            ReservMgt.DeleteReservEntries(false, NewQtyBase);
            TransferLine.Find();
        end;
        TransferLine.Validate(Quantity, NewQty);
        TransferLine.Modify(true);

        LowerLinks(TransferLine, ReduceBy, 50380, 'AWSTransferOrderNo', 50390, 'AWSTransferOrderLineNo', 50400, 'AWSTransferQuantity');
        LowerLinks(TransferLine, ReduceBy, 50385, 'CustTransferOrderNo', 50386, 'CustTransferOrderLineNo', 50387, 'CustTransferQuantity');
    end;

    // Sales lines linked to this transfer order + line: quantity down by Delta, never below 0.
    local procedure LowerLinks(TransferLine: Record "Transfer Line"; Delta: Decimal; NoFld: Integer; NoName: Text; LineFld: Integer; LineName: Text; QtyFld: Integer; QtyName: Text)
    var
        SalesLine: Record "Sales Line";
        CancelMgt: Codeunit "PK Transfer Order Cancel Mgt";
        RecRef: RecordRef;
        Qty: Decimal;
    begin
        RecRef.Open(Database::"Sales Line");
        if not (CancelMgt.FieldOk(RecRef, NoFld, NoName) and CancelMgt.FieldOk(RecRef, LineFld, LineName) and CancelMgt.FieldOk(RecRef, QtyFld, QtyName)) then
            exit;
        RecRef.Field(1).SetRange(SalesLine."Document Type"::Order);
        RecRef.Field(NoFld).SetRange(TransferLine."Document No.");
        RecRef.Field(LineFld).SetRange(TransferLine."Line No.");
        if RecRef.FindSet() then
            repeat
                Qty := RecRef.Field(QtyFld).Value;
                RecRef.Field(QtyFld).Value := Maximum(Qty - Delta, 0);
                RecRef.Modify();
            until RecRef.Next() = 0;
    end;

    local procedure Maximum(A: Decimal; B: Decimal): Decimal
    begin
        if A > B then
            exit(A);
        exit(B);
    end;
}
