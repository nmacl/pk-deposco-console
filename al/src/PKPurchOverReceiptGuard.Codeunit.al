// Over-receipt guard. The Over-Receipt Code on item cards is global in BC (every location), so this
// subscriber is what scopes it: WESTERLY receives whatever the vendor shipped (that is what the
// Deposco receipt sync posts); every other location keeps BC's old behaviour, over-receipt blocked.
// Rule: Jack Marovelli 2026-11-16, narrowed to WESTERLY-only by Stephanie Sauro (finance) 2026-11-17.
//
// Fires before BC's own over-receipt logic (OnBeforeValidateEvent of "Qty. to Receive"), compares
// against "Outstanding Quantity" (= Quantity - Quantity Received, still unbumped at that point).
// Applies with or without a GUI, so the API and job queue are blocked outside WESTERLY too.
codeunit 60234 "PK Purch Over-Receipt Guard"
{
    var
        AllowedLocationTok: Label 'WESTERLY', Locked = true;
        BlockedErr: Label 'Over-receipt is only allowed at %1. %2 line %3 (item %4, location %5): receiving %6 against %7 ordered. Fix the quantity or the purchase order line first.', Comment = '%1 WESTERLY, %2 PO no., %3 line no., %4 item no., %5 location code, %6 total received incl. this receipt, %7 ordered qty';

    [EventSubscriber(ObjectType::Table, Database::"Purchase Line", 'OnBeforeValidateEvent', 'Qty. to Receive', false, false)]
    local procedure BlockOverReceipt(var Rec: Record "Purchase Line"; var xRec: Record "Purchase Line"; CurrFieldNo: Integer)
    begin
        if Rec.IsTemporary() then
            exit;
        if Rec."Document Type" <> Rec."Document Type"::Order then
            exit;
        if Rec."Location Code" = AllowedLocationTok then
            exit;
        if Rec."Qty. to Receive" <= Rec."Outstanding Quantity" then
            exit;
        Error(BlockedErr, AllowedLocationTok, Rec."Document No.", Rec."Line No.", Rec."No.", Rec."Location Code", Rec."Quantity Received" + Rec."Qty. to Receive", Rec.Quantity);
    end;
}
