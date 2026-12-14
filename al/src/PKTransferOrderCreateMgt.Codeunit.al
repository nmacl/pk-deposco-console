// Creates a Transfer Order header for the transfer-order create API. Elevated Insert/Modify live
// here so the S2S user needs no direct write rights. One request = one transaction: a bad code
// raises an error, the platform rolls back, and no header is left behind (no Commit in here).
codeunit 60234 "PK Transfer Order Create Mgt"
{
    Permissions = tabledata "Transfer Header" = RIM,
                  tabledata "Inventory Setup" = R,
                  tabledata "No. Series" = R,
                  tabledata "No. Series Line" = RM;

    procedure Create(var Req: Record "PK Transfer Order Create")
    var
        TransferHeader: Record "Transfer Header";
        InventorySetup: Record "Inventory Setup";
        NoSeries: Codeunit "No. Series";
        OptField: Codeunit "PK Optional Field";
        RecRef: RecordRef;
        SeriesCode: Code[20];
    begin
        Req."Order No." := '';
        Req.Created := false;

        if Req."External Id" <> '' then begin
            TransferHeader.SetRange("PK External Id", Req."External Id");
            if TransferHeader.FindFirst() then begin
                Req."Order No." := TransferHeader."No.";
                Req.Result := CopyStr(StrSubstNo('DUPLICATE: already created as %1', TransferHeader."No."), 1, MaxStrLen(Req.Result));
                exit;
            end;
        end;

        Req.TestField("Transfer-from Code");
        Req.TestField("Transfer-to Code");
        Req.TestField("In-Transit Code");

        SeriesCode := Req."No. Series Code";
        if SeriesCode = '' then begin
            InventorySetup.Get();
            InventorySetup.TestField("Transfer Order Nos.");
            SeriesCode := InventorySetup."Transfer Order Nos.";
        end;

        TransferHeader.Init();
        TransferHeader."No." := NoSeries.GetNextNo(SeriesCode, WorkDate());
        TransferHeader."No. Series" := SeriesCode;
        TransferHeader.Insert(true);
        TransferHeader.Validate("Transfer-from Code", Req."Transfer-from Code");
        TransferHeader.Validate("Transfer-to Code", Req."Transfer-to Code");
        TransferHeader.Validate("In-Transit Code", Req."In-Transit Code");
        TransferHeader."PK External Id" := Req."External Id";
        // Validating Transfer-to Code filled the address from the Location; request values override it.
        if Req."Transfer-to Name" <> '' then
            TransferHeader."Transfer-to Name" := Req."Transfer-to Name";
        if Req."Transfer-to Address" <> '' then
            TransferHeader."Transfer-to Address" := Req."Transfer-to Address";
        if Req."Transfer-to Address 2" <> '' then
            TransferHeader."Transfer-to Address 2" := Req."Transfer-to Address 2";
        if Req."Transfer-to City" <> '' then
            TransferHeader."Transfer-to City" := Req."Transfer-to City";
        if Req."Transfer-to County" <> '' then
            TransferHeader."Transfer-to County" := Req."Transfer-to County";
        if Req."Transfer-to Post Code" <> '' then
            TransferHeader."Transfer-to Post Code" := Req."Transfer-to Post Code";
        if Req."Transfer-to Country Code" <> '' then
            TransferHeader."Trsf.-to Country/Region Code" := Req."Transfer-to Country Code";
        TransferHeader.Modify(true);

        // Field 50250 belongs to UPG's "Transfer Header Ext" (50084); no dependency, so by number + name.
        // The header is still created when that field is not there; the result says the link was not written.
        Req.Result := 'OK';
        if Req."Sales Order No." <> '' then begin
            RecRef.GetTable(TransferHeader);
            if OptField.TrySetText(RecRef, 50250, 'PK_SalesOrderNo', Req."Sales Order No.") then
                RecRef.Modify()
            else
                Req.Result := 'OK: PK_SalesOrderNo not written';
        end;

        Req."Order No." := TransferHeader."No.";
        Req.Created := true;
    end;
}
