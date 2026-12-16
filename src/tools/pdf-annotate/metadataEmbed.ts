import { PDFDocument, PDFName, PDFString, PDFDict, PDFArray, PDFContentStream, PDFRawStream, PDFRef } from 'pdf-lib'

import type { EmbeddedAnnotationData } from './types.ts'

const METADATA_KEY = 'MultitoolAnnotations'
// Read both legacy keys so older review PDFs remain editable.
const LEGACY_APEX_KEY = 'ApexAnnotations'
const LEGACY_METADATA_KEY = 'LotusWorksAnnotations'
const GZIP_MAGIC = [0x1f, 0x8b] as const

// ── Compression helpers ────────────────────────────────────────────────

async function compressGzip(input: string): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null

  const encoder = new TextEncoder()
  const stream = new Blob([encoder.encode(input)])
    .stream()
    .pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function decompressGzip(data: Uint8Array): Promise<string> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}

function isGzipCompressed(bytes: Uint8Array): boolean {
  return bytes.length >= 2 &&
    bytes[0] === GZIP_MAGIC[0] &&
    bytes[1] === GZIP_MAGIC[1]
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

// ── Info dict helpers ──────────────────────────────────────────────────

function getInfoDict(doc: PDFDocument): PDFDict {
  const infoRef = doc.context.trailerInfo.Info
  if (infoRef === undefined) {
    throw new Error('PDF has no Info dictionary')
  }
  const dict = doc.context.lookup(infoRef)
  if (!(dict instanceof PDFDict)) {
    throw new Error('PDF Info reference does not point to a dictionary')
  }
  return dict
}

// ── Public API ─────────────────────────────────────────────────────────

/**
 * Embeds annotation data into a PDF's metadata using a custom Info dict key.
 * The data is JSON-serialized, optionally gzip-compressed, and base64-encoded.
 */
export async function writeReviewData(doc: PDFDocument, data: EmbeddedAnnotationData, lastSourceObject: number): Promise<void> {
  // Rasterized Unicode lines and stamps are separate image objects. Mark only
  // images created by this export so an edit can discard the old pixels too.
  await doc.flush()
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (ref.objectNumber > lastSourceObject && object instanceof PDFRawStream
      && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) {
      object.dict.set(appearanceKey, PDFName.of('Image'))
    }
  }
  // Loaded streams are PDFRawStream objects. Mark only the new drawing stream
  // appended by pdf-lib, never an existing stream from the source document.
  for (const page of doc.getPages()) {
    const contents = page.node.Contents()
    if (!(contents instanceof PDFArray) || !contents.size()) continue
    const last = contents.lookup(contents.size() - 1)
    if (last instanceof PDFContentStream) last.dict.set(appearanceKey, PDFName.of('Preview'))
  }
  const json = JSON.stringify({ ...data, separateAppearance: true })
  const compressed = await compressGzip(json)
  const encoded = uint8ArrayToBase64(compressed ?? new TextEncoder().encode(json))
  if (!doc.context.trailerInfo.Info) doc.setTitle('')
  getInfoDict(doc).set(PDFName.of(METADATA_KEY), PDFString.of(encoded))
}

const appearanceKey = PDFName.of('MultitoolAppearance')
const keys = [METADATA_KEY, LEGACY_APEX_KEY, LEGACY_METADATA_KEY]

/** Also strip previous review data when exporting older, untagged reviews. */
export function clearReviewData(doc: PDFDocument) {
  const ref = doc.context.trailerInfo.Info
  if (!ref) return
  const info = doc.context.lookup(ref)
  if (info instanceof PDFDict) for (const key of keys) info.delete(PDFName.of(key))
}

/** Read the custom Info fields already decoded by the PDF.js worker. */
export async function readReviewData(info: unknown): Promise<EmbeddedAnnotationData | null> {
  const custom = (info as { Custom?: Record<string, unknown> } | null)?.Custom
  if (!custom) return null
  const encoded = keys.map(key => custom[key]).find(value => typeof value === 'string')
  if (!encoded) return null
  const bytes = base64ToUint8Array(encoded)
  const json = isGzipCompressed(bytes) ? await decompressGzip(bytes) : new TextDecoder().decode(bytes)
  const data: unknown = JSON.parse(json)
  return isValidAnnotationData(data) && data.version === 1 ? data : null
}

/** Build the editable base once. Other viewers still see the complete review PDF. */
export async function removeReviewAppearance(file: File, data: EmbeddedAnnotationData): Promise<File> {
  const doc = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })
  const previewImages = new Set<PDFRef>()
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream && object.dict.get(appearanceKey) === PDFName.of('Image')) {
      previewImages.add(ref)
    }
  }
  for (const [index, page] of doc.getPages().entries()) {
    const images = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)
    if (images) {
      for (const [key, ref] of images.entries()) {
        if (ref instanceof PDFRef && previewImages.has(ref)) images.delete(key)
      }
    }
    const contents = page.node.Contents()
    if (contents instanceof PDFArray) {
      for (let i = contents.size() - 1; i >= 0; i--) {
        const stream = contents.lookup(i)
        if (!(stream instanceof PDFRawStream) || stream.dict.get(appearanceKey) !== PDFName.of('Preview')) continue
        const ref = contents.get(i)
        contents.remove(i)
        if (ref instanceof PDFRef) doc.context.delete(ref)
      }
    }
    const box = data.originalMediaBoxes?.[index + 1]
    if (box) page.setMediaBox(box.x, box.y, box.width, box.height)
  }
  for (const ref of previewImages) doc.context.delete(ref)
  clearReviewData(doc)
  return new File([await doc.save()], file.name, { type: 'application/pdf', lastModified: file.lastModified })
}

// ── Validation ─────────────────────────────────────────────────────────

function isValidAnnotationData(value: unknown): value is EmbeddedAnnotationData {
  if (typeof value !== 'object' || value === null) return false

  const obj = value as Record<string, unknown>

  return (
    typeof obj.version === 'number' &&
    isRecord(obj.annotations) &&
    isRecord(obj.measurements) &&
    isRecord(obj.polyMeasurements) &&
    isRecord(obj.countGroups) &&
    Array.isArray(obj.commentThreads) &&
    isRecord(obj.stickyNotes) &&
    isCalibration(obj.calibration) &&
    isRecord(obj.pageRotations)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCalibration(
  value: unknown
): value is { pixelsPerUnit: number | null; unit: string } {
  if (typeof value !== 'object' || value === null) return false
  const cal = value as Record<string, unknown>
  return (
    (typeof cal.pixelsPerUnit === 'number' || cal.pixelsPerUnit === null) &&
    typeof cal.unit === 'string'
  )
}
