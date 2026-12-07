"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import WmsSelect from "@/components/wms/WmsSelect";
import WmsBarcodeScanner from "@/components/wms/WmsBarcodeScanner";

const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem("token") || ""}` });
const fieldClass = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-100";
const statusStyle = {
  Preparing: "bg-slate-100 text-slate-700", Dispatching: "bg-amber-100 text-amber-800",
  "In Transit": "bg-blue-100 text-blue-800", Receiving: "bg-cyan-100 text-cyan-800",
  Discrepancy: "bg-rose-100 text-rose-800", Received: "bg-emerald-100 text-emerald-800",
};

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...authHeaders(), ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || "The request could not be completed.");
  return payload;
}

function Panel({ title, children, className = "" }) {
  return <section className={`rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-6 ${className}`}><h2 className="text-lg font-bold text-slate-900">{title}</h2>{children}</section>;
}

function TransferCard({ transfer, selected, onClick }) {
  return <button type="button" onClick={onClick} className={`w-full rounded-xl border p-4 text-left transition ${selected ? "border-cyan-500 bg-cyan-50 ring-2 ring-cyan-100" : "border-slate-200 bg-white hover:border-cyan-300"}`}>
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-bold text-slate-900">{transfer.transferNo}</span><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${statusStyle[transfer.status] || statusStyle.Preparing}`}>{transfer.status}</span></div>
    <p className="mt-2 truncate text-sm text-slate-600">{transfer.sourceWarehouse} → {transfer.destinationWarehouse}</p>
    <p className="mt-1 text-xs text-slate-500">{transfer.dispatchedBarcodeCount || 0} sent · {transfer.receivedBarcodeCount || 0} received · {transfer.missingBarcodeCount || 0} outstanding</p>
  </button>;
}

