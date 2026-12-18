const fs = require('fs');
const path = require('path');

const resolveReceiptPath = (fileUrl) => {
  const filename = path.basename(fileUrl || '');
  const possiblePaths = [
    fileUrl,
    path.join(__dirname, '../../public/uploads', filename),
    path.join('/tmp', filename),
    path.join(__dirname, '../../../sample_receipts', filename),
    path.join(__dirname, '../../../', filename)
  ];

  for (const p of possiblePaths) {
    if (typeof p === 'string' && p.trim() && fs.existsSync(p) && fs.statSync(p).isFile()) {
      return p;
    }
  }
  return null;
};

const extractTextFromPdf = async (filePath) => {
  const buffer = await fs.promises.readFile(filePath);
  try {
    const pdfModule = require('pdf-parse');
    if (pdfModule && typeof pdfModule.PDFParse === 'function') {
      const parser = new pdfModule.PDFParse({ data: buffer });
      try {
        const result = await parser.getText();
        if (result && result.text && result.text.trim().length > 0) {
          return result.text;
        }
      } finally {
        if (typeof parser.destroy === 'function') await parser.destroy();
      }
    } else {
      const parseFn = typeof pdfModule === 'function' ? pdfModule : pdfModule.default;
      if (typeof parseFn === 'function') {
        const parsed = await parseFn(buffer);
        if (parsed && parsed.text && parsed.text.trim().length > 0) {
          return parsed.text;
        }
      }
    }
  } catch (err) {
    console.warn(`[OCR] pdf-parse failed for ${filePath}: ${err.message}`);
  }

  // Fallback for uncompressed simple PDFs
  const rawContent = buffer.toString('utf8');
  const textBlocks = [];
  const pdfRegex = /\(([^)]+)\)\s*Tj/g;
  let match;
  while ((match = pdfRegex.exec(rawContent)) !== null) {
    textBlocks.push(match[1]);
  }
  return textBlocks.join('\n');
};

const extractTextFromImage = async (filePath) => {
  try {
    const { createWorker } = require('tesseract.js');
    const worker = await createWorker('eng');
    try {
      const { data: { text } } = await worker.recognize(filePath);
      return text || '';
    } finally {
      await worker.terminate();
    }
  } catch (err) {
    console.warn(`[OCR] tesseract.js failed for ${filePath}: ${err.message}`);
    return '';
  }
};

const extractCurrency = (text) => {
  if (/₹|\bINR\b|\bRs\.?/i.test(text)) return 'INR';
  if (/€|\bEUR\b/i.test(text)) return 'EUR';
  if (/£|\bGBP\b/i.test(text)) return 'GBP';
  return 'USD';
};

const parseAmountValue = (raw) => {
  if (!raw) return 0;
  const cleaned = raw.replace(/,/g, '').trim();
  const val = parseFloat(cleaned);
  return Number.isFinite(val) ? val : 0;
};

const extractAmount = (text) => {
  const priorityPatterns = [
    /(?:GRAND\s*TOTAL|TOTAL\s*AMOUNT|AMOUNT\s*PAID|TOTAL\s*PAID|NET\s*TOTAL|BALANCE\s*DUE|AMOUNT\s*DUE)\s*[:\-]?\s*(?:USD|INR|EUR|GBP|Rs\.?|[\$₹€£])?\s*([\d,]+(?:\.\d{1,2})?)/gi,
    /(?:^|\n)\s*TOTAL\s*[:\-]?\s*(?:USD|INR|EUR|GBP|Rs\.?|[\$₹€£])?\s*([\d,]+(?:\.\d{1,2})?)/gim,
    /(?:Subtotal|Amount)\s*[:\-]?\s*(?:USD|INR|EUR|GBP|Rs\.?|[\$₹€£])?\s*([\d,]+(?:\.\d{1,2})?)/gi
  ];

  for (const pattern of priorityPatterns) {
    let best = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const val = parseAmountValue(match[1]);
      if (val > best) best = val;
    }
    if (best > 0) return best;
  }

  // Fallback: largest currency-formatted number
  const currencyMatches = text.match(/(?:[\$₹€£]|USD|INR|EUR|GBP|Rs\.?)\s*([\d,]+\.\d{2})/gi) || [];
  let maxVal = 0;
  for (const m of currencyMatches) {
    const num = m.match(/([\d,]+\.\d{2})/);
    if (num) {
      const val = parseAmountValue(num[1]);
      if (val > maxVal) maxVal = val;
    }
  }
  return maxVal;
};

