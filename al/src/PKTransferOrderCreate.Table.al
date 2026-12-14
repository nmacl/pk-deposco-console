// Request/response row behind the transfer-order create API. Temporary: the page keeps the row
// in memory only, so nothing is stored; the real record is the Transfer Header the codeunit makes.
table 60218 "PK Transfer Order Create"
{
    Caption = 'PK Transfer Order Create';
    DataClassification = CustomerContent;
    TableType = Temporary;

    fields
    {
        field(1; "Entry No."; Integer) { Caption = 'Entry No.'; AutoIncrement = true; }
        field(10; "Transfer-from Code"; Code[10]) { Caption = 'Transfer-from Code'; }
        field(11; "Transfer-to Code"; Code[10]) { Caption = 'Transfer-to Code'; }
        field(12; "In-Transit Code"; Code[10]) { Caption = 'In-Transit Code'; }
        // Salesforce Sourcing Document Id — the idempotency key, stored on "PK External Id".
        field(13; "External Id"; Text[50]) { Caption = 'External Id'; }
        field(14; "Sales Order No."; Code[20]) { Caption = 'Sales Order No.'; }
        field(15; "No. Series Code"; Code[20]) { Caption = 'No. Series Code'; }
        field(20; "Transfer-to Name"; Text[100]) { Caption = 'Transfer-to Name'; }
        field(21; "Transfer-to Address"; Text[100]) { Caption = 'Transfer-to Address'; }
        field(22; "Transfer-to Address 2"; Text[50]) { Caption = 'Transfer-to Address 2'; }
        field(23; "Transfer-to City"; Text[30]) { Caption = 'Transfer-to City'; }
        field(24; "Transfer-to County"; Text[30]) { Caption = 'Transfer-to County'; }
        field(25; "Transfer-to Post Code"; Code[20]) { Caption = 'Transfer-to Post Code'; }
        field(26; "Transfer-to Country Code"; Code[10]) { Caption = 'Transfer-to Country Code'; }
        field(40; "Order No."; Code[20]) { Caption = 'Order No.'; Editable = false; }
        field(41; Created; Boolean) { Caption = 'Created'; Editable = false; }
        field(42; Result; Text[250]) { Caption = 'Result'; Editable = false; }
    }

    keys
    {
        key(PK; "Entry No.") { Clustered = true; }
    }
}
