const multer = require('multer');
const AppError = require('../utils/AppError');

// Store file in memory so we can parse it with xlsx
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const allowed = [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
    'application/vnd.ms-excel', // .xls
    'text/csv',
    'application/csv',
    'application/octet-stream', // generic binary — check extension below
  ];
  const ext = file.originalname.split('.').pop()?.toLowerCase();
  if (allowed.includes(file.mimetype) || ['xlsx', 'xls', 'csv'].includes(ext)) {
    cb(null, true);
  } else {
    cb(new AppError('Only Excel (.xlsx, .xls) and CSV files are allowed', 400));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB max
});

module.exports = upload;
