import { describe, expect, it } from 'vitest';
import {
  PrintableDocumentData,
  buildDotMatrixLines,
  renderChallanPdfBuffer,
  renderDotMatrixEscpBuffer,
} from '../services/print.service';

const sampleDoc: PrintableDocumentData = {
  docType: 'CHALLAN',
  billNo: 'A000696',
  billDate: new Date('2026-12-16T00:00:00Z'),
  billTime: '14:30',
  status: 'CONFIRMED',
  isGst: false,
  gstType: 'NONE',
  seller: {
    shopName: 'SHRI BALAJI',
    addressLine1: 'Sahabganj, Main Market',
    addressLine2: '',
    city: 'GORAKHPUR',
    stateName: 'UTTAR PRADESH',
    stateCode: '09',
    gstin: '09XXXXX0000X1ZX',
    dlNo: 'UP-GKP-20B/21B-0001',
    phone: '',
    jurisdiction: 'GORAKHPUR',
  },
  party: {
    name: 'KASHYAP TRADERS',
    address: 'Golghar, Gorakhpur',
    stateCode: '09',
    gstin: null,
    dlNo: null,
  },
  items: [
    {
      particulars: 'FL SHARP (10*70) 2411',
      pack: '2',
      hsnCode: null,
      qtyMilli: 4822000,
      ratePaise: 260,
      grossAmountPaise: 1253720,
      discPctBps: 0,
      discAmountPaise: 0,
      gstPctBps: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      mrpPaise: 0,
      invRatePaise: 0,
    },
  ],
  subTotalPaise: 1253720,
  totalDiscountPaise: 0,
  sgstTotalPaise: 0,
  cgstTotalPaise: 0,
  igstTotalPaise: 0,
  crDrNotePaise: 0,
  roundOffPaise: -20,
  netTotalPaise: 1253700,
  amountInWords: 'Rs. Twelve Thousand Five Hundred and Thirty Seven only',
};

describe('Print Engine (Dot-Matrix 80-col ESC/P & PDF)', () => {
  it('renders every line strictly at 80 columns or fewer and contains reference elements', () => {
    const lines = buildDotMatrixLines(sampleDoc, 'ORIGINAL');
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(80);
    }
    const text = lines.join('\n');
    expect(text).toContain('SHRI BALAJI');
    expect(text).toContain('CHALLAN');
    expect(text).toContain('A000696');
    expect(text).toContain('State Code: 09');
    expect(text).toContain('FL SHARP (10*70) 2411');
    expect(text).toContain('4822');
    expect(text).toContain('2.60');
    expect(text).toContain('12537.20');
    expect(text).toContain('-0.20');
    expect(text).toContain('12537.00');
    expect(text).toContain('Rs. Twelve Thousand Five Hundred and Thirty Seven only');
    expect(text).toContain('All disputes subject to GORAKHPUR Jurisdiction only');
  });

  it('produces valid ESC/P control byte sequence', () => {
    const buf = renderDotMatrixEscpBuffer(sampleDoc, ['ORIGINAL', 'DUPLICATE']);
    const str = buf.toString('ascii');
    expect(str.startsWith('\x1b@\x1bP\x1b2')).toBe(true);
    expect(str).toContain('ORIGINAL FOR RECIPIENT');
    expect(str).toContain('DUPLICATE FOR TRANSPORTER');
    expect(str).toContain('\x0c');
  });

  it('generates valid A4 and A5 PDF buffers', async () => {
    const a4 = await renderChallanPdfBuffer(sampleDoc, { size: 'A4', copies: ['ORIGINAL'] });
    const a5 = await renderChallanPdfBuffer(sampleDoc, { size: 'A5', copies: ['ORIGINAL', 'DUPLICATE'] });
    expect(a4.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(a5.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(a4.length).toBeGreaterThan(1000);
    expect(a5.length).toBeGreaterThan(1000);
  });
});
