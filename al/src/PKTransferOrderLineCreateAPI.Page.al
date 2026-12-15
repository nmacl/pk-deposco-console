// WRITE API page: POST one transfer-order LINE → "PK Transfer Line Create Mgt" adds it to an Open
// transfer order, stamps the sales-order source (optional) and reserves stock. Response row
// carries lineNo + reservedQuantity + result. Twin of bmiTransferOrderCreates (the header).
//
//   POST .../api/bmi/pk/v1.0/companies({companyId})/bmiTransferOrderLineCreates
//   { "documentNo": "TO000123", "itemNo": "ABC-1", "variantCode": "M", "quantity": 4,
//     "salesOrderNo": "WSOD314326", "salesLineNo": 10000 }
//   variantCode, salesOrderNo and salesLineNo are optional.
page 60227 "PK Transfer Line Create API"
{
    PageType = API;
    Caption = 'PK Transfer Line Create';
    APIPublisher = 'bmi';
    APIGroup = 'pk';
    APIVersion = 'v1.0';
    EntityName = 'bmiTransferOrderLineCreate';
    EntitySetName = 'bmiTransferOrderLineCreates';
    SourceTable = "PK Transfer Line Create";
    SourceTableTemporary = true;
    ODataKeyFields = SystemId;
    DelayedInsert = true;
    InsertAllowed = true;
    ModifyAllowed = false;
    DeleteAllowed = false;
    Editable = true;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field(systemId; Rec.SystemId) { Editable = false; }
                field(documentNo; Rec."Document No.") { }
                field(itemNo; Rec."Item No.") { }
                field(variantCode; Rec."Variant Code") { }
                field(quantity; Rec.Quantity) { }
                field(salesOrderNo; Rec."Sales Order No.") { }
                field(salesLineNo; Rec."Sales Line No.") { }
                field(lineNo; Rec."Line No.") { Editable = false; }
                field(reservedQuantity; Rec."Reserved Quantity") { Editable = false; }
                field(result; Rec.Result) { Editable = false; }
            }
        }
    }

    // The codeunit creates the line and stages the outcome onto Rec; exiting true lets the
    // platform insert the in-memory response row.
    trigger OnInsertRecord(BelowxRec: Boolean): Boolean
    var
        Mgt: Codeunit "PK Transfer Line Create Mgt";
    begin
        Mgt.Create(Rec);
        exit(true);
    end;
}
