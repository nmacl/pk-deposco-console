// Posted-side twin of "PK Purch Line Ext" (60242). Same field numbers on purpose: Purch.-Post's
// TransferFields copies them from the order line at posting time. No code writes this table.
tableextension 60243 "PK Purch Rcpt Line Ext" extends "Purch. Rcpt. Line"
{
    fields
    {
        field(60200; "PK Deposco Overage"; Boolean)
        {
            Caption = 'Deposco Overage';
            DataClassification = CustomerContent;
            Editable = false;
        }
        field(60201; "PK Deposco Added Item"; Boolean)
        {
            Caption = 'Deposco Added Item';
            DataClassification = CustomerContent;
            Editable = false;
        }
        field(60202; "PK Overage Of Line No."; Integer)
        {
            Caption = 'Overage Of Line No.';
            DataClassification = CustomerContent;
            Editable = false;
            BlankZero = true;
        }
    }
}
