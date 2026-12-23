// File: backend/utils/parseWorker.js
// Worker-thread entry point for PDF parsing.
// Runs the SAME parser classes as the main thread — parsing logic is
// identical, it just executes off the main event loop so uploads don't
// freeze API responses.
const { parentPort } = require('worker_threads');

parentPort.on('message', async (job) => {
  const { id, kind, mode, buffer, fileName, filePath } = job;
  try {
    let result;

    if (kind === 'rosReceipt') {
      // rosReceiptParser exports plain functions (V1-compatible API)
      const { parseRosReceiptPDF, parseRosReceiptPDFFromBuffer } = require('./rosReceiptParser');
      result = mode === 'file'
        ? await parseRosReceiptPDF(filePath)
        : await parseRosReceiptPDFFromBuffer(buffer);
    } else {
      const Parser = kind === 'creditNote'
        ? require('./creditNoteParser')
        : require('./invoiceParser');
      const parser = new Parser();
      result = mode === 'file'
        ? await parser.parseFromFile(filePath)
        : await parser.parseFromBuffer(buffer, fileName || 'document.pdf');
    }

    parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String((err && err.stack) || err) });
  }
});
