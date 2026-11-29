const reconciliationService = require('../services/finance/reconciliationService');

exports.reconcileStatement = async (req, res) => {
    try {
        if (!req.file || !req.file.buffer?.length) {
            return res.status(400).json({ status: 0, message: 'No file uploaded' });
        }

        const result = await reconciliationService.createAndProcessUpload(req.file, req.user.id);

        return res.status(200).json({
            status: 1,
            data: result,
        });
    } catch (error) {
        console.error('Reconciliation Error:', error);

        if (error.code === 'EMPTY_SHEET') {
            return res.status(400).json({ status: 0, message: error.message });
        }
        if (error.code === 'TOO_MANY_ROWS') {
            return res.status(400).json({ status: 0, message: error.message });
        }
        if (error.code === 'INVALID_COLUMNS') {
            return res.status(400).json({
                status: 0,
                message: error.message,
                headers: error.headers,
            });
        }

        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

exports.getReconciliationBatch = async (req, res) => {
    try {
        const batchId = parseInt(req.params.batchId, 10);
        if (!batchId) {
            return res.status(400).json({ status: 0, message: 'Invalid batch ID' });
        }

        const data = await reconciliationService.getBatchStatus(batchId, req.user.id, {
            page: req.query.page,
            limit: req.query.limit,
        });

        return res.status(200).json({ status: 1, data });
    } catch (error) {
        if (error.code === 'NOT_FOUND') {
            return res.status(404).json({ status: 0, message: error.message });
        }
        console.error('Get reconciliation batch error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

exports.listReconciliationBatches = async (req, res) => {
    try {
        const limit = Math.min(50, parseInt(req.query.limit, 10) || 20);
        const batches = await reconciliationService.listBatches(req.user.id, limit);
        return res.status(200).json({ status: 1, data: batches });
    } catch (error) {
        console.error('List reconciliation batches error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};

exports.commitReconciliation = async (req, res) => {
    try {
        const { matchIds, batchId } = req.body;
        const adminId = req.user.id;

        if (!matchIds || !Array.isArray(matchIds) || matchIds.length === 0) {
            return res.status(400).json({ status: 0, message: 'No matches selected for commit' });
        }

        const parsedBatchId = batchId ? parseInt(batchId, 10) : null;
        const results = await reconciliationService.commitReconciliationMatches(
            adminId,
            matchIds,
            parsedBatchId
        );

        return res.status(200).json({
            status: 1,
            message: `Batch processed: ${results.success} succeeded, ${results.failed} failed.`,
            data: results,
        });
    } catch (error) {
        console.error('Commit Reconciliation Error:', error);
        return res.status(500).json({ status: 0, message: 'Internal Server Error' });
    }
};
