const fs = require('fs');
const path = require('path');

describe('Document ZIP Job Service & Controller', () => {
  let documentZipJobService;
  let documentController;

  beforeEach(() => {
    jest.resetModules();
  });

  describe('documentZipJobService logic', () => {
    test('canReadZipJob permits admin or application owner and denies mismatched users', () => {
      documentZipJobService = require('../modules/document/services/documentZipJobService');
      const application = { id: 509, user_id: 101 };

      // Admin access via req.admin
      expect(documentZipJobService.canReadZipJob({}, application, { admin: { id: 1 } })).toBe(true);
      // Admin access via req.user.isAdmin
      expect(documentZipJobService.canReadZipJob({}, application, { user: { id: 1, isAdmin: true } })).toBe(true);
      // Customer owning the application
      expect(documentZipJobService.canReadZipJob({}, application, { user: { userId: 101 } })).toBe(true);
      // Customer NOT owning the application
      expect(documentZipJobService.canReadZipJob({}, application, { user: { userId: 999 } })).toBe(false);
      // Unauthenticated
      expect(documentZipJobService.canReadZipJob({}, application, {})).toBe(false);
    });

    test('jobView maps row properties correctly', () => {
      documentZipJobService = require('../modules/document/services/documentZipJobService');
      const row = {
        id: 54,
        loan_application_id: 509,
        status: 'completed',
        file_name: 'APP-509_documents.zip',
        error_message: null,
        expires_at: '2026-10-27T14:00:00Z',
      };
      const view = documentZipJobService.jobView(row);
      expect(view).toEqual({
        jobId: 54,
        applicationId: 509,
        status: 'completed',
        fileName: 'APP-509_documents.zip',
        error: null,
        expiresAt: '2026-10-27T14:00:00Z',
      });
    });

    test('zipFilePath returns path in uploads/document-zips with numeric id', () => {
      documentZipJobService = require('../modules/document/services/documentZipJobService');
      const p = documentZipJobService.zipFilePath(54);
      expect(p).toMatch(/[\\/]uploads[\\/]document-zips[\\/]54\.zip$/);
    });
  });

  describe('downloadDocumentZipJob delivery headers and error handling', () => {
    test('downloadDocumentZipJob uses res.download and sets non-buffering / no-transform headers', async () => {
      // Mock db and services
      jest.doMock('../config/database', () => ({
        select: jest.fn().mockResolvedValue({ id: 509, user_id: 101 }),
      }));
      jest.doMock('../utils/loan/resolveApplicationRef', () => ({
        resolveApplicationRef: jest.fn().mockResolvedValue(509),
      }));

      const mockFilePath = path.join(__dirname, 'fixtures', 'dummy.zip');
      // Create temporary fixture file if needed
      fs.mkdirSync(path.dirname(mockFilePath), { recursive: true });
      fs.writeFileSync(mockFilePath, 'PK dummy zip content');

      jest.doMock('../modules/document/services/documentZipJobService', () => ({
        getZipJob: jest.fn().mockResolvedValue({
          id: 54,
          loan_application_id: 509,
          status: 'completed',
          file_path: mockFilePath,
          file_name: 'APP-509_documents.zip',
          expires_at: new Date(Date.now() + 60000).toISOString(),
        }),
        canReadZipJob: jest.fn().mockReturnValue(true),
      }));

      const headers = {};
      const res = {
        setHeader: jest.fn((k, v) => { headers[k] = v; }),
        flushHeaders: jest.fn(),
        on: jest.fn(),
        once: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        emit: jest.fn(),
        headersSent: false,
      };

      const req = {
        params: { applicationId: '509', jobId: '54' },
        admin: { id: 1 },
      };

      documentController = require('../modules/document/controllers/documentController');
      await documentController.downloadDocumentZipJob(req, res);

      // Verify headers set for Nginx proxy bypass and CORS expose
      expect(headers['X-Accel-Buffering']).toBe('no');
      expect(headers['Cache-Control']).toBe('private, no-cache, no-transform');
      expect(headers['Content-Type']).toBe('application/zip');
      expect(headers['Content-Disposition']).toBe('attachment; filename="APP-509_documents.zip"');
      expect(headers['Access-Control-Expose-Headers']).toContain('Content-Disposition');
      expect(headers['Access-Control-Expose-Headers']).toContain('Content-Length');
      expect(res.flushHeaders).toHaveBeenCalled();

      // Clean up fixture file
      try { fs.unlinkSync(mockFilePath); } catch (_) {}
    });

    test('downloadDocumentZipJob returns 409 if job is not completed or file missing', async () => {
      jest.doMock('../config/database', () => ({
        select: jest.fn().mockResolvedValue({ id: 509, user_id: 101 }),
      }));
      jest.doMock('../utils/loan/resolveApplicationRef', () => ({
        resolveApplicationRef: jest.fn().mockResolvedValue(509),
      }));
      jest.doMock('../modules/document/services/documentZipJobService', () => ({
        getZipJob: jest.fn().mockResolvedValue({
          id: 54,
          loan_application_id: 509,
          status: 'processing', // Not completed yet
          file_path: null,
        }),
        canReadZipJob: jest.fn().mockReturnValue(true),
      }));

      let statusCode = 200;
      let jsonBody = null;
      const res = {
        setHeader: jest.fn(),
        status: jest.fn((code) => { statusCode = code; return res; }),
        json: jest.fn((body) => { jsonBody = body; return res; }),
        headersSent: false,
      };
      const req = {
        params: { applicationId: '509', jobId: '54' },
        admin: { id: 1 },
      };

      documentController = require('../modules/document/controllers/documentController');
      await documentController.downloadDocumentZipJob(req, res);

      expect(statusCode).toBe(409);
      expect(jsonBody.message).toMatch(/ZIP is not ready/);
    });

    test('downloadDocumentZipJob returns 410 if job has expired', async () => {
      jest.doMock('../config/database', () => ({
        select: jest.fn().mockResolvedValue({ id: 509, user_id: 101 }),
      }));
      jest.doMock('../utils/loan/resolveApplicationRef', () => ({
        resolveApplicationRef: jest.fn().mockResolvedValue(509),
      }));
      jest.doMock('../modules/document/services/documentZipJobService', () => ({
        getZipJob: jest.fn().mockResolvedValue({
          id: 54,
          loan_application_id: 509,
          status: 'completed',
          file_path: 'some/path.zip',
          expires_at: new Date(Date.now() - 10000).toISOString(), // Expired
        }),
        canReadZipJob: jest.fn().mockReturnValue(true),
      }));

      let statusCode = 200;
      let jsonBody = null;
      const res = {
        setHeader: jest.fn(),
        status: jest.fn((code) => { statusCode = code; return res; }),
        json: jest.fn((body) => { jsonBody = body; return res; }),
        headersSent: false,
      };
      const req = {
        params: { applicationId: '509', jobId: '54' },
        admin: { id: 1 },
      };

      documentController = require('../modules/document/controllers/documentController');
      await documentController.downloadDocumentZipJob(req, res);

      expect(statusCode).toBe(410);
      expect(jsonBody.message).toMatch(/expired/);
    });
  });
});
