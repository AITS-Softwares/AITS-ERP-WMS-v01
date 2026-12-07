import { resolveWmsErpnextContext } from "@/services/integrations/erpnext/wms/masterDataService";
import { getERPNextDoc, insertAndSubmitERPNextDoc } from "@/services/integrations/erpnext/wms/wmsDocumentHelpers";

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function text(value) { return String(value ?? "").trim(); }

export async function createMaterialReceiptStockEntry(companyId, input = {}) {
  const itemCode = text(input.itemCode);
  const warehouse = text(input.warehouse);
  const company = text(input.company);
  const qty = Number(input.qty);
  if (!itemCode) throw badRequest("Scan a barcode and select an item first.");
  if (!warehouse) throw badRequest("Select the receiving warehouse.");
  if (!company) throw badRequest("Select the ERPNext company.");
  if (!Number.isFinite(qty) || qty <= 0) throw badRequest("Enter a quantity greater than zero.");

  const { config } = await resolveWmsErpnextContext(companyId);
  const payload = {
    doctype: "Stock Entry",
    stock_entry_type: "Material Receipt",
    purpose: "Material Receipt",
    company,
    posting_date: text(input.postingDate) || new Date().toISOString().slice(0, 10),
    remarks: text(input.remarks) || undefined,
    items: [{ item_code: itemCode, qty, t_warehouse: warehouse }],
  };
  return insertAndSubmitERPNextDoc(config, "Stock Entry", payload);
}

export async function createMaterialTransferStockEntry(companyId, input = {}) {
  const company = text(input.company);
  const sourceWarehouse = text(input.sourceWarehouse);
  const targetWarehouse = text(input.targetWarehouse);
  const itemCode = text(input.itemCode);
  const qty = Number(input.qty);

  if (!company) throw badRequest("Select the ERPNext company.");
  if (!sourceWarehouse || !targetWarehouse) throw badRequest("Select both source and destination warehouses.");
  if (sourceWarehouse === targetWarehouse) throw badRequest("Source and destination warehouses must be different.");
  if (!itemCode) throw badRequest("Select an item to transfer.");
  if (!Number.isFinite(qty) || qty <= 0) throw badRequest("Enter a quantity greater than zero.");

  const { config } = await resolveWmsErpnextContext(companyId);
  const [source, target, item] = await Promise.all([
    getERPNextDoc(config, "Warehouse", sourceWarehouse),
    getERPNextDoc(config, "Warehouse", targetWarehouse),
    getERPNextDoc(config, "Item", itemCode),
  ]);
  if (!source || !target) throw badRequest("A selected warehouse was not found in ERPNext.");
  if (source.company !== company || target.company !== company) throw badRequest("Both warehouses must belong to the selected company.");
  if (Number(source.is_group) === 1 || Number(target.is_group) === 1) throw badRequest("Select leaf warehouses, not warehouse groups.");
  if (!item || Number(item.disabled) === 1 || Number(item.is_stock_item) !== 1) throw badRequest("Select an enabled stock item.");

  const payload = {
    doctype: "Stock Entry",
    stock_entry_type: "Material Transfer",
    purpose: "Material Transfer",
    company,
    posting_date: text(input.postingDate) || new Date().toISOString().slice(0, 10),
    from_warehouse: sourceWarehouse,
    to_warehouse: targetWarehouse,
    remarks: text(input.remarks) || undefined,
    items: [{
      item_code: item.item_code,
      item_name: item.item_name,
      qty,
      uom: item.stock_uom,
      conversion_factor: 1,
      s_warehouse: sourceWarehouse,
      t_warehouse: targetWarehouse,
    }],
  };
  return insertAndSubmitERPNextDoc(config, "Stock Entry", payload);
}
