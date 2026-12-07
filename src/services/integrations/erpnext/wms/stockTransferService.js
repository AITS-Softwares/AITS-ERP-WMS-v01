import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import dbConnect from "@/lib/db";
import WmsStockTransfer from "@/models/WmsStockTransfer";
import WmsCartonBarcode from "@/models/WmsCartonBarcode";
import { resolveWmsErpnextContext } from "@/services/integrations/erpnext/wms/masterDataService";
import { getERPNextDoc, insertERPNextDoc, submitERPNextDoc } from "@/services/integrations/erpnext/wms/wmsDocumentHelpers";

const ACTIVE_STATUSES = ["Preparing", "Dispatching", "In Transit", "Discrepancy", "Receiving"];

function badRequest(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function text(value) { return String(value ?? "").trim(); }
function userLabel(user) { return text(user?.email || user?.name || user?.id) || "Unknown"; }
function validId(id) { return mongoose.Types.ObjectId.isValid(id); }
function localToday() {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

async function findTransfer(companyId, transferId) {
  if (!validId(transferId)) throw badRequest("Transfer record was not found.", 404);
  const transfer = await WmsStockTransfer.findOne({ _id: transferId, companyId });
  if (!transfer) throw badRequest("Transfer record was not found.", 404);
  return transfer;
}

function transferSummary(transfer) {
  const dispatchedIds = new Set(transfer.dispatchScans.map((scan) => scan.barcodeId));
  const postedIds = new Set(transfer.receiveScans.filter((scan) => scan.postedAt).map((scan) => scan.barcodeId));
  const scannedIds = new Set(transfer.receiveScans.map((scan) => scan.barcodeId));
  return {
    ...transfer.toObject(),
    dispatchedBarcodeCount: transfer.dispatchScans.length,
    receivedBarcodeCount: postedIds.size,
    receiptScannedBarcodeCount: scannedIds.size,
    pendingReceiptScanCount: transfer.receiveScans.filter((scan) => !scan.postedAt).length,
    missingBarcodeCount: [...dispatchedIds].filter((id) => !postedIds.has(id)).length,
    exceptionCount: transfer.exceptionScans.length,
  };
}

async function validateWarehouse(config, name, company) {
  const warehouse = await getERPNextDoc(config, "Warehouse", name);
  if (!warehouse) throw badRequest(`Warehouse ${name} was not found in ERPNext.`);
  if (warehouse.company !== company) throw badRequest(`${name} does not belong to ${company}.`);
  if (Number(warehouse.is_group) === 1 || Number(warehouse.disabled) === 1) throw badRequest(`Select an active leaf warehouse for ${name}.`);
  return warehouse;
}

export async function listStockTransfers(companyId) {
  await dbConnect();
  const transfers = await WmsStockTransfer.find({ companyId }).sort({ updatedAt: -1 }).limit(100);
  return transfers.map(transferSummary);
}

export async function getStockTransfer(companyId, transferId) {
  await dbConnect();
  return transferSummary(await findTransfer(companyId, transferId));
}

export async function startStockTransfer(companyId, input = {}, user) {
  const company = text(input.company);
  const sourceWarehouse = text(input.sourceWarehouse);
  const destinationWarehouse = text(input.destinationWarehouse);
  const inTransitWarehouse = text(input.inTransitWarehouse);
  if (!company || !sourceWarehouse || !destinationWarehouse || !inTransitWarehouse) {
    throw badRequest("Select the company, source, destination, and in-transit warehouse.");
  }
  if (new Set([sourceWarehouse, destinationWarehouse, inTransitWarehouse]).size !== 3) {
    throw badRequest("Source, destination, and in-transit warehouses must all be different.");
  }
  const { config } = await resolveWmsErpnextContext(companyId);
  await Promise.all([
    validateWarehouse(config, sourceWarehouse, company),
    validateWarehouse(config, destinationWarehouse, company),
    validateWarehouse(config, inTransitWarehouse, company),
  ]);
  await dbConnect();
  const transfer = await WmsStockTransfer.create({
    companyId,
    transferNo: `WMS-TRF-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 8).toUpperCase()}`,
    company,
    sourceWarehouse,
    destinationWarehouse,
    inTransitWarehouse,
    createdBy: userLabel(user),
    status: "Preparing",
  });
  return transferSummary(transfer);
}

async function logException(transfer, barcodeValue, reason, user, itemCode = "") {
  transfer.exceptionScans.push({ barcodeValue: text(barcodeValue) || "(empty)", itemCode, reason, scannedBy: userLabel(user), scannedAt: new Date() });
  await transfer.save();
}

export async function scanTransferDispatch(companyId, transferId, barcodeValue, user) {
  await dbConnect();
  const transfer = await findTransfer(companyId, transferId);
  const code = text(barcodeValue);
  if (transfer.status !== "Preparing") throw badRequest("Dispatch scans are closed for this transfer.");
  if (!code) throw badRequest("Scan a barcode first.");
  const barcode = await WmsCartonBarcode.findOne({ companyId, barcodeValue: code }).lean();
  if (!barcode) {
    await logException(transfer, code, "Barcode not found in Barcode Master.", user);
    throw badRequest(`Barcode ${code} is not registered in WMS Barcode Master.`);
  }
  if (barcode.status === "Regenerated" || barcode.status === "Receiving" || !["Scanned", "Updated"].includes(barcode.status)) {
    await logException(transfer, code, `Barcode status is ${barcode.status}; only stock-received labels can be dispatched.`, user, barcode.itemCode);
    throw badRequest("This barcode has not been received into WMS stock, or it is not the active label.");
  }
  if (barcode.expiryDate && new Date(barcode.expiryDate).getTime() < Date.now()) {
    await logException(transfer, code, "Expired barcode attempted for dispatch.", user, barcode.itemCode);
    throw badRequest(`This barcode expired on ${new Date(barcode.expiryDate).toLocaleDateString()}.`);
  }
  if (!barcode.currentWarehouse || barcode.currentWarehouse !== transfer.sourceWarehouse) {
    await logException(transfer, code, `Barcode is currently assigned to ${barcode.currentWarehouse}, not the selected source warehouse.`, user, barcode.itemCode);
    throw badRequest(`This barcode is recorded at ${barcode.currentWarehouse}, not ${transfer.sourceWarehouse}.`);
  }
  const activeTransfers = await WmsStockTransfer.find({ companyId, _id: { $ne: transfer._id }, status: { $in: ACTIVE_STATUSES }, "dispatchScans.barcodeId": String(barcode._id) }).select("dispatchScans receiveScans").lean();
  const usedElsewhere = activeTransfers.some((row) => {
    const dispatched = row.dispatchScans.some((scan) => scan.barcodeId === String(barcode._id));
    const received = row.receiveScans.some((scan) => scan.barcodeId === String(barcode._id) && scan.postedAt);
    return dispatched && !received;
  });
  if (usedElsewhere) {
    await logException(transfer, code, "Barcode is already part of another active transfer.", user, barcode.itemCode);
    throw badRequest("This barcode is already assigned to another active transfer.");
  }
  const scan = {
    barcodeId: String(barcode._id), barcodeValue: barcode.barcodeValue, itemCode: barcode.itemCode,
    itemName: barcode.itemName, uom: barcode.uom, stockUom: barcode.stockUom,
    quantity: Number(barcode.quantity), scannedBy: userLabel(user), scannedAt: new Date(),
  };
  const updated = await WmsStockTransfer.findOneAndUpdate(
    { _id: transfer._id, companyId, status: "Preparing", "dispatchScans.barcodeId": { $ne: scan.barcodeId } },
    { $push: { dispatchScans: scan } },
    { new: true },
  );
  if (!updated) {
    await logException(transfer, code, "Duplicate barcode scan attempted.", user, barcode.itemCode);
    throw badRequest("This barcode has already been scanned for this transfer.");
  }
  return transferSummary(updated);
}

export async function removeTransferDispatchScan(companyId, transferId, barcodeId, user) {
  await dbConnect();
  const transfer = await findTransfer(companyId, transferId);
  if (transfer.status !== "Preparing") throw badRequest("Scanned barcodes can only be removed before dispatch.");
  const scan = transfer.dispatchScans.find((row) => row.barcodeId === text(barcodeId));
  if (!scan) throw badRequest("That barcode is not on this dispatch list.", 404);
  transfer.dispatchScans = transfer.dispatchScans.filter((row) => row.barcodeId !== scan.barcodeId);
  transfer.exceptionScans.push({ barcodeValue: scan.barcodeValue, itemCode: scan.itemCode, reason: "Removed from dispatch list before stock was moved.", scannedBy: userLabel(user), scannedAt: new Date() });
  await transfer.save();
  return transferSummary(transfer);
}

function stockEntryItems(scans, sourceWarehouse, targetWarehouse) {
  const grouped = new Map();
  for (const scan of scans) {
    const current = grouped.get(scan.itemCode) || { item_code: scan.itemCode, item_name: scan.itemName, qty: 0, uom: scan.stockUom || "Piece", conversion_factor: 1, s_warehouse: sourceWarehouse, t_warehouse: targetWarehouse };
    current.qty += Number(scan.quantity);
    grouped.set(scan.itemCode, current);
  }
  return [...grouped.values()];
}

async function saveLocation(scans, companyId, warehouse, transferNo) {
  const ids = scans.map((scan) => new mongoose.Types.ObjectId(scan.barcodeId));
  await WmsCartonBarcode.updateMany({ _id: { $in: ids }, companyId }, { $set: { currentWarehouse: warehouse, lastTransfer: transferNo } });
}

export async function dispatchStockTransfer(companyId, transferId, user) {
  await dbConnect();
  let transfer = await findTransfer(companyId, transferId);
  if (transfer.status === "Preparing") {
    if (!transfer.dispatchScans.length) throw badRequest("Scan at least one barcode before dispatching.");
    transfer.status = "Dispatching";
    transfer.dispatchedBy = userLabel(user);
    await transfer.save();
  }
  if (transfer.status !== "Dispatching") throw badRequest("This transfer is not waiting for dispatch.");

  const { config } = await resolveWmsErpnextContext(companyId);
  if (!transfer.dispatchStockEntry) {
    const draft = await insertERPNextDoc(config, "Stock Entry", {
      doctype: "Stock Entry",
      stock_entry_type: "Material Transfer",
      purpose: "Material Transfer",
      company: transfer.company,
      posting_date: localToday(),
      from_warehouse: transfer.sourceWarehouse,
      to_warehouse: transfer.inTransitWarehouse,
      remarks: `${transfer.transferNo} · dispatch to ${transfer.destinationWarehouse}`,
      items: stockEntryItems(transfer.dispatchScans, transfer.sourceWarehouse, transfer.inTransitWarehouse),
    });
    if (!draft?.name) throw new Error("ERPNext did not return a saved dispatch Stock Entry.");
    transfer.dispatchStockEntry = draft.name;
    await transfer.save();
  }

  let stockEntry = await getERPNextDoc(config, "Stock Entry", transfer.dispatchStockEntry);
  if (!stockEntry) throw new Error(`Dispatch Stock Entry ${transfer.dispatchStockEntry} could not be found in ERPNext.`);
  if (Number(stockEntry.docstatus) === 0) stockEntry = await submitERPNextDoc(config, stockEntry);
  if (Number(stockEntry?.docstatus) === 2) throw badRequest("The dispatch Stock Entry is cancelled in ERPNext. Review it before retrying.");

  await saveLocation(transfer.dispatchScans, companyId, transfer.inTransitWarehouse, transfer.transferNo);
  transfer.status = "In Transit";
  transfer.dispatchedAt = transfer.dispatchedAt || new Date();
  await transfer.save();
  return transferSummary(transfer);
}

export async function scanTransferReceipt(companyId, transferId, barcodeValue, user) {
  await dbConnect();
  const transfer = await findTransfer(companyId, transferId);
  const code = text(barcodeValue);
  if (!["In Transit", "Discrepancy"].includes(transfer.status)) throw badRequest("This transfer is not open for receiving scans.");
  if (!code) throw badRequest("Scan a barcode first.");
  const barcode = await WmsCartonBarcode.findOne({ companyId, barcodeValue: code }).lean();
  const expected = barcode && transfer.dispatchScans.find((scan) => scan.barcodeId === String(barcode._id));
  if (!expected) {
    transfer.exceptionScans.push({ barcodeValue: code, itemCode: barcode?.itemCode || "", reason: barcode ? "Unexpected barcode: it was not dispatched on this transfer." : "Unknown barcode scanned at destination.", scannedBy: userLabel(user), scannedAt: new Date() });
    await transfer.save();
    return { ...transferSummary(transfer), matched: false, message: "Unexpected barcode logged. It was not added to received stock." };
  }
  if (transfer.receiveScans.some((scan) => scan.barcodeId === expected.barcodeId)) {
    transfer.exceptionScans.push({ barcodeValue: code, itemCode: expected.itemCode, reason: "Duplicate receipt scan attempted.", scannedBy: userLabel(user), scannedAt: new Date() });
    await transfer.save();
    return { ...transferSummary(transfer), matched: false, message: "Duplicate scan logged. This barcode counts only once." };
  }
  if (barcode.currentWarehouse !== transfer.inTransitWarehouse) {
    transfer.exceptionScans.push({ barcodeValue: code, itemCode: expected.itemCode, reason: `Expected in ${transfer.inTransitWarehouse}, but the barcode is recorded at ${barcode.currentWarehouse || "an unassigned location"}.`, scannedBy: userLabel(user), scannedAt: new Date() });
    await transfer.save();
    return { ...transferSummary(transfer), matched: false, message: "Barcode location does not match this in-transit transfer. Scan logged for review." };
  }
  transfer.receiveScans.push({
    barcodeId: expected.barcodeId, barcodeValue: expected.barcodeValue, itemCode: expected.itemCode,
    itemName: expected.itemName, uom: expected.uom, stockUom: expected.stockUom,
    quantity: expected.quantity, scannedBy: userLabel(user), scannedAt: new Date(),
  });
  await transfer.save();
  return { ...transferSummary(transfer), matched: true, message: `${expected.itemName} matched to the dispatch manifest.` };
}

export async function confirmStockTransferReceipt(companyId, transferId, user) {
  await dbConnect();
  let transfer = await findTransfer(companyId, transferId);
  if (["In Transit", "Discrepancy"].includes(transfer.status)) {
    const pending = transfer.receiveScans.filter((scan) => !scan.stockEntry);
    if (!pending.length) throw badRequest("Scan at least one dispatched barcode before confirming receipt.");
    transfer.status = "Receiving";
    transfer.receivedBy = userLabel(user);
    await transfer.save();
  }
  if (transfer.status !== "Receiving") throw badRequest("This transfer is not waiting for a receipt confirmation.");

  const { config } = await resolveWmsErpnextContext(companyId);
  if (!transfer.receiveStockEntry) {
    const pending = transfer.receiveScans.filter((scan) => !scan.stockEntry);
    if (!pending.length) throw badRequest("There are no new matched barcodes to receive.");
    const draft = await insertERPNextDoc(config, "Stock Entry", {
      doctype: "Stock Entry",
      stock_entry_type: "Material Transfer",
      purpose: "Material Transfer",
      company: transfer.company,
      posting_date: localToday(),
      from_warehouse: transfer.inTransitWarehouse,
      to_warehouse: transfer.destinationWarehouse,
      remarks: `${transfer.transferNo} · receipt at ${transfer.destinationWarehouse}`,
      items: stockEntryItems(pending, transfer.inTransitWarehouse, transfer.destinationWarehouse),
    });
    if (!draft?.name) throw new Error("ERPNext did not return a saved receipt Stock Entry.");
    transfer.receiveStockEntry = draft.name;
    await transfer.save();
  }

  let stockEntry = await getERPNextDoc(config, "Stock Entry", transfer.receiveStockEntry);
  if (!stockEntry) throw new Error(`Receipt Stock Entry ${transfer.receiveStockEntry} could not be found in ERPNext.`);
  if (Number(stockEntry.docstatus) === 0) stockEntry = await submitERPNextDoc(config, stockEntry);
  if (Number(stockEntry?.docstatus) === 2) throw badRequest("The receipt Stock Entry is cancelled in ERPNext. Review it before retrying.");

  const pending = transfer.receiveScans.filter((scan) => !scan.stockEntry);
  await saveLocation(pending, companyId, transfer.destinationWarehouse, transfer.transferNo);
  const postedAt = new Date();
  for (const scan of transfer.receiveScans) {
    if (!scan.stockEntry) {
      scan.stockEntry = transfer.receiveStockEntry;
      scan.postedAt = postedAt;
    }
  }
  transfer.receiveStockEntry = "";
  const postedIds = new Set(transfer.receiveScans.filter((scan) => scan.stockEntry).map((scan) => scan.barcodeId));
  transfer.status = postedIds.size === transfer.dispatchScans.length ? "Received" : "Discrepancy";
  transfer.receivedAt = postedAt;
  transfer.receivedBy = userLabel(user);
  await transfer.save();
  return transferSummary(transfer);
}