export default function StockTransferPage() {
  const [companies, setCompanies] = useState([]);
  const [company, setCompany] = useState("");
  const [warehouses, setWarehouses] = useState([]);
  const [sourceWarehouse, setSourceWarehouse] = useState("");
  const [destinationWarehouse, setDestinationWarehouse] = useState("");
  const [inTransitWarehouse, setInTransitWarehouse] = useState("");
  const [transfers, setTransfers] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  const refreshTransfers = useCallback(async (selectedId = selected?._id) => {
    const payload = await api("/api/wms/stock-transfers");
    setTransfers(payload.data || []);
    if (selectedId) {
      const detail = await api(`/api/wms/stock-transfers/${selectedId}`);
      setSelected(detail.data);
    } else if (!selected && payload.data?.length) {
      const firstOpen = payload.data.find((row) => row.status !== "Received") || payload.data[0];
      const detail = await api(`/api/wms/stock-transfers/${firstOpen._id}`);
      setSelected(detail.data);
    }
  }, [selected]);

  useEffect(() => {
    let alive = true;
    api("/api/wms/companies?pageSize=100").then((payload) => {
      if (!alive) return;
      const rows = payload.data?.records || [];
      setCompanies(rows);
      if (rows.length === 1) setCompany(rows[0].name);
    }).catch((error) => { if (alive) setNotice({ error: true, message: error.message }); })
      .finally(() => { if (alive) setLoading(false); });
    api("/api/wms/stock-transfers").then(async (payload) => {
      if (!alive) return;
      const rows = payload.data || [];
      setTransfers(rows);
      if (rows.length) {
        const open = rows.find((row) => row.status !== "Received") || rows[0];
        const detail = await api(`/api/wms/stock-transfers/${open._id}`);
        if (alive) { setSelected(detail.data); setCompany(detail.data.company || ""); }
      }
    }).catch((error) => { if (alive) setNotice({ error: true, message: error.message }); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setWarehouses([]);
    setSourceWarehouse("");
    setDestinationWarehouse("");
    setInTransitWarehouse("");
    if (!company) return () => { alive = false; };
    api(`/api/wms/warehouses?pageSize=100&company=${encodeURIComponent(company)}`).then((payload) => {
      if (!alive) return;
      const rows = (payload.data?.records || []).filter((row) => !row.is_group && !row.disabled);
      setWarehouses(rows);
      const transit = rows.find((row) => /goods in transit/i.test(`${row.warehouse_name} ${row.name}`));
      if (transit) setInTransitWarehouse(transit.name);
    }).catch((error) => { if (alive) setNotice({ error: true, message: error.message }); });
    return () => { alive = false; };
  }, [company]);

  const companyOptions = useMemo(() => companies.map((row) => ({ value: row.name, label: row.company_name || row.name })), [companies]);
  const warehouseOptions = useMemo(() => warehouses.map((row) => ({ value: row.name, label: row.warehouse_name || row.name })), [warehouses]);
  const pendingScans = selected?.dispatchScans?.filter((scan) => !selected.receiveScans?.some((received) => received.barcodeId === scan.barcodeId && received.postedAt)) || [];
  const alreadyReceived = selected?.dispatchScans?.filter((scan) => selected.receiveScans?.some((received) => received.barcodeId === scan.barcodeId && received.postedAt)) || [];

  async function act(action, callback) {
    setBusy(true);
    setNotice(null);
    try {
      const payload = await action();
      if (payload.data) setSelected(payload.data);
      if (payload.message) setNotice({ message: payload.message });
      await refreshTransfers(payload.data?._id || selected?._id);
      await callback?.(payload);
    } catch (error) {
      setNotice({ error: true, message: error.message });
      if (selected?._id) {
        try { await refreshTransfers(selected._id); } catch { /* keep the original scan or posting error visible */ }
      }
    }
    finally { setBusy(false); }
  }

  async function createTransfer(event) {
    event.preventDefault();
    await act(() => api("/api/wms/stock-transfers", { method: "POST", body: JSON.stringify({ company, sourceWarehouse, destinationWarehouse, inTransitWarehouse }) }), (payload) => {
      setSelected(payload.data);
      setNotice({ message: "Transfer created. Scan each carton barcode at the dispatch warehouse." });
    });
  }

  const canCreate = Boolean(company && sourceWarehouse && destinationWarehouse && inTransitWarehouse && sourceWarehouse !== destinationWarehouse && !busy);
  const canDispatchScan = selected?.status === "Preparing" && !busy;
  const canReceiveScan = ["In Transit", "Discrepancy"].includes(selected?.status) && !busy;

  return <div className="space-y-6">
    <header className="rounded-3xl bg-gradient-to-br from-slate-950 via-slate-900 to-cyan-950 px-6 py-5 text-white shadow-xl md:px-8">
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-300">Barcode custody & reconciliation</p>
      <h1 className="mt-1 text-3xl font-bold">Stock Transfer</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-200">Dispatch scans move stock into Goods In Transit. The destination scans the same barcode labels; only matched labels move into its warehouse. Missing and unexpected labels stay in the audit trail.</p>
    </header>

    {notice ? <div role={notice.error ? "alert" : "status"} className={`rounded-xl border px-4 py-3 text-sm ${notice.error ? "border-rose-200 bg-rose-50 text-rose-700" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}>{notice.message}</div> : null}

    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.7fr)_minmax(300px,0.8fr)]">
      <div className="space-y-6">
        <Panel title="Start a warehouse transfer">
          <form onSubmit={createTransfer} className="mt-4 grid gap-4 md:grid-cols-2">
            <label className="grid gap-2 text-sm font-semibold text-slate-700">Company<WmsSelect value={company} onChange={setCompany} options={companyOptions} placeholder={loading ? "Loading companies..." : "Select company"} disabled={loading} /></label>
            <label className="grid gap-2 text-sm font-semibold text-slate-700">In-transit warehouse<WmsSelect value={inTransitWarehouse} onChange={setInTransitWarehouse} options={warehouseOptions} placeholder={!company ? "Select company first" : "Goods In Transit warehouse not found"} disabled={!company || !warehouses.length} /></label>
            <label className="grid gap-2 text-sm font-semibold text-slate-700">From (dispatch) warehouse<WmsSelect value={sourceWarehouse} onChange={setSourceWarehouse} options={warehouseOptions.filter((row) => row.value !== inTransitWarehouse && row.value !== destinationWarehouse)} placeholder="Select source warehouse" disabled={!company || !warehouses.length} /></label>
            <label className="grid gap-2 text-sm font-semibold text-slate-700">To (receiving) warehouse<WmsSelect value={destinationWarehouse} onChange={setDestinationWarehouse} options={warehouseOptions.filter((row) => row.value !== inTransitWarehouse && row.value !== sourceWarehouse)} placeholder="Select destination warehouse" disabled={!company || !warehouses.length} /></label>
            <div className="md:col-span-2"><button disabled={!canCreate} className="rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50">Create transfer & open dispatch scan</button>
              {company && !inTransitWarehouse ? <p className="mt-2 text-sm text-rose-700">No “Goods In Transit” warehouse was returned for this company; a transfer cannot be started.</p> : null}
            </div>
          </form>
        </Panel>

        {selected ? <Panel title={`Transfer ${selected.transferNo}`}>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm"><span className={`rounded-full px-3 py-1 text-xs font-bold ${statusStyle[selected.status]}`}>{selected.status}</span><span className="text-slate-600">{selected.sourceWarehouse} → {selected.inTransitWarehouse} → {selected.destinationWarehouse}</span></div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[["Dispatched labels", selected.dispatchedBarcodeCount], ["Receipt scans", selected.receiptScannedBarcodeCount], ["Posted received", selected.receivedBarcodeCount], ["Outstanding", selected.missingBarcodeCount]].map(([label, value]) => <div key={label} className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-xl font-bold text-slate-900">{value || 0}</p></div>)}
          </div>
          {selected.status === "Preparing" ? <div className="mt-5 space-y-4"><div><h3 className="mb-2 font-semibold">Scan dispatch barcodes</h3><WmsBarcodeScanner disabled={!canDispatchScan} onResolve={(barcode) => act(() => api(`/api/wms/stock-transfers/${selected._id}/dispatch-scan`, { method: "POST", body: JSON.stringify({ barcode: barcode.barcode }) }))} /></div>
            <ScanTable title="Scanned for dispatch" scans={selected.dispatchScans || []} actionLabel="Remove" onAction={(scan) => act(() => api(`/api/wms/stock-transfers/${selected._id}/dispatch-scan`, { method: "DELETE", body: JSON.stringify({ barcodeId: scan.barcodeId }) }))} />
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 p-4"><p className="text-sm text-amber-900">Dispatch posts the scanned barcode quantities from <b>{selected.sourceWarehouse}</b> to <b>{selected.inTransitWarehouse}</b> in ERPNext.</p><button type="button" disabled={busy || !selected.dispatchScans?.length} onClick={() => act(() => api(`/api/wms/stock-transfers/${selected._id}/dispatch`, { method: "POST" }))} className="shrink-0 rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? "Posting..." : "Dispatch to transit"}</button></div>
          </div> : null}

          {canReceiveScan || selected.status === "Receiving" ? <div className="mt-5 space-y-4"><div><h3 className="mb-2 font-semibold">Scan at receiving warehouse</h3><WmsBarcodeScanner disabled={!canReceiveScan} onResolve={(barcode) => act(() => api(`/api/wms/stock-transfers/${selected._id}/receive-scan`, { method: "POST", body: JSON.stringify({ barcode: barcode.barcode }) }))} /></div>
            <ScanTable title="Dispatched barcode manifest" scans={selected.dispatchScans || []} receivedIds={new Set(alreadyReceived.map((scan) => scan.barcodeId))} />
            <ScanTable title="Destination scans and receiving audit" scans={selected.receiveScans || []} />
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-cyan-50 p-4"><p className="text-sm text-cyan-950">Only matching scans are posted from transit into <b>{selected.destinationWarehouse}</b>. Unscanned labels remain in transit and are flagged.</p><button type="button" disabled={busy || !selected.receiveScans?.some((scan) => !scan.postedAt)} onClick={() => act(() => api(`/api/wms/stock-transfers/${selected._id}/receive`, { method: "POST" }))} className="shrink-0 rounded-xl bg-cyan-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? "Posting..." : "Confirm received scans"}</button></div>
            {pendingScans.length ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-4"><h3 className="font-bold text-amber-900">Outstanding / not posted ({pendingScans.length})</h3><p className="mt-1 text-sm text-amber-800">These dispatched barcode labels have not yet been confirmed at the destination. Their stock stays in Goods In Transit.</p><p className="mt-2 break-words font-mono text-xs text-amber-950">{pendingScans.map((scan) => scan.barcodeValue).join(" · ")}</p></div> : null}
          </div> : null}

          {selected.status === "Received" ? <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">All dispatched barcodes were received. ERPNext dispatch entry: <b>{selected.dispatchStockEntry}</b>; latest receipt entry: <b>{selected.receiveScans?.filter((scan) => scan.stockEntry).at(-1)?.stockEntry || "—"}</b>.</div> : null}

          {selected.exceptionScans?.length ? <div className="mt-5"><h3 className="mb-2 font-semibold text-rose-800">Exception log ({selected.exceptionScans.length})</h3><div className="max-h-64 overflow-auto rounded-xl border border-rose-100">{[...selected.exceptionScans].reverse().map((entry, index) => <div key={`${entry.barcodeValue}-${entry.scannedAt}-${index}`} className="border-b border-rose-100 px-3 py-2.5 text-sm last:border-0"><p className="font-mono font-semibold text-slate-900">{entry.barcodeValue}</p><p className="text-rose-800">{entry.reason}</p><p className="mt-1 text-xs text-slate-500">{entry.scannedBy} · {new Date(entry.scannedAt).toLocaleString()}</p></div>)}</div></div> : null}
        </Panel> : <Panel title="Dispatch and receive scans"><p className="mt-3 text-sm text-slate-600">Create a transfer above, or select an open transfer from the list. Each WMS carton barcode counts as one label and carries its saved stock quantity.</p></Panel>}
      </div>

      <Panel title="Transfer history" className="h-fit">
        <div className="mt-4 space-y-3">{transfers.length ? transfers.map((transfer) => <TransferCard key={transfer._id} transfer={transfer} selected={selected?._id === transfer._id} onClick={async () => { try { const detail = await api(`/api/wms/stock-transfers/${transfer._id}`); setSelected(detail.data); setCompany(detail.data.company || ""); setNotice(null); } catch (error) { setNotice({ error: true, message: error.message }); } }} />) : <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No stock transfers have been created yet.</p>}</div>
      </Panel>
    </div>
  </div>;
}

function ScanTable({ title, scans, receivedIds = new Set(), actionLabel, onAction }) {
  return <div><h3 className="mb-2 font-semibold">{title} ({scans.length})</h3><div className="max-h-72 overflow-auto rounded-xl border border-slate-200"><table className="w-full min-w-[560px] text-left text-sm"><thead className="sticky top-0 bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-3 py-2.5">Barcode</th><th className="px-3 py-2.5">Item</th><th className="px-3 py-2.5">Stock quantity</th><th className="px-3 py-2.5">Scanned by / status</th>{actionLabel ? <th className="px-3 py-2.5" /> : null}</tr></thead><tbody>{scans.map((scan) => <tr key={scan.barcodeId} className="border-t border-slate-100"><td className="px-3 py-2.5 font-mono text-xs">{scan.barcodeValue}</td><td className="px-3 py-2.5"><span className="font-semibold">{scan.itemCode}</span><span className="block max-w-48 truncate text-xs text-slate-500">{scan.itemName}</span></td><td className="px-3 py-2.5">{scan.quantity} {scan.stockUom}</td><td className="px-3 py-2.5 text-xs">{receivedIds.has(scan.barcodeId) ? <span className="font-bold text-emerald-700">Received</span> : <>{scan.scannedBy}<span className="block text-slate-500">{new Date(scan.scannedAt).toLocaleString()}</span></>}</td>{actionLabel ? <td className="px-3 py-2.5"><button type="button" onClick={() => onAction(scan)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50">{actionLabel}</button></td> : null}</tr>)}</tbody></table>{!scans.length ? <p className="p-4 text-sm text-slate-500">No barcodes scanned yet.</p> : null}</div></div>;
}
