const multer = require('multer');
const path = require('path');
const fs = require('fs');

const uploadDir = path.resolve(__dirname, '../../public/uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'application/pdf',
]);

const ALLOWED_EXTENSIONS = new Set(['.jpeg', '.jpg', '.png', '.pdf']);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.bin';
    cb(null, `${file.fieldname}-${uniqueSuffix}${safeExt}`);
  },
});

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const isMimeValid = ALLOWED_MIME_TYPES.has(file.mimetype.toLowerCase());
  const isExtValid = ALLOWED_EXTENSIONS.has(ext);

  if (isMimeValid && isExtValid) return cb(null, true);
  cb(new Error('Only JPEG, JPG, PNG, and PDF files are allowed'));
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
});

async function extractPdfFields(filePath, patterns = {}) {
  const buffer = await fs.promises.readFile(filePath);
  const pdfModule = require('pdf-parse');

  let text = '';
  let pages = null;

  // Support both v2 class API (PDFParse) and legacy function export
  if (pdfModule && typeof pdfModule.PDFParse === 'function') {
    const parser = new pdfModule.PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      text = result.text || '';
      pages = result.total ?? null;
    } finally {
      if (typeof parser.destroy === 'function') await parser.destroy();
    }
  } else {
    const parseFn = typeof pdfModule === 'function' ? pdfModule : pdfModule.default;
    const parsed = await parseFn(buffer);
    text = parsed.text || '';
    pages = parsed.numpages ?? null;
  }

  const normalizedText = text.replace(/\r\n/g, '\n').trim();
  const fields = {};

  for (const [key, regex] of Object.entries(patterns)) {
    const match = normalizedText.match(regex);
    fields[key] = match ? (match[1] ?? match[0]).trim() : null;
  }

  return { pages, fields, text: normalizedText };
}

function createUploadHandler(patterns = {}) {
  return async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      let extracted = null;
      if (req.file.mimetype === 'application/pdf') {
        extracted = await extractPdfFields(req.file.path, patterns);
      }

      return res.json({
        file: {
          filename: req.file.filename,
          path: req.file.path,
          size: req.file.size,
        },
        extracted,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  };
}

module.exports = {
  upload,
  extractPdfFields,
  createUploadHandler,
};
