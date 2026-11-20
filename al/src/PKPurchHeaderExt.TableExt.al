// Deposco receipt ref on the purchase order — the field that replaces the old abuse of
// "Vendor Invoice No.": the standard API's only posting action (receiveAndInvoice) validates
// that field even for receive-only posts, so the pull worker used to park an RCPT-… ref there,
// which then leaked into real AP invoices. Now the worker posts receive-only through
// "PK Purch Receive Mgt" (no Vendor Invoice No. validation at all) and the ref lives here.
//
// Field 60200 is deliberately the SAME NUMBER as on "Purch. Rcpt. Header" (60234): Purch.-Post
// creates the posted receipt via TransferFields, which copies matching field numbers — so every
// posted purchase receipt automatically carries the ref of the Deposco pull that created it,
// while this header field shows the LAST pull. Receipt history per order = Posted Purchase
// Receipts filtered to Order No., each tagged with its pull.
tableextension 60233 "PK Purch Header Ext" extends "Purchase Header"
{
    fields
    {
        field(60200; "PK Deposco Receipt Ref"; Code[35])
        {
            Caption = 'Deposco Receipt Ref';
            DataClassification = CustomerContent;
            Editable = false;
        }
        // 2.24: Deposco / pollinator status on the PO card + list, twin of the Transfer Header fields
        // (PKTransferHeaderExt). Written ONLY by the middleware through setDeposcoStatus on
        // "PK Purchase Order Header API". Holds Deposco's orderStatus while things are healthy and the
        // pollinator's last push / receipt error otherwise, so purchasing sees a stuck PO without
        // opening Deposco or the console. 60201/60202 have no twin on Purch. Rcpt. Header, so
        // TransferFields does NOT copy them onto posted receipts (unlike 60200).
        field(60201; "PK Deposco Status"; Text[50])
        {
            Caption = 'Deposco Status';
            DataClassification = CustomerContent;
            Editable = false;
        }
        field(60202; "PK Deposco Status At"; DateTime)
        {
            Caption = 'Deposco Status At';
            DataClassification = CustomerContent;
            Editable = false;
        }
        // 2.26: totals across the lines the pollinator added (PKPurchLineExt), so finance can filter
        // the Purchase Orders list to POs with any overage without opening each card.
        field(60203; "PK Deposco Overage Qty"; Decimal)
        {
            Caption = 'Deposco Overage Qty';
            FieldClass = FlowField;
            CalcFormula = sum("Purchase Line".Quantity where("Document Type" = field("Document Type"), "Document No." = field("No."), "PK Deposco Overage" = const(true)));
            Editable = false;
            BlankZero = true;
        }
        field(60204; "PK Deposco Added Qty"; Decimal)
        {
            Caption = 'Deposco Added Qty';
            FieldClass = FlowField;
            CalcFormula = sum("Purchase Line".Quantity where("Document Type" = field("Document Type"), "Document No." = field("No."), "PK Deposco Added Item" = const(true)));
            Editable = false;
            BlankZero = true;
        }
    }
}
