/**
 * Phase 2.8F.5.2 · closed OCR catalogue.
 *
 * Every value here is server-owned: language profiles, engine version, trained
 * data revision, rasterization limits and the page-segmentation mode are never
 * read from a request, a document or a model output. The document child receives
 * a profile *id* from this catalogue, never a raw language string that could
 * become a path.
 */

export const OCR_ENGINE_ID = 'tesseract' as const;

/**
 * Pinned engine version. 5.5.5 is the upstream request but the OS repository
 * of this environment only provides 5.5.0 and the upstream project publishes
 * source only; the deviation is recorded in AI_LOCAL_OCR_DEPENDENCY_APPROVAL.md
 * and was explicitly authorized by the project owner.
 */
export const OCR_ENGINE_VERSION = '5.5.0' as const;

/** Pinned tessdata_fast revision (GitHub commit). */
export const TESSDATA_FAST_REVISION = '87416418657359cb625c412a48b6e1d6d41c29bd' as const;

export interface OcrLanguageModel {
  file: string;
  sha256: string;
  bytes: number;
}

const SPA_MODEL: OcrLanguageModel = {
  file: 'spa.traineddata',
  sha256: '6f2e04d02774a18f01bed44b1111f2cd7f3ba7ac9dc4373cd3f898a40ea6b464',
  bytes: 2_294_433,
};
const ENG_MODEL: OcrLanguageModel = {
  file: 'eng.traineddata',
  sha256: '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
  bytes: 4_113_088,
};

/**
 * Closed language profiles. `languages` is the exact `-l` argument built from
 * this table; a caller can only select one of these ids.
 */
export const OCR_LANGUAGE_PROFILES = {
  spa: { id: 'spa', languages: 'spa', models: [SPA_MODEL] },
  eng: { id: 'eng', languages: 'eng', models: [ENG_MODEL] },
  'spa+eng': { id: 'spa+eng', languages: 'spa+eng', models: [SPA_MODEL, ENG_MODEL] },
} as const;

export type OcrLanguageProfileId = keyof typeof OCR_LANGUAGE_PROFILES;

export const DEFAULT_OCR_LANGUAGE_PROFILE: OcrLanguageProfileId = 'spa+eng';

export function isOcrLanguageProfile(value: unknown): value is OcrLanguageProfileId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(OCR_LANGUAGE_PROFILES, value);
}

/**
 * Page-segmentation mode. 3 = fully automatic page segmentation without OSD,
 * the layout-aware mode for a complete rasterized page. It is deterministic for
 * the same image and pinned engine.
 */
export const OCR_PSM = 3 as const;

/** Rasterization policy (see AI_PDF_RASTERIZATION_AND_IMAGE_LIMITS.md). */
export const OCR_RASTER_LIMITS = {
  /** Candidate, not a universal requirement. */
  requestedDpi: 300,
  /** Below this the page is rejected instead of silently degrading. */
  minDpi: 150,
  /** Never above the requested candidate. */
  maxDpi: 300,
  maxWidth: 5_000,
  maxHeight: 5_000,
  maxPixelsPerPage: 12_000_000,
  /** One page in flight; the accumulated bound is the process memory limit. */
  maxRasterizedPages: 30,
  maxPngBytesPerPage: 8 * 1024 * 1024,
  /** Tesseract TSV stdout bound per page before parsing. */
  maxTsvBytesPerPage: 16 * 1024 * 1024,
  /** Aggregate OCR text cap, equal to the existing document text cap. */
  maxTextBytes: 256 * 1024,
} as const;
