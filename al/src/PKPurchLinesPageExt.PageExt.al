// Overage flag columns (PKPurchLineExt) on the Purchase Order subform and the Purchase Lines list,
// so a rep sees which lines the Deposco sync added and finance can filter on either flag.
pageextension 60242 "PK Purchase Order Subform Ext" extends "Purchase Order Subform"
{
    layout
    {
        addafter(Quantity)
        {
            field("PK Deposco Overage"; Rec."PK Deposco Overage")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Line added by the Deposco sync for extra units of an item already on the order. See Overage Of Line No.';
            }
            field("PK Deposco Added Item"; Rec."PK Deposco Added Item")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Line added by the Deposco sync for an item that was not on the order.';
            }
            field("PK Overage Of Line No."; Rec."PK Overage Of Line No.")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'The original line this overage belongs to. Empty on Deposco Added Item lines.';
            }
        }
    }
}

pageextension 60243 "PK Purchase Lines Ext" extends "Purchase Lines"
{
    layout
    {
        addafter(Quantity)
        {
            field("PK Deposco Overage"; Rec."PK Deposco Overage")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Line added by the Deposco sync for extra units of an item already on the order.';
            }
            field("PK Deposco Added Item"; Rec."PK Deposco Added Item")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Line added by the Deposco sync for an item that was not on the order.';
            }
            field("PK Overage Of Line No."; Rec."PK Overage Of Line No.")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'The original line this overage belongs to.';
            }
        }
    }
}

// Posted side (flags copied by TransferFields, PKPurchRcptLineExt): visible when AP vouches.
pageextension 60244 "PK Get Receipt Lines Ext" extends "Get Receipt Lines"
{
    layout
    {
        addafter(Quantity)
        {
            field("PK Deposco Overage"; Rec."PK Deposco Overage")
            {
                ApplicationArea = All;
                ToolTip = 'Received as an overage line added by the Deposco sync.';
            }
            field("PK Deposco Added Item"; Rec."PK Deposco Added Item")
            {
                ApplicationArea = All;
                ToolTip = 'Received as an item the Deposco sync added to the order.';
            }
        }
    }
}

pageextension 60245 "PK Posted Purch Rcpt Sub Ext" extends "Posted Purchase Rcpt. Subform"
{
    layout
    {
        addafter(Quantity)
        {
            field("PK Deposco Overage"; Rec."PK Deposco Overage")
            {
                ApplicationArea = All;
                ToolTip = 'Received as an overage line added by the Deposco sync.';
            }
            field("PK Deposco Added Item"; Rec."PK Deposco Added Item")
            {
                ApplicationArea = All;
                ToolTip = 'Received as an item the Deposco sync added to the order.';
            }
        }
    }
}
