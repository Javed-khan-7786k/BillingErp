import PDFDocument from 'pdfkit';
import {
  CopyType,
  DocType,
  formatQtyMilli,
  paiseToRupeesStr,
} from '@balaji/shared';

export interface PrintableLineItem {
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

export interface PrintableDocumentData {
  docType: DocType;
  billNo: string;
  billDate: Date;
  billTime: string;
  status: string;
  isGst: boolean;
  gstType: string;
  seller: {
    shopName: string;
    addressLine1: string;
    addressLine2: string;
    city: string;
    stateName: string;
    stateCode: string;
    gstin: string;
    dlNo: string;
    phone: string;
    jurisdiction: string;
  };
  party: {
    name: string;
    address: string;
    stateCode: string;
    gstin: string | null;
    dlNo: string | null;
  };
  items: PrintableLineItem[];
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
}

const COLS = 80;
const SEP_DASH = '-'.repeat(COLS);
const SEP_EQ = '='.repeat(COLS);

function padRight(str: string, len: number): string {
  const s = str.slice(0, len);
  return s + ' '.repeat(Math.max(0, len - s.length));
}

function padLeft(str: string, len: number): string {
  const s = str.slice(0, len);
  return ' '.repeat(Math.max(0, len - s.length)) + s;
}

function centerText(str: string, len: number = COLS): string {
  const s = str.slice(0, len);
  const left = Math.floor((len - s.length) / 2);
  const right = len - s.length - left;
  return ' '.repeat(Math.max(0, left)) + s + ' '.repeat(Math.max(0, right));
}

function twoColLine(left: string, right: string, leftWidth = 52): string {
  const rightWidth = COLS - leftWidth;
  return padRight(left, leftWidth) + padRight(right, rightWidth);
}

export function formatDateDDMMYYYY(date: Date): string {
  const d = new Date(date);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function wrapText(text: string, width: number): string[] {
  const clean = text.trim();
  if (!clean) return [''];
  const lines: string[] = [];
  let remaining = clean;
  while (remaining.length > width) {
    let splitIdx = remaining.lastIndexOf(' ', width);
    if (splitIdx <= 0) splitIdx = width;
    lines.push(remaining.slice(0, splitIdx).trimEnd());
    remaining = remaining.slice(splitIdx).trimStart();
  }
  if (remaining.length > 0) lines.push(remaining);
  return lines;
}

function getCopyLabel(copy: CopyType): string {
  switch (copy) {
    case 'ORIGINAL':
      return 'ORIGINAL FOR RECIPIENT';
    case 'DUPLICATE':
      return 'DUPLICATE FOR TRANSPORTER';
    case 'TRIPLICATE':
      return 'TRIPLICATE FOR SUPPLIER';
  }
}

/**
 * Generates exact 80-column fixed-width monospace lines matching the reference challan.
 * Column widths:
 * PARTICULARS(26) + sp + PACK(5) + sp + QTY(6) + sp + RATE(7) + sp + AMOUNT(10) + sp + DISC(5) + sp + MRP(7) + sp + INV RATE(7) = 80
 */
export function buildDotMatrixLines(
  doc: PrintableDocumentData,
  copy: CopyType = 'ORIGINAL'
): string[] {
  const title =
    doc.docType === 'INVOICE'
      ? doc.isGst
        ? 'TAX INVOICE'
        : 'INVOICE'
      : 'CHALLAN';
  const statusBanner = doc.status === 'CANCELLED' ? ' *** CANCELLED ***' : '';

  const lines: string[] = [];

  lines.push(padLeft(`[${getCopyLabel(copy)}]`, COLS));
  lines.push(centerText(`${title}${statusBanner}`, COLS));
  lines.push(centerText(doc.seller.shopName.toUpperCase(), COLS));

  const sellerAddr = [doc.seller.addressLine1, doc.seller.addressLine2, doc.seller.city]
    .filter(Boolean)
    .join(', ');
  if (sellerAddr) {
    lines.push(centerText(sellerAddr, COLS));
  }

  lines.push(SEP_EQ);

  // Left: Seller GST/DL/State + Party | Right: BILL NO, DATE, TIME
  lines.push(
    twoColLine(
      `State Code: ${doc.seller.stateCode}  GST No: ${doc.seller.gstin}`,
      `BILL NO : ${doc.billNo}`,
      52
    )
  );
  lines.push(
    twoColLine(
      `DL No.    : ${doc.seller.dlNo}`,
      `DATE    : ${formatDateDDMMYYYY(doc.billDate)}`,
      52
    )
  );
  lines.push(
    twoColLine(
      `GSTIN     : ${doc.seller.gstin}`,
      `TIME    : ${doc.billTime}`,
      52
    )
  );

  lines.push(SEP_DASH);
  lines.push(padRight(`M/S (Party): ${doc.party.name}`, COLS));
  if (doc.party.address) {
    for (const addrLine of wrapText(`Address    : ${doc.party.address}`, COLS)) {
      lines.push(padRight(addrLine, COLS));
    }
  }
  lines.push(
    padRight(
      `State Code : ${doc.party.stateCode}   GSTIN: ${doc.party.gstin || 'UNREGISTERED'}   DL No: ${doc.party.dlNo || '-'}`,
      COLS
    )
  );

  lines.push(SEP_DASH);
  // Header row: exact 80 columns
  const headerRow =
    padRight('PARTICULARS', 26) +
    ' ' +
    padLeft('PACK', 5) +
    ' ' +
    padLeft('QTY', 6) +
    ' ' +
    padLeft('RATE', 7) +
    ' ' +
    padLeft('AMOUNT', 10) +
    ' ' +
    padLeft('DISC', 5) +
    ' ' +
    padLeft('MRP', 7) +
    ' ' +
    padLeft('INV RT', 7);
  lines.push(headerRow);
  lines.push(SEP_DASH);

  // Item rows
  for (const item of doc.items) {
    const wrappedName = wrapText(item.particulars, 26);
    const discDisplay =
      item.discAmountPaise > 0
        ? paiseToRupeesStr(item.discAmountPaise)
        : item.discPctBps > 0
          ? `${(item.discPctBps / 100).toFixed(1)}%`
          : '0.00';

    const firstRow =
      padRight(wrappedName[0], 26) +
      ' ' +
      padLeft(item.pack || '-', 5) +
      ' ' +
      padLeft(formatQtyMilli(item.qtyMilli), 6) +
      ' ' +
      padLeft(paiseToRupeesStr(item.ratePaise), 7) +
      ' ' +
      padLeft(paiseToRupeesStr(item.grossAmountPaise), 10) +
      ' ' +
      padLeft(discDisplay, 5) +
      ' ' +
      padLeft(paiseToRupeesStr(item.mrpPaise), 7) +
      ' ' +
      padLeft(paiseToRupeesStr(item.invRatePaise), 7);
    lines.push(firstRow);

    for (let i = 1; i < wrappedName.length; i++) {
      lines.push(padRight(wrappedName[i], COLS));
    }
  }

  lines.push(SEP_DASH);

  // Footer totals row: SUB TOTAL | DISCOUNT | SGST | CGST | IGST | NET TOTAL
  const footerLabels =
    padLeft('SUB TOTAL', 13) +
    ' ' +
    padLeft('DISCOUNT', 11) +
    ' ' +
    padLeft('SGST', 11) +
    ' ' +
    padLeft('CGST', 11) +
    ' ' +
    padLeft('IGST', 11) +
    ' ' +
    padLeft('NET TOTAL', 15);
  lines.push(footerLabels);

  const footerVals =
    padLeft(paiseToRupeesStr(doc.subTotalPaise), 13) +
    ' ' +
    padLeft(paiseToRupeesStr(doc.totalDiscountPaise), 11) +
    ' ' +
    padLeft(paiseToRupeesStr(doc.sgstTotalPaise), 11) +
    ' ' +
    padLeft(paiseToRupeesStr(doc.cgstTotalPaise), 11) +
    ' ' +
    padLeft(paiseToRupeesStr(doc.igstTotalPaise), 11) +
    ' ' +
    padLeft(paiseToRupeesStr(doc.netTotalPaise), 15);
  lines.push(footerVals);

  lines.push(
    twoColLine(
      `Items: ${doc.items.length}`,
      `ROUND OFF : ${paiseToRupeesStr(doc.roundOffPaise)}`,
      52
    )
  );
  lines.push(SEP_DASH);

  for (const wordLine of wrapText(doc.amountInWords, COLS)) {
    lines.push(padRight(wordLine, COLS));
  }

  lines.push('');
  lines.push(
    twoColLine(
      `All disputes subject to ${doc.seller.jurisdiction.toUpperCase()} Jurisdiction only`,
      `For ${doc.seller.shopName.toUpperCase()}`,
      56
    )
  );
  lines.push('');
  lines.push(padLeft('Authorised Signatory', COLS));
  lines.push(SEP_EQ);

  return lines;
}

export function renderDotMatrixText(
  doc: PrintableDocumentData,
  copy: CopyType = 'ORIGINAL'
): string {
  return buildDotMatrixLines(doc, copy).join('\r\n');
}

/**
 * Generates raw ESC/P byte buffer for 80-column continuous stationery dot-matrix printers.
 */
export function renderDotMatrixEscpBuffer(
  doc: PrintableDocumentData,
  copies: CopyType[] = ['ORIGINAL'],
  formFeed = true
): Buffer {
  const ESC = '\x1b';
  const INIT = `${ESC}@`; // Reset printer
  const PICA_10CPI = `${ESC}P`; // 10 CPI = 80 cols
  const LINE_SPACING_1_6 = `${ESC}2`;
  const BOLD_ON = `${ESC}E`;
  const BOLD_OFF = `${ESC}F`;
  const FF = '\x0c';

  const chunks: string[] = [INIT, PICA_10CPI, LINE_SPACING_1_6];

  copies.forEach((copy, idx) => {
    const lines = buildDotMatrixLines(doc, copy);
    lines.forEach((line, lineIdx) => {
      const isBold =
        lineIdx === 1 ||
        lineIdx === 2 ||
        line.includes('NET TOTAL') ||
        lineIdx === lines.length - 4;
      if (isBold) {
        chunks.push(`${BOLD_ON}${line}${BOLD_OFF}\r\n`);
      } else {
        chunks.push(`${line}\r\n`);
      }
    });
    if (formFeed && idx < copies.length) {
      chunks.push(FF);
    }
  });

  return Buffer.from(chunks.join(''), 'ascii');
}

/**
 * Generates A4 or A5 PDF matching the exact reference challan layout.
 */
export async function renderChallanPdfBuffer(
  doc: PrintableDocumentData,
  options: {
    size?: 'A4' | 'A5';
    copies?: CopyType[];
  } = {}
): Promise<Buffer> {
  const size = options.size ?? 'A4';
  const copies: CopyType[] = options.copies?.length
    ? options.copies
    : ['ORIGINAL'];

  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({
      size,
      margin: size === 'A5' ? 20 : 28,
      bufferPages: true,
    });

    const buffers: Buffer[] = [];
    pdf.on('data', (b: Buffer) => buffers.push(b));
    pdf.on('end', () => resolve(Buffer.concat(buffers)));
    pdf.on('error', reject);

    copies.forEach((copy, pageIdx) => {
      if (pageIdx > 0) pdf.addPage();
      drawPdfPage(pdf, doc, copy, size);
    });

    pdf.end();
  });
}

