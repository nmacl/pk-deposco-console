// WRITE API page: POST one sales-order LINE straight onto table "Sales Line", bypassing the
// standard OData "Sales_Order_Line" web service (page 46 "Sales Order Subform") and its
// third-party page extension code. Table triggers (and table event subscribers) still run.
//
//   POST .../api/bmi/pk/v1.0/companies({companyId})/bmiSalesLineCreates
//   { "documentType": "Order", "documentNo": "WSOD314326", "lineNo": 10000,
//     "type": "Item", "no": "ABC-1", "variantCode": "M", "locationCode": "DROPSHIP",
//     "quantity": 4, "unitPrice": 12.5, "logoType": "Embroidery", "logoNo": "L001", ... }
//
// Field order below IS the validation order for one POST: keys, type, no, variant, location,
// quantity, unit price, then the decoration fields. No code runs per row on read.
//
//   PATCH .../bmiSalesLineCreates({systemId})   If-Match: *     { "quantity": 2 }  or  { "locationCode": "DROPSHIP" }
// changes an existing line (2.37). Page 46 answers a quantity change on a DROPSHIP line with a
// confirmation dialog from another extension, which an API call cannot answer; this page does not.
// The table's own checks still run (an order that is not Open refuses the change).
// Variant Code also sets Description/Description 2 like page 46's Redefine subscriber.
// Decoration fields (owned by another extension, so no dependency) are set by number with a name
// interlock and validated through the table's own triggers; sending one when the field does not
// exist is an error, not a silent drop.
page 60246 "PK Sales Line Create API"
{
    PageType = API;
    Caption = 'PK Sales Line Create';
    APIPublisher = 'bmi';
    APIGroup = 'pk';
    APIVersion = 'v1.0';
    EntityName = 'bmiSalesLineCreate';
    EntitySetName = 'bmiSalesLineCreates';
    SourceTable = "Sales Line";
    ODataKeyFields = SystemId;
    DelayedInsert = true;
    InsertAllowed = true;
    ModifyAllowed = true;
    DeleteAllowed = false;
    Editable = true;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field(systemId; Rec.SystemId) { Editable = false; }
                field(documentType; Rec."Document Type") { }
                field(documentNo; Rec."Document No.") { }
                field(lineNo; Rec."Line No.") { }
                field(type; Rec.Type) { }
                field(no; Rec."No.") { }
                field(variantCode; Rec."Variant Code")
                {
                    // Mirrors Redefine's page-46 rule (Pag46ItemVarOnAfterValidate): Item lines only, when
                    // the item AND the item variant exist, Description = item description and
                    // Description 2 = variant description. No Modify: the row is not inserted yet.
                    trigger OnValidate()
                    var
                        Item: Record Item;
                        ItemVar: Record "Item Variant";
                    begin
                        if Rec.Type <> Rec.Type::Item then
                            exit;
                        if not Item.Get(Rec."No.") then
                            exit;
                        if not ItemVar.Get(Rec."No.", Rec."Variant Code") then
                            exit;
                        Rec.Description := Item.Description;
                        Rec."Description 2" := CopyStr(ItemVar.Description, 1, MaxStrLen(Rec."Description 2"));
                    end;
                }
                field(locationCode; Rec."Location Code") { }
                field(quantity; Rec.Quantity) { }
                field(unitPrice; Rec."Unit Price") { }
                field(outstandingQuantity; Rec."Outstanding Quantity") { Editable = false; }
                // Decoration (PC-1876), applied in OnInsertRecord.
                field(logoType; LogoType) { }
                field(logoNo; LogoNo) { }
                field(logoLocation; LogoLocation) { }
                field(logoNo1; LogoNo1) { }
                field(logoLocation1; LogoLocation1) { }
                field(logoNo2; LogoNo2) { }
                field(logoLocation2; LogoLocation2) { }
                field(mockupUrl1; MockupUrl1) { }
                field(mockupUrl2; MockupUrl2) { }
                field(mockupUrl3; MockupUrl3) { }
            }
        }
    }

    var
        LogoType: Text[50];
        LogoNo: Code[20];
        LogoLocation: Text[50];
        LogoNo1: Code[20];
        LogoLocation1: Text[50];
        LogoNo2: Code[20];
        LogoLocation2: Text[50];
        MockupUrl1: Text[250];
        MockupUrl2: Text[250];
        MockupUrl3: Text[250];

    trigger OnInsertRecord(BelowxRec: Boolean): Boolean
    var
        RecRef: RecordRef;
    begin
        if (LogoType + LogoNo + LogoLocation + LogoNo1 + LogoLocation1 + LogoNo2 + LogoLocation2 + MockupUrl1 + MockupUrl2 + MockupUrl3) <> '' then begin
            RecRef.GetTable(Rec);
            SetOptional(RecRef, 50026, 'LogoType', LogoType);
            SetOptional(RecRef, 50006, 'LogoNo', LogoNo);
            SetOptional(RecRef, 50007, 'LogoLocation', LogoLocation);
            SetOptional(RecRef, 50081, 'LogoNo1', LogoNo1);
            SetOptional(RecRef, 50082, 'LogoLocation1', LogoLocation1);
            SetOptional(RecRef, 50083, 'LogoNo2', LogoNo2);
            SetOptional(RecRef, 50084, 'LogoLocation2', LogoLocation2);
            SetOptional(RecRef, 50430, 'Mockup_URL 1', MockupUrl1);
            SetOptional(RecRef, 50431, 'Mockup_URL 2', MockupUrl2);
            SetOptional(RecRef, 50432, 'Mockup_URL 3', MockupUrl3);
            RecRef.SetTable(Rec);
        end;
        exit(true);
    end;

    // Decoration fields are only applied on insert; refuse them on a change, never drop them silently.
    trigger OnModifyRecord(): Boolean
    begin
        if (LogoType + LogoNo + LogoLocation + LogoNo1 + LogoLocation1 + LogoNo2 + LogoLocation2 + MockupUrl1 + MockupUrl2 + MockupUrl3) <> '' then
            Error('Decoration fields can only be set when the sales line is created.');
        exit(true);
    end;

    // Validate (table OnValidate runs) a field owned by another extension; blank = skip.
    local procedure SetOptional(var RecRef: RecordRef; FieldNo: Integer; FieldName: Text; NewValue: Text)
    var
        FldRef: FieldRef;
    begin
        if NewValue = '' then
            exit;
        if not RecRef.FieldExist(FieldNo) then
            Error('Sales Line field %1 (%2) does not exist in this environment.', FieldName, FieldNo);
        FldRef := RecRef.Field(FieldNo);
        if UpperCase(DelChr(FldRef.Name, '<>', ' ')) <> UpperCase(FieldName) then
            Error('Sales Line field %1 is %2, expected %3.', FieldNo, FldRef.Name, FieldName);
        FldRef.Validate(CopyStr(NewValue, 1, FldRef.Length));
    end;
}
