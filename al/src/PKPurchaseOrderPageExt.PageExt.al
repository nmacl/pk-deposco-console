// Surfaces the Deposco receipt ref on the Purchase Order card (last pull posted against the
// order). The full receipt history lives on Posted Purchase Receipts — see PKPurchRcptPageExt.
pageextension 60233 "PK Purchase Order Ext" extends "Purchase Order"
{
    layout
    {
        addlast(General)
        {
            field("PK Deposco Receipt Ref"; Rec."PK Deposco Receipt Ref")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Reference of the last Deposco receipt pull posted against this order. Each Posted Purchase Receipt carries the ref of the pull that created it.';
            }
            field("PK Deposco Status"; Rec."PK Deposco Status")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Deposco''s status for this order, or the last error the Deposco sync hit pushing it or posting its receipts. Written by the sync only.';
            }
            field("PK Deposco Status At"; Rec."PK Deposco Status At")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'When the Deposco status was last updated by the sync.';
            }
            field("PK Deposco Overage Qty"; Rec."PK Deposco Overage Qty")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Units on lines the Deposco sync added for extra quantity of an item already on this order (lines flagged Deposco Overage).';
            }
            field("PK Deposco Added Qty"; Rec."PK Deposco Added Qty")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Units on lines the Deposco sync added for items that were not on this order (lines flagged Deposco Added Item).';
            }
        }
    }
}
