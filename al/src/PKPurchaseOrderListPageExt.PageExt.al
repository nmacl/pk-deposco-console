// Deposco status column on the Purchase Orders list (9307), twin of PKTransferOrdersListPageExt:
// purchasing scans for POs the sync could not push or receive without opening each card.
pageextension 60241 "PK Purchase Order List Ext" extends "Purchase Order List"
{
    layout
    {
        addlast(Control1)
        {
            field("PK Deposco Status"; Rec."PK Deposco Status")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Deposco''s status for this order, or the last error the Deposco sync hit on it. Written by the sync only.';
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
                ToolTip = 'Units on lines the Deposco sync added for extra quantity of an item already on this order.';
            }
            field("PK Deposco Added Qty"; Rec."PK Deposco Added Qty")
            {
                ApplicationArea = All;
                Editable = false;
                ToolTip = 'Units on lines the Deposco sync added for items that were not on this order.';
            }
        }
    }
}
