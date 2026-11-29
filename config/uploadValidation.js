const { ALLOWED_CATEGORIES } = require('../services/infra/s3Service');

const IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png'];
const DOCUMENT_TYPES = ['application/pdf', ...IMAGE_TYPES];

/** Common phone / gallery / MPEG containers for video declarations. */
const VIDEO_EXT_MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.qt': 'video/quicktime',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.mpe': 'video/mpeg',
  '.m1v': 'video/mpeg',
  '.m2v': 'video/mpeg',
  '.mp2': 'video/mpeg',
  '.mpv': 'video/mpeg',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.3gp': 'video/3gpp',
  '.3gpp': 'video/3gpp',
  '.3g2': 'video/3gpp2',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.wmv': 'video/x-ms-wmv',
  '.asf': 'video/x-ms-asf',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.flv': 'video/x-flv',
};

const VIDEO_TYPES = [
  ...new Set([
    ...Object.values(VIDEO_EXT_MIME),
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'video/mpeg',
    'video/mpg',
    'video/mp2t',
    'video/x-mpeg',
    'video/x-mpeq2a',
    'video/3gpp',
    'video/3gpp2',
    'video/x-msvideo',
    'video/avi',
    'video/x-matroska',
    'video/x-ms-wmv',
    'video/x-ms-asf',
    'video/ogg',
    'video/x-m4v',
    'video/x-flv',
    'application/mp4',
  ]),
];

/** Audio + common phone/call recording containers (MPEG, MOV, MKV, etc.). */
const AUDIO_EXT_MIME = {
  '.mp3': 'audio/mpeg',
  '.mp2': 'audio/mpeg',
  '.mpga': 'audio/mpeg',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.mpe': 'video/mpeg',
  '.m1v': 'video/mpeg',
  '.m2v': 'video/mpeg',
  '.mpv': 'video/mpeg',
  '.m4a': 'audio/mp4',
  '.m4b': 'audio/mp4',
  '.m4v': 'video/x-m4v',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.amr': 'audio/amr',
  '.3gp': 'audio/3gpp',
  '.3gpp': 'audio/3gpp',
  '.3g2': 'video/3gpp2',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.ogv': 'video/ogg',
  '.flac': 'audio/flac',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.caf': 'audio/x-caf',
  '.webm': 'audio/webm',
  '.weba': 'audio/webm',
  '.au': 'audio/basic',
  '.snd': 'audio/basic',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.gsm': 'audio/gsm',
  '.mp4': 'audio/mp4',
  '.mov': 'video/quicktime',
  '.qt': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.wmv': 'video/x-ms-wmv',
  '.asf': 'video/x-ms-asf',
  '.flv': 'video/x-flv',
};

const AUDIO_TYPES = [
  ...new Set([
    ...Object.values(AUDIO_EXT_MIME),
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/x-m4a',
    'audio/x-aac',
    'audio/aac',
    'audio/wav',
    'audio/wave',
    'audio/x-wav',
    'audio/vnd.wave',
    'audio/amr',
    'audio/amr-wb',
    'audio/3gpp',
    'audio/3gpp2',
    'audio/ogg',
    'audio/opus',
    'audio/flac',
    'audio/x-flac',
    'audio/webm',
    'audio/x-ms-wma',
    'audio/aiff',
    'audio/x-aiff',
    'audio/x-caf',
    'audio/basic',
    'audio/midi',
    'audio/x-midi',
    'audio/gsm',
    'audio/vnd.dlna.adts',
    'application/ogg',
    'application/mp4',
    'video/3gpp',
    'video/3gpp2',
    'video/mp4',
    'video/mpeg',
    'video/mpg',
    'video/x-mpeg',
    'video/quicktime',
    'video/x-m4v',
    'video/x-matroska',
    'video/x-msvideo',
    'video/avi',
    'video/mp2t',
    'video/x-ms-wmv',
    'video/x-ms-asf',
    'video/ogg',
    'video/webm',
    'video/x-flv',
  ]),
];

const AUDIO_EXT_RE = new RegExp(
  `\\.(${Object.keys(AUDIO_EXT_MIME)
    .map((ext) => ext.slice(1))
    .join('|')})$`,
  'i'
);

const CATEGORY_RULES = {
  selfies: { mimes: IMAGE_TYPES, maxBytes: 10 * 1024 * 1024 },
  documents: { mimes: DOCUMENT_TYPES, maxBytes: 10 * 1024 * 1024 },
  'bank-statements': { mimes: ['application/pdf'], maxBytes: 15 * 1024 * 1024 },
  'residence-proofs': { mimes: DOCUMENT_TYPES, maxBytes: 10 * 1024 * 1024 },
  'esign-documents': { mimes: ['application/pdf'], maxBytes: 10 * 1024 * 1024 },
  repayments: { mimes: DOCUMENT_TYPES, maxBytes: 10 * 1024 * 1024 },
  'video-declarations': { mimes: VIDEO_TYPES, maxBytes: 100 * 1024 * 1024 },
  'salary-slips': { mimes: DOCUMENT_TYPES, maxBytes: 10 * 1024 * 1024 },
  'ekyc-photos': { mimes: IMAGE_TYPES, maxBytes: 10 * 1024 * 1024 },
  'digilocker-docs': { mimes: DOCUMENT_TYPES, maxBytes: 15 * 1024 * 1024 },
  'signed-agreements': { mimes: ['application/pdf'], maxBytes: 10 * 1024 * 1024 },
  'call-recordings': { mimes: AUDIO_TYPES, maxBytes: 20 * 1024 * 1024, allowAnyAudio: true },
};

