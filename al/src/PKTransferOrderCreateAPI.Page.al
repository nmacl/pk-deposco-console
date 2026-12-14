// WRITE API page: POST one transfer-order HEADER → "PK Transfer Order Create Mgt" creates it and
// the response row carries orderNo + created + result. Replaces creating the header through the
// OData `TransferOrders` web service (missing in dev, wiped by environment refreshes). Idempotent
// on externalId: a repeated request returns the first transfer order with created = false.
//
//   POST .../api/bmi/pk/v1.0/companies({companyId})/bmiTransferOrderCreates
//   { "transferFromCode": "WESTERLY", "transferToCode": "ODENTIRE", "inTransitCode": "INTRANSIT",
//     "externalId": "a2vTI00000TRFO0001", "salesOrderNo": "WSOD314326" }
//   noSeriesCode and the transferTo* address fields are optional.
page 60226 "PK Transfer Order Create API"
{
    PageType = API;
    Caption = 'PK Transfer Order Create';
    APIPublisher = 'bmi';
    APIGroup = 'pk';
    APIVersion = 'v1.0';
    EntityName = 'bmiTransferOrderCreate';
    EntitySetName = 'bmiTransferOrderCreates';
    SourceTable = "PK Transfer Order Create";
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
                field(transferFromCode; Rec."Transfer-from Code") { }
                field(transferToCode; Rec."Transfer-to Code") { }
                field(inTransitCode; Rec."In-Transit Code") { }
                field(externalId; Rec."External Id") { }
                field(salesOrderNo; Rec."Sales Order No.") { }
                field(noSeriesCode; Rec."No. Series Code") { }
                field(transferToName; Rec."Transfer-to Name") { }
                field(transferToAddress; Rec."Transfer-to Address") { }
                field(transferToAddress2; Rec."Transfer-to Address 2") { }
                field(transferToCity; Rec."Transfer-to City") { }
                field(transferToCounty; Rec."Transfer-to County") { }
                field(transferToPostCode; Rec."Transfer-to Post Code") { }
                field(transferToCountryCode; Rec."Transfer-to Country Code") { }
                field(orderNo; Rec."Order No.") { Editable = false; }
                field(created; Rec.Created) { Editable = false; }
                field(result; Rec.Result) { Editable = false; }
            }
        }
    }

    // The codeunit creates the header (elevated Insert) and stages the outcome onto Rec; exiting
    // true lets the platform insert the in-memory response row.
    trigger OnInsertRecord(BelowxRec: Boolean): Boolean
    var
        Mgt: Codeunit "PK Transfer Order Create Mgt";
    begin
        Mgt.Create(Rec);
        exit(true);
    end;
}
