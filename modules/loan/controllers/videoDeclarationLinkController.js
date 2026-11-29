const videoDeclarationLinkService = require('../services/application/videoDeclarationLinkService');

function sendError(res, err, fallback = 'Request failed') {
  const status = err.statusCode || 500;
  return res.status(status).json({
    status: 0,
    message: err.message || fallback,
    code: err.code || undefined,
  });
}

exports.createLink = async (req, res) => {
  try {
    const applicationId = parseInt(req.params.applicationId, 10);
    if (!applicationId) {
      return res.status(400).json({ status: 0, message: 'Invalid application id' });
    }
    const data = await videoDeclarationLinkService.createVideoDeclarationLink(
      applicationId,
      req.user?.id,
      { ttlHours: req.body?.ttlHours }
    );
    return res.json({ status: 1, message: 'Video declaration link created', data });
  } catch (err) {
    return sendError(res, err, 'Failed to create video declaration link');
  }
};

exports.getPublic = async (req, res) => {
  try {
    const data = await videoDeclarationLinkService.getPublicVideoLink(req.params.token);
    return res.json({ status: 1, message: 'Video declaration link', data });
  } catch (err) {
    return sendError(res, err, 'Invalid video declaration link');
  }
};

exports.uploadPublic = async (req, res) => {
  try {
    const data = await videoDeclarationLinkService.uploadPublicVideo(req.params.token, req.file);
    return res.json({ status: 1, message: 'Video uploaded', data });
  } catch (err) {
    return sendError(res, err, 'Video upload failed');
  }
};

exports.submitPublic = async (req, res) => {
  try {
    const videoUrl = req.body?.videoUrl || req.body?.video_url;
    const data = await videoDeclarationLinkService.submitPublicVideo(req.params.token, videoUrl);
    return res.json({ status: 1, message: data.message || 'Submitted', data });
  } catch (err) {
    return sendError(res, err, 'Video submission failed');
  }
};