const {
  getCategoryAcl,
  getCategoryVisibility,
  CATEGORY_VISIBILITY,
} = require('./storagePolicy');

function validateMagicBytes(buffer, mimetype) {
  if (!buffer || buffer.length === 0) return true;

  const hex = buffer.toString('hex', 0, 8).toLowerCase();

  if (mimetype === 'application/pdf') {
    if (!hex.startsWith('25504446')) {
      throw new Error('File content verification failed: Not a valid PDF document');
    }
  } else if (mimetype === 'image/png') {
    if (!hex.startsWith('89504e47')) {
      throw new Error('File content verification failed: Not a valid PNG image');
    }
  } else if (mimetype === 'image/jpeg' || mimetype === 'image/jpg') {
    if (!hex.startsWith('ffd8ff')) {
      throw new Error('File content verification failed: Not a valid JPEG image');
    }
  } else if (mimetype === 'video/mp4' || mimetype === 'application/mp4') {
    // MP4/MOV ISO BMFF: 'ftyp' at bytes 4–7 — do NOT accept WebM here (was mislabeling uploads).
    const isFtyp = hex.length >= 16 && hex.slice(8, 16) === '66747970';
    if (!isFtyp) {
      throw new Error('File content verification failed: Not a valid MP4 video');
    }
  } else if (mimetype === 'video/webm') {
    const isWebm = hex.startsWith('1a45dfa3');
    if (!isWebm) {
      throw new Error('File content verification failed: Not a valid WebM video');
    }
  } else if (mimetype === 'video/quicktime') {
    const isFtyp = hex.length >= 16 && hex.slice(8, 16) === '66747970';
    const isMoov = hex.length >= 16 && hex.slice(8, 16) === '6d6f6f76';
    if (!isFtyp && !isMoov) {
      throw new Error('File content verification failed: Not a valid MOV video');
    }
  } else if (mimetype === 'audio/mpeg' || mimetype === 'audio/mp3') {
    const isId3 = hex.startsWith('494433');
    const isFrame = hex.startsWith('fffb') || hex.startsWith('fff3') || hex.startsWith('fff2') || hex.startsWith('ffe3');
    if (!isId3 && !isFrame) {
      throw new Error('File content verification failed: Not a valid MP3 recording');
    }
  } else if (mimetype === 'audio/wav' || mimetype === 'audio/wave' || mimetype === 'audio/x-wav') {
    if (!hex.startsWith('52494646')) {
      throw new Error('File content verification failed: Not a valid WAV recording');
    }
  } else if (
    mimetype === 'audio/mp4' ||
    mimetype === 'audio/x-m4a' ||
    mimetype === 'audio/aac' ||
    mimetype === 'audio/vnd.dlna.adts' ||
    mimetype === 'audio/3gpp' ||
    mimetype === 'video/3gpp'
  ) {
    // MP4/M4A: ftyp box; ADTS AAC (WhatsApp .aac): 0xFFF sync; AMR: #!AMR
    const isFtyp = hex.length >= 16 && hex.slice(8, 16) === '66747970';
    const isAdts = hex.startsWith('fff');
    const isAmr = hex.startsWith('2321414d');
    if (!isFtyp && !isAdts && !isAmr) {
      throw new Error('File content verification failed: Not a valid audio recording');
    }
  } else if (mimetype === 'audio/webm') {
    if (!hex.startsWith('1a45dfa3')) {
      throw new Error('File content verification failed: Not a valid audio recording');
    }
  } else if (mimetype === 'audio/amr') {
    if (!hex.startsWith('2321414d')) {
      throw new Error('File content verification failed: Not a valid AMR recording');
    }
  }
  return true;
}

/** Real image type from file signature — browsers/cameras often mislabel JPEG vs PNG. */
function sniffImageMime(buffer) {
  if (!buffer || buffer.length < 4) return null;
  const hex = buffer.toString('hex', 0, 4).toLowerCase();
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex === '89504e47') return 'image/png';
  return null;
}

/** Real video type from file signature — mobile browsers/MediaRecorder often label WebM/MP4 as text/plain or octet-stream. */
function sniffVideoMime(buffer) {
  if (!buffer || buffer.length < 8) return null;
  const hex = buffer.toString('hex', 0, 16).toLowerCase();
  // WebM container starts with 0x1A45DFA3
  if (hex.startsWith('1a45dfa3')) return 'video/webm';
  // MP4 / MOV container: 'ftyp' at bytes 4-7
  if (hex.length >= 16 && hex.slice(8, 16) === '66747970') return 'video/mp4';
  // QuickTime MOV: 'moov', 'mdat', 'wide'
  if (hex.length >= 16 && (hex.slice(8, 16) === '6d6f6f76' || hex.slice(8, 16) === '6d646174' || hex.slice(8, 16) === '77696465')) {
    return 'video/quicktime';
  }
  return null;
}

