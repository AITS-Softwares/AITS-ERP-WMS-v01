export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { getWarehouseSession } from "@/lib/wmsAuth";
import { wmsErrorResponse } from "@/lib/wmsApiError";
import { getStockTransfer } from "@/services/integrations/erpnext/wms/stockTransferService";

export async function GET(req, { params }) {
  try {
    const user = getWarehouseSession(req);
    if (!user) return NextResponse.json({ success: false, message: "Warehouse access is required." }, { status: 401 });
    const { id } = await params;
    return NextResponse.json({ success: true, data: await getStockTransfer(user.companyId, id) });
  } catch (error) { return wmsErrorResponse(error); }
}
