// API page over sales order HEADERS whose only job is to expose a SHIP-ONLY posting action.
// BC's own api/v2.0 salesOrders entity offers only Microsoft.NAV.shipAndInvoice (verified against
// this environment's $metadata: cancel, cancelAndSend, makeCorrectiveCreditMemo, post, postAndSend,
// send, shipAndInvoice, makeInvoice, makeOrder, receiveAndInvoice, restart — no ship-only), which
// is why the middleware had to suppress the invoice half by zeroing Qty. to Invoice line by line.
// See "PK Sales Ship Mgt" for why that broke on orders with charge lines.
//
//   POST .../api/bmi/pk/v1.0/companies({companyId})/bmiSalesOrders({systemId})/Microsoft.NAV.postShipment
//
// Fields are read-only — the middleware still stages Qty. to Ship through the standard
// api/v2.0 salesOrderLines PATCH, exactly as it does today. This page adds the post, nothing else.
page 60209 "PK Sales Order API"
{
    PageType = API;
    Caption = 'PK Sales Order';
    APIPublisher = 'bmi';
    APIGroup = 'pk';
    APIVersion = 'v1.0';
    EntityName = 'bmiSalesOrder';
    EntitySetName = 'bmiSalesOrders';
    SourceTable = "Sales Header";
    SourceTableView = where("Document Type" = const(Order));
    ODataKeyFields = SystemId;
    Editable = false;
    InsertAllowed = false;
    ModifyAllowed = false;
    DeleteAllowed = false;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field(systemId; Rec.SystemId) { }
                field(no; Rec."No.") { }
                field(status; Rec.Status) { }
                field(sellToCustomerNo; Rec."Sell-to Customer No.") { }
                field(externalDocumentNo; Rec."External Document No.") { }
                field(orderDate; Rec."Order Date") { }
                field(postingDate; Rec."Posting Date") { }
                field(completelyShipped; Rec."Completely Shipped") { }
            }
        }
    }

    // Ship-only post. Returns the posted shipment number in the action response so the caller can
    // match tracking write-back to that exact document rather than pre-stamping a synthetic ref
    // onto External Document No. (which clobbered the customer's PO number every attempt).
    [ServiceEnabled]
    procedure postShipment(var ActionContext: WebServiceActionContext)
    begin
        PostOn(ActionContext, 0D);
    end;

    // Same, with the order's Posting Date set to `postingDate` (the day Deposco shipped) before
    // posting — see "PK Sales Ship Mgt".PostShipOnlyOn. Separate action so existing callers of
    // postShipment keep their empty body (same shape as bmiSalesReturnOrders/postReceiptOn).
    //
    //   POST .../bmiSalesOrders({systemId})/Microsoft.NAV.postShipmentOn  { "postingDate": "2026-11-20" }
    [ServiceEnabled]
    procedure postShipmentOn(var ActionContext: WebServiceActionContext; postingDate: Date)
    begin
        PostOn(ActionContext, postingDate);
    end;

    local procedure PostOn(var ActionContext: WebServiceActionContext; PostingDate: Date)
    var
        Mgt: Codeunit "PK Sales Ship Mgt";
        SalesHeader: Record "Sales Header";
        ShipmentNo: Code[20];
    begin
        // Re-read under the codeunit so posting runs against a clean, committed record.
        SalesHeader.GetBySystemId(Rec.SystemId);
        ShipmentNo := Mgt.PostShipOnlyOn(SalesHeader, PostingDate);
        ActionContext.SetObjectType(ObjectType::Page);
        ActionContext.SetObjectId(Page::"PK Sales Order API");
        ActionContext.AddEntityKey(Rec.FieldNo(SystemId), Rec.SystemId);
        ActionContext.SetResultCode(WebServiceActionResultCode::Get);
        if ShipmentNo = '' then
            Error('Sales order %1: posting reported success but no posted shipment was found.', SalesHeader."No.");
    end;

    // Cancels the reservation entries on every open item line — see "PK Sales Ship Mgt" for why
    // the middleware calls this before retrying a postShipment that failed on a stale/mismatched
    // reservation. Same headless shape as postShipment: no request body, acts by SystemId.
    //
    //   POST .../bmiSalesOrders({systemId})/Microsoft.NAV.cancelReservation
    [ServiceEnabled]
    procedure cancelReservation(var ActionContext: WebServiceActionContext)
    var
        Mgt: Codeunit "PK Sales Ship Mgt";
        SalesHeader: Record "Sales Header";
    begin
        SalesHeader.GetBySystemId(Rec.SystemId);
        Mgt.CancelReservations(SalesHeader);
        ActionContext.SetObjectType(ObjectType::Page);
        ActionContext.SetObjectId(Page::"PK Sales Order API");
        ActionContext.AddEntityKey(Rec.FieldNo(SystemId), Rec.SystemId);
        ActionContext.SetResultCode(WebServiceActionResultCode::Get);
    end;

    // Stamps "sent to Deposco" the first time only — the timestamp is meant to answer "when did
    // this order first leave BC", so a later re-push (rare, but possible after a manual retry)
    // must not overwrite it. False -> True is the only transition; already-true is a no-op.
    //
    //   POST .../bmiSalesOrders({systemId})/Microsoft.NAV.markSentToDeposco
    [ServiceEnabled]
    procedure markSentToDeposco(var ActionContext: WebServiceActionContext)
    var
        SalesHeader: Record "Sales Header";
    begin
        SalesHeader.GetBySystemId(Rec.SystemId);
        if not SalesHeader."PK Sent to Deposco" then begin
            SalesHeader."PK Sent to Deposco" := true;
            SalesHeader."PK Sent to Deposco At" := CurrentDateTime();
            SalesHeader.Modify(true);
        end;
        ActionContext.SetObjectType(ObjectType::Page);
        ActionContext.SetObjectId(Page::"PK Sales Order API");
        ActionContext.AddEntityKey(Rec.FieldNo(SystemId), Rec.SystemId);
        ActionContext.SetResultCode(WebServiceActionResultCode::Get);
    end;

    // Updates the live sync-health fields on every attempt, success or fail — a success clears
    // the error, a failure records BC's own message so it's visible on the order itself without
    // opening the console. `status` is one of "OK" / "Failed" / "Chronic" (case-insensitive);
    // anything else clears the status back to blank.
    //
    //   POST .../bmiSalesOrders({systemId})/Microsoft.NAV.setSyncStatus  { status, errorMessage }
    [ServiceEnabled]
    procedure setSyncStatus(var ActionContext: WebServiceActionContext; status: Text[20]; errorMessage: Text[250])
    var
        SalesHeader: Record "Sales Header";
    begin
        SalesHeader.GetBySystemId(Rec.SystemId);
        case UpperCase(status) of
            'OK':
                SalesHeader."PK Deposco Sync Status" := SalesHeader."PK Deposco Sync Status"::OK;
            'FAILED':
                SalesHeader."PK Deposco Sync Status" := SalesHeader."PK Deposco Sync Status"::Failed;
            'CHRONIC':
                SalesHeader."PK Deposco Sync Status" := SalesHeader."PK Deposco Sync Status"::Chronic;
            else
                SalesHeader."PK Deposco Sync Status" := SalesHeader."PK Deposco Sync Status"::" ";
        end;
        SalesHeader."PK Last Deposco Error" := errorMessage;
        SalesHeader."PK Deposco Status At" := CurrentDateTime();
        SalesHeader.Modify(true);
        ActionContext.SetObjectType(ObjectType::Page);
        ActionContext.SetObjectId(Page::"PK Sales Order API");
        ActionContext.AddEntityKey(Rec.FieldNo(SystemId), Rec.SystemId);
        ActionContext.SetResultCode(WebServiceActionResultCode::Get);
    end;

    // 2.33: release the sales order (rules in "PK Sales Order Release Mgt"):
    //   POST .../bmiSalesOrders({systemId})/Microsoft.NAV.release
    [ServiceEnabled]
    procedure release(var ActionContext: WebServiceActionContext)
    var
        Mgt: Codeunit "PK Sales Order Release Mgt";
        SalesHeader: Record "Sales Header";
    begin
        SalesHeader.GetBySystemId(Rec.SystemId);
        Mgt.Release(SalesHeader);
        ActionContext.SetResultCode(WebServiceActionResultCode::Updated);
    end;
}
