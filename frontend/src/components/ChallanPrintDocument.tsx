import React from 'react';
import {
  CopyType,
  DocType,
  ShopSettingsDTO,
  formatQtyMilli,
  paiseToRupeesStr,
} from '@balaji/shared';

export interface PrintDocLine {
  id?: string;
  particulars: string;
  pack: string;
  hsnCode?: string | null;
  qtyMilli: number;
  ratePaise: number;
  grossAmountPaise: number;
  discPctBps: number;
  discAmountPaise: number;
  gstPctBps: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  mrpPaise: number;
  invRatePaise: number;
}

export interface PrintDocModel {
  id: string;
  docType: DocType;
  billNo: string;
  billDate: string;
  billTime: string;
  status: string;
  isGst: boolean;
  gstType: string;
  partyNameSnapshot: string;
  partyGstinSnapshot?: string | null;
  partyDlNoSnapshot?: string | null;
  partyStateCodeSnapshot: string;
  partyAddressSnapshot: string;
  subTotalPaise: number;
  totalDiscountPaise: number;
  sgstTotalPaise: number;
  cgstTotalPaise: number;
  igstTotalPaise: number;
  crDrNotePaise: number;
  roundOffPaise: number;
  netTotalPaise: number;
  amountInWords: string;
  notes?: string;
  items: PrintDocLine[];
}

