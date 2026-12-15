// Adds a line to an Open Transfer Order for the transfer-order line create API: validates item/
// variant/quantity, stamps the sales-order source (optional, another extension's fields) and
// auto-reserves stock the way the vendor's "create transfer order from sales order" does. One
// request = one transaction: any error rolls the line back (no Commit in here).
codeunit 60237 "PK Transfer Line Create Mgt"
{
    Permissions = tabledata "Transfer Line" = RIM,
                  tabledata "Transfer Header" = R,
                  tabledata Item = R,
                  tabledata "Sales Line" = RM,
                  tabledata "Reservation Entry" = RIM,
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
                  tabledata Location = R;

    procedure Create(var Req: Record "PK Transfer Line Create")
    var
        TransferHeader: Record "Transfer Header";
        TransferLine: Record "Transfer Line";
        SalesLine: Record "Sales Line";
        Item: Record Item;
        ReservMgt: Codeunit "Reservation Management";
        OptField: Codeunit "PK Optional Field";
        RecRef: RecordRef;
        FullAutoReservation: Boolean;
        ShipDate: Date;
        Skipped: Text;
    begin
        Req."Line No." := 0;
        Req."Reserved Quantity" := 0;

        Req.TestField("Document No.");
        Req.TestField("Item No.");
        Req.TestField(Quantity);
        if Req.Quantity <= 0 then
            Error('Quantity must be greater than 0 (it is %1).', Req.Quantity);

        TransferHeader.Get(Req."Document No.");
        TransferHeader.TestField(Status, TransferHeader.Status::Open);

        TransferLine.SetRange("Document No.", TransferHeader."No.");
        if TransferLine.FindLast() then;

        TransferLine.Init();
        TransferLine."Line No." := TransferLine."Line No." + 10000;
        TransferLine.Validate("Document No.", TransferHeader."No.");
        TransferLine.Validate("Item No.", Req."Item No.");
        TransferLine.Validate("Variant Code", Req."Variant Code");
        TransferLine.Validate(Quantity, Req.Quantity);
        TransferLine.Insert(true);

        if Req."Sales Order No." <> '' then begin
            // Fields 50010/50020 belong to the vendor's Transfer Line extension; no dependency, so by number + name.
            RecRef.GetTable(TransferLine);
            if not OptField.TrySetText(RecRef, 50010, 'SourceNo', Req."Sales Order No.") then
                Skipped := Skipped + ', SourceNo not written';
            if Req."Sales Line No." <> 0 then
                if not OptField.TrySetInteger(RecRef, 50020, 'SourceLineNo', Req."Sales Line No.") then
                    Skipped := Skipped + ', SourceLineNo not written';
            RecRef.SetTable(TransferLine);
            if Req."Sales Line No." <> 0 then
                if SalesLine.Get(SalesLine."Document Type"::Order, Req."Sales Order No.", Req."Sales Line No.") then begin
                    if SalesLine."Shipment Date" <> 0D then
                        TransferLine."Shipment Date" := SalesLine."Shipment Date";
                    // Same link the vendor's "create transfer order from sales order" writes; it is what
                    // fills "Source No." on the transfer order card. Plain Modify, no Validate.
                    RecRef.GetTable(SalesLine);
                    if OptField.TrySetText(RecRef, 50380, 'AWSTransferOrderNo', TransferLine."Document No.") and
                       OptField.TrySetInteger(RecRef, 50390, 'AWSTransferOrderLineNo', TransferLine."Line No.") and
                       OptField.TrySetDecimal(RecRef, 50400, 'AWSTransferQuantity', TransferLine.Quantity)
                    then
                        RecRef.Modify()
                    else
                        Skipped := Skipped + ', sales line link not written';
                end else
                    Skipped := Skipped + ', sales line not found';
            TransferLine.Modify();
        end;

        // Reserve like the vendor's AutoReserve2. Item Reserve = Never has nothing to reserve.
        Item.Get(TransferLine."Item No.");
        if Item.Reserve = Item.Reserve::Never then
            Skipped := Skipped + ', Item Reserve is Never';
        if (Item.Reserve <> Item.Reserve::Never) and (TransferLine."Outstanding Qty. (Base)" <> 0) then begin
            ShipDate := TransferLine."Shipment Date";
            if ShipDate = 0D then
                ShipDate := TransferHeader."Shipment Date";
            if ShipDate = 0D then
                ShipDate := WorkDate();
            if TransferLine."Shipment Date" = 0D then begin
                TransferLine."Shipment Date" := ShipDate;
                TransferLine.Modify();
            end;
            FullAutoReservation := true;
            ReservMgt.SetReservSource(TransferLine);
            ReservMgt.AutoReserve(FullAutoReservation, '', TransferLine."Shipment Date", TransferLine."Outstanding Quantity", TransferLine."Outstanding Qty. (Base)");
            TransferLine.Find();
            TransferLine.CalcFields("Reserved Quantity Outbnd.");
            Req."Reserved Quantity" := TransferLine."Reserved Quantity Outbnd.";
            if Req."Reserved Quantity" = 0 then
                Skipped := Skipped + ', nothing reserved';
        end;

        Req."Line No." := TransferLine."Line No.";
        if Skipped = '' then
            Req.Result := 'OK'
        else
            Req.Result := CopyStr('OK: ' + CopyStr(Skipped, 3), 1, MaxStrLen(Req.Result));
    end;
}