function drawPdfPage(
  pdf: PDFKit.PDFDocument,
  doc: PrintableDocumentData,
  copy: CopyType,
  size: 'A4' | 'A5'
) {
  const margin = size === 'A5' ? 20 : 28;
  const pageW = pdf.page.width - margin * 2;
  const scale = size === 'A5' ? 0.72 : 1;
  const fSmall = 7.5 * scale;
  const fReg = 8.5 * scale;
  const fMed = 9.5 * scale;
  const fTitle = 13 * scale;

  let y = margin;

  // Copy Tag
  pdf
    .font('Helvetica-Bold')
    .fontSize(fSmall)
    .text(`[${getCopyLabel(copy)}]`, margin, y, { width: pageW, align: 'right' });
  y += 11 * scale;

  // Outer frame header box
  const headerTop = y;
  const leftW = pageW * 0.65;
  const rightW = pageW - leftW;

  const title =
    doc.docType === 'INVOICE'
      ? doc.isGst
        ? 'TAX INVOICE'
        : 'INVOICE'
      : 'CHALLAN';

  // Top title bar
  pdf.font('Helvetica-Bold').fontSize(fTitle).text(doc.seller.shopName.toUpperCase(), margin + 8, y + 6, {
    width: leftW - 12,
  });
  pdf
    .font('Helvetica-Bold')
    .fontSize(fTitle)
    .text(title, margin + leftW, y + 6, { width: rightW - 8, align: 'right' });

  const sellerAddr = [doc.seller.addressLine1, doc.seller.addressLine2, doc.seller.city]
    .filter(Boolean)
    .join(', ');

  let leftY = y + 23 * scale;
  pdf.font('Helvetica').fontSize(fSmall);
  if (sellerAddr) {
    pdf.text(sellerAddr, margin + 8, leftY, { width: leftW - 14 });
    leftY += 10 * scale;
  }
  pdf.text(
    `State Code: ${doc.seller.stateCode}   GST No.: ${doc.seller.gstin}   DL No.: ${doc.seller.dlNo}`,
    margin + 8,
    leftY,
    { width: leftW - 14 }
  );
  leftY += 11 * scale;
  pdf.text(`GSTIN: ${doc.seller.gstin}`, margin + 8, leftY, { width: leftW - 14 });
  leftY += 12 * scale;

  // Right block: BILL NO, DATE, TIME
  let rightY = y + 26 * scale;
  pdf.font('Helvetica-Bold').fontSize(fReg);
  pdf.text(`BILL NO : ${doc.billNo}`, margin + leftW + 8, rightY, { width: rightW - 14 });
  rightY += 12 * scale;
  pdf.font('Helvetica').fontSize(fReg);
  pdf.text(`DATE    : ${formatDateDDMMYYYY(doc.billDate)}`, margin + leftW + 8, rightY, {
    width: rightW - 14,
  });
  rightY += 12 * scale;
  pdf.text(`TIME    : ${doc.billTime}`, margin + leftW + 8, rightY, { width: rightW - 14 });
  rightY += 12 * scale;

  const sellerBlockBottom = Math.max(leftY, rightY) + 4;
  pdf.rect(margin, headerTop, pageW, sellerBlockBottom - headerTop).stroke();
  pdf
    .moveTo(margin + leftW, headerTop)
    .lineTo(margin + leftW, sellerBlockBottom)
    .stroke();

  // Party block
  y = sellerBlockBottom;
  const partyTop = y;
  pdf.font('Helvetica-Bold').fontSize(fMed).text(`Party: ${doc.party.name}`, margin + 8, y + 5, {
    width: pageW - 16,
  });
  let pY = y + 18 * scale;
  pdf.font('Helvetica').fontSize(fSmall);
  if (doc.party.address) {
    pdf.text(`Address: ${doc.party.address}`, margin + 8, pY, { width: pageW - 16 });
    pY += 10 * scale;
  }
  pdf.text(
    `State Code: ${doc.party.stateCode}    GSTIN: ${doc.party.gstin || 'UNREGISTERED'}    DL No.: ${doc.party.dlNo || '-'}`,
    margin + 8,
    pY,
    { width: pageW - 16 }
  );
  pY += 12 * scale;
  pdf.rect(margin, partyTop, pageW, pY - partyTop).stroke();

  // Item Table
  y = pY;
  const colWidths = [
    pageW * 0.34, // PARTICULARS
    pageW * 0.07, // PACK
    pageW * 0.08, // QTY
    pageW * 0.09, // RATE
    pageW * 0.13, // AMOUNT
    pageW * 0.09, // DISC
    pageW * 0.10, // MRP
    pageW * 0.10, // INV RATE
  ];
  const headers = ['PARTICULARS', 'PACK', 'QTY', 'RATE', 'AMOUNT', 'DISC', 'MRP', 'INV RATE'];
  const headerH = 18 * scale;

  pdf.rect(margin, y, pageW, headerH).fillAndStroke('#f3f4f6', '#000000');
  pdf.fillColor('#000000').font('Helvetica-Bold').fontSize(fSmall);

  let cx = margin;
  headers.forEach((h, i) => {
    pdf.text(h, cx + 3, y + 5 * scale, {
      width: colWidths[i] - 6,
      align: i === 0 ? 'left' : 'right',
    });
    cx += colWidths[i];
  });

  y += headerH;
  const rowH = 15 * scale;
  pdf.font('Helvetica').fontSize(fSmall);

  for (const item of doc.items) {
    const discDisplay =
      item.discAmountPaise > 0
        ? paiseToRupeesStr(item.discAmountPaise)
        : item.discPctBps > 0
          ? `${(item.discPctBps / 100).toFixed(1)}%`
          : '0.00';

    const vals = [
      item.particulars,
      item.pack || '-',
      formatQtyMilli(item.qtyMilli),
      paiseToRupeesStr(item.ratePaise),
      paiseToRupeesStr(item.grossAmountPaise),
      discDisplay,
      paiseToRupeesStr(item.mrpPaise),
      paiseToRupeesStr(item.invRatePaise),
    ];

    cx = margin;
    vals.forEach((val, i) => {
      pdf.text(val, cx + 3, y + 4 * scale, {
        width: colWidths[i] - 6,
        align: i === 0 ? 'left' : 'right',
        ellipsis: true,
      });
      cx += colWidths[i];
    });
    y += rowH;
  }

  // Ensure minimum table body height for clean Challan proportions
  const minTableBottom = partyTop + (size === 'A5' ? 210 : 320);
  const tableBottom = Math.max(y + 10 * scale, minTableBottom);
  pdf.rect(margin, pY + headerH, pageW, tableBottom - (pY + headerH)).stroke();

  // Vertical column dividers
  cx = margin;
  for (let i = 0; i < colWidths.length - 1; i++) {
    cx += colWidths[i];
    pdf.moveTo(cx, pY).lineTo(cx, tableBottom).stroke();
  }

  // Summary strip: SUB TOTAL | DISCOUNT | SGST | CGST | IGST | ROUND OFF | NET TOTAL
  y = tableBottom;
  const sumCols = [
    { label: 'SUB TOTAL', val: paiseToRupeesStr(doc.subTotalPaise) },
    { label: 'DISCOUNT', val: paiseToRupeesStr(doc.totalDiscountPaise) },
    { label: 'SGST', val: paiseToRupeesStr(doc.sgstTotalPaise) },
    { label: 'CGST', val: paiseToRupeesStr(doc.cgstTotalPaise) },
    { label: 'IGST', val: paiseToRupeesStr(doc.igstTotalPaise) },
    { label: 'ROUND OFF', val: paiseToRupeesStr(doc.roundOffPaise) },
    { label: 'NET TOTAL', val: paiseToRupeesStr(doc.netTotalPaise) },
  ];
  const sumW = pageW / sumCols.length;
  const sumH = 28 * scale;
  pdf.rect(margin, y, pageW, sumH).stroke();
  sumCols.forEach((sc, idx) => {
    const sx = margin + idx * sumW;
    if (idx > 0) pdf.moveTo(sx, y).lineTo(sx, y + sumH).stroke();
    pdf
      .font('Helvetica-Bold')
      .fontSize(fSmall * 0.9)
      .text(sc.label, sx + 2, y + 4 * scale, { width: sumW - 4, align: 'right' });
    pdf
      .font(idx === sumCols.length - 1 ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(fReg)
      .text(sc.val, sx + 2, y + 15 * scale, { width: sumW - 4, align: 'right' });
  });

  // Amount in words + Items count + Signature
  y += sumH;
  const bottomH = 66 * scale;
  pdf.rect(margin, y, pageW, bottomH).stroke();
  pdf
    .font('Helvetica-Bold')
    .fontSize(fReg)
    .text(doc.amountInWords, margin + 8, y + 7 * scale, { width: pageW - 16 });
  pdf
    .font('Helvetica')
    .fontSize(fSmall)
    .text(`Items: ${doc.items.length}`, margin + 8, y + 24 * scale);

  pdf
    .font('Helvetica-Bold')
    .fontSize(fReg)
    .text(`For ${doc.seller.shopName.toUpperCase()}`, margin + pageW * 0.55, y + 24 * scale, {
      width: pageW * 0.45 - 8,
      align: 'right',
    });

  pdf
    .font('Helvetica')
    .fontSize(fSmall)
    .text(
      `All disputes subject to ${doc.seller.jurisdiction.toUpperCase()} Jurisdiction only`,
      margin + 8,
      y + 48 * scale,
      { width: pageW * 0.6 }
    );
  pdf
    .font('Helvetica')
    .fontSize(fSmall)
    .text('Authorised Signatory', margin + pageW * 0.6, y + 48 * scale, {
      width: pageW * 0.4 - 8,
      align: 'right',
    });

  if (doc.status === 'CANCELLED') {
    pdf
      .save()
      .rotate(-25, { origin: [margin + pageW / 2, margin + 220] })
      .font('Helvetica-Bold')
      .fontSize(42 * scale)
      .fillColor('#dc2626', 0.25)
      .text('CANCELLED', margin + 60, margin + 200)
      .restore();
  }
}
