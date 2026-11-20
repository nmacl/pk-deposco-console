// Receive-only posting of a purchase order — the purchase-side sibling of "PK Sales Ship Mgt"
// (ship-only) and "PK Sales Return Rcpt Mgt" (return receive-only). Purch.-Post with
// Invoice=false never validates "Vendor Invoice No.", which is the whole point: the standard
// API's receiveAndInvoice action forced the pull worker to park a fake RCPT-… ref in that
// field, and the fake ref leaked into real AP invoices. The ref now goes to the dedicated
// "PK Deposco Receipt Ref" instead (order header → TransferFields → posted receipt header).
//
// 2.26 overage spec (agreed 2026-11-18): Deposco may receive more than a line was ordered for, or
// an item that is not on the order. The rep's line is never grown. Extra units go on ONE overage
// line per original line (flag "PK Deposco Overage", "PK Overage Of Line No." = the original);
// an item not on the order goes on ONE line per item+variant (flag "PK Deposco Added Item").
// Those lines are created or grown here and received in the same Purch.-Post run, so a failure
// anywhere rolls the whole receipt back — no half-added lines.
codeunit 60227 "PK Purch Receive Mgt"
{
    // Elevated writes so the limited S2S API user needs no direct rights on the documents;
    // the posting itself (receipt lines, item ledger) runs under the caller like the old
    // receiveAndInvoice path did.
    Permissions = tabledata "PK Purch Receipt" = RIMD,
                  tabledata "Purchase Header" = RM,
                  tabledata "Purchase Line" = RIM,
                  tabledata "Purch. Rcpt. Header" = R;

    procedure Post(var Req: Record "PK Purch Receipt")
    var
        PurchHeader: Record "Purchase Header";
        PurchLine: Record "Purchase Line";
        PurchPost: Codeunit "Purch.-Post";
        QtyByLineNo: Dictionary of [Integer, Decimal];
        Matched: Integer;
        Extra: Integer;
    begin
        Req.TestField("Order No.");
        Req.TestField("Deposco Receipt Ref");
        if (Req.Lines = '') and (Req."Overage Lines" = '') and (Req."Added Lines" = '') then
            Error('Nothing to receive on %1: lines, overageLines and addedLines are all empty.', Req."Order No.");

        // Idempotent on the ref: a worker retry after a timeout/socket error must not
        // double-receive. The stamped posted receipt IS the proof of the first attempt.
        if FindPostedByRef(Req) then begin
            Req."Already Posted" := true;
            exit;
        end;

        ParseLines(Req.Lines, QtyByLineNo);

        PurchHeader.Get(PurchHeader."Document Type"::Order, Req."Order No.");
        PurchHeader."PK Deposco Receipt Ref" := Req."Deposco Receipt Ref";
        // Post on the day Deposco received, not the day the order was raised. Validate (not
        // assign) so BC cascades to VAT Reporting Date / Document Date (when linked) / currency
        // factor exactly as the UI would; HideValidationDialog keeps the currency-factor and
        // deferral confirms from erroring in this headless session. A date outside the allowed
        // posting range fails in Purch.-Post with BC's own message — the worker catches that
        // and re-posts without a date.
        if Req."Posting Date" <> 0D then begin
            PurchHeader.SetHideValidationDialog(true);
            PurchHeader.Validate("Posting Date", Req."Posting Date");
            // Posting Date ONLY. Document Date was briefly validated too (2.19–2.21) and reverted
            // 2026-10-15 at Jack's request (WSP34848): accounting wants the document date untouched.
        end;
        PurchHeader.Modify();

        PurchLine.SetRange("Document Type", PurchLine."Document Type"::Order);
        PurchLine.SetRange("Document No.", Req."Order No.");
        if PurchLine.FindSet(true) then
            repeat
                if PurchLine.Type <> PurchLine.Type::" " then begin
                    if QtyByLineNo.ContainsKey(PurchLine."Line No.") then begin
                        PurchLine.Validate("Qty. to Receive", QtyByLineNo.Get(PurchLine."Line No."));
                        Matched += 1;
                    end else
                        // Lines not in this pull must be ZEROED explicitly — BC defaults
                        // "Qty. to Receive" to the full outstanding quantity, which would
                        // silently receive the rest of the order as a side effect.
                        PurchLine.Validate("Qty. to Receive", 0);
                    PurchLine.Validate("Qty. to Invoice", 0);
                    PurchLine.Modify(true);
                end;
            until PurchLine.Next() = 0;

        if Matched <> QtyByLineNo.Count() then
            Error('%1 of %2 requested line(s) do not exist on purchase order %3.',
              QtyByLineNo.Count() - Matched, QtyByLineNo.Count(), Req."Order No.");

        // Overage + added-item lines: created or grown AFTER the zeroing pass above, so their
        // "Qty. to Receive" is exactly this posting's units.
        Extra := ReceiveOverages(Req) + ReceiveAdded(Req);
        if Matched + Extra = 0 then
            Error('No lines to receive on purchase order %1.', Req."Order No.");

        // Receive-only. Purch.-Post releases an Open order itself; errors propagate to the
        // API caller as the POST's failure message.
        PurchHeader.Receive := true;
        PurchHeader.Invoice := false;
        PurchPost.Run(PurchHeader);

        FindPostedByRef(Req);
        Req."Lines Received" := Matched + Extra;
    end;

    // "origLineNo:qty" → grow/create the overage line of origLineNo; returns lines touched.
    local procedure ReceiveOverages(var Req: Record "PK Purch Receipt"): Integer
    var
        Orig: Record "Purchase Line";
        Over: Record "Purchase Line";
        QtyByLineNo: Dictionary of [Integer, Decimal];
        LineNo: Integer;
        Qty: Decimal;
        Touched: Integer;
    begin
        ParseLines(Req."Overage Lines", QtyByLineNo);
        foreach LineNo in QtyByLineNo.Keys() do begin
            Qty := QtyByLineNo.Get(LineNo);
            if not Orig.Get(Orig."Document Type"::Order, Req."Order No.", LineNo) then
                Error('Overage line %1 does not exist on purchase order %2.', LineNo, Req."Order No.");
            if Orig."PK Deposco Overage" or Orig."PK Deposco Added Item" then
                Error('Line %1 on %2 is itself a sync-added line; overage must point at the rep''s line.', LineNo, Req."Order No.");

            Over.SetRange("Document Type", Over."Document Type"::Order);
            Over.SetRange("Document No.", Req."Order No.");
            Over.SetRange("PK Deposco Overage", true);
            Over.SetRange("PK Overage Of Line No.", LineNo);
            if Over.FindFirst() then
                Grow(Over, Qty)
            else begin
                NewLineFrom(Orig, Over, Qty);
                Over."PK Deposco Overage" := true;
                Over."PK Overage Of Line No." := LineNo;
                Over.Modify(true);
                Req."Lines Added" += 1;
            end;
            Touched += 1;
        end;
        exit(Touched);
    end;

    // "itemNo|variantCode|locationCode:qty" → grow/create the added-item line; returns lines touched.
    local procedure ReceiveAdded(var Req: Record "PK Purch Receipt"): Integer
    var
        PurchHeader: Record "Purchase Header";
        Added: Record "Purchase Line";
        Pair: Text;
        Parts: List of [Text];
        ItemKey: List of [Text];
        Qty: Decimal;
        Touched: Integer;
    begin
        if Req."Added Lines" = '' then
            exit(0);
        PurchHeader.Get(PurchHeader."Document Type"::Order, Req."Order No.");
        foreach Pair in Req."Added Lines".Split(',') do begin
            Parts := Pair.Split(':');
            if Parts.Count() <> 2 then
                Error('Bad added-line spec "%1" — expected "itemNo|variantCode|locationCode:qty".', Pair);
            ItemKey := Parts.Get(1).Split('|');
            if ItemKey.Count() <> 3 then
                Error('Bad added-line spec "%1" — expected "itemNo|variantCode|locationCode:qty".', Pair);
            Evaluate(Qty, Parts.Get(2));
            if Qty <= 0 then
                Error('Quantity must be positive in "%1".', Pair);

            Added.SetRange("Document Type", Added."Document Type"::Order);
            Added.SetRange("Document No.", Req."Order No.");
            Added.SetRange("PK Deposco Added Item", true);
            Added.SetRange(Type, Added.Type::Item);
            Added.SetRange("No.", CopyStr(ItemKey.Get(1), 1, MaxStrLen(Added."No.")));
            Added.SetRange("Variant Code", CopyStr(ItemKey.Get(2), 1, MaxStrLen(Added."Variant Code")));
            if Added.FindFirst() then
                Grow(Added, Qty)
            else begin
                InitLine(PurchHeader, Added);
                Added.Validate(Type, Added.Type::Item);
                Added.Validate("No.", CopyStr(ItemKey.Get(1), 1, MaxStrLen(Added."No.")));
                Added.Validate("Variant Code", CopyStr(ItemKey.Get(2), 1, MaxStrLen(Added."Variant Code")));
                Added.Validate("Location Code", CopyStr(ItemKey.Get(3), 1, MaxStrLen(Added."Location Code")));
                Added.Validate(Quantity, Qty);
                Added.Validate("Qty. to Receive", Qty);
                Added.Validate("Qty. to Invoice", 0);
                Added."PK Deposco Added Item" := true;
                Added.Modify(true);
                Req."Lines Added" += 1;
            end;
            Touched += 1;
        end;
        exit(Touched);
    end;

    // Grow a sync-owned line by Qty and receive exactly those units this posting. Quantity is
    // validated so Outstanding/Amount recalc as the UI would; the status check is suspended
    // because the order is Released and only the pollinator's own line is changing.
    local procedure Grow(var Line: Record "Purchase Line"; Qty: Decimal)
    begin
        Line.SuspendStatusCheck(true);
        Line.Validate(Quantity, Line.Quantity + Qty);
        Line.Validate("Qty. to Receive", Qty);
        Line.Validate("Qty. to Invoice", 0);
        Line.Modify(true);
    end;

    // New line next to Orig: same item, variant, location, UoM, unit cost, discount, dates and
    // dimensions. Description comes from the item like any other line — the flag is the marker.
    local procedure NewLineFrom(var Orig: Record "Purchase Line"; var Line: Record "Purchase Line"; Qty: Decimal)
    var
        PurchHeader: Record "Purchase Header";
    begin
        PurchHeader.Get(Orig."Document Type", Orig."Document No.");
        InitLine(PurchHeader, Line);
        Line.Validate(Type, Orig.Type);
        Line.Validate("No.", Orig."No.");
        Line.Validate("Variant Code", Orig."Variant Code");
        Line.Validate("Location Code", Orig."Location Code");
        Line.Validate("Unit of Measure Code", Orig."Unit of Measure Code");
        Line.Validate(Quantity, Qty);
        Line.Validate("Direct Unit Cost", Orig."Direct Unit Cost");
        Line.Validate("Line Discount %", Orig."Line Discount %");
        Line.Validate("Expected Receipt Date", Orig."Expected Receipt Date");
        Line.Validate("Dimension Set ID", Orig."Dimension Set ID"); // also refreshes the global dims
        Line.Validate("Qty. to Receive", Qty);
        Line.Validate("Qty. to Invoice", 0);
        Line.Modify(true);
    end;

    local procedure InitLine(var PurchHeader: Record "Purchase Header"; var Line: Record "Purchase Line")
    var
        Last: Record "Purchase Line";
        NextNo: Integer;
    begin
        Last.SetRange("Document Type", PurchHeader."Document Type");
        Last.SetRange("Document No.", PurchHeader."No.");
        if Last.FindLast() then
            NextNo := Last."Line No." + 10000
        else
            NextNo := 10000;
        Line.Init();
        Line."Document Type" := PurchHeader."Document Type";
        Line."Document No." := PurchHeader."No.";
        Line."Line No." := NextNo;
        Line.SuspendStatusCheck(true);
        Line.Insert(true);
    end;

    local procedure FindPostedByRef(var Req: Record "PK Purch Receipt"): Boolean
    var
        PurchRcptHeader: Record "Purch. Rcpt. Header";
    begin
        PurchRcptHeader.SetRange("Order No.", Req."Order No.");
        PurchRcptHeader.SetRange("PK Deposco Receipt Ref", Req."Deposco Receipt Ref");
        if not PurchRcptHeader.FindLast() then
            exit(false);
        Req."Posted Receipt No." := PurchRcptHeader."No.";
        exit(true);
    end;

    local procedure ParseLines(LinesText: Text; var QtyByLineNo: Dictionary of [Integer, Decimal])
    var
        Pair: Text;
        Parts: List of [Text];
        LineNo: Integer;
        Qty: Decimal;
    begin
        if LinesText = '' then
            exit;
        foreach Pair in LinesText.Split(',') do begin
            Parts := Pair.Split(':');
            if Parts.Count() <> 2 then
                Error('Bad line spec "%1" — expected "lineNo:qty".', Pair);
            Evaluate(LineNo, Parts.Get(1));
            Evaluate(Qty, Parts.Get(2));
            if Qty <= 0 then
                Error('Quantity must be positive in "%1".', Pair);
            QtyByLineNo.Add(LineNo, Qty);
        end;
    end;
}
