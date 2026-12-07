export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { getWarehouseSession } from "@/lib/wmsAuth";
import { wmsErrorResponse } from "@/lib/wmsApiError";
import { scanTransferReceipt } from "@/services/integrations/erpnext/wms/stockTransferService";

export async function POST(req, { params }) {
  try {
    const user = getWarehouseSession(req);
    if (!user) return NextResponse.json({ success: false, message: "Warehouse access is required." }, { status: 401 });
    const [{ id }, body] = await Promise.all([params, req.json().catch(() => ({}))]);
    const data = await scanTransferReceipt(user.companyId, id, body.barcode, user);
    return NextResponse.json({ success: true, data, message: data.message });
  } catch (error) { return wmsErrorResponse(error); }
}