function formatDateDDMMYYYY(iso: string): string {
  const d = new Date(iso);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function copyBadge(copy: CopyType): string {
  if (copy === 'DUPLICATE') return 'DUPLICATE FOR TRANSPORTER';
  if (copy === 'TRIPLICATE') return 'TRIPLICATE FOR SUPPLIER';
  return 'ORIGINAL FOR RECIPIENT';
}

interface Props {
  doc: PrintDocModel;
  settings: ShopSettingsDTO;
  copy: CopyType;
  paperSize?: 'A4' | 'A5';
}

export const ChallanPrintDocument: React.FC<Props> = ({
  doc,
  settings,
  copy,
  paperSize = 'A4',
}) => {
  const title =
    doc.docType === 'INVOICE'
      ? doc.isGst
        ? 'TAX INVOICE'
        : 'INVOICE'
      : 'CHALLAN';

  const isA5 = paperSize === 'A5';

  return (
    <div
      className={`bg-white text-black border border-black mx-auto relative select-text ${
        isA5 ? 'max-w-[560px] text-[11px]' : 'max-w-[790px] text-[12px]'
      }`}
      style={{ fontFamily: '"Courier New", Consolas, monospace' }}
    >
      {doc.status === 'CANCELLED' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="-rotate-12 text-6xl font-extrabold tracking-widest text-red-600/25 border-4 border-red-600/25 px-6 py-2">
            CANCELLED
          </span>
        </div>
      )}

      {/* Copy Banner */}
      <div className="border-b border-black px-3 py-0.5 flex justify-between items-center text-[10px] font-bold bg-slate-50">
        <span>{doc.isGst ? 'GST DOCUMENT' : 'ESTIMATE / CHALLAN'}</span>
        <span>[{copyBadge(copy)}]</span>
      </div>

      {/* Header: Seller Left + Bill No / Date / Time Right */}
      <div className="grid grid-cols-12 border-b border-black">
        <div className="col-span-8 p-2.5 border-r border-black">
          <div className="flex items-baseline justify-between">
            <h1 className="text-xl font-extrabold tracking-wider uppercase">
              {settings.shopName}
            </h1>
            <span className="text-base font-extrabold tracking-widest border border-black px-2 py-0.5">
              {title}
            </span>
          </div>
          <div className="text-[11px] mt-1">
            {[settings.addressLine1, settings.addressLine2, settings.city]
              .filter(Boolean)
              .join(', ')}
            {settings.phone ? ` | Ph: ${settings.phone}` : ''}
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-x-2 text-[11px]">
            <div>
              <span className="font-bold">State Code:</span> {settings.stateCode} (
              {settings.stateName})
            </div>
            <div>
              <span className="font-bold">GST No.:</span> {settings.gstin || '-'}
            </div>
            <div>
              <span className="font-bold">DL No.:</span> {settings.dlNo || '-'}
            </div>
            <div>
              <span className="font-bold">GSTIN:</span> {settings.gstin || '-'}
            </div>
          </div>
        </div>

        <div className="col-span-4 p-2.5 flex flex-col justify-center space-y-1 text-[12px]">
          <div className="flex justify-between">
            <span className="font-bold">BILL NO :</span>
            <span className="font-extrabold">{doc.billNo}</span>
          </div>
          <div className="flex justify-between">
            <span className="font-bold">DATE :</span>
            <span>{formatDateDDMMYYYY(doc.billDate)}</span>
          </div>
          <div className="flex justify-between">
            <span className="font-bold">TIME :</span>
            <span>{doc.billTime}</span>
          </div>
        </div>
      </div>

      {/* Party Block */}
      <div className="px-2.5 py-2 border-b border-black">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <span className="font-bold">Party: </span>
            <span className="font-extrabold text-[13px] uppercase">
              {doc.partyNameSnapshot}
            </span>
          </div>
          <div className="text-[11px]">
            <span className="font-bold">State Code: </span>
            {doc.partyStateCodeSnapshot}
          </div>
        </div>
        {doc.partyAddressSnapshot && (
          <div className="text-[11px] mt-0.5">
            <span className="font-bold">Address: </span>
            {doc.partyAddressSnapshot}
          </div>
        )}
        <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-6">
          <span>
            <span className="font-bold">GSTIN: </span>
            {doc.partyGstinSnapshot || 'UNREGISTERED'}
          </span>
          <span>
            <span className="font-bold">DL No.: </span>
            {doc.partyDlNoSnapshot || '-'}
          </span>
        </div>
      </div>

      {/* Items Table: PARTICULARS | PACK | QTY | RATE | AMOUNT | DISC | MRP | INV RATE */}
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-black bg-slate-100 text-[11px]">
            <th className="text-left px-2 py-1.5 border-r border-black font-bold w-[34%]">
              PARTICULARS
            </th>
            <th className="text-right px-1.5 py-1.5 border-r border-black font-bold w-[8%]">
              PACK
            </th>
            <th className="text-right px-1.5 py-1.5 border-r border-black font-bold w-[9%]">
              QTY
            </th>
            <th className="text-right px-1.5 py-1.5 border-r border-black font-bold w-[9%]">
              RATE
            </th>
            <th className="text-right px-1.5 py-1.5 border-r border-black font-bold w-[13%]">
              AMOUNT
            </th>
            <th className="text-right px-1.5 py-1.5 border-r border-black font-bold w-[8%]">
              DISC
            </th>
            <th className="text-right px-1.5 py-1.5 border-r border-black font-bold w-[9%]">
              MRP
            </th>
            <th className="text-right px-1.5 py-1.5 font-bold w-[10%]">
              INV RATE
            </th>
          </tr>
        </thead>
        <tbody>
          {doc.items.map((item, idx) => {
            const discText =
              item.discAmountPaise > 0
                ? paiseToRupeesStr(item.discAmountPaise)
                : item.discPctBps > 0
                  ? `${(item.discPctBps / 100).toFixed(1)}%`
                  : '0.00';
            return (
              <tr key={item.id ?? idx} className="align-top">
                <td className="px-2 py-1 border-r border-black font-semibold">
                  {item.particulars}
                </td>
                <td className="px-1.5 py-1 border-r border-black text-right">
                  {item.pack || '-'}
                </td>
                <td className="px-1.5 py-1 border-r border-black text-right">
                  {formatQtyMilli(item.qtyMilli)}
                </td>
                <td className="px-1.5 py-1 border-r border-black text-right">
                  {paiseToRupeesStr(item.ratePaise)}
                </td>
                <td className="px-1.5 py-1 border-r border-black text-right font-semibold">
                  {paiseToRupeesStr(item.grossAmountPaise)}
                </td>
                <td className="px-1.5 py-1 border-r border-black text-right">
                  {discText}
                </td>
                <td className="px-1.5 py-1 border-r border-black text-right">
                  {paiseToRupeesStr(item.mrpPaise)}
                </td>
                <td className="px-1.5 py-1 text-right">
                  {paiseToRupeesStr(item.invRatePaise)}
                </td>
              </tr>
            );
          })}
          {/* Filler height for traditional challan stationery look */}
          <tr className={isA5 ? 'h-24' : 'h-48'}>
            <td className="border-r border-black" />
            <td className="border-r border-black" />
            <td className="border-r border-black" />
            <td className="border-r border-black" />
            <td className="border-r border-black" />
            <td className="border-r border-black" />
            <td className="border-r border-black" />
            <td />
          </tr>
        </tbody>
      </table>

      {/* Summary Strip */}
      <div className="border-t border-b border-black grid grid-cols-7 text-right bg-slate-50">
        <div className="p-1.5 border-r border-black">
          <div className="text-[9px] font-bold">SUB TOTAL</div>
          <div className="font-semibold">{paiseToRupeesStr(doc.subTotalPaise)}</div>
        </div>
        <div className="p-1.5 border-r border-black">
          <div className="text-[9px] font-bold">DISCOUNT</div>
          <div>{paiseToRupeesStr(doc.totalDiscountPaise)}</div>
        </div>
        <div className="p-1.5 border-r border-black">
          <div className="text-[9px] font-bold">SGST</div>
          <div>{paiseToRupeesStr(doc.sgstTotalPaise)}</div>
        </div>
        <div className="p-1.5 border-r border-black">
          <div className="text-[9px] font-bold">CGST</div>
          <div>{paiseToRupeesStr(doc.cgstTotalPaise)}</div>
        </div>
        <div className="p-1.5 border-r border-black">
          <div className="text-[9px] font-bold">IGST</div>
          <div>{paiseToRupeesStr(doc.igstTotalPaise)}</div>
        </div>
        <div className="p-1.5 border-r border-black">
          <div className="text-[9px] font-bold">ROUND OFF</div>
          <div>{paiseToRupeesStr(doc.roundOffPaise)}</div>
        </div>
        <div className="p-1.5 bg-slate-100">
          <div className="text-[9px] font-bold">NET TOTAL</div>
          <div className="font-extrabold text-[13px]">
            {paiseToRupeesStr(doc.netTotalPaise)}
          </div>
        </div>
      </div>

      {/* Footer: Words, Items Count, Signature, Jurisdiction */}
      <div className="p-2.5 space-y-3">
        <div className="font-bold text-[12px] border-b border-dashed border-slate-400 pb-1.5">
          {doc.amountInWords}
        </div>

        <div className="flex justify-between items-start text-[11px]">
          <div>
            <div>
              <span className="font-bold">Items:</span> {doc.items.length}
            </div>
          </div>
          <div className="text-right">
            <div className="font-extrabold uppercase">
              For {settings.shopName}
            </div>
            <div className="h-9" />
            <div className="text-[10px] border-t border-black pt-0.5 inline-block px-4">
              Authorised Signatory
            </div>
          </div>
        </div>

        <div className="text-[10px] font-bold pt-1 border-t border-black">
          All disputes subject to {settings.jurisdiction.toUpperCase()} Jurisdiction only
        </div>
      </div>
    </div>
  );
};
