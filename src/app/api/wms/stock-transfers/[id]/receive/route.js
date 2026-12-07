export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { getWarehouseSession } from "@/lib/wmsAuth";
import { wmsErrorResponse } from "@/lib/wmsApiError";
import { confirmStockTransferReceipt } from "@/services/integrations/erpnext/wms/stockTransferService";

export async function POST(req, { params }) {
  try {
    const user = getWarehouseSession(req, { manage: true });
    if (!user) return NextResponse.json({ success: false, message: "Warehouse Manager or System Manager access is required." }, { status: 401 });
    const { id } = await params;
    const data = await confirmStockTransferReceipt(user.companyId, id, user);
    const message = data.status === "Received" ? `All dispatched barcodes were received. ERPNext Stock Entry ${data.receiveStockEntry || data.receiveScans.at(-1)?.stockEntry} posted.` : `Receipt posted with ${data.missingBarcodeCount} barcode(s) still missing. They remain in the in-transit warehouse.`;
    return NextResponse.json({ success: true, message, data });
  } catch (error) { return wmsErrorResponse(error); }
}
