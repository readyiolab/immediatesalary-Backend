const fs = require('fs');
const path = require('path');
const { PDFDocument } = require('pdf-lib');
const { generatePdfFromHtml } = require('../services/infra/pdfService');
const { renderLegalDemandNotice } = require('./legalDemandNoticeTemplate');

const PAGE_MARGINS = {
  top: '41mm',
  right: '12mm',
  bottom: '28mm',
  left: '12mm',
};
const LETTERHEAD_PATH = path.join(__dirname, 'assets', 'legal-notice-letterhead.png');
const FOOTER_PATH = path.join(__dirname, 'assets', 'legal-notice-footer.png');
const BRANDING_INSET_MM = 4;
const POINTS_PER_MM = 72 / 25.4;

/** Module-level asset cache — avoid re-reading PNGs from disk on every PDF. */
let brandingAssetsPromise = null;

function millimetresToPoints(value) {
  return value * POINTS_PER_MM;
}

function loadBrandingAssets() {
  if (!brandingAssetsPromise) {
    brandingAssetsPromise = Promise.all([
      fs.promises.readFile(LETTERHEAD_PATH),
      fs.promises.readFile(FOOTER_PATH),
    ]).catch((err) => {
      brandingAssetsPromise = null;
      throw err;
    });
  }
  return brandingAssetsPromise;
}

async function generateLegalNoticePdf(snapshot) {
  const bodyPdf = await generatePdfFromHtml(renderLegalDemandNotice(snapshot), {
    pageMargins: PAGE_MARGINS,
  });
  const pdf = await PDFDocument.load(bodyPdf);
  const [letterheadBytes, footerBytes] = await loadBrandingAssets();
  const [letterhead, footer] = await Promise.all([
    pdf.embedPng(letterheadBytes),
    pdf.embedPng(footerBytes),
  ]);

  for (const page of pdf.getPages()) {
    const { width: pageWidth, height: pageHeight } = page.getSize();
    const inset = millimetresToPoints(BRANDING_INSET_MM);
    const horizontalMargin = millimetresToPoints(12);
    const imageWidth = pageWidth - horizontalMargin * 2;
    const letterheadHeight = (imageWidth * letterhead.height) / letterhead.width;
    const footerHeight = (imageWidth * footer.height) / footer.width;

    page.drawImage(letterhead, {
      x: horizontalMargin,
      y: pageHeight - inset - letterheadHeight,
      width: imageWidth,
      height: letterheadHeight,
    });
    page.drawImage(footer, {
      x: horizontalMargin,
      y: inset,
      width: imageWidth,
      height: footerHeight,
    });
  }

  return Buffer.from(await pdf.save());
}

module.exports = { generateLegalNoticePdf };
