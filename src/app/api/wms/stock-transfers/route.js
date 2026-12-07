export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { getWarehouseSession } from "@/lib/wmsAuth";
import { wmsErrorResponse } from "@/lib/wmsApiError";
import { listStockTransfers, startStockTransfer } from "@/services/integrations/erpnext/wms/stockTransferService";

export async function GET(req) {
  try {
    const user = getWarehouseSession(req);
    if (!user) return NextResponse.json({ success: false, message: "Warehouse access is required." }, { status: 401 });
    return NextResponse.json({ success: true, data: await listStockTransfers(user.companyId) });
  } catch (error) { return wmsErrorResponse(error); }
}

export async function POST(req) {
  try {
    const user = getWarehouseSession(req, { manage: true });
    if (!user) return NextResponse.json({ success: false, message: "Warehouse Manager or System Manager access is required." }, { status: 401 });
    const body = await req.json().catch(() => ({}));
    const data = await startStockTransfer(user.companyId, body, user);
    return NextResponse.json({ success: true, data }, { status: 201 });
  } catch (error) { return wmsErrorResponse(error); }
}
