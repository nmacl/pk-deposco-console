// Overage flags on purchase-order lines (2.26, spec "Deposco PO Overage Spec", agreed 2026-11-18).
// The pollinator never grows a rep's line. When Deposco receives more than a line was ordered
// for, "PK Purch Receive Mgt" adds a SECOND line for the extra units, flagged Deposco Overage and
// pointing at the original; an item received that is not on the PO at all becomes a line flagged
// Deposco Added Item. One flag or the other, never both. Written only by that codeunit.
//
// Same field NUMBERS as on "Purch. Rcpt. Line" (PKPurchRcptLineExt) so Purch.-Post's
// TransferFields carries the flags onto the posted receipt lines — AP sees them in Get Receipt Lines.
tableextension 60242 "PK Purch Line Ext" extends "Purchase Line"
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
