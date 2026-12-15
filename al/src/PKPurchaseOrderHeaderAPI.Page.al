// Read-only API page over purchase-order HEADERS, keyed by SystemId, whose only job is to carry the
// setDeposcoStatus bound action (twin of "PK Transfer Order Header API"). The PO worker keeps
// reading headers from the standard v2.0 purchaseOrders API; its `id` IS the SystemId used here.
page 60225 "PK Purchase Order Header API"
{
    PageType = API;
    Caption = 'PK Purchase Order Header';
    APIPublisher = 'bmi';
    APIGroup = 'pk';
    APIVersion = 'v1.0';
    EntityName = 'bmiPurchaseHeader';
    EntitySetName = 'bmiPurchaseHeaders';
    SourceTable = "Purchase Header";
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
                field(deposcoStatus; Rec."PK Deposco Status") { }
                field(deposcoStatusAt; Rec."PK Deposco Status At") { }
                field(deposcoReceiptRef; Rec."PK Deposco Receipt Ref") { }
            }
        }
    }

    // POST .../bmiPurchaseHeaders({systemId})/Microsoft.NAV.setDeposcoStatus  { "status": "Received" }
    [ServiceEnabled]
    procedure setDeposcoStatus(var ActionContext: WebServiceActionContext; status: Text[50])
    var
        Mgt: Codeunit "PK Purch Deposco Status Mgt";
        PurchaseHeader: Record "Purchase Header";
    begin
        PurchaseHeader.GetBySystemId(Rec.SystemId);
        Mgt.Apply(PurchaseHeader, status);
        ActionContext.SetObjectType(ObjectType::Page);
        ActionContext.SetObjectId(Page::"PK Purchase Order Header API");
        ActionContext.AddEntityKey(Rec.FieldNo(SystemId), Rec.SystemId);
        ActionContext.SetResultCode(WebServiceActionResultCode::Get);
    end;

    // 2.29: cancel = delete an Open, never-sent purchase order (rules in "PK Purch Order Cancel Mgt"):
    //   POST .../bmiPurchaseHeaders({systemId})/Microsoft.NAV.cancel
    [ServiceEnabled]
    procedure cancel(var ActionContext: WebServiceActionContext)
    var
        Mgt: Codeunit "PK Purch Order Cancel Mgt";
        PurchaseHeader: Record "Purchase Header";
    begin
        PurchaseHeader.GetBySystemId(Rec.SystemId);
        Mgt.Cancel(PurchaseHeader);
        ActionContext.SetResultCode(WebServiceActionResultCode::Deleted);
    end;

    // 2.32: release an order that has a sales order number (rules in "PK Purch Order Release Mgt"):
    //   POST .../bmiPurchaseHeaders({systemId})/Microsoft.NAV.release
    [ServiceEnabled]
    procedure release(var ActionContext: WebServiceActionContext)
    var
        Mgt: Codeunit "PK Purch Order Release Mgt";
        PurchaseHeader: Record "Purchase Header";
    begin
        PurchaseHeader.GetBySystemId(Rec.SystemId);
        Mgt.Release(PurchaseHeader);
        ActionContext.SetResultCode(WebServiceActionResultCode::Updated);
    end;
}
