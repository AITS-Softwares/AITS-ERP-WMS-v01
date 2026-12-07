import mongoose from "mongoose";

const barcodeScanSchema = new mongoose.Schema({
  barcodeId: { type: String, required: true },
  barcodeValue: { type: String, required: true },
  itemCode: { type: String, required: true },
  itemName: { type: String, default: "" },
  uom: { type: String, default: "Master Carton" },
  stockUom: { type: String, default: "Piece" },
  quantity: { type: Number, required: true, min: 1 },
  scannedBy: { type: String, default: "Unknown" },
  scannedAt: { type: Date, default: Date.now },
  stockEntry: { type: String, default: "" },
  postedAt: { type: Date, default: null },
}, { _id: false });

const exceptionScanSchema = new mongoose.Schema({
  barcodeValue: { type: String, required: true },
  itemCode: { type: String, default: "" },
  reason: { type: String, required: true },
  scannedBy: { type: String, default: "Unknown" },
  scannedAt: { type: Date, default: Date.now },
}, { _id: false });

const schema = new mongoose.Schema({
  companyId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  transferNo: { type: String, required: true },
  company: { type: String, required: true },
  sourceWarehouse: { type: String, required: true },
  destinationWarehouse: { type: String, required: true },
  inTransitWarehouse: { type: String, required: true },
  status: { type: String, enum: ["Preparing", "In Transit", "Discrepancy", "Received", "Dispatching", "Receiving"], default: "Preparing", index: true },
  dispatchScans: { type: [barcodeScanSchema], default: [] },
  receiveScans: { type: [barcodeScanSchema], default: [] },
  exceptionScans: { type: [exceptionScanSchema], default: [] },
  dispatchStockEntry: { type: String, default: "" },
  receiveStockEntry: { type: String, default: "" },
  createdBy: { type: String, default: "Unknown" },
  dispatchedBy: { type: String, default: "" },
  dispatchedAt: { type: Date, default: null },
  receivedBy: { type: String, default: "" },
  receivedAt: { type: Date, default: null },
}, { timestamps: true, collection: "wms_stock_transfers" });

schema.index({ companyId: 1, transferNo: 1 }, { unique: true });
schema.index({ companyId: 1, status: 1, updatedAt: -1 });

export default mongoose.models.WmsStockTransfer || mongoose.model("WmsStockTransfer", schema);
