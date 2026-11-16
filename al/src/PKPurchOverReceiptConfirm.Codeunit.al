// Over-receipt guard, agreed with Jack Marovelli 2026-11-16. The Over-Receipt Code on item cards
// lets BC accept a Qty. to Receive above what is outstanding (it bumps the line quantity instead of
// throwing "You cannot receive more than N units"), which is what the Deposco receipt sync needs:
// Westerly receives whatever the vendor actually shipped. Every other location is received by hand
// in BC, where a silent bump would hide a typo (100 for 10), so there the user confirms first.
//
// Fires before BC's own over-receipt logic (OnBeforeValidateEvent of "Qty. to Receive"), compares
// against "Outstanding Quantity" (= Quantity - Quantity Received, still unbumped at that point).
// No dialog without a GUI (API, job queue): the sync only posts WESTERLY lines anyway.
codeunit 60234 "PK Purch Over-Receipt Confirm"
{
    var
        SilentLocationTok: Label 'WESTERLY', Locked = true;
        ConfirmQst: Label 'Over-receipt on %1 line %2, item %3 at %4:\receiving %5 against %6 ordered (%7 over).\Accept the overage?', Comment = '%1 PO no., %2 line no., %3 item no., %4 location code, %5 total received incl. this receipt, %6 ordered qty, %7 units over';
        DeclinedErr: Label 'Over-receipt declined.';

    [EventSubscriber(ObjectType::Table, Database::"Purchase Line", 'OnBeforeValidateEvent', 'Qty. to Receive', false, false)]
    local procedure ConfirmOverReceipt(var Rec: Record "Purchase Line"; var xRec: Record "Purchase Line"; CurrFieldNo: Integer)
    var
        Receiving: Decimal;
    begin
        if Rec.IsTemporary() then
            exit;
        if Rec."Document Type" <> Rec."Document Type"::Order then
            exit;
        if Rec."Location Code" = SilentLocationTok then
            exit;
        if Rec."Qty. to Receive" <= Rec."Outstanding Quantity" then
            exit;
        if not GuiAllowed() then
            exit;
        Receiving := Rec."Quantity Received" + Rec."Qty. to Receive";
        if not Confirm(ConfirmQst, false, Rec."Document No.", Rec."Line No.", Rec."No.", Rec."Location Code", Receiving, Rec.Quantity, Receiving - Rec.Quantity) then
            Error(DeclinedErr);
    end;
}
