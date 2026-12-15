// Request/response row behind the transfer-order LINE create API. Temporary: the page keeps the
// row in memory only; the real record is the Transfer Line the codeunit makes.
table 60219 "PK Transfer Line Create"
{
    Caption = 'PK Transfer Line Create';
    DataClassification = CustomerContent;
    TableType = Temporary;

    fields
    {
        field(1; "Entry No."; Integer) { Caption = 'Entry No.'; AutoIncrement = true; }
        field(10; "Document No."; Code[20]) { Caption = 'Document No.'; }
        field(11; "Item No."; Code[20]) { Caption = 'Item No.'; }
        field(12; "Variant Code"; Code[10]) { Caption = 'Variant Code'; }
        field(13; Quantity; Decimal) { Caption = 'Quantity'; DecimalPlaces = 0 : 5; }
        field(14; "Sales Order No."; Code[20]) { Caption = 'Sales Order No.'; }
        field(15; "Sales Line No."; Integer) { Caption = 'Sales Line No.'; }
        field(40; "Line No."; Integer) { Caption = 'Line No.'; Editable = false; }
        field(41; "Reserved Quantity"; Decimal) { Caption = 'Reserved Quantity'; DecimalPlaces = 0 : 5; Editable = false; }
        field(42; Result; Text[250]) { Caption = 'Result'; Editable = false; }
    }

    keys
    {
        key(PK; "Entry No.") { Clustered = true; }
    }
}
