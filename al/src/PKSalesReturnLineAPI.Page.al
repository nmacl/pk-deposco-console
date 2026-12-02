// API page over sales RETURN ORDER lines — read for the Deposco push (webshopVariantCode read
// at runtime via PKOptionalField, field 50027 on Sales Line, same as the sales-order line page),
// and WRITE for two things: "Return Qty. to Receive", which the RO worker PATCHes to stage a
// partial/full receipt before firing bmiSalesReturnOrders/postReceipt, and receiveLocationCode
// (below), which moves a stocked return line to the warehouse location first. Staging lives on
// OUR page rather than an OData web service because prod refreshes wipe web services (the
// TransferOrderLines outage) but leave extension API pages alone.
page 60213 "PK Sales Return Line API"
{
    PageType = API;
    Caption = 'PK Sales Return Line';
    APIPublisher = 'bmi';
    APIGroup = 'pk';
    APIVersion = 'v1.0';
    EntityName = 'bmiSalesReturnLine';
    EntitySetName = 'bmiSalesReturnLines';
    SourceTable = "Sales Line";
    SourceTableView = where("Document Type" = const("Return Order"));
    ODataKeyFields = SystemId;
    InsertAllowed = false;
    ModifyAllowed = true;
    DeleteAllowed = false;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field(systemId; Rec.SystemId) { Editable = false; }
                field(documentNo; Rec."Document No.") { Editable = false; }
                field(lineNo; Rec."Line No.") { Editable = false; }
                field(type; Rec.Type) { Editable = false; }
                field(itemNo; Rec."No.") { Editable = false; }
                field(variantCode; Rec."Variant Code") { Editable = false; }
                field(webshopVariantCode; WebshopVarCode) { Editable = false; }
                field(locationCode; Rec."Location Code") { Editable = false; }
                field(description; Rec.Description) { Editable = false; }
                field(quantity; Rec.Quantity) { Editable = false; }
                field(returnQtyToReceive; Rec."Return Qty. to Receive") { }
                field(returnQtyReceived; Rec."Return Qty. Received") { Editable = false; }
                // WRITE-ONLY: PATCH { "receiveLocationCode": "WESTERLY" } moves the line to that
                // location. A return order mirrors the sales order, so a stocked item arrives on
                // RETURN / DROPSHIP; when the warehouse receives it in Deposco the RO worker moves
                // the line here and then stages the quantity (ops used to reopen the order and do
                // this by hand). The order is Released at that point, so the status check is
                // suspended for this one validation — everything else Location Code validates
                // (already-received quantity, linked purchase order, reservations) still applies.
                field(receiveLocationCode; ReceiveLocationCode)
                {
                    trigger OnValidate()
                    begin
                        if (ReceiveLocationCode = '') or (ReceiveLocationCode = Rec."Location Code") then
                            exit;
                        Rec.SuspendStatusCheck(true);
                        Rec.Validate("Location Code", ReceiveLocationCode);
                    end;
                }
            }
        }
    }

    var
        WebshopVarCode: Code[50];
        ReceiveLocationCode: Code[10];

    trigger OnAfterGetRecord()
    var
        OptField: Codeunit "PK Optional Field";
        RecRef: RecordRef;
    begin
        RecRef.GetTable(Rec);
        WebshopVarCode := OptField.AsCode(RecRef, 50027);
    end;
}
