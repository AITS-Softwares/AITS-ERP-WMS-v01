export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { getWarehouseSession } from "@/lib/wmsAuth";
import { wmsErrorResponse } from "@/lib/wmsApiError";
import { dispatchStockTransfer } from "@/services/integrations/erpnext/wms/stockTransferService";

export async function POST(req, { params }) {
  try {
    const user = getWarehouseSession(req, { manage: true });
    if (!user) return NextResponse.json({ success: false, message: "Warehouse Manager or System Manager access is required." }, { status: 401 });
    const { id } = await params;
    const data = await dispatchStockTransfer(user.companyId, id, user);
    return NextResponse.json({ success: true, message: `Scanned stock moved into transit as ${data.dispatchStockEntry}.`, data });
  } catch (error) { return wmsErrorResponse(error); }
}