function resolveVideoMime(file) {
  const mime = String(file?.mimetype || '').split(';')[0].trim().toLowerCase();
  if (VIDEO_TYPES.includes(mime)) return mime;
  const sniffed = sniffVideoMime(file?.buffer);
  if (sniffed) return sniffed;
  const name = String(file?.originalname || file?.name || '').toLowerCase();
  const ext = name.match(/\.[a-z0-9]+$/)?.[0];
  if (ext && VIDEO_EXT_MIME[ext]) return VIDEO_EXT_MIME[ext];
  if (name.includes('video_declaration') || name.includes('video')) return 'video/webm';
  return mime;
}

function resolveAudioMime(fileName, mimetype) {
  const mime = String(mimetype || '').toLowerCase().trim();
  if (mime.startsWith('audio/') && mime !== 'audio/unknown') return mime;
  if (AUDIO_TYPES.includes(mime)) return mime;
  const ext = String(fileName || '').toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  if (ext && AUDIO_EXT_MIME[ext]) return AUDIO_EXT_MIME[ext];
  if (mime === 'application/ogg') return 'audio/ogg';
  return mime || '';
}

function isAllowedCallRecording(file) {
  const name = file?.originalname || file?.name || '';
  const mime = String(file?.mimetype || file?.type || '').toLowerCase();
  if (mime.startsWith('audio/')) return true;
  if (AUDIO_TYPES.includes(mime)) return true;
  if (AUDIO_EXT_RE.test(name)) return true;
  if (mime === 'application/octet-stream' && AUDIO_EXT_RE.test(name)) return true;
  return false;
}

function normalizeUploadCategoryAlias(category) {
  const raw = String(category || '').trim();
  if (raw === 'video_declarations' || raw === 'video_declaration') {
    return 'video-declarations';
  }
  return raw;
}

function assertAllowedCategory(category) {
  const normalized = normalizeUploadCategoryAlias(category);
  if (!ALLOWED_CATEGORIES.includes(normalized)) {
    throw new Error(`Invalid upload category: ${category}`);
  }
  return normalized;
}

function validateUploadFile(category, file) {
  const normalized = assertAllowedCategory(category);
  const rules = CATEGORY_RULES[normalized];
  if (!rules) {
    throw new Error(`No validation rules for category: ${category}`);
  }
  if (!file) {
    throw new Error('File is required');
  }
  if (file.size > rules.maxBytes) {
    throw new Error(`File exceeds maximum size for ${normalized}`);
  }
  let mime = (file.mimetype || '').split(';')[0].trim().toLowerCase();
  if (IMAGE_TYPES.includes(mime) && file.buffer) {
    const sniffed = sniffImageMime(file.buffer);
    if (sniffed && sniffed !== mime && rules.mimes.includes(sniffed)) {
      mime = sniffed;
      file.mimetype = sniffed;
    }
  }

  // Auto-detect and fix video declaration MIME types (e.g. when mobile browser defaults to text/plain or octet-stream)
  if (normalized === 'video-declarations') {
    if (file.buffer) {
      const sniffedVideo = sniffVideoMime(file.buffer);
      if (sniffedVideo) {
        mime = sniffedVideo;
        file.mimetype = sniffedVideo;
      }
    }
    if (!rules.mimes.includes(mime)) {
      const resolved = resolveVideoMime(file);
      if (resolved && rules.mimes.includes(resolved)) {
        mime = resolved;
        file.mimetype = resolved;
      }
    }
  }

  if (rules.allowAnyAudio) {
    if (!isAllowedCallRecording(file)) {
      throw new Error(
        'Please upload a call recording (MP3, MPEG/MPG, M4A, WAV, AMR, 3GP, MP4, MOV, OGG, FLAC, WebM, and similar formats).'
      );
    }
    file.mimetype = resolveAudioMime(file.originalname || file.name, file.mimetype) || mime || 'audio/mpeg';
    // Phone recordings often have misleading MIME types; skip strict magic-byte checks.
    return rules;
  }
  if (normalized === 'video-declarations') {
    const resolved = resolveVideoMime(file);
    if (resolved) {
      mime = resolved;
      file.mimetype = resolved;
    }
  }
  if (!rules.mimes.includes(mime)) {
    throw new Error(`File type ${mime || 'unknown'} is not allowed for ${normalized}`);
  }

  // Verify magic bytes if file buffer is present
  if (file.buffer) {
    validateMagicBytes(file.buffer, mime);
  }

  return rules;
}

module.exports = {
  validateUploadFile,
  validateMagicBytes,
  sniffImageMime,
  sniffVideoMime,
  getCategoryAcl,
  getCategoryVisibility,
  CATEGORY_VISIBILITY,
  CATEGORY_RULES,
  VIDEO_TYPES,
  VIDEO_EXT_MIME,
  resolveVideoMime,
  AUDIO_TYPES,
  AUDIO_EXT_MIME,
  resolveAudioMime,
  isAllowedCallRecording,
};
