export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { getWarehouseSession } from "@/lib/wmsAuth";
import { wmsErrorResponse } from "@/lib/wmsApiError";
import { removeTransferDispatchScan, scanTransferDispatch } from "@/services/integrations/erpnext/wms/stockTransferService";

export async function POST(req, { params }) {
  try {
    const user = getWarehouseSession(req);
    if (!user) return NextResponse.json({ success: false, message: "Warehouse access is required." }, { status: 401 });
    const [{ id }, body] = await Promise.all([params, req.json().catch(() => ({}))]);
    const data = await scanTransferDispatch(user.companyId, id, body.barcode, user);
    return NextResponse.json({ success: true, data });
  } catch (error) { return wmsErrorResponse(error); }
}

export async function DELETE(req, { params }) {
  try {
    const user = getWarehouseSession(req);
    if (!user) return NextResponse.json({ success: false, message: "Warehouse access is required." }, { status: 401 });
    const [{ id }, body] = await Promise.all([params, req.json().catch(() => ({}))]);
    const data = await removeTransferDispatchScan(user.companyId, id, body.barcodeId, user);
    return NextResponse.json({ success: true, data });
  } catch (error) { return wmsErrorResponse(error); }
}