const extractDate = (text) => {
  // 1. YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = text.match(/(?:Date(?:\s+of\s+Service)?|Invoice\s+Date|Receipt\s+Date)?\s*[:\-]?\s*\b(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})\b/i);
  if (isoMatch) {
    const d = new Date(`${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}T00:00:00`);
    if (!isNaN(d.getTime())) return d;
  }

  // 2. Named month formats: "Dec 18, 2026" or "18 Dec 2026"
  const monthNames = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
  const namedRegex1 = new RegExp(`\\b(${monthNames})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'i');
  const namedRegex2 = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthNames}),?\\s+(\\d{4})\\b`, 'i');
  const m1 = text.match(namedRegex1);
  if (m1) {
    const d = new Date(`${m1[1]} ${m1[2]}, ${m1[3]}`);
    if (!isNaN(d.getTime())) return d;
  }
  const m2 = text.match(namedRegex2);
  if (m2) {
    const d = new Date(`${m2[2]} ${m2[1]}, ${m2[3]}`);
    if (!isNaN(d.getTime())) return d;
  }

  // 3. DD/MM/YYYY or MM/DD/YYYY (preferring MM/DD/YYYY unless first > 12)
  const slashMatch = text.match(/\b(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})\b/);
  if (slashMatch) {
    const p1 = parseInt(slashMatch[1], 10);
    const p2 = parseInt(slashMatch[2], 10);
    const year = slashMatch[3];
    const month = p1 > 12 ? p2 : p1;
    const day = p1 > 12 ? p1 : p2;
    const d = new Date(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00`);
    if (!isNaN(d.getTime())) return d;
  }

  return null;
};

const extractMerchantName = (text) => {
  const labeledMatch =
    text.match(/(?:Merchant|Vendor|Store|Company|Billed\s+By|Sold\s+By|Supplier)(?:\s+Name)?\s*[:\-]\s*([^\n\r]+)/i) ||
    text.match(/^From\s*[:\-]\s*([^\n\r]+)/im);
  if (labeledMatch && labeledMatch[1].trim().length > 1) {
    return labeledMatch[1].trim();
  }

  const skipPattern = /^(invoice|tax\s*invoice|receipt|bill|date|total|subtotal|amount|order|page|tel|phone|www\.|http)/i;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 3);
  for (const line of lines.slice(0, 6)) {
    if (!skipPattern.test(line) && !/^\d+[\d\s\-\/.,:]*$/.test(line)) {
      return line.slice(0, 80);
    }
  }
  return '';
};

const extractCategory = (text, merchantName) => {
  const cMatch = text.match(/Category\s*[:\-]\s*([^\n\r]+)/i);
  const source = `${cMatch ? cMatch[1] : ''} ${merchantName} ${text}`.toLowerCase();

  if (/\b(food|beverage|restaurant|cafe|coffee|starbucks|mcdonald|chipotle|sweetgreen|uber\s*eats|dining|lunch|dinner|breakfast)\b/.test(source)) {
    return 'Food';
  }
  if (/\b(travel|transportation|uber|lyft|airline|flight|delta|united|amtrak|train|taxi|cab|metro|bus)\b/.test(source)) {
    return 'Travel';
  }
  if (/\b(accommodation|lodging|hotel|hilton|marriott|airbnb|sheraton|hyatt|resort|inn)\b/.test(source)) {
    return 'Accommodation';
  }
  if (/\b(fuel|gas|petrol|diesel|shell|chevron|exxon|bp|speedway)\b/.test(source)) {
    return 'Fuel';
  }
  if (/\b(office|supplies|staples|office\s*depot|stationery|paper|printer|amazon\s*business)\b/.test(source)) {
    return 'Office Supplies';
  }
  if (/\b(training|course|udemy|coursera|pluralsight|workshop|conference|seminar)\b/.test(source)) {
    return 'Training';
  }
  return '';
};

const parseReceipt = async (fileUrl) => {
  const resolvedPath = resolveReceiptPath(fileUrl);
  const ext = resolvedPath ? path.extname(resolvedPath).toLowerCase() : path.extname(fileUrl || '').toLowerCase();

  let extractedText = '';
  if (resolvedPath) {
    if (ext === '.pdf') {
      extractedText = await extractTextFromPdf(resolvedPath);
    } else if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
      extractedText = await extractTextFromImage(resolvedPath);
    } else {
      try {
        extractedText = await fs.promises.readFile(resolvedPath, 'utf8');
      } catch (err) {
        extractedText = '';
      }
    }
  }

  const normalizedText = (extractedText || '').replace(/\r\n/g, '\n').trim();
  const merchantName = normalizedText ? extractMerchantName(normalizedText) : '';
  const amount = normalizedText ? extractAmount(normalizedText) : 0;
  const date = normalizedText ? extractDate(normalizedText) : null;
  const category = normalizedText ? extractCategory(normalizedText, merchantName) : '';
  const currency = normalizedText ? extractCurrency(normalizedText) : 'USD';

  const finalDate = date && !isNaN(date.getTime()) ? date : new Date();

  return {
    amount,
    currency,
    merchantName: merchantName || 'Unknown Merchant',
    date: finalDate,
    category: category || 'Office Supplies',
    rawText: normalizedText || `No readable text extracted from ${path.basename(fileUrl || 'receipt')}`
  };
};

module.exports = {
  parseReceipt
};
